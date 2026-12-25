(() => {
  'use strict';

  // 別ファイルの部品（lib/）
  const { makeZip, readZip, mimeOf } = window.HibikiZip;
  const { autoCorrelate, wsola, pitchBend, analyzeMusic, buildPeakCache } = window.HibikiDSP;

  // オフラインでも開けるように（https で開いたときだけ）
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
  }

  // ---------- 要素 ----------
  const $ = (id) => document.getElementById(id);
  const recBtn = $('recBtn'), timerEl = $('timer'), statusEl = $('status');
  const recCard = recBtn.closest('.card');
  const liveCanvas = $('live'), waveCanvas = $('wave'), waveEmpty = $('waveEmpty');
  const editCard = $('editCard'), saveCard = $('saveCard');
  const rangeEl = $('range'), hStart = $('hStart'), hEnd = $('hEnd'), fill = $('fill');
  const tStart = $('tStart'), tEnd = $('tEnd'), tLen = $('tLen');
  const autoBtn = $('autoBtn'), resetBtn = $('resetBtn'), playBtn = $('playBtn');
  const nameInput = $('nameInput'), saveBtn = $('saveBtn'), shareBtn = $('shareBtn');
  const saveGrid = $('saveGrid'), toastEl = $('toast');
  const tagBtns = Array.from(document.querySelectorAll('.tag'));
  const markBtn = $('markBtn'), markersEl = $('markers');
  const loopBtn = $('loopBtn'), analyzeCard = $('analyzeCard');
  const pitchBtn = $('pitchBtn'), pitchOut = $('pitchOut');
  const tempoBtn = $('tempoBtn'), tempoOut = $('tempoOut');
  const tunerBox = $('tuner'), tunerNote = $('tunerNote'), tunerNeedle = $('tunerNeedle'), tunerCents = $('tunerCents');
  const tunerBtn = $('tunerBtn'), addMarkBtn = $('addMarkBtn'), splitBtn = $('splitBtn');
  const playAllBtn = $('playAllBtn'), saveAllBtn = $('saveAllBtn');
  const metroBpmEl = $('metroBpm'), metroToggle = $('metroToggle'), countinEl = $('countin');
  const restoreBar = $('restoreBar'), restoreText = $('restoreText'), restoreBtn = $('restoreBtn'), discardBtn = $('discardBtn');
  const commentBtn = $('commentBtn'), pitchGraphBtn = $('pitchGraphBtn'), pitchGraph = $('pitchGraph');
  const mediaKeyBtn = $('mediaKeyBtn'), libList = $('libList'), libEmpty = $('libEmpty');
  const colorBtn = $('colorBtn'), overdubBtn = $('overdubBtn');
  const transcribeBtn = $('transcribeBtn'), transcribeOut = $('transcribeOut'), rollCanvas = $('rollCanvas');
  const ltStartBtn = $('ltStartBtn'), ltScore = $('ltScore'), ltNote = $('ltNote');
  const loopBase = $('loopBase'), loopPlay = $('loopPlay'), loopOver = $('loopOver'), loopUndo = $('loopUndo');
  const loopReset = $('loopReset'), loopSave = $('loopSave'), loopNote = $('loopNote');
  const harmPlay = $('harmPlay'), harmSave = $('harmSave'), harmNote = $('harmNote');
  const reportBtn = $('reportBtn'), reportCanvas = $('reportCanvas'), reportActions = $('reportActions'), reportSave = $('reportSave'), reportShare = $('reportShare');

  const TARGET_RATE = 24000;   // 声の録音に十分な音質で、ファイルサイズを約半分にする
  const MIN_LEN = 0.05;        // 選択範囲の最小の長さ（秒）
  const isTouch = window.matchMedia('(pointer: coarse)').matches;

  // ---------- 状態 ----------
  let audioCtx = null;
  let mediaStream = null;
  let micSource = null;
  let analyser = null, liveRAF = 0;
  let recStartTime = 0, timerRAF = 0;
  let wakeLock = null;
  let audioBuffer = null;   // 録音したデータ（モノラル）
  let peaks = null;         // 波形描画用（列ごとの最小・最大）
  let colorMode = false, colorGrid = null; // 🌈 音程で色分け表示
  let selStart = 0, selEnd = 0; // 秒
  let viewA = 0, viewB = 0, viewBuf = null; // 波形の表示範囲（拡大用・秒）
  let markers = [];         // 録音中に付けた印（秒）
  let playRAF = 0, playhead = null;
  let cursorT = 0; // 再生位置（トリミングのつまみとは別）
  let speed = 1, loopOn = false, previewURL = null;
  let hifi = true; // 高音質（音楽向け）録音
  let mics = [], micId = ''; // マイク選択（'' = 自動・内蔵優先）
  let refA = 442;           // チューナーの基準ピッチ（Hz）
  let activeSeg = null;     // いま選んでいる区間の番号（分割保存の名前用）
  let bpm = 120, metroTimer = 0, metroOn = false; // メトロノーム
  let tunerStream = null, tunerRAF = 0, tunerAnalyser = 0, tunerBuf = null; // チューナー単体

  // 再生・ループ・速度変更用の <audio>。preservesPitch で音程を変えずに遅くできる
  const audioEl = new Audio();
  audioEl.preservesPitch = true;
  audioEl.mozPreservesPitch = true;
  audioEl.webkitPreservesPitch = true;
  audioEl.playsInline = true;
  audioEl.addEventListener('ended', () => { if (!loopOn) stopPreview(); });

  // iPhone ではタップした瞬間に AudioContext を作らないと音が出ないため、必ずタップ処理の中で呼ぶ
  function getCtx() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
    return audioCtx;
  }
  // iPhone（Safari 16.4+）でマナーモード中でもプレビュー音が鳴るようにする
  function setAudioSession(type) {
    try { if (navigator.audioSession) navigator.audioSession.type = type; } catch (_) {}
  }

  // ---------- 便利関数 ----------
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  function fmtTimer(sec) {
    const m = Math.floor(sec / 60), s = Math.floor(sec % 60), d = Math.floor((sec * 10) % 10);
    return `${pad(m)}:${pad(s)}.${d}`;
  }
  function fmtTime(sec) {
    const m = Math.floor(sec / 60), s = sec - m * 60;
    return `${m}:${s.toFixed(2).padStart(5, '0')}`;
  }
  // 保存名の日付の書き方（設定は端末に記憶）
  function loadPref(k, def) { try { const v = localStorage.getItem('hibiki.' + k); return v === null ? def : v; } catch (_) { return def; } }
  function savePref(k, v) { try { localStorage.setItem('hibiki.' + k, v); } catch (_) {} }
  let dateStyle = loadPref('dateStyle', 'compact');      // compact / dash / dot / jp
  let withTime = loadPref('withTime', '1') === '1';
  let nameDate = new Date(), nameEdited = false;         // いつの日付で名前を作るか・手で書き換えたか
  function datePart(d, st) {
    const Y = d.getFullYear(), M = d.getMonth() + 1, D = d.getDate();
    if (st === 'dash') return `${Y}-${pad(M)}-${pad(D)}`;
    if (st === 'dot') return `${Y}.${M}.${D}`;
    if (st === 'jp') return `${Y}年${M}月${D}日`;
    return `${Y}${pad(M)}${pad(D)}`;
  }
  function timePart(d, st) {
    const h = pad(d.getHours()), m = pad(d.getMinutes());
    if (st === 'dash') return `${h}-${m}`;
    if (st === 'dot') return `${h}.${m}`;
    if (st === 'jp') return `${d.getHours()}時${m}分`;
    return `${h}${m}`;
  }
  function defaultName(d = nameDate) {
    return datePart(d, dateStyle) + (withTime ? '_' + timePart(d, dateStyle) : '');
  }
  let toastTimer = 0;
  function toast(msg, type = '') {
    if (type === 'ok' && typeof buddyCheer === 'function') buddyCheer();
    toastEl.textContent = msg;
    toastEl.className = 'toast show ' + type;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.className = 'toast', 2600);
  }
  function vibrate(ms) { try { navigator.vibrate && navigator.vibrate(ms); } catch (_) {} }
  function fitCanvas(c) {
    const dpr = window.devicePixelRatio || 1;
    const r = c.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return { w, h, dpr };
  }
  function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

  // 録音中に画面が消えないようにする（対応ブラウザのみ）
  async function keepScreenOn(on) {
    try {
      if (on && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
      else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (_) { wakeLock = null; }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isRecording()) keepScreenOn(true);
  });

  // ---------- 1. 録音 ----------
  let capturePending = false, countinTimer = 0;
  let unsaved = false; // まだ保存していない録音があるか
  recBtn.addEventListener('click', () => {
    if (isRecording()) {
      if (recTime() > 10 && !confirm('録音を止めますか？')) return; // うっかり停止を防ぐ
      stopRecording();
    } else if (capturePending) cancelCountIn();
    else {
      if (unsaved && audioBuffer && !confirm('まだ保存していない録音があります。\n新しく録音すると、今の録音は置き換わります。\n録音しますか？')) return;
      startRecording();
    }
  });

  // 録音エンジン（lib/recorder.js）。長時間でも止まらない・落ちても消えない
  const REC = window.HibikiRecorder;
  const LONG_EDIT_SEC = window.__hibikiLongEditSec || 30 * 60; // これより長い高音質録音は、編集用だけ音を軽くする（元の音質は別に残す）
  let recEng = null, recActive = false, recConstraints = null, watchdog = 0, reconnecting = false, warnedStorage = false;
  let lastRec = null; // 直前の録音（元の音質で保存・復元用）
  const recTime = () => (recEng ? recEng.seconds() : 0);

  async function getMic(constraints) {
    return navigator.mediaDevices.getUserMedia({ audio: constraints });
  }
  async function startRecording() {
    stopPreview();
    stopTunerOnly();
    const ctx = getCtx(); // await より前（タップの直後）に作る
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast(location.protocol === 'file:' ? 'https のページで開いてください' : 'このブラウザは録音に対応していません', 'err');
      return;
    }
    setAudioSession('play-and-record');
    try {
      // 高音質（音楽向け）は通話用処理をOFFにして、マイクを高音質モードのまま使う
      const audioConstraints = hifi
        ? {
            echoCancellation: false, noiseSuppression: false, autoGainControl: false,
            sampleRate: 48000, channelCount: 1,
            // 一部ブラウザ用の追加指定：内蔵のノイズ処理・ハイパスフィルタも切る
            googEchoCancellation: false, googAutoGainControl: false, googNoiseSuppression: false,
            googHighpassFilter: false, googTypingNoiseDetection: false, googAudioMirroring: false
          }
        : { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
      mediaStream = await getMic(withMic(audioConstraints));
      // 車のBluetoothなどで「通話」扱いになるのを避け、内蔵マイクを優先して録り直す
      if (!micId) {
        await refreshMics();
        const track = mediaStream.getAudioTracks()[0];
        const builtin = mics.find(d => !isBT(d.label));
        if (track && isBT(track.label) && builtin) {
          mediaStream.getTracks().forEach(t => t.stop());
          audioConstraints.deviceId = { exact: builtin.deviceId };
          mediaStream = await getMic(audioConstraints);
        }
      } else { refreshMics(); }
      recConstraints = withMic(Object.assign({}, audioConstraints));
    } catch (e) {
      toast('マイクを使用できません（ブラウザの設定で許可してください）', 'err');
      statusEl.textContent = 'マイクへのアクセスが許可されていません';
      return;
    }
    hookMic(ctx);
    // 前の録音の途中保存は片付ける（録音中に落ちたものは、復元するまで残す）
    REC.pending().then(list => list.forEach(m => { if (m.state === 'stopped') REC.discard(m.sid); })).catch(() => {});

    markers = [];
    nameDate = new Date(); nameEdited = false;
    nameInput.value = defaultName();
    tagBtns.forEach(b => b.classList.remove('on'));
    recBtn.classList.add('recording');
    statusEl.classList.add('live');
    editCard.classList.add('disabled');
    saveCard.classList.add('disabled');
    analyzeCard.classList.add('disabled');
    tunerBox.classList.remove('hidden');
    keepScreenOn(true);
    vibrate(30);

    // カウントイン（メトロノームで4拍鳴らしてから録音開始）
    if (countinEl.checked) {
      capturePending = true;
      const spb = 60 / bpm;
      let t = ctx.currentTime + 0.15;
      for (let i = 0; i < 4; i++) clickSound(t + i * spb, i === 0);
      statusEl.textContent = 'カウントイン… （押すと中止）';
      countinTimer = setTimeout(beginCapture, (0.15 + 4 * spb) * 1000);
    } else {
      beginCapture();
    }
  }
  // マイクを音量メーターにつなぎ、切れたときは自動でつなぎ直す
  function hookMic(ctx) {
    micSource = ctx.createMediaStreamSource(mediaStream);
    if (!analyser) { analyser = ctx.createAnalyser(); analyser.fftSize = 2048; } // チューナーの精度のため大きめ
    micSource.connect(analyser);
    mediaStream.getAudioTracks().forEach(t => t.addEventListener('ended', () => { if (recActive) reconnectMic('マイクが切れました'); }));
  }
  // 電話・Bluetoothの切断などでマイクが止まったら、録音を続けたままつなぎ直す
  async function reconnectMic(why) {
    if (reconnecting || !recActive) return;
    reconnecting = true;
    statusEl.textContent = `⚠️ ${why}。つなぎ直しています…`;
    for (let i = 0; i < 4 && recActive; i++) {
      try {
        const ctx = getCtx();
        const st = await getMic(recConstraints || {});
        try { if (micSource) micSource.disconnect(); } catch (_) {}
        if (mediaStream) mediaStream.getTracks().forEach(t => t.stop());
        mediaStream = st; hookMic(ctx);
        recEng.reconnect(recEng.kind === 'pcm' ? micSource : mediaStream);
        statusEl.textContent = '● 録音中… もう一度押すと停止';
        toast('マイクをつなぎ直しました（録音は続いています）', 'ok');
        reconnecting = false; return;
      } catch (_) { await new Promise(r => setTimeout(r, 1500)); }
    }
    reconnecting = false;
    if (recActive) { toast('マイクにつなげないので、ここまでで録音を止めました（録れた分は残っています）', 'err'); stopRecording(); }
  }

  async function beginCapture() {
    if (!mediaStream) return;
    capturePending = false;
    const ctx = getCtx(), name = sanitize(nameInput.value) || defaultName();
    const onProblem = (kind) => {
      if (kind === 'storage' && !warnedStorage) { warnedStorage = true; toast('端末の空きが少ないため、途中保存（もしもの時の復元用）を止めました。録音は続いています', 'err'); }
    };
    recEng = hifi ? REC.createPcm({ ctx, source: micSource, name, onProblem }) : REC.createMedia({ stream: mediaStream, name, onProblem });
    checkStorage(ctx.sampleRate);
    await recEng.start();
    recActive = true; pcmParts = 0; pcmPartBase = name;
    recStartTime = performance.now();
    statusEl.textContent = '● 録音中… もう一度押すと停止';
    markBtn.classList.remove('hidden');
    markBtn.textContent = '🚩 ここに印をつける';
    markersEl.classList.add('hidden');
    tickTimer();
    drawLive();
    startWatchdog();
  }

  // 端末の空きを確かめる。少ないときは、どのくらい録れるかを前もって知らせる
  async function checkStorage(rate) {
    try {
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); // 勝手に消されないようにお願い
      if (!navigator.storage || !navigator.storage.estimate) return;
      const { quota = 0, usage = 0 } = await navigator.storage.estimate();
      const free = quota - usage, perMin = (hifi ? rate * 2 : 8000) * 60; // 高音質は1分あたり約5.8MB
      const minutes = Math.floor(free / perMin);
      if (quota && minutes < 60) toast(`端末の空きが少なめです（もしもの時の途中保存は約${Math.max(0, minutes)}分まで）。録音そのものは続けられます`, 'err');
    } catch (_) {}
  }
  // 1秒ごとに「録音がちゃんと進んでいるか」を見張る
  function startWatchdog() {
    clearInterval(watchdog);
    let warned = false;
    watchdog = setInterval(() => {
      if (!recActive || !recEng) return;
      const ctx = getCtx();
      if (ctx.state !== 'running') { ctx.resume().catch(() => {}); statusEl.textContent = '⚠️ 録音が一時止まっています（電話やほかのアプリ）。再開を待っています…'; warned = true; return; }
      const quiet = performance.now() - recEng.lastDataAt;
      if (quiet > 2500) {
        statusEl.textContent = '⚠️ マイクから音が届いていません…'; warned = true;
        if (quiet > 6000) reconnectMic('マイクから音が届きません');
      } else if (warned && !reconnecting) { warned = false; statusEl.textContent = '● 録音中… もう一度押すと停止'; }
      // 「10分ごとに区切る」設定のときだけ、保存一覧へ自動保存
      if (splitLong && recEng.kind === 'pcm' && recEng.partFrames() >= PART_SEC * recEng.rate) flushPcmPart();
    }, 1000);
  }

  function cancelCountIn() {
    clearTimeout(countinTimer);
    capturePending = false;
    if (mediaStream) mediaStream.getTracks().forEach(t => t.stop());
    recBtn.classList.remove('recording');
    statusEl.classList.remove('live');
    statusEl.textContent = '中止しました';
    tunerBox.classList.add('hidden');
    keepScreenOn(false);
  }

  function isRecording() { return recActive; }
  async function stopRecording() {
    if (!recActive) return;
    recActive = false;
    clearInterval(watchdog);
    cancelAnimationFrame(timerRAF);
    cancelAnimationFrame(liveRAF);
    recBtn.classList.remove('recording');
    markBtn.classList.add('hidden');
    tunerBox.classList.add('hidden');
    showTuner(-1);
    statusEl.classList.remove('live');
    statusEl.textContent = '音声を解析しています…';
    vibrate([20, 60, 20]);
    keepScreenOn(false);
    setAudioSession('playback');
    clearLive();
    const res = await recEng.stop();
    if (mediaStream) mediaStream.getTracks().forEach(t => t.stop());
    try { if (micSource) micSource.disconnect(); } catch (_) {}
    if (res.kind === 'pcm') await finishPcm(res); else await finishMedia(res);
  }

  function tickTimer() {
    timerEl.textContent = fmtTimer(recTime());
    timerRAF = requestAnimationFrame(tickTimer);
  }

  // 録音中に印をつける
  markBtn.addEventListener('click', () => {
    if (!isRecording()) return;
    const t = recTime();
    markers.push(t);
    vibrate(20);
    markBtn.textContent = `🚩 印をつけた（${markers.length}個）`;
    toast(`印 ${markers.length}：${fmtTime(t)}`, 'ok');
  });

  // 画面を離れている間に録音が止まっていたら、知らせて印を付ける
  let hiddenAt = null;
  document.addEventListener('visibilitychange', () => {
    if (!recActive || !recEng) return;
    if (document.visibilityState === 'hidden') { hiddenAt = { wall: performance.now(), sec: recTime() }; return; }
    getCtx();
    if (!hiddenAt) return;
    const away = (performance.now() - hiddenAt.wall) / 1000, got = recTime() - hiddenAt.sec;
    if (recEng.kind === 'pcm' && away - got > 2) {
      markers.push(hiddenAt.sec);
      toast(`画面を離れていた約${Math.round(away - got)}秒のあいだ、録音が止まっていました。その場所に印を付けました`, 'err');
    }
    hiddenAt = null;
  });
  // 録音中にページを閉じようとしたら確認する
  window.addEventListener('beforeunload', (e) => { if (recActive) { e.preventDefault(); e.returnValue = ''; } });

  let liveData = null, liveFloat = null, tunerFrame = 0;
  // 録音中の音量を、右から左へ流れる棒グラフで表示（音声メモ風）
  let liveLevels = [], liveLast = 0, liveLvl = 0;
  function rr(g, x, y, w, h, r) {
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h);
    g.fill();
  }
  function drawLive() {
    const { w, h, dpr } = fitCanvas(liveCanvas);
    const g = liveCanvas.getContext('2d');
    if (!liveData || liveData.length !== analyser.fftSize) liveData = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(liveData);
    let sum = 0;
    for (let i = 0; i < liveData.length; i++) { const v = (liveData[i] - 128) / 128; sum += v * v; }
    const lvl = Math.min(1, Math.sqrt(sum / liveData.length) * 3.4);
    liveLvl += (lvl - liveLvl) * 0.35; // なめらかに
    recCard.style.setProperty('--lvl', liveLvl.toFixed(3));
    const now = performance.now();
    if (now - liveLast > 40) { liveLevels.push(liveLvl); liveLast = now; }
    const wst = curWave(), { bw, stride } = waveGeo(wst, dpr), n = Math.ceil(w / stride) + 1;
    if (liveLevels.length > n) liveLevels.splice(0, liveLevels.length - n);
    g.clearRect(0, 0, w, h);
    const grad = g.createLinearGradient(0, 0, w, 0);
    const rc = cssVar('--rec'); grad.addColorStop(0, rc + '40'); grad.addColorStop(.6, rc); grad.addColorStop(1, rc.startsWith('#') ? rc : '#ff8a6b');
    g.fillStyle = grad;
    const mid = h / 2;
    const L = liveLevels.length;
    renderWave(g, liveLevels, (k) => w - (L - k) * stride, bw, mid, h * 0.46, wst, dpr);
    // 録音しながらチューナーも動かす（数フレームに1回でよい）
    if ((tunerFrame++ % 4) === 0) {
      if (!liveFloat || liveFloat.length !== analyser.fftSize) liveFloat = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(liveFloat);
      showTuner(autoCorrelate(liveFloat, audioCtx.sampleRate));
    }
    liveRAF = requestAnimationFrame(drawLive);
  }
  function clearLive() {
    const { w, h } = fitCanvas(liveCanvas);
    liveCanvas.getContext('2d').clearRect(0, 0, w, h);
    liveLevels = []; liveLvl = 0; recCard.style.setProperty('--lvl', 0);
  }

  // 録音データをモノラル化。高音質モードは元の音質(最大48kHz)を保ち、
  // 軽量モードは24kHzに落としてファイルを小さくする
  // keepStereo：開いた音源など、ステレオ（左右の広がり）を残したいとき
  async function toMonoLowRate(buf, keepStereo) {
    const maxRate = keepStereo ? 48000 : hifi ? 48000 : TARGET_RATE;
    const outCh = keepStereo ? Math.min(2, buf.numberOfChannels) : 1;
    const needMix = buf.numberOfChannels !== outCh, needRate = buf.sampleRate > maxRate;
    if (!needMix && !needRate) return buf;
    const rate = needRate ? maxRate : buf.sampleRate;
    try {
      const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      const frames = Math.ceil(buf.duration * rate);
      const off = new OAC(outCh, frames, rate);
      const src = off.createBufferSource();
      src.buffer = buf;
      src.connect(off.destination);
      src.start(0);
      return await off.startRendering();
    } catch (_) {
      return buf; // 変換できない端末ではそのまま使う
    }
  }

  // 「10分ごとに区切って保存」（設定でオンにしたときだけ）
  const PART_SEC = window.__hibikiPartSec || 600;
  let splitLong = loadPref('splitLong', '0') === '1'; // ふだんは区切らず、最後まで1つの録音にする
  let pcmParts = 0, pcmPartBase = '';
  function flushPcmPart() {
    const segs = recEng.cutPart(); pcmParts++;
    const name = `${pcmPartBase}_part${pcmParts}.wav`, blob = REC.wavFromSegs(segs, recEng.rate);
    setTimeout(async () => { await libAdd(name, blob); renderLibrary(); }, 0);
    toast(`${pcmParts} つ目（10分）を保存一覧に自動保存しました`, 'ok');
  }

  // 高音質（PCM）の録音を編集できる形にする
  async function finishPcm(res) {
    const sec = res.segs.reduce((a, b) => a + (b.size >> 1), 0) / res.rate;
    const reduce = sec > LONG_EDIT_SEC && res.rate > 24000 ? 2 : 1;
    let buf;
    try {
      if (sec > 60) busy('🎧 録音を読み込んでいます…', 0);
      buf = await REC.bufferFromSegs(getCtx(), res.segs, res.rate, reduce, (p) => { if (sec > 60) busy('🎧 録音を読み込んでいます…', p); });
    } catch (e) {
      busy(false); statusEl.textContent = '録音の読み込みに失敗しました（もしもの時の復元から戻せます）';
      toast('録音の読み込みに失敗しました。次に開いたとき「復元」できます', 'err'); return;
    }
    busy(false);
    lastRec = { sid: res.sid, kind: 'pcm', segs: res.segs, rate: res.rate, reduced: reduce > 1 };
    if (pcmParts > 0) {
      // 最後の区間だけを編集用に。印もこの区間の時刻に合わせる
      const off = pcmParts * PART_SEC;
      markers = markers.filter(t => t >= off).map(t => t - off);
      nameInput.value = `${pcmPartBase}_part${pcmParts + 1}`; nameEdited = true;
      toast(`前の ${pcmParts} 区間は保存一覧にあります。ここには最後の区間が出ています`, 'ok');
    }
    await finalizeRecording(buf);
    if (reduce > 1) toast('とても長い録音なので、編集用だけ音を軽くしました。元の音質のまま全体を保存することもできます', 'ok');
    if (audioBuffer) onRecorded();
    afterFinalize(res.sid);
  }
  // 圧縮（軽量モード）の録音を編集できる形にする。マイクをつなぎ直した場合は複数パートをつなげる
  async function finishMedia(res) {
    const parts = [];
    res.segs.forEach(s => { (parts[s.part] = parts[s.part] || []).push(s.blob); });
    const ctx = getCtx(), bufs = [];
    try {
      for (const p of parts.filter(Boolean)) {
        const arr = await new Blob(p, { type: res.mime || p[0].type }).arrayBuffer();
        bufs.push(await new Promise((ok, ng) => { const pr = ctx.decodeAudioData(arr, ok, ng); if (pr && pr.then) pr.then(ok, ng); }));
      }
    } catch (e) {
      statusEl.textContent = '音声の読み込みに失敗しました（もしもの時の復元から戻せます）';
      toast('音声の解析に失敗しました。次に開いたとき「復元」できます', 'err'); return;
    }
    let buf = bufs[0];
    if (bufs.length > 1) {
      const len = bufs.reduce((a, b) => a + b.length, 0); buf = ctx.createBuffer(1, len, bufs[0].sampleRate);
      let o = 0; for (const b of bufs) { buf.getChannelData(0).set(b.getChannelData(0), o); o += b.length; }
    }
    lastRec = { sid: res.sid, kind: 'media', reduced: false };
    await finalizeRecording(buf);
    if (audioBuffer) onRecorded();
    afterFinalize(res.sid);
  }
  // 編集の自動保存ができた短い録音は、途中保存（復元用）を片付けて端末の容量を空ける
  async function afterFinalize(sid) {
    if (await saveState()) REC.discard(sid);
  }

  // 録音データを受け取って編集できる状態にする（PCM/圧縮 共通）
  async function finalizeRecording(rawBuf, keepStereo) {
    autoName = null;
    if (typeof rcReset === 'function') try { rcReset(); } catch (_) {}
    try { audioBuffer = await toMonoLowRate(rawBuf, keepStereo); }
    catch (e) { statusEl.textContent = '音声の処理に失敗しました'; toast('音声の処理に失敗しました', 'err'); return; }
    timerEl.textContent = fmtTimer(audioBuffer.duration);
    statusEl.textContent = `録音完了（${fmtTime(audioBuffer.duration)}）`;
    $('chBadge').classList.toggle('hidden', audioBuffer.numberOfChannels < 2);
    editCard.classList.remove('disabled');
    saveCard.classList.remove('disabled');
    analyzeCard.classList.remove('disabled');
    waveEmpty.style.display = 'none';
    peaks = null; colorGrid = null; fxHist = []; viewBuf = null; viewA = viewB = 0; cursorT = 0; $('curTime').textContent = fmtTime(0);
    markers = markers.map(t => Math.min(t, audioBuffer.duration)).filter(t => t >= 0).sort((a, b) => a - b);
    pitchOut.textContent = tempoOut.textContent = '—';
    pitchOut.className = tempoOut.className = 'an-out';
    activeSeg = null;
    renderMarkers();
    setSelection(0, audioBuffer.duration);
    saveState();
    refreshEditTab();
    showTab('edit');
    savedSig = null; updateSaveState();
    musicCands = []; candBuf = null; candOn = -1; $('musicCands').classList.add('hidden');
  }

  // 印のチップを描く。タップで「その印から次の印まで」を選択
  function renderMarkers() {
    markersEl.innerHTML = '';
    if (!markers.length) { markersEl.classList.add('hidden'); return; }
    markersEl.classList.remove('hidden');
    markers.forEach((t, i) => {
      const chip = document.createElement('button');
      chip.className = 'chip';
      const next = i + 1 < markers.length ? markers[i + 1] : audioBuffer.duration;
      chip.innerHTML = `<span class="no">${i + 1}</span> ${fmtTime(t)}<span class="del">×</span>`;
      chip.addEventListener('click', (e) => {
        if (e.target.classList.contains('del')) { markers.splice(i, 1); activeSeg = null; renderMarkers(); drawWave(); saveState(); return; }
        stopPreview();
        setSelection(t, next);
        activeSeg = i + 1; // 分割保存の名前（_1, _2 …）に使う
        markersEl.querySelectorAll('.chip').forEach(c => c.classList.remove('on'));
        chip.classList.add('on');
      });
      markersEl.appendChild(chip);
    });
  }

  // ---------- 2. 波形 ----------
  // 波形の下ごしらえ（録音ごとに1回だけ作る）。長い録音でも拡大・スクロールが重くならない
  const peakCaches = new WeakMap();
  function peakCacheOf(buf) {
    let pc = peakCaches.get(buf);
    if (!pc) { const chans = []; for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c)); pc = buildPeakCache(chans); peakCaches.set(buf, pc); }
    return pc;
  }
  function computePeaks(width) {
    const ch = audioBuffer.numberOfChannels, len = audioBuffer.length;
    const out = new Float32Array(width * 2);
    const sr = audioBuffer.sampleRate, base = Math.floor(viewA * sr);
    const step = Math.max(1e-9, (Math.min(len, Math.ceil(viewB * sr)) - base) / width);
    const pc = peakCacheOf(audioBuffer);
    if (step >= pc.block * 2) {
      // 広く見ているとき：下ごしらえ（256サンプルごとの最小・最大）から作る
      for (let x = 0; x < width; x++) {
        const a = Math.floor((base + x * step) / pc.block), e = Math.min(pc.mn.length, Math.max(a + 1, Math.floor((base + (x + 1) * step) / pc.block)));
        let mn = 1, mx = -1;
        for (let i = a; i < e; i++) { if (pc.mn[i] < mn) mn = pc.mn[i]; if (pc.mx[i] > mx) mx = pc.mx[i]; }
        if (mn > mx) { mn = 0; mx = 0; }
        out[x * 2] = mn; out[x * 2 + 1] = mx;
      }
    } else {
      // 大きく拡大したとき：元の音から細かく
      const chans = []; for (let c = 0; c < ch; c++) chans.push(audioBuffer.getChannelData(c));
      for (let x = 0; x < width; x++) {
        const a = base + Math.floor(x * step), b = Math.min(len, Math.max(a + 1, base + Math.floor((x + 1) * step)));
        let mn = 1, mx = -1;
        for (let i = a; i < b; i++) { let v = 0; for (let c = 0; c < ch; c++) v += chans[c][i]; v /= ch; if (v < mn) mn = v; if (v > mx) mx = v; }
        if (mn > mx) { mn = 0; mx = 0; }
        out[x * 2] = mn; out[x * 2 + 1] = mx;
      }
    }
    // 小さい声でも見やすいように正規化（拡大しても高さが変わらないよう全体の最大で）
    const peak = pc.peak;
    if (peak > 0) for (let i = 0; i < out.length; i++) out[i] /= peak;
    return out;
  }
  function globalPeak() { return peakCacheOf(audioBuffer).peak; }
  // 表示範囲（拡大）。録音の長さが変わったら全体表示に戻す
  function ensureView() {
    const d = audioBuffer.duration;
    if (viewBuf !== audioBuffer) {
      if (!viewBuf || Math.abs(viewBuf.duration - d) > 1e-3 || viewB > d + 1e-6) { viewA = 0; viewB = d; peaks = null; }
      viewBuf = audioBuffer; zoomUI();
    }
    if (!(viewB > viewA)) { viewA = 0; viewB = d; zoomUI(); }
  }
  const vx = (t) => (t - viewA) / (viewB - viewA); // 秒 → 表示内の位置(0〜1)
  function setView(a, b) {
    const d = audioBuffer.duration, len = Math.min(d, Math.max(Math.min(0.5, d), b - a));
    a = Math.max(0, Math.min(a, d - len));
    viewA = a; viewB = a + len; viewBuf = audioBuffer;
    peaks = null;
    zoomUI();
    setSelection(selStart, selEnd, 'keep');
  }
  function zoomUI() {
    const d = audioBuffer.duration, z = d / Math.max(1e-6, viewB - viewA);
    $('zoomLbl').textContent = z < 1.05 ? '全体' : `${z < 10 ? z.toFixed(1) : Math.round(z)}倍 ${fmtTime(viewA)}〜`;
    $('zoomOut').disabled = z < 1.05;
    $('panL').disabled = viewA <= 0.001; $('panR').disabled = viewB >= d - 0.001;
  }
  function zoomBy(f) {
    if (!audioBuffer) return;
    ensureView();
    const d = audioBuffer.duration, len = (viewB - viewA) * f;
    const full = selStart <= 0.01 && selEnd >= d - 0.01;
    const sMid = (selStart + selEnd) / 2;
    // 選んでいる範囲（またはつまみ）を中心に拡大
    let c = (viewA + viewB) / 2;
    if (f < 1 && !full) c = (selEnd - selStart) > len ? (selStart >= viewA && selStart <= viewB ? selStart : selEnd) : sMid;
    setView(c - len / 2, c + len / 2);
  }
  $('zoomIn').addEventListener('click', () => zoomBy(0.5));
  $('zoomOut').addEventListener('click', () => zoomBy(2));
  $('panL').addEventListener('click', () => { if (audioBuffer) { const l = viewB - viewA; setView(viewA - l * 0.5, viewB - l * 0.5); } });
  $('panR').addEventListener('click', () => { if (audioBuffer) { const l = viewB - viewA; setView(viewA + l * 0.5, viewB + l * 0.5); } });
  function resetView() { if (audioBuffer) { viewBuf = null; ensureView(); setView(0, audioBuffer.duration); } }

  function drawWave() {
    if (!audioBuffer) return;
    if (waveCanvas.getBoundingClientRect().width < 10) return; // 非表示中は描かない
    const { w, h, dpr } = fitCanvas(waveCanvas);
    ensureView();
    if (!peaks || peaks.length !== w * 2) peaks = computePeaks(w);
    const g = waveCanvas.getContext('2d');
    const vDur = viewB - viewA;
    const sx = Math.max(-2, Math.min(w + 2, vx(selStart) * w)), ex = Math.max(-2, Math.min(w + 2, vx(selEnd) * w));
    const mid = h / 2, amp = h * 0.45;

    g.clearRect(0, 0, w, h);
    g.fillStyle = cssVar('--accent') + '1a';
    g.fillRect(sx, 0, ex - sx, h);
    g.fillStyle = cssVar('--border');
    g.fillRect(0, Math.floor(mid), w, Math.max(1, dpr));

    const cOut = cssVar('--wave'), cIn = cssVar('--wave-sel');
    if (colorMode) {
      // 🌈 音程で色分け表示（緑＝合ってる〜赤＝ずれてる）
      if (!colorGrid) colorGrid = computePitchColors();
      const { arr, hop, win, sr } = colorGrid;
      for (let x = 0; x < w; x++) {
        const mn = peaks[x * 2], mx = peaks[x * 2 + 1];
        const y1 = mid - mx * amp, y2 = mid - mn * amp;
        const t = viewA + (x / w) * vDur;
        let k = Math.round((t * sr - win / 2) / hop);
        k = Math.max(0, Math.min(arr.length - 1, k));
        g.fillStyle = centColor(arr[k]);
        g.fillRect(x, y1, 1, Math.max(1, y2 - y1));
      }
    } else {
      // 着せ替えで選んだ形の波形（選んだ範囲はグラデーション、外側は淡く）
      const wst = curWave(), { bw, stride } = waveGeo(wst, dpr), amps = [];
      for (let x0 = 0; x0 < w; x0 += stride) {
        let m = 0;
        for (let x = Math.floor(x0); x < Math.min(w, x0 + stride); x++) { const v = Math.max(-peaks[x * 2], peaks[x * 2 + 1]); if (v > m) m = v; }
        amps.push(m);
      }
      const ig = g.createLinearGradient(Math.max(0, sx), 0, Math.max(sx + 1, ex), 0);
      ig.addColorStop(0, cssVar('--accent')); ig.addColorStop(1, cssVar('--accent-2'));
      const xAt = (i) => i * stride;
      g.fillStyle = cOut; renderWave(g, amps, xAt, bw, mid, amp, wst, dpr);
      g.save(); g.beginPath(); g.rect(sx, 0, Math.max(0, ex - sx), h); g.clip();
      g.fillStyle = ig; renderWave(g, amps, xAt, bw, mid, amp, wst, dpr);
      g.restore();
      g.fillStyle = cssVar('--dim');
      g.fillRect(0, 0, sx, h);
      g.fillRect(ex, 0, w - ex, h);
    }
    // 演奏っぽい所の候補（下に色の帯と番号）
    if (candBuf === audioBuffer && musicCands.length) {
      const bh = 7 * dpr;
      musicCands.forEach((c, i) => {
        const x1 = Math.max(0, vx(c.s) * w), x2 = Math.min(w, vx(c.e) * w); if (x2 <= x1) return;
        g.fillStyle = cssVar('--accent-2'); g.globalAlpha = i === candOn ? .95 : .55; g.fillRect(x1, h - bh, x2 - x1, bh); g.globalAlpha = 1;
        g.font = `800 ${10 * dpr}px sans-serif`; g.textBaseline = 'bottom'; g.fillStyle = cssVar('--accent-2'); g.fillText('🎵' + (i + 1), x1 + 3 * dpr, h - bh - 2 * dpr);
      });
    }
    // 印（マーカー）の縦線と番号
    if (markers && markers.length) {
      for (let i = 0; i < markers.length; i++) {
        const mxp = vx(markers[i]) * w;
        if (mxp < -1 || mxp > w + 1) continue;
        g.fillStyle = '#d9963f';
        g.fillRect(mxp - dpr / 2, 0, dpr, h);
        g.fillStyle = '#d9963f';
        g.font = `${11 * dpr}px sans-serif`;
        g.textBaseline = 'top';
        g.fillText(String(i + 1), mxp + 3 * dpr, 3 * dpr);
      }
    }
    g.fillStyle = cssVar('--accent');
    g.fillRect(sx - dpr, 0, 2 * dpr, h);
    g.fillStyle = cssVar('--accent-2');
    g.fillRect(ex - dpr, 0, 2 * dpr, h);
    if (playhead === null && cursorT >= viewA && cursorT <= viewB) {
      // 再生位置（▼）。止まっているときに表示
      const cx = vx(cursorT) * w, col = cssVar('--text');
      g.fillStyle = col; g.globalAlpha = .85;
      g.fillRect(cx - dpr, 0, 2 * dpr, h);
      g.globalAlpha = 1;
      g.beginPath(); g.moveTo(cx - 7 * dpr, 0); g.lineTo(cx + 7 * dpr, 0); g.lineTo(cx, 9 * dpr); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(cx - 7 * dpr, h); g.lineTo(cx + 7 * dpr, h); g.lineTo(cx, h - 9 * dpr); g.closePath(); g.fill();
      const label = fmtTime(cursorT);
      g.font = `700 ${11 * dpr}px sans-serif`; g.textBaseline = 'top';
      const tw = g.measureText(label).width + 10 * dpr, lx = Math.max(0, Math.min(w - tw, cx + 6 * dpr));
      g.fillStyle = col; rr(g, lx, 12 * dpr, tw, 16 * dpr, 8 * dpr);
      g.fillStyle = cssVar('--panel-2'); g.fillText(label, lx + 5 * dpr, 14.5 * dpr);
    }
    if (playhead !== null) {
      const px = vx(playhead) * w;
      g.shadowColor = cssVar('--accent') + 'e6'; g.shadowBlur = 8 * dpr;
      g.fillStyle = cssVar('--text');
      g.fillRect(px - dpr / 2, 0, dpr, h);
      g.shadowBlur = 0;
    }
  }

  // 音程のズレ（絶対セント）を色に。-1 は音程なし（灰）
  function centColor(c) {
    if (c < 0) return '#3a3f4d';
    if (c <= 10) return '#3ecf8e';
    if (c <= 25) return '#a6d84a';
    if (c <= 40) return '#ffb454';
    return '#ff6b6b';
  }
  // 全体を時間の格子で音程解析し、各格子の「最寄り半音からのズレ（絶対セント）」を返す
  function computePitchColors() {
    const sr = audioBuffer.sampleRate, d = audioBuffer.getChannelData(0);
    const win = 2048, hop = Math.floor(sr * 0.04);
    const n = Math.max(1, Math.floor((d.length - win) / hop) + 1);
    const arr = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const i = k * hop;
      const f = autoCorrelate(d.subarray(i, i + win), sr);
      if (f > 0) { const midi = 69 + 12 * Math.log2(f / refA); arr[k] = Math.min(50, Math.abs((midi - Math.round(midi)) * 100)); }
      else arr[k] = -1;
    }
    return { arr, hop, win, sr };
  }

  // which: 'start' / 'end' / 省略（両方を指定どおりに）
  function setSelection(s, e, which) {
    const dur = audioBuffer.duration;
    const gap = Math.min(MIN_LEN, dur);
    s = Math.max(0, Math.min(s, dur));
    e = Math.max(0, Math.min(e, dur));
    if (e - s < gap) {
      if (which === 'end') e = Math.min(dur, s + gap), s = Math.min(s, e - gap);
      else s = Math.max(0, e - gap), e = Math.max(e, s + gap);
    }
    selStart = s; selEnd = e;
    ensureView();
    // 選び直しで範囲が表示の外に出たら全体表示に戻す
    if (which === undefined && (s < viewA - 1e-6 || e > viewB + 1e-6) && viewB - viewA < dur - 1e-6) { viewA = 0; viewB = dur; peaks = null; setView(0, dur); return; }
    const cl = (v) => Math.max(0, Math.min(100, v));
    const sp = cl(vx(s) * 100), ep = cl(vx(e) * 100);
    hStart.classList.toggle('off', s < viewA - 1e-6 || s > viewB + 1e-6);
    hEnd.classList.toggle('off', e < viewA - 1e-6 || e > viewB + 1e-6);
    hStart.style.left = sp + '%';
    hEnd.style.left = ep + '%';
    fill.style.left = sp + '%';
    fill.style.width = (ep - sp) + '%';
    hStart.setAttribute('aria-valuetext', fmtTime(s));
    hEnd.setAttribute('aria-valuetext', fmtTime(e));
    tStart.textContent = fmtTime(s);
    tEnd.textContent = fmtTime(e);
    tLen.textContent = fmtTime(e - s);
    drawWave();
    updateSaveState();
  }
  function moveHandle(which, t) {
    if (which === 'start') setSelection(Math.min(t, selEnd), selEnd, 'start');
    else setSelection(selStart, Math.max(t, selStart), 'end');
  }
  // 手で範囲を動かしたら「区間◯」の選択状態を解除（保存名が区間番号にならないように）
  function clearActiveSeg() {
    if (activeSeg === null) return;
    activeSeg = null;
    markersEl.querySelectorAll('.chip.on').forEach(c => c.classList.remove('on'));
  }

  // つまみ・波形を指でドラッグ（近いほうのつまみが動く）
  function timeAt(el, ev) {
    const r = el.getBoundingClientRect();
    const x = Math.min(Math.max(ev.clientX - r.left, 0), r.width);
    ensureView();
    return viewA + (x / r.width) * (viewB - viewA);
  }
  function attachDrag(el, pick) {
    let which = null;
    el.addEventListener('pointerdown', (ev) => {
      if (!audioBuffer) return;
      ev.preventDefault();
      stopPreview();
      clearActiveSeg();
      const t = timeAt(rangeEl, ev);
      which = pick(ev, t);
      (which === 'start' ? hStart : hEnd).classList.add('active');
      el.setPointerCapture(ev.pointerId);
      moveHandle(which, t);
    });
    el.addEventListener('pointermove', (ev) => { if (which) moveHandle(which, timeAt(rangeEl, ev)); });
    const end = () => {
      if (!which) return;
      hStart.classList.remove('active'); hEnd.classList.remove('active');
      which = null;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
  const nearest = (_, t) => Math.abs(t - selStart) <= Math.abs(t - selEnd) ? 'start' : 'end';
  attachDrag(rangeEl, (ev, t) => ev.target === hStart ? 'start' : ev.target === hEnd ? 'end' : nearest(ev, t));
  // 波形：つまみの近くなら つまみ、それ以外は再生位置（▼）を動かす
  (function waveDrag() {
    let mode = null, wasPlaying = false;
    const hitPx = 18;
    // 2本指でつまむと拡大・縮小（指の間を中心に）
    const pts = new Map(); let pinch = null;
    const pinchInfo = () => { const [a, b] = [...pts.values()], r = waveCanvas.getBoundingClientRect(); return { dist: Math.max(12, Math.abs(a - b)), mid: ((a + b) / 2 - r.left) / r.width, w: r.width }; };
    waveCanvas.addEventListener('pointerdown', (ev) => {
      if (!audioBuffer) return;
      pts.set(ev.pointerId, ev.clientX);
      if (pts.size === 2) {
        if (mode && mode !== 'cursor') { hStart.classList.remove('active'); hEnd.classList.remove('active'); }
        mode = null; ensureView();
        const i = pinchInfo(); pinch = { dist: i.dist, len: viewB - viewA, t: viewA + i.mid * (viewB - viewA) };
        ev.preventDefault(); return;
      }
    }, true);
    waveCanvas.addEventListener('pointermove', (ev) => {
      if (!pts.has(ev.pointerId)) return;
      pts.set(ev.pointerId, ev.clientX);
      if (!pinch || pts.size < 2) return;
      const i = pinchInfo(), d = audioBuffer.duration, len = Math.min(d, Math.max(Math.min(0.5, d), pinch.len * pinch.dist / i.dist));
      setView(pinch.t - i.mid * len, pinch.t - i.mid * len + len);
    }, true);
    const pinchEnd = (ev) => { pts.delete(ev.pointerId); if (pts.size < 2) pinch = null; };
    waveCanvas.addEventListener('pointerup', pinchEnd, true); waveCanvas.addEventListener('pointercancel', pinchEnd, true);
    waveCanvas.addEventListener('pointerdown', (ev) => {
      if (!audioBuffer || pinch) return;
      ev.preventDefault();
      const r = waveCanvas.getBoundingClientRect(), x = ev.clientX - r.left;
      const sxp = vx(selStart) * r.width, exp = vx(selEnd) * r.width;
      wasPlaying = !audioEl.paused;
      stopPreview();
      const t = timeAt(rangeEl, ev);
      if (Math.abs(x - sxp) <= hitPx || Math.abs(x - exp) <= hitPx) {
        mode = Math.abs(x - sxp) <= Math.abs(x - exp) ? 'start' : 'end';
        clearActiveSeg();
        (mode === 'start' ? hStart : hEnd).classList.add('active');
        moveHandle(mode, t);
      } else { mode = 'cursor'; setCursor(t); }
      try { waveCanvas.setPointerCapture(ev.pointerId); } catch (_) {}
    });
    waveCanvas.addEventListener('pointermove', (ev) => {
      if (!mode || pinch) return;
      const t = timeAt(rangeEl, ev);
      if (mode === 'cursor') setCursor(t); else moveHandle(mode, t);
    });
    const end = () => {
      if (!mode) return;
      hStart.classList.remove('active'); hEnd.classList.remove('active');
      const m = mode; mode = null;
      if (m === 'cursor' && wasPlaying) playFromCursor(); // 再生中にタップしたら、その位置から続けて再生
    };
    waveCanvas.addEventListener('pointerup', end);
    waveCanvas.addEventListener('pointercancel', end);
  })();

  // キーボード（PC）でも操作できるように
  [hStart, hEnd].forEach(h => h.addEventListener('keydown', (e) => {
    if (!audioBuffer) return;
    const d = { ArrowLeft: -0.1, ArrowRight: 0.1, ArrowDown: -1, ArrowUp: 1 }[e.key];
    if (d === undefined) return;
    e.preventDefault();
    stopPreview();
    clearActiveSeg();
    const which = h === hStart ? 'start' : 'end';
    moveHandle(which, (which === 'start' ? selStart : selEnd) + d);
  }));

  // ◀ ▶ の微調整：きざみ（1秒／0.1秒／0.01秒）を選べる。押しっぱなしで連続して動く
  let nudgeStep = [1, 0.1, 0.01].includes(parseFloat(loadPref('nudge', '0.1'))) ? parseFloat(loadPref('nudge', '0.1')) : 0.1;
  function stepUI() { document.querySelectorAll('#stepSeg button').forEach(b => b.classList.toggle('on', parseFloat(b.dataset.step) === nudgeStep)); }
  document.querySelectorAll('#stepSeg button').forEach(b => b.addEventListener('click', () => { nudgeStep = parseFloat(b.dataset.step); savePref('nudge', String(nudgeStep)); stepUI(); vibrate(6); }));
  stepUI();
  function nudge(which, dir) {
    if (!audioBuffer) return;
    stopPreview(); clearActiveSeg();
    const cur = which === 'start' ? selStart : selEnd;
    moveHandle(which, Math.round((cur + dir * nudgeStep) * 100) / 100); // 0.01秒の目もりに合わせる
    keepInView(which);
  }
  // 動かしたつまみが表示の外に出たら、表示を追いかける
  function keepInView(which) {
    const t = which === 'start' ? selStart : selEnd, l = viewB - viewA;
    if (l < audioBuffer.duration - 1e-3 && (t < viewA + l * 0.05 || t > viewB - l * 0.05)) setView(t - l / 2, t + l / 2);
  }
  document.querySelectorAll('[data-nudge]').forEach(b => {
    let hold = null, rep = null, held = false;
    const stop = () => { clearTimeout(hold); clearInterval(rep); hold = rep = null; };
    b.addEventListener('pointerdown', () => { held = false; stop(); hold = setTimeout(() => { held = true; rep = setInterval(() => nudge(b.dataset.nudge, +b.dataset.dir), 70); }, 400); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => b.addEventListener(ev, stop));
    b.addEventListener('click', () => { if (held) { held = false; return; } nudge(b.dataset.nudge, +b.dataset.dir); });
  });
  // 🔍：そのつまみのまわり（前後2秒）を1回で拡大。もう一度押すと全体に戻る
  document.querySelectorAll('[data-zoomto]').forEach(b => b.addEventListener('click', () => {
    if (!audioBuffer) return;
    const t = b.dataset.zoomto === 'start' ? selStart : selEnd, d = audioBuffer.duration, len = Math.min(d, 4);
    ensureView();
    const already = Math.abs((viewB - viewA) - len) < 0.01 && t >= viewA && t <= viewB && d > len + 0.01;
    if (already && Math.abs((viewA + viewB) / 2 - Math.max(len / 2, Math.min(d - len / 2, t))) < 0.05) resetView(); else setView(t - len / 2, t + len / 2);
    vibrate(6);
  }));
  $('zoomLbl').addEventListener('click', () => resetView());
  // 時刻の数字をタップすると、直接入力できる（例：1:23.45 や 83.45）
  function editTime(btn, get, apply) {
    btn.addEventListener('click', () => {
      if (!audioBuffer || btn.querySelector('input')) return;
      stopPreview();
      const inp = document.createElement('input'); inp.type = 'text'; inp.inputMode = 'decimal'; inp.className = 'val-in'; inp.value = fmtTime(get()); inp.setAttribute('aria-label', btn.getAttribute('aria-label'));
      const old = btn.textContent; btn.textContent = ''; btn.appendChild(inp); inp.focus(); inp.select();
      let done = false;
      const finish = (ok) => {
        if (done) return; done = true;
        const v = window.HibikiRecipe.parseTC(inp.value.replace(/[：﹕]/g, ':').replace(/[．。]/g, '.').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)));
        btn.textContent = old;
        if (!ok) return;
        if (!isFinite(v)) { toast('「1:23.45」や「83.45」の形で入れてね', 'err'); return; }
        clearActiveSeg(); apply(Math.min(v, audioBuffer.duration));
      };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') finish(false); e.stopPropagation(); });
      inp.addEventListener('blur', () => finish(true));
      inp.addEventListener('click', (e) => e.stopPropagation());
    });
  }
  editTime(tStart, () => selStart, (v) => { moveHandle('start', v); keepInView('start'); });
  editTime(tEnd, () => selEnd, (v) => { moveHandle('end', v); keepInView('end'); });
  editTime(tLen, () => selEnd - selStart, (v) => { moveHandle('end', selStart + Math.max(MIN_LEN, v)); keepInView('end'); });

  resetBtn.addEventListener('click', () => {
    if (!audioBuffer) return;
    stopPreview();
    clearActiveSeg();
    setSelection(0, audioBuffer.duration);
  });

  // 前後の無音を自動カット
  autoBtn.addEventListener('click', () => {
    if (!audioBuffer) return;
    stopPreview();
    clearActiveSeg();
    const sr = audioBuffer.sampleRate, ch = audioBuffer.numberOfChannels, len = audioBuffer.length;
    const chans = [];
    for (let c = 0; c < ch; c++) chans.push(audioBuffer.getChannelData(c));
    const win = Math.max(1, Math.floor(sr * 0.02)); // 20ms ごとに音量を測る
    const n = Math.ceil(len / win);
    const rms = new Float32Array(n);
    let maxRms = 0;
    for (let k = 0; k < n; k++) {
      const a = k * win, b = Math.min(len, a + win);
      let sum = 0;
      for (let i = a; i < b; i++) {
        let v = 0;
        for (let c = 0; c < ch; c++) v += chans[c][i];
        v /= ch;
        sum += v * v;
      }
      rms[k] = Math.sqrt(sum / (b - a));
      if (rms[k] > maxRms) maxRms = rms[k];
    }
    // しきい値：最大音量の 8%（ただし最低 -48dB 相当）
    const th = Math.max(0.004, maxRms * 0.08);
    let first = -1, last = -1;
    for (let k = 0; k < n; k++) if (rms[k] > th) { first = k; break; }
    for (let k = n - 1; k >= 0; k--) if (rms[k] > th) { last = k; break; }
    if (first < 0) { toast('音声が検出できませんでした', 'err'); return; }
    const margin = 0.15; // 声の切れ目が不自然にならないよう前後に少し余白
    const s = Math.max(0, first * win / sr - margin);
    const e = Math.min(audioBuffer.duration, (last + 1) * win / sr + margin);
    setSelection(s, e);
    const cut = audioBuffer.duration - (e - s);
    toast(cut > 0.05 ? `無音部分 ${cut.toFixed(1)} 秒をカットしました` : 'カットできる無音はありませんでした', 'ok');
  });


  // ---------- 🎵 演奏っぽい所を探す（切り取り候補） ----------
  // 40msごとに「音量」「音程のはっきりさ」「ザラザラ度（子音・雑音）」を測り、
  // 1秒ごとに「とぎれずに続く・音程がある・しゃべり声のように細かく切れない」ほど高い点をつける
  let musicCands = [], candBuf = null, candOn = -1;
  function stars(q) { return q > .7 ? '★★★' : q > .5 ? '★★☆' : '★☆☆'; }
  function renderCands() {
    const el = $('musicCands');
    if (!musicCands.length) { el.innerHTML = '<p class="mc-note">演奏っぽい所が見つかりませんでした。しゃべり声や雑音が多いか、演奏がとても短いかもしれません。</p>'; el.classList.remove('hidden'); return; }
    el.innerHTML = `<div class="mc-head">🎵 ${musicCands.length}か所 見つかりました（タップで選ぶ）</div>` + musicCands.map((c, i) =>
      `<div class="mc-item${i === candOn ? ' on' : ''}" data-i="${i}" role="button" tabindex="0"><span class="mc-no">${i + 1}</span><span class="mc-t"><b>${fmtTime(c.s)} 〜 ${fmtTime(c.e)}</b><small>${Math.round(c.e - c.s)}秒 ・ 演奏っぽさ ${stars(c.q)}</small></span><button class="mc-play" data-play="${i}" aria-label="候補${i + 1}を再生">▶</button></div>`).join('') +
      '<p class="mc-note">音の続き方と音程から自動で見つけた候補です。ずれていたら「始」「終」で調整してね。</p>';
    el.classList.remove('hidden');
    el.querySelectorAll('.mc-item').forEach(row => row.addEventListener('click', (ev) => {
      const i = +row.dataset.i, c = musicCands[i];
      stopPreview(); clearActiveSeg(); candOn = i;
      setSelection(c.s, c.e); setCursor(c.s);
      if (ev.target.closest('.mc-play')) startPlay(c.s, c.e, false, playBtn);
      renderCands(); vibrate(10);
    }));
  }
  $('musicBtn').addEventListener('click', async () => {
    if (!audioBuffer) return;
    stopPreview();
    busy('🎵 演奏っぽい所を探しています…', 0);
    try { musicCands = await analyzeMusic(audioBuffer, (p) => busy('🎵 演奏っぽい所を探しています…', p)); }
    finally { busy(false); }
    candBuf = audioBuffer; candOn = -1;
    renderCands(); drawWave();
    if (musicCands.length) toast(`演奏っぽい所が ${musicCands.length}か所 見つかりました`, 'ok');
  });

  // プレビュー再生（範囲を WAV にして <audio> で再生。ループ・速度変更に対応）
  let playFrom = 0, playTo = 0, playBtnActive = null;
  function startPlay(a, e, loop, btn) {
    setAudioSession('playback');
    const blob = encodeWav(audioBuffer, a, e);
    if (previewURL) URL.revokeObjectURL(previewURL);
    previewURL = URL.createObjectURL(blob);
    audioEl.src = previewURL;
    audioEl.loop = loop;
    audioEl.playbackRate = speed;
    audioEl.preservesPitch = audioEl.mozPreservesPitch = audioEl.webkitPreservesPitch = true;
    audioEl.currentTime = 0;
    audioEl.play().catch(() => toast('再生できませんでした', 'err'));
    playFrom = a; playTo = e; playBtnActive = btn;
    setPlayUI(btn, true);
    const tick = () => {
      if (audioEl.paused) return;
      playhead = Math.min(playTo, playFrom + audioEl.currentTime);
      if (viewB - viewA < audioBuffer.duration - 1e-3 && (playhead > viewB || playhead < viewA)) { const l = viewB - viewA; setView(playhead - l * 0.1, playhead + l * 0.9); }
      drawWave();
      playRAF = requestAnimationFrame(tick);
    };
    tick();
  }
  function setCursor(t) {
    if (!audioBuffer) return;
    cursorT = Math.max(0, Math.min(audioBuffer.duration, t));
    $('curTime').textContent = fmtTime(cursorT);
    // 拡大中に表示の外へ出たら、見える位置まで動かす
    if (viewB - viewA < audioBuffer.duration - 1e-3 && (cursorT < viewA || cursorT > viewB)) { const l = viewB - viewA; setView(cursorT - l / 2, cursorT + l / 2); }
    else drawWave();
  }
  // 再生位置（▼）が選んだ範囲の中ならそこから、外なら「始」から再生
  function playFromCursor() {
    if (!audioBuffer) return;
    const inside = cursorT >= selStart && cursorT < selEnd - 0.05;
    if (loopOn) { startPlay(selStart, selEnd, true, playBtn); return; }
    startPlay(inside ? cursorT : selStart, selEnd, false, playBtn);
  }
  playBtn.addEventListener('click', () => {
    if (!audioBuffer) return;
    if (!audioEl.paused) { stopPreview(); return; } // 一時停止：止めた位置が次の再生位置になる
    playFromCursor();
  });
  const nowPos = () => (!audioEl.paused && playhead !== null) ? playhead : cursorT;
  function skip(d) {
    if (!audioBuffer) return;
    const playing = !audioEl.paused, t = nowPos() + d;
    if (playing) stopPreview();
    setCursor(t);
    if (playing) playFromCursor();
    vibrate(6);
  }
  $('curBack').addEventListener('click', () => skip(-1));
  $('curFwd').addEventListener('click', () => skip(1));
  $('curHome').addEventListener('click', () => { const pl = !audioEl.paused; if (pl) stopPreview(); setCursor(selStart); if (pl) playFromCursor(); });
  $('curToStart').addEventListener('click', () => {
    if (!audioBuffer) return; const t = nowPos(); clearActiveSeg(); moveHandle('start', t); setCursor(t); vibrate(15);
    toast(`始まりを ${fmtTime(selStart)} にしました`, 'ok');
  });
  $('curToEnd').addEventListener('click', () => {
    if (!audioBuffer) return; const t = nowPos(); clearActiveSeg(); moveHandle('end', t); vibrate(15);
    toast(`終わりを ${fmtTime(selEnd)} にしました`, 'ok');
  });
  // 選択に関係なく、最初から通し再生
  playAllBtn.addEventListener('click', () => {
    if (!audioBuffer) return;
    if (!audioEl.paused) { stopPreview(); return; }
    startPlay(0, audioBuffer.duration, false, playAllBtn);
  });

  // 再生ボタンの見た目切り替え（大きい再生ボタンはアイコン、他は文字）
  function setPlayUI(btn, on) {
    if (!btn) return;
    btn.classList.toggle('playing', on);
    if (btn === playBtn) { const pic = playBtn.querySelector('.pic'); if (pic) pic.textContent = on ? '■' : '▶'; }
    else if (btn === playAllBtn) { btn.textContent = on ? '■ 停止' : '⏮ 最初から全部'; }
  }
  function stopPreview() {
    if (!audioEl.paused) { try { audioEl.pause(); } catch (_) {} }
    cancelAnimationFrame(playRAF);
    if (playhead !== null && audioBuffer) { cursorT = Math.min(audioBuffer.duration, playhead); const ct = $('curTime'); if (ct) ct.textContent = fmtTime(cursorT); }
    playhead = null;
    if (playBtnActive) setPlayUI(playBtnActive, false);
    setPlayUI(playBtn, false); setPlayUI(playAllBtn, false);
    playBtnActive = null;
    drawWave();
  }

  // くり返し（ループ）
  loopBtn.addEventListener('click', () => {
    loopOn = !loopOn;
    loopBtn.classList.toggle('looping', loopOn);
    audioEl.loop = loopOn;
    vibrate(10);
  });

  // 速さ（0.5 / 0.75 / 1.0 倍。音程は変えない）
  document.querySelectorAll('.sp').forEach(b => b.addEventListener('click', () => {
    speed = parseFloat(b.dataset.speed);
    document.querySelectorAll('.sp').forEach(x => x.classList.toggle('on', x === b));
    audioEl.playbackRate = speed; // 再生中でも即反映
    vibrate(10);
  }));

  // ---------- 3. WAV 書き出し ----------
  function encodeWav(buf, startSec, endSec) {
    const sr = buf.sampleRate, ch = buf.numberOfChannels;
    const a = Math.floor(startSec * sr), b = Math.min(buf.length, Math.ceil(endSec * sr));
    const frames = Math.max(0, b - a);
    const dataSize = frames * ch * 2;
    const ab = new ArrayBuffer(44 + dataSize);
    const v = new DataView(ab);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + dataSize, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true);
    v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, dataSize, true);

    const chans = [];
    for (let c = 0; c < ch; c++) chans.push(buf.getChannelData(c));
    // 切れ目の「プツッ」音を防ぐため、両端 5ms をフェード
    const fadeLen = Math.min(Math.floor(sr * 0.005), Math.floor(frames / 2));
    const out = new Int16Array(ab, 44, frames * ch);
    let o = 0;
    for (let i = 0; i < frames; i++) {
      let gain = 1;
      if (i < fadeLen) gain = i / fadeLen;
      else if (i >= frames - fadeLen) gain = (frames - 1 - i) / fadeLen;
      for (let c = 0; c < ch; c++) {
        let s = chans[c][a + i] * gain;
        s = s < -1 ? -1 : s > 1 ? 1 : s;
        out[o++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
    }
    return new Blob([ab], { type: 'audio/wav' });
  }

  // MP3 変換は重いので、裏側（Worker）で行い、画面が止まらないようにする
  let mp3Worker = null, mp3Job = 0;
  function getMp3Worker() {
    if (mp3Worker !== null) return mp3Worker;
    try {
      mp3Worker = new Worker('mp3-worker.js'); // file:// で開いたときなど、使えない端末では画面側で変換
    } catch (_) { mp3Worker = false; }
    return mp3Worker;
  }
  // 16bit に変換（チャンネルごと。ステレオなら [左, 右]）
  function toPcm16(buf, startSec, endSec) {
    const sr = buf.sampleRate, a = Math.floor(startSec * sr), b = Math.min(buf.length, Math.ceil(endSec * sr));
    const frames = Math.max(0, b - a), fadeLen = Math.min(Math.floor(sr * 0.005), Math.floor(frames / 2));
    const out = [];
    for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) {
      const data = buf.getChannelData(c), pcm = new Int16Array(frames);
      for (let i = 0; i < frames; i++) {
        let g = 1; if (i < fadeLen) g = i / fadeLen; else if (i >= frames - fadeLen) g = (frames - 1 - i) / fadeLen;
        let v = data[a + i] * g; v = v < -1 ? -1 : v > 1 ? 1 : v; pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
      }
      out.push(pcm);
    }
    return out;
  }
  // onProgress(0〜1) を呼びながら MP3 を作る。Worker が使えない端末では少しずつ区切って変換
  async function encodeMp3Async(buf, startSec, endSec, onProgress) {
    const chs = toPcm16(buf, startSec, endSec), sr = buf.sampleRate, kbps = chs.length > 1 ? 256 : sr <= 24000 ? 128 : 192;
    const w = getMp3Worker();
    if (w) {
      try {
        const id = ++mp3Job;
        const chunks = await new Promise((res, rej) => {
          const onMsg = (e) => {
            if (e.data.id !== id) return;
            if (e.data.progress !== undefined && onProgress) onProgress(e.data.progress);
            if (e.data.done) { w.removeEventListener('message', onMsg); w.removeEventListener('error', onErr); res(e.data.chunks); }
          };
          const onErr = (er) => { w.removeEventListener('message', onMsg); w.removeEventListener('error', onErr); rej(er); };
          w.addEventListener('message', onMsg); w.addEventListener('error', onErr);
          w.postMessage({ id, chs, sr, kbps }, chs.map(c => c.buffer));
        });
        return new Blob(chunks, { type: 'audio/mpeg' });
      } catch (_) { mp3Worker = false; return encodeMp3Async(buf, startSec, endSec, onProgress); }
    }
    const enc = new lamejs.Mp3Encoder(chs.length, sr, kbps), out = [], block = 1152, n = chs[0].length;
    let t0 = performance.now();
    for (let i = 0; i < n; i += block) {
      const e = Math.min(i + block, n), mp3 = chs.length > 1 ? enc.encodeBuffer(chs[0].subarray(i, e), chs[1].subarray(i, e)) : enc.encodeBuffer(chs[0].subarray(i, e));
      if (mp3.length) out.push(new Uint8Array(mp3));
      if (performance.now() - t0 > 40) { if (onProgress) onProgress(i / n); await new Promise(r => setTimeout(r, 0)); t0 = performance.now(); }
    }
    const end = enc.flush(); if (end.length) out.push(new Uint8Array(end));
    return new Blob(out, { type: 'audio/mpeg' });
  }
  // 「保存中…」の表示
  const busyEl = $('busy');
  function busy(text, p) {
    if (text === false) { busyEl.classList.add('hidden'); return; }
    busyEl.classList.remove('hidden');
    $('busyText').textContent = text;
    $('busyBar').style.width = p === undefined ? '0%' : `${Math.round(p * 100)}%`;
    $('busyPct').textContent = p === undefined ? '' : `${Math.round(p * 100)}%`;
  }
  // 保存用に音声を作る（MP3 は進み具合を表示）
  async function encodeAudioAsync(buf, a, e, label = '保存の準備中…') {
    if (saveFmt !== 'mp3') return encodeWav(buf, a, e);
    busy(label, 0);
    try { return await encodeMp3Async(buf, a, e, (p) => busy(label, p)); }
    finally { busy(false); }
  }
  let saving = false;
  // 保存形式（MP3 / WAV）
  let saveFmt = loadPref('fmt', 'mp3') === 'wav' ? 'wav' : 'mp3';
  function curExt() { return saveFmt === 'mp3' ? '.mp3' : '.wav'; }
  function applyFmtUI() {
    document.querySelectorAll('.fmt').forEach(x => x.classList.toggle('on', x.dataset.fmt === saveFmt));
    const el = $('extLabel'); if (el) el.textContent = curExt();
  }
  document.querySelectorAll('.fmt').forEach(b => b.addEventListener('click', () => {
    saveFmt = b.dataset.fmt; savePref('fmt', saveFmt); applyFmtUI();
  }));
  // 日付の書き方・時刻の有無
  function regenName() {
    if (nameEdited) return; // 手で書き換えた名前はそのまま
    const tags = (nameInput.value.match(/^(\[[^\]]+\])*/) || [''])[0];
    nameInput.value = tags + defaultName();
  }
  function applyDateUI() {
    document.querySelectorAll('.dfmt').forEach(x => x.classList.toggle('on', x.dataset.dfmt === dateStyle));
    $('withTime').checked = withTime;
    $('timeEx').textContent = '_' + timePart(nameDate, dateStyle);
  }
  document.querySelectorAll('.dfmt').forEach(b => b.addEventListener('click', () => {
    dateStyle = b.dataset.dfmt; savePref('dateStyle', dateStyle);
    applyDateUI(); regenName();
    toast('ファイル名：' + nameInput.value + curExt(), 'ok');
  }));
  $('withTime').addEventListener('change', (e) => {
    withTime = e.target.checked; savePref('withTime', withTime ? '1' : '0');
    applyDateUI(); regenName();
  });
  applyFmtUI(); applyDateUI();

  function sanitize(name) {
    return name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\.(wav|mp3)$/i, '').trim();
  }
  function baseName() {
    // 区間を選んでいるときは名前に _1, _2 … を付けて分割保存でも区別できるように
    const suffix = activeSeg !== null ? '_' + activeSeg : '';
    return (sanitize(nameInput.value) || defaultName()) + suffix;
  }
  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  async function save() {
    if (!audioBuffer) { toast('先に録音してください', 'err'); return; }
    if (saving) return; // 連打で二重に保存しない
    saving = true; saveBtn.disabled = true;
    try { await saveInner(); } finally { saving = false; saveBtn.disabled = false; }
  }
  async function saveInner() {
    stopPreview();
    nameInput.blur(); // スマホのキーボードを閉じる
    const blob = await encodeAudioAsync(audioBuffer, selStart, selEnd, '💾 保存中…');
    const name = await uniqueName(baseName()); // 同じ名前がある時は _2, _3 … を付ける
    downloadBlob(blob, name);
    lastSavedId = await libAdd(name, blob, curSticker ? { sticker: curSticker } : null);   // アプリ内の一覧にも残す
    renderLibrary();
    markSaved(name);
    onSaved(!!curSticker);
    vibrate(30);
    showSavedPop(name, true);
  }

  // ---------- 🛟 途中で止まった録音の復元（録音エンジンの途中保存から） ----------
  const recoverBar = $('recoverBar');
  let recoverMeta = null;
  async function checkRecover() {
    let list = []; try { list = await REC.pending(); } catch (_) {}
    // 今まさに使っている録音は対象外
    list = list.filter(m => !(lastRec && lastRec.sid === m.sid));
    recoverMeta = list[0] || null;
    if (!recoverMeta) { recoverBar.classList.add('hidden'); return; }
    const d = new Date(recoverMeta.startedAt), when = `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const len = recoverMeta.kind === 'pcm' && recoverMeta.frames ? `・${fmtTime(recoverMeta.frames / recoverMeta.rate)}` : '';
    $('recoverText').textContent = recoverMeta.state === 'recording'
      ? `⚠️ 録音中に止まってしまった録音があります（${when}開始${len}）`
      : `🛟 保存前の長い録音が残っています（${when}開始${len}）`;
    recoverBar.classList.remove('hidden');
  }
  $('recoverBtn').addEventListener('click', async () => {
    const m = recoverMeta; if (!m) return;
    if (isRecording()) { toast('録音を止めてから復元してね', 'err'); return; }
    if (unsaved && audioBuffer && !confirm('まだ保存していない録音があります。\n復元すると、今の録音は置き換わります。\n復元しますか？')) return;
    const ctx = getCtx();
    busy('🛟 録音を復元しています…', 0);
    try {
      const a = await REC.assemble(m.sid);
      if (!a) throw new Error('none');
      const base = (m.name || defaultName()) + '_復元';
      let buf, savedAs;
      if (a.wav) {
        savedAs = await uniqueName(base, '.wav'); await libAdd(savedAs, a.wav); // まず保存一覧に入れて、確実に残す
        const sec = a.frames / m.rate, reduce = sec > LONG_EDIT_SEC && m.rate > 24000 ? 2 : 1;
        buf = await REC.bufferFromSegs(ctx, a.blobs, m.rate, reduce, (p) => busy('🛟 録音を復元しています…', p));
        lastRec = { sid: m.sid, kind: 'pcm', segs: a.blobs, rate: m.rate, reduced: reduce > 1 };
      } else {
        const bufs = [];
        for (let i = 0; i < a.parts.length; i++) {
          const ext = /mp4/.test(a.parts[i].type) ? '.m4a' : /ogg/.test(a.parts[i].type) ? '.ogg' : '.webm';
          savedAs = await uniqueName(base + (a.parts.length > 1 ? `_${i + 1}` : ''), ext); await libAdd(savedAs, a.parts[i]);
          try { const arr = await a.parts[i].arrayBuffer(); bufs.push(await new Promise((ok, ng) => { const pr = ctx.decodeAudioData(arr, ok, ng); if (pr && pr.then) pr.then(ok, ng); })); } catch (_) {}
        }
        if (!bufs.length) throw new Error('decode');
        const len = bufs.reduce((x, b) => x + b.length, 0); buf = ctx.createBuffer(1, len, bufs[0].sampleRate);
        let o = 0; for (const b of bufs) { buf.getChannelData(0).set(b.getChannelData(0), o); o += b.length; }
        lastRec = { sid: m.sid, kind: 'media', reduced: false };
      }
      busy(false);
      markers = []; nameInput.value = base; nameEdited = true;
      await finalizeRecording(buf);
      renderLibrary(); markSaved(savedAs);
      await REC.discard(m.sid);
      recoverBar.classList.add('hidden');
      toast('録音を復元して、保存一覧にも入れました', 'ok');
      checkRecover();
    } catch (e) { busy(false); toast('復元できませんでした', 'err'); }
  });
  $('recoverDiscard').addEventListener('click', async () => {
    if (!recoverMeta || !confirm('この録音を消しますか？\n元に戻せません。')) return;
    await REC.discard(recoverMeta.sid); checkRecover();
  });
  // 長い録音を、元の音質（無圧縮WAV）のまま全体保存
  $('saveOrig').addEventListener('click', async () => {
    if (!lastRec || !lastRec.segs) return;
    const blob = REC.wavFromSegs(lastRec.segs, lastRec.rate), name = await uniqueName(sanitize(nameInput.value) || defaultName(), '.wav');
    downloadBlob(blob, name); lastSavedId = await libAdd(name, blob); renderLibrary();
    showSavedPop(name + '（元の音質）', true);
  });

  // ---------- 保存したかどうかの表示 ----------
  let savedSig = null, savedName = '', lastSavedId = null;
  const curSig = () => audioBuffer ? { b: audioBuffer, s: Math.round(selStart * 100), e: Math.round(selEnd * 100) } : null;
  function isSavedNow() { const c = curSig(); return !!(c && savedSig && c.b === savedSig.b && c.s === savedSig.s && c.e === savedSig.e); }
  function markSaved(name) { savedSig = curSig(); savedName = name; updateSaveState(); }
  function updateSaveState() {
    const st = $('saveState'); if (!st) return;
    const has = !!audioBuffer, ok = has && isSavedNow();
    unsaved = has && !ok;
    st.className = 'save-state ' + (ok ? 'saved' : 'unsaved');
    $('saveOrig').classList.toggle('hidden', !(has && lastRec && lastRec.reduced));
    st.querySelector('.ss-ico').textContent = ok ? '✓' : '●';
    st.querySelector('.ss-txt').textContent = ok ? `保存ずみ：${savedName}` : (savedSig && savedSig.b === audioBuffer ? '変更があります（まだ保存していません）' : 'まだ保存していません');
    saveBtn.textContent = ok ? '✓ 保存ずみ（もう一度保存）' : (canShareFiles ? '💾 保存' : '💾 保存する');
    const tb = document.querySelector('.tabbar button[data-go="edit"]'); if (tb) tb.classList.toggle('unsaved', unsaved);
    try { dockRefresh(); } catch (_) {}
  }
  function showSavedPop(name, downloaded) {
    $('spName').textContent = name;
    $('spFile').classList.toggle('hidden', !downloaded);
    $('savedPop').classList.remove('hidden');
    try { buddyCheer(); } catch (_) {}
  }
  $('savedPop').querySelectorAll('[data-close]').forEach(x => x.addEventListener('click', () => $('savedPop').classList.add('hidden')));
  $('spLib').addEventListener('click', () => { $('savedPop').classList.add('hidden'); showTab('lib'); });
  saveBtn.addEventListener('click', save);

  // 共有（スマホの共有メニュー：LINE・メール・「ファイルに保存」など）
  const canShareFiles = (() => {
    try {
      return !!(navigator.canShare &&
        navigator.canShare({ files: [new File([new Uint8Array(44)], 't.wav', { type: 'audio/wav' })] }));
    } catch (_) { return false; }
  })();
  if (canShareFiles) { shareBtn.classList.remove('hidden'); saveGrid.classList.add('two'); saveBtn.textContent = '💾 保存'; shareBtn.textContent = '📤 共有'; }
  async function doShare(blob, name) {
    try {
      await navigator.share({ files: [new File([blob], name, { type: blob.type || 'audio/mpeg' })], title: name });
      lastSavedId = await libAdd(name, blob, curSticker ? { sticker: curSticker } : null); renderLibrary(); markSaved(name); onSaved(!!curSticker); showSavedPop(name, false);
      return true;
    } catch (e) {
      if (e && e.name === 'AbortError') return true;
      if (e && e.name === 'NotAllowedError') return false; // 変換に時間がかかって「タップ直後」でなくなった
      toast('共有できませんでした。「保存」を使ってください', 'err'); return true;
    }
  }
  shareBtn.addEventListener('click', async () => {
    if (!audioBuffer || saving) return;
    saving = true; shareBtn.disabled = true;
    try {
      stopPreview();
      const blob = await encodeAudioAsync(audioBuffer, selStart, selEnd, '📤 共有の準備中…');
      const name = await uniqueName(baseName());
      if (!(await doShare(blob, name))) {
        // もう一度タップしてもらって共有（スマホの決まりで、タップ直後しか共有画面を出せないため）
        busy('準備できました'); $('busyBar').style.width = '100%';
        const go = $('busyGo'), cancel = $('busyCancel'); go.classList.remove('hidden'); cancel.classList.remove('hidden');
        await new Promise((res) => { go.onclick = async () => { go.classList.add('hidden'); cancel.classList.add('hidden'); busy(false); await doShare(blob, name); res(); }; cancel.onclick = () => { go.classList.add('hidden'); cancel.classList.add('hidden'); busy(false); res(); }; });
      }
    } finally { saving = false; shareBtn.disabled = false; }
  });

  // ---------- ファイル名：タグ & Enter ----------
  tagBtns.forEach(btn => btn.addEventListener('click', () => {
    const tag = btn.dataset.tag;
    let v = nameInput.value;
    if (v.includes(tag)) v = v.replace(tag, '');
    else v = tag + v;
    nameInput.value = v;
    syncTags();
    vibrate(10);
    if (!isTouch) { // スマホでは毎回キーボードが出ると邪魔なのでフォーカスしない
      nameInput.focus();
      nameInput.setSelectionRange(v.length, v.length);
    }
  }));
  function syncTags() {
    tagBtns.forEach(b => b.classList.toggle('on', nameInput.value.includes(b.dataset.tag)));
  }
  nameInput.addEventListener('input', () => { nameEdited = true; syncTags(); if (autoName) autoName.typed = true; });
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); save(); }
  });

  // ---------- 音程・テンポ ----------
  // 選択範囲をモノラルの Float32Array で取り出す
  function selectedMono() {
    const sr = audioBuffer.sampleRate, ch = audioBuffer.numberOfChannels;
    const a = Math.floor(selStart * sr), b = Math.min(audioBuffer.length, Math.ceil(selEnd * sr));
    const n = Math.max(0, b - a);
    const out = new Float32Array(n);
    for (let c = 0; c < ch; c++) {
      const d = audioBuffer.getChannelData(c);
      for (let i = 0; i < n; i++) out[i] += d[a + i] / ch;
    }
    return { data: out, sr };
  }

  // 自己相関で音の高さ（Hz）を求める。音がなければ -1。
  // 正規化した相関の「山のうち一番小さいラグ＝基音」を採り、オクターブ誤検出を防ぐ

  const NOTE_JP = ['ド','ド♯','レ','レ♯','ミ','ファ','ファ♯','ソ','ソ♯','ラ','ラ♯','シ'];
  const NOTE_EN = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  pitchBtn.addEventListener('click', () => {
    if (!audioBuffer) return;
    stopPreview();
    const { data, sr } = selectedMono();
    const f = autoCorrelate(data, sr);
    if (f <= 0) {
      pitchOut.className = 'an-out';
      pitchOut.innerHTML = '音の高さを検出できませんでした<span class="sub">単音を少し長めに選んでください</span>';
      return;
    }
    // 基準 A から音名とズレ（セント）を計算
    const midi = 69 + 12 * Math.log2(f / refA);
    const nearest = Math.round(midi);
    const cents = Math.round((midi - nearest) * 100);
    const name = NOTE_JP[(nearest % 12 + 12) % 12] + '（' + NOTE_EN[(nearest % 12 + 12) % 12] + Math.floor(nearest / 12 - 1) + '）';
    const dirCls = Math.abs(cents) <= 10 ? 'ok' : (cents > 0 ? 'high' : 'low');
    const dirTxt = Math.abs(cents) <= 10 ? 'ほぼ合っています' : (cents > 0 ? `${cents} セント高い` : `${-cents} セント低い`);
    pitchOut.className = 'an-out ' + dirCls;
    pitchOut.innerHTML = `${name} <span class="sub">${f.toFixed(1)} Hz ／ 基準 ${dirTxt}</span>`;
    vibrate(15);
  });

  tempoBtn.addEventListener('click', () => {
    if (!audioBuffer) return;
    stopPreview();
    const { data, sr } = selectedMono();
    const hop = Math.max(1, Math.floor(sr * 0.005)); // 5ms ごと
    const n = Math.floor(data.length / hop);
    if (n < 40) { tempoOut.className = 'an-out'; tempoOut.innerHTML = '短すぎて測定できません<span class="sub">数秒以上のリズムを選んでください</span>'; return; }
    // 音の立ち上がり（新しい音が始まった量）を並べる
    const nov = new Float32Array(n);
    let prev = 0, mean = 0;
    for (let k = 0; k < n; k++) {
      let sum = 0;
      for (let i = k * hop; i < (k + 1) * hop; i++) sum += data[i] * data[i];
      const e = Math.sqrt(sum / hop);
      nov[k] = Math.max(0, e - prev); // エネルギーが増えた分だけ
      prev = e; mean += nov[k];
    }
    mean /= n;
    for (let k = 0; k < n; k++) nov[k] -= mean; // 平均を引いて相関を安定させる
    // 自己相関で一番くり返している間隔を探す（40〜240 BPM）。一番小さいラグの山を採用
    const hopT = hop / sr;
    const minLag = Math.max(1, Math.round(60 / 240 / hopT));
    const maxLag = Math.min(n - 1, Math.round(60 / 40 / hopT));
    const ac = new Float32Array(maxLag + 2);
    let gm = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let c = 0;
      for (let i = 0; i < n - lag; i++) c += nov[i] * nov[i + lag];
      ac[lag] = c / (n - lag);
      if (ac[lag] > gm) gm = ac[lag];
    }
    if (gm <= 0) { tempoOut.className = 'an-out'; tempoOut.innerHTML = 'テンポを検出できませんでした<span class="sub">一定のリズムがある部分を選んでください</span>'; return; }
    const thr = 0.75 * gm;
    let best = -1;
    for (let lag = minLag + 1; lag < maxLag; lag++) {
      if (ac[lag] >= thr && ac[lag] >= ac[lag - 1] && ac[lag] > ac[lag + 1]) { best = lag; break; }
    }
    if (best < 0) { tempoOut.className = 'an-out'; tempoOut.innerHTML = 'テンポを検出できませんでした<span class="sub">一定のリズムがある部分を選んでください</span>'; return; }
    const y1 = ac[best - 1], y2 = ac[best], y3 = ac[best + 1];
    const dd = (y3 - y1) / (2 * (2 * y2 - y1 - y3));
    const lagF = best + (isFinite(dd) ? dd : 0);
    let bpm = 60 / (lagF * hopT);
    while (bpm < 60) bpm *= 2;   // 聞きやすい範囲に寄せる
    while (bpm > 200) bpm /= 2;
    tempoOut.className = 'an-out ok';
    tempoOut.innerHTML = `♩ = ${Math.round(bpm)} <span class="sub">おおよそのテンポ（BPM）</span>`;
    vibrate(15);
  });

  document.querySelectorAll('.ref').forEach(b => b.addEventListener('click', () => {
    refA = parseFloat(b.dataset.ref);
    if (drone) droneRetune();
    document.querySelectorAll('.ref').forEach(x => x.classList.toggle('on', x === b));
  }));

  // ---------- チューナー表示（録音中と単体の両方で使う） ----------
  function showTuner(f) {
    if (!(f > 0)) {
      tunerNote.textContent = '–'; tunerNote.className = 'tuner-note';
      tunerNeedle.style.left = '50%'; tunerNeedle.style.background = 'var(--muted)';
      tunerCents.textContent = '音を鳴らしてください';
      return;
    }
    const midi = 69 + 12 * Math.log2(f / refA);
    const nearest = Math.round(midi);
    const cents = Math.round((midi - nearest) * 100);
    const idx = ((nearest % 12) + 12) % 12;
    const cls = Math.abs(cents) <= 10 ? 'ok' : (cents > 0 ? 'high' : 'low');
    tunerNote.textContent = NOTE_JP[idx] + '(' + NOTE_EN[idx] + Math.floor(nearest / 12 - 1) + ')';
    tunerNote.className = 'tuner-note ' + cls;
    tunerNeedle.style.left = (50 + Math.max(-50, Math.min(50, cents))) + '%';
    tunerNeedle.style.background = cls === 'ok' ? 'var(--ok)' : (cls === 'high' ? '#ffb454' : '#2f7fd6');
    tunerCents.textContent = (cents > 0 ? '+' : '') + cents + ' セント ／ ' + f.toFixed(1) + ' Hz';
  }

  // 録音せずにチューナーだけ使う
  tunerBtn.addEventListener('click', () => {
    if (isRecording()) return;
    if (tunerStream) { stopTunerOnly(); } else { startTunerOnly(); }
  });
  async function startTunerOnly() {
    const ctx = getCtx();
    try {
      tunerStream = await navigator.mediaDevices.getUserMedia({ audio: withMic({ echoCancellation: false, noiseSuppression: false, autoGainControl: false }) });
    } catch (e) { toast('マイクを使用できません', 'err'); return; }
    const src = ctx.createMediaStreamSource(tunerStream);
    tunerAnalyser = ctx.createAnalyser();
    tunerAnalyser.fftSize = 2048;
    src.connect(tunerAnalyser);
    tunerBuf = new Float32Array(tunerAnalyser.fftSize);
    tunerBox.classList.remove('hidden');
    tunerBtn.classList.add('on');
    tunerBtn.textContent = '🎯 チューナーを止める';
    let c = 0;
    const tick = () => {
      if (!tunerStream) return;
      if ((c++ % 4) === 0) { tunerAnalyser.getFloatTimeDomainData(tunerBuf); showTuner(autoCorrelate(tunerBuf, ctx.sampleRate)); }
      tunerRAF = requestAnimationFrame(tick);
    };
    tick();
  }
  function stopTunerOnly() {
    if (tunerStream) { tunerStream.getTracks().forEach(t => t.stop()); tunerStream = null; }
    cancelAnimationFrame(tunerRAF);
    tunerBtn.classList.remove('on');
    tunerBtn.textContent = '🎯 チューナーだけ使う';
    if (!isRecording()) { tunerBox.classList.add('hidden'); showTuner(-1); }
  }

  // ---------- メトロノーム ----------
  function clickSound(time, accent) {
    const ctx = getCtx();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = accent ? 1600 : 1000;
    o.connect(g); g.connect(ctx.destination);
    g.gain.setValueAtTime(0.0001, time);
    g.gain.exponentialRampToValueAtTime(accent ? 0.6 : 0.4, time + 0.001);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
    o.start(time); o.stop(time + 0.06);
  }
  let nextClick = 0, beatNum = 0;
  function metroSchedule() {
    const ctx = getCtx(), spb = 60 / bpm;
    while (nextClick < ctx.currentTime + 0.12) {
      clickSound(nextClick, beatNum % 4 === 0);
      nextClick += spb; beatNum++;
    }
    metroTimer = setTimeout(metroSchedule, 25);
  }
  metroToggle.addEventListener('click', () => {
    if (metroOn) {
      metroOn = false; clearTimeout(metroTimer);
      metroToggle.textContent = '▶ 鳴らす'; metroToggle.classList.remove('on');
    } else {
      metroOn = true; beatNum = 0; nextClick = getCtx().currentTime + 0.06;
      metroToggle.textContent = '■ 止める'; metroToggle.classList.add('on');
      metroSchedule();
    }
  });
  document.querySelectorAll('.metro-adj').forEach(b => b.addEventListener('click', () => {
    bpm = Math.max(40, Math.min(240, bpm + parseInt(b.dataset.bpm, 10)));
    metroBpmEl.textContent = bpm;
  }));

  // ---------- 録音後に印を追加 / 無音で自動分割 / まとめて保存 ----------
  addMarkBtn.addEventListener('click', () => {
    if (!audioBuffer) return;
    const t = selStart;
    if (markers.some(m => Math.abs(m - t) < 0.05)) { toast('近くに印があります', 'err'); return; }
    markers.push(t); markers.sort((a, b) => a - b);
    activeSeg = null;
    renderMarkers(); drawWave(); saveState();
    toast(`印を追加：${fmtTime(t)}`, 'ok');
    vibrate(15);
  });

  splitBtn.addEventListener('click', () => {
    if (!audioBuffer) return;
    stopPreview();
    const sr = audioBuffer.sampleRate, len = audioBuffer.length;
    const ch0 = audioBuffer.getChannelData(0);
    const win = Math.max(1, Math.floor(sr * 0.02));
    const n = Math.ceil(len / win);
    const rms = new Float32Array(n);
    let maxRms = 0;
    for (let k = 0; k < n; k++) {
      const a = k * win, b = Math.min(len, a + win);
      let sum = 0;
      for (let i = a; i < b; i++) sum += ch0[i] * ch0[i];
      rms[k] = Math.sqrt(sum / (b - a));
      if (rms[k] > maxRms) maxRms = rms[k];
    }
    const th = Math.max(0.006, maxRms * 0.1);
    const gapWin = Math.ceil(0.6 / 0.02); // 0.6秒以上の無音で区切る
    const starts = [];
    let active = false, silence = 0;
    for (let k = 0; k < n; k++) {
      if (rms[k] > th) {
        if (!active && (starts.length === 0 || silence >= gapWin)) starts.push(Math.max(0, k * win / sr - 0.1));
        active = true; silence = 0;
      } else {
        silence++; if (silence >= gapWin) active = false;
      }
    }
    if (starts.length <= 1) { toast('区切れる無音が見つかりませんでした', 'err'); return; }
    markers = starts.map(t => Math.min(t, audioBuffer.duration));
    activeSeg = null;
    renderMarkers(); drawWave(); saveState();
    toast(`${markers.length}個の区間に分割しました`, 'ok');
    vibrate(20);
  });

  // 全区間（印ごと）をまとめて保存
  saveAllBtn.addEventListener('click', async () => {
    if (!audioBuffer) return;
    stopPreview();
    if (!markers.length) { save(); return; } // 印がなければ全体を1つ保存
    const base = sanitize(nameInput.value) || defaultName();
    for (let i = 0; i < markers.length; i++) {
      const a = markers[i], e = i + 1 < markers.length ? markers[i + 1] : audioBuffer.duration;
      const blob = await encodeAudioAsync(audioBuffer, a, e, `💾 保存中…（${i + 1}/${markers.length}）`);
      const name = await uniqueName(`${base}_${i + 1}`);
      downloadBlob(blob, name);
      await libAdd(name, blob);
      await new Promise(r => setTimeout(r, 500)); // 連続ダウンロードの間隔
    }
    renderLibrary(); markSaved(`${markers.length}個の区間`);
    vibrate(30);
    showSavedPop(`${markers.length}個の区間（${base}_1〜）`, true);
  });

  // ---------- 端末内に自動保存／復元（IndexedDB） ----------
  const DB_NAME = 'recorderDB', STORE = 'takes', LIB = 'library';
  function openDB() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 2);
      r.onupgradeneeded = (ev) => {
        const db = r.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
        if (!db.objectStoreNames.contains(LIB)) db.createObjectStore(LIB, { keyPath: 'id', autoIncrement: true });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function saveState() {
    try {
      if (!audioBuffer) return false;
      if (audioBuffer.duration > 600) return false; // 10分を超える録音は、録音エンジンの途中保存で守る（ここで全部を変換すると重い）
      const wav = encodeWav(audioBuffer, 0, audioBuffer.duration);
      const db = await openDB();
      await new Promise((res, rej) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put({ wav, markers: markers.slice(), name: nameInput.value, at: Date.now() }, 'last');
        tx.oncomplete = res; tx.onerror = () => rej(tx.error);
      });
      return true;
    } catch (_) { return false; }
  }
  async function loadState() {
    try {
      const db = await openDB();
      return await new Promise((res) => {
        const tx = db.transaction(STORE, 'readonly');
        const rq = tx.objectStore(STORE).get('last');
        rq.onsuccess = () => res(rq.result || null);
        rq.onerror = () => res(null);
      });
    } catch (_) { return null; }
  }
  async function clearState() {
    try { const db = await openDB(); db.transaction(STORE, 'readwrite').objectStore(STORE).delete('last'); } catch (_) {}
  }

  // ---------- 保存一覧（ライブラリ） ----------
  async function libAll() {
    try {
      const db = await openDB();
      return await new Promise((res) => {
        const out = [];
        const tx = db.transaction(LIB, 'readonly');
        tx.objectStore(LIB).openCursor().onsuccess = (e) => {
          const c = e.target.result;
          if (c) { out.push(c.value); c.continue(); } else res(out);
        };
        tx.onerror = () => res(out);
      });
    } catch (_) { return []; }
  }
  async function libAdd(name, blob, meta) {
    let added = null;
    try {
      const db = await openDB();
      await new Promise((res, rej) => {
        const tx = db.transaction(LIB, 'readwrite');
        const rq = tx.objectStore(LIB).add(Object.assign({ name, blob, at: Date.now() }, meta || {}));
        tx.oncomplete = () => res(rq.result); tx.onerror = () => rej(tx.error);
      }).then(id => { added = id; });
    } catch (_) {}
    return added;
  }
  async function libDelete(id) {
    try { const db = await openDB(); db.transaction(LIB, 'readwrite').objectStore(LIB).delete(id); } catch (_) {}
  }
  // 名前がすでにライブラリにあれば _2, _3 … を付けて重複を避ける
  async function uniqueName(base, ext = curExt()) {
    const items = await libAll();
    const used = new Set(items.map(x => x.name));
    if (!used.has(base + ext)) return base + ext;
    for (let i = 2; i < 999; i++) if (!used.has(`${base}_${i}${ext}`)) return `${base}_${i}${ext}`;
    return `${base}_${Date.now()}${ext}`;
  }

  let libPlayEl = null;
  async function renderLibrary() {
    const items = (await libAll()).sort((a, b) => b.at - a.at);
    libList.innerHTML = '';
    if (!items.length) { libList.appendChild(libEmpty); libEmpty.classList.remove('hidden'); return; }
    for (const it of items) {
      const row = document.createElement('div');
      row.className = 'lib-item' + (it.id === lastSavedId ? ' new' : '');
      const d = new Date(it.at);
      const size = (it.blob.size / 1024 / 1024).toFixed(1);
      row.innerHTML = `<div class="meta"><div class="nm">${it.id === lastSavedId ? '<span class="newb">NEW</span>' : ''}${it.sticker ? `<span class="stk">${escHtml(it.sticker)}</span>` : ''}${escHtml(it.name)}</div>` +
        `<div class="sub">${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} ・ ${size}MB<span class="go">タップで再生・エフェクト ›</span></div></div>`;
      const meta = row.querySelector('.meta'); meta.setAttribute('role', 'button'); meta.tabIndex = 0; meta.setAttribute('aria-label', `${it.name} を再生・エフェクト画面で開く`);
      meta.addEventListener('click', () => openPlayer(it));
      meta.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPlayer(it); } });
      const play = document.createElement('button'); play.textContent = '▶'; play.title = '再生';
      const shareOrDl = document.createElement('button');
      shareOrDl.textContent = canShareFiles ? '📤' : '⬇️';
      shareOrDl.title = canShareFiles ? '共有' : '保存';
      const del = document.createElement('button'); del.textContent = '🗑'; del.title = '削除';
      const open = document.createElement('button'); open.textContent = '✏️'; open.title = '編集画面で開く';
      open.addEventListener('click', () => openInEditor(it));
      play.addEventListener('click', () => {
        if (libPlayEl && !libPlayEl.paused) { libPlayEl.pause(); libPlayEl = null; row.querySelectorAll('button')[0].classList.remove('playing'); return; }
        stopPreview();
        libPlayEl = new Audio(URL.createObjectURL(it.blob));
        libPlayEl.play().catch(() => toast('再生できませんでした', 'err'));
        play.classList.add('playing');
        libPlayEl.onended = () => play.classList.remove('playing');
      });
      shareOrDl.addEventListener('click', async () => {
        if (canShareFiles) {
          try { await navigator.share({ files: [new File([it.blob], it.name, { type: it.blob.type || 'audio/mpeg' })], title: it.name }); }
          catch (e) { if (e && e.name !== 'AbortError') downloadBlob(it.blob, it.name); }
        } else downloadBlob(it.blob, it.name);
      });
      del.addEventListener('click', async () => {
        if (!confirm(`「${it.name}」を削除しますか？\n元に戻せません。`)) return;
        await libDelete(it.id); renderLibrary();
      });
      row.append(play, open, shareOrDl, del);
      libList.appendChild(row);
    }
  }

  // ---------- 🎧 保存したものの再生・エフェクト画面（名前をタップで開く） ----------
  // 保存したファイルは書き換えない。エフェクトはその場で聴くだけ（「このエフェクトで保存」で別のファイルとして保存）
  const PL_DEF = { vol: 0, low: 0, mid: 0, high: 0, rev: 0, rate: 100 };
  function plLoadFx() {
    const fx = Object.assign({}, PL_DEF);
    try { const o = JSON.parse(loadPref('plfx', '{}')); for (const k of Object.keys(PL_DEF)) if (typeof o[k] === 'number' && isFinite(o[k])) fx[k] = o[k]; } catch (_) {}
    fx.rate = Math.max(50, Math.min(150, fx.rate)); for (const k of ['vol', 'low', 'mid', 'high']) fx[k] = Math.max(-12, Math.min(12, fx[k])); fx.rev = Math.max(0, Math.min(100, fx.rev));
    return fx;
  }
  const PL_PRESETS = {
    flat: { name: 'フラット', v: {} },
    ensemble: { name: '🎺 合奏すっきり', v: { mid: -2.5, high: 2, rev: 20 } },
    hall: { name: '🏛 ホール', v: { low: 1, high: 1, rev: 45 } },
    clear: { name: '🗣 くっきり', v: { low: -3, mid: 1.5, high: 3 } },
    bass: { name: '🔊 低音しっかり', v: { low: 5, high: 1 } },
    slow: { name: '🐢 ゆっくり練習', v: { rate: 80 } }
  };
  const pl = { it: null, buf: null, node: null, at: 0, off: 0, raf: 0, g: null, fx: plLoadFx(), bypass: false, loopA: null, loopB: null, loop: false, clipAt: 0 };
  const plSheet = $('plSheet');
  const plPos = () => (pl.node ? pl.off + (getCtx().currentTime - pl.at) * (pl.fx.rate / 100) : pl.off);
  const dbG = (db) => Math.pow(10, db / 20);
  // エフェクトの部品（聴く用・保存用で同じものを作る）
  let plIR = null;
  function plChain(ctx, input, out, fx, bypassable) {
    const vol = ctx.createGain(), low = ctx.createBiquadFilter(), mid = ctx.createBiquadFilter(), high = ctx.createBiquadFilter();
    low.type = 'lowshelf'; low.frequency.value = 200; mid.type = 'peaking'; mid.frequency.value = 1000; mid.Q.value = 0.8; high.type = 'highshelf'; high.frequency.value = 4000;
    const dry = ctx.createGain(), wet = ctx.createGain(), conv = ctx.createConvolver(), lim = ctx.createDynamicsCompressor();
    if (!plIR || plIR.sampleRate !== ctx.sampleRate) plIR = makeIR(ctx, 2.2, 2.6);
    conv.buffer = plIR;
    lim.threshold.value = -1.5; lim.ratio.value = 20; lim.knee.value = 0; lim.attack.value = 0.002; lim.release.value = 0.15; // 音割れ防止
    input.connect(vol); vol.connect(low); low.connect(mid); mid.connect(high);
    high.connect(dry); high.connect(conv); conv.connect(wet); dry.connect(lim); wet.connect(lim);
    const fxOut = ctx.createGain(); lim.connect(fxOut); fxOut.connect(out);
    let by = null;
    if (bypassable) { by = ctx.createGain(); by.gain.value = 0; input.connect(by); by.connect(out); }
    const g = { vol, low, mid, high, dry, wet, fxOut, by };
    plSet(g, fx, ctx, true);
    return g;
  }
  function plSet(g, fx, ctx, now) {
    const t = ctx.currentTime, set = (p, v) => { if (now) p.value = v; else p.setTargetAtTime(v, t, 0.02); };
    const k = fx.rev / 100;
    set(g.vol.gain, dbG(fx.vol)); set(g.low.gain, fx.low); set(g.mid.gain, fx.mid); set(g.high.gain, fx.high);
    set(g.dry.gain, 1 - 0.35 * k); set(g.wet.gain, 0.55 * k);
  }
  function plSetBypass(on) {
    pl.bypass = on;
    if (pl.g && pl.g.by) { const t = getCtx().currentTime; pl.g.fxOut.gain.setTargetAtTime(on ? 0 : 1, t, 0.015); pl.g.by.gain.setTargetAtTime(on ? 1 : 0, t, 0.015); }
    document.querySelectorAll('#plAB button').forEach(b => b.classList.toggle('on', (b.dataset.ab === 'src') === on));
  }
  async function openPlayer(it) {
    if (libPlayEl) { libPlayEl.pause(); libPlayEl = null; libList.querySelectorAll('button.playing').forEach(b => b.classList.remove('playing')); }
    stopPreview(); plStop();
    pl.it = it; pl.buf = null; pl.off = 0; pl.loopA = pl.loopB = null; pl.loop = false;
    $('plName').textContent = it.name;
    const d = new Date(it.at);
    $('plSub').textContent = `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} ・ ${(it.blob.size / 1024 / 1024).toFixed(1)}MB ・ 読み込み中…`;
    openSheet(plSheet); plUI(); plDraw();
    try {
      const arr = await it.blob.arrayBuffer();
      pl.buf = await new Promise((res, rej) => { const p = getCtx().decodeAudioData(arr, res, rej); if (p && p.then) p.then(res, rej); });
    } catch (e) { $('plSub').textContent = 'この音声は開けませんでした'; return; }
    if (pl.it !== it) return;
    $('plSub').textContent = `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} ・ ${(it.blob.size / 1024 / 1024).toFixed(1)}MB ・ ${pl.buf.numberOfChannels > 1 ? 'ステレオ' : 'モノラル'}`;
    plUI(); plDraw();
    plStart(0); // 開いたらすぐ再生（ボタンをもう1回押さなくていい）
  }
  function plStart(pos) {
    if (!pl.buf) return;
    const ctx = getCtx(); if (ctx.state === 'suspended') ctx.resume();
    plStop();
    const dur = pl.buf.duration;
    pos = Math.max(0, Math.min(dur - 0.02, pos));
    const src = ctx.createBufferSource(); src.buffer = pl.buf; src.playbackRate.value = pl.fx.rate / 100;
    if (pl.loop && pl.loopA !== null && pl.loopB !== null) { src.loop = true; src.loopStart = pl.loopA; src.loopEnd = pl.loopB; if (pos < pl.loopA || pos >= pl.loopB) pos = pl.loopA; }
    const an = ctx.createAnalyser(); an.fftSize = 1024;
    pl.g = plChain(ctx, src, an, pl.fx, true); an.connect(ctx.destination); pl.an = an;
    src.start(0, pos);
    src.onended = () => { if (pl.node === src) { pl.node = null; pl.off = 0; plUI(); plDraw(); } };
    pl.node = src; pl.at = ctx.currentTime; pl.off = pos;
    plSetBypass(pl.bypass);
    const tick = () => { if (!pl.node) return; plMeter(); plDraw(); plTime(); pl.raf = requestAnimationFrame(tick); };
    tick(); plUI();
  }
  function plStop() {
    if (pl.node) { const p = plPos(); try { pl.node.onended = null; pl.node.stop(); } catch (_) {} pl.node = null; pl.off = plLoopWrap(p); }
    cancelAnimationFrame(pl.raf); pl.g = null;
    const m = $('plMeter'); if (m) m.style.setProperty('--lv', '0');
  }
  function plLoopWrap(p) { if (pl.loop && pl.loopA !== null && pl.loopB !== null && p >= pl.loopB) return pl.loopA + (p - pl.loopA) % (pl.loopB - pl.loopA); return p; }
  function plSeek(t) { if (!pl.buf) return; t = Math.max(0, Math.min(pl.buf.duration, t)); if (pl.node) plStart(t); else { pl.off = t; plTime(); plDraw(); } }
  function plTime() {
    if (!pl.buf) { $('plTime').textContent = '--:--'; return; }
    const p = Math.min(pl.buf.duration, plLoopWrap(plPos()));
    $('plTime').textContent = `${fmtTime(p)} / ${fmtTime(pl.buf.duration)}`;
    const s = $('plSeek'); if (document.activeElement !== s) { s.max = pl.buf.duration; s.value = p; }
  }
  const plBuf = new Float32Array(1024);
  function plMeter() {
    if (!pl.an) return;
    pl.an.getFloatTimeDomainData(plBuf); let pk = 0; for (const v of plBuf) pk = Math.max(pk, Math.abs(v));
    $('plMeter').style.setProperty('--lv', Math.min(1, pk).toFixed(3));
    if (pk > 0.99) pl.clipAt = performance.now();
    $('plMeterWrap').classList.toggle('clip', performance.now() - pl.clipAt < 800);
  }
  function plDraw() {
    const cv = $('plWave'); const { w, h, dpr } = fitCanvas(cv); if (w < 10) return;
    const g = cv.getContext('2d'); g.clearRect(0, 0, w, h);
    if (!pl.buf) { g.fillStyle = cssVar('--muted'); g.font = `${12 * dpr}px sans-serif`; g.fillText('読み込み中…', 12 * dpr, h / 2); return; }
    const dur = pl.buf.duration, pc = peakCacheOf(pl.buf), per = pc.mn.length / w, pos = plLoopWrap(plPos()) / dur * w;
    if (pl.loopA !== null) { const a = pl.loopA / dur * w, b = (pl.loopB ?? dur) / dur * w; g.fillStyle = cssVar('--accent') + (pl.loop ? '33' : '18'); g.fillRect(a, 0, b - a, h); }
    for (let x = 0; x < w; x++) {
      let mn = 0, mx = 0; for (let i = Math.floor(x * per); i < Math.min(pc.mn.length, Math.floor((x + 1) * per) + 1); i++) { if (pc.mn[i] < mn) mn = pc.mn[i]; if (pc.mx[i] > mx) mx = pc.mx[i]; }
      const sc = h / 2 / (pc.peak || 1);
      g.fillStyle = x < pos ? cssVar('--accent') : cssVar('--wave');
      g.fillRect(x, h / 2 - mx * sc, 1, Math.max(1, (mx - mn) * sc));
    }
    g.fillStyle = '#e11d48'; g.fillRect(pos - dpr, 0, 2 * dpr, h);
    g.fillStyle = cssVar('--text'); g.font = `bold ${10 * dpr}px sans-serif`;
    if (pl.loopA !== null) g.fillText('A', pl.loopA / dur * w + 3 * dpr, 12 * dpr);
    if (pl.loopB !== null) g.fillText('B', pl.loopB / dur * w - 10 * dpr, 12 * dpr);
  }
  function plUI() {
    $('plPlay').textContent = pl.node ? '⏸' : '▶';
    $('plPlay').setAttribute('aria-label', pl.node ? '一時停止' : '再生');
    for (const k of Object.keys(PL_DEF)) { const r = $('pl_' + k); r.value = pl.fx[k]; $('plv_' + k).textContent = k === 'rate' ? pl.fx[k] + '%' : k === 'rev' ? pl.fx[k] + '%' : (pl.fx[k] > 0 ? '+' : '') + pl.fx[k] + 'dB'; }
    $('plRateNote').classList.toggle('hidden', pl.fx.rate === 100);
    const changed = Object.keys(PL_DEF).some(k => pl.fx[k] !== PL_DEF[k]);
    $('plSave').disabled = !changed || !pl.buf;
    $('plA').classList.toggle('on', pl.loopA !== null); $('plB').classList.toggle('on', pl.loopB !== null);
    $('plLoop').classList.toggle('on', pl.loop); $('plLoop').disabled = pl.loopA === null || pl.loopB === null;
    $('plLoopNote').textContent = pl.loopA === null ? '' : `A ${fmtTime(pl.loopA)}${pl.loopB !== null ? ` 〜 B ${fmtTime(pl.loopB)}` : ' 〜（Bを押してね）'}`;
    document.querySelectorAll('#plPresets button').forEach(b => { const v = Object.assign({}, PL_DEF, PL_PRESETS[b.dataset.pp].v); b.classList.toggle('on', Object.keys(PL_DEF).every(k => v[k] === pl.fx[k])); });
    plTime();
  }
  function plApply(rebuildRate) {
    savePref('plfx', JSON.stringify(pl.fx));
    if (pl.node) {
      if (rebuildRate) { const p = plPos(); pl.off = plLoopWrap(p); pl.at = getCtx().currentTime; pl.node.playbackRate.setValueAtTime(pl.fx.rate / 100, getCtx().currentTime); }
      if (pl.g) plSet(pl.g, pl.fx, getCtx(), false);
    }
    plUI();
  }
  // 操作
  $('plPlay').addEventListener('click', () => { if (!pl.buf) return; if (pl.node) plStop(); else plStart(pl.off >= pl.buf.duration - 0.05 ? 0 : pl.off); plUI(); plDraw(); vibrate(8); });
  plSheet.querySelectorAll('[data-pj]').forEach(b => b.addEventListener('click', () => plSeek(plLoopWrap(plPos()) + +b.dataset.pj)));
  $('plToStart').addEventListener('click', () => plSeek(pl.loop && pl.loopA !== null ? pl.loopA : 0));
  $('plSeek').addEventListener('input', (e) => { pl.off = +e.target.value; plDraw(); $('plTime').textContent = `${fmtTime(pl.off)} / ${fmtTime(pl.buf ? pl.buf.duration : 0)}`; });
  $('plSeek').addEventListener('change', (e) => plSeek(+e.target.value));
  let plDrag = false;
  const plAt = (e) => { const r = $('plWave').getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (pl.buf ? pl.buf.duration : 0); };
  $('plWave').addEventListener('pointerdown', (e) => { if (!pl.buf) return; plDrag = true; $('plWave').setPointerCapture(e.pointerId); pl.off = plAt(e); if (pl.node) plStop(); plDraw(); plTime(); });
  $('plWave').addEventListener('pointermove', (e) => { if (!plDrag) return; pl.off = plAt(e); plDraw(); plTime(); });
  const plUp = (e) => { if (!plDrag) return; plDrag = false; pl.off = plAt(e); plStart(pl.off); };
  $('plWave').addEventListener('pointerup', plUp); $('plWave').addEventListener('pointercancel', () => { plDrag = false; });
  $('plA').addEventListener('click', () => { if (!pl.buf) return; const p = plLoopWrap(plPos()); if (pl.loopA !== null && pl.loopB === null && Math.abs(p - pl.loopA) < 0.05) { pl.loopA = null; } else { pl.loopA = p; if (pl.loopB !== null && pl.loopB <= p + 0.2) pl.loopB = null; } pl.loop = false; if (pl.node) plStart(plPos()); plUI(); plDraw(); });
  $('plB').addEventListener('click', () => { if (!pl.buf) return; const p = plLoopWrap(plPos()); if (pl.loopA === null || p <= pl.loopA + 0.2) { toast('Bは、Aより後ろで押してね', 'err'); return; } pl.loopB = p; pl.loop = true; plStart(pl.loopA); plUI(); plDraw(); });
  $('plLoop').addEventListener('click', () => { pl.loop = !pl.loop; if (pl.node) plStart(plLoopWrap(plPos())); plUI(); plDraw(); });
  $('plLoopClear').addEventListener('click', () => { const p = plLoopWrap(plPos()); pl.loopA = pl.loopB = null; pl.loop = false; if (pl.node) plStart(p); plUI(); plDraw(); });
  for (const k of Object.keys(PL_DEF)) $('pl_' + k).addEventListener('input', (e) => { pl.fx[k] = +e.target.value; plApply(k === 'rate'); });
  $('plPresets').addEventListener('click', (e) => { const b = e.target.closest('[data-pp]'); if (!b) return; const old = pl.fx.rate; pl.fx = Object.assign({}, PL_DEF, PL_PRESETS[b.dataset.pp].v); plApply(old !== pl.fx.rate); vibrate(8); });
  document.querySelectorAll('#plAB button').forEach(b => b.addEventListener('click', () => { plSetBypass(b.dataset.ab === 'src'); vibrate(8); }));
  // このエフェクトで別のファイルとして保存（元のファイルはそのまま）
  $('plSave').addEventListener('click', async () => {
    if (!pl.buf) return;
    plStop(); plUI();
    const b = pl.buf, rate = pl.fx.rate / 100, tail = pl.fx.rev > 0 ? 2.3 : 0, len = Math.ceil((b.duration / rate + tail) * b.sampleRate);
    busy('🎧 エフェクトをかけています…', 0);
    let out;
    try {
      const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext, off = new OAC(b.numberOfChannels, len, b.sampleRate);
      const src = off.createBufferSource(); src.buffer = b; src.playbackRate.value = rate;
      plChain(off, src, off.destination, pl.fx, false); src.start(0);
      out = await off.startRendering();
    } catch (e) { busy(false); toast('エフェクトをかけられませんでした', 'err'); return; }
    busy(false);
    // 響きの余韻のあとの無音を切る
    let end = out.length; const chs = Array.from({ length: out.numberOfChannels }, (_, k) => out.getChannelData(k)), minEnd = Math.floor(b.duration / rate * out.sampleRate);
    while (end > minEnd && chs.every(c => Math.abs(c[end - 1]) < 1e-4)) end--;
    const blob = await encodeAudioAsync(out, 0, end / out.sampleRate, '💾 保存の準備中…');
    const name = await uniqueName(pl.it.name.replace(/\.[a-z0-9]+$/i, '') + '_調整');
    lastSavedId = await libAdd(name, blob); renderLibrary();
    toast(`「${name}」として保存しました（元のファイルはそのまま）`, 'ok');
  });
  $('plEdit').addEventListener('click', () => { const it = pl.it; plStop(); plUI(); closeSheet(plSheet); if (it) { openInEditor(it); showTab('edit'); } });
  $('plShare').addEventListener('click', async () => {
    const it = pl.it; if (!it) return;
    if (canShareFiles) { try { await navigator.share({ files: [new File([it.blob], it.name, { type: it.blob.type || 'audio/mpeg' })], title: it.name }); } catch (e) { if (e && e.name !== 'AbortError') downloadBlob(it.blob, it.name); } }
    else downloadBlob(it.blob, it.name);
  });
  plSheet.querySelectorAll('[data-close]').forEach(x => x.addEventListener('click', () => { plStop(); pl.an = null; plUI(); closeSheet(plSheet); }));
  window.addEventListener('resize', () => { if (!plSheet.classList.contains('hidden')) plDraw(); });

  function escHtml(t) { return String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  // 保存一覧の録音を編集画面で開く
  async function openInEditor(it) {
    lastRec = null;
    if (isRecording()) return;
    if (unsaved && audioBuffer && !confirm('まだ保存していない録音があります。\n開くと、今の録音は置き換わります。\n開きますか？')) return;
    stopPreview();
    let dec;
    try {
      const arr = await it.blob.arrayBuffer();
      dec = await new Promise((res, rej) => { const p = getCtx().decodeAudioData(arr, res, rej); if (p && p.then) p.then(res, rej); });
    } catch (e) { toast('この音声は開けませんでした', 'err'); return; }
    markers = [];
    nameInput.value = it.name.replace(/\.[a-z0-9]+$/i, ''); nameEdited = true; syncTags();
    await finalizeRecording(dec, true);
    markSaved(it.name); // もう保存一覧にあるもの
    toast('編集画面で開きました', 'ok');
  }

  // ---------- バックアップ（ZIP 書き出し・読み込み） ----------
  async function exportBackup() {
    const items = (await libAll()).sort((a, b) => a.at - b.at);
    toast('バックアップを作っています…');
    // 録音に加えて、記録・ポイント・バッジ・着せ替え・なかまも入れる
    const zip = await makeZip([{ name: 'hibiki_data.json', blob: await backupData(items), at: Date.now() }].concat(items));
    const d = new Date(), fname = `響_バックアップ_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.zip`;
    if (canShareFiles) {
      const file = new File([zip], fname, { type: 'application/zip' });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], title: fname }); return; }
        catch (e) { if (e && e.name === 'AbortError') return; }
      }
    }
    downloadBlob(zip, fname);
    toast(`録音 ${items.length} 件と記録をまとめて書き出しました`, 'ok');
  }
  async function importFiles(fileList) {
    const used = new Set((await libAll()).map(x => x.name));
    const free = (nm) => { if (!used.has(nm)) return nm; const m = nm.match(/^(.*?)(\.[^.]+)?$/); for (let i = 2; ; i++) { const c = `${m[1]}_${i}${m[2] || ''}`; if (!used.has(c)) return c; } };
    let count = 0, skipped = 0, restored = false, stickers = {};
    for (const f of fileList) {
      let entries = [];
      if (/\.zip$/i.test(f.name) || f.type === 'application/zip') {
        try { entries = await readZip(f); } catch (_) { skipped++; continue; }
      } else entries = [{ name: f.name, blob: f }];
      for (const en of entries) {
        if (en.name === 'hibiki_data.json') { stickers = Object.assign(stickers, await restoreData(en.blob)); restored = true; continue; }
        if (!/^audio\//.test(en.blob.type) && !/\.(mp3|wav|m4a|mp4|webm|ogg|aac)$/i.test(en.name)) { skipped++; continue; }
        const nm = free(en.name); used.add(nm);
        await libAdd(nm, en.blob, stickers[en.name] ? { sticker: stickers[en.name] } : null); count++;
      }
    }
    renderLibrary();
    if (count || !restored) toast(count ? `${count} 件を保存一覧に読み込みました${skipped ? `（${skipped} 件は読めませんでした）` : ''}` : '読み込める音声がありませんでした', count ? 'ok' : 'err');
    showTab('lib');
  }
  const importFile = $('importFile');
  $('backupBtn').addEventListener('click', exportBackup);
  $('libBackupBtn').addEventListener('click', exportBackup);
  $('importBtn').addEventListener('click', () => importFile.click());
  $('libImportBtn').addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', async () => {
    const files = Array.from(importFile.files || []); importFile.value = '';
    if (files.length) await importFiles(files);
  });

  restoreBtn.addEventListener('click', async () => {
    lastRec = null;
    const st = await loadState();
    if (!st) { restoreBar.classList.add('hidden'); return; }
    try {
      const arr = await st.wav.arrayBuffer();
      audioBuffer = await new Promise((res, rej) => {
        const p = getCtx().decodeAudioData(arr, res, rej);
        if (p && p.then) p.then(res, rej);
      });
    } catch (e) { toast('復元に失敗しました', 'err'); return; }
    markers = (st.markers || []).slice();
    nameInput.value = st.name || defaultName(); nameEdited = !!st.name; syncTags();
    timerEl.textContent = fmtTimer(audioBuffer.duration);
    statusEl.textContent = `復元しました（${fmtTime(audioBuffer.duration)}）`;
    editCard.classList.remove('disabled');
    saveCard.classList.remove('disabled');
    analyzeCard.classList.remove('disabled');
    waveEmpty.style.display = 'none';
    peaks = null; colorGrid = null; activeSeg = null;
    pitchOut.textContent = tempoOut.textContent = '—';
    renderMarkers();
    setSelection(0, audioBuffer.duration);
    restoreBar.classList.add('hidden');
    refreshEditTab();
    showTab('edit');
    vibrate(20);
  });
  discardBtn.addEventListener('click', () => { clearState(); restoreBar.classList.add('hidden'); });

  // ---------- 口頭コメントを末尾に追加 ----------
  let commentRec = null, commentStream = null, commentChunks = [];
  commentBtn.addEventListener('click', async () => {
    if (!audioBuffer) return;
    if (commentRec && commentRec.state === 'recording') { commentRec.stop(); return; }
    stopPreview();
    const ctx = getCtx();
    setAudioSession('play-and-record');
    try {
      commentStream = await navigator.mediaDevices.getUserMedia({ audio: withMic({ echoCancellation: true, noiseSuppression: true, autoGainControl: true }) });
    } catch (e) { toast('マイクを使用できません', 'err'); return; }
    commentChunks = [];
    commentRec = new MediaRecorder(commentStream);
    commentRec.ondataavailable = (e) => { if (e.data && e.data.size) commentChunks.push(e.data); };
    commentRec.onstop = onCommentStop;
    commentRec.start();
    commentBtn.classList.add('rec');
    commentBtn.textContent = '■ コメント録音中（押して終了）';
    vibrate(20);
  });
  async function onCommentStop() {
    if (commentStream) { commentStream.getTracks().forEach(t => t.stop()); commentStream = null; }
    commentBtn.classList.remove('rec');
    commentBtn.textContent = '🎤 口頭コメントを末尾に追加';
    const blob = new Blob(commentChunks, { type: commentRec.mimeType || 'audio/webm' });
    commentChunks = [];
    let cbuf;
    try {
      const arr = await blob.arrayBuffer();
      const dec = await new Promise((res, rej) => { const p = getCtx().decodeAudioData(arr, res, rej); if (p && p.then) p.then(res, rej); });
      cbuf = await resampleMonoTo(dec, audioBuffer.sampleRate);
    } catch (e) { toast('コメントの取り込みに失敗しました', 'err'); return; }
    // 元の音 ＋ 0.4秒の無音 ＋ コメント を1本につなげる
    const sr = audioBuffer.sampleRate, gap = Math.floor(sr * 0.4);
    const oldLen = audioBuffer.length, addLen = cbuf.length;
    const c0 = cbuf.getChannelData(0);
    const nb = mapCh(audioBuffer, oldLen + gap + addLen, (src, out) => { out.set(src.subarray(0, oldLen), 0); out.set(c0, oldLen + gap); }); // ステレオなら左右とも
    const joinSec = (oldLen + gap) / sr;
    audioBuffer = nb; peaks = null; colorGrid = null;
    if (!markers.some(m => Math.abs(m - joinSec) < 0.05)) { markers.push(joinSec); markers.sort((a, b) => a - b); }
    timerEl.textContent = fmtTimer(audioBuffer.duration);
    activeSeg = null;
    renderMarkers(); setSelection(0, audioBuffer.duration); saveState();
    toast('コメントを末尾に追加しました（印つき）', 'ok'); vibrate(15);
  }
  async function resampleMonoTo(buf, sr) {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const frames = Math.max(1, Math.ceil(buf.duration * sr));
    const off = new OAC(1, frames, sr);
    const s = off.createBufferSource(); s.buffer = buf; s.connect(off.destination); s.start(0);
    return await off.startRendering();
  }

  // ---------- 音程の推移グラフ ----------
  pitchGraphBtn.addEventListener('click', () => {
    if (!audioBuffer) return;
    stopPreview();
    const { data, sr } = selectedMono();
    const win = 2048, hop = Math.floor(sr * 0.03);
    const pts = [];
    for (let i = 0; i + win <= data.length; i += hop) pts.push(autoCorrelate(data.subarray(i, i + win), sr));
    const valid = pts.filter(x => x > 0).sort((a, b) => a - b);
    if (valid.length < 3) { pitchGraph.classList.add('hidden'); toast('音程を検出できませんでした', 'err'); return; }
    const medF = valid[Math.floor(valid.length / 2)];
    const baseMidi = Math.round(69 + 12 * Math.log2(medF / refA));
    drawPitchGraph(pts, baseMidi);
  });
  function drawPitchGraph(pts, baseMidi) {
    pitchGraph.classList.remove('hidden');
    const { w, h, dpr } = fitCanvas(pitchGraph);
    const g = pitchGraph.getContext('2d');
    const range = 60, midY = h / 2, sc = (h * 0.42) / range;
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(62,207,142,.12)'; g.fillRect(0, midY - 10 * sc, w, 20 * sc); // ±10セント＝合っているゾーン
    g.strokeStyle = cssVar('--border'); g.lineWidth = dpr;
    [-40, -20, 0, 20, 40].forEach(c => { const y = midY - c * sc; g.globalAlpha = c === 0 ? 1 : .45; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); });
    g.globalAlpha = 1;
    g.strokeStyle = cssVar('--accent'); g.lineWidth = 2 * dpr; g.beginPath();
    let started = false;
    for (let i = 0; i < pts.length; i++) {
      const f = pts[i], x = (i / (pts.length - 1)) * w;
      if (f > 0) {
        let cents = (69 + 12 * Math.log2(f / refA) - baseMidi) * 100;
        cents = Math.max(-range, Math.min(range, cents));
        const y = midY - cents * sc;
        if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y);
      } else { g.stroke(); g.beginPath(); started = false; }
    }
    g.stroke();
    const idx = ((baseMidi % 12) + 12) % 12;
    g.fillStyle = cssVar('--muted'); g.font = `${11 * dpr}px sans-serif`; g.textBaseline = 'top';
    g.fillText(`基準 ${NOTE_JP[idx]}(${NOTE_EN[idx]}${Math.floor(baseMidi / 12 - 1)})＝真ん中の線（0セント）／緑帯は±10セント`, 6 * dpr, 4 * dpr);
  }

  // ---------- イヤホン/ボタンで録音操作（メディアキー＋キーボード） ----------
  let mediaKeyOn = false, silentEl = null;
  mediaKeyBtn.addEventListener('click', () => { mediaKeyOn ? stopMediaKeys() : startMediaKeys(); });
  function silentWavURL() {
    const sr = 8000, n = sr / 2, ab = new ArrayBuffer(44 + n * 2), v = new DataView(ab);
    const s = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVE'); s(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n * 2, true);
    return URL.createObjectURL(new Blob([ab], { type: 'audio/wav' }));
  }
  function startMediaKeys() {
    if (!('mediaSession' in navigator)) { toast('この端末では使えません', 'err'); return; }
    try { silentEl = new Audio(silentWavURL()); silentEl.loop = true; silentEl.volume = 0; silentEl.play().catch(() => {}); } catch (_) {}
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: '録音アプリ', artist: 'ボタンで録音操作' });
      navigator.mediaSession.setActionHandler('play', () => recBtn.click());
      navigator.mediaSession.setActionHandler('pause', () => recBtn.click());
      navigator.mediaSession.setActionHandler('nexttrack', () => { if (isRecording()) markBtn.click(); });
      navigator.mediaSession.setActionHandler('previoustrack', () => { if (isRecording()) markBtn.click(); });
    } catch (_) {}
    mediaKeyOn = true; mediaKeyBtn.classList.add('on'); mediaKeyBtn.textContent = '🎧 ボタン操作：オン';
    toast('イヤホン等の再生ボタンで録音の開始/停止ができます', 'ok');
  }
  function stopMediaKeys() {
    if (silentEl) { try { silentEl.pause(); } catch (_) {} silentEl = null; }
    try { ['play', 'pause', 'nexttrack', 'previoustrack'].forEach(a => navigator.mediaSession.setActionHandler(a, null)); } catch (_) {}
    mediaKeyOn = false; mediaKeyBtn.classList.remove('on'); mediaKeyBtn.textContent = '🎧 イヤホン/ボタンで録音操作';
  }
  // ---------- 📝 文字起こし（実験・Web Speech API） ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const sttToggle = $('sttToggle'), sttClear = $('sttClear'), sttText = $('sttText'), sttCopy = $('sttCopy'), sttSave = $('sttSave'), sttNote = $('sttNote');
  let sttRec = null, sttOn = false, sttFinal = '';
  if (!SR) {
    sttToggle.disabled = true; sttToggle.classList.add('disabled');
    sttNote.textContent = 'この端末/ブラウザでは使えません（Chromeを試してください）';
  }
  sttToggle.addEventListener('click', () => { sttOn ? sttStop() : sttStart(); });
  function sttStart() {
    if (!SR) return;
    try {
      sttRec = new SR(); sttRec.lang = 'ja-JP'; sttRec.continuous = true; sttRec.interimResults = true;
      sttRec.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) sttFinal += r[0].transcript; else interim += r[0].transcript;
        }
        sttText.value = sttFinal;
        sttNote.textContent = interim ? '認識中… ' + interim : '';
        sttText.scrollTop = sttText.scrollHeight;
      };
      sttRec.onerror = (e) => {
        sttNote.textContent = 'エラー: ' + (e.error === 'not-allowed' ? 'マイクが許可されていません' : e.error === 'network' ? 'ネット接続が必要です' : e.error);
      };
      sttRec.onend = () => {
        if (sttOn) { try { sttRec.start(); } catch (_) {} } // 無音で止まったら自動再開
        else { sttToggle.textContent = '🎙 文字起こし開始'; sttToggle.classList.remove('rec'); }
      };
      sttOn = true; sttRec.start();
      sttToggle.textContent = '■ 停止'; sttToggle.classList.add('rec'); sttNote.textContent = '話してください…';
    } catch (e) { sttNote.textContent = '開始できませんでした'; }
  }
  function sttStop() {
    sttOn = false;
    if (sttRec) { try { sttRec.stop(); } catch (_) {} }
    sttToggle.textContent = '🎙 文字起こし開始'; sttToggle.classList.remove('rec');
  }
  sttText.addEventListener('input', () => { sttFinal = sttText.value; }); // 手直しを反映
  sttClear.addEventListener('click', () => { sttFinal = ''; sttText.value = ''; sttNote.textContent = ''; });
  sttCopy.addEventListener('click', async () => {
    if (!sttText.value.trim()) { toast('文字がありません', 'err'); return; }
    try { await navigator.clipboard.writeText(sttText.value); toast('コピーしました', 'ok'); }
    catch (_) { toast('コピーできませんでした', 'err'); }
  });
  sttSave.addEventListener('click', () => {
    const t = sttText.value.trim();
    if (!t) { toast('文字がありません', 'err'); return; }
    downloadBlob(new Blob([t], { type: 'text/plain' }), (sanitize(nameInput.value) || defaultName()) + '_文字起こし.txt');
    toast('テキストを保存しました', 'ok');
  });

  // キーボード（BTキーボードや一部リモコン）：スペース＝録音/停止、M＝印
  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'button') return; // 二重発火や入力の邪魔を防ぐ
    if (e.code === 'Space') { e.preventDefault(); recBtn.click(); }
    else if (e.key === 'm' || e.key === 'M') { if (isRecording()) { e.preventDefault(); markBtn.click(); } }
  });

  // ---------- 🌈 音程で色分け表示 ----------
  colorBtn.addEventListener('click', () => {
    if (!audioBuffer) return;
    colorMode = !colorMode;
    colorBtn.classList.toggle('looping', colorMode);
    colorBtn.textContent = colorMode ? '🌈 色分け中（押して戻す）' : '🌈 音程で色分け';
    if (colorMode && !colorGrid) toast('緑＝合ってる／赤＝ずれてる', 'ok');
    drawWave();
  });

  // ---------- 🎚 オーバーダブ（重ねて録音） ----------
  let odRec = null, odStream = null, odChunks = [];
  overdubBtn.addEventListener('click', async () => {
    if (!audioBuffer) return;
    if (odRec && odRec.state === 'recording') { odRec.stop(); return; }
    stopPreview();
    const ctx = getCtx();
    setAudioSession('play-and-record');
    try { odStream = await navigator.mediaDevices.getUserMedia({ audio: withMic({ echoCancellation: false, noiseSuppression: false, autoGainControl: false }) }); }
    catch (e) { toast('マイクを使用できません', 'err'); return; }
    odChunks = [];
    odRec = new MediaRecorder(odStream);
    odRec.ondataavailable = (e) => { if (e.data && e.data.size) odChunks.push(e.data); };
    odRec.onstop = onOverdubStop;
    // 既存の録音を鳴らしながら、その上に演奏を録る（イヤホン推奨）
    startPlay(0, audioBuffer.duration, false, overdubBtn);
    odRec.start();
    overdubBtn.textContent = '■ 重ね録り中（押して終了）';
    overdubBtn.classList.add('playing');
    vibrate(20);
  });
  async function onOverdubStop() {
    if (odStream) { odStream.getTracks().forEach(t => t.stop()); odStream = null; }
    stopPreview();
    overdubBtn.textContent = '🎚 重ねて録音';
    overdubBtn.classList.remove('playing');
    const blob = new Blob(odChunks, { type: odRec.mimeType || 'audio/webm' });
    odChunks = [];
    let add;
    try {
      const arr = await blob.arrayBuffer();
      const dec = await new Promise((res, rej) => { const p = getCtx().decodeAudioData(arr, res, rej); if (p && p.then) p.then(res, rej); });
      add = await resampleMonoTo(dec, audioBuffer.sampleRate);
    } catch (e) { toast('重ね録りの取り込みに失敗しました', 'err'); return; }
    // 元の音 ＋ 新しい演奏 を足し合わせる（長さは元に合わせる）
    const sr = audioBuffer.sampleRate, len = audioBuffer.length;
    const a = add.getChannelData(0);
    const nb = mapCh(audioBuffer, len, (o, out) => { // ステレオなら左右とも
      for (let i = 0; i < len; i++) {
        let v = o[i] * 0.85 + (i < a.length ? a[i] * 0.85 : 0);
        out[i] = v < -1 ? -1 : v > 1 ? 1 : v;
      }
    });
    audioBuffer = nb; peaks = null; colorGrid = null; activeSeg = null;
    renderMarkers(); setSelection(0, audioBuffer.duration); saveState();
    toast('重ねて録音しました（イヤホン推奨）', 'ok'); vibrate(15);
  }

  // ---------- 🎼 単音の自動採譜 ----------
  // 選択範囲を採譜して音符の並び [{midi, t, dur}] を返す（ゲームなどでも使う）
  function transcribeNotes() {
    const { data, sr } = selectedMono();
    const win = 2048, hop = Math.floor(sr * 0.03);
    const midis = [];
    for (let i = 0; i + win <= data.length; i += hop) {
      const f = autoCorrelate(data.subarray(i, i + win), sr);
      midis.push(f > 0 ? Math.round(69 + 12 * Math.log2(f / refA)) : -1);
    }
    const med = midis.map((_, k) => {
      const a = [midis[k - 1], midis[k], midis[k + 1]].filter(x => x !== undefined && x >= 0).sort((p, q) => p - q);
      return a.length ? a[Math.floor(a.length / 2)] : -1;
    });
    const minFrames = Math.max(2, Math.round(0.08 / (hop / sr)));
    const notes = [];
    let cur = -1, start = 0;
    const push = (endK) => { if (cur >= 0 && endK - start >= minFrames) notes.push({ midi: cur, t: start * hop / sr, dur: (endK - start) * hop / sr }); };
    for (let k = 0; k < med.length; k++) { if (med[k] !== cur) { push(k); cur = med[k]; start = k; } }
    push(med.length);
    return notes;
  }
  transcribeBtn.addEventListener('click', () => {
    if (!audioBuffer) return;
    stopPreview();
    const notes = transcribeNotes();
    if (!notes.length) { transcribeOut.classList.add('hidden'); rollCanvas.classList.add('hidden'); toast('音を検出できませんでした', 'err'); return; }
    transcribeOut.classList.remove('hidden');
    transcribeOut.textContent = notes.map(n => { const i = ((n.midi % 12) + 12) % 12; return NOTE_JP[i]; }).join(' ');
    drawRoll(notes);
  });
  function drawRoll(notes) {
    rollCanvas.classList.remove('hidden');
    const { w, h, dpr } = fitCanvas(rollCanvas);
    const g = rollCanvas.getContext('2d');
    g.clearRect(0, 0, w, h);
    let lo = Infinity, hi = -Infinity, tEnd = 0;
    notes.forEach(n => { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); tEnd = Math.max(tEnd, n.t + n.dur); });
    lo -= 1; hi += 1;
    const rows = Math.max(1, hi - lo), rh = h / rows, sw = w / (tEnd || 1);
    // 白鍵/黒鍵の横しま
    for (let m = lo; m <= hi; m++) {
      const black = [1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12);
      g.fillStyle = black ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.06)';
      g.fillRect(0, h - (m - lo + 1) * rh, w, rh);
    }
    g.font = `${10 * dpr}px sans-serif`; g.textBaseline = 'middle';
    notes.forEach(n => {
      const x = n.t * sw, bw = Math.max(2 * dpr, n.dur * sw), y = h - (n.midi - lo + 1) * rh;
      g.fillStyle = cssVar('--accent');
      g.fillRect(x, y + rh * 0.15, bw, rh * 0.7);
      const i = ((n.midi % 12) + 12) % 12;
      g.fillStyle = '#fff';
      if (bw > 14 * dpr) g.fillText(NOTE_JP[i], x + 3 * dpr, y + rh / 2);
    });
  }

  // ---------- 🎯 ロングトーン採点 ----------
  let ltStream = null, ltRAF = 0, ltActive = false;
  ltStartBtn.addEventListener('click', async () => {
    if (ltActive) return;
    const ctx = getCtx();
    setAudioSession('play-and-record');
    try { ltStream = await navigator.mediaDevices.getUserMedia({ audio: withMic({ echoCancellation: false, noiseSuppression: false, autoGainControl: false }) }); }
    catch (e) { toast('マイクを使用できません', 'err'); return; }
    const src = ctx.createMediaStreamSource(ltStream);
    const an = ctx.createAnalyser(); an.fftSize = 2048; src.connect(an);
    const buf = new Float32Array(an.fftSize);
    ltActive = true; ltStartBtn.disabled = true;
    ltScore.textContent = '—'; ltScore.className = 'lt-score';
    const centsArr = [], rmsArr = []; const DURATION = 4000; const t0 = performance.now();
    const tick = () => {
      const el = performance.now() - t0;
      an.getFloatTimeDomainData(buf);
      let rms = 0; for (let i = 0; i < buf.length; i++) rms += buf[i] * buf[i]; rms = Math.sqrt(rms / buf.length);
      const f = autoCorrelate(buf, ctx.sampleRate);
      if (f > 0 && rms > 0.01) {
        const midi = 69 + 12 * Math.log2(f / refA);
        centsArr.push((midi - Math.round(midi)) * 100); rmsArr.push(rms);
        const idx = ((Math.round(midi) % 12) + 12) % 12;
        ltNote.innerHTML = `<b>${NOTE_JP[idx]}(${NOTE_EN[idx]})</b> をキープ… 残り ${Math.max(0, ((DURATION - el) / 1000)).toFixed(1)}秒`;
      } else {
        ltNote.textContent = `音を出してください… 残り ${Math.max(0, ((DURATION - el) / 1000)).toFixed(1)}秒`;
      }
      if (el < DURATION) { ltRAF = requestAnimationFrame(tick); }
      else finishLongtone(centsArr, rmsArr);
    };
    tick();
  });
  function finishLongtone(centsArr, rmsArr) {
    cancelAnimationFrame(ltRAF);
    if (ltStream) { ltStream.getTracks().forEach(t => t.stop()); ltStream = null; }
    ltActive = false; ltStartBtn.disabled = false;
    if (centsArr.length < 20) { ltNote.textContent = '音が短すぎます。4秒しっかりのばしてください'; return; }
    // 中央のセントを基準に、そこからの散らばり（安定度）を見る
    const sorted = centsArr.slice().sort((a, b) => a - b);
    const medC = sorted[Math.floor(sorted.length / 2)];
    let pv = 0; for (const c of centsArr) pv += (c - medC) * (c - medC);
    const pitchStd = Math.sqrt(pv / centsArr.length); // セントの標準偏差
    const meanR = rmsArr.reduce((a, b) => a + b, 0) / rmsArr.length;
    let rv = 0; for (const r of rmsArr) rv += (r - meanR) * (r - meanR);
    const volCv = Math.sqrt(rv / rmsArr.length) / (meanR || 1e-6); // 音量のばらつき（相対）
    // スコア化：音程70点＋音量30点
    const pitchScore = Math.max(0, 70 - pitchStd * 3);       // 標準偏差20セントで0点
    const volScore = Math.max(0, 30 - volCv * 60);           // 相対ばらつき0.5で0点
    const score = Math.round(Math.max(0, Math.min(100, pitchScore + volScore)));
    ltScore.textContent = score;
    ltScore.className = 'lt-score ' + (score >= 80 ? 'g' : score >= 60 ? 'y' : 'r');
    const stars = '★'.repeat(Math.round(score / 20)) + '☆'.repeat(5 - Math.round(score / 20));
    ltNote.innerHTML = `${stars}<br>音程のブレ ±${pitchStd.toFixed(0)}セント ／ 音量のムラ ${(volCv * 100).toFixed(0)}%`;
    addGrowth('lt', score);
    award(Math.round(score / 10)); if (score >= 80) unlock('lt80'); if (score >= 95) unlock('lt95');
    vibrate(score >= 80 ? [20, 60, 20] : 20);
  }


  // ========== 🎵 基準音（ドローン） ==========
  const DRONE_NAMES = [['C', 'ド'], ['C♯', 'ド♯'], ['D', 'レ'], ['E♭', 'ミ♭'], ['E', 'ミ'], ['F', 'ファ'], ['F♯', 'ファ♯'], ['G', 'ソ'], ['A♭', 'ラ♭'], ['A', 'ラ'], ['B♭', 'シ♭'], ['B', 'シ']];
  let droneNoteIdx = 10, droneOct = 4, drone = null; // 初期値：B♭（吹奏楽のチューニング音）
  const droneNotesEl = $('droneNotes'), droneBtn = $('droneBtn'), droneVolEl = $('droneVol'), droneNoteEl = $('droneNote');
  DRONE_NAMES.forEach(([en, ja], i) => {
    const b = document.createElement('button');
    b.innerHTML = `${en}<small>${ja}</small>`; b.classList.toggle('on', i === droneNoteIdx);
    b.addEventListener('click', () => {
      droneNoteIdx = i;
      droneNotesEl.querySelectorAll('button').forEach((x, k) => x.classList.toggle('on', k === i));
      if (drone) droneRetune(); else droneStart();
    });
    droneNotesEl.appendChild(b);
  });
  document.querySelectorAll('#droneOct button').forEach(b => b.addEventListener('click', () => {
    droneOct = +b.dataset.oct;
    document.querySelectorAll('#droneOct button').forEach(x => x.classList.toggle('on', x === b));
    if (drone) droneRetune();
  }));
  const droneFreq = () => refA * Math.pow(2, (12 * (droneOct + 1) + droneNoteIdx - 69) / 12);
  const droneLabel = () => `${DRONE_NAMES[droneNoteIdx][0]}${droneOct}（${droneFreq().toFixed(1)}Hz・A=${refA}）`;
  function droneStart() {
    const ctx = getCtx(); if (ctx.state === 'suspended') ctx.resume();
    setAudioSession('playback');
    const out = ctx.createGain(); out.gain.value = 0;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2200;
    const f = droneFreq();
    // やわらかいオルガン風：基音＋オクターブ上＋少しだけ5度上
    const parts = [[1, 'sine', 0.6], [2, 'triangle', 0.18], [3, 'sine', 0.08]].map(([m, type, v]) => {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f * m;
      const g = ctx.createGain(); g.gain.value = v; o.connect(g); g.connect(lp); o.start(); return { o, m };
    });
    lp.connect(out); out.connect(ctx.destination);
    out.gain.setTargetAtTime(droneVolEl.value / 100 * 0.5, ctx.currentTime, 0.08);
    drone = { out, parts };
    droneBtn.textContent = '■ 止める'; droneNoteEl.textContent = '鳴らしています：' + droneLabel();
  }
  function droneRetune() {
    const ctx = getCtx(), f = droneFreq();
    drone.parts.forEach(({ o, m }) => o.frequency.setTargetAtTime(f * m, ctx.currentTime, 0.02));
    droneNoteEl.textContent = '鳴らしています：' + droneLabel();
  }
  function droneStop() {
    if (!drone) return;
    const ctx = getCtx(), d = drone; drone = null;
    d.out.gain.setTargetAtTime(0, ctx.currentTime, 0.06);
    setTimeout(() => { d.parts.forEach(({ o }) => { try { o.stop(); } catch (_) {} }); d.out.disconnect(); }, 400);
    droneBtn.textContent = '▶ 基準音を鳴らす'; droneNoteEl.textContent = '';
  }
  droneBtn.addEventListener('click', () => { if (drone) droneStop(); else droneStart(); });
  droneVolEl.addEventListener('input', () => { if (drone) drone.out.gain.setTargetAtTime(droneVolEl.value / 100 * 0.5, getCtx().currentTime, 0.03); });

  // ========== 🆚 お手本とくらべる（A/B） ==========
  let abRef = null, abRefName = '', abPlay = null, abOnA = false;
  const abSetRef = $('abSetRef'), abRefInfo = $('abRefInfo'), abPlayBtn = $('abPlay'), abSwitch = $('abSwitch');
  function abInfo() { abRefInfo.textContent = abRef ? `お手本：${abRefName}（${fmtTime(abRef.duration)}）` : 'お手本はまだありません'; }
  async function loadAbRef() {
    try {
      const db = await openDB();
      const st = await new Promise((res) => { const rq = db.transaction(STORE, 'readonly').objectStore(STORE).get('ref'); rq.onsuccess = () => res(rq.result || null); rq.onerror = () => res(null); });
      if (!st) return;
      const arr = await st.wav.arrayBuffer();
      abRef = await new Promise((res, rej) => { const p = getCtx().decodeAudioData(arr, res, rej); if (p && p.then) p.then(res, rej); });
      abRefName = st.name || 'お手本'; abInfo();
    } catch (_) {}
  }
  abSetRef.addEventListener('click', async () => {
    if (!audioBuffer) { toast('先に録音してください', 'err'); return; }
    const { data, sr } = selectedMono();
    const b = newBuf(data.length, sr); b.getChannelData(0).set(data);
    abRef = b; abRefName = (nameInput.value || 'お手本') + (selEnd - selStart < audioBuffer.duration - 0.01 ? ` ${fmtTime(selStart)}〜` : '');
    abInfo(); toast('お手本にしました（次に開いたときも残ります）', 'ok'); vibrate(15);
    try {
      const db = await openDB();
      db.transaction(STORE, 'readwrite').objectStore(STORE).put({ wav: encodeWav(b, 0, b.duration), name: abRefName, at: Date.now() }, 'ref');
    } catch (_) {}
  });
  function abStop() {
    if (!abPlay) return;
    abPlay.srcs.forEach(x => { try { x.stop(); } catch (_) {} });
    abPlay = null; abPlayBtn.textContent = '▶ くらべて再生'; abSwitch.disabled = true;
  }
  function abSwitchUI() {
    abSwitch.innerHTML = abOnA ? '今：<b>A</b> お手本' : '今：<b>B</b> 自分';
    abSwitch.classList.toggle('a', abOnA);
  }
  abPlayBtn.addEventListener('click', () => {
    if (abPlay) { abStop(); return; }
    if (!abRef) { toast('先に「お手本にする」を押してください', 'err'); return; }
    if (!audioBuffer) { toast('くらべる録音（B）がありません', 'err'); return; }
    stopPreview(); droneStop();
    const ctx = getCtx(); if (ctx.state === 'suspended') ctx.resume();
    setAudioSession('playback');
    const { data, sr } = selectedMono();
    const bb = newBuf(data.length, sr); bb.getChannelData(0).set(data);
    // 2つを同時に流し、音量だけ切り替える（位置がずれない）
    const mk = (buf, on) => { const s = ctx.createBufferSource(); s.buffer = buf; const g = ctx.createGain(); g.gain.value = on ? 1 : 0; s.connect(g); g.connect(ctx.destination); return { s, g }; };
    const A = mk(abRef, abOnA), B = mk(bb, !abOnA), t0 = ctx.currentTime + 0.05;
    A.s.start(t0); B.s.start(t0);
    const longer = abRef.duration >= bb.duration ? A.s : B.s;
    abPlay = { A, B, srcs: [A.s, B.s] };
    longer.onended = () => { if (abPlay && abPlay.A === A) abStop(); };
    abPlayBtn.textContent = '■ 止める'; abSwitch.disabled = false; abSwitchUI();
  });
  abSwitch.addEventListener('click', () => {
    abOnA = !abOnA; abSwitchUI(); vibrate(8);
    if (!abPlay) return;
    const t = getCtx().currentTime;
    abPlay.A.g.gain.setTargetAtTime(abOnA ? 1 : 0, t, 0.01);
    abPlay.B.g.gain.setTargetAtTime(abOnA ? 0 : 1, t, 0.01);
  });
  loadAbRef();

  // ========== 📈 成長の記録 ==========
  const growCanvas = $('growCanvas'), growSum = $('growSum');
  function growLoad() { try { return JSON.parse(localStorage.getItem('hibiki.growth') || '[]'); } catch (_) { return []; } }
  function addGrowth(kind, v) {
    const h = growLoad(); h.push({ t: Date.now(), k: kind, v });
    while (h.length > 500) h.shift();
    try { localStorage.setItem('hibiki.growth', JSON.stringify(h)); } catch (_) {}
    drawGrowth();
  }
  function drawGrowth() {
    const h = growLoad();
    const { w, h: H, dpr } = fitCanvas(growCanvas);
    if (w < 10) return;
    const g = growCanvas.getContext('2d'); g.clearRect(0, 0, w, H);
    const L = 30 * dpr, R = 8 * dpr, T = 10 * dpr, B = 20 * dpr, pw = w - L - R, ph = H - T - B;
    g.font = `${10 * dpr}px sans-serif`; g.fillStyle = cssVar('--muted'); g.textBaseline = 'middle';
    for (const y of [0, 50, 100]) {
      const py = T + ph * (1 - y / 100);
      g.fillStyle = cssVar('--border'); g.fillRect(L, py, pw, Math.max(1, dpr));
      g.fillStyle = cssVar('--muted'); g.fillText(String(y), 4 * dpr, py);
    }
    if (!h.length) { growSum.textContent = 'まだ記録がありません（ロングトーン採点や通知表を使うと記録されます）'; return; }
    const t0 = h[0].t, t1 = Math.max(t0 + 1, h[h.length - 1].t);
    const series = [['lt', cssVar('--accent'), 'ロングトーン'], ['rep', '#3ecf8e', '音程OK率']];
    // 横軸は回数順（日付は両端に表示）
    for (const [k, col] of series) {
      const pts = h.map((e, i) => ({ e, i })).filter(x => x.e.k === k);
      if (!pts.length) continue;
      g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 2 * dpr; g.beginPath();
      pts.forEach(({ e, i }, j) => {
        const x = L + (h.length === 1 ? pw / 2 : pw * i / (h.length - 1)), y = T + ph * (1 - e.v / 100);
        if (j) g.lineTo(x, y); else g.moveTo(x, y);
      });
      g.stroke();
      pts.forEach(({ e, i }) => { const x = L + (h.length === 1 ? pw / 2 : pw * i / (h.length - 1)), y = T + ph * (1 - e.v / 100); g.beginPath(); g.arc(x, y, 3 * dpr, 0, Math.PI * 2); g.fill(); });
    }
    const dl = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
    g.fillStyle = cssVar('--muted'); g.textBaseline = 'top';
    g.fillText(dl(t0), L, H - 14 * dpr); const e = dl(t1); g.fillText(e, w - R - g.measureText(e).width, H - 14 * dpr);
    const parts = series.map(([k, col, name]) => {
      const v = h.filter(x => x.k === k).map(x => x.v);
      if (!v.length) return '';
      const first = v.slice(0, 3), last = v.slice(-3), avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
      const diff = Math.round(avg(last) - avg(first));
      return `<span style="color:${col}">●</span> ${name}：最新 ${v[v.length - 1]}・最高 ${Math.max(...v)}（${v.length}回${v.length >= 4 ? `、はじめより ${diff >= 0 ? '+' : ''}${diff}` : ''}）`;
    }).filter(Boolean);
    growSum.innerHTML = parts.join('<br>');
  }
  $('growClear').addEventListener('click', () => {
    if (!confirm('成長の記録をすべて消しますか？')) return;
    try { localStorage.removeItem('hibiki.growth'); } catch (_) {}
    drawGrowth();
  });
  $('growCard').addEventListener('toggle', () => { if ($('growCard').open) requestAnimationFrame(drawGrowth); });

  // ========== 🔁 ループ重ね録り（ルーパー） ==========
  let loopBuf = null, loopHist = [], loopSrc = null, loopPlaying = false, loopOff = 0, loopBusy = false;
  function loopSetNote(t) { loopNote.textContent = t; }
  loopBase.addEventListener('click', () => {
    if (!audioBuffer) { toast('先に録音してください', 'err'); return; }
    stopLoop();
    const { data, sr } = selectedMono();
    if (data.length < sr * 0.2) { toast('もう少し長い範囲を選んでください', 'err'); return; }
    const nb = getCtx().createBuffer(1, data.length, sr);
    nb.getChannelData(0).set(data);
    loopBuf = nb; loopHist = [];
    loopSetNote(`土台ループ ${nb.duration.toFixed(1)}秒。▶ループ再生や🎙重ねて録るへ`);
    toast('土台ループを作りました', 'ok'); vibrate(15);
  });
  function startLoop() {
    if (!loopBuf) return;
    const ctx = getCtx();
    loopSrc = ctx.createBufferSource(); loopSrc.buffer = loopBuf; loopSrc.loop = true;
    loopSrc.connect(ctx.destination); loopSrc.start();
    loopPlaying = true; loopPlay.textContent = '■ 停止'; loopPlay.classList.add('playing');
  }
  function stopLoop() {
    if (loopSrc) { try { loopSrc.stop(); } catch (_) {} loopSrc = null; }
    loopPlaying = false; loopPlay.textContent = '▶ ループ再生'; loopPlay.classList.remove('playing');
  }
  loopPlay.addEventListener('click', () => {
    if (!loopBuf) { toast('先に土台ループを作ってください', 'err'); return; }
    loopPlaying ? stopLoop() : startLoop();
  });
  // ループを1周ぶん再生しながら録音し、重ねる
  loopOver.addEventListener('click', async () => {
    if (!loopBuf) { toast('先に土台ループを作ってください', 'err'); return; }
    if (loopBusy) return;
    loopBusy = true; stopLoop();
    const ctx = getCtx(); setAudioSession('play-and-record');
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: withMic({ echoCancellation: false, noiseSuppression: false, autoGainControl: false }) }); }
    catch (e) { toast('マイクを使用できません', 'err'); loopBusy = false; return; }
    const rate = loopBuf.sampleRate, len = loopBuf.length;
    const rec = new Float32Array(len); let pos = 0;
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const zero = ctx.createGain(); zero.gain.value = 0;
    src.connect(proc); proc.connect(zero); zero.connect(ctx.destination);
    const play = ctx.createBufferSource(); play.buffer = loopBuf; play.connect(ctx.destination); play.start();
    proc.onaudioprocess = (e) => {
      const d = e.inputBuffer.getChannelData(0);
      for (let i = 0; i < d.length && pos < len; i++) rec[pos++] = d[i];
    };
    loopOver.classList.add('rec'); loopOver.textContent = '● 重ね録り中…'; loopSetNote('演奏してください（1周）');
    await new Promise(r => setTimeout(r, loopBuf.duration * 1000 + 250));
    proc.disconnect(); zero.disconnect(); try { src.disconnect(); } catch (_) {}
    stream.getTracks().forEach(t => t.stop());
    try { play.stop(); } catch (_) {}
    const shift = Math.round(loopOff * rate);
    loopHist.push(loopBuf);
    if (loopHist.length > 12) loopHist.shift();
    const nb = ctx.createBuffer(1, len, rate), out = nb.getChannelData(0), base = loopBuf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const j = ((i + shift) % len + len) % len; // ループなので回り込み
      let v = base[i] * 0.92 + rec[j] * 0.92;
      out[i] = v < -1 ? -1 : v > 1 ? 1 : v;
    }
    loopBuf = nb;
    loopOver.classList.remove('rec'); loopOver.textContent = '🎙 重ねて録る（1周）';
    loopSetNote(`重ねました（${loopHist.length}回）。続けて重ねる／▶で聴く／💾保存`);
    vibrate(15); loopBusy = false;
    startLoop();
  });
  loopUndo.addEventListener('click', () => {
    if (!loopHist.length) { toast('戻せる履歴がありません', 'err'); return; }
    stopLoop(); loopBuf = loopHist.pop();
    loopSetNote(`1つ戻しました（残り履歴 ${loopHist.length}）`);
  });
  loopReset.addEventListener('click', () => { stopLoop(); loopBuf = null; loopHist = []; loopSetNote('リセットしました。「①選択範囲を土台に」から'); });
  document.querySelectorAll('.loopoff').forEach(b => b.addEventListener('click', () => {
    loopOff = parseFloat(b.dataset.off);
    document.querySelectorAll('.loopoff').forEach(x => x.classList.toggle('on', x === b));
  }));
  loopSave.addEventListener('click', async () => {
    if (!loopBuf) { toast('先にループを作ってください', 'err'); return; }
    stopLoop();
    const blob = await encodeAudioAsync(loopBuf, 0, loopBuf.duration, '💾 ループを保存中…');
    const name = await uniqueName((sanitize(nameInput.value) || defaultName()) + '_ループ');
    downloadBlob(blob, name); await libAdd(name, blob); renderLibrary();
    toast('ループを保存しました', 'ok');
  });

  // ========== 🎭 ひとりアンサンブル（自動ハモリ） ==========
  let harmSemi = -3, harmSrc = null;
  document.querySelectorAll('.harm').forEach(b => b.addEventListener('click', () => {
    harmSemi = parseInt(b.dataset.semi, 10);
    document.querySelectorAll('.harm').forEach(x => x.classList.toggle('on', x === b));
  }));
  function buildHarmony() {
    const { data, sr } = selectedMono();
    const win = 2048, hop = Math.floor(sr * 0.02);
    const nb = getCtx().createBuffer(1, data.length, sr), out = nb.getChannelData(0);
    for (let i = 0; i < data.length; i++) out[i] = data[i] * 0.9;
    let phase = 0;
    for (let k = 0; k * hop + win <= data.length; k++) {
      const i = k * hop, seg = data.subarray(i, i + win);
      const f = autoCorrelate(seg, sr);
      let rms = 0; for (let j = 0; j < win; j++) rms += seg[j] * seg[j]; rms = Math.sqrt(rms / win);
      const hz = f > 0 ? f * Math.pow(2, harmSemi / 12) : 0;
      const end = Math.min(data.length, i + hop);
      for (let n = i; n < end; n++) {
        if (hz > 0) { phase += 2 * Math.PI * hz / sr; out[n] += (Math.sin(phase) + 0.3 * Math.sin(2 * phase) + 0.15 * Math.sin(3 * phase)) * Math.min(0.5, rms * 1.2) * 0.5; }
      }
      if (hz <= 0) phase = 0;
    }
    for (let i = 0; i < out.length; i++) out[i] = out[i] < -1 ? -1 : out[i] > 1 ? 1 : out[i];
    return nb;
  }
  harmPlay.addEventListener('click', () => {
    if (!audioBuffer) { toast('先に録音してください', 'err'); return; }
    if (harmSrc) { try { harmSrc.stop(); } catch (_) {} harmSrc = null; harmPlay.textContent = '🎧 ハモリを聴く'; return; }
    stopPreview();
    harmNote.textContent = '合成中…';
    setTimeout(() => {
      const nb = buildHarmony(), ctx = getCtx();
      const s = ctx.createBufferSource(); s.buffer = nb; s.connect(ctx.destination); s.start();
      harmSrc = s; harmPlay.textContent = '■ 停止'; harmNote.textContent = 'ハモリ再生中（イヤホン推奨）';
      s.onended = () => { if (harmSrc === s) { harmSrc = null; harmPlay.textContent = '🎧 ハモリを聴く'; harmNote.textContent = '合唱・二重奏の練習に。イヤホン推奨。'; } };
    }, 30);
  });
  harmSave.addEventListener('click', async () => {
    if (!audioBuffer) { toast('先に録音してください', 'err'); return; }
    harmNote.textContent = '合成中…';
    setTimeout(async () => {
      const nb = buildHarmony();
      const blob = await encodeAudioAsync(nb, 0, nb.duration, '💾 ハモリを保存中…');
      const name = await uniqueName(baseName() + '_ハモリ');
      downloadBlob(blob, name); await libAdd(name, blob); renderLibrary();
      harmNote.textContent = `「${name}」を保存しました`;
      toast('ハモリ入りを保存しました', 'ok');
    }, 30);
  });

  // ========== 🗺 合奏まるごと通知表 ==========
  function estimateTempo(data, sr) {
    const hop = Math.max(1, Math.floor(sr * 0.005)), n = Math.floor(data.length / hop);
    if (n < 40) return 0;
    const nov = new Float32Array(n); let prev = 0, mean = 0;
    for (let k = 0; k < n; k++) { let s = 0; for (let i = k * hop; i < (k + 1) * hop; i++) s += data[i] * data[i]; const e = Math.sqrt(s / hop); nov[k] = Math.max(0, e - prev); prev = e; mean += nov[k]; }
    mean /= n; for (let k = 0; k < n; k++) nov[k] -= mean;
    const hopT = hop / sr, minLag = Math.max(1, Math.round(60 / 240 / hopT)), maxLag = Math.min(n - 1, Math.round(60 / 40 / hopT));
    const ac = new Float32Array(maxLag + 2); let gm = 0;
    for (let lag = minLag; lag <= maxLag; lag++) { let c = 0; for (let i = 0; i < n - lag; i++) c += nov[i] * nov[i + lag]; ac[lag] = c / (n - lag); if (ac[lag] > gm) gm = ac[lag]; }
    if (gm <= 0) return 0; const thr = 0.75 * gm; let best = -1;
    for (let lag = minLag + 1; lag < maxLag; lag++) { if (ac[lag] >= thr && ac[lag] >= ac[lag - 1] && ac[lag] > ac[lag + 1]) { best = lag; break; } }
    if (best < 0) return 0; let bpm = 60 / (best * hopT); while (bpm < 60) bpm *= 2; while (bpm > 200) bpm /= 2; return Math.round(bpm);
  }
  reportBtn.addEventListener('click', () => {
    if (!audioBuffer) { toast('先に録音してください', 'err'); return; }
    stopPreview();
    const { data, sr } = selectedMono();
    const win = 2048, hop = Math.floor(sr * 0.04);
    let cnt = 0, sumAbs = 0, inTune = 0; const cents = [];
    for (let i = 0; i + win <= data.length; i += hop) {
      const f = autoCorrelate(data.subarray(i, i + win), sr);
      if (f > 0) { const midi = 69 + 12 * Math.log2(f / refA); const c = (midi - Math.round(midi)) * 100; cents.push(c); sumAbs += Math.abs(c); if (Math.abs(c) <= 15) inTune++; cnt++; }
      else cents.push(null);
    }
    let peak = 0, mean = 0, m = 0;
    for (let i = 0; i < data.length; i += 64) { const a = Math.abs(data[i]); peak = Math.max(peak, a); mean += a; m++; }
    mean /= (m || 1);
    drawReport({
      avgCent: cnt ? sumAbs / cnt : 0,
      inTuneRatio: cnt ? inTune / cnt : 0,
      dur: selEnd - selStart,
      tempo: estimateTempo(data, sr),
      dynamics: peak / (mean || 1e-6),
      cents
    });
    if (cnt >= 10) addGrowth('rep', Math.round(inTune / cnt * 100));
    reportActions.classList.remove('hidden');
    if (canShareFiles) reportShare.classList.remove('hidden');
  });
  function drawReport(s) {
    const dpr = window.devicePixelRatio || 1;
    const dispW = reportCanvas.clientWidth || 320, dispH = Math.round(dispW * 0.66);
    reportCanvas.style.height = dispH + 'px';
    reportCanvas.width = dispW * dpr; reportCanvas.height = dispH * dpr;
    const W = reportCanvas.width, H = reportCanvas.height, g = reportCanvas.getContext('2d');
    const P = 16 * dpr;
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#f4f0ff'; g.fillRect(0, 0, W, 6 * dpr); // 上部アクセント帯
    const grad = g.createLinearGradient(0, 0, W, 0); grad.addColorStop(0, '#4a63e7'); grad.addColorStop(1, '#7b5cf0');
    g.fillStyle = grad; g.fillRect(0, 0, W, 5 * dpr);
    g.fillStyle = '#1b2430'; g.textBaseline = 'top';
    g.font = `800 ${17 * dpr}px sans-serif`; g.fillText('合奏の通知表', P, P + 4 * dpr);
    const d = new Date();
    g.fillStyle = '#737d8c'; g.font = `${11 * dpr}px sans-serif`;
    g.fillText(`${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}  ${(sanitize(nameInput.value) || '').slice(0, 20)}`, P, P + 28 * dpr);
    const pitchScore = Math.max(0, Math.min(100, Math.round(100 - s.avgCent * 2.2)));
    const tiles = [
      { t: '音程スコア', v: pitchScore + '点', c: pitchScore >= 80 ? '#14a06a' : pitchScore >= 60 ? '#c47a1e' : '#ef4b5e' },
      { t: '合ってる割合', v: Math.round(s.inTuneRatio * 100) + '%', c: '#4a63e7' },
      { t: 'テンポ', v: s.tempo ? '♩=' + s.tempo : '—', c: '#7b5cf0' },
      { t: '長さ', v: s.dur.toFixed(1) + '秒', c: '#1b2430' }
    ];
    const tw = (W - P * 2 - 3 * 10 * dpr) / 4, ty = P + 54 * dpr, th = 62 * dpr;
    tiles.forEach((tile, i) => {
      const x = P + i * (tw + 10 * dpr);
      g.fillStyle = '#f1f4fa'; roundRect(g, x, ty, tw, th, 8 * dpr); g.fill();
      g.fillStyle = '#737d8c'; g.font = `${9.5 * dpr}px sans-serif`; g.textAlign = 'center';
      g.fillText(tile.t, x + tw / 2, ty + 8 * dpr);
      g.fillStyle = tile.c; g.font = `800 ${16 * dpr}px sans-serif`;
      g.fillText(tile.v, x + tw / 2, ty + 30 * dpr);
      g.textAlign = 'left';
    });
    // 音程の推移ミニグラフ
    const gy = ty + th + 16 * dpr, gh = H - gy - 44 * dpr, gw = W - P * 2;
    g.fillStyle = '#f7f9fd'; roundRect(g, P, gy, gw, gh, 8 * dpr); g.fill();
    g.fillStyle = 'rgba(20,160,106,.10)'; g.fillRect(P, gy + gh / 2 - gh * 0.18, gw, gh * 0.36);
    g.strokeStyle = 'rgba(20,160,106,.4)'; g.lineWidth = dpr;
    g.beginPath(); g.moveTo(P, gy + gh / 2); g.lineTo(P + gw, gy + gh / 2); g.stroke();
    g.strokeStyle = '#4a63e7'; g.lineWidth = 2 * dpr; g.beginPath();
    let started = false;
    for (let i = 0; i < s.cents.length; i++) {
      const c = s.cents[i]; if (c == null) { g.stroke(); g.beginPath(); started = false; continue; }
      const x = P + (i / (s.cents.length - 1)) * gw;
      const yy = gy + gh / 2 - Math.max(-40, Math.min(40, c)) / 40 * (gh / 2 - 4 * dpr);
      if (!started) { g.moveTo(x, yy); started = true; } else g.lineTo(x, yy);
    }
    g.stroke();
    // ひとことコメント
    let msg = pitchScore >= 80 ? 'すばらしい音程！この調子で。' : pitchScore >= 60 ? '音程まずまず。のばす音を意識しよう。' : 'まずはチューナーで基準を合わせよう。';
    g.fillStyle = '#737d8c'; g.font = `${11 * dpr}px sans-serif`; g.textBaseline = 'bottom';
    g.fillText(msg, P, H - 14 * dpr);
    g.fillStyle = '#b6bdc9'; g.font = `${9 * dpr}px sans-serif`; g.textAlign = 'right';
    g.fillText('Hibiki', W - P, H - 14 * dpr); g.textAlign = 'left';
    reportCanvas.classList.remove('hidden');
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function reportName() { return (sanitize(nameInput.value) || defaultName()) + '_通知表.png'; }
  reportSave.addEventListener('click', () => { reportCanvas.toBlob(b => b && downloadBlob(b, reportName()), 'image/png'); });
  reportShare.addEventListener('click', () => {
    reportCanvas.toBlob(async b => {
      if (!b) return;
      try { await navigator.share({ files: [new File([b], reportName(), { type: 'image/png' })], title: '合奏の通知表' }); }
      catch (e) { if (e && e.name !== 'AbortError') downloadBlob(b, reportName()); }
    }, 'image/png');
  });

  // ---------- タブ切り替え ----------
  const tabPanels = Array.from(document.querySelectorAll('[data-tab]'));
  const tabBtns = Array.from(document.querySelectorAll('.tabbar button'));
  function showTab(name) {
    tabPanels.forEach(el => el.classList.toggle('on', el.getAttribute('data-tab') === name));
    tabBtns.forEach(b => b.classList.toggle('on', b.dataset.go === name));
    curTab = name; try { dockRefresh(); } catch (_) {}
    window.scrollTo(0, 0);
    // 表示されてから描き直す（隠れている間はキャンバスの大きさが0になるため）
    requestAnimationFrame(() => { if (audioBuffer) { peaks = null; drawWave(); } if (name === 'look') drawLookPreviews(); });
  }
  tabBtns.forEach(b => b.addEventListener('click', () => showTab(b.dataset.go)));
  // 録音の有無で編集タブの中身を出し分け（灰色の空画面を出さない）
  const editEmpty = $('editEmpty'), fxCard = $('fxCard'), fxUndo = $('fxUndo'), fxNote = $('fxNote');
  function refreshEditTab() {
    const has = !!audioBuffer;
    editEmpty.classList.toggle('hidden', has);
    editCard.classList.toggle('hidden', !has);
    fxCard.classList.toggle('hidden', !has);
    $('kpCard').classList.toggle('hidden', !has);
    $('pbCard').classList.toggle('hidden', !has);
    $('rcCard').classList.toggle('hidden', !has);
    saveCard.classList.toggle('hidden', !has);
    try { dockRefresh(); } catch (_) {}
  }

  // ---------- 操作を楽にする工夫（スクロールと手順を減らす） ----------
  // ① 編集タブの下に、いつでも押せる「再生・元に戻す・保存」バー（下までスクロールしなくていい）
  const edDock = $('edDock'), edJump = $('edJump');
  let curTab = 'rec';
  function dockRefresh() {
    const show = curTab === 'edit' && !!audioBuffer;
    edDock.classList.toggle('hidden', !show); edJump.classList.toggle('hidden', !audioBuffer);
    document.body.classList.toggle('has-dock', show);
    if (!show) return;
    const ok = !unsaved;
    $('dkSave').textContent = ok ? '✓ 保存ずみ' : '💾 保存';
    $('dkSave').classList.toggle('primary', !ok);
    $('dkUndo').disabled = !fxHist.length;
    $('dkPlay').textContent = audioEl.paused ? '▶' : '■';
  }
  $('dkPlay').addEventListener('click', () => playBtn.click());
  $('dkUndo').addEventListener('click', () => { fxUndo.click(); toast('1つ前に戻しました', 'ok'); dockRefresh(); });
  $('dkSave').addEventListener('click', () => save());
  setInterval(() => { if (edDock.classList.contains('hidden')) return; $('dkTime').textContent = fmtTime(nowPos()); $('dkPlay').textContent = audioEl.paused ? '▶' : '■'; $('dkUndo').disabled = !fxHist.length; }, 150);
  // ② 編集タブの上の「ジャンプ」ボタン：押すとその機能だけ開いて、そこへ移動（ほかは自動でたたむ）
  const ED_FOLDS = ['fxCard', 'kpCard', 'pbCard', 'rcCard'].map($);
  ED_FOLDS.forEach(d => d.addEventListener('toggle', () => { if (d.open) ED_FOLDS.forEach(o => { if (o !== d && o.open) o.open = false; }); edJumpMark(); }));
  function edJumpMark() { edJump.querySelectorAll('button').forEach(b => { const t = $(b.dataset.j); b.classList.toggle('on', t.tagName === 'DETAILS' && t.open); }); }
  edJump.addEventListener('click', (e) => {
    const b = e.target.closest('[data-j]'); if (!b) return;
    const t = $(b.dataset.j);
    if (t.tagName === 'DETAILS') t.open = true;
    requestAnimationFrame(() => requestAnimationFrame(() => t.scrollIntoView({ block: 'start', behavior: 'smooth' })));
    vibrate(6);
  });
  // ③ エフェクトは種類ごとに切り替え（長い一覧を下まで見なくていい）
  (function fxCats() {
    const heads = Array.from(fxCard.querySelectorAll('.fx-h')); if (!heads.length) return;
    const bar = document.createElement('div'); bar.className = 'fx-cats'; bar.id = 'fxCats';
    const short = { '整える': '整える', '響き': '響き', 'おもしろ': 'おもしろ', 'ボイスチェンジ': '声', '加工': '加工', '選んだ部分の音量': '音量' };
    const saved = loadPref('fxcat', '');
    const pick = (i) => { heads.forEach((h, k) => { h.nextElementSibling.classList.toggle('hidden', k !== i); }); bar.querySelectorAll('button').forEach((b, k) => b.classList.toggle('on', k === i)); savePref('fxcat', String(i)); };
    heads.forEach((h, i) => { const b = document.createElement('button'); b.textContent = short[h.textContent.trim()] || h.textContent.trim(); b.addEventListener('click', () => pick(i)); bar.appendChild(b); h.classList.add('hidden'); });
    heads[0].parentNode.insertBefore(bar, heads[0]);
    pick(Math.min(heads.length - 1, Math.max(0, parseInt(saved, 10) || 0)));
  })();
  $('toRecBtn').addEventListener('click', () => { showTab('rec'); recBtn.click(); });
  // ---------- 📂 音源を開いて加工する ----------
  // 音楽・前に録った音・動画の音を開く。ステレオはステレオのまま加工・保存する
  let autoName = null; // 開いた音源の名前に、かけたエフェクト名を自動で付ける（自分で名前を変えたらやめる）
  const openFile = $('openFile');
  document.querySelectorAll('.open-src').forEach(b => b.addEventListener('click', () => { getCtx(); openFile.click(); }));
  openFile.addEventListener('change', () => { const f = openFile.files && openFile.files[0]; openFile.value = ''; if (f) openSourceFile(f); });
  async function openSourceFile(file) {
    if (isRecording()) { toast('録音を止めてから開いてね', 'err'); return; }
    if (unsaved && audioBuffer && !confirm('まだ保存していない録音があります。\n開くと、今の録音は置き換わります。\n開きますか？')) return;
    const ctx = getCtx();
    stopPreview();
    busy('📂 音源を開いています…');
    let dec;
    try {
      const arr = await file.arrayBuffer();
      dec = await new Promise((res, rej) => { const p = ctx.decodeAudioData(arr, res, rej); if (p && p.then) p.then(res, rej); });
    } catch (_) { busy(false); toast('このファイルは開けませんでした（MP3・WAV・M4A・動画などが開けます）', 'err'); return; }
    busy(false);
    lastRec = null; markers = [];
    const base = sanitize(file.name.replace(/\.[^.]+$/, '')) || defaultName();
    nameInput.value = base; nameEdited = true; syncTags();
    await finalizeRecording(dec, true);
    autoName = { base, fx: [], typed: false };
    statusEl.textContent = `音源を開きました（${fmtTime(audioBuffer.duration)}）`;
    $('fxCard').open = true;
    toast(`「${file.name}」を開きました${audioBuffer.numberOfChannels > 1 ? '（ステレオ）' : ''}`, 'ok');
  }
  // パソコンでは、ファイルを画面にドラッグして離しても開ける
  let dragDepth = 0;
  const hasFile = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  document.addEventListener('dragenter', (e) => { if (!hasFile(e)) return; e.preventDefault(); dragDepth++; $('dropHint').classList.remove('hidden'); });
  document.addEventListener('dragover', (e) => { if (hasFile(e)) e.preventDefault(); });
  document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('dropHint').classList.add('hidden'); } });
  document.addEventListener('drop', (e) => {
    if (!hasFile(e)) return;
    e.preventDefault(); dragDepth = 0; $('dropHint').classList.add('hidden');
    const f = Array.from(e.dataTransfer.files).find(x => /^(audio|video)\//.test(x.type) || /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|webm|mp4|mov|m4v|caf|aiff?)$/i.test(x.name));
    if (f) openSourceFile(f); else toast('音声・動画のファイルを入れてね', 'err');
  });
  // エフェクトをかけたら、名前を「元の名前_ホール」のようにする
  function noteFxName(fxName) {
    if (!autoName || autoName.typed) return;
    if (!autoName.fx.includes(fxName)) autoName.fx.push(fxName);
    nameInput.value = [autoName.base].concat(autoName.fx.slice(-3)).join('_');
    syncTags(); updateSaveState();
  }

  $('hifi').addEventListener('change', (e) => { hifi = e.target.checked; });
  $('splitLong').checked = splitLong;
  $('splitLong').addEventListener('change', (e) => { splitLong = e.target.checked; savePref('splitLong', splitLong ? '1' : '0'); });

  // ---------- 🎚 エフェクト（Web Audio・オフライン処理） ----------
  let fxHist = [];
  // ノイズから残響（インパルス応答）を生成
  function makeIR(ctx, seconds, decay) {
    const rate = ctx.sampleRate, len = Math.max(1, Math.floor(rate * seconds));
    const ir = ctx.createBuffer(1, len, rate), d = ir.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    return ir;
  }
  // 強さ：fxS = 0〜1（スライダー、50%＝標準）。K = 2*fxS（標準で1）
  let fxS = 0.5;
  const K = () => fxS * 2;
  // 響き系の共通部品（wetの量を強さで変える）
  function verb(off, src, seconds, decay, dryV, wetV, preDelay, lowpass) {
    const k = K();
    const dry = off.createGain(); dry.gain.value = Math.max(0.35, dryV - (k - 1) * 0.15);
    const wet = off.createGain(); wet.gain.value = wetV * k;
    const c = off.createConvolver(); c.buffer = makeIR(off, seconds * (0.6 + 0.4 * k), decay);
    let tail = c;
    src.connect(dry); dry.connect(off.destination);
    if (preDelay) { const pd = off.createDelay(0.2); pd.delayTime.value = preDelay; src.connect(pd); pd.connect(c); } else src.connect(c);
    if (lowpass) { const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = lowpass; c.connect(lp); tail = lp; }
    tail.connect(wet); wet.connect(off.destination);
  }
  const FX = {
    // --- 整える ---
    denoise: { name: 'ノイズを減らす', proc: (b) => denoiseProc(b) },
    lowcut: { tail: 0, name: '低い雑音カット', build: (off, src) => {
      const f = off.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 40 + 120 * fxS; f.Q.value = 0.7; // 40〜160Hz
      src.connect(f); f.connect(off.destination);
    }},
    normalize: { name: '音量を最大に', proc: (b) => {
      let peak = 0; for (const d of chansOf(b)) for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
      const target = 0.6 + 0.38 * fxS; // 強いほど大きく（最大0.98）
      const m = peak > 0 ? target / peak : 1;
      return mapCh(b, b.length, (d, o) => { for (let i = 0; i < d.length; i++) o[i] = d[i] * m; });
    }},
    fade: { name: 'フェードイン/アウト', proc: (b) => {
      const f = Math.min(Math.floor(b.sampleRate * (0.1 + 2.4 * fxS)), Math.floor(b.length / 3)); // 0.1〜2.5秒
      return mapCh(b, b.length, (d, o) => {
        for (let i = 0; i < d.length; i++) {
          let g = 1;
          if (i < f) g = 0.5 - 0.5 * Math.cos(Math.PI * i / f);
          else if (i >= d.length - f) g = 0.5 - 0.5 * Math.cos(Math.PI * (d.length - 1 - i) / f);
          o[i] = d[i] * g;
        }
      });
    }},
    comp: { tail: 0, name: '音量そろえ', build: (off, src) => {
      const k = K(), c = off.createDynamicsCompressor();
      c.threshold.value = -10 - 14 * k; c.ratio.value = 1 + 3 * k; c.attack.value = 0.003; c.release.value = 0.25;
      const g = off.createGain(); g.gain.value = 1 + 0.5 * k; src.connect(c); c.connect(g); g.connect(off.destination);
    }},
    // すっきりEQ：ゴロゴロ（45Hz以下）を切り、こもり（350Hzあたり）を少し下げ、明るさ（3kHz）とつや（10kHz〜）を少し足す
    clearEQ: { tail: 0, name: 'すっきりEQ', build: (off, src) => {
      const k = K(), hp = off.createBiquadFilter(), mud = off.createBiquadFilter(), pres = off.createBiquadFilter(), air = off.createBiquadFilter();
      hp.type = 'highpass'; hp.frequency.value = 45; hp.Q.value = 0.7;
      mud.type = 'peaking'; mud.frequency.value = 350; mud.Q.value = 1.0; mud.gain.value = -2.5 * k;
      pres.type = 'peaking'; pres.frequency.value = 3200; pres.Q.value = 0.9; pres.gain.value = 1.8 * k;
      air.type = 'highshelf'; air.frequency.value = 10000; air.gain.value = 2.5 * k;
      src.connect(hp); hp.connect(mud); mud.connect(pres); pres.connect(air); air.connect(off.destination);
    }},
    bass: { tail: 0, name: '低音＋', build: (off, src) => {
      const f = off.createBiquadFilter(); f.type = 'lowshelf'; f.frequency.value = 220; f.gain.value = 12 * fxS; // 0〜12dB
      src.connect(f); f.connect(off.destination);
    }},
    treble: { tail: 0, name: '高音＋', build: (off, src) => {
      const f = off.createBiquadFilter(); f.type = 'highshelf'; f.frequency.value = 3800; f.gain.value = 10 * fxS; // 0〜10dB
      src.connect(f); f.connect(off.destination);
    }},
    // --- 響き ---
    room: { tail: () => 0.3 + 0.5 * K(), name: 'ルーム', build: (off, src) => verb(off, src, 0.5, 3.5, 0.85, 0.3) },
    revhall: { tail: () => 1.2 + 1.2 * K(), name: 'ホール', build: (off, src) => verb(off, src, 1.8, 2.5, 0.75, 0.35) },
    revbig: { tail: () => 2 + 2 * K(), name: 'リバーブ（強）', build: (off, src) => verb(off, src, 3.0, 2.0, 0.6, 0.5) },
    church: { tail: () => 3 + 3 * K(), name: '教会・大聖堂', build: (off, src) => verb(off, src, 4.5, 1.6, 0.55, 0.55, 0.06, 5000) },
    bath: { tail: () => 0.6 + 0.6 * K(), name: 'お風呂', build: (off, src) => {
      const hp = off.createBiquadFilter(); hp.type = 'peaking'; hp.frequency.value = 2500; hp.gain.value = 3; hp.Q.value = 0.8;
      src.connect(hp); verb(off, hp, 0.9, 1.3, 0.7, 0.6, 0.004, 0);
    }},
    karaoke: { tail: () => 1 + 1.2 * K(), name: 'カラオケエコー', build: (off, src) => {
      const k = K();
      const dly = off.createDelay(0.5); dly.delayTime.value = 0.12;
      const fb = off.createGain(); fb.gain.value = Math.min(0.7, 0.4 * k);
      const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4200;
      const wet = off.createGain(); wet.gain.value = Math.min(0.8, 0.35 * k);
      src.connect(dly); dly.connect(lp); lp.connect(fb); fb.connect(dly); lp.connect(wet); wet.connect(off.destination);
      verb(off, src, 0.8, 2.6, 0.85, 0.22, 0, 6000);
    }},
    echo: { tail: () => 0.6 + 2 * K(), name: 'エコー', build: (off, src) => {
      const k = K();
      const dly = off.createDelay(1.0); dly.delayTime.value = 0.26;
      const fb = off.createGain(); fb.gain.value = Math.min(0.78, 0.42 * k);
      const wet = off.createGain(); wet.gain.value = Math.min(0.9, 0.5 * k);
      src.connect(off.destination); src.connect(dly); dly.connect(fb); fb.connect(dly); dly.connect(wet); wet.connect(off.destination);
    }},
    // --- おもしろ ---
    chorus: { tail: 0.1, name: 'コーラス', build: (off, src) => {
      const k = K();
      const dry = off.createGain(); dry.gain.value = 0.75; src.connect(dry); dry.connect(off.destination);
      [[0.022, 0.8], [0.031, 1.1]].forEach(([base, rate]) => {
        const dl = off.createDelay(0.1); dl.delayTime.value = base;
        const lfo = off.createOscillator(); lfo.frequency.value = rate;
        const depth = off.createGain(); depth.gain.value = 0.004 * k;
        lfo.connect(depth); depth.connect(dl.delayTime); lfo.start(0);
        const wet = off.createGain(); wet.gain.value = 0.4 * k;
        src.connect(dl); dl.connect(wet); wet.connect(off.destination);
      });
    }},
    radio: { tail: 0, name: 'ラジオ・電話風', build: (off, src) => {
      const hp = off.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 200 + 600 * fxS;
      const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5000 - 2800 * fxS;
      const ws = off.createWaveShaper(); ws.curve = makeCurve(1 + 16 * fxS);
      const g = off.createGain(); g.gain.value = 1.4;
      src.connect(hp); hp.connect(lp); lp.connect(ws); ws.connect(g); g.connect(off.destination);
    }},
    dist: { tail: 0, name: 'ディストーション', build: (off, src) => {
      const pre = off.createGain(); pre.gain.value = 1 + 4 * fxS;
      const ws = off.createWaveShaper(); ws.curve = makeCurve(5 + 115 * fxS); ws.oversample = '4x';
      const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 6000;
      const g = off.createGain(); g.gain.value = 0.5;
      src.connect(pre); pre.connect(ws); ws.connect(lp); lp.connect(g); g.connect(off.destination);
    }},
    // --- 加工 ---（キーは 1〜4 半音：50%で2半音）
    pitchup: { heavy: true, name: 'キーを上げる', proc: (b) => keyTempoProc(b, Math.max(1, Math.round(fxS * 4)), 1) },
    pitchdown: { heavy: true, name: 'キーを下げる', proc: (b) => keyTempoProc(b, -Math.max(1, Math.round(fxS * 4)), 1) },
    // --- ボイスチェンジ ---
    helium: { heavy: true, name: 'ヘリウム声', proc: (b) => keyTempoProc(b, 5 + Math.round(fxS * 6), 1) },
    monster: { heavy: true, name: 'モンスター声', proc: (b) => keyTempoProc(b, -(4 + Math.round(fxS * 6)), 1) },
    robot: { name: 'ロボット声', proc: (b) => robotProc(b) },
    chipmunk: { tail: 0, rate: () => 1 + 0.5 * K(), timeChange: true, name: 'テープ早回し', build: (off, src) => src.connect(off.destination) },
    // --- おまかせ ---
    utaite: { name: '歌ってみた仕上げ', noStrength: true, chain: ['lowcut', 'denoise', 'comp', 'room', 'normalize'], chainS: 0.4 },
    // 吹奏楽・合奏向け：こもり（中低音）を少し減らし、つやを足し、ひかえめなホールの響き、音量を仕上げる
    ensemble: { name: '合奏を聴きやすく', noStrength: true, chain: [['clearEQ', 0.5], ['revhall', 0.22], ['normalize', 0.76]] },
    reverse: { name: '逆再生', timeChange: true, noStrength: true, proc: (b) => mapCh(b, b.length, (d, o) => { for (let i = 0, n = d.length; i < n; i++) o[i] = d[n - 1 - i]; }) },
    trimsil: { name: '無音を詰める', timeChange: true, proc: (b) => trimSilenceProc(b) }
  };
  function newBuf(len, sr, ch = 1) { return getCtx().createBuffer(ch, Math.max(1, len), sr); }
  // チャンネル（左右）をまとめて扱う小道具
  const chansOf = (b) => Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c));
  function mixOf(b) {
    if (b.numberOfChannels === 1) return b.getChannelData(0);
    const cs = chansOf(b), m = new Float32Array(b.length);
    for (const c of cs) for (let i = 0; i < m.length; i++) m[i] += c[i] / cs.length;
    return m;
  }
  // 各チャンネルに同じ処理をして、新しい音を作る（f は 入力配列, 出力配列, チャンネル番号）
  function mapCh(b, len, f) {
    const out = newBuf(len, b.sampleRate, b.numberOfChannels);
    for (let c = 0; c < b.numberOfChannels; c++) f(b.getChannelData(c), out.getChannelData(c), c);
    return out;
  }
  // ---------- キー・テンポ（速さと音程を別々に変える：WSOLA方式） ----------
  // semis：半音（小数でセントも）、speed：速さ（1=そのまま）
  function keyTempoProc(b, semis, speed) {
    const sr = b.sampleRate, r = Math.pow(2, semis / 12), len = b.length;
    if (Math.abs(semis) < 0.005 && Math.abs(speed - 1) < 0.005) return mapCh(b, len, (d, o) => o.set(d));
    const st = wsola(chansOf(b), r / speed, sr), n = Math.max(1, Math.round(len / speed)); // 左右を同じ切れ目で
    return mapCh(b, n, (_, o, c) => { const s = st[c]; for (let i = 0; i < n; i++) { const t = i * r, j = Math.floor(t), f = t - j; o[i] = (s[j] || 0) * (1 - f) + (s[j + 1] || 0) * f; } });
  }
  function robotProc(b) {
    const sr = b.sampleRate, f = 40 + 80 * fxS, dl = Math.round(sr * 0.008), mix = 0.6 + 0.35 * fxS;
    return mapCh(b, b.length, (d, o) => {
      for (let i = 0; i < d.length; i++) { const ring = d[i] * Math.sin(2 * Math.PI * f * i / sr), comb = ring + 0.5 * (i >= dl ? d[i - dl] * Math.sin(2 * Math.PI * f * (i - dl) / sr) : 0); o[i] = d[i] * (1 - mix) + comb * mix * 1.3; }
    });
  }

  // ひずみ用のカーブ
  function makeCurve(k) {
    const n = 2048, c = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = i * 2 / n - 1; c[i] = (1 + k) * x / (1 + k * Math.abs(x)); }
    return c;
  }
  // 20msごとの音量（RMS）
  function rmsWindows(d, win) {
    const n = Math.ceil(d.length / win), r = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const a = k * win, e = Math.min(d.length, a + win); let s = 0;
      for (let i = a; i < e; i++) s += d[i] * d[i];
      r[k] = Math.sqrt(s / Math.max(1, e - a));
    }
    return r;
  }
  // ノイズ削減：静かな所（＝ノイズだけの所）の音量を下げる（ノイズゲート）。強いほど深く・広く下げる
  function denoiseProc(b) {
    const d = mixOf(b), sr = b.sampleRate, win = Math.max(1, Math.floor(sr * 0.02)); // 音量は左右を混ぜて測り、左右に同じだけかける
    const r = rmsWindows(d, win), sorted = Array.from(r).sort((x, y) => x - y);
    const floor = sorted[Math.floor(sorted.length * 0.1)] || 0;
    const th = Math.max(floor * (1.3 + 2.4 * fxS), 0.0015);
    const minG = Math.max(0.02, 0.4 - 0.36 * fxS);
    const gains = new Float32Array(r.length); let g = 1;
    for (let k = 0; k < r.length; k++) {
      const target = r[k] >= th ? 1 : Math.max(minG, Math.pow(r[k] / th, 2));
      g = target > g ? target : g * 0.85 + target * 0.15;
      gains[k] = g;
    }
    return mapCh(b, b.length, (x, o) => {
      for (let i = 0; i < x.length; i++) {
        const k = i / win, k0 = Math.min(gains.length - 1, Math.floor(k)), k1 = Math.min(gains.length - 1, k0 + 1), t = k - k0;
        o[i] = x[i] * (gains[k0] * (1 - t) + gains[k1] * t);
      }
    });
  }
  // 無音を詰める：強いほど短く詰める（残す無音 0.5秒〜0.05秒）
  function trimSilenceProc(b) {
    const d = mixOf(b), sr = b.sampleRate, win = Math.max(1, Math.floor(sr * 0.02)); // 切る場所は左右を混ぜた音で決める
    const r = rmsWindows(d, win); let mx = 0; for (const v of r) mx = Math.max(mx, v);
    const keepSec = 0.5 - 0.45 * fxS;
    const th = Math.max(mx * 0.06, 0.004), keep = Math.max(2, Math.round(keepSec / 0.02)), maxGap = keep + 2;
    const pieces = []; let k = 0;
    while (k < r.length) {
      if (r[k] < th) {
        let e = k; while (e < r.length && r[e] < th) e++;
        const len = e - k;
        if (len > maxGap) { pieces.push([k * win, (k + Math.floor(keep / 2)) * win]); pieces.push([(e - Math.ceil(keep / 2)) * win, e * win]); }
        else pieces.push([k * win, e * win]);
        k = e;
      } else { let e = k; while (e < r.length && r[e] >= th) e++; pieces.push([k * win, e * win]); k = e; }
    }
    let total = 0; for (const [a, e] of pieces) total += Math.min(e, d.length) - a;
    const fd = Math.max(1, Math.floor(sr * 0.004));
    return mapCh(b, total, (x, o) => {
      let p = 0, prevEnd = 0;
      for (const [a, e] of pieces) {
        const ee = Math.min(e, x.length); o.set(x.subarray(a, ee), p);
        if (a !== prevEnd && p > 0) { // 切ったつなぎ目はプツッとならないよう短くフェード
          for (let i = 0; i < fd && p - 1 - i >= 0; i++) o[p - 1 - i] *= i / fd;
          for (let i = 0; i < fd && p + i < o.length; i++) o[p + i] *= i / fd;
        }
        p += ee - a; prevEnd = ee;
      }
    });
  }
  async function renderFx(buffer, fx) {
    let out;
    if (fx.chain) { // いくつかのエフェクトを順番に（決まった強さで）
      const keep = fxS; fxS = fx.chainS ?? fxS;
      // chain の中身は 'エフェクト名' か ['エフェクト名', 強さ(0〜1)]
      try { let b = buffer; for (const it of fx.chain) { const [k, st] = Array.isArray(it) ? it : [it, fx.chainS ?? keep]; fxS = st; b = await renderFx(b, FX[k]); } return b; } finally { fxS = keep; }
    }
    if (fx.heavy) await new Promise(r => setTimeout(r, 30)); // 「処理中」の表示を先に出す
    if (fx.proc) {
      out = fx.proc(buffer);
    } else {
      const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      const rate = typeof fx.rate === 'function' ? fx.rate() : (fx.rate || 1);
      const tail = typeof fx.tail === 'function' ? fx.tail() : (fx.tail || 0);
      const len = Math.ceil(buffer.length / rate) + Math.floor(buffer.sampleRate * tail);
      const off = new OAC(buffer.numberOfChannels, Math.max(1, len), buffer.sampleRate);
      const src = off.createBufferSource(); src.buffer = buffer; src.playbackRate.value = rate;
      fx.build(off, src); src.start(0);
      out = await off.startRendering();
    }
    // 音割れ防止（ピークが1を超えたら全体を下げる。左右とも同じだけ）
    let peak = 0;
    for (const d of chansOf(out)) for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; }
    if (peak > 0.99) { const s = 0.99 / peak; for (const d of chansOf(out)) for (let i = 0; i < d.length; i++) d[i] *= s; }
    return out;
  }
  const fxSEl = $('fxS'), fxSVal = $('fxSVal');
  fxSEl.addEventListener('input', () => {
    fxS = fxSEl.value / 100;
    const v = +fxSEl.value;
    fxSVal.textContent = v + '%' + (v === 50 ? '（標準）' : v < 50 ? '（控えめ）' : '（強め）');
  });
  // かける範囲：全体 or 選んだ部分だけ
  let fxScope = 'all';
  document.querySelectorAll('#fxScope button').forEach(b => b.addEventListener('click', () => {
    fxScope = b.dataset.scope;
    document.querySelectorAll('#fxScope button').forEach(x => x.classList.toggle('on', x === b));
  }));
  function sliceBuf(buf, a, b) { // a,b はサンプル位置
    return mapCh(buf, b - a, (d, o) => o.set(d.subarray(a, b)));
  }
  function pushHist() { fxHist.push({ b: audioBuffer, m: markers.slice() }); if (fxHist.length > 12) fxHist.shift(); }
  // 加工結果を選んだ部分に戻す。時間が変わらない効果は重ね（残響の余韻は後ろに足す）、変わる効果は差し替え
  function spliceBack(a, b, seg, timeChange) {
    const sr = audioBuffer.sampleRate, srcLen = audioBuffer.length, segLen = seg.length;
    const segCh = (c) => seg.getChannelData(Math.min(c, seg.numberOfChannels - 1));
    if (timeChange) {
      return mapCh(audioBuffer, a + segLen + (srcLen - b), (src, o, c) => { o.set(src.subarray(0, a)); o.set(segCh(c), a); o.set(src.subarray(b), a + segLen); });
    }
    const n = b - a, xf = Math.min(Math.floor(sr * 0.01), Math.floor(n / 4)); // つなぎ目10msをなめらかに
    const out = mapCh(audioBuffer, Math.max(srcLen, a + segLen), (src, o, c) => {
      const sd = segCh(c);
      o.set(src);
      for (let i = 0; i < n; i++) {
        let w = 1;
        if (i < xf) w = i / xf; else if (i >= n - xf) w = (n - i) / xf;
        o[a + i] = src[a + i] * (1 - w) + sd[i] * w;
      }
      for (let i = n; i < sd.length; i++) o[a + i] += sd[i]; // 余韻
    });
    let pk = 0; for (const o of chansOf(out)) for (let i = 0; i < o.length; i++) { const v = o[i] < 0 ? -o[i] : o[i]; if (v > pk) pk = v; }
    if (pk > 0.99) { const k = 0.99 / pk; for (const o of chansOf(out)) for (let i = 0; i < o.length; i++) o[i] *= k; }
    return out;
  }
  function scopeRange(fx) {
    const sr = audioBuffer.sampleRate;
    if (fxScope === 'sel' || (fx && fx.forceSel)) return [Math.floor(selStart * sr), Math.min(audioBuffer.length, Math.ceil(selEnd * sr))];
    return [0, audioBuffer.length];
  }
  async function applyFx(fx) {
    stopFxTry();
    stopPreview();
    fxNote.textContent = fx.name + ' をかけています…';
    try {
      const [a, b] = scopeRange(fx), whole = a === 0 && b === audioBuffer.length;
      const keepSel = [selStart, selEnd];
      let next;
      if (whole) next = await renderFx(audioBuffer, fx);
      else next = spliceBack(a, b, await renderFx(sliceBuf(audioBuffer, a, b), fx), fx.timeChange);
      pushHist();
      const oldLen = b - a, newLen = whole ? next.length : (fx.timeChange ? next.length - (audioBuffer.length - oldLen) : oldLen);
      audioBuffer = next;
      if (fx.timeChange) markers = []; // 時間がずれる加工では印を消す
      peaks = null; colorGrid = null; activeSeg = null;
      timerEl.textContent = fmtTimer(audioBuffer.duration);
      renderMarkers();
      if (whole) setSelection(0, audioBuffer.duration);
      else setSelection(keepSel[0], keepSel[0] + newLen / audioBuffer.sampleRate);
      saveState();
      fxNote.textContent = `${fx.name}${fx.noStrength ? '' : `（強さ${Math.round(fxS * 100)}%）`}を${whole ? '' : '選んだ部分に'}かけました。元に戻すで取り消せます`;
      noteFxName(fx.name);
      toast(`${fx.name} をかけました`, 'ok'); vibrate(15);
    } catch (e) { fxNote.textContent = 'エフェクトをかけられませんでした'; toast('失敗しました', 'err'); }
  }
  // 試聴：かける範囲の最初の10秒だけ加工して聴く
  let fxTryFx = null, fxTrySrc = null, fxTryBuf = null, fxTryOrigBuf = null;
  const fxTryBar = $('fxTryBar');
  document.body.appendChild(fxTryBar); // どのカードから試聴しても見えるよう、画面の下に浮かせる
  function stopFxTry() { if (fxTrySrc) { try { fxTrySrc.stop(); } catch (_) {} fxTrySrc = null; } }
  function closeFxTry() { stopFxTry(); fxTryFx = null; fxTryBar.classList.add('hidden'); }
  function playTry(buf) {
    stopFxTry(); stopPreview();
    setAudioSession('playback');
    const ctx = getCtx(); if (ctx.state === 'suspended') ctx.resume();
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination); src.start();
    src.onended = () => { if (fxTrySrc === src) fxTrySrc = null; };
    fxTrySrc = src;
  }
  async function tryFx(fx) {
    getCtx(); // タップ直後に作る（iPhone）
    const [a, b] = scopeRange(fx), sr = audioBuffer.sampleRate;
    const e = Math.min(b, a + sr * 10);
    fxNote.textContent = fx.name + ' の試聴を準備中…';
    try {
      fxTryOrigBuf = sliceBuf(audioBuffer, a, e);
      fxTryBuf = await renderFx(fxTryOrigBuf, fx);
    } catch (_) { fxNote.textContent = '試聴できませんでした'; return; }
    fxTryFx = fx;
    $('fxTryName').textContent = fx.name + (fx.noStrength ? '' : `（強さ${Math.round(fxS * 100)}%）`);
    fxTryBar.classList.remove('hidden');
    fxNote.textContent = '';
    playTry(fxTryBuf);
  }
  $('fxTryOk').addEventListener('click', () => { if (fxTryFx) { const f = fxTryFx; closeFxTry(); applyFx(f); } });
  $('fxTryOrig').addEventListener('click', () => { if (fxTryOrigBuf) playTry(fxTryOrigBuf); });
  $('fxTryAgain').addEventListener('click', () => { if (fxTryBuf) playTry(fxTryBuf); });
  $('fxTryNo').addEventListener('click', () => { closeFxTry(); fxNote.textContent = 'やめました（音は変わっていません）'; });
  document.querySelectorAll('.fx').forEach(b => b.addEventListener('click', () => {
    if (!audioBuffer) { toast('先に録音してください', 'err'); return; }
    const fx = FX[b.dataset.fx]; if (!fx) return;
    if ($('fxTry').checked) tryFx(fx); else applyFx(fx);
  }));
  // 選んだ部分の音量を上げ下げ（つなぎ目は15msでなめらかに）
  document.querySelectorAll('.vol').forEach(b => b.addEventListener('click', () => {
    if (!audioBuffer) return;
    stopPreview(); closeFxTry();
    const sr = audioBuffer.sampleRate, a = Math.floor(selStart * sr), e = Math.min(audioBuffer.length, Math.ceil(selEnd * sr));
    const g = b.dataset.db === 'mute' ? 0 : Math.pow(10, parseFloat(b.dataset.db) / 20);
    const n = e - a, xf = Math.min(Math.floor(sr * 0.015), Math.floor(n / 4));
    let clip = false;
    const out = mapCh(audioBuffer, audioBuffer.length, (src, o) => {
      o.set(src);
      for (let i = 0; i < n; i++) {
        let w = 1; if (i < xf) w = i / xf; else if (i >= n - xf) w = (n - i) / xf;
        let v = src[a + i] * (1 + (g - 1) * w);
        if (v > 1) { v = 1; clip = true; } else if (v < -1) { v = -1; clip = true; }
        o[a + i] = v;
      }
    });
    pushHist();
    audioBuffer = out; peaks = null; colorGrid = null;
    setSelection(selStart, selEnd, 'keep'); saveState();
    const label = b.dataset.db === 'mute' ? '消音' : `${b.dataset.db > 0 ? '＋' : '−'}${Math.abs(b.dataset.db)}dB`;
    fxNote.textContent = `選んだ部分（${fmtTime(selEnd - selStart)}）を${label}しました${clip ? '（大きすぎる所は割れないよう抑えました）' : ''}`;
    vibrate(10);
  }));
  fxUndo.addEventListener('click', () => {
    if (!fxHist.length) { toast('戻せる履歴がありません', 'err'); return; }
    stopPreview();
    const h = fxHist.pop(); audioBuffer = h.b; markers = h.m;
    peaks = null; colorGrid = null; activeSeg = null;
    timerEl.textContent = fmtTimer(audioBuffer.duration);
    renderMarkers(); setSelection(0, audioBuffer.duration); saveState();
    fxNote.textContent = '元に戻しました'; vibrate(10);
  });


  // ---------- 🎹 キー・ピッチ・テンポ ----------
  let kpKey = 0, kpCentVal = 0, kpTempoVal = 100;
  const KEY_NAMES = { 1: '半音上', 2: '全音上', 3: '短3度上', 4: '長3度上', 5: '4度上', 7: '5度上', 12: '1オクターブ上', '-1': '半音下', '-2': '全音下', '-3': '短3度下', '-4': '長3度下', '-5': '4度下', '-7': '5度下', '-12': '1オクターブ下' };
  function kpUI() {
    $('kpKeyV').textContent = kpKey === 0 ? '±0' : (kpKey > 0 ? '+' : '−') + Math.abs(kpKey);
    $('kpKeyN').textContent = kpKey === 0 ? 'そのまま' : (KEY_NAMES[kpKey] || `${Math.abs(kpKey)}半音${kpKey > 0 ? '上' : '下'}`);
    const c = Math.round(kpCentVal * 10) / 10;
    $('kpCentV').textContent = c === 0 ? '±0 セント' : `${c > 0 ? '+' : '−'}${Math.abs(c)} セント`;
    $('kpCent').value = Math.round(kpCentVal);
    $('kpTempoV').textContent = kpTempoVal + '%'; $('kpTempo').value = kpTempoVal;
  }
  document.querySelectorAll('.kp-b').forEach(b => b.addEventListener('click', () => { kpKey = Math.max(-12, Math.min(12, kpKey + +b.dataset.key)); kpUI(); vibrate(8); }));
  $('kpCent').addEventListener('input', (e) => { kpCentVal = +e.target.value; kpUI(); });
  $('kpTempo').addEventListener('input', (e) => { kpTempoVal = +e.target.value; kpUI(); });
  document.querySelectorAll('.kp-quick button[data-cent]').forEach(b => b.addEventListener('click', () => { kpCentVal = +b.dataset.cent; kpUI(); }));
  $('kpReset').addEventListener('click', () => { kpKey = 0; kpCentVal = 0; kpTempoVal = 100; kpUI(); $('kpNote').textContent = ''; });
  // 録音全体の「平均的な音程のずれ」を測って、逆向きに直す値を入れる
  $('kpAuto').addEventListener('click', () => {
    if (!audioBuffer) return;
    const { data, sr } = selectedMono(), win = 2048, hop = Math.floor(sr * 0.04), cs = [];
    for (let i = 0; i + win <= data.length; i += hop) {
      const f = autoCorrelate(data.subarray(i, i + win), sr);
      if (f > 0) { const midi = 69 + 12 * Math.log2(f / refA); cs.push((midi - Math.round(midi)) * 100); }
    }
    if (cs.length < 8) { $('kpNote').textContent = '音程がうまく測れませんでした（のばした音や単音のほうが測りやすいです）'; return; }
    cs.sort((a, b) => a - b);
    const med = cs[Math.floor(cs.length / 2)];
    kpCentVal = Math.max(-50, Math.min(50, -med)); kpUI();
    $('kpNote').textContent = `平均で ${med > 0 ? '+' : '−'}${Math.abs(med).toFixed(0)} セント${med > 0 ? '高め' : '低め'}でした（基準 A=${refA}Hz）。直す値を入れたので「かける」を押してね`;
  });
  function kpFx() {
    const semis = kpKey + kpCentVal / 100, sp = kpTempoVal / 100;
    const parts = [];
    if (kpKey) parts.push(`キー${kpKey > 0 ? '+' : '−'}${Math.abs(kpKey)}`);
    if (Math.abs(kpCentVal) >= 0.5) parts.push(`${kpCentVal > 0 ? '+' : '−'}${Math.abs(Math.round(kpCentVal * 10) / 10)}セント`);
    if (kpTempoVal !== 100) parts.push(`テンポ${kpTempoVal}%`);
    return { heavy: true, noStrength: true, timeChange: kpTempoVal !== 100, name: parts.join('・') || 'そのまま', proc: (b) => keyTempoProc(b, semis, sp) };
  }
  const kpEmpty = () => !kpKey && Math.abs(kpCentVal) < 0.5 && kpTempoVal === 100;
  $('kpTry').addEventListener('click', () => { if (!audioBuffer) return; if (kpEmpty()) { $('kpNote').textContent = 'キー・ピッチ・テンポのどれかを変えてね'; return; } tryFx(kpFx()); });
  $('kpApply').addEventListener('click', async () => {
    if (!audioBuffer) return; if (kpEmpty()) { $('kpNote').textContent = 'キー・ピッチ・テンポのどれかを変えてね'; return; }
    $('kpNote').textContent = '処理しています…（長い録音は少し時間がかかります）';
    await applyFx(kpFx());
    $('kpNote').textContent = fxNote.textContent; kpKey = 0; kpCentVal = 0; kpTempoVal = 100; kpUI();
  });
  kpUI();

  // ---------- 🎯 ピッチベンド（場所を決めて） ----------
  // 「始」「終」で囲んだ所だけ、音の高さを時間とともに変える（長さは変わらない）
  let pbShape = 'scoop', pbAmt = 100, pbAutoS = 1;
  const ease = (u) => u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u);
  // 曲げ方のカーブ：u＝囲んだ所の中の位置（0〜1）、t＝秒 → 上げ下げするセント
  function pbCurve(shape, A) {
    switch (shape) {
      case 'up': return () => A;
      case 'down': return () => -A;
      case 'scoop': return (u) => (u < 0.35 ? -A * (1 - ease(u / 0.35)) : 0); // 下から入ってすぐ正しい高さへ
      case 'rise': return (u) => A * ease(u);
      case 'fall': return (u) => (u < 0.5 ? 0 : -A * ease((u - 0.5) / 0.5)); // 最後に下がる
      case 'vib': return (u, t) => A * 0.5 * Math.sin(2 * Math.PI * 5.5 * t) * Math.min(1, t / 0.25);
    }
    return () => 0;
  }
  // 自動で音程を合わせる：20msごとに音程を測り、いちばん近い正しい音（基準A）へ寄せる量を作る
  function autoTuneCurve(seg, strength) {
    const d = mixOf(seg), sr = seg.sampleRate, hop = Math.round(sr * 0.02), win = 2048;
    const n = Math.max(1, Math.floor((d.length - win) / hop) + 1), raw = new Float32Array(n), voiced = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      const fr = d.subarray(k * hop, k * hop + win), f0 = autoCorrelate(fr, sr);
      if (f0 > 0) { const f = refinePitch(fr, sr, f0), midi = 69 + 12 * Math.log2(f / refA); raw[k] = -(midi - Math.round(midi)) * 100; voiced[k] = 1; }
    }
    const corr = new Float32Array(n); let g = 0, sum = 0, cnt = 0;
    for (let k = 0; k < n; k++) {
      let v = 0;
      if (voiced[k]) {
        const a = []; for (let j = Math.max(0, k - 2); j <= Math.min(n - 1, k + 2); j++) if (voiced[j]) a.push(raw[j]);
        a.sort((x, y) => x - y); v = a[a.length >> 1] * strength; sum += Math.abs(raw[k]); cnt++;
      }
      g += (v - g) * (voiced[k] ? 0.5 : 0.15); corr[k] = g; // なめらかに（急に変えるとケロケロした音になる）
    }
    const at = (t) => { const x = (t * sr - win / 2) / hop, i = Math.floor(x); if (i < 0) return corr[0]; if (i >= n - 1) return corr[n - 1]; const f = x - i; return corr[i] * (1 - f) + corr[i + 1] * f; };
    return { at, voiced: cnt, avgDev: cnt ? sum / cnt : 0 };
  }
  // 測った音程のまわりを細かく調べ直して、正確にする（周期を0.05サンプルきざみで）
  function refinePitch(x, sr, f) {
    const T = sr / f, L = x.length - Math.ceil(T + 3); if (L < 64) return f;
    let best = -Infinity, bt = T;
    for (let tau = T - 1.5; tau <= T + 1.5; tau += 0.05) {
      let c = 0, e1 = 0, e2 = 0;
      for (let i = 0; i < L; i++) { const j = i + tau, k = Math.floor(j), q = j - k, y = x[k] * (1 - q) + x[k + 1] * q; c += x[i] * y; e1 += x[i] * x[i]; e2 += y * y; }
      const r = c / Math.sqrt(e1 * e2 + 1e-12); if (r > best) { best = r; bt = tau; }
    }
    return sr / bt;
  }
  let pbLastAuto = null;
  const PB_LABEL = { up: () => `一定に+${pbAmt}セント`, down: () => `一定に−${pbAmt}セント`, scoop: () => 'しゃくり', rise: () => 'だんだん上げる', fall: () => 'フォール', vib: () => 'ビブラート', auto: () => '音程を自動で合わせる' };
  function pbFx() {
    const shape = pbShape, A = pbAmt, strength = pbAutoS;
    return { heavy: true, noStrength: true, forceSel: true, name: `ピッチベンド（${PB_LABEL[shape]()}）`, proc: (seg) => {
      const dur = seg.duration; let fn;
      if (shape === 'auto') { const ac = autoTuneCurve(seg, strength); pbLastAuto = ac; fn = (t) => ac.at(t); }
      else { const cf = pbCurve(shape, A); fn = (t) => cf(t / dur, t); }
      const out = pitchBend(chansOf(seg), seg.sampleRate, fn);
      return mapCh(seg, seg.length, (_, o, c) => o.set(out[c]));
    } };
  }
  // カーブの図
  function drawPbCurve(cv, shape, A, dur, small) {
    const { w, h, dpr } = fitCanvas(cv); if (w < 10) return;
    const g = cv.getContext('2d'); g.clearRect(0, 0, w, h);
    const mid = h / 2, amp = h * 0.38, maxA = small ? A : Math.max(A, 100);
    g.fillStyle = cssVar('--border'); g.fillRect(0, mid, w, Math.max(1, dpr));
    if (shape === 'auto') {
      g.strokeStyle = cssVar('--accent'); g.lineWidth = 2 * dpr; g.beginPath();
      for (let x = 0; x <= w; x += 2) { const y = mid - Math.sin(x / w * 9) * amp * 0.5 * (1 - x / w); x ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke();
      if (!small) { g.fillStyle = cssVar('--muted'); g.font = `${11 * dpr}px sans-serif`; g.fillText('ずれた分だけ、正しい音程へ寄せます', 8 * dpr, 16 * dpr); }
      return;
    }
    const cf = pbCurve(shape, A), D = dur || 2;
    const grad = g.createLinearGradient(0, 0, w, 0); grad.addColorStop(0, cssVar('--accent')); grad.addColorStop(1, cssVar('--accent-2'));
    g.strokeStyle = grad; g.lineWidth = (small ? 2 : 3) * dpr; g.lineJoin = 'round'; g.beginPath();
    for (let x = 0; x <= w; x += 1) { const u = x / w, c = cf(u, u * D), y = mid - c / maxA * amp; x ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.stroke();
    if (!small) {
      g.fillStyle = cssVar('--muted'); g.font = `${10 * dpr}px sans-serif`; g.textBaseline = 'top';
      g.fillText(`+${maxA}`, 4 * dpr, mid - amp - 2 * dpr); g.fillText('0', 4 * dpr, mid + 2 * dpr); g.fillText(`−${maxA}`, 4 * dpr, mid + amp - 12 * dpr);
      g.textAlign = 'right'; g.fillText(`囲んだ所 ${fmtTime(D)}`, w - 6 * dpr, h - 14 * dpr); g.textAlign = 'left';
    }
  }
  function pbUI() {
    document.querySelectorAll('#pbShapes button').forEach(b => b.classList.toggle('on', b.dataset.pb === pbShape));
    $('pbAmtRow').classList.toggle('hidden', pbShape === 'auto');
    $('pbAutoRow').classList.toggle('hidden', pbShape !== 'auto');
    $('pbAmtV').textContent = `${pbAmt}セント${pbAmt % 100 === 0 ? `（半音${pbAmt / 100}つ）` : ''}`;
    $('pbAutoV').textContent = `${Math.round(pbAutoS * 100)}%`;
    requestAnimationFrame(() => {
      drawPbCurve($('pbCurve'), pbShape, pbAmt, audioBuffer ? selEnd - selStart : 2, false);
      document.querySelectorAll('#pbShapes button canvas').forEach(cv => drawPbCurve(cv, cv.parentElement.dataset.pb, 100, 2, true));
    });
  }
  document.querySelectorAll('#pbShapes button').forEach(b => b.addEventListener('click', () => { pbShape = b.dataset.pb; pbUI(); vibrate(8); }));
  $('pbAmt').addEventListener('input', (e) => { pbAmt = +e.target.value; pbUI(); });
  $('pbAutoS').addEventListener('input', (e) => { pbAutoS = +e.target.value / 100; pbUI(); });
  $('pbCard').addEventListener('toggle', () => { if ($('pbCard').open) pbUI(); });
  function pbReady() {
    if (!audioBuffer) return false;
    const len = selEnd - selStart;
    if (pbShape === 'auto' && len > 30 && !confirm(`囲んだ所が${Math.round(len)}秒あります。長いと時間がかかります。続けますか？`)) return false;
    return true;
  }
  $('pbTry').addEventListener('click', () => { if (pbReady()) tryFx(pbFx()); });
  $('pbApply').addEventListener('click', async () => {
    if (!pbReady()) return;
    $('pbNote').textContent = '処理しています…';
    pbLastAuto = null;
    await applyFx(pbFx());
    let msg = fxNote.textContent;
    if (pbShape === 'auto' && pbLastAuto) msg = pbLastAuto.voiced ? `平均 ${Math.round(pbLastAuto.avgDev)} セントのずれを直しました。元に戻すで取り消せます` : '音程がうまく測れませんでした（のばした音や単音のほうが測りやすいです）';
    $('pbNote').textContent = msg;
  });
  // ▼の位置にある1音を自動で囲む（音量と音程が続いている所）
  function noteAround(t) {
    const sr = audioBuffer.sampleRate, d = mixOf(audioBuffer), hop = Math.round(sr * 0.02), win = 2048;
    const last = Math.floor((d.length - win) / hop); if (last < 1) return null;
    const k0 = Math.max(0, Math.min(last, Math.round((t * sr - win / 2) / hop))), span = Math.round(3 * sr / hop);
    const memo = new Map();
    const fr = (k) => {
      if (memo.has(k)) return memo.get(k);
      const seg = d.subarray(k * hop, k * hop + win); let e = 0; for (let i = 0; i < seg.length; i++) e += seg[i] * seg[i];
      const r = { rms: Math.sqrt(e / win), f: autoCorrelate(seg, sr) }; memo.set(k, r); return r;
    };
    const c = fr(k0); if (c.rms < 0.004) return null;
    const ok = (x) => x.rms > c.rms * 0.25 && (c.f <= 0 || (x.f > 0 && Math.abs(1200 * Math.log2(x.f / c.f)) < 70));
    let a = k0, b = k0;
    while (a - 1 >= Math.max(0, k0 - span) && ok(fr(a - 1))) a--;
    while (b + 1 <= Math.min(last, k0 + span) && ok(fr(b + 1))) b++;
    const s0 = (a * hop + win / 2 - hop / 2) / sr - 0.03, e0 = (b * hop + win / 2 + hop / 2) / sr + 0.03;
    return [Math.max(0, s0), Math.min(audioBuffer.duration, e0)];
  }
  $('pbPick').addEventListener('click', () => {
    if (!audioBuffer) return;
    stopPreview();
    const r = noteAround(cursorT);
    if (!r) { $('pbNote').textContent = '▼の位置に音がありません。波形をタップして、音のある所に▼を動かしてね'; return; }
    clearActiveSeg(); setSelection(r[0], r[1]); setCursor(r[0]); pbUI();
    $('pbNote').textContent = `▼の位置の音（${fmtTime(r[0])}〜${fmtTime(r[1])}）を囲みました。曲げ方を選んで「かける」`;
    vibrate(10);
  });

  // ---------- 🧭 区間レシピ（整音オートメーション・非破壊） ----------
  // 元の音（audioBuffer）は書き換えず、レシピから「加工後」を別に作って聴きくらべる
  const RC = window.HibikiRecipe;
  let recipe = { version: 1, fadeMs: 30, regions: [] };
  try { const saved = loadPref('recipe', ''); if (saved) { const r = RC.parse(saved); if (r.recipe) recipe = r.recipe; } } catch (_) {}
  let rcResult = null, rcBase = null, rcSelId = null;
  const rcStale = () => !rcResult || rcBase !== audioBuffer || rcResult.version !== rcVersion;
  let rcVersion = 0;
  function rcChanged(rebuild) {
    rcVersion++; savePref('recipe', RC.toJSON(recipe));
    if (rebuild) rcRenderList();
    rcUpdateState(); drawRcTimeline();
  }
  function rcReset() { abStop(); rcResult = null; rcBase = null; $('rcReport').innerHTML = ''; rcUpdateState(); }
  const TC = (s) => RC.fmtTC(s, 1);
  const esc = (t) => escHtml(String(t));
  function rcParamsHTML(r) {
    const p = r.params;
    if (r.type === 'gain') return `<div class="rc-f">はじめ <input type="number" step="0.5" min="-12" max="6" data-p="fromDb" value="${p.fromDb}">dB → おわり <input type="number" step="0.5" min="-12" max="6" data-p="toDb" value="${p.toDb}">dB <small>（−12〜+6）</small></div>`;
    if (r.type === 'eq') {
      const opt = (t) => RC.EQ_TYPES.map(x => `<option value="${x}"${x === t ? ' selected' : ''}>${RC.EQN[x]}</option>`).join('');
      return p.bands.map((b, k) => `<div class="rc-f"><select data-b="${k}" data-bk="type">${opt(b.type)}</select><input type="number" min="20" max="20000" step="10" data-b="${k}" data-bk="freq" value="${b.freq}">Hz <input type="number" min="-12" max="6" step="0.5" data-b="${k}" data-bk="gain" value="${b.gain}">dB Q<input type="number" min="0.1" max="18" step="0.1" data-b="${k}" data-bk="q" value="${b.q}"><button class="rc-mini" data-act="delband" data-b="${k}">×</button></div>`).join('') +
        `<div class="rc-f"><button class="rc-mini" data-act="addband">＋ 帯域</button><label class="rc-en"><input type="checkbox" data-p="limiter.enabled"${p.limiter.enabled ? ' checked' : ''}> リミッター</label> しきい値 <input type="number" min="-24" max="0" step="0.5" data-p="limiter.thresholdDb" value="${p.limiter.thresholdDb}">dB</div>`;
    }
    if (r.type === 'pitch') return `<div class="rc-f">音程 <input type="range" min="-50" max="50" step="1" data-p="cents" value="${p.cents}"><b data-v="cents">${p.cents > 0 ? '+' : ''}${p.cents}セント</b></div><small>上限 ±50セント（半音の半分）。初期は OFF。長さは変わりません。</small>`;
    if (r.type === 'tempo') return `<div class="rc-f">テンポ <input type="range" min="94" max="106" step="0.5" data-p="tempoPct" value="${p.tempoPct}"><b data-v="tempoPct">${p.tempoPct}%</b></div><small>上限 ±6%。初期は OFF。100%より小さいとゆっくり（走りを抑える）。区間の長さが変わり、後ろの時刻がずれます。</small>`;
    return '';
  }
  function rcRenderList() {
    const el = $('rcList');
    if (!recipe.regions.length) { el.innerHTML = '<p class="rc-empty">まだ区間がありません。「始」「終」で範囲を選んで「＋」を押すか、JSON を読み込んでね。</p>'; return; }
    el.innerHTML = recipe.regions.map(r => `<div class="rc-item t-${r.type}${r.enabled ? '' : ' off'}${r.id === rcSelId ? ' sel' : ''}" data-id="${esc(r.id)}">
      <div class="rc-row1"><label class="rc-en"><input type="checkbox" data-k="enabled"${r.enabled ? ' checked' : ''}> ON</label><span class="rc-type">${RC.TYPE_LABEL[r.type]}</span>
      <input class="rc-tc" data-k="start" value="${TC(r.start)}" aria-label="始まり（mm:ss）">〜<input class="rc-tc" data-k="end" value="${TC(r.end)}" aria-label="終わり（mm:ss）">
      <button class="rc-mini" data-act="fromSel" title="今の「始」「終」を入れる">📍範囲</button><button class="rc-mini" data-act="toSel" title="この区間を選んで聴く">🎧</button><button class="rc-mini" data-act="del" aria-label="この区間を消す">🗑</button></div>
      <input class="rc-label" data-k="label" value="${esc(r.label)}" placeholder="メモ（何のための処理？）">
      <div class="rc-params">${rcParamsHTML(r)}</div>
      <div class="rc-risk">${r.enabled && RC.riskOf(r) ? '⚠️ ' + esc(RC.riskOf(r)) : ''}</div></div>`).join('');
  }
  const rcFind = (el) => { const it = el.closest('.rc-item'); return it ? recipe.regions.find(r => r.id === it.dataset.id) : null; };
  const rcList = $('rcList');
  rcList.addEventListener('input', (e) => {
    const r = rcFind(e.target); if (!r) return;
    const t = e.target, p = t.dataset.p;
    if (t.type === 'range' && p) { r.params[p] = +t.value; const v = t.closest('.rc-item').querySelector(`[data-v="${p}"]`); if (v) v.textContent = p === 'cents' ? `${+t.value > 0 ? '+' : ''}${t.value}セント` : `${t.value}%`; t.closest('.rc-item').querySelector('.rc-risk').textContent = r.enabled && RC.riskOf(r) ? '⚠️ ' + RC.riskOf(r) : ''; rcChanged(false); }
  });
  rcList.addEventListener('change', (e) => {
    const r = rcFind(e.target); if (!r) return;
    const t = e.target, k = t.dataset.k, p = t.dataset.p, bk = t.dataset.bk;
    if (k === 'enabled') { r.enabled = t.checked; if (r.enabled && RC.riskOf(r) && r.type !== 'tempo' && !confirm(RC.riskOf(r) + '\nこの区間を ON にしますか？')) r.enabled = false; rcChanged(true); return; }
    if (k === 'start' || k === 'end') {
      const v = RC.parseTC(t.value);
      if (!isFinite(v)) { toast('時刻は「01:30」や「1:30.5」の形で入れてね', 'err'); t.value = TC(r[k]); return; }
      r[k] = Math.min(v, audioBuffer ? audioBuffer.duration : v);
      if (r.end < r.start) { const x = r.start; r.start = r.end; r.end = x; }
      rcChanged(true); return;
    }
    if (k === 'label') { r.label = t.value.slice(0, 80); rcChanged(false); return; }
    if (bk !== undefined) { const b = r.params.bands[+t.dataset.b]; b[bk] = bk === 'type' ? t.value : +t.value; }
    else if (p === 'limiter.enabled') r.params.limiter.enabled = t.checked;
    else if (p === 'limiter.thresholdDb') r.params.limiter.thresholdDb = +t.value;
    else if (p) r.params[p] = +t.value;
    // 上限に合わせて点検しなおす
    const chk = RC.parse({ fadeMs: recipe.fadeMs, regions: [Object.assign({}, r, { start: r.start, end: r.end })] });
    if (chk.recipe && chk.recipe.regions[0]) { r.params = chk.recipe.regions[0].params; if (chk.warnings.length) toast(chk.warnings[0].replace(/^区間1: /, ''), 'err'); }
    rcChanged(true);
  });
  rcList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]'); if (!btn) { const r = rcFind(e.target); if (r && rcSelId !== r.id) { rcSelId = r.id; drawRcTimeline(); rcList.querySelectorAll('.rc-item').forEach(x => x.classList.toggle('sel', x.dataset.id === rcSelId)); } return; }
    const r = rcFind(btn); if (!r) return;
    const act = btn.dataset.act;
    if (act === 'del') { if (!confirm('この区間を消しますか？')) return; recipe.regions = recipe.regions.filter(x => x !== r); rcChanged(true); }
    else if (act === 'fromSel') { if (!audioBuffer) return; r.start = selStart; r.end = selEnd; rcChanged(true); }
    else if (act === 'toSel') { if (!audioBuffer) return; clearActiveSeg(); setSelection(r.start, Math.min(r.end, audioBuffer.duration)); setCursor(r.start); rcSelId = r.id; abSeek(r.start); drawRcTimeline(); }
    else if (act === 'addband') { if (r.params.bands.length >= 6) return; r.params.bands.push({ type: 'peaking', freq: 1000, gain: -2, q: 1 }); rcChanged(true); }
    else if (act === 'delband') { r.params.bands.splice(+btn.dataset.b, 1); rcChanged(true); }
  });
  $('rcAdd').addEventListener('click', () => {
    if (!audioBuffer) return;
    const type = $('rcAddType').value;
    const r = { id: RC.newId(), type, start: selStart, end: selEnd, enabled: !(type === 'pitch' || type === 'tempo'), label: '', params: RC.defaultParams(type) };
    if (type !== 'note' && selEnd - selStart < 0.1) { toast('もう少し長い範囲を選んでね', 'err'); return; }
    recipe.regions.push(r); recipe.regions.sort((a, b) => a.start - b.start); rcSelId = r.id;
    rcChanged(true);
    toast(`${RC.TYPE_LABEL[type]}の区間（${TC(r.start)}〜${TC(r.end)}）を足しました${r.enabled ? '' : '（初期は OFF）'}`, 'ok');
  });
  $('rcFade').addEventListener('input', (e) => { recipe.fadeMs = +e.target.value; $('rcFadeV').textContent = recipe.fadeMs + 'ms'; rcChanged(false); });

  // タイムライン：上に波形、下に種別ごとの帯。タップで区間を選ぶ／再生位置を動かす
  const RC_LANES = ['eq', 'gain', 'pitch', 'tempo', 'note'];
  const RC_COL = { gain: '#2f9e6e', eq: '#4a63e7', pitch: '#d6487a', tempo: '#e08a1e', note: '#7b7b8f' };
  function drawRcTimeline() {
    const cv = $('rcTimeline'); const { w, h, dpr } = fitCanvas(cv); if (w < 10) return;
    const g = cv.getContext('2d'); g.clearRect(0, 0, w, h);
    if (!audioBuffer) return;
    const dur = audioBuffer.duration, wh = h * 0.42, laneTop = wh + 6 * dpr, laneH = (h - laneTop - 4 * dpr) / RC_LANES.length;
    const pc = peakCacheOf(audioBuffer), per = pc.mn.length / w;
    g.fillStyle = cssVar('--wave');
    for (let x = 0; x < w; x++) { let mx = 0; for (let i = Math.floor(x * per); i < Math.min(pc.mn.length, Math.floor((x + 1) * per)); i++) mx = Math.max(mx, -pc.mn[i], pc.mx[i]); const a = mx / (pc.peak || 1) * wh / 2; g.fillRect(x, wh / 2 - a, 1, Math.max(1, a * 2)); }
    g.fillStyle = cssVar('--muted'); g.font = `${9 * dpr}px sans-serif`; g.textBaseline = 'top';
    const step = dur > 240 ? 60 : dur > 60 ? 30 : 10;
    for (let t = 0; t < dur; t += step) { const x = t / dur * w; g.fillRect(x, wh, dpr, 4 * dpr); g.fillText(RC.fmtTC(t, 0), x + 2 * dpr, wh - 11 * dpr); }
    recipe.regions.forEach(r => {
      const lane = RC_LANES.indexOf(r.type), y = laneTop + lane * laneH, x1 = r.start / dur * w, x2 = Math.max(x1 + 3 * dpr, Math.min(r.end, dur) / dur * w);
      g.fillStyle = r.enabled ? RC_COL[r.type] : '#a8a8b4'; g.globalAlpha = r.enabled ? 0.9 : 0.5;
      g.fillRect(x1, y + 1, x2 - x1, laneH - 2); g.globalAlpha = 1;
      if (r.id === rcSelId) { g.strokeStyle = cssVar('--text'); g.lineWidth = 2 * dpr; g.strokeRect(x1, y + 1, x2 - x1, laneH - 2); }
      g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(x1, 0, x2 - x1, wh);
    });
    // 選んでいる範囲と再生位置
    g.fillStyle = cssVar('--accent') + '22'; g.fillRect(selStart / dur * w, 0, (selEnd - selStart) / dur * w, h);
    const ps = abSrcPos(); if (ps !== null) { g.fillStyle = '#e11d48'; g.fillRect(ps / dur * w - dpr, 0, 2 * dpr, h); }
  }
  $('rcTimeline').addEventListener('pointerdown', (e) => {
    if (!audioBuffer) return;
    const rect = $('rcTimeline').getBoundingClientRect(), x = (e.clientX - rect.left) / rect.width, y = (e.clientY - rect.top) / rect.height;
    const t = Math.max(0, Math.min(audioBuffer.duration, x * audioBuffer.duration));
    if (y > 0.46) { // 帯の段：その区間を選ぶ
      const lane = RC_LANES[Math.min(RC_LANES.length - 1, Math.floor((y - 0.46) / 0.54 * RC_LANES.length))];
      const hit = recipe.regions.find(r => r.type === lane && t >= r.start - 0.5 && t <= r.end + 0.5);
      if (hit) { rcSelId = hit.id; rcRenderList(); const it = rcList.querySelector(`[data-id="${CSS.escape(hit.id)}"]`); if (it) it.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    }
    abSeek(t); setCursor(t); drawRcTimeline();
  });

  // 元（Bypass）⇄ 加工後 の聴きくらべ。切り替えても同じ場所から続ける（テンポ区間の時刻のずれも合わせる）
  let ab = { mode: 'out', node: null, at: 0, off: 0 };
  function abBuf(mode) { return mode === 'out' && !rcStale() ? rcResult.buffer : (rcBase === audioBuffer && rcBase) || audioBuffer; }
  function abPos() { return ab.node ? ab.off + (getCtx().currentTime - ab.at) : ab.off; }
  function abSrcPos() { if (!audioBuffer) return null; const p = abPos(); return ab.mode === 'out' && !rcStale() ? rcResult.map.toSrc(p) : p; }
  function abStop() { if (ab.node) { const p = abPos(); try { ab.node.onended = null; ab.node.stop(); } catch (_) {} ab.node = null; ab.off = p; } $('rcPlay').textContent = '▶ 再生'; cancelAnimationFrame(ab.raf); }
  function abStart(pos) {
    const ctx = getCtx(); if (ctx.state === 'suspended') ctx.resume();
    abStop(); stopPreview();
    const buf = abBuf(ab.mode); if (!buf) return;
    pos = Math.max(0, Math.min(buf.duration - 0.05, pos));
    const n = ctx.createBufferSource(); n.buffer = buf; n.connect(ctx.destination); n.start(0, pos);
    n.onended = () => { if (ab.node === n) { ab.node = null; ab.off = 0; $('rcPlay').textContent = '▶ 再生'; drawRcTimeline(); } };
    ab.node = n; ab.at = ctx.currentTime; ab.off = pos;
    $('rcPlay').textContent = '■ 停止';
    const tick = () => { if (!ab.node) return; rcShowPos(); drawRcTimeline(); ab.raf = requestAnimationFrame(tick); };
    tick();
  }
  function abSeek(srcT) { const p = ab.mode === 'out' && !rcStale() ? rcResult.map.toOut(srcT) : srcT; if (ab.node) abStart(p); else { ab.off = p; rcShowPos(); } }
  function rcShowPos() {
    if (!audioBuffer) { $('rcPos').textContent = ''; return; }
    const s = abSrcPos(), outMode = ab.mode === 'out' && !rcStale();
    $('rcPos').textContent = `${ab.node ? '再生中' : '停止中'}：${outMode ? '加工後' : '元（Bypass）'} ${TC(abPos())}${outMode && rcResult.map.ops.length ? `（元の時刻 ${TC(s)}）` : ''}`;
  }
  $('rcPlay').addEventListener('click', () => { if (!audioBuffer) return; if (ab.node) abStop(); else abStart(ab.off); rcShowPos(); });
  document.querySelectorAll('#rcAB button').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.ab === 'out' && rcStale()) { toast('先に「加工後を作る」を押してね（レシピを変えたら作り直し）', 'err'); return; }
    const s = abSrcPos(); ab.mode = b.dataset.ab;
    document.querySelectorAll('#rcAB button').forEach(x => x.classList.toggle('on', x === b));
    const p = ab.mode === 'out' ? rcResult.map.toOut(s || 0) : (s || 0);
    if (ab.node) abStart(p); else ab.off = p;
    rcShowPos(); drawRcTimeline(); vibrate(8);
  }));
  function rcUpdateState() {
    const stale = rcStale();
    $('rcRender').textContent = stale ? (rcResult ? '🔄 レシピが変わりました：加工後を作り直す' : '🔄 加工後を作る（元の音は変わりません）') : '✓ 加工後はできています（作り直す）';
    $('rcRender').classList.toggle('primary', stale);
    $('rcExport').disabled = $('rcApply').disabled = stale;
    if (stale && ab.mode === 'out') { const s = abSrcPos(); ab.mode = 'src'; document.querySelectorAll('#rcAB button').forEach(x => x.classList.toggle('on', x.dataset.ab === 'src')); if (ab.node) abStart(s || 0); else ab.off = s || 0; }
    rcShowPos();
  }

  // 加工後を作る＋レポート
  $('rcRender').addEventListener('click', async () => {
    if (!audioBuffer) return;
    abStop();
    const risky = recipe.regions.filter(r => r.enabled && (r.type === 'pitch' || r.type === 'tempo'));
    busy('🧭 レシピをかけています…', 0);
    try {
      const v = rcVersion;
      const res = await RC.render(audioBuffer, recipe, { pitchBend, wsola, ctx: getCtx(), onProgress: (p) => busy('🧭 レシピをかけています…', p) });
      res.version = v; rcResult = res; rcBase = audioBuffer;
    } catch (e) { busy(false); toast('加工後を作れませんでした', 'err'); return; }
    busy(false);
    ab.mode = 'out'; document.querySelectorAll('#rcAB button').forEach(x => x.classList.toggle('on', x.dataset.ab === 'out'));
    ab.off = rcResult.map.toOut(Math.max(0, cursorT));
    rcShowReport(); rcUpdateState(); drawRcTimeline();
    toast(`加工後ができました（区間 ${rcResult.report.length}・OFF ${rcResult.skipped}）${risky.length ? '。音程・テンポの区間は特によく聴きくらべてね' : ''}`, 'ok');
  });
  const fdb = (v) => (isFinite(v) ? (v > 0 ? '+' : '') + v.toFixed(1) : '−∞');
  function rcReportText() {
    if (!rcResult) return '';
    const R = rcResult, lines = [`区間レシピのレポート（${nameInput.value || ''}）`, `全体ピーク：元 ${fdb(R.before.peakDb)} dBFS → 加工後 ${fdb(R.after.peakDb)} dBFS ／ クリッピング：元 ${R.before.clip}・加工後 ${R.after.clip} サンプル`, `長さ：元 ${TC(rcBase.duration)} → 加工後 ${TC(R.buffer.duration)} ／ クロスフェード ${recipe.fadeMs}ms ／ OFF の区間 ${R.skipped}`];
    R.report.forEach((x, i) => lines.push(`${i + 1}. [${RC.TYPE_LABEL[x.type]}] ${TC(x.start)}〜${TC(x.end)}${x.outStart !== x.start || x.outEnd !== x.end ? `（加工後 ${TC(x.outStart)}〜${TC(x.outEnd)}）` : ''} ${x.label ? '「' + x.label + '」 ' : ''}${x.desc} ／ ピーク ${fdb(x.peakBefore)}→${fdb(x.peakAfter)} dBFS（${fdb(x.peakAfter - x.peakBefore)}dB）／ クリップ ${x.clip}${x.risk ? ' ／ 注意：' + x.risk : ''}`));
    return lines.join('\n');
  }
  function rcShowReport() {
    const R = rcResult, bad = R.after.clip > 0 || R.after.peakDb > -0.1;
    $('rcReport').innerHTML = `<div class="rc-sum${bad ? ' bad' : ''}">全体ピーク：元 <b>${fdb(R.before.peakDb)}</b> → 加工後 <b>${fdb(R.after.peakDb)}</b> dBFS<br>クリッピング（0dBFS以上）：元 ${R.before.clip}・加工後 <b class="${R.after.clip ? 'ng' : ''}">${R.after.clip}</b> サンプル${bad ? `<br><span class="ng">⚠️ 0dBFS に近い／超えています。${$('rcProtect').checked ? '書き出すときは −1dBFS におさえます。' : '「ピークをおさえる」をオンにしてね。'}</span>` : ''}<br>長さ：元 ${TC(rcBase.duration)} → 加工後 ${TC(R.buffer.duration)}　OFF の区間：${R.skipped}</div>
      <table><tr><th>#</th><th>区間</th><th>処理</th><th>ピーク 前→後</th><th>クリップ</th></tr>${R.report.map((x, i) => `<tr><td>${i + 1}</td><td>${TC(x.start)}〜${TC(x.end)}${x.outStart !== x.start || x.outEnd !== x.end ? `<br><small>加工後 ${TC(x.outStart)}〜${TC(x.outEnd)}</small>` : ''}</td><td><b>${RC.TYPE_LABEL[x.type]}</b> ${esc(x.desc)}${x.label ? `<br><small>${esc(x.label)}</small>` : ''}${x.risk ? `<br><small class="warn">⚠️ ${esc(x.risk)}</small>` : ''}</td><td>${fdb(x.peakBefore)}→${fdb(x.peakAfter)}<br><small>${fdb(x.peakAfter - x.peakBefore)}dB</small></td><td class="${x.clip ? 'ng' : ''}">${x.clip ? x.clip + ' ⚠️' : 'なし'}</td></tr>`).join('')}</table>
      <div class="look-row"><button id="rcCopyReport" class="btn">📋 レポートをコピー</button><button id="rcSaveReport" class="btn">💾 レポートを保存</button></div>`;
    $('rcCopyReport').onclick = async () => { try { await navigator.clipboard.writeText(rcReportText()); toast('レポートをコピーしました', 'ok'); } catch (_) { toast('コピーできませんでした', 'err'); } };
    $('rcSaveReport').onclick = () => downloadBlob(new Blob([rcReportText()], { type: 'text/plain' }), `${sanitize(nameInput.value) || 'hibiki'}_レシピレポート.txt`);
  }
  // 書き出す：加工後（コピー）にピーク保護をかけて保存。元の音・編集画面はそのまま
  $('rcExport').addEventListener('click', async () => {
    if (rcStale()) return;
    const src = rcResult.buffer, buf = getCtx().createBuffer(src.numberOfChannels, src.length, src.sampleRate);
    for (let k = 0; k < src.numberOfChannels; k++) buf.getChannelData(k).set(src.getChannelData(k));
    let note = '';
    if ($('rcProtect').checked) { const pr = RC.protectPeak(buf, -1); if (pr.changed) note = `（ピーク ${fdb(pr.fromDb)}→−1.0dBFS に全体を ${fdb(pr.gainDb)}dB 下げました）`; }
    else if (rcResult.after.clip > 0 && !confirm(`加工後に 0dBFS を超える所が ${rcResult.after.clip} サンプルあります（音割れ）。\nこのまま書き出しますか？`)) return;
    const blob = await encodeAudioAsync(buf, 0, buf.duration, '💾 加工後を書き出し中…');
    const name = await uniqueName((sanitize(nameInput.value) || defaultName()) + '_レシピ');
    downloadBlob(blob, name); lastSavedId = await libAdd(name, blob); renderLibrary();
    showSavedPop(name + note, true);
  });
  // 編集画面に反映（元に戻すで取り消せる）。二重にかからないよう、区間はすべて OFF にする
  $('rcApply').addEventListener('click', () => {
    if (rcStale()) return;
    if (!confirm('加工後を編集画面の音にします（「エフェクトを元に戻す」で取り消せます）。\n同じレシピが二重にかからないよう、区間はすべて OFF にします。')) return;
    abStop(); pushHist();
    audioBuffer = rcResult.buffer; peaks = null; colorGrid = null;
    if (rcResult.map.ops.length) markers = [];
    recipe.regions.forEach(r => { r.enabled = false; });
    rcResult = null; rcBase = null;
    timerEl.textContent = fmtTimer(audioBuffer.duration);
    renderMarkers(); setSelection(0, audioBuffer.duration); saveState();
    rcChanged(true); $('rcReport').innerHTML = '';
    fxNote.textContent = '区間レシピを反映しました。元に戻すで取り消せます';
    toast('区間レシピを反映しました（区間はすべて OFF にしました）', 'ok');
  });
  // JSON
  const rcNote = (t) => { $('rcJsonNote').textContent = t; };
  function rcLoad(text, from) {
    const r = RC.parse(text);
    if (!r.recipe) { rcNote('読み込めませんでした：' + r.warnings.join(' / ')); toast('レシピを読み込めませんでした', 'err'); return; }
    if (recipe.regions.length && !confirm(`今の区間（${recipe.regions.length}こ）を、読み込んだレシピに置きかえますか？`)) return;
    recipe = r.recipe; rcSelId = null;
    $('rcFade').value = recipe.fadeMs; $('rcFadeV').textContent = recipe.fadeMs + 'ms';
    const over = audioBuffer ? recipe.regions.filter(x => x.start >= audioBuffer.duration).length : 0;
    rcNote(`${from}から ${recipe.regions.length} 区間を読み込みました。${r.warnings.length ? '注意：' + r.warnings.join(' / ') : ''}${over ? ` 音の長さより後ろの区間が ${over} こあります（処理されません）。` : ''}`);
    rcChanged(true); toast(`レシピを読み込みました（${recipe.regions.length}区間）`, 'ok');
  }
  $('rcJsonLoad').addEventListener('click', () => rcLoad($('rcJson').value, '入力'));
  $('rcJsonShow').addEventListener('click', () => { $('rcJson').value = RC.toJSON(recipe); rcNote('今のレシピを表示しました（コピーして保存できます）'); });
  $('rcSample').addEventListener('click', async () => {
    try { const t = await (await fetch('samples/recipe-sample.json')).text(); rcLoad(t, 'サンプル'); $('rcJson').value = t; }
    catch (_) { toast('サンプルを読み込めませんでした', 'err'); }
  });
  $('rcFileBtn').addEventListener('click', () => $('rcFile').click());
  $('rcFile').addEventListener('change', async () => { const f = $('rcFile').files[0]; $('rcFile').value = ''; if (f) { const t = await f.text(); $('rcJson').value = t; rcLoad(t, `「${f.name}」`); } });
  $('rcSave').addEventListener('click', () => downloadBlob(new Blob([RC.toJSON(recipe)], { type: 'application/json' }), `${sanitize(nameInput.value) || 'hibiki'}_レシピ.json`));
  $('rcCard').addEventListener('toggle', () => { if ($('rcCard').open) { rcRenderList(); rcUpdateState(); requestAnimationFrame(drawRcTimeline); } });
  $('rcFade').value = recipe.fadeMs; $('rcFadeV').textContent = recipe.fadeMs + 'ms';
  rcRenderList(); rcUpdateState();

  // ---------- マイク選択（Bluetooth通話化を避けて内蔵マイク優先） ----------
  const micSelect = $('micSelect');
  function isBT(l) { return /bluetooth|hands.?free|hfp|\bcar\b|カー|ヘッドセット|イヤホン|airpods|buds|wireless|ワイヤレス|\bwf-|\bwh-|\bwi-/i.test(l || ''); }
  function preferredMicId() {
    if (micId) return micId;
    const builtin = mics.find(d => !isBT(d.label)); // 自動：Bluetooth以外（＝内蔵）を優先
    return builtin ? builtin.deviceId : '';
  }
  function withMic(c) { const id = preferredMicId(); if (id) c.deviceId = { exact: id }; return c; }
  async function refreshMics() {
    try { mics = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); }
    catch (_) { mics = []; }
    const cur = micSelect.value;
    micSelect.innerHTML = '<option value="">自動（内蔵マイク優先）</option>' +
      mics.map((d, i) => `<option value="${d.deviceId}">${((d.label || ('マイク ' + (i + 1))) + (isBT(d.label) ? ' 🔵' : '')).replace(/[<>]/g, '')}</option>`).join('');
    micSelect.value = mics.some(d => d.deviceId === cur) ? cur : '';
  }
  micSelect.addEventListener('change', () => { micId = micSelect.value; });
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', refreshMics);
  }
  refreshMics(); // 起動時（許可後にラベルが埋まる）

  // ---------- 設定（明るさ・文字サイズ）と初回ガイド ----------
  const sheet = $('sheet'), guide = $('guide');
  let theme = loadPref('theme', 'auto');
  function applyTheme() {
    const root = document.documentElement;
    if (theme === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', theme);
    document.querySelectorAll('#themeSeg button, #themeSeg2 button').forEach(b => b.classList.toggle('on', b.dataset.themev === theme));
    const dark = theme === 'dark' || (theme === 'auto' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
    const m = document.querySelector('meta[name="theme-color"]'); if (m) m.setAttribute('content', dark ? '#0e0d1a' : (SKIN_BG[look.skin] || '#f3f2fb'));
    requestAnimationFrame(() => { peaks = null; drawWave(); if (!isRecording()) clearLive(); if (typeof drawLookPreviews === 'function') drawLookPreviews(); });
  }
  document.querySelectorAll('#themeSeg button, #themeSeg2 button').forEach(b => b.addEventListener('click', () => {
    theme = b.dataset.themev; savePref('theme', theme); applyTheme();
  }));
  if (window.matchMedia) { try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (theme === 'auto') applyTheme(); }); } catch (_) {} }
  // ========== 🎀 きせかえ（色・ボタン・波形・背景・カード・文字・名前） ==========
  const SKINS = [["lavender", "ラベンダー", "#5b5bf0", "#9a5cf5", "#f3f2fb"], ["sakura", "さくら", "#f0508c", "#ff9ac1", "#fff3f7"], ["yumekawa", "ゆめかわ", "#f45fae", "#7fb3ff", "#fbf4ff"], ["mint", "ミント", "#0fa883", "#57d1b0", "#effaf6"], ["matcha", "抹茶", "#5a8a32", "#a3c062", "#f5f8ee"], ["soda", "ソーダ", "#1f8ef1", "#56cfff", "#eef6ff"], ["lemon", "レモン", "#e09a00", "#ffd23f", "#fffbea"], ["peach", "ピーチ", "#f2643f", "#ffad66", "#fff5ef"], ["choco", "カフェ", "#8a5a44", "#c79a73", "#faf5f0"], ["mono", "モノクロ", "#2c2c36", "#6b6b7b", "#f2f2f5"], ["yozora", "よぞら", "#7b8cff", "#c08cff", "#0d1030"], ["neon", "ネオン", "#00c8f0", "#ff3df2", "#07070f"]]; // [名前, 表示名, 色1, 色2, 背景色]
  const SKIN_BG = Object.assign(Object.fromEntries(SKINS.map(s => [s[0], s[4]])), { halloween: '#170f26', xmas: '#fff6f2', spring: '#fff6f8', summer: '#effbff' });
  const LOOK_DEF = { skin: 'lavender', color: '#ff6fae', color2: '#ffb36b', btn: 'circle', recc: 'red', wave: 'bar', pat: 'none', card: 'glass', radius: 'normal', font: 'normal', chara: 'cat', title: '', tag: '', wallDim: 35 };
  const LOOK_OK = {
    skin: SKINS.map(s => s[0]).concat('custom', 'halloween', 'xmas', 'spring', 'summer'), btn: ['circle', 'heart', 'star', 'flower', 'cat', 'cloud'], recc: ['red', 'theme'],
    wave: ['bar', 'candy', 'block', 'dot', 'line', 'mirror'], pat: ['none', 'heart', 'star', 'note', 'dot', 'flower', 'check', 'ribbon', 'pumpkin', 'bat', 'snow', 'petal', 'wave'],
    card: ['glass', 'solid', 'pop', 'note'], radius: ['small', 'normal', 'round'], font: ['normal', 'round', 'mincho'],
    chara: ['none', 'cat', 'rabbit', 'bear', 'penguin', 'dog', 'frog', 'hamster']
  };
  function sanitizeLook(l) {
    const o = Object.assign({}, LOOK_DEF);
    if (!l || typeof l !== 'object') return o;
    for (const k of Object.keys(LOOK_DEF)) {
      const v = l[k]; if (v === undefined || v === null) continue;
      if (LOOK_OK[k]) { if (LOOK_OK[k].includes(v)) o[k] = v; }
      else if (k === 'color' || k === 'color2') { if (/^#[0-9a-f]{6}$/i.test(v)) o[k] = String(v).toLowerCase(); }
      else if (k === 'title') o.title = String(v).slice(0, 16);
      else if (k === 'tag') o.tag = String(v).slice(0, 24);
      else if (k === 'wallDim') o.wallDim = Math.max(0, Math.min(85, +v || 0));
    }
    return o;
  }
  function loadLook() {
    let l = null; try { l = JSON.parse(loadPref('look', 'null')); } catch (_) {}
    if (!l) { // 前の版の着せ替え設定を引き継ぐ
      l = { skin: loadPref('skin', 'lavender') };
      if (loadPref('round', '0') === '1') l.font = 'round';
      if (loadPref('deco', '0') === '1') l.pat = { sakura: 'heart', soda: 'star', mono: 'star', peach: 'flower', mint: 'dot', choco: 'dot' }[l.skin] || 'note';
    }
    return sanitizeLook(l);
  }
  let look = loadLook();
  function curWave() { try { return look.wave; } catch (_) { return 'bar'; } }

  // 色の計算（じぶん色から、相性のよい2色目を作る）
  function hex2hsl(hex) {
    const n = parseInt(hex.slice(1), 16), r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2; let h = 0, s = 0;
    if (mx !== mn) { const d = mx - mn; s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn); h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; }
    return [h, s, l];
  }
  function hsl2hex(h, s, l) {
    const f = (n) => { const k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l); return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
    return '#' + [f(0), f(8), f(4)].map(v => v.toString(16).padStart(2, '0')).join('');
  }
  function deriveColor2(c) { const [h, s, l] = hex2hsl(c); return hsl2hex((h + 38) % 360, Math.min(1, s * .95), Math.min(.78, l + .12)); }

  // 背景の模様（今の色で SVG を作る）
  function patURL(kind, c) {
    const o = 'fill-opacity=".22"';
    const P = {
      heart: `<path d="M14 20s-7-4.4-7-9a4 4 0 0 1 7-2.6A4 4 0 0 1 21 11c0 4.6-7 9-7 9z" fill="${c}" ${o}/><circle cx="44" cy="42" r="2" fill="${c}" ${o}/>`,
      star: `<path d="M14 6l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" fill="${c}" ${o}/><path d="M42 36l1 3 3 1-3 1-1 3-1-3-3-1 3-1z" fill="${c}" ${o}/>`,
      note: `<path d="M14 8v11.5a3 3 0 1 1-2-2.8V6l9-2v3z" fill="${c}" ${o}/><circle cx="44" cy="40" r="2" fill="${c}" ${o}/>`,
      dot: `<circle cx="14" cy="14" r="4" fill="${c}" ${o}/><circle cx="42" cy="42" r="4" fill="${c}" ${o}/>`,
      flower: `<g fill="${c}" ${o}><circle cx="14" cy="9" r="3"/><circle cx="19" cy="14" r="3"/><circle cx="14" cy="19" r="3"/><circle cx="9" cy="14" r="3"/></g><circle cx="14" cy="14" r="2" fill="${c}"/><circle cx="44" cy="42" r="2" fill="${c}" ${o}/>`,
      check: `<rect width="28" height="56" fill="${c}" fill-opacity=".1"/><rect width="56" height="28" fill="${c}" fill-opacity=".1"/>`,
      ribbon: `<path d="M14 14l-7-5v10zM14 14l7-5v10z" fill="${c}" ${o}/><circle cx="14" cy="14" r="2.4" fill="${c}"/><circle cx="44" cy="42" r="2" fill="${c}" ${o}/>`,
      pumpkin: `<g fill="${c}" ${o}><ellipse cx="14" cy="17" rx="8.5" ry="6.5"/><rect x="12.8" y="7.5" width="2.6" height="4.5" rx="1.2"/></g><circle cx="44" cy="42" r="2" fill="${c}" ${o}/>`,
      bat: `<path d="M14 12c-2-3-6-4-10-2 2 1 3 3 3 5 2-1 4-1 5 1 .8-1.8 1.4-3 2-4 .6 1 1.2 2.2 2 4 1-2 3-2 5-1 0-2 1-4 3-5-4-2-8-1-10 2z" fill="${c}" ${o}/><circle cx="44" cy="42" r="2" fill="${c}" ${o}/>`,
      snow: `<g stroke="${c}" stroke-opacity=".3" stroke-width="2" stroke-linecap="round"><path d="M14 6v16M6 14h16M8.3 8.3l11.4 11.4M19.7 8.3L8.3 19.7"/></g><circle cx="44" cy="42" r="2.6" fill="${c}" ${o}/>`,
      petal: `<path d="M14 7c4.5 2.5 5.5 7.5 0 13-5.5-5.5-4.5-10.5 0-13z" fill="${c}" ${o} transform="rotate(35 14 14)"/><path d="M44 37c2.5 1.4 3 4 0 7-3-3-2.5-5.6 0-7z" fill="${c}" ${o} transform="rotate(-25 44 40)"/>`,
      wave: `<path d="M2 16q6-6 12 0t12 0" stroke="${c}" stroke-opacity=".3" stroke-width="2.4" fill="none" stroke-linecap="round"/><path d="M30 44q6-6 12 0t12 0" stroke="${c}" stroke-opacity=".3" stroke-width="2.4" fill="none" stroke-linecap="round"/>`
    };
    if (!P[kind]) return 'none';
    return `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="56" height="56">${P[kind]}</svg>`)}")`;
  }

  // 波形の描き方（録音中・編集・見本で共通）
  const WAVE_GEO = { bar: [3, 5], candy: [6, 10], block: [4, 5], dot: [3.4, 6], line: [2, 4], mirror: [2, 4] };
  function waveGeo(style, dpr) { const [bw, st] = WAVE_GEO[style] || WAVE_GEO.bar; return { bw: bw * dpr, stride: st * dpr }; }
  function smoothTo(g, pts) {
    for (let i = 1; i < pts.length; i++) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]; g.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2); }
    if (pts.length) g.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
  }
  function renderWave(g, amps, xAt, bw, mid, half, style, dpr) {
    const n = amps.length; if (!n) return;
    if (style === 'line' || style === 'mirror') {
      const top = [], bot = [];
      for (let i = 0; i < n; i++) { const x = xAt(i) + bw / 2, a = Math.max(.03, amps[i]) * half; top.push([x, mid - a]); bot.push([x, mid + a]); }
      g.beginPath(); g.moveTo(top[0][0], mid); g.lineTo(top[0][0], top[0][1]); smoothTo(g, top);
      g.lineTo(bot[n - 1][0], bot[n - 1][1]); smoothTo(g, bot.slice().reverse()); g.closePath();
      if (style === 'mirror') { g.fill(); return; }
      const a0 = g.globalAlpha; g.globalAlpha = a0 * .2; g.fill(); g.globalAlpha = a0;
      g.strokeStyle = g.fillStyle; g.lineWidth = 2 * dpr; g.lineJoin = 'round';
      g.beginPath(); g.moveTo(top[0][0], top[0][1]); smoothTo(g, top); g.stroke();
      g.beginPath(); g.moveTo(bot[0][0], bot[0][1]); smoothTo(g, bot); g.stroke();
      return;
    }
    for (let i = 0; i < n; i++) {
      const x = xAt(i), a = amps[i];
      if (style === 'dot') {
        const step = bw * 1.6, k = Math.max(0, Math.round(a * half / step));
        g.beginPath();
        for (let j = -k; j <= k; j++) { g.moveTo(x + bw, mid + j * step); g.arc(x + bw / 2, mid + j * step, bw / 2, 0, Math.PI * 2); }
        g.fill();
      } else if (style === 'block') {
        const bh = Math.max(bw * .6, 2 * a * half); g.fillRect(x, mid - bh / 2, bw, bh);
      } else {
        const bh = Math.max(bw, 2 * a * half); rr(g, x, mid - bh / 2, bw, bh, bw / 2);
      }
    }
  }
  function sampleAmps(n) {
    return Array.from({ length: n }, (_, i) => { const t = i / n; const env = Math.pow(Math.abs(Math.sin(t * Math.PI * 3.2)), .8) * (.45 + .55 * Math.sin(t * Math.PI)); return .08 + .85 * env * (.75 + .25 * Math.sin(i * 1.7)); });
  }
  function drawSample(cv, style) {
    const { w, h, dpr } = fitCanvas(cv); if (w < 10) return;
    const g = cv.getContext('2d'); g.clearRect(0, 0, w, h);
    const { bw, stride } = waveGeo(style, dpr), n = Math.floor(w / stride);
    const gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, cssVar('--accent')); gr.addColorStop(1, cssVar('--accent-2'));
    g.fillStyle = gr; renderWave(g, sampleAmps(n), (i) => i * stride + (w - n * stride) / 2, bw, h / 2, h * .46, style, dpr);
  }
  function drawLookPreviews() {
    const lw = $('lookWave'); if (lw) drawSample(lw, look.wave);
    document.querySelectorAll('#waveGrid button').forEach(b => drawSample(b.querySelector('canvas'), b.dataset.wave));
  }

  // 共有コード
  function encodeLook() {
    const o = {}; for (const k of Object.keys(LOOK_DEF)) if (k !== 'wallDim' && look[k] !== LOOK_DEF[k]) o[k] = look[k];
    try { return 'HBK1.' + btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); } catch (_) { return ''; }
  }
  function decodeLook(code) {
    const m = String(code || '').trim().match(/HBK1\.([A-Za-z0-9_-]+)/); if (!m) return null;
    try { let b = m[1].replace(/-/g, '+').replace(/_/g, '/'); while (b.length % 4) b += '='; return JSON.parse(decodeURIComponent(escape(atob(b)))); } catch (_) { return null; }
  }

  function syncLookUI() {
    const on = (sel, key, val) => document.querySelectorAll(sel).forEach(b => b.classList.toggle('on', b.dataset[key] === val));
    on('#skinGrid button', 'skin', look.skin); on('#btnGrid button', 'btn', look.btn); on('#reccSeg button', 'recc', look.recc);
    on('#waveGrid button', 'wave', look.wave); on('#patGrid button', 'pat', look.pat); on('#cardGrid button', 'card', look.card);
    on('#radiusSeg button', 'radius', look.radius); on('#fontSeg button', 'font', look.font); on('#charaGrid button', 'chara', look.chara);
    $('customSw').style.background = look.skin === 'custom' ? `linear-gradient(135deg, ${look.color}, ${look.color2})` : '';
    $('customColor').value = look.color;
    const acc = cssVar('--accent');
    document.querySelectorAll('#patGrid button').forEach(b => { const p = b.querySelector('.patbox'); p.style.backgroundImage = patURL(b.dataset.pat, acc); p.style.backgroundSize = '28px 28px'; });
    if (document.activeElement !== $('lookTitle')) $('lookTitle').value = look.title;
    if (document.activeElement !== $('lookTag')) $('lookTag').value = look.tag;
    $('wallDim').value = look.wallDim;
    $('lookCode').value = encodeLook();
  }
  function applyLook(save = true) {
    const r = document.documentElement;
    const setA = (a, v, def) => { if (v === def) r.removeAttribute(a); else r.setAttribute(a, v); };
    setA('data-skin', look.skin, 'lavender'); setA('data-btn', look.btn, 'circle'); setA('data-recc', look.recc, 'red');
    setA('data-card', look.card, 'glass'); setA('data-radius', look.radius, 'normal'); setA('data-font', look.font, 'normal'); setA('data-pat', look.pat, 'none');
    ['--accent', '--accent-2', '--grad', '--wave-sel'].forEach(p => r.style.removeProperty(p));
    if (look.skin === 'custom') {
      r.style.setProperty('--accent', look.color); r.style.setProperty('--accent-2', look.color2);
      r.style.setProperty('--grad', `linear-gradient(135deg, ${look.color} 0%, ${look.color2} 100%)`); r.style.setProperty('--wave-sel', look.color);
    }
    r.style.setProperty('--wall-dim', String(look.wallDim / 100));
    r.style.setProperty('--pat', patURL(look.pat, cssVar('--accent')));
    const title = look.title || 'Hibiki', tag = look.tag || '録る・整える・磨く';
    document.querySelectorAll('.brand .name, #lpTitle').forEach(el => { el.firstChild.nodeValue = title; el.querySelector('small').textContent = tag; });
    if (save) savePref('look', JSON.stringify(look));
    renderBuddy();
    syncLookUI();
    applyTheme();
    requestAnimationFrame(drawLookPreviews);
  }
  function setLook(part) { look = sanitizeLook(Object.assign({}, look, part)); applyLook(); vibrate(8); try { unlock('kisekae'); } catch (_) {} }
  const bindOpt = (sel, key) => document.querySelectorAll(sel).forEach(b => b.addEventListener('click', () => setLook({ [key]: b.dataset[key] })));
  bindOpt('#skinGrid button[data-skin]:not([data-skin="custom"])', 'skin'); bindOpt('#btnGrid button', 'btn'); bindOpt('#reccSeg button', 'recc');
  bindOpt('#waveGrid button', 'wave'); bindOpt('#patGrid button', 'pat'); bindOpt('#cardGrid button', 'card');
  bindOpt('#radiusSeg button', 'radius'); bindOpt('#fontSeg button', 'font'); bindOpt('#charaGrid button', 'chara');
  const customColor = $('customColor');
  customColor.addEventListener('input', () => setLook({ skin: 'custom', color: customColor.value, color2: deriveColor2(customColor.value) }));
  customColor.addEventListener('click', () => { if (look.skin !== 'custom') setLook({ skin: 'custom' }); });
  $('lookTitle').addEventListener('input', (e) => setLook({ title: e.target.value }));
  $('lookTag').addEventListener('input', (e) => setLook({ tag: e.target.value }));
  $('wallDim').addEventListener('input', (e) => { look.wallDim = +e.target.value; document.documentElement.style.setProperty('--wall-dim', String(look.wallDim / 100)); savePref('look', JSON.stringify(look)); });
  // おまかせセット
  const PRESETS = [{"name": "ゆめかわ", "look": {"skin": "yumekawa", "chara": "rabbit", "btn": "heart", "wave": "candy", "pat": "heart", "card": "pop", "radius": "round", "font": "round", "recc": "theme"}}, {"name": "よぞら", "look": {"skin": "yozora", "chara": "penguin", "btn": "star", "wave": "dot", "pat": "star", "card": "glass", "radius": "normal", "font": "normal", "recc": "theme"}}, {"name": "カフェ", "look": {"skin": "choco", "chara": "cat", "btn": "cat", "wave": "block", "pat": "dot", "card": "note", "radius": "round", "font": "mincho", "recc": "theme"}}, {"name": "ネオン", "look": {"skin": "neon", "chara": "frog", "btn": "circle", "wave": "mirror", "pat": "none", "card": "glass", "radius": "small", "font": "normal", "recc": "theme"}}, {"name": "抹茶", "look": {"skin": "matcha", "chara": "bear", "btn": "flower", "wave": "line", "pat": "flower", "card": "solid", "radius": "round", "font": "round", "recc": "theme"}}, {"name": "ソーダ", "look": {"skin": "soda", "chara": "dog", "btn": "cloud", "wave": "candy", "pat": "check", "card": "pop", "radius": "round", "font": "round", "recc": "theme"}}, {"name": "シンプル", "look": {"skin": "mono", "chara": "none", "btn": "circle", "wave": "bar", "pat": "none", "card": "solid", "radius": "small", "font": "normal", "recc": "red"}}];
  document.querySelectorAll('#presetGrid button[data-preset]').forEach(b => b.addEventListener('click', () => {
    setLook(PRESETS[+b.dataset.preset].look); toast(`「${PRESETS[+b.dataset.preset].name}」にしました`, 'ok');
  }));
  $('lookRandom').addEventListener('click', () => {
    const pick = (a) => a[Math.floor(Math.random() * a.length)], p = {};
    for (const k of Object.keys(LOOK_OK)) p[k] = pick(k === 'skin' ? LOOK_OK.skin.filter(s => s !== 'custom' && !['halloween', 'xmas', 'spring', 'summer'].includes(s)) : LOOK_OK[k]);
    setLook(p); toast('🎲 ランダムに着せ替えました', 'ok');
  });
  // 写真のかべ紙（端末の中にだけ保存）
  function applyWall() {
    const r = document.documentElement; let w = null;
    try { w = localStorage.getItem('hibiki.wall'); } catch (_) {}
    if (w) { r.setAttribute('data-wall', '1'); r.style.setProperty('--wall', `url("${w}")`); }
    else { r.removeAttribute('data-wall'); r.style.removeProperty('--wall'); }
  }
  const wallFile = $('wallFile');
  $('wallPick').addEventListener('click', () => wallFile.click());
  $('wallClear').addEventListener('click', () => { try { localStorage.removeItem('hibiki.wall'); } catch (_) {} applyWall(); });
  wallFile.addEventListener('change', async () => {
    const f = wallFile.files && wallFile.files[0]; wallFile.value = ''; if (!f) return;
    try {
      const url = URL.createObjectURL(f), img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
      const sc = Math.min(1, 1080 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * sc)); c.height = Math.max(1, Math.round(img.naturalHeight * sc));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      let saved = false;
      for (const q of [.82, .6, .4]) { try { localStorage.setItem('hibiki.wall', c.toDataURL('image/jpeg', q)); saved = true; break; } catch (_) {} }
      if (!saved) { toast('写真が大きすぎて保存できませんでした', 'err'); return; }
      applyWall(); toast('かべ紙にしました', 'ok');
    } catch (_) { toast('この写真は使えませんでした', 'err'); }
  });
  // 共有
  $('lookCopy').addEventListener('click', async () => {
    const c = encodeLook();
    try { await navigator.clipboard.writeText(c); toast('コードをコピーしました', 'ok'); }
    catch (_) { $('lookCode').select(); toast('コードを長押ししてコピーしてください'); }
  });
  $('lookShare').addEventListener('click', async () => {
    const text = `Hibiki の着せ替えコード：${encodeLook()}`;
    if (navigator.share) { try { await navigator.share({ text }); } catch (_) {} }
    else { try { await navigator.clipboard.writeText(text); toast('コードをコピーしました', 'ok'); } catch (_) {} }
  });
  $('lookApply').addEventListener('click', () => {
    const l = decodeLook($('lookPaste').value);
    if (!l) { toast('コードが読めませんでした', 'err'); return; }
    look = sanitizeLook(Object.assign({}, LOOK_DEF, l, { wallDim: look.wallDim })); applyLook(); $('lookPaste').value = '';
    toast('おそろいにしました', 'ok');
  });
  $('lookReset').addEventListener('click', () => {
    if (!confirm('着せ替えをはじめの状態に戻しますか？')) return;
    look = Object.assign({}, LOOK_DEF); applyLook(); toast('はじめに戻しました', 'ok');
  });
  $('openLookBtn').addEventListener('click', () => { closeSheet(sheet); showTab('look'); });

  // ========== 🐾 相棒キャラクター（オリジナルの動物） ==========
  const INK = '#2b2233';
  function face(ex, ey, opt = {}) {
    const [l, r] = ex, er = opt.er || 4.2;
    const eyes = `<g class="eyes"><ellipse cx="${l}" cy="${ey}" rx="${er}" ry="${er * 1.2}" fill="${INK}"/><ellipse cx="${r}" cy="${ey}" rx="${er}" ry="${er * 1.2}" fill="${INK}"/><circle cx="${l + 1.4}" cy="${ey - 1.8}" r="1.4" fill="#fff"/><circle cx="${r + 1.4}" cy="${ey - 1.8}" r="1.4" fill="#fff"/></g>`;
    const my = opt.my || ey + 11, cy = opt.cy || ey + 8;
    const cheeks = opt.noCheek ? '' : `<ellipse cx="${l - 8}" cy="${cy}" rx="6" ry="3.8" fill="#ff8fa3" opacity=".55"/><ellipse cx="${r + 8}" cy="${cy}" rx="6" ry="3.8" fill="#ff8fa3" opacity=".55"/>`;
    const smile = opt.cat ? `<path class="m-smile" d="M44 ${my} q3 4 6 0 q3 4 6 0" stroke="${INK}" stroke-width="2.4" fill="none" stroke-linecap="round"/>` : `<path class="m-smile" d="M45 ${my} q5 5 10 0" stroke="${INK}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`;
    return eyes + cheeks + smile + `<ellipse class="m-open" cx="50" cy="${my + 2}" rx="5" ry="4.6" fill="#c2415a" stroke="${INK}" stroke-width="2"/>`;
  }
  const CHARA = {
    cat: () => `<path d="M22 44 L26 12 L48 30Z" fill="#ffd59e" stroke="#e8a85f" stroke-width="2" stroke-linejoin="round"/><path d="M78 44 L74 12 L52 30Z" fill="#ffd59e" stroke="#e8a85f" stroke-width="2" stroke-linejoin="round"/><path d="M28 34 L29 20 L40 29Z" fill="#ffb3c1"/><path d="M72 34 L71 20 L60 29Z" fill="#ffb3c1"/><ellipse cx="50" cy="58" rx="34" ry="30" fill="#ffd59e" stroke="#e8a85f" stroke-width="2"/><path d="M44 31v7M50 30v8M56 31v7" stroke="#e8a85f" stroke-width="2.6" stroke-linecap="round"/><path d="M18 62h12M18 68h11M82 62H70M82 68H71" stroke="${INK}" stroke-width="1.6" stroke-linecap="round" opacity=".5"/>` + face([39, 61], 55, { cat: true, my: 64 }),
    rabbit: () => `<ellipse cx="37" cy="22" rx="8.5" ry="22" fill="#fff" stroke="#f0cfdc" stroke-width="2" transform="rotate(-8 37 22)"/><ellipse cx="63" cy="22" rx="8.5" ry="22" fill="#fff" stroke="#f0cfdc" stroke-width="2" transform="rotate(8 63 22)"/><ellipse cx="37" cy="24" rx="4" ry="15" fill="#ffc2d4" transform="rotate(-8 37 24)"/><ellipse cx="63" cy="24" rx="4" ry="15" fill="#ffc2d4" transform="rotate(8 63 24)"/><ellipse cx="50" cy="62" rx="32" ry="28" fill="#fff" stroke="#f0cfdc" stroke-width="2"/>` + face([39, 61], 59, { my: 69 }),
    bear: () => `<circle cx="25" cy="34" r="12" fill="#c98f63"/><circle cx="75" cy="34" r="12" fill="#c98f63"/><circle cx="25" cy="34" r="6" fill="#efc3a0"/><circle cx="75" cy="34" r="6" fill="#efc3a0"/><ellipse cx="50" cy="60" rx="34" ry="30" fill="#c98f63"/><ellipse cx="50" cy="70" rx="15" ry="11" fill="#f1d0b4"/><ellipse cx="50" cy="65" rx="4.5" ry="3.4" fill="#3a2a22"/>` + face([37, 63], 55, { my: 70, cy: 66 }),
    penguin: () => `<ellipse cx="50" cy="56" rx="36" ry="34" fill="#34406a"/><path d="M50 40c-9-8-26-6-26 12 0 14 11 26 26 26s26-12 26-26c0-18-17-20-26-12z" fill="#fff"/><path d="M45 64h10l-5 6z" fill="#ffa53b" stroke="#e5862a" stroke-width="1.4" stroke-linejoin="round"/>` + face([39, 61], 56, { my: 74, cy: 64 }),
    dog: () => `<path d="M20 46 L24 14 L46 28Z" fill="#e8954a" stroke="#cf7c35" stroke-width="2" stroke-linejoin="round"/><path d="M80 46 L76 14 L54 28Z" fill="#e8954a" stroke="#cf7c35" stroke-width="2" stroke-linejoin="round"/><path d="M26 36 L27 22 L38 29Z" fill="#fff1e0"/><path d="M74 36 L73 22 L62 29Z" fill="#fff1e0"/><ellipse cx="50" cy="58" rx="34" ry="30" fill="#f2a65a" stroke="#cf7c35" stroke-width="2"/><path d="M22 64c4 14 16 22 28 22s24-8 28-22c-8 6-18 4-28 4s-20 2-28-4z" fill="#fff4e6"/><ellipse cx="50" cy="64" rx="5" ry="3.6" fill="#2b2233"/><ellipse cx="35" cy="46" rx="4" ry="2.4" fill="#fff4e6"/><ellipse cx="65" cy="46" rx="4" ry="2.4" fill="#fff4e6"/>` + face([37, 63], 54, { my: 70, cy: 64 }),
    frog: () => `<circle cx="31" cy="36" r="14" fill="#7ccf6a" stroke="#58a94a" stroke-width="2"/><circle cx="69" cy="36" r="14" fill="#7ccf6a" stroke="#58a94a" stroke-width="2"/><ellipse cx="50" cy="62" rx="38" ry="26" fill="#7ccf6a" stroke="#58a94a" stroke-width="2"/><circle cx="31" cy="36" r="8.5" fill="#fff"/><circle cx="69" cy="36" r="8.5" fill="#fff"/>` + face([31, 69], 37, { my: 66, cy: 60, er: 4.6 }),
    hamster: () => `<circle cx="27" cy="32" r="9" fill="#f0b77a"/><circle cx="73" cy="32" r="9" fill="#f0b77a"/><circle cx="27" cy="32" r="4.5" fill="#ffc9b0"/><circle cx="73" cy="32" r="4.5" fill="#ffc9b0"/><ellipse cx="50" cy="60" rx="36" ry="31" fill="#f0b77a"/><path d="M18 64c2 16 16 25 32 25s30-9 32-25c-6 7-14 8-20 6-4 6-20 6-24 0-6 2-14 1-20-6z" fill="#fff7ee"/><ellipse cx="50" cy="63" rx="3.6" ry="2.8" fill="#d77a6a"/>` + face([37, 63], 55, { my: 69, cy: 63 }),
  };
  function charaSVG(k, a, col) { if (!CHARA[k]) return ''; const ac = a === undefined ? curAcc() : a; return `<svg viewBox="0 0 100 100" aria-hidden="true">${CHARA[k]()}${accSVG(ac, k, col || cssVar('--accent'))}</svg>`; }
  const buddyEl = $('buddy'), buddyBubble = $('buddyBubble'), lpBuddy = $('lpBuddy');
  const BUDDY_LINES = {
    idle: ['いっしょに録ろう！', '今日も練習えらい！', 'ボタンを押してね', 'いい音きかせて〜', 'ロングトーンする？'],
    rec: ['きいてるよ…', 'いい感じ！', 'その調子〜'],
    stop: ['おつかれさま！', 'いい録音だね', '聞きなおしてみよ'],
    ok: ['やったね！', 'できた〜！', 'ばっちり！'],
    tap: ['なあに？', 'えへへ', 'がんばってるね', '音楽たのしいね', 'つぎは何録る？']
  };
  let bubbleTimer = 0;
  function buddySay(text, ms = 2600) {
    if (!buddyEl || buddyEl.classList.contains('hidden')) return;
    buddyBubble.textContent = text; buddyBubble.classList.add('show');
    clearTimeout(bubbleTimer); bubbleTimer = setTimeout(() => buddyBubble.classList.remove('show'), ms);
  }
  const pickLine = (k) => BUDDY_LINES[k][Math.floor(Math.random() * BUDDY_LINES[k].length)];
  function greetLine() {
    const h = new Date().getHours();
    let st = 0; try { st = streak(); } catch (_) {}
    try { const se = curSeason(); if (se && Math.random() < .5) return se.greet; } catch (_) {}
    if (st >= 2) return `${st}日連続中！今日もいこ〜`;
    if (h >= 5 && h < 10) return 'おはよう！朝練えらい☀️';
    if (h >= 22 || h < 4) return '夜おそくまでおつかれさま🌙';
    return pickLine('idle');
  }
  function buddyCheer() {
    if (!buddyEl || buddyEl.classList.contains('hidden')) return;
    buddyEl.classList.remove('happy'); void buddyEl.offsetWidth; buddyEl.classList.add('happy');
    setTimeout(() => buddyEl.classList.remove('happy'), 900);
    buddySay(pickLine('ok'), 1800);
  }
  function renderBuddy() {
    const k = (typeof look !== 'undefined' && look.chara) || 'none', svg = charaSVG(k);
    [buddyEl, lpBuddy].forEach(el => { if (!el) return; el.innerHTML = svg; el.classList.toggle('hidden', !svg); });
    if (!svg) buddyBubble.classList.remove('show');
    document.querySelectorAll('#charaGrid button[data-chara]').forEach(b => { const c = b.querySelector('.chara'); if (c) c.innerHTML = charaSVG(b.dataset.chara); });
    if (typeof renderAccGrid === 'function') try { renderAccGrid(); renderMy(); } catch (_) {}
  }
  buddyEl.addEventListener('click', () => {
    buddyEl.classList.remove('happy'); void buddyEl.offsetWidth; buddyEl.classList.add('happy');
    setTimeout(() => buddyEl.classList.remove('happy'), 900);
    buddySay(pickLine(isRecording() ? 'rec' : 'tap')); vibrate(10);
  });
  // 録音の開始・停止に合わせてキャラの様子を変える
  new MutationObserver(() => {
    const on = recBtn.classList.contains('recording');
    if (on === buddyEl.classList.contains('rec')) return;
    buddyEl.classList.toggle('rec', on);
    buddySay(pickLine(on ? 'rec' : 'stop'));
  }).observe(recBtn, { attributes: true, attributeFilter: ['class'] });
  setTimeout(() => buddySay(greetLine(), 3200), 900);

  // ========== 🔥 続けたくなるしくみ（連続記録・ポイント・バッジ・アクセサリー） ==========
  const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const PROG_DEF = { days: {}, pts: 0, badges: {}, seasons: {}, recs: 0, saves: 0, stories: 0, acc: 'none', id: '' };
  function progLoad() {
    let o = {}; try { o = JSON.parse(loadPref('prog', '{}')) || {}; } catch (_) {}
    const p = Object.assign({}, PROG_DEF, o);
    if (typeof p.days !== 'object' || !p.days) p.days = {};
    if (typeof p.badges !== 'object' || !p.badges) p.badges = {};
    if (typeof p.seasons !== 'object' || !p.seasons) p.seasons = {};
    if (!/^[a-z0-9]{8,16}$/.test(p.id || '')) p.id = Math.random().toString(36).slice(2, 12).padEnd(10, '0');
    ['pts', 'recs', 'saves', 'stories'].forEach(k => { p[k] = Math.max(0, +p[k] || 0); });
    return p;
  }
  let prog = progLoad();
  const progSave = () => savePref('prog', JSON.stringify(prog));
  const LV_PTS = [0, 50, 120, 220, 350, 520, 750, 1000, 1300, 1700, 2200, 2800];
  const levelOf = (p) => { let l = 1; for (let i = 0; i < LV_PTS.length; i++) if (p >= LV_PTS[i]) l = i + 1; return l; };
  function streak() {
    let n = 0; const d = new Date();
    if (!prog.days[dayKey(d)]) d.setDate(d.getDate() - 1);
    while (prog.days[dayKey(d)]) { n++; d.setDate(d.getDate() - 1); }
    return n;
  }
  const BADGES = [
    ['first', '🎙', 'はじめの一歩', '1回録音する'], ['streak3', '🔥', '3日連続', '3日続けて録音'],
    ['streak7', '🌟', '1週間連続', '7日続けて録音'], ['streak30', '👑', '30日連続', '30日続けて録音'],
    ['rec10', '🎵', '10回録音', '録音を10回'], ['rec50', '🎼', '50回録音', '録音を50回'],
    ['save10', '💾', 'コレクター', '10回保存'], ['lt80', '🎯', 'ロングトーン名人', '採点で80点以上'],
    ['lt95', '💯', 'ほぼ完璧', '採点で95点以上'], ['story', '📸', 'ストーリーデビュー', 'ストーリー画像を作る'],
    ['night', '🌙', '夜ふかし練習', '22時〜4時に録音'], ['morning', '🌅', '朝練', '5時〜8時に録音'],
    ['kisekae', '🎀', 'おしゃれさん', '着せ替えを変える'], ['lv5', '⭐', 'レベル5', 'レベル5になる'],
    ['lv10', '🏆', 'レベル10', 'レベル10になる'], ['sticker', '💖', 'デコ上手', 'スタンプ付きで保存'],
    ['season', '🍂', '季節をたのしむ', '季節限定を手に入れる'], ['friend', '👫', 'なかまができた', 'なかまのカードを登録']
  ];
  const ACCS = [['none', 'なし', 1], ['ribbon', 'リボン', 2], ['headphones', 'ヘッドホン', 3], ['flower', 'お花', 4],
    ['glasses', 'サングラス', 5], ['crown', '王冠', 6], ['star', '星のピン', 7], ['beret', 'ベレー帽', 8],
    ['witch', 'まじょの帽子', 's:halloween'], ['santa', 'サンタぼうし', 's:xmas'], ['gradcap', '卒業ぼうし', 's:spring'], ['straw', 'むぎわらぼうし', 's:summer']];
  const accOk = (a) => typeof a[2] === 'number' ? levelOf(prog.pts) >= a[2] : !!prog.seasons[a[2].slice(2)];
  // お知らせは重ならないよう順番に出す
  const noteQ = []; let noteBusy = false;
  function notify(msg) {
    noteQ.push(msg); if (noteBusy) return;
    const next = () => { const m = noteQ.shift(); if (!m) { noteBusy = false; return; } noteBusy = true; toast(m, 'ok'); setTimeout(next, 2400); };
    setTimeout(next, 1400);
  }
  function award(pts) {
    const before = levelOf(prog.pts); prog.pts += pts; progSave();
    const after = levelOf(prog.pts);
    if (after > before) {
      notify(`🎉 レベル${after}になった！`);
      const a = ACCS.find(x => x[2] === after); if (a) notify(`🎁 アクセサリー「${a[1]}」が使えるよ（きせかえ）`);
      if (after >= 5) unlock('lv5'); if (after >= 10) unlock('lv10');
    }
    renderMy();
  }
  function unlock(id) {
    if (prog.badges[id]) return;
    prog.badges[id] = Date.now(); progSave();
    const b = BADGES.find(x => x[0] === id); if (b) notify(`🏅 バッジ獲得：${b[1]} ${b[2]}`);
    renderMy();
  }
  function onRecorded() {
    const k = dayKey(), first = !prog.days[k];
    prog.days[k] = (prog.days[k] || 0) + 1; prog.recs++; progSave();
    award(10 + (first ? 20 : 0));
    unlock('first');
    const s = streak();
    if (s >= 3) unlock('streak3'); if (s >= 7) unlock('streak7'); if (s >= 30) unlock('streak30');
    if (prog.recs >= 10) unlock('rec10'); if (prog.recs >= 50) unlock('rec50');
    const h = new Date().getHours(); if (h >= 22 || h < 4) unlock('night'); if (h >= 5 && h < 8) unlock('morning');
    if (first && s >= 2) setTimeout(() => buddySay(`${s}日連続だね！すごい！`, 3200), 2600);
    else if (first) setTimeout(() => buddySay('今日のスタンプゲット！', 3000), 2600);
  }
  function onSaved(withSticker) {
    prog.saves++; progSave(); award(5);
    if (prog.saves >= 10) unlock('save10'); if (withSticker) unlock('sticker');
  }

  // アクセサリー（キャラの上に重ねる）
  const EYE = { cat: [39, 61, 55], rabbit: [39, 61, 59], bear: [37, 63, 55], penguin: [39, 61, 56], dog: [37, 63, 54], frog: [31, 69, 37], hamster: [37, 63, 55] };
  function accSVG(a, k, col) {
    const [l, r, ey] = EYE[k] || [39, 61, 55];
    switch (a) {
      case 'ribbon': return `<g transform="translate(70 30) rotate(18)"><path d="M0 0 L-13 -8 L-13 8Z" fill="#ff5c8a" stroke="#d93a6a" stroke-width="1.5" stroke-linejoin="round"/><path d="M0 0 L13 -8 L13 8Z" fill="#ff5c8a" stroke="#d93a6a" stroke-width="1.5" stroke-linejoin="round"/><circle r="3.6" fill="#ff8fb1" stroke="#d93a6a" stroke-width="1.5"/></g>`;
      case 'headphones': return `<path d="M16 ${ey + 4} A34 34 0 0 1 84 ${ey + 4}" stroke="#2b2233" stroke-width="5" fill="none" stroke-linecap="round"/><rect x="9" y="${ey - 4}" width="13" height="20" rx="6" fill="${col}" stroke="#2b2233" stroke-width="2"/><rect x="78" y="${ey - 4}" width="13" height="20" rx="6" fill="${col}" stroke="#2b2233" stroke-width="2"/>`;
      case 'flower': return `<g transform="translate(29 31)"><g fill="#ffb3cf" stroke="#ff7fae" stroke-width="1">${[0, 72, 144, 216, 288].map(d => `<circle cx="${(6 * Math.cos(d * Math.PI / 180)).toFixed(1)}" cy="${(6 * Math.sin(d * Math.PI / 180)).toFixed(1)}" r="5"/>`).join('')}</g><circle r="3.6" fill="#ffd84a"/></g>`;
      case 'glasses': return `<g fill="#1f1b2a" fill-opacity=".9" stroke="#1f1b2a" stroke-width="1.6"><rect x="${l - 9}" y="${ey - 6}" width="18" height="12" rx="5"/><rect x="${r - 9}" y="${ey - 6}" width="18" height="12" rx="5"/></g><path d="M${l + 9} ${ey - 2} h${r - l - 18}" stroke="#1f1b2a" stroke-width="2"/><path d="M${l - 5} ${ey - 3} l4 -1.5" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".8"/><path d="M${r - 5} ${ey - 3} l4 -1.5" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".8"/>`;
      case 'crown': return `<path d="M35 ${k === 'frog' ? 26 : 30} L37 14 L44 22 L50 9 L56 22 L63 14 L65 ${k === 'frog' ? 26 : 30}Z" fill="#ffcf3f" stroke="#e0a400" stroke-width="2" stroke-linejoin="round"/><circle cx="50" cy="${k === 'frog' ? 21 : 24}" r="2.6" fill="#ff5c8a"/>`;
      case 'star': return `<path d="M70 21l2.6 6.4 6.9.5-5.3 4.4 1.7 6.7-5.9-3.7-5.9 3.7 1.7-6.7-5.3-4.4 6.9-.5z" fill="#ffd84a" stroke="#e6a800" stroke-width="1.5" stroke-linejoin="round"/>`;
      case 'witch': return `<path d="M27 31 Q40 28 47 4 Q52 -4 60 2 Q54 4 56 12 L70 31Z" fill="#3a2a5c" stroke="#22163a" stroke-width="1.8" stroke-linejoin="round"/><path d="M33 27 L66 27 L68 31 L31 31Z" fill="#ff8a1f"/><ellipse cx="50" cy="32" rx="31" ry="5.5" fill="#3a2a5c" stroke="#22163a" stroke-width="1.8"/>`;
      case 'santa': return `<path d="M27 30 Q46 -2 72 18 L80 24" fill="none" stroke="none"/><path d="M28 31 Q44 0 70 14 Q76 18 74 28 L72 31Z" fill="#e23b4a" stroke="#b8202f" stroke-width="1.6" stroke-linejoin="round"/><rect x="24" y="26" width="52" height="9" rx="4.5" fill="#fff" stroke="#e8e0e0" stroke-width="1.2"/><circle cx="75" cy="29" r="5" fill="#fff" stroke="#e8e0e0" stroke-width="1.2"/>`;
      case 'gradcap': return `<path d="M30 22 Q50 30 70 22 L70 30 Q50 38 30 30Z" fill="#2b2b36"/><path d="M18 18 L50 6 L82 18 L50 30Z" fill="#2b2b36" stroke="#16161e" stroke-width="1.4" stroke-linejoin="round"/><path d="M50 18 L76 22 L76 34" stroke="#ffcf3f" stroke-width="2" fill="none" stroke-linecap="round"/><circle cx="76" cy="36" r="2.6" fill="#ffcf3f"/>`;
      case 'straw': return `<ellipse cx="50" cy="30" rx="36" ry="8" fill="#f3d27a" stroke="#d4a944" stroke-width="1.6"/><path d="M33 29 Q34 12 50 12 Q66 12 67 29Z" fill="#f6dc8e" stroke="#d4a944" stroke-width="1.6"/><path d="M33.5 24 Q50 28 66.5 24 L67 28.5 Q50 32 33 28.5Z" fill="#e23b4a"/>`;
      case 'beret': return `<g transform="rotate(-12 46 26)"><ellipse cx="46" cy="26" rx="25" ry="9.5" fill="${col}" stroke="#2b2233" stroke-width="1.6" stroke-opacity=".5"/><path d="M46 16.5v-4" stroke="#2b2233" stroke-width="3" stroke-linecap="round"/></g>`;
      default: return '';
    }
  }
  function curAcc() { try { return prog.acc || 'none'; } catch (_) { return 'none'; } }

  // 録音画面の「きょうの記録」バーと、記録シート
  const myBar = $('myBar'), mySheet = $('mySheet');
  function renderMy() {
    const s = streak(), lv = levelOf(prog.pts);
    $('mbStreak').textContent = s; $('mbLv').textContent = lv; $('mbPts').textContent = prog.pts;
    myBar.classList.toggle('hot', s >= 3);
    const wk = $('mbWeek'); wk.innerHTML = '';
    for (let i = 6; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); const e = document.createElement('i'); if (prog.days[dayKey(d)]) e.className = 'on'; if (i === 0) e.classList.add('today'); wk.appendChild(e); }
    if (mySheet.classList.contains('hidden')) return;
    const next = LV_PTS[lv] || null, base = LV_PTS[lv - 1];
    $('myLv').textContent = `Lv.${lv}`;
    $('myLvBar').style.width = next ? `${Math.round((prog.pts - base) / (next - base) * 100)}%` : '100%';
    $('myLvNext').textContent = next ? `次のレベルまで あと ${next - prog.pts}♪` : '最高レベル！';
    $('myStats').innerHTML = `<div><b>${s}</b>日連続</div><div><b>${Object.keys(prog.days).length}</b>日練習</div><div><b>${prog.recs}</b>回録音</div><div><b>${prog.pts}</b>♪</div>`;
    $('myChara').innerHTML = charaSVG((typeof look !== 'undefined' && look.chara !== 'none') ? look.chara : 'cat');
    // カレンダー（今月）
    const now = new Date(), y = now.getFullYear(), m = now.getMonth(), first = new Date(y, m, 1).getDay(), days = new Date(y, m + 1, 0).getDate();
    $('myMonth').textContent = `${y}年${m + 1}月`;
    let h = '日月火水木金土'.split('').map(w => `<span class="w">${w}</span>`).join('');
    for (let i = 0; i < first; i++) h += '<span></span>';
    for (let d = 1; d <= days; d++) {
      const k = dayKey(new Date(y, m, d)), c = prog.days[k];
      h += `<span class="d${c ? ' on' : ''}${d === now.getDate() ? ' today' : ''}">${c ? '<em>♪</em>' : ''}<small>${d}</small></span>`;
    }
    $('myCal').innerHTML = h;
    $('myBadges').innerHTML = BADGES.map(([id, ic, nm, how]) => `<div class="bdg${prog.badges[id] ? ' got' : ''}"><span>${prog.badges[id] ? ic : '🔒'}</span><b>${nm}</b><small>${how}</small></div>`).join('');
  }
  myBar.addEventListener('click', () => { openSheet(mySheet); renderMy(); renderFriends(); });
  mySheet.querySelectorAll('[data-close]').forEach(x => x.addEventListener('click', () => closeSheet(mySheet)));
  // アクセサリー選び（きせかえタブ）
  function renderAccGrid() {
    const lv = levelOf(prog.pts), k = (typeof look !== 'undefined' && look.chara !== 'none') ? look.chara : 'cat';
    $('accGrid').innerHTML = ACCS.map(([id, nm, need]) => {
      const ok = accOk([id, nm, need]);
      return `<button data-acc="${id}" class="${prog.acc === id ? 'on' : ''}${ok ? '' : ' locked'}"${ok ? '' : ' aria-disabled="true"'}><span class="chara">${id === 'none' ? '<span class="ico">🚫</span>' : charaSVG(k, id)}</span>${ok ? nm : (typeof need === 'number' ? `🔒 Lv.${need}` : '🔒 季節限定')}</button>`;
    }).join('');
    $('accGrid').querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      const a = ACCS.find(x => x[0] === b.dataset.acc);
      if (!accOk(a)) { toast(typeof a[2] === 'number' ? `レベル${a[2]}で使えるようになります` : 'その季節に「季節限定」から手に入れられます'); return; }
      prog.acc = a[0]; progSave(); renderBuddy(); renderAccGrid(); vibrate(8);
    }));
  }

  // 📸 ストーリー画像（縦長 1080×1920）
  let curSticker = '';
  document.querySelectorAll('#stickerRow button').forEach(b => b.addEventListener('click', () => {
    curSticker = curSticker === b.dataset.stk ? '' : b.dataset.stk;
    document.querySelectorAll('#stickerRow button').forEach(x => x.classList.toggle('on', x.dataset.stk === curSticker && curSticker !== ''));
    vibrate(8);
  }));
  function loadImg(src) { return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; }); }
  function wrapText(g, text, maxW) {
    const out = []; let line = '';
    for (const ch of text) { if (g.measureText(line + ch).width > maxW && line) { out.push(line); line = ch; } else line += ch; }
    if (line) out.push(line); return out.slice(0, 2);
  }
  async function makeStory() {
    const W = 1080, H = 1920, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'), font = getComputedStyle(document.body).fontFamily;
    const acc = cssVar('--accent'), acc2 = cssVar('--accent-2'), text = '#2a2438', muted = '#8a84a0';
    const bgG = g.createLinearGradient(0, 0, W, H); bgG.addColorStop(0, acc); bgG.addColorStop(1, acc2);
    g.fillStyle = bgG; g.fillRect(0, 0, W, H);
    // 模様
    const pat = patURL(look.pat === 'none' ? 'star' : look.pat, '#ffffff');
    try { const pimg = await loadImg(pat.slice(5, -2)); const pp = g.createPattern(pimg, 'repeat'); g.save(); g.globalAlpha = .9; g.scale(2.2, 2.2); g.fillStyle = pp; g.fillRect(0, 0, W, H); g.restore(); } catch (_) {}
    g.globalAlpha = .16; g.fillStyle = '#fff';
    [[170, 250, 230], [960, 430, 170], [900, 1700, 280], [100, 1560, 130]].forEach(([x, y, r]) => { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); });
    g.globalAlpha = 1;
    // カード
    const cx = 80, cy = 330, cw = 920, ch = 1150;
    g.save(); g.shadowColor = 'rgba(30,20,80,.25)'; g.shadowBlur = 60; g.shadowOffsetY = 20; g.fillStyle = 'rgba(255,255,255,.96)'; rr(g, cx, cy, cw, ch, 70); g.restore();
    // 上の文字
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = `800 64px ${font}`;
    g.fillText(look.title || 'Hibiki', W / 2, 200);
    g.font = `600 34px ${font}`; g.globalAlpha = .9; g.fillText(look.tag || '録る・整える・磨く', W / 2, 256); g.globalAlpha = 1;
    // 日付・タイトル
    const d = new Date();
    g.textAlign = 'left'; g.fillStyle = muted; g.font = `700 36px ${font}`;
    g.fillText(`${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}  ・  ${fmtTime(selEnd - selStart)}`, cx + 70, cy + 110);
    g.fillStyle = text; g.font = `800 72px ${font}`;
    const title = (curSticker ? curSticker + ' ' : '') + (sanitize(nameInput.value).replace(/^(\[[^\]]+\])+/, '') || '今日の録音');
    wrapText(g, title, cw - 140).forEach((ln, i) => g.fillText(ln, cx + 70, cy + 210 + i * 88));
    // 波形
    const { data } = selectedMono();
    const wst = look.wave, { bw, stride } = waveGeo(wst, 3), wx = cx + 70, ww = cw - 140, n = Math.floor(ww / stride);
    const amps = new Array(n).fill(0), per = Math.max(1, Math.floor(data.length / n));
    let mx = 1e-6;
    for (let i = 0; i < n; i++) { let m = 0; for (let j = i * per; j < Math.min(data.length, (i + 1) * per); j += 4) { const v = Math.abs(data[j]); if (v > m) m = v; } amps[i] = m; if (m > mx) mx = m; }
    for (let i = 0; i < n; i++) amps[i] /= mx;
    const wg = g.createLinearGradient(wx, 0, wx + ww, 0); wg.addColorStop(0, acc); wg.addColorStop(1, acc2);
    g.fillStyle = wg; renderWave(g, amps, (i) => wx + i * stride, bw, cy + 600, 190, wst, 3);
    // 連続記録とレベル
    const s = streak(), lv = levelOf(prog.pts);
    const chip = (x, y, label) => { g.font = `800 40px ${font}`; const tw = g.measureText(label).width + 64; g.fillStyle = acc; g.globalAlpha = .12; rr(g, x, y, tw, 84, 42); g.globalAlpha = 1; g.fillStyle = acc; g.fillText(label, x + 32, y + 56); return tw; };
    let x = cx + 70; x += chip(x, cy + 880, s ? `🔥 ${s}日連続` : '🎵 練習中') + 20; chip(x, cy + 880, `⭐ Lv.${lv}`);
    // キャラ
    const k = look.chara !== 'none' ? look.chara : null;
    if (k) {
      const svg = charaSVG(k, undefined, acc).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" ').replace(/class="m-open"/, 'opacity="0" class="m-open"');
      try { const im = await loadImg('data:image/svg+xml,' + encodeURIComponent(svg)); g.drawImage(im, cx + cw - 400, cy + ch - 330, 380, 380); } catch (_) {}
    }
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = `700 36px ${font}`;
    g.fillText('🎶 きょうも練習した！', W / 2, 1640);
    g.font = `600 28px ${font}`; g.globalAlpha = .85; g.fillText(`${look.title || 'Hibiki'} で録音`, W / 2, 1700); g.globalAlpha = 1;
    return c;
  }
  const storySheet = $('storySheet'); let storyBlob = null;
  $('storyBtn').addEventListener('click', async () => {
    if (!audioBuffer) { toast('先に録音してください', 'err'); return; }
    $('storyBtn').disabled = true;
    try {
      const c = await makeStory();
      storyBlob = await new Promise(r => c.toBlob(r, 'image/png'));
      $('storyImg').src = URL.createObjectURL(storyBlob);
      openSheet(storySheet);
      prog.stories++; progSave(); unlock('story'); award(5);
    } catch (e) { toast('画像を作れませんでした', 'err'); }
    $('storyBtn').disabled = false;
  });
  storySheet.querySelectorAll('[data-close]').forEach(x => x.addEventListener('click', () => closeSheet(storySheet)));
  $('storyShare').addEventListener('click', async () => {
    if (!storyBlob) return;
    const f = new File([storyBlob], 'hibiki_story.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f] }); } catch (_) {} }
    else downloadBlob(storyBlob, 'hibiki_story.png');
  });
  $('storySave').addEventListener('click', () => { if (storyBlob) downloadBlob(storyBlob, `hibiki_${dayKey()}.png`); });

  // ========== 🎃 季節限定 ==========
  const SEASONS = [
    { id: 'halloween', name: 'ハロウィン', icon: '🎃', from: 1001, to: 1107, bg: 'linear-gradient(135deg,#ff8a1f,#ff5ca8,#a45cff)', look: { skin: 'halloween', pat: 'bat', btn: 'star', wave: 'dot', card: 'glass', recc: 'theme' }, acc: 'witch', accName: 'まじょの帽子', greet: 'トリック・オア・トリート🎃' },
    { id: 'xmas', name: 'クリスマス', icon: '🎄', from: 1201, to: 1231, bg: 'linear-gradient(135deg,#d93445,#ef6b5b,#2e9e5b)', look: { skin: 'xmas', pat: 'snow', btn: 'star', wave: 'candy', card: 'pop', recc: 'theme' }, acc: 'santa', accName: 'サンタぼうし', greet: 'メリークリスマス🎄' },
    { id: 'spring', name: '卒業・春', icon: '🌸', from: 301, to: 430, bg: 'linear-gradient(135deg,#e8618c,#f7b3c8)', look: { skin: 'spring', pat: 'petal', btn: 'flower', wave: 'candy', card: 'solid', recc: 'theme' }, acc: 'gradcap', accName: '卒業ぼうし', greet: '春だね🌸 新しい曲やろ！' },
    { id: 'summer', name: 'なつ', icon: '🌻', from: 701, to: 831, bg: 'linear-gradient(135deg,#00a6d6,#3ccbd0,#ffc23d)', look: { skin: 'summer', pat: 'wave', btn: 'circle', wave: 'line', card: 'pop', recc: 'theme' }, acc: 'straw', accName: 'むぎわらぼうし', greet: '夏コン近い？がんばろ🌻' }
  ];
  const mdNow = () => { const d = new Date(); return (d.getMonth() + 1) * 100 + d.getDate(); };
  const inSeason = (se) => { const m = mdNow(); return m >= se.from && m <= se.to; };
  const curSeason = () => SEASONS.find(inSeason) || null;
  function renderSeasons() {
    $('seasonGrid').innerHTML = SEASONS.map(se => {
      const now = inSeason(se), got = !!prog.seasons[se.id];
      const st = got ? (now ? '手に入れた！タップで着る' : 'タップで着る') : now ? 'タップで手に入れる' : `🔒 ${Math.floor(se.from / 100)}月に登場`;
      return `<button data-season="${se.id}" class="${now ? 'now' : ''}${!now && !got ? ' locked' : ''}" style="background:${se.bg}"><span class="si">${se.icon}</span><b>${se.name}</b><small>${st}</small></button>`;
    }).join('');
    $('seasonGrid').querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      const se = SEASONS.find(x => x.id === b.dataset.season);
      if (!inSeason(se) && !prog.seasons[se.id]) { toast(`${Math.floor(se.from / 100)}月になったら手に入るよ`); return; }
      if (!prog.seasons[se.id]) {
        prog.seasons[se.id] = Date.now(); progSave();
        notify(`🎁 季節限定「${se.accName}」も手に入れたよ`); unlock('season');
      }
      prog.acc = se.acc; progSave();
      setLook(se.look); renderSeasons();
      toast(`${se.icon} ${se.name}の着せ替えにしました`, 'ok');
    }));
  }
  // 季節のお知らせ（きせかえタブの上）
  (function seasonBanner() {
    const se = curSeason(); if (!se) return;
    const b = document.createElement('button');
    b.className = 'season-banner'; b.style.background = se.bg; b.setAttribute('data-tab', 'rec');
    b.innerHTML = `<span class="si">${se.icon}</span><span>今だけの「${se.name}」着せ替えが来てるよ！<small>きせかえタブで手に入れよう →</small></span>`;
    b.addEventListener('click', () => { showTab('look'); requestAnimationFrame(() => $('seasonCard').scrollIntoView({ block: 'start', behavior: 'smooth' })); });
    myBar.insertAdjacentElement('afterend', b);
    b.classList.toggle('on', myBar.classList.contains('on'));
    tabPanels.push(b);
  })();

  // ========== 👫 なかま（カードを送り合う） ==========
  const nickIn = $('nickIn');
  nickIn.value = loadPref('nick', '');
  nickIn.addEventListener('input', () => { savePref('nick', nickIn.value.slice(0, 12)); renderFriends(); });
  function weekStart(d = new Date()) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
  const weekKey = () => dayKey(weekStart());
  function weekDays() { const s = weekStart(); let n = 0; for (let i = 0; i < 7; i++) { const d = new Date(s); d.setDate(s.getDate() + i); if (prog.days[dayKey(d)]) n++; } return n; }
  const b64e = (o) => btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const b64d = (t) => { let b = t.replace(/-/g, '+').replace(/_/g, '/'); while (b.length % 4) b += '='; return JSON.parse(decodeURIComponent(escape(atob(b)))); };
  function myCard() {
    return { i: prog.id, n: (loadPref('nick', '') || 'なまえなし').slice(0, 12), c: look.chara, a: prog.acc, w: weekDays(), st: streak(), lv: levelOf(prog.pts), wk: weekKey(), d: dayKey() };
  }
  const myCode = () => 'HBF1.' + b64e(myCard());
  function cleanCard(o) {
    if (!o || typeof o !== 'object' || !/^[a-z0-9]{8,16}$/.test(o.i || '')) return null;
    const num = (v, mx) => Math.max(0, Math.min(mx, Math.floor(+v || 0)));
    const date = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '';
    return { i: o.i, n: String(o.n || 'なかま').slice(0, 12), c: LOOK_OK.chara.includes(o.c) ? o.c : 'cat', a: ACCS.some(x => x[0] === o.a) ? o.a : 'none',
      w: num(o.w, 7), st: num(o.st, 9999), lv: num(o.lv, 99), wk: date(o.wk), d: date(o.d) };
  }
  function friendsLoad() { try { const f = JSON.parse(loadPref('friends', '{}')); return f && typeof f === 'object' ? f : {}; } catch (_) { return {}; } }
  let friends = friendsLoad();
  const friendsSave = () => savePref('friends', JSON.stringify(friends));
  function renderFriends() {
    const wk = weekKey(), me = Object.assign(myCard(), { me: true });
    const rows = [me].concat(Object.values(friends).map(cleanCard).filter(Boolean));
    const score = (r) => r.wk === wk ? r.w : 0;
    rows.sort((a, b) => score(b) - score(a) || b.st - a.st || b.lv - a.lv);
    const medal = ['🥇', '🥈', '🥉'];
    $('frList').innerHTML = rows.map((r, i) => {
      const old = !r.me && r.wk !== wk;
      return `<div class="fr-row${r.me ? ' me' : ''}"><span class="rk">${medal[i] || i + 1}</span><span class="fc">${charaSVG(r.c === 'none' ? 'cat' : r.c, r.a)}</span>` +
        `<span class="fm"><b>${escHtml(r.n)}${r.me ? '（わたし）' : ''}</b><small>🔥${r.st}日連続 ・ Lv.${r.lv}${old ? ` ・ ${escHtml(r.d.slice(5).replace('-', '/'))}の記録` : ''}</small></span>` +
        `<span class="fw">${old ? '–' : r.w}<small>日/週</small></span>${r.me ? '' : `<button class="fx" data-del="${escHtml(r.i)}" aria-label="削除">✕</button>`}</div>`;
    }).join('');
    $('frList').querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => {
      const f = friends[b.dataset.del]; if (!f || !confirm(`「${cleanCard(f)?.n || 'なかま'}」をはずしますか？`)) return;
      delete friends[b.dataset.del]; friendsSave(); renderFriends();
    }));
  }
  $('cardCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(myCode()); toast('カードをコピーしました', 'ok'); } catch (_) { toast('コピーできませんでした', 'err'); }
  });
  $('cardSend').addEventListener('click', async () => {
    const text = `${loadPref('nick', '') || 'わたし'}の練習カード🎵（今週${weekDays()}日・🔥${streak()}日連続）\nHibikiの「わたしの記録」に貼ってね：\n${myCode()}`;
    if (navigator.share) { try { await navigator.share({ text }); } catch (_) {} }
    else { try { await navigator.clipboard.writeText(text); toast('カードをコピーしました（LINEなどに貼ってね）', 'ok'); } catch (_) {} }
  });
  $('friendAdd').addEventListener('click', () => {
    const m = String($('friendIn').value || '').match(/HBF1\.([A-Za-z0-9_-]+)/);
    let c = null; try { c = m && cleanCard(b64d(m[1])); } catch (_) {}
    if (!c) { toast('カードが読めませんでした', 'err'); return; }
    if (c.i === prog.id) { toast('それは自分のカードだよ', 'err'); return; }
    const isNew = !friends[c.i]; friends[c.i] = c; friendsSave(); $('friendIn').value = '';
    renderFriends(); unlock('friend'); toast(`${c.n} を${isNew ? 'なかまに追加' : '更新'}しました`, 'ok');
  });

  // ========== 💾 記録・着せ替えもバックアップに ==========
  async function backupData(items) {
    let growth = []; try { growth = JSON.parse(localStorage.getItem('hibiki.growth') || '[]'); } catch (_) {}
    const stickers = {}; (items || []).forEach(it => { if (it.sticker) stickers[it.name] = it.sticker; });
    const data = { app: 'hibiki', v: 1, at: Date.now(), prog, look, growth, friends, nick: loadPref('nick', ''), stickers };
    return new Blob([JSON.stringify(data)], { type: 'application/json' });
  }
  async function restoreData(blob) {
    let d; try { d = JSON.parse(await blob.text()); } catch (_) { return {}; }
    if (!d || d.app !== 'hibiki') return {};
    const ip = d.prog || {}, isDay = (k) => /^\d{4}-\d{2}-\d{2}$/.test(k);
    if (ip.days && typeof ip.days === 'object') for (const k of Object.keys(ip.days)) if (isDay(k)) prog.days[k] = Math.max(prog.days[k] || 0, Math.min(999, +ip.days[k] || 1));
    for (const key of ['badges', 'seasons']) if (ip[key] && typeof ip[key] === 'object') for (const k of Object.keys(ip[key])) {
      if ((key === 'badges' && BADGES.some(b => b[0] === k)) || (key === 'seasons' && SEASONS.some(x => x.id === k))) prog[key][k] = prog[key][k] || +ip[key][k] || Date.now();
    }
    for (const k of ['pts', 'recs', 'saves', 'stories']) prog[k] = Math.max(prog[k], Math.min(1e7, Math.floor(+ip[k] || 0)));
    if (/^[a-z0-9]{8,16}$/.test(ip.id || '')) prog.id = ip.id;
    if (prog.acc === 'none' && ACCS.some(a => a[0] === ip.acc)) prog.acc = ip.acc;
    progSave();
    if (Array.isArray(d.growth)) {
      let g = []; try { g = JSON.parse(localStorage.getItem('hibiki.growth') || '[]'); } catch (_) {}
      const seen = new Set(g.map(x => x.t + x.k));
      d.growth.forEach(x => { if (x && typeof x.t === 'number' && ['lt', 'rep'].includes(x.k) && !seen.has(x.t + x.k)) g.push({ t: x.t, k: x.k, v: Math.max(0, Math.min(100, +x.v || 0)) }); });
      g.sort((a, b) => a.t - b.t); try { localStorage.setItem('hibiki.growth', JSON.stringify(g.slice(-500))); } catch (_) {}
    }
    if (d.friends && typeof d.friends === 'object') { for (const f of Object.values(d.friends)) { const c = cleanCard(f); if (c && c.i !== prog.id && (!friends[c.i] || (friends[c.i].d || '') < c.d)) friends[c.i] = c; } friendsSave(); }
    if (!loadPref('nick', '') && typeof d.nick === 'string') { savePref('nick', d.nick.slice(0, 12)); nickIn.value = d.nick.slice(0, 12); }
    if (d.look && confirm('着せ替えも、バックアップしたときの状態に戻しますか？')) { look = sanitizeLook(d.look); applyLook(); }
    renderMy(); renderBuddy(); renderSeasons(); try { drawGrowth(); } catch (_) {}
    toast('記録・ポイント・バッジを読み込みました', 'ok');
    const st = {}; if (d.stickers && typeof d.stickers === 'object') for (const [k, v] of Object.entries(d.stickers)) if (typeof v === 'string' && v.length <= 8) st[k] = v;
    return st;
  }
  renderSeasons(); renderFriends();

  const bigText = $('bigText');
  bigText.checked = loadPref('big', '0') === '1';
  bigText.addEventListener('change', () => {
    savePref('big', bigText.checked ? '1' : '0');
    if (bigText.checked) document.documentElement.setAttribute('data-big', '1'); else document.documentElement.removeAttribute('data-big');
    requestAnimationFrame(() => { peaks = null; drawWave(); });
  });
  function openSheet(el) { el.classList.remove('hidden'); }
  function closeSheet(el) { el.classList.add('hidden'); }
  $('settingsBtn').addEventListener('click', () => openSheet(sheet));
  sheet.querySelectorAll('[data-close]').forEach(x => x.addEventListener('click', () => closeSheet(sheet)));
  // ガイド
  let gStep = 0;
  function showGuideStep() {
    guide.querySelectorAll('.guide-step').forEach(x => x.classList.toggle('hidden', +x.dataset.step !== gStep));
    guide.querySelectorAll('.guide-dots span').forEach((x, i) => x.classList.toggle('on', i === gStep));
    $('guideNext').textContent = gStep === 2 ? 'はじめる' : '次へ';
  }
  function openGuide() { gStep = 0; showGuideStep(); openSheet(guide); }
  function endGuide() { closeSheet(guide); savePref('guided', '1'); }
  $('guideNext').addEventListener('click', () => { if (gStep < 2) { gStep++; showGuideStep(); } else endGuide(); });
  $('guideSkip').addEventListener('click', endGuide);
  $('guideBtn').addEventListener('click', () => { closeSheet(sheet); openGuide(); });

  // ---------- 初期化 ----------
  nameInput.value = defaultName();
  clearLive();
  renderLibrary();
  refreshEditTab();
  showTab('rec');
  applyWall();
  applyLook();
  renderMy();
  checkRecover();
  if (loadPref('guided', '0') !== '1') openGuide();
  loadState().then(st => {
    if (st) {
      const d = new Date(st.at);
      restoreText.textContent = `前回の録音があります（${pad(d.getHours())}:${pad(d.getMinutes())}）`;
      restoreBar.classList.remove('hidden');
    }
  });
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      peaks = null; colorGrid = null;
      drawWave();
      if (!isRecording()) clearLive();
    }, 100);
  });
})();
