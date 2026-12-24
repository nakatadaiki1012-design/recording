// Hibiki — 音の計算（音程・速さと音程を別々に変える・演奏らしさ・波形の下ごしらえ）
// 画面には触らない「計算だけ」の関数をまとめています。
(function () {
  'use strict';
  function autoCorrelate(buf, sr) {
    const N = buf.length;
    let rms = 0;
    for (let i = 0; i < N; i++) rms += buf[i] * buf[i];
    rms = Math.sqrt(rms / N);
    if (rms < 0.008) return -1; // 静かすぎる
    // 前後の無音を軽く除く
    let s = 0, e = N - 1, th = 0.15 * rms;
    while (s < e && Math.abs(buf[s]) < th) s++;
    while (e > s && Math.abs(buf[e]) < th) e--;
    let b = buf.subarray(s, e + 1);
    if (b.length > sr * 0.5) b = b.subarray(0, Math.floor(sr * 0.5)); // 0.5秒あれば十分・高速化
    const m = b.length;
    if (m < 256) return -1;
    const maxLag = Math.min(m - 1, Math.floor(sr / 60));   // 60Hz まで
    const minLag = Math.max(2, Math.floor(sr / 1200));     // 1200Hz まで
    const nac = new Float32Array(maxLag + 2);
    let e0 = 0;
    for (let i = 0; i < m; i++) e0 += b[i] * b[i];
    for (let lag = minLag; lag <= maxLag; lag++) {
      let c = 0, el = 0;
      for (let i = 0; i < m - lag; i++) { c += b[i] * b[i + lag]; el += b[i + lag] * b[i + lag]; }
      nac[lag] = c / (Math.sqrt(e0 * el) + 1e-9);
    }
    let gm = 0;
    for (let lag = minLag; lag <= maxLag; lag++) if (nac[lag] > gm) gm = nac[lag];
    if (gm < 0.3) return -1; // はっきりした音程がない
    const thr = 0.9 * gm;
    let best = -1;
    for (let lag = minLag + 1; lag < maxLag; lag++) {
      if (nac[lag] >= thr && nac[lag] >= nac[lag - 1] && nac[lag] >= nac[lag + 1]) { best = lag; break; }
    }
    if (best < 0) return -1;
    const y1 = nac[best - 1], y2 = nac[best], y3 = nac[best + 1];
    const d = (y3 - y1) / (2 * (2 * y2 - y1 - y3)); // 放物線補間
    if (isFinite(d)) best += d;
    return sr / best;
  }

  // 速さを変える（音程はそのまま）。x は1チャンネル（Float32Array）か、チャンネルの配列（ステレオ）。
  // ステレオのときは左右を混ぜた音で切れ目を決め、左右に同じ切れ目を使うので、広がりがずれない
  function wsola(x, factor, sr) {
    const multi = Array.isArray(x), chs = multi ? x : [x], len = chs[0].length;
    let key = chs[0];
    if (chs.length > 1) { key = new Float32Array(len); for (const c of chs) for (let i = 0; i < len; i++) key[i] += c[i] / chs.length; }
    const N = Math.max(256, Math.round(sr * 0.04)) & ~1, Hs = N >> 1, Ha = Hs / factor, tol = Math.round(sr * 0.012);
    const outLen = Math.max(1, Math.round(len * factor));
    if (len < N * 3) { // 短すぎるときは単純に伸ばす
      const res = chs.map(c => { const y = new Float32Array(outLen); for (let i = 0; i < outLen; i++) { const t = i / factor, j = Math.floor(t), f = t - j; y[i] = (c[j] || 0) * (1 - f) + (c[j + 1] || 0) * f; } return y; });
      return multi ? res : res[0];
    }
    const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    const ys = chs.map(() => new Float32Array(outLen + N)), ws = new Float32Array(outLen + N);
    let prev = 0;
    for (let m = 0; ; m++) {
      const outPos = m * Hs; if (outPos >= outLen) break;
      const nominal = Math.round(m * Ha);
      if (nominal + N >= len) break;
      let best = nominal;
      if (m > 0) {
        const ref = prev + Hs, L = Hs;
        if (ref + L < len) {
          const lo = Math.max(0, nominal - tol), hi = Math.min(len - N - 1, nominal + tol);
          let bc = -Infinity;
          const corr = (p, st) => { let c = 0; for (let i = 0; i < L; i += st) c += key[ref + i] * key[p + i]; return c; };
          for (let p = lo; p <= hi; p += 4) { const c = corr(p, 4); if (c > bc) { bc = c; best = p; } }
          const b0 = best; bc = -Infinity;
          for (let p = Math.max(lo, b0 - 3); p <= Math.min(hi, b0 + 3); p++) { const c = corr(p, 2); if (c > bc) { bc = c; best = p; } }
        }
      }
      for (let i = 0; i < N; i++) ws[outPos + i] += win[i];
      for (let c = 0; c < chs.length; c++) { const y = ys[c], x0 = chs[c]; for (let i = 0; i < N; i++) y[outPos + i] += x0[best + i] * win[i]; }
      prev = best;
    }
    const res = ys.map(y => { const out = new Float32Array(outLen); for (let i = 0; i < outLen; i++) out[i] = ws[i] > 0.05 ? y[i] / ws[i] : y[i]; return out; });
    return multi ? res : res[0];
  }

  async function analyzeMusic(buf, onProgress) {
    const src = buf.getChannelData(0), sr = buf.sampleRate;
    const dec = Math.max(1, Math.floor(sr / 8000)), fs = sr / dec, n = Math.floor(src.length / dec);
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) { let v = 0; for (let k = 0; k < dec; k++) v += src[i * dec + k]; x[i] = v / dec; }
    // 10msごとの音量（細かい途切れを見る用）
    const eh = Math.round(fs * 0.01), ne = Math.floor(n / eh), env = new Float32Array(ne);
    for (let j = 0; j < ne; j++) { let e = 0; for (let i = j * eh; i < (j + 1) * eh; i++) e += x[i] * x[i]; env[j] = Math.sqrt(e / eh); }
    // 40msごとの音量・音程・ザラザラ度
    const hop = Math.round(fs * 0.04), win = Math.round(fs * 0.064), nf = Math.max(0, Math.floor((n - win) / hop));
    const rms = new Float32Array(nf), clar = new Float32Array(nf), zcr = new Float32Array(nf), lagF = new Float32Array(nf);
    const minLag = Math.floor(fs / 1000), maxLag = Math.min(win - 8, Math.ceil(fs / 70));
    const rr_ = new Float32Array(maxLag + 2);
    let t0 = performance.now();
    for (let f = 0; f < nf; f++) {
      const o = f * hop; let e = 0, z = 0, mean = 0;
      for (let i = 0; i < win; i++) mean += x[o + i]; mean /= win;
      for (let i = 0; i < win; i++) { const v = x[o + i] - mean; e += v * v; if (i && ((x[o + i - 1] - mean) < 0) !== (v < 0)) z++; }
      rms[f] = Math.sqrt(e / win); zcr[f] = z / win;
      if (e > 1e-7) {
        let best = 0, bl = 0;
        for (let lag = minLag; lag <= maxLag; lag++) {
          let c = 0, e1 = 0, e2 = 0;
          for (let i = 0; i + lag < win; i += 2) { const a = x[o + i] - mean, b = x[o + i + lag] - mean; c += a * b; e1 += a * a; e2 += b * b; }
          rr_[lag] = c / Math.sqrt(e1 * e2 + 1e-12);
        }
        // いちばん短い「はっきりした山」を基本の周期にする（オクターブ違い対策）
        let gmax = 0; for (let lag = minLag; lag <= maxLag; lag++) if (rr_[lag] > gmax) gmax = rr_[lag];
        for (let lag = minLag + 1; lag < maxLag; lag++) if (rr_[lag] >= gmax * 0.9 && rr_[lag] >= rr_[lag - 1] && rr_[lag] >= rr_[lag + 1]) { bl = lag; best = rr_[lag]; break; }
        if (bl) { const a = rr_[bl - 1], c = rr_[bl + 1], d = a - 2 * best + c; lagF[f] = d < 0 ? bl + 0.5 * (a - c) / d : bl; }
        clar[f] = gmax;
      }
      if (performance.now() - t0 > 40) { onProgress && onProgress(f / nf); await new Promise(r => setTimeout(r, 0)); t0 = performance.now(); }
    }
    const sorted = Array.from(rms).sort((a, b) => a - b), p95 = sorted[Math.floor(sorted.length * .95)] || 0;
    const loudTh = Math.max(0.003, p95 * 0.1);
    const W = 25, H = 5, scores = [], cl = (v) => Math.max(0, Math.min(1, v));
    for (let w0 = 0; w0 + W <= nf; w0 += H) {
      let loud = 0, cs = 0, zs = 0, zs2 = 0, pairs = 0, wobble = 0;
      for (let f = w0; f < w0 + W; f++) {
        if (rms[f] > loudTh) { loud++; cs += clar[f]; zs += zcr[f]; zs2 += zcr[f] * zcr[f]; }
        // 音程のゆれ：となり同士の音程が少しずつ（0.3〜4半音）動き続けるのは、しゃべり声の特徴
        if (f > w0 && rms[f] > loudTh && rms[f - 1] > loudTh && clar[f] > 0.6 && clar[f - 1] > 0.6 && lagF[f] && lagF[f - 1]) {
          const d = Math.abs(12 * Math.log2(lagF[f - 1] / lagF[f])); pairs++; if (d > 0.3 && d < 4) wobble++;
        }
      }
      // 細かい途切れ：10msの音量で、まわり±150msの最大の35%未満に落ちる谷の数
      const e0 = Math.floor(w0 * hop / eh), e1 = Math.min(ne, Math.floor((w0 + W) * hop / eh));
      let dips = 0, lastDip = -99;
      for (let j = e0 + 1; j < e1 - 1; j++) {
        if (!(env[j] <= env[j - 1] && env[j] <= env[j + 1])) continue;
        let mx = 0; for (let k = Math.max(0, j - 15); k < Math.min(ne, j + 16); k++) if (env[k] > mx) mx = env[k];
        if (mx > loudTh && env[j] < mx * 0.35 && j - lastDip > 6) { dips++; lastDip = j; }
      }
      const cont = loud / W, tonal = loud ? cs / loud : 0;
      const zm = loud ? zs / loud : 0, zsd = loud ? Math.sqrt(Math.max(0, zs2 / loud - zm * zm)) : 0;
      const unstable = pairs >= 4 ? wobble / pairs : 0;
      const speechy = 0.6 * cl((unstable - 0.15) / 0.35) + 0.4 * cl((dips - 1.5) / 3);
      let sc = Math.pow(cont, 0.6) * (0.3 + 0.7 * cl((tonal - 0.35) / 0.45));
      sc *= 1 - 0.9 * speechy;
      sc *= 1 - 0.6 * cl((zsd - 0.04) / 0.12);
      scores.push({ t: (w0 * hop) / fs, sc });
    }
    const sm = scores.map((_, i) => { const a = scores.slice(Math.max(0, i - 2), i + 3).map(o => o.sc).sort((p, q) => p - q); return a[a.length >> 1]; });
    const segs = []; let cur = null;
    const wl = (W * hop) / fs;
    sm.forEach((v, i) => {
      const t = scores[i].t;
      // 1秒の窓の「まん中あたり」だけを演奏とみなす（端のはみ出しを防ぐ）
      const cs_ = t + wl * 0.3, ce_ = t + wl * 0.7;
      if (v >= 0.33) { if (cur && cs_ - cur.e <= 1.0) { cur.e = ce_; cur.sum += v; cur.n++; } else { cur = { s: cs_, e: ce_, sum: v, n: 1 }; segs.push(cur); } }
    });
    const dur = buf.duration, fr = (t) => Math.max(0, Math.min(nf - 1, Math.round(t * fs / hop)));
    return segs.map(g => {
      // 端を、実際に音が鳴っている所まで広げる／無音の所は削る（最大0.6秒）
      let a = fr(g.s), b = fr(g.e);
      for (let k = 0; k < 15 && a > 0 && rms[a - 1] > loudTh; k++) a--;
      while (a < b && rms[a] <= loudTh) a++;
      for (let k = 0; k < 15 && b < nf - 1 && rms[b + 1] > loudTh; k++) b++;
      while (b > a && rms[b] <= loudTh) b--;
      return { s: Math.max(0, a * hop / fs - 0.1), e: Math.min(dur, (b * hop + win) / fs + 0.25), q: g.sum / g.n };
    }).filter(g => g.e - g.s >= Math.min(3, dur * 0.25));
  }

  // 長い録音でも波形をすぐ描けるように、256サンプルごとの最小・最大を先に作っておく
  const PEAK_BLOCK = 256;
  function buildPeakCache(chans) {
    const len = chans[0].length, ch = chans.length, nb = Math.ceil(len / PEAK_BLOCK);
    const mn = new Float32Array(nb), mx = new Float32Array(nb);
    let peak = 0;
    for (let b = 0; b < nb; b++) {
      let lo = 1, hi = -1;
      const a = b * PEAK_BLOCK, e = Math.min(len, a + PEAK_BLOCK);
      for (let i = a; i < e; i++) {
        let v = 0; for (let c = 0; c < ch; c++) v += chans[c][i]; v /= ch;
        if (v < lo) lo = v; if (v > hi) hi = v;
      }
      if (lo > hi) lo = hi = 0;
      mn[b] = lo; mx[b] = hi;
      const ab = Math.max(-lo, hi); if (ab > peak) peak = ab;
    }
    return { block: PEAK_BLOCK, mn, mx, peak, len };
  }

  // 決まった「元の位置」を読みながら、なめらかにつなぐ（WSOLA の位置指定版）
  // srcPos(出力の位置) → 読み出す元の位置。x は1チャンネルかチャンネルの配列
  function wsolaMap(x, outLen, srcPos, sr) {
    const multi = Array.isArray(x), chs = multi ? x : [x], len = chs[0].length;
    let key = chs[0];
    if (chs.length > 1) { key = new Float32Array(len); for (const c of chs) for (let i = 0; i < len; i++) key[i] += c[i] / chs.length; }
    const N = Math.max(256, Math.round(sr * 0.04)) & ~1, Hs = N >> 1, tol = Math.round(sr * 0.008);
    if (len < N * 2) { // 短すぎるときは位置どおりに読むだけ
      const res = chs.map(c => { const y = new Float32Array(outLen); for (let i = 0; i < outLen; i++) { const t = srcPos(i), j = Math.floor(t), f = t - j; y[i] = (c[j] || 0) * (1 - f) + (c[j + 1] || 0) * f; } return y; });
      return multi ? res : res[0];
    }
    const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    const ys = chs.map(() => new Float32Array(outLen + N)), ws = new Float32Array(outLen + N);
    let prev = -1;
    for (let m = 0; ; m++) {
      const outPos = m * Hs; if (outPos >= outLen) break;
      const nominal = Math.max(0, Math.min(len - N - 1, Math.round(srcPos(outPos))));
      let best = nominal;
      if (prev >= 0) {
        const ref = prev + Hs, L = Hs;
        if (ref + L < len) {
          const lo = Math.max(0, nominal - tol), hi = Math.min(len - N - 1, nominal + tol);
          let bc = -Infinity;
          const corr = (q, st) => { let c = 0; for (let i = 0; i < L; i += st) c += key[ref + i] * key[q + i]; return c; };
          for (let q = lo; q <= hi; q += 3) { const c = corr(q, 3); if (c > bc) { bc = c; best = q; } }
          const b0 = best; bc = -Infinity;
          for (let q = Math.max(lo, b0 - 2); q <= Math.min(hi, b0 + 2); q++) { const c = corr(q, 2); if (c > bc) { bc = c; best = q; } }
        }
      }
      for (let i = 0; i < N; i++) ws[outPos + i] += win[i];
      for (let c = 0; c < chs.length; c++) { const y = ys[c], x0 = chs[c]; for (let i = 0; i < N; i++) y[outPos + i] += x0[best + i] * win[i]; }
      prev = best;
    }
    const res = ys.map(y => { const out = new Float32Array(outLen); for (let i = 0; i < outLen; i++) out[i] = ws[i] > 0.05 ? y[i] / ws[i] : y[i]; return out; });
    return multi ? res : res[0];
  }
  // ピッチベンド：時間とともに音の高さを変える（長さは変わらない）
  // centsAt(秒) → その時刻に上げ下げするセント数。x はチャンネルの配列
  function pitchBend(chs, sr, centsAt) {
    const len = chs[0].length;
    // ① 高さに合わせて読む速さを変えながら、なめらかに読み直す（ここで高さが変わり、長さもずれる）
    let cap = Math.ceil(len * 1.5) + 16, phi = new Float64Array(cap), p = 0, j = 0;
    while (p < len - 1) {
      if (j >= cap) { const nb = new Float64Array(cap * 2); nb.set(phi); phi = nb; cap *= 2; }
      phi[j++] = p; p += Math.pow(2, centsAt(p / sr) / 1200);
    }
    const ylen = Math.max(1, j);
    const ys = chs.map(c => { const y = new Float32Array(ylen); for (let k = 0; k < ylen; k++) { const q = phi[k], i = Math.floor(q), f = q - i; y[k] = c[i] * (1 - f) + (c[i + 1] || 0) * f; } return y; });
    // ② 元の時刻に戻るように並べ直す（長さを元どおりに）
    const inv = (t) => { let lo = 0, hi = ylen - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (phi[mid] < t) lo = mid + 1; else hi = mid; } return lo; };
    return wsolaMap(ys, len, inv, sr);
  }
  window.HibikiDSP = { autoCorrelate, wsola, wsolaMap, pitchBend, analyzeMusic, buildPeakCache };
})();
