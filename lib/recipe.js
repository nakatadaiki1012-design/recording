// Hibiki — 区間レシピ（タイムスタンプ単位の整音オートメーション）
// 元の音は書き換えず、レシピ（区間ごとの処理の一覧）から「加工後」を別に作る（非破壊）。
//  種別: gain（音量オートメーション） / eq（EQ＋リミッター） / pitch（音程補正） / tempo（テンポ補正） / note（メモ）
//  ・区間の境目は必ずクロスフェード（15〜50ms）でつなぎ、プチッという音を防ぐ
//  ・合奏全体をこわしやすい pitch / tempo は「適用量の上限」と「初期状態 OFF」を必須にする
//  ・区間ごとにピーク（いちばん大きい所）の変化とクリッピング（0dBFS超え）を記録してレポートにする
(function () {
  'use strict';

  // ---------- 上限・既定値 ----------
  const LIMITS = {
    fadeMs: [15, 50],
    gainDb: [-12, 6],
    eqGainDb: [-12, 6],
    eqFreq: [20, 20000],
    eqQ: [0.1, 18],
    limiterDb: [-24, 0],
    pitchCents: [-50, 50],      // 半音の半分まで。合奏全体の音程を大きく動かさない
    tempoPct: [94, 106]         // ±6% まで
  };
  const WARN = { pitchCents: 20, tempoPct: 3 }; // これを超えたら「合奏破綻」注意
  const TYPES = ['gain', 'eq', 'pitch', 'tempo', 'note'];
  const EQ_TYPES = ['peaking', 'lowshelf', 'highshelf', 'highpass', 'lowpass'];
  const TYPE_LABEL = { gain: '音量', eq: 'EQ', pitch: '音程', tempo: 'テンポ', note: 'メモ' };
  const clamp = (v, [lo, hi]) => Math.max(lo, Math.min(hi, v));
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && isFinite(+v) ? +v : d));

  // ---------- 時刻（mm:ss）----------
  // "01:30" / "1:30.5" / "90" / 90 → 秒
  function parseTC(v) {
    if (typeof v === 'number') return isFinite(v) ? Math.max(0, v) : NaN;
    const s = String(v || '').trim(); if (!s) return NaN;
    const p = s.split(':').map(x => x.trim());
    if (p.some(x => x === '' || !isFinite(+x))) return NaN;
    let sec = 0; for (const x of p) sec = sec * 60 + +x;
    return Math.max(0, sec);
  }
  // 秒 → "mm:ss.s"
  function fmtTC(sec, digits = 1) {
    if (!isFinite(sec)) return '--:--';
    const m = Math.floor(sec / 60), s = sec - m * 60;
    return `${String(m).padStart(2, '0')}:${s.toFixed(digits).padStart(digits ? 3 + digits : 2, '0')}`;
  }

  // ---------- レシピの読み込みと点検 ----------
  let idSeq = 0;
  const newId = () => 'r' + Date.now().toString(36).slice(-4) + (idSeq++).toString(36);
  function defaultParams(type) {
    switch (type) {
      case 'gain': return { fromDb: 0, toDb: 0 };
      case 'eq': return { bands: [{ type: 'peaking', freq: 300, gain: -2, q: 1 }], limiter: { enabled: false, thresholdDb: -3 } };
      case 'pitch': return { cents: 0 };
      case 'tempo': return { tempoPct: 100 };
      default: return {};
    }
  }
  // 区間1つを点検。範囲外の値は上限に合わせ、その旨を warnings に入れる
  function cleanRegion(r, i, warnings) {
    const at = `区間${i + 1}`;
    const type = TYPES.includes(r && r.type) ? r.type : null;
    if (!type) { warnings.push(`${at}: 種別「${r && r.type}」は使えないので飛ばしました（gain / eq / pitch / tempo / note）`); return null; }
    let start = parseTC(r.start), end = parseTC(r.end);
    if (!isFinite(start) || !isFinite(end)) { warnings.push(`${at}: 時刻が読めないので飛ばしました（例 "01:30"）`); return null; }
    if (end < start) { const t = start; start = end; end = t; warnings.push(`${at}: 始まりと終わりが逆だったので入れかえました`); }
    if (type !== 'note' && end - start < 0.1) { warnings.push(`${at}: 区間が短すぎる（0.1秒未満）ので飛ばしました`); return null; }
    const p = Object.assign(defaultParams(type), (r.params && typeof r.params === 'object') ? r.params : {});
    const fix = (name, v, lim, label) => { const c = clamp(v, lim); if (c !== v) warnings.push(`${at}: ${label} ${v} は上限を超えるので ${c} にしました`); return c; };
    const out = { id: typeof r.id === 'string' && r.id ? r.id.slice(0, 24) : newId(), type, start, end, enabled: r.enabled !== false, label: String(r.label || '').slice(0, 80), params: {} };
    if (type === 'gain') {
      out.params.fromDb = fix('fromDb', num(p.fromDb, 0), LIMITS.gainDb, '音量(はじめ)');
      out.params.toDb = fix('toDb', num(p.toDb, num(p.fromDb, 0)), LIMITS.gainDb, '音量(おわり)');
    } else if (type === 'eq') {
      const bands = Array.isArray(p.bands) ? p.bands.slice(0, 6) : [];
      out.params.bands = bands.map((b, k) => ({
        type: EQ_TYPES.includes(b && b.type) ? b.type : 'peaking',
        freq: fix('freq', num(b && b.freq, 1000), LIMITS.eqFreq, `EQ${k + 1}の周波数`),
        gain: fix('gain', num(b && b.gain, 0), LIMITS.eqGainDb, `EQ${k + 1}の量(dB)`),
        q: fix('q', num(b && b.q, 1), LIMITS.eqQ, `EQ${k + 1}のQ`)
      }));
      const lim = p.limiter || {};
      out.params.limiter = { enabled: !!lim.enabled, thresholdDb: fix('th', num(lim.thresholdDb, -3), LIMITS.limiterDb, 'リミッターのしきい値') };
    } else if (type === 'pitch') {
      out.params.cents = fix('cents', num(p.cents, 0), LIMITS.pitchCents, '音程(セント)');
      if (r.enabled === undefined) out.enabled = false; // 音程補正は、指定がなければ OFF で読み込む
    } else if (type === 'tempo') {
      out.params.tempoPct = fix('tempo', num(p.tempoPct, 100), LIMITS.tempoPct, 'テンポ(%)');
      if (r.enabled === undefined) out.enabled = false; // テンポ補正も、指定がなければ OFF
    }
    return out;
  }
  function parse(input) {
    const warnings = [];
    let obj = input;
    if (typeof input === 'string') { try { obj = JSON.parse(input); } catch (e) { return { recipe: null, warnings: ['JSON として読めませんでした：' + e.message] }; } }
    if (Array.isArray(obj)) obj = { regions: obj };
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.regions)) return { recipe: null, warnings: ['"regions"（区間の一覧）が見つかりません'] };
    const fadeMs = clamp(num(obj.fadeMs, 30), LIMITS.fadeMs);
    const regions = obj.regions.map((r, i) => cleanRegion(r, i, warnings)).filter(Boolean);
    return { recipe: { version: 1, fadeMs, regions }, warnings };
  }
  function toJSON(recipe) {
    return JSON.stringify({
      version: 1, fadeMs: recipe.fadeMs,
      regions: recipe.regions.map(r => ({ id: r.id, start: fmtTC(r.start, 2), end: fmtTC(r.end, 2), type: r.type, enabled: r.enabled, label: r.label, params: r.params }))
    }, null, 2);
  }
  // 合奏をこわしやすい設定への注意
  function riskOf(r) {
    if (r.type === 'pitch' && Math.abs(r.params.cents) > WARN.pitchCents) return `音程 ${r.params.cents > 0 ? '+' : ''}${r.params.cents}セント：合奏全体の音程が動くので、和音の響きや打楽器がゆがむおそれがあります`;
    if (r.type === 'tempo' && Math.abs(r.params.tempoPct - 100) > WARN.tempoPct) return `テンポ ${r.params.tempoPct}%：打楽器のアタックや残響が伸び縮みして、不自然に聴こえるおそれがあります`;
    if (r.type === 'tempo') return 'テンポ補正は区間の長さが変わり、その後ろの時刻がずれます';
    return '';
  }
  function describe(r) {
    const p = r.params;
    switch (r.type) {
      case 'gain': return p.fromDb === p.toDb ? `音量 ${sg(p.fromDb)}dB` : `音量 ${sg(p.fromDb)}dB → ${sg(p.toDb)}dB（だんだん）`;
      case 'eq': return (p.bands.map(b => b.type === 'highpass' || b.type === 'lowpass' ? `${EQN[b.type]} ${b.freq}Hz` : `${EQN[b.type]} ${b.freq}Hz ${sg(b.gain)}dB${b.type === 'peaking' ? ` Q${b.q}` : ''}`).join(' / ') || 'EQなし') + (p.limiter.enabled ? ` ＋ リミッター ${p.limiter.thresholdDb}dB` : '');
      case 'pitch': return `音程 ${sg(p.cents)}セント（長さはそのまま）`;
      case 'tempo': return `テンポ ${p.tempoPct}%（区間の長さ ×${(100 / p.tempoPct).toFixed(3)}）`;
      default: return 'メモ（処理なし）';
    }
  }
  const EQN = { peaking: 'ピーク', lowshelf: '低域シェルフ', highshelf: '高域シェルフ', highpass: 'ハイパス', lowpass: 'ローパス' };
  const sg = (v) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v);

  // ---------- 時刻の対応（テンポ補正で後ろがずれるため） ----------
  // ops: 元の音の [a, b) 秒 が、加工後では長さ newLen 秒になる（a の昇順）
  function makeTimeMap(ops) {
    const sorted = ops.slice().sort((x, y) => x.a - y.a);
    const toOut = (t) => { let off = 0; for (const o of sorted) { if (t <= o.a) break; if (t < o.b) return t + off + (t - o.a) * (o.newLen / (o.b - o.a) - 1); off += o.newLen - (o.b - o.a); } return t + off; };
    const toSrc = (u) => { let off = 0; for (const o of sorted) { const oa = o.a + off; if (u <= oa) break; if (u < oa + o.newLen) return o.a + (u - oa) * ((o.b - o.a) / o.newLen); off += o.newLen - (o.b - o.a); } return u - off; };
    return { toOut, toSrc, ops: sorted };
  }

  // ---------- 音の処理 ----------
  const peakOf = (chs, a, b) => { let pk = 0; for (const c of chs) for (let i = Math.max(0, a); i < Math.min(c.length, b); i++) { const v = c[i] < 0 ? -c[i] : c[i]; if (v > pk) pk = v; } return pk; };
  const db = (v) => (v > 0 ? 20 * Math.log10(v) : -Infinity);
  const countClip = (chs, a, b) => { let n = 0; for (const c of chs) for (let i = Math.max(0, a); i < Math.min(c.length, b); i++) if (c[i] >= 1 || c[i] <= -1) n++; return n; };

  // EQ・音量・リミッターを OfflineAudioContext で、区間＋前後の余白だけ処理する
  async function renderSlice(chs, sr, s0, s1, r, regionStartInSlice, regionLenSec) {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const n = s1 - s0, off = new OAC(chs.length, n, sr);
    const buf = off.createBuffer(chs.length, n, sr);
    chs.forEach((c, k) => buf.getChannelData(k).set(c.subarray(s0, s1)));
    const src = off.createBufferSource(); src.buffer = buf;
    let node = src;
    if (r.type === 'eq') {
      for (const b of r.params.bands) {
        const f = off.createBiquadFilter(); f.type = b.type; f.frequency.value = b.freq; f.Q.value = b.q;
        if (b.type !== 'highpass' && b.type !== 'lowpass') f.gain.value = b.gain;
        node.connect(f); node = f;
      }
      if (r.params.limiter.enabled) {
        const c = off.createDynamicsCompressor();
        c.threshold.value = r.params.limiter.thresholdDb; c.ratio.value = 20; c.knee.value = 0; c.attack.value = 0.002; c.release.value = 0.12;
        node.connect(c); node = c;
      }
    } else if (r.type === 'gain') {
      const g = off.createGain(), from = Math.pow(10, r.params.fromDb / 20), to = Math.pow(10, r.params.toDb / 20);
      g.gain.setValueAtTime(from, 0); g.gain.setValueAtTime(from, regionStartInSlice); g.gain.linearRampToValueAtTime(to, regionStartInSlice + regionLenSec);
      node.connect(g); node = g;
    }
    node.connect(off.destination); src.start(0);
    const out = await off.startRendering();
    return Array.from({ length: chs.length }, (_, k) => out.getChannelData(k));
  }

  // レシピを当てて「加工後」を作る。src: AudioBuffer。tools: { pitchBend, wsola, ctx, onProgress }
  async function render(src, recipe, tools) {
    const sr = src.sampleRate, nch = src.numberOfChannels, dur = src.duration;
    let chs = Array.from({ length: nch }, (_, k) => new Float32Array(src.getChannelData(k)));
    const F = Math.round(clamp(recipe.fadeMs, LIMITS.fadeMs) / 1000 * sr);
    const report = [], ops = [];
    const before = { peak: peakOf(chs, 0, chs[0].length), clip: countClip(chs, 0, chs[0].length) };
    const active = recipe.regions.filter(r => r.enabled && r.type !== 'note' && r.start < dur);
    const total = Math.max(1, active.length); let done = 0;
    const tick = async () => { done++; if (tools.onProgress) tools.onProgress(done / total); await new Promise(res => setTimeout(res, 0)); };
    // ① 長さが変わらない処理（音量・EQ・音程）を、時刻の早い順に
    for (const r of active.filter(x => x.type !== 'tempo').sort((x, y) => x.start - y.start)) {
      const a = Math.round(r.start * sr), b = Math.min(chs[0].length, Math.round(Math.min(r.end, dur) * sr));
      if (b - a < 2) continue;
      const fade = Math.min(F, Math.floor((b - a) / 2)), pad = fade + Math.round(0.06 * sr); // 余白：フィルターが落ち着く時間
      const s0 = Math.max(0, a - pad), s1 = Math.min(chs[0].length, b + pad);
      const pkBefore = peakOf(chs, a, b);
      let proc;
      if (r.type === 'pitch') {
        const slice = chs.map(c => c.subarray(s0, s1)), cents = r.params.cents;
        proc = cents === 0 ? slice.map(c => new Float32Array(c)) : tools.pitchBend(slice, sr, () => cents);
      } else proc = await renderSlice(chs, sr, s0, s1, r, (a - s0) / sr, (b - a) / sr);
      // 境目をクロスフェード（なめらかな S 字）でつなぐ。区間の外は元の音のまま
      for (let k = 0; k < nch; k++) {
        const c = chs[k], p = proc[k];
        for (let i = a; i < b; i++) {
          let w = 1;
          if (i < a + fade) w = 0.5 - 0.5 * Math.cos(Math.PI * (i - a) / fade);
          else if (i >= b - fade) w = 0.5 - 0.5 * Math.cos(Math.PI * (b - i) / fade);
          c[i] = c[i] * (1 - w) + p[i - s0] * w;
        }
      }
      const pkAfter = peakOf(chs, a, b);
      report.push({ id: r.id, type: r.type, label: r.label, start: r.start, end: Math.min(r.end, dur), outStart: r.start, outEnd: Math.min(r.end, dur), desc: describe(r), risk: riskOf(r), peakBefore: db(pkBefore), peakAfter: db(pkAfter), clip: countClip(chs, a, b), fadeMs: Math.round(fade / sr * 1000) });
      await tick();
    }
    // ② 長さが変わる処理（テンポ）を、時刻の遅い順に（前の区間の時刻がずれないように）
    for (const r of active.filter(x => x.type === 'tempo').sort((x, y) => y.start - x.start)) {
      const a = Math.round(r.start * sr), b = Math.min(chs[0].length, Math.round(Math.min(r.end, dur) * sr));
      if (b - a < 4 * F + 16 || r.params.tempoPct === 100) { if (r.params.tempoPct === 100) { report.push({ id: r.id, type: r.type, label: r.label, start: r.start, end: r.end, outStart: r.start, outEnd: r.end, desc: describe(r) + '（変化なし）', risk: '', peakBefore: db(peakOf(chs, a, b)), peakAfter: db(peakOf(chs, a, b)), clip: countClip(chs, a, b), fadeMs: 0 }); } await tick(); continue; }
      const pkBefore = peakOf(chs, a, b), factor = 100 / r.params.tempoPct;
      const stretched = tools.wsola(chs.map(c => c.subarray(a, b)), factor, sr);
      const m = stretched[0].length, fade = Math.min(F, Math.floor(m / 4), Math.floor((b - a) / 4));
      // つなぎ方：元[0..a) ＋（元[a..a+F) と 伸ばした頭 F をクロスフェード）＋ 伸ばした中身 ＋（伸ばした尻 F と 元[b-F..b) をクロスフェード）＋ 元[b..)
      const newLen = chs[0].length - (b - a) + m;
      chs = chs.map((c, k) => {
        const s = stretched[k], o = new Float32Array(newLen);
        o.set(c.subarray(0, a), 0);
        for (let i = 0; i < m; i++) {
          let v = s[i];
          if (i < fade) { const w = 0.5 - 0.5 * Math.cos(Math.PI * i / fade); v = c[a + i] * (1 - w) + s[i] * w; }
          else if (i >= m - fade) { const j = m - i, w = 0.5 - 0.5 * Math.cos(Math.PI * j / fade); v = c[b - j] * (1 - w) + s[i] * w; }
          o[a + i] = v;
        }
        o.set(c.subarray(b), a + m);
        return o;
      });
      ops.push({ a: r.start, b: Math.min(r.end, dur), newLen: m / sr });
      report.push({ id: r.id, type: r.type, label: r.label, start: r.start, end: Math.min(r.end, dur), desc: describe(r), risk: riskOf(r), peakBefore: db(pkBefore), peakAfter: db(peakOf(chs, a, a + m)), clip: countClip(chs, a, a + m), fadeMs: Math.round(fade / sr * 1000), lenBefore: (b - a) / sr, lenAfter: m / sr });
      await tick();
    }
    const map = makeTimeMap(ops);
    report.forEach(x => { x.outStart = map.toOut(x.start); x.outEnd = map.toOut(x.end); });
    report.sort((x, y) => x.start - y.start);
    const after = { peak: peakOf(chs, 0, chs[0].length), clip: countClip(chs, 0, chs[0].length) };
    const out = (tools.ctx || new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(nch, 1, sr)).createBuffer(nch, chs[0].length, sr);
    chs.forEach((c, k) => out.getChannelData(k).set(c));
    return { buffer: out, report, map, before: { peakDb: db(before.peak), clip: before.clip }, after: { peakDb: db(after.peak), clip: after.clip }, skipped: recipe.regions.filter(r => !r.enabled && r.type !== 'note').length };
  }
  // 書き出し前のピーク保護：ピークが limitDb を超えていたら、全体を同じだけ下げる（音色は変えない）
  function protectPeak(buf, limitDb = -1) {
    let pk = 0; for (let k = 0; k < buf.numberOfChannels; k++) { const d = buf.getChannelData(k); for (let i = 0; i < d.length; i++) { const v = d[i] < 0 ? -d[i] : d[i]; if (v > pk) pk = v; } }
    const lim = Math.pow(10, limitDb / 20);
    if (pk <= lim) return { changed: false, peakDb: db(pk), gainDb: 0 };
    const g = lim / pk; for (let k = 0; k < buf.numberOfChannels; k++) { const d = buf.getChannelData(k); for (let i = 0; i < d.length; i++) d[i] *= g; }
    return { changed: true, peakDb: limitDb, gainDb: db(g), fromDb: db(pk) };
  }

  window.HibikiRecipe = { LIMITS, WARN, TYPES, TYPE_LABEL, EQ_TYPES, EQN, parseTC, fmtTC, parse, toJSON, defaultParams, describe, riskOf, render, protectPeak, makeTimeMap, newId };
})();
