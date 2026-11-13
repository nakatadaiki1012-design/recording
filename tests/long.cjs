// Hibiki 長時間録音の耐久テスト
// 使い方: NODE_PATH=$(npm root -g) node tests/long.cjs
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
// 長いテスト音（30分・16kHz）
function longWav(file, minutes) {
  const sr = 16000, n = sr * 60 * minutes, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) { const env = 0.3 + 0.3 * Math.sin(2 * Math.PI * i / (sr * 7)); b.writeInt16LE(Math.round(env * 12000 * Math.sin(2 * Math.PI * 440 * i / sr)), 44 + i * 2); }
  fs.writeFileSync(file, b);
}
// 録音の途中保存（IndexedDB）を数える
const segCount = (p) => p.evaluate(() => new Promise((res) => { const r = indexedDB.open('hibikiRec'); r.onsuccess = () => { try { const q = r.result.transaction('segs').objectStore('segs').count(); q.onsuccess = () => res(q.result); } catch (_) { res(0); } }; r.onerror = () => res(-1); }));

(async () => {
  const srv = await serve(), url = `http://127.0.0.1:${srv.address().port}/index.html`;
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  let fails = 0; const ok = (c, l, x = '') => { console.log(`${c ? '✓' : '✗'} ${l}${x ? '  ' + x : ''}`); if (!c) fails++; };
  const init = (extra) => {
    localStorage.setItem('hibiki.guided', '1');
    // テスト用：マイクと音の処理を外から操作できるようにしておく
    window.__streams = []; const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => { const s = await gum(c); window.__streams.push(s); return s; };
    const AC = window.AudioContext; window.AudioContext = function (...a) { const c = new AC(...a); window.__ctx = c; return c; }; window.AudioContext.prototype = AC.prototype;
    Object.assign(window, extra || {});
  };
  const open = async (ctx, extra) => {
    await ctx.addInitScript(init, extra);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message)); p.on('dialog', d => d.accept());
    await p.goto(url);
    p.C = (s) => p.evaluate(x => document.querySelector(x).click(), s);
    p.T = (s) => p.evaluate(x => { const e = document.querySelector(x); return (e.innerText || e.textContent).trim(); }, s);
    return p;
  };
  const mkctx = () => b.newContext({ ...devices['iPhone 13'], permissions: ['microphone'], acceptDownloads: true });
  try {
    // 1) 録音中に落ちても、次に開けば復元できる（高音質）
    let ctx = await mkctx(); let p = await open(ctx);
    await p.C('#recBtn'); await p.waitForTimeout(12500);
    const segs = await segCount(p); ok(segs >= 2, '録音しながら端末に途中保存している', `${segs}かたまり`);
    await p.close(); // 止めずに閉じる（＝落ちた）
    p = await open(ctx);
    await p.waitForTimeout(800);
    ok(await p.evaluate(() => !document.getElementById('recoverBar').classList.contains('hidden')), '次に開くと「復元」が出る', await p.T('#recoverText'));
    await p.C('#recoverBtn'); await p.waitForTimeout(2500);
    const end = await p.T('#tEnd'); ok(/^0:1[0-2]\./.test(end), '落ちる直前まで復元できる', end);
    ok((await p.evaluate(() => [...document.querySelectorAll('.lib-item .nm')].map(e => e.textContent).join())).includes('_復元.wav'), '復元した録音が保存一覧に入る');
    ok(await p.evaluate(() => document.getElementById('recoverBar').classList.contains('hidden')), '復元後は表示が消える');
    ok(p.errs.length === 0, 'エラーなし', p.errs.join(' / '));
    await ctx.close();

    // 2) マイクが切れても・音の処理が止められても、録音が続く
    ctx = await mkctx(); p = await open(ctx);
    await p.C('#recBtn'); await p.waitForTimeout(3000);
    await p.evaluate(() => { const t = window.__streams[window.__streams.length - 1].getAudioTracks()[0]; t.stop(); t.dispatchEvent(new Event('ended')); });
    await p.waitForTimeout(2500);
    const msg = await p.evaluate(() => document.getElementById('toast').textContent);
    ok(/つなぎ直しました/.test(msg), 'マイクが切れても自動でつなぎ直す', msg);
    await p.evaluate(() => window.__ctx.suspend()); await p.waitForTimeout(2500);
    ok(await p.evaluate(() => window.__ctx.state === 'running'), '音の処理が止められても自動で再開する');
    await p.waitForTimeout(2000);
    await p.C('#recBtn'); await p.waitForTimeout(2500);
    const len = await p.T('#tEnd'); ok(/^0:0[7-9]\./.test(len), 'つなぎ直しをはさんでも録音が続いている（約9秒）', len);
    ok(p.errs.length === 0, 'エラーなし', p.errs.join(' / '));
    await ctx.close();

    // 3) 軽量モード（圧縮）でも、落ちたら復元できる
    ctx = await mkctx(); p = await open(ctx);
    await p.evaluate(() => { const h = document.getElementById('hifi'); h.checked = false; h.dispatchEvent(new Event('change')); });
    await p.C('#recBtn'); await p.waitForTimeout(11500);
    await p.close(); p = await open(ctx); await p.waitForTimeout(800);
    ok(await p.evaluate(() => !document.getElementById('recoverBar').classList.contains('hidden')), '軽量モードでも「復元」が出る');
    await p.C('#recoverBtn'); await p.waitForTimeout(3000);
    const e2 = await p.T('#tEnd'); ok(/^0:(0[89]|1[01])\./.test(e2), '軽量モードの録音も復元できる', e2);
    ok(p.errs.length === 0, 'エラーなし', p.errs.join(' / '));
    await ctx.close();

    // 4) とても長い録音：編集用は軽く、元の音質のまま全体を保存できる（テストでは「長い」を5秒にして確認）
    ctx = await mkctx(); p = await open(ctx, { __hibikiLongEditSec: 5 });
    await p.C('#recBtn'); await p.waitForTimeout(7000); await p.C('#recBtn'); await p.waitForTimeout(2500);
    ok(await p.evaluate(() => !document.getElementById('saveOrig').classList.contains('hidden')), '「元の音質のまま全体を保存」が出る');
    const [dl] = await Promise.all([p.waitForEvent('download'), p.C('#saveOrig')]);
    const f = path.join(os.tmpdir(), 'orig.wav'); await dl.saveAs(f);
    const hdr = fs.readFileSync(f); const rate = hdr.readUInt32LE(24), secs = hdr.readUInt32LE(40) / 2 / rate;
    ok(rate >= 44100 && secs > 6, '元の音質（サンプリング周波数そのまま）で全体が保存される', `${rate}Hz・${secs.toFixed(1)}秒`);
    ok(p.errs.length === 0, 'エラーなし', p.errs.join(' / '));
    await ctx.close();

    // 5) 30分の録音でも、波形の拡大・スクロールが重くならない
    const lw = path.join(os.tmpdir(), 'long30.wav'); longWav(lw, 30);
    ctx = await mkctx(); p = await open(ctx);
    await p.setInputFiles('#importFile', lw); await p.waitForTimeout(3000);
    await p.C('.lib-item button[title="編集画面で開く"]'); await p.waitForFunction(() => document.getElementById('tEnd').textContent.startsWith('30:'), null, { timeout: 60000 });
    const ms = await p.evaluate(async () => {
      const t0 = performance.now();
      for (let i = 0; i < 3; i++) { document.getElementById('zoomIn').click(); document.getElementById('panR').click(); }
      for (let i = 0; i < 3; i++) document.getElementById('zoomOut').click();
      return performance.now() - t0;
    });
    ok(ms < 1500, '30分の録音で拡大・移動・縮小を9回しても速い', `${Math.round(ms)}ミリ秒`);
    ok(p.errs.length === 0, 'エラーなし', p.errs.join(' / '));
    await ctx.close();
  } catch (e) { console.log('✗ 途中で失敗:', e.message); fails++; }
  await b.close(); srv.close();
  console.log(fails ? `\n${fails} 件 失敗` : '\nすべて成功'); process.exit(fails ? 1 : 0);
})();
