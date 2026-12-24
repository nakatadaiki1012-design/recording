// Hibiki 「音源を開いて加工・保存」のテスト（ステレオのまま扱えるか）
// 使い方: NODE_PATH=$(npm root -g) node tests/open.cjs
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
// 左 440Hz・右 660Hz のステレオ WAV
function stereoWav(file, sec) {
  const sr = 44100, n = sr * sec, b = Buffer.alloc(44 + n * 4);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { b.writeInt16LE(Math.round(9000 * Math.sin(2 * Math.PI * 440 * i / sr)), 44 + i * 4); b.writeInt16LE(Math.round(9000 * Math.sin(2 * Math.PI * 660 * i / sr)), 46 + i * 4); }
  fs.writeFileSync(file, b);
}
// WAV を読んで、チャンネル数・サンプリング周波数・各チャンネルでいちばん強い周波数を返す
function analyzeWav(file) {
  const b = fs.readFileSync(file), ch = b.readUInt16LE(22), sr = b.readUInt32LE(24), n = b.readUInt32LE(40) / 2 / ch;
  const freq = [], a = Math.floor(n * .2), len = Math.min(8192, Math.floor(n * .4));
  for (let c = 0; c < ch; c++) {
    const x = new Float64Array(len); for (let i = 0; i < len; i++) x[i] = b.readInt16LE(44 + ((a + i) * ch + c) * 2) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / len));
    let best = 0, bf = 0;
    for (let f = 200; f <= 2000; f += 2) { // 2Hz きざみで調べる
      let re = 0, im = 0; const w = 2 * Math.PI * f / sr;
      for (let i = 0; i < len; i++) { re += x[i] * Math.cos(w * i); im -= x[i] * Math.sin(w * i); }
      const m = re * re + im * im; if (m > best) { best = m; bf = f; }
    }
    freq.push(bf);
  }
  return { ch, sr, sec: n / sr, freq };
}
(async () => {
  const srv = await serve(), url = `http://127.0.0.1:${srv.address().port}/index.html`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hibiki-open-')), src = path.join(tmp, 'stereo.wav'); stereoWav(src, 3);
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  let fails = 0; const ok = (c, l, x = '') => { console.log(`${c ? '✓' : '✗'} ${l}${x ? '  ' + x : ''}`); if (!c) fails++; };
  try {
    const ctx = await b.newContext({ ...devices['iPhone 13'], acceptDownloads: true });
    await ctx.addInitScript(() => { localStorage.setItem('hibiki.guided', '1'); localStorage.setItem('hibiki.fmt', 'wav'); });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
    await p.goto(url); await p.evaluate(() => { Object.defineProperty(navigator, 'share', { value: undefined }); });
    const C = (s) => p.evaluate(x => document.querySelector(x).click(), s);
    const T = (s) => p.evaluate(x => { const e = document.querySelector(x); return (e.innerText || e.textContent).trim(); }, s);
    const val = (s) => p.evaluate(x => document.querySelector(x).value, s);
    ok(await p.evaluate(() => !!document.querySelector('[data-tab="rec"] .open-src')), '録音画面に「音源ファイルを開く」がある');
    await p.setInputFiles('#openFile', src); await p.waitForTimeout(1500);
    ok((await T('#tEnd')) === '0:03.00', '音源を開ける', await T('#tEnd'));
    ok(await p.evaluate(() => !document.getElementById('chBadge').classList.contains('hidden')), 'ステレオと表示される');
    ok((await val('#nameInput')) === 'stereo', '名前が元のファイル名になる', await val('#nameInput'));
    await p.evaluate(() => { document.getElementById('fxTry').checked = false; });
    await C('[data-fx="revhall"]'); await p.waitForTimeout(2000);
    ok((await val('#nameInput')) === 'stereo_ホール', 'エフェクト名が名前に付く', await val('#nameInput'));
    for (let i = 0; i < 12; i++) await C('.kp-b[data-key="1"]');
    await C('#kpApply'); await p.waitForTimeout(4000);
    ok((await val('#nameInput')).startsWith('stereo_ホール_キー+12'), 'キー変更も名前に付く', await val('#nameInput'));
    const [dl] = await Promise.all([p.waitForEvent('download'), C('#saveBtn')]);
    const out = path.join(tmp, 'out.wav'); await dl.saveAs(out);
    const w = analyzeWav(out);
    ok(w.ch === 2, 'ステレオのまま保存される', `${w.ch}チャンネル・${w.sr}Hz・${w.sec.toFixed(1)}秒`);
    ok(Math.abs(w.freq[0] - 880) <= 8 && Math.abs(w.freq[1] - 1320) <= 12, '左右それぞれ1オクターブ上になっている（左440→880・右660→1320）', `左${w.freq[0]}Hz・右${w.freq[1]}Hz`);
    ok(w.sec > 3.5, 'リバーブの余韻も入っている', `${w.sec.toFixed(1)}秒`);
    await C('#spOk');
    // MP3 もステレオで
    await p.evaluate(() => document.querySelector('.fmt[data-fmt="mp3"]').click());
    const [dm] = await Promise.all([p.waitForEvent('download'), C('#saveBtn')]);
    const mp = path.join(tmp, 'out.mp3'); await dm.saveAs(mp);
    const mb = fs.readFileSync(mp); let k = 0; while (k < mb.length - 4 && !(mb[k] === 0xFF && (mb[k + 1] & 0xE0) === 0xE0)) k++;
    ok(((mb[k + 3] >> 6) & 3) !== 3, 'MP3 もステレオで保存される');
    await C('#spOk');
    // ドラッグ＆ドロップで開く（パソコン）
    const b64 = fs.readFileSync(src).toString('base64');
    await p.evaluate((b64) => {
      const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0)), f = new File([bin], 'drop.wav', { type: 'audio/wav' });
      const dt = new DataTransfer(); dt.items.add(f);
      document.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
      document.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, b64);
    await p.waitForTimeout(1500);
    ok((await val('#nameInput')) === 'drop', 'ドラッグ＆ドロップでも開ける', await val('#nameInput'));
    ok(errs.length === 0, 'エラーが出ない', errs.join(' / '));
  } catch (e) { console.log('✗ 途中で失敗:', e.message); fails++; }
  await b.close(); srv.close();
  console.log(fails ? `\n${fails} 件 失敗` : '\nすべて成功'); process.exit(fails ? 1 : 0);
})();
