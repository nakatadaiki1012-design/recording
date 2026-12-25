// Hibiki 操作のしやすさ（スクロール・手順を減らす工夫）のテスト
// 使い方: NODE_PATH=$(npm root -g) node tests/ux.cjs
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
const SR = 44100, SEC = 20;
function writeWav(file, d) {
  const b = Buffer.alloc(44 + d.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + d.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(d.length * 2, 40);
  for (let i = 0; i < d.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(d[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(file, b);
}
const readWav = (f) => { const b = fs.readFileSync(f), n = b.readUInt32LE(40) / 2, d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = b.readInt16LE(44 + i * 2) / 32768; return d; };
// 1kHz 付近のエネルギー（簡単な DFT）
const band = (d, f) => { let re = 0, im = 0; const n = Math.min(d.length, SR * 4), o = SR * 2; for (let i = 0; i < n - o; i++) { re += d[o + i] * Math.cos(2 * Math.PI * f * i / SR); im += d[o + i] * Math.sin(2 * Math.PI * f * i / SR); } return Math.hypot(re, im); };

(async () => {
  const srv = await serve(), url = `http://127.0.0.1:${srv.address().port}/index.html`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hibiki-pl-')), file = path.join(tmp, 'band.wav');
  const d = new Float32Array(SR * SEC); for (let i = 0; i < d.length; i++) { const t = i / SR; d[i] = 0.3 * Math.sin(2 * Math.PI * 150 * t) + 0.3 * Math.sin(2 * Math.PI * 6000 * t); }
  writeWav(file, d);
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  let fails = 0; const ok = (c, l, x = '') => { console.log(`${c ? '✓' : '✗'} ${l}${x ? '  ' + x : ''}`); if (!c) fails++; };
  try {
    const ctx = await b.newContext({ ...devices['iPhone 13'], acceptDownloads: true });
    await ctx.addInitScript(() => { localStorage.setItem('hibiki.guided', '1'); localStorage.setItem('hibiki.fmt', 'wav'); localStorage.setItem('hibiki.look', JSON.stringify({ chara: 'none' })); });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', x => x.accept());
    await p.goto(url); await p.evaluate(() => { Object.defineProperty(navigator, 'share', { value: undefined }); });
    const C = (s) => p.evaluate(x => document.querySelector(x).click(), s);
    const T = (s) => p.evaluate(x => document.querySelector(x).textContent.trim(), s);
    // 音源を開く → 編集タブ
    await p.setInputFiles('#openFile', file); await p.waitForTimeout(1500);
    await C('.tabbar [data-go="edit"]'); await p.waitForTimeout(300);
    const vis = (s) => p.evaluate(x => { const e = document.querySelector(x), r = e.getBoundingClientRect(); return e.offsetParent !== null && r.top >= 0 && r.bottom <= innerHeight; }, s);
    ok(await vis('#dkSave') && await vis('#dkPlay'), 'スクロールしなくても「再生」「保存」が画面にある');
    ok(await p.evaluate(() => document.getElementById('dkUndo').disabled), 'まだ何もしていないときは「戻す」は押せない');
    // ジャンプ：押すとその機能だけ開いて、画面に入る
    await C('#edJump [data-j="rcCard"]'); await p.waitForTimeout(900);
    const st = await p.evaluate(() => ({ rc: document.getElementById('rcCard').open, fx: document.getElementById('fxCard').open, top: document.getElementById('rcCard').getBoundingClientRect().top }));
    ok(st.rc && !st.fx && st.top < 120, '「レシピ」を押すとレシピだけ開いて、そこへ移動する', JSON.stringify(st));
    await C('#edJump [data-j="fxCard"]'); await p.waitForTimeout(900);
    ok(await p.evaluate(() => document.getElementById('fxCard').open && !document.getElementById('rcCard').open), '別の機能を開くと、前の機能は自動でたたまれる');
    // エフェクトは種類の切り替えで、すぐ届く
    await p.evaluate(() => [...document.querySelectorAll('#fxCats button')].find(b => b.textContent === '響き').click());
    ok(await vis('[data-fx="revhall"]') || await p.evaluate(() => document.querySelector('[data-fx="revhall"]').offsetParent !== null) && !(await p.evaluate(() => document.querySelector('[data-fx="denoise"]').offsetParent !== null)), '「響き」を押すと響きのエフェクトだけ出る');
    const fxH = await p.evaluate(() => document.getElementById('fxCard').getBoundingClientRect().height);
    ok(fxH < 620, 'エフェクトのカードが1画面より短い', Math.round(fxH) + 'px');
    // エフェクト → 下のバーで戻す・保存
    await p.evaluate(() => { document.getElementById('fxTry').checked = false; }); await C('[data-fx="revhall"]');
    await p.waitForFunction(() => document.getElementById('fxNote').textContent.includes('かけました'), null, { timeout: 30000 });
    await p.waitForTimeout(300);
    ok(!(await p.evaluate(() => document.getElementById('dkUndo').disabled)), 'エフェクトをかけると下の「戻す」が押せる');
    await C('#dkPlay'); await p.waitForTimeout(500);
    ok((await T('#dkPlay')) === '■' && (await T('#dkTime')) !== '0:00.00', '下のバーで再生できる', await T('#dkTime'));
    await C('#dkPlay');
    const [dl] = await Promise.all([p.waitForEvent('download'), C('#dkSave')]); await p.waitForTimeout(600); await C('#spOk');
    ok(/\.wav$/.test(dl.suggestedFilename()) && (await T('#dkSave')) === '✓ 保存ずみ', '下のバーの「保存」1回で保存できる', dl.suggestedFilename());
    await C('#dkUndo'); await p.waitForTimeout(300);
    ok((await T('#dkSave')) === '💾 保存', '戻すと「まだ保存していない」に変わる');
    ok(errs.length === 0, 'エラーが出ない', errs.join(' / '));
  } catch (e) { console.log('✗ 途中で失敗:', e.message); fails++; }
  await b.close(); srv.close();
  console.log(fails ? `\n${fails} 件 失敗` : '\nすべて成功'); process.exit(fails ? 1 : 0);
})();
