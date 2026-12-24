// Hibiki の動作確認（スモークテスト）
// 使い方: playwright を入れた環境で  node tests/smoke.cjs
// （グローバルに入っている場合は NODE_PATH=$(npm root -g) node tests/smoke.cjs）
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(__dirname, '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wav': 'audio/wav' };

function serve() {
  return new Promise((res) => {
    const srv = http.createServer((req, rsp) => {
      let p = decodeURIComponent(req.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
      const f = path.join(ROOT, p);
      if (!f.startsWith(ROOT) || !fs.existsSync(f)) { rsp.writeHead(404); rsp.end(); return; }
      rsp.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(rsp);
    }).listen(0, '127.0.0.1', () => res(srv));
  });
}
// テスト用の音（しゃべり風＋演奏風）を WAV で作る
function makeWav(file) {
  const sr = 16000, out = [];
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const harm = (f, t, amp, glide = 0, att = .03, rel = .05) => {
    const n = Math.floor(sr * t); let ph = 0;
    for (let i = 0; i < n; i++) { const tt = i / sr; ph += 2 * Math.PI * f * (1 + glide * tt / t) / sr; const env = Math.min(1, tt / att) * Math.min(1, (t - tt) / rel); out.push(amp * env * (Math.sin(ph) + .5 * Math.sin(2 * ph) + .3 * Math.sin(3 * ph)) / 1.8); }
  };
  const sil = (t) => { for (let i = 0; i < sr * t; i++) out.push((rnd() - .5) * .004); };
  sil(1); const end1 = out.length + sr * 4; while (out.length < end1) { harm(100 + rnd() * 120, .1 + rnd() * .12, .35, rnd() * .6 - .3, .015, .03); sil(.04 + rnd() * .08); }
  const notes = [392, 440, 494, 523]; for (let k = 0; k < 14; k++) harm(notes[k % 4], .5, .45);
  sil(1);
  const b = Buffer.alloc(44 + out.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + out.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(out.length * 2, 40);
  out.forEach((v, i) => b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), 44 + i * 2));
  fs.writeFileSync(file, b);
}

(async () => {
  const srv = await serve(), url = `http://127.0.0.1:${srv.address().port}/index.html`;
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'hibiki-')), wav = path.join(tmp, 'mix.wav'); makeWav(wav);
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  let fails = 0; const ok = (cond, label, extra = '') => { console.log(`${cond ? '✓' : '✗'} ${label}${extra ? '  ' + extra : ''}`); if (!cond) fails++; };
  const newPage = async (init) => {
    const ctx = await b.newContext({ ...devices['iPhone 13'], permissions: ['microphone'], acceptDownloads: true });
    await ctx.addInitScript(init || (() => { localStorage.setItem('hibiki.guided', '1'); }));
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message)); p.on('dialog', d => d.accept());
    await p.goto(url); await p.evaluate(() => { Object.defineProperty(navigator, 'share', { value: undefined }); });
    p.C = (sel) => p.evaluate(s => document.querySelector(s).click(), sel);
    p.T = (sel) => p.evaluate(s => { const e = document.querySelector(s); return (e.innerText || e.textContent).trim(); }, sel);
    return p;
  };
  try {
    const p = await newPage();
    ok((await p.title()).includes('Hibiki'), '起動する');
    // 録音
    await p.C('#recBtn'); await p.waitForTimeout(3000); await p.C('#recBtn'); await p.waitForTimeout(1800);
    ok(/00:0[23]\./.test(await p.T('#timer')), '録音できる', await p.T('#timer'));
    ok((await p.T('#saveState')).includes('まだ保存'), '未保存の表示');
    // 保存
    const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), p.C('#saveBtn')]);
    ok(/\.mp3$/.test(dl.suggestedFilename()), 'MP3で保存できる', dl.suggestedFilename());
    await p.waitForTimeout(400);
    ok((await p.T('#saveState')).includes('保存ずみ'), '保存ずみの表示');
    await p.C('#spOk');
    // 読み込み → 編集
    await p.setInputFiles('#importFile', wav); await p.waitForTimeout(1200);
    await p.C('.lib-item button[title="編集画面で開く"]'); await p.waitForTimeout(1500);
    ok((await p.T('#tEnd')).startsWith('0:1'), '読み込んだ音を開ける', await p.T('#tEnd'));
    await p.C('#zoomIn'); ok((await p.T('#zoomLbl')).includes('倍'), '拡大できる'); await p.C('#zoomOut');
    await p.C('#musicBtn'); await p.waitForFunction(() => !document.getElementById('musicCands').classList.contains('hidden'), null, { timeout: 30000 });
    const mc = await p.T('#musicCands'); ok(/1か所/.test(mc), '演奏っぽい所を1か所見つける', mc.split('\n')[2] || '');
    await p.C('#curFwd'); ok((await p.T('#curTime')) === '0:01.00', '再生位置を動かせる', await p.T('#curTime'));
    await p.evaluate(() => { document.getElementById('fxTry').checked = false; });
    await p.C('[data-fx="room"]'); await p.waitForTimeout(1500);
    ok((await p.evaluate(() => document.getElementById('fxNote').textContent)).includes('かけました'), 'エフェクトをかけられる');
    await p.C('[data-fx="ensemble"]'); await p.waitForTimeout(2500);
    ok((await p.evaluate(() => document.getElementById('fxNote').textContent)).includes('合奏を聴きやすく'), '「合奏を聴きやすく」をかけられる');
    await p.C('.kp-b[data-key="1"]'); await p.C('#kpApply'); await p.waitForTimeout(2500);
    ok((await p.evaluate(() => document.getElementById('kpNote').textContent)).includes('キー+1'), 'キーを変えられる');
    // きせかえ・練習
    await p.C('[data-go=look]'); await p.C('[data-preset="0"]'); await p.waitForTimeout(300);
    ok(await p.evaluate(() => document.documentElement.dataset.skin === 'yumekawa'), 'きせかえできる');
    await p.C('[data-go=practice]'); await p.C('#droneBtn'); await p.waitForTimeout(200);
    ok((await p.evaluate(() => document.getElementById('droneNote').textContent)).includes('鳴らしています'), '基準音を鳴らせる'); await p.C('#droneBtn');
    // バックアップ
    await p.C('[data-go=lib]'); const [bk] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), p.C('#libBackupBtn')]);
    const zip = path.join(tmp, 'bk.zip'); await bk.saveAs(zip); ok(fs.statSync(zip).size > 1000, 'バックアップを書き出せる');
    ok(p.errs.length === 0, 'エラーが出ない', p.errs.join(' / '));
    // 別の端末に読み込み
    const q = await newPage(); await q.setInputFiles('#importFile', zip); await q.waitForTimeout(2000);
    ok((await q.evaluate(() => document.querySelectorAll('.lib-item').length)) >= 2, 'バックアップを読み込める');
    ok(q.errs.length === 0, 'エラーが出ない（読み込み側）', q.errs.join(' / '));
  } catch (e) { console.log('✗ 途中で失敗:', e.message); fails++; }
  await b.close(); srv.close();
  console.log(fails ? `\n${fails} 件 失敗` : '\nすべて成功'); process.exit(fails ? 1 : 0);
})();
