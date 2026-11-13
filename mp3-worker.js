// Hibiki — MP3 変換（画面を止めないよう、裏側で動く）
/* global lamejs */
importScripts('vendor/lame.min.js');
self.onmessage = (e) => {
  const { id, pcm, sr, kbps } = e.data;
  const enc = new lamejs.Mp3Encoder(1, sr, kbps), out = [], block = 1152, n = pcm.length;
  let last = 0;
  for (let i = 0; i < n; i += block) {
    const mp3 = enc.encodeBuffer(pcm.subarray(i, Math.min(i + block, n)));
    if (mp3.length) out.push(new Uint8Array(mp3));
    if (i - last > sr * 2) { last = i; self.postMessage({ id, progress: i / n }); }
  }
  const end = enc.flush(); if (end.length) out.push(new Uint8Array(end));
  self.postMessage({ id, done: true, chunks: out });
};
