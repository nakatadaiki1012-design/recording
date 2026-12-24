// Hibiki — MP3 変換（画面を止めないよう、裏側で動く）。chs は [モノラル] か [左, 右]
/* global lamejs */
importScripts('vendor/lame.min.js');
self.onmessage = (e) => {
  const { id, chs, sr, kbps } = e.data;
  const enc = new lamejs.Mp3Encoder(chs.length, sr, kbps), out = [], block = 1152, n = chs[0].length;
  let last = 0;
  for (let i = 0; i < n; i += block) {
    const end = Math.min(i + block, n);
    const mp3 = chs.length > 1 ? enc.encodeBuffer(chs[0].subarray(i, end), chs[1].subarray(i, end)) : enc.encodeBuffer(chs[0].subarray(i, end));
    if (mp3.length) out.push(new Uint8Array(mp3));
    if (i - last > sr * 2) { last = i; self.postMessage({ id, progress: i / n }); }
  }
  const fin = enc.flush(); if (fin.length) out.push(new Uint8Array(fin));
  self.postMessage({ id, done: true, chunks: out });
};
