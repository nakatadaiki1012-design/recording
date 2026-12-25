// Hibiki 保存タブの「再生・エフェクト画面」のテスト
// 使い方: NODE_PATH=$(npm root -g) node tests/player.cjs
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
    // 音源を開いて保存 → 保存タブに1件
    await p.setInputFiles('#openFile', file); await p.waitForTimeout(1500);
    await p.fill('#nameInput', 'テスト合奏');
    await Promise.all([p.waitForEvent('download'), C('#saveBtn')]); await p.waitForTimeout(500); await C('#spOk');
    await p.evaluate(() => document.querySelector('[data-tab-btn="lib"], .tabbar [data-tab="lib"]') && document.querySelector('[data-tab-btn="lib"], .tabbar [data-tab="lib"]').click());
    ok((await p.evaluate(() => document.querySelectorAll('#libList .lib-item').length)) === 1, '保存タブに1件ある');
    // 名前をタップ → 画面が開く
    await C('#libList .lib-item .meta'); await p.waitForFunction(() => /モノラル/.test(document.getElementById('plSub').textContent), null, { timeout: 15000 });
    ok(!(await p.evaluate(() => document.getElementById('plSheet').classList.contains('hidden'))), 'ファイル名をタップすると再生・エフェクト画面が開く', await T('#plName'));
    ok(/\/ 0:20\.00/.test(await T('#plTime')), '長さが出る', await T('#plTime'));
    ok((await T('#plPlay')) === '⏸', '開いたらすぐ再生が始まる（もう1回押さなくていい）');
    const fits = await p.evaluate(() => { const b = document.querySelector('.pl-body'); return [b.scrollHeight, b.clientHeight]; });
    ok(fits[0] <= fits[1] + 1, '画面をスクロールしなくても全部の操作が見える', fits.join(' / '));
    await C('#plToStart'); await p.waitForTimeout(1200);
    const t1 = await p.evaluate(() => parseFloat(document.getElementById('plTime').textContent.split(':')[1]));
    ok(t1 > 0.8 && t1 < 2, '再生すると時間が進む', t1 + '秒');
    await C('[data-pj="10"]'); await p.waitForTimeout(200);
    const t2 = await p.evaluate(() => parseFloat(document.getElementById('plTime').textContent.split(':')[1]));
    ok(t2 > 10.8 && t2 < 12.5, '+10秒で先へ進む', t2 + '秒');
    // 波形タップで移動（真ん中 → 10秒）
    await C('#plPlay');
    const box = await p.locator('#plWave').boundingBox();
    await p.mouse.click(box.x + box.width * 0.25, box.y + box.height / 2); await p.waitForTimeout(150);
    const t3 = await p.evaluate(() => parseFloat(document.getElementById('plTime').textContent.split(':')[1]));
    ok(t3 > 4.8 && t3 < 5.6, '波形をタップした場所から再生', t3 + '秒');
    ok((await T('#plPlay')) === '⏸', 'タップ後は再生中');
    // A-B くり返し
    await C('#plPlay'); await p.evaluate(() => { document.getElementById('plSeek').value = 2; document.getElementById('plSeek').dispatchEvent(new Event('change')); });
    await C('#plA'); await p.evaluate(() => { document.getElementById('plSeek').value = 3; document.getElementById('plSeek').dispatchEvent(new Event('change')); });
    await C('#plB'); await p.waitForTimeout(2500);
    const t4 = await p.evaluate(() => parseFloat(document.getElementById('plTime').textContent.split(':')[1]));
    ok(t4 >= 1.95 && t4 <= 3.05 && /A 0:02\.00 〜 B 0:03\.00/.test(await T('#plLoopNote')), 'A-B の間だけくり返す', `${t4}秒 / ${await T('#plLoopNote')}`);
    await C('#plLoopClear'); await C('#plPlay');
    // エフェクト：プリセット・スライダー・元の音との切り替え
    await C('[data-pp="ensemble"]');
    ok((await T('#plv_mid')) === '-2.5dB' && (await T('#plv_rev')) === '20%', 'プリセットでスライダーが変わる');
    await C('[data-pp="flat"]'); ok((await p.evaluate(() => document.getElementById('plSave').disabled)), 'エフェクトなしのときは「別に保存」は押せない');
    await p.evaluate(() => { const r = document.getElementById('pl_high'); r.value = -12; r.dispatchEvent(new Event('input')); });
    ok((await T('#plv_high')) === '-12dB', 'スライダーで高音を変えられる');
    await C('#plPlay'); await p.waitForTimeout(300); await C('#plAB [data-ab="src"]'); await p.waitForTimeout(200);
    ok(await p.evaluate(() => document.querySelector('#plAB [data-ab="src"]').classList.contains('on')), '再生中に「元の音」へ切り替えられる');
    await C('#plAB [data-ab="fx"]'); await C('#plPlay');
    // このエフェクトで別に保存 → 高音（6kHz）が小さく、低音（150Hz）はほぼそのまま。元のファイルは残る
    await C('#plSave'); await p.waitForFunction(() => document.querySelectorAll('#libList .lib-item').length === 2, null, { timeout: 30000 });
    const names = await p.evaluate(() => [...document.querySelectorAll('#libList .lib-item .nm')].map(x => x.textContent));
    ok(names.some(n => /テスト合奏_調整\.wav/.test(n)) && names.some(n => /テスト合奏\.wav$/.test(n)), '別のファイルとして保存され、元のファイルも残る', names.join(' / '));
    const blob = await p.evaluate(async () => { const req = indexedDB.open('recorderDB'); const db = await new Promise(r => { req.onsuccess = () => r(req.result); }); const all = await new Promise(r => { const q = db.transaction('library').objectStore('library').getAll(); q.onsuccess = () => r(q.result); }); const it = all.find(x => /_調整/.test(x.name)); return Array.from(new Uint8Array(await it.blob.arrayBuffer())); });
    fs.writeFileSync(path.join(tmp, 'out.wav'), Buffer.from(blob)); const out = readWav(path.join(tmp, 'out.wav'));
    const hi = 20 * Math.log10(band(out, 6000) / band(d, 6000)), lo = 20 * Math.log10(band(out, 150) / band(d, 150));
    ok(hi < -9 && Math.abs(lo) < 1.5, '保存したファイルにエフェクトがかかっている（高音 −12dB）', `6kHz ${hi.toFixed(1)}dB / 150Hz ${lo.toFixed(1)}dB`);
    // 閉じると止まる
    await C('#plPlay'); await p.waitForTimeout(200); await C('#plSheet .sheet-head [data-close]');
    ok(await p.evaluate(() => document.getElementById('plSheet').classList.contains('hidden')) && (await T('#plPlay')) === '▶', '閉じると再生が止まる');
    // 次に開いてもエフェクトの設定を覚えている
    await C('#libList .lib-item .meta'); await p.waitForTimeout(800);
    ok((await T('#plv_high')) === '-12dB', 'エフェクトの設定を覚えている');
    if (process.env.SHOT) { await C('[data-pp="ensemble"]'); await p.evaluate(() => { document.getElementById('plSeek').value = 7; document.getElementById('plSeek').dispatchEvent(new Event('change')); }); await p.waitForTimeout(300); await p.screenshot({ path: process.env.SHOT }); await p.evaluate(() => document.querySelector('.pl-body').scrollTop = 9999); await p.waitForTimeout(200); await p.screenshot({ path: process.env.SHOT.replace('.png', '2.png') }); }
    ok(errs.length === 0, 'エラーが出ない', errs.join(' / '));
  } catch (e) { console.log('✗ 途中で失敗:', e.message); fails++; }
  await b.close(); srv.close();
  console.log(fails ? `\n${fails} 件 失敗` : '\nすべて成功'); process.exit(fails ? 1 : 0);
})();
