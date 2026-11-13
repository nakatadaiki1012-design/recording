// Hibiki — 録音エンジン（長時間でも止まらない・落ちても消えない）
//  ・録音の処理は AudioWorklet（画面とは別の場所）で行い、画面が重くても音を取りこぼさない
//  ・録れた音は 3 秒ごとに「かたまり」にして端末（IndexedDB）へ書き込む → 途中で落ちても復元できる
//  ・メモリーには小さな Blob のかたまりとして持つので、長時間でも軽い
(function () {
  'use strict';
  const SEG_SEC = 3;            // 何秒ごとに端末へ書き込むか（落ちたときに消えるのは最大この秒数）
  const DB = 'hibikiRec', META = 'meta', SEGS = 'segs';

  // ---------- 端末への保存（IndexedDB） ----------
  let dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains(META)) d.createObjectStore(META, { keyPath: 'sid' });
        if (!d.objectStoreNames.contains(SEGS)) d.createObjectStore(SEGS);
      };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    dbp.catch(() => { dbp = null; });
    return dbp;
  }
  function tx(store, mode, fn) {
    return db().then(d => new Promise((res, rej) => {
      const t = d.transaction(store, mode), out = fn(t.objectStore(store));
      t.oncomplete = () => res(out && 'result' in out ? out.result : out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    }));
  }
  const segKey = (sid, seq) => `${sid}:${String(seq).padStart(8, '0')}`;
  const putMeta = (m) => tx(META, 'readwrite', s => s.put(Object.assign({}, m, { updatedAt: Date.now() })));
  const putSeg = (sid, seq, rec) => tx(SEGS, 'readwrite', s => s.put(rec, segKey(sid, seq)));
  function getSegs(sid) {
    return db().then(d => new Promise((res, rej) => {
      const out = [], t = d.transaction(SEGS, 'readonly');
      t.objectStore(SEGS).openCursor(IDBKeyRange.bound(`${sid}:`, `${sid}:￿`)).onsuccess = (e) => { const c = e.target.result; if (c) { out.push(c.value); c.continue(); } };
      t.oncomplete = () => res(out); t.onerror = () => rej(t.error);
    }));
  }
  async function discard(sid) {
    try {
      await tx(SEGS, 'readwrite', s => s.delete(IDBKeyRange.bound(`${sid}:`, `${sid}:￿`)));
      await tx(META, 'readwrite', s => s.delete(sid));
    } catch (_) {}
  }
  async function allMeta() { try { return (await tx(META, 'readonly', s => s.getAll())) || []; } catch (_) { return []; } }
  // まだ片付いていない録音（録音中に落ちた・止めたあと保存前に落ちた）
  async function pending() { return (await allMeta()).filter(m => m.state === 'recording' || m.state === 'stopped').sort((a, b) => b.startedAt - a.startedAt); }
  async function setState(sid, state, extra) {
    try { const m = (await tx(META, 'readonly', s => s.get(sid))); if (m) await putMeta(Object.assign(m, extra || {}, { state })); } catch (_) {}
  }
  async function discardAllExcept(keep) { for (const m of await allMeta()) if (m.sid !== keep) await discard(m.sid); }

  // ---------- WAV ----------
  function wavHeader(frames, sr) {
    const h = new DataView(new ArrayBuffer(44)), w = (o, t) => { for (let i = 0; i < t.length; i++) h.setUint8(o + i, t.charCodeAt(i)); };
    w(0, 'RIFF'); h.setUint32(4, 36 + frames * 2, true); w(8, 'WAVE'); w(12, 'fmt '); h.setUint32(16, 16, true);
    h.setUint16(20, 1, true); h.setUint16(22, 1, true); h.setUint32(24, sr, true); h.setUint32(28, sr * 2, true);
    h.setUint16(32, 2, true); h.setUint16(34, 16, true); w(36, 'data'); h.setUint32(40, frames * 2, true);
    return h.buffer;
  }
  // 16bit のかたまり（Blob）から WAV を作る。中身をコピーしないので長時間でも軽い
  function wavFromSegs(blobs, sr) {
    const bytes = blobs.reduce((a, b) => a + b.size, 0);
    return new Blob([wavHeader(bytes >> 1, sr), ...blobs], { type: 'audio/wav' });
  }
  // かたまりを順に読んで、編集用の音（AudioBuffer）を作る。step=2 なら半分のサンプル数（メモリー半分）
  async function bufferFromSegs(ctx, blobs, sr, step, onProgress) {
    step = step || 1;
    const total = blobs.reduce((a, b) => a + (b.size >> 1), 0), n = Math.max(1, Math.floor(total / step));
    const buf = ctx.createBuffer(1, n, Math.round(sr / step)), out = buf.getChannelData(0);
    let o = 0, carry = 0, cn = 0;
    for (let k = 0; k < blobs.length; k++) {
      const q = new Int16Array(await blobs[k].arrayBuffer());
      if (step === 1) { for (let i = 0; i < q.length && o < n; i++) out[o++] = q[i] / 0x8000; }
      else for (let i = 0; i < q.length; i++) { carry += q[i]; if (++cn === step) { if (o < n) out[o++] = carry / step / 0x8000; carry = 0; cn = 0; } }
      if (onProgress && (k & 7) === 0) { onProgress(k / blobs.length); await new Promise(r => setTimeout(r, 0)); }
    }
    return buf;
  }

  // ---------- 録音処理（AudioWorklet） ----------
  const WORKLET = `
    class HibikiCapture extends AudioWorkletProcessor {
      constructor() { super(); this.q = new Int16Array(2048); this.n = 0; this.on = true;
        this.port.onmessage = (e) => { if (e.data === 'stop') { if (this.n) this.port.postMessage(this.q.slice(0, this.n)); this.on = false; this.port.postMessage('stopped'); } }; }
      process(inputs) {
        const ch = inputs[0] && inputs[0][0];
        if (this.on && ch) {
          for (let i = 0; i < ch.length; i++) {
            let v = ch[i]; v = v < -1 ? -1 : v > 1 ? 1 : v;
            this.q[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
            if (this.n === this.q.length) { this.port.postMessage(this.q, [this.q.buffer]); this.q = new Int16Array(2048); this.n = 0; }
          }
        }
        return this.on;
      }
    }
    registerProcessor('hibiki-capture', HibikiCapture);`;
  const workletReady = new WeakMap();
  function loadWorklet(ctx) {
    if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') return Promise.reject(new Error('no worklet'));
    let p = workletReady.get(ctx);
    if (!p) { p = ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))); workletReady.set(ctx, p); p.catch(() => workletReady.delete(ctx)); }
    return p;
  }
  const newSid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  // リニアPCM（無圧縮）で録る
  function createPcm({ ctx, source, name, onProblem }) {
    const rate = ctx.sampleRate, segFrames = rate * SEG_SEC;
    const eng = { kind: 'pcm', sid: newSid(), rate, frames: 0, segs: [], lastDataAt: 0, persistOk: true, usingWorklet: false };
    let stage = [], staged = 0, seq = 0, node = null, zero = null, src = source, stopped = false, cutAt = 0;
    const meta = { sid: eng.sid, kind: 'pcm', rate, frames: 0, state: 'recording', startedAt: Date.now(), name: name || '' };
    function onBlock(q) {
      if (stopped && q !== 'final') return;
      stage.push(q); staged += q.length; eng.frames += q.length; eng.lastDataAt = performance.now();
      if (staged >= segFrames) flush();
    }
    function flush() {
      if (!staged) return;
      const all = new Int16Array(staged); let o = 0; for (const q of stage) { all.set(q, o); o += q.length; }
      stage = []; staged = 0;
      const blob = new Blob([all.buffer]); eng.segs.push(blob);
      const s = seq++;
      if (eng.persistOk) {
        putSeg(eng.sid, s, { blob, part: 0 }).then(() => putMeta(Object.assign(meta, { frames: eng.frames }))).catch((e) => {
          eng.persistOk = false; onProblem && onProblem('storage', e);
        });
      }
    }
    eng.start = async () => {
      putMeta(meta).catch(() => { eng.persistOk = false; });
      zero = ctx.createGain(); zero.gain.value = 0; // 自分の声が返らないよう無音で経由
      try {
        await loadWorklet(ctx);
        node = new AudioWorkletNode(ctx, 'hibiki-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
        node.port.onmessage = (e) => { if (e.data === 'stopped') { if (eng._onStopped) eng._onStopped(); } else onBlock(e.data); };
        eng.usingWorklet = true;
      } catch (_) {
        node = ctx.createScriptProcessor(4096, 1, 1); // 古い端末向け
        node.onaudioprocess = (e) => {
          if (stopped) return;
          const d = e.inputBuffer.getChannelData(0), q = new Int16Array(d.length);
          for (let i = 0; i < d.length; i++) { let v = d[i]; v = v < -1 ? -1 : v > 1 ? 1 : v; q[i] = v < 0 ? v * 0x8000 : v * 0x7fff; }
          onBlock(q);
        };
      }
      src.connect(node); node.connect(zero); zero.connect(ctx.destination);
      eng.lastDataAt = performance.now();
    };
    // マイクが切れたときなどに、新しいマイクへつなぎ替える（録音は続く）
    eng.reconnect = (newSource) => { try { src.disconnect(node); } catch (_) {} src = newSource; src.connect(node); eng.lastDataAt = performance.now(); };
    eng.seconds = () => eng.frames / rate;
    // ここまでのかたまりを取り出す（「10分ごとに区切る」設定用）
    eng.cutPart = () => { flush(); const part = eng.segs.slice(cutAt); cutAt = eng.segs.length; return part; };
    eng.partFrames = () => eng.segs.slice(cutAt).reduce((a, b) => a + (b.size >> 1), 0) + staged;
    eng.stop = () => new Promise((res) => {
      const finish = () => {
        stopped = true;
        try { src.disconnect(node); } catch (_) {}
        try { node.disconnect(); } catch (_) {}
        try { zero.disconnect(); } catch (_) {}
        flush();
        meta.frames = eng.frames; meta.state = 'stopped';
        putMeta(meta).catch(() => {});
        res({ sid: eng.sid, kind: 'pcm', rate, frames: eng.frames, segs: eng.segs.slice(cutAt), allSegs: eng.segs });
      };
      if (eng.usingWorklet) { eng._onStopped = finish; node.port.postMessage('stop'); setTimeout(() => { if (!stopped) finish(); }, 800); }
      else finish();
    });
    return eng;
  }

  // 圧縮（MediaRecorder）で録る。マイクが変わったら新しい「パート」として続ける
  function createMedia({ stream, name, onProblem }) {
    const eng = { kind: 'media', sid: newSid(), segs: [], lastDataAt: 0, persistOk: true, mime: '', startedAt: 0, pausedMs: 0 };
    let rec = null, part = 0, seq = 0, onStopped = null, stopping = false;
    const meta = { sid: eng.sid, kind: 'media', mime: '', state: 'recording', startedAt: Date.now(), name: name || '' };
    const pickMime = () => { for (const t of ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm']) if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) return t; return ''; };
    function startOn(st) {
      const opts = { audioBitsPerSecond: 64000 }, mt = pickMime(); if (mt) opts.mimeType = mt;
      try { rec = new MediaRecorder(st, opts); } catch (_) { rec = new MediaRecorder(st); }
      const myPart = part;
      rec.ondataavailable = (e) => {
        if (!e.data || !e.data.size) return;
        eng.mime = eng.mime || e.data.type || rec.mimeType || 'audio/webm'; meta.mime = eng.mime;
        eng.segs.push({ part: myPart, blob: e.data }); eng.lastDataAt = performance.now();
        if (eng.persistOk) putSeg(eng.sid, seq++, { blob: e.data, part: myPart }).then(() => putMeta(meta)).catch((er) => { eng.persistOk = false; onProblem && onProblem('storage', er); });
      };
      rec.onstop = () => { if (onStopped && stopping) onStopped(); };
      rec.start(SEG_SEC * 1000);
    }
    eng.start = async () => { putMeta(meta).catch(() => { eng.persistOk = false; }); eng.startedAt = performance.now(); startOn(stream); eng.lastDataAt = performance.now(); };
    eng.reconnect = (newStream) => { try { if (rec && rec.state !== 'inactive') rec.stop(); } catch (_) {} part++; startOn(newStream); };
    eng.seconds = () => (performance.now() - eng.startedAt) / 1000;
    eng.stop = () => new Promise((res) => {
      stopping = true;
      onStopped = () => { meta.state = 'stopped'; putMeta(meta).catch(() => {}); res({ sid: eng.sid, kind: 'media', mime: eng.mime, segs: eng.segs }); };
      try { if (rec && rec.state !== 'inactive') rec.stop(); else onStopped(); } catch (_) { onStopped(); }
    });
    return eng;
  }

  // 復元：端末に残っているかたまりを集める
  async function assemble(sid) {
    const metas = await allMeta(), m = metas.find(x => x.sid === sid); if (!m) return null;
    const segs = await getSegs(sid);
    if (m.kind === 'pcm') { const blobs = segs.map(s => s.blob); return { meta: m, blobs, wav: wavFromSegs(blobs, m.rate), frames: blobs.reduce((a, b) => a + (b.size >> 1), 0) }; }
    const parts = []; segs.forEach(s => { (parts[s.part] = parts[s.part] || []).push(s.blob); });
    return { meta: m, parts: parts.filter(Boolean).map(p => new Blob(p, { type: m.mime || p[0].type || 'audio/webm' })) };
  }

  window.HibikiRecorder = { createPcm, createMedia, pending, assemble, discard, discardAllExcept, setState, wavFromSegs, wavHeader, bufferFromSegs, SEG_SEC };
})();
