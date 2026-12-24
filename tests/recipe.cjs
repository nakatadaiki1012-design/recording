// Hibiki 「区間レシピ（整音オートメーション）」のテスト
// 使い方: NODE_PATH=$(npm root -g) node tests/recipe.cjs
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
const SR = 44100, SEC = 160;
// 合奏っぽいテスト音：和音（3音）＋高い倍音、1.5秒ごとに音量が上下する。ピークは約 −3dBFS
function makeSrc(file) {
  const n = SR * SEC, d = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / SR, env = 0.55 + 0.25 * Math.sin(2 * Math.PI * t / 1.5); d[i] = env * (0.32 * Math.sin(2 * Math.PI * 262 * t) + 0.24 * Math.sin(2 * Math.PI * 330 * t) + 0.18 * Math.sin(2 * Math.PI * 392 * t) + 0.08 * Math.sin(2 * Math.PI * 3600 * t) + 0.05 * Math.sin(2 * Math.PI * 7000 * t)); }
  writeWav(file, d); return d;
}
function writeWav(file, d) {
  const b = Buffer.alloc(44 + d.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + d.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(d.length * 2, 40);
  for (let i = 0; i < d.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(d[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(file, b);
}
function readWav(file) { const b = fs.readFileSync(file), n = b.readUInt32LE(40) / 2, d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = b.readInt16LE(44 + i * 2) / 32768; return { d, sr: b.readUInt32LE(24) }; }
const maxJump = (d, a, b) => { let m = 0; for (let i = Math.max(1, a); i < Math.min(d.length, b); i++) m = Math.max(m, Math.abs(d[i] - d[i - 1])); return m; };
const peakDb = (d) => { let p = 0; for (const v of d) p = Math.max(p, Math.abs(v)); return 20 * Math.log10(p); };

(async () => {
  const srv = await serve(), url = `http://127.0.0.1:${srv.address().port}/index.html`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hibiki-recipe-')), srcFile = path.join(tmp, 'band.wav'); const src = makeSrc(srcFile);
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  let fails = 0; const ok = (c, l, x = '') => { console.log(`${c ? '✓' : '✗'} ${l}${x ? '  ' + x : ''}`); if (!c) fails++; };
  try {
    const ctx = await b.newContext({ ...devices['iPhone 13'], acceptDownloads: true });
    await ctx.addInitScript(() => { localStorage.setItem('hibiki.guided', '1'); localStorage.setItem('hibiki.fmt', 'wav'); localStorage.setItem('hibiki.look', JSON.stringify({ chara: 'none' })); });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
    await p.goto(url); await p.evaluate(() => { Object.defineProperty(navigator, 'share', { value: undefined }); });
    const C = (s) => p.evaluate(x => document.querySelector(x).click(), s);
    const T = (s) => p.evaluate(x => { const e = document.querySelector(x); return (e.innerText || e.textContent).trim(); }, s);
    // --- レシピの読み込み・点検（計算部分だけ）---
    const parsed = await p.evaluate(async () => {
      const R = window.HibikiRecipe, sample = await (await fetch('samples/recipe-sample.json')).text();
      const a = R.parse(sample), bad = R.parse({ regions: [{ start: '01:00', end: '01:05', type: 'pitch', params: { cents: 120 } }, { start: '02:00', end: '02:10', type: 'tempo', enabled: true, params: { tempoPct: 120 } }, { start: 'abc', end: '1:00', type: 'eq' }, { start: '0:10', end: '0:20', type: 'reverb' }] });
      const m = R.makeTimeMap([{ a: 10, b: 20, newLen: 12 }]);
      return { n: a.recipe.regions.length, pitchOn: a.recipe.regions.find(r => r.type === 'pitch').enabled, tempoOn: a.recipe.regions.find(r => r.type === 'tempo').enabled, warnA: a.warnings.length,
        badN: bad.recipe.regions.length, cents: bad.recipe.regions[0].params.cents, cOn: bad.recipe.regions[0].enabled, tempo: bad.recipe.regions[1].params.tempoPct, warns: bad.warnings,
        tc: [R.parseTC('01:30'), R.parseTC('1:30.5'), R.parseTC(90), R.fmtTC(90.25)], map: [m.toOut(5), m.toOut(15), m.toOut(30), m.toSrc(32), m.toSrc(16)] };
    });
    ok(parsed.n === 6 && parsed.warnA === 0, 'サンプル JSON（6区間）を読み込める');
    ok(!parsed.pitchOn && !parsed.tempoOn, 'サンプルの音程・テンポ補正は初期 OFF');
    ok(parsed.badN === 2 && parsed.cents === 50 && parsed.tempo === 106 && parsed.cOn === false, '上限を超えた値は上限に直し（±50セント・±6%）、音程は指定がなければ OFF', `${parsed.cents}セント / ${parsed.tempo}%`);
    ok(parsed.warns.length === 4, '読めない時刻・知らない種別は飛ばして注意を出す', parsed.warns.join(' | '));
    ok(JSON.stringify(parsed.tc) === JSON.stringify([90, 90.5, 90, '01:30.3']) || JSON.stringify(parsed.tc) === JSON.stringify([90, 90.5, 90, '01:30.2']), 'mm:ss の読み書き', JSON.stringify(parsed.tc));
    ok(JSON.stringify(parsed.map) === JSON.stringify([5, 16, 32, 30, 15]), 'テンポ区間の時刻の対応（元⇄加工後）', JSON.stringify(parsed.map));
    // --- 音源を開いてサンプルレシピ（音程・テンポ OFF）---
    await p.setInputFiles('#openFile', srcFile); await p.waitForTimeout(2500);
    await p.evaluate(() => { document.getElementById('rcCard').open = true; document.getElementById('rcJsonBox').open = true; });
    await C('#rcSample'); await p.waitForTimeout(500);
    ok((await p.evaluate(() => document.querySelectorAll('#rcList .rc-item').length)) === 6, 'タイムラインと区間の一覧に6区間が出る');
    await C('#rcRender'); await p.waitForFunction(() => document.querySelector('#rcReport table'), null, { timeout: 60000 });
    const rows = await p.evaluate(() => document.querySelectorAll('#rcReport table tr').length - 1);
    ok(rows === 3, 'ON の区間（EQ・EQ・音量）だけ処理してレポートに出る', `${rows}行`);
    ok(/クリッピング（0dBFS以上）：元 0・加工後 0/.test(await T('#rcReport')), 'クリッピングの有無がレポートに出る');
    const save = async (name) => { const [dl] = await Promise.all([p.waitForEvent('download'), C('#rcExport')]); const f = path.join(tmp, name); await dl.saveAs(f); await C('#spOk'); return readWav(f).d; };
    const out1 = await save('out1.wav');
    ok(out1.length === src.length, '音程・テンポが OFF なら長さはそのまま', `${(out1.length / SR).toFixed(2)}秒`);
    // 区間の外は元のまま（WAV の16bit化の誤差だけ）
    const same = (a, e) => { let m = 0; for (let i = Math.round(a * SR); i < Math.round(e * SR); i++) m = Math.max(m, Math.abs(out1[i] - src[i])); return m; };
    ok(same(20, 44) < 1e-4 && same(72, 159) < 1e-4, '区間の外の音は1サンプルも変わらない（非破壊）', `差の最大 ${same(20, 44).toExponential(1)}`);
    ok(same(1, 17) > 0.01, '区間の中は処理されている');
    // 境目（18秒・45秒・70秒）にプチッという段差が出ていない
    const jumps = [18, 45, 70].map(t => maxJump(out1, Math.round((t - 0.05) * SR), Math.round((t + 0.05) * SR)) / maxJump(src, Math.round((t - 0.05) * SR), Math.round((t + 0.05) * SR)));
    ok(jumps.every(j => j < 1.3), '区間の境目にプチノイズが出ない（クロスフェード）', jumps.map(j => '×' + j.toFixed(2)).join(' '));
    // --- 元（Bypass）⇄ 加工後 の切り替え ---
    await p.evaluate(() => document.querySelector('[data-id="lowmid-gain"] [data-act="toSel"]').click());
    await C('#rcPlay'); await p.waitForTimeout(700);
    await C('#rcAB [data-ab="src"]'); await p.waitForTimeout(400);
    const pos = await T('#rcPos');
    ok(/再生中：元（Bypass） 00:4[56]/.test(pos), '再生しながら元（Bypass）に切り替えても、同じ場所から続く', pos);
    await C('#rcAB [data-ab="out"]'); await C('#rcPlay');
    // --- 音程・テンポを ON（テンポ 98.5% → 15秒が 15.228秒に）---
    for (const id of ['pitch-check', 'tempo-rush']) await p.evaluate((id) => { const c = document.querySelector(`[data-id="${id}"] [data-k="enabled"]`); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); }, id);
    ok((await T('#rcRender')).includes('作り直す'), 'レシピを変えると「作り直す」になり、古い加工後は使わない');
    await C('#rcRender'); await p.waitForFunction(() => document.querySelectorAll('#rcReport table tr').length === 6, null, { timeout: 90000 });
    const out2 = await save('out2.wav');
    const grow = (out2.length - src.length) / SR;
    ok(Math.abs(grow - 15 * (100 / 98.5 - 1)) < 0.02, 'テンポ 98.5% で区間が計算どおり長くなる', `+${grow.toFixed(3)}秒（計算 +${(15 * (100 / 98.5 - 1)).toFixed(3)}秒）`);
    const rep2 = await T('#rcReport'); ok(/加工後 02:05\.0〜02:20\.2/.test(rep2), 'レポートに加工後の時刻のずれが出る', (rep2.match(/加工後 [0-9:.〜]+/g) || []).join(' '));
    const jt = [125, 140.23].map(t => maxJump(out2, Math.round((t - 0.05) * SR), Math.round((t + 0.05) * SR)) / maxJump(src, Math.round((Math.min(t, 140) - 0.05) * SR), Math.round((Math.min(t, 140) + 0.05) * SR)));
    ok(jt.every(j => j < 1.5), 'テンポ区間の境目もプチノイズが出ない', jt.map(j => '×' + j.toFixed(2)).join(' '));
    ok(/音程 −5セント/.test(await T('#rcReport')), '音程補正の区間がレポートに出る');
    // --- 音割れの見張り：+6dB を入れてわざと 0dBFS を超えさせる ---
    await p.evaluate(() => { const i = document.querySelector('[data-id="lowmid-gain"] [data-p="toDb"]'); i.value = 6; i.dispatchEvent(new Event('change', { bubbles: true })); const f = document.querySelector('[data-id="lowmid-gain"] [data-p="fromDb"]'); f.value = 6; f.dispatchEvent(new Event('change', { bubbles: true })); });
    await C('#rcRender'); await p.waitForFunction(() => /クリッピング（0dBFS以上）：元 0・加工後 [1-9]/.test(document.getElementById('rcReport').textContent), null, { timeout: 90000 });
    ok(true, '0dBFS を超えるとレポートに警告が出る', (await T('#rcReport .rc-sum')).split('\n')[1]);
    const out3 = await save('out3.wav');
    ok(peakDb(out3) <= -0.95, '書き出しのピーク保護で −1dBFS におさまる', `${peakDb(out3).toFixed(2)}dBFS`);
    // --- 元の音は変わっていない（編集画面の長さ）、反映すると元に戻すで取り消せる ---
    await C('#resetBtn'); const before = await T('#tEnd');
    await C('#rcApply'); await p.waitForTimeout(800);
    const applied = await T('#tEnd'); await C('#fxUndo'); await p.waitForTimeout(500);
    ok(before === '2:40.00' && applied !== before && (await T('#tEnd')) === before, '「編集画面に反映」は元に戻すで取り消せる（それまで元の音は変わらない）', `${before} → ${applied} → ${await T('#tEnd')}`);
    ok((await p.evaluate(() => [...document.querySelectorAll('#rcList [data-k="enabled"]')].every(c => !c.checked))), '反映したあとは二重にかからないよう区間がすべて OFF');
    ok(errs.length === 0, 'エラーが出ない', errs.join(' / '));
  } catch (e) { console.log('✗ 途中で失敗:', e.message); fails++; }
  await b.close(); srv.close();
  console.log(fails ? `\n${fails} 件 失敗` : '\nすべて成功'); process.exit(fails ? 1 : 0);
})();
