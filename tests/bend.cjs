// Hibiki 「ピッチベンド（場所を決めて）」のテスト
// 使い方: NODE_PATH=$(npm root -g) node tests/bend.cjs
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(__dirname, '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const serve = () => new Promise((res) => {
  const srv = http.createServer((req, rsp) => {
    let p = decodeURIComponent(req.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { rsp.writeHead(404); rsp.end(); return; }
    rsp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(rsp);
  }).listen(0, '127.0.0.1', () => res(srv));
});
// ラ(440) → 高すぎるラ(452Hz：+46セント) → ラ(440)。音の間に短い無音
function notesWav(file) {
  const sr = 44100, freqs = [440, 452, 440], note = sr, gap = Math.round(sr * 0.06), n = freqs.length * (note + gap);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  let o = 0, ph = 0;
  for (const f of freqs) {
    for (let i = 0; i < note; i++) { ph += 2 * Math.PI * f / sr; const env = Math.min(1, i / 600, (note - i) / 600); b.writeInt16LE(Math.round(env * 9000 * (Math.sin(ph) + .4 * Math.sin(2 * ph))), 44 + 2 * o++); }
    for (let i = 0; i < gap; i++) b.writeInt16LE(0, 44 + 2 * o++);
  }
  fs.writeFileSync(file, b);
  return { sr, noteSec: note / sr, gapSec: gap / sr };
}
// WAV の [a,b] 秒でいちばん強い周波数（1Hz きざみ、300〜600Hz）
function peakHz(file, a, e) {
  const b = fs.readFileSync(file), sr = b.readUInt32LE(24), ch = b.readUInt16LE(22), n = b.readUInt32LE(40) / 2 / ch;
  const s0 = Math.floor(a * sr), len = Math.min(n - s0, Math.floor((e - a) * sr));
  const x = new Float64Array(len); for (let i = 0; i < len; i++) x[i] = b.readInt16LE(44 + (s0 + i) * ch * 2) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / len));
  let best = 0, bf = 0;
  for (let f = 300; f <= 600; f += 0.5) { let re = 0, im = 0; const w = 2 * Math.PI * f / sr; for (let i = 0; i < len; i += 2) { re += x[i] * Math.cos(w * i); im -= x[i] * Math.sin(w * i); } const m = re * re + im * im; if (m > best) { best = m; bf = f; } }
  return { hz: bf, sec: n / sr };
}
(async () => {
  const srv = await serve(), url = `http://127.0.0.1:${srv.address().port}/index.html`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hibiki-bend-')), src = path.join(tmp, 'notes.wav'); const info = notesWav(src);
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  let fails = 0; const ok = (c, l, x = '') => { console.log(`${c ? '✓' : '✗'} ${l}${x ? '  ' + x : ''}`); if (!c) fails++; };
  try {
    const ctx = await b.newContext({ ...devices['iPhone 13'], acceptDownloads: true });
    await ctx.addInitScript(() => { localStorage.setItem('hibiki.guided', '1'); localStorage.setItem('hibiki.fmt', 'wav'); localStorage.setItem('hibiki.look', JSON.stringify({ chara: 'none' })); });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
    await p.goto(url); await p.evaluate(() => { Object.defineProperty(navigator, 'share', { value: undefined }); });
    const C = (s) => p.evaluate(x => document.querySelector(x).click(), s);
    const T = (s) => p.evaluate(x => { const e = document.querySelector(x); return (e.innerText || e.textContent).trim(); }, s);
    let bb, total;
    const pick = async () => { await p.evaluate(() => window.scrollTo(0, 0)); bb = await p.locator('#wave').boundingBox(); await p.mouse.click(bb.x + bb.width * (1.55 / total), bb.y + bb.height / 2); await C('#pbPick'); await p.waitForTimeout(600); };
    // 保存は「全部を選ぶ」にしてから（囲んだ所だけでなく全体を確かめるため）。保存のあとはまた真ん中の音を囲む
    const save = async (name) => { await C('#resetBtn'); const [dl] = await Promise.all([p.waitForEvent('download'), C('#saveBtn')]); const f = path.join(tmp, name); await dl.saveAs(f); await C('#spOk'); await pick(); return f; };
    await p.setInputFiles('#openFile', src); await p.waitForTimeout(1500);
    await p.evaluate(() => { document.getElementById('pbCard').open = true; document.getElementById('fxTry').checked = false; window.scrollTo(0, 0); });
    // ▼ を真ん中の音（約1.5秒）に動かす
    bb = await p.locator('#wave').boundingBox(); total = 3 * (info.noteSec + info.gapSec);
    await p.mouse.click(bb.x + bb.width * (1.55 / total), bb.y + bb.height / 2);
    ok(/^0:01\.[45]/.test(await T('#curTime')), '▼を真ん中の音に置ける', await T('#curTime'));
    await C('#pbPick'); await p.waitForTimeout(800);
    const s = await T('#tStart'), e = await T('#tEnd');
    const sv = parseFloat(s.split(':')[1]), ev = parseFloat(e.split(':')[1]);
    ok(sv > 0.95 && sv < 1.15 && ev > 2.0 && ev < 2.2, '「▼の位置の音を囲む」で真ん中の1音だけ囲める', `${s}〜${e}`);
    // 自動で音程を合わせる
    await C('#pbShapes [data-pb="auto"]'); await C('#pbApply'); await p.waitForTimeout(5000);
    ok(/ずれを直しました/.test(await T('#pbNote')), '自動で音程を合わせられる', await T('#pbNote'));
    const f1 = await save('auto.wav');
    const mid = peakHz(f1, 1.3, 1.8), first = peakHz(f1, 0.2, 0.8), third = peakHz(f1, 2.4, 2.9);
    ok(Math.abs(mid.hz - 442) <= 1.5, '高すぎた真ん中の音が、基準ピッチ（A=442Hz）にぴったり直る（452Hz→）', `${mid.hz}Hz`);
    ok(Math.abs(first.hz - 440) <= 1 && Math.abs(third.hz - 440) <= 1, '前後の音は変わらない', `${first.hz}Hz / ${third.hz}Hz`);
    ok(Math.abs(mid.sec - total) < 0.01, '長さは変わらない', `${mid.sec.toFixed(2)}秒`);
    // 元に戻して、一定に +100セント
    await C('#fxUndo'); await p.waitForTimeout(300);
    await C('#pbShapes [data-pb="up"]'); await C('#pbApply'); await p.waitForTimeout(4000);
    const f2 = await save('up.wav');
    const up = peakHz(f2, 1.3, 1.8);
    ok(Math.abs(up.hz - 452 * Math.pow(2, 1 / 12)) <= 3, '一定に+100セントでちょうど半音上がる', `${up.hz}Hz（期待 ${(452 * Math.pow(2, 1 / 12)).toFixed(1)}Hz）`);
    // ほかの曲げ方も長さが変わらずにかけられる
    for (const sh of ['scoop', 'rise', 'fall', 'vib', 'down']) {
      await C('#fxUndo'); await p.waitForTimeout(200); await pick();
      await C(`#pbShapes [data-pb="${sh}"]`); await C('#pbApply'); await p.waitForTimeout(3000);
      const note = await T('#pbNote'); await C('#resetBtn');
      ok((await T('#tEnd')) === '0:03.18' && note.includes('かけました'), `「${await T(`#pbShapes [data-pb="${sh}"]`)}」をかけられる（長さそのまま）`, await T('#tEnd'));
    }
    ok(errs.length === 0, 'エラーが出ない', errs.join(' / '));
  } catch (e) { console.log('✗ 途中で失敗:', e.message); fails++; }
  await b.close(); srv.close();
  console.log(fails ? `\n${fails} 件 失敗` : '\nすべて成功'); process.exit(fails ? 1 : 0);
})();
