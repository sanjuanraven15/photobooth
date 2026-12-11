/*
 * Photobooth kiosk — screen flow / state machine.
 *
 *   landing ──enter──▶ booth:select ──green──▶ camera ──auto──▶ capturing
 *      ▲                                                          │
 *      │                                                          ▼
 *   restart ◀── result ◀── print (delivery slot) ◀──auto── booth:review
 *
 * One press of the green button uses the frame on screen, turns the camera on
 * and starts the countdowns (5 s, then 3 s); the strip prints by itself.
 *
 * Modes inside the booth screen drive the big round button:
 *   select         green  "start"   → camera on + countdowns start automatically
 *   camera-loading red    "start"
 *   camera-ready   green  "start"   (only between camera on and the first count)
 *   capturing      red    "start"   (everything locked)
 *   camera-error   red    "start"   (try again / exit still work)
 *   auto-print     red    "print"   photos shown for REVIEW_SECONDS, then printing
 *   review         green  "print"   only if printing failed: press to retry
 *   printing       red              (everything locked)
 */
(function () {
  'use strict';

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /* ================================================================
     Sound effects, generated with WebAudio (no audio files)
     ================================================================ */
  const Sfx = (function () {
    let ctx = null;
    let noiseBuffer = null;
    let motor = null;

    /** Create / resume the AudioContext. Only call from a user gesture. */
    function ensure() {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
      }
      if (ctx.state === 'suspended') ctx.resume().catch(function () { /* stays silent */ });
      return ctx;
    }

    function noise() {
      if (!noiseBuffer) {
        noiseBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
        const d = noiseBuffer.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      return noiseBuffer;
    }

    /** Short filtered noise burst. */
    function burst(t, dur, freq, q, gain, type) {
      const src = ctx.createBufferSource();
      src.buffer = noise();
      const f = ctx.createBiquadFilter();
      f.type = type || 'bandpass';
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f).connect(g).connect(ctx.destination);
      src.start(t);
      src.stop(t + dur + 0.02);
    }

    function blip(t, freq, dur, gain, type) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + dur + 0.02);
      return o;
    }

    /** Mechanical shutter: two clicks (curtain open / close) and a low thunk. */
    function shutter() {
      if (!ensure()) return;
      const t = ctx.currentTime;
      burst(t, 0.035, 3400, 0.8, 0.9);
      burst(t + 0.075, 0.06, 1900, 0.9, 0.6);
      const o = blip(t, 150, 0.07, 0.14, 'square');
      o.frequency.exponentialRampToValueAtTime(55, t + 0.06);
    }

    /** Countdown beep. */
    function beep(freq) {
      if (!ensure()) return;
      blip(ctx.currentTime, freq || 784, 0.12, 0.07, 'sine');
    }

    /** Tiny printer step / lever click. */
    function tick() {
      if (!ensure()) return;
      const t = ctx.currentTime;
      burst(t, 0.025, 2600, 1.2, 0.35, 'highpass');
      blip(t, 90, 0.04, 0.08, 'triangle');
    }

    /** Soft motor whir that runs while the "printer" works. */
    function motorStart() {
      if (!ensure() || motor) return;
      const t = ctx.currentTime;
      const out = ctx.createGain();
      out.gain.setValueAtTime(0.0001, t);
      out.gain.exponentialRampToValueAtTime(0.08, t + 0.35);
      out.connect(ctx.destination);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 420;
      lp.connect(out);

      const o1 = ctx.createOscillator();
      o1.type = 'sawtooth';
      o1.frequency.value = 58;
      o1.connect(lp);

      const o2 = ctx.createOscillator();
      o2.type = 'square';
      o2.frequency.value = 116.5;
      const g2 = ctx.createGain();
      g2.gain.value = 0.25;
      o2.connect(g2).connect(lp);

      const lfo = ctx.createOscillator(); // slight wobble like a real motor
      lfo.frequency.value = 7;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 0.025;
      lfo.connect(lfoGain).connect(out.gain);

      const n = ctx.createBufferSource();
      n.buffer = noise();
      n.loop = true;
      const nf = ctx.createBiquadFilter();
      nf.type = 'bandpass';
      nf.frequency.value = 900;
      nf.Q.value = 0.7;
      const ng = ctx.createGain();
      ng.gain.value = 0.22;
      n.connect(nf).connect(ng).connect(out);

      const nodes = [o1, o2, lfo, n];
      nodes.forEach(function (s) { s.start(t); });
      motor = { out: out, nodes: nodes };
    }

    function motorStop() {
      if (!motor || !ctx) return;
      const t = ctx.currentTime;
      const g = motor.out.gain;
      g.cancelScheduledValues(t);
      g.setValueAtTime(Math.max(0.0001, g.value), t);
      g.exponentialRampToValueAtTime(0.0001, t + 0.25);
      motor.nodes.forEach(function (s) { s.stop(t + 0.3); });
      motor = null;
    }

    return { ensure: ensure, shutter: shutter, beep: beep, tick: tick, motorStart: motorStart, motorStop: motorStop };
  })();

  /* ================================================================
     State + elements
     ================================================================ */
  const S = {
    screen: 'landing',
    mode: 'idle',
    busy: false,
    frameIndex: 0,
    filter: 'color',   // default is color (the guest can switch to b&w)
    noCamera: false,   // true when the device has no camera: photos are black
    clips: [],         // video: frames from the seconds before each photo
    shots: [],         // full-size canvases, one per photo
    shotUrls: [],      // JPEG data URLs for the review grid
    strip: null,       // { blob, url, filename, save, record } — kept in memory only
    idleTimer: null,
    skipFeed: null,
    pendingHandle: null,
    toastTimer: null
  };

  const el = {};

  function cacheElements() {
    Object.assign(el, {
      landing: $('#screen-landing'),
      booth: $('#screen-booth'),
      print: $('#screen-print'),
      result: $('#screen-result'),
      featured: $('#featured'),
      enterBtn: $('#enter-btn'),
      exitBtn: $('#exit-btn'),
      frameCanvas: $('#frame-canvas'),
      frameName: $('#frame-name'),
      framePrev: $('#frame-prev'),
      frameNext: $('#frame-next'),
      cam: $('#cam'),
      video: $('#cam-video'),
      freeze: $('#cam-freeze'),
      camLoading: $('#cam-loading'),
      camCount: $('#cam-count'),
      camFlash: $('#cam-flash'),
      camProgress: $('#cam-progress'),
      camHint: $('#cam-hint'),
      camError: $('#cam-error-msg'),
      camRetry: $('#cam-retry'),
      reviewGrid: $('#review-grid'),
      toggle: $('#filter-toggle'),
      controlLabel: $('#control-label'),
      led: $('#led-btn'),
      slotStage: $('#slot-stage'),
      deliveryN: $('#delivery-n'),
      feeder: $('.feeder'),
      feedStrip: $('#feed-strip'),
      feedImg: $('#feed-img'),
      resultImg: $('#result-img'),
      resultSocials: $('#result-socials'),
      tagmeArt: $('#tagme-art'),
      btnPrint: $('#btn-print'),
      btnQr: $('#btn-qr'),
      btnQrLabel: $('#btn-qr-label'),
      btnQrVideo: $('#btn-qr-video'),
      btnQrVideoLabel: $('#btn-qr-video-label'),
      qrLine: $('#qr-line'),
      btnRestart: $('#btn-restart'),
      modalQr: $('#modal-qr'),
      modalIdle: $('#modal-idle'),
      idleContinue: $('#idle-continue'),
      idleNew: $('#idle-new'),
      qrOk: $('#qr-ok'),
      qrBox: $('#qr-box'),
      qrUrl: $('#qr-url'),
      qrError: $('#qr-error'),
      qrErrorText: $('#qr-error-text'),
      qrAnyway: $('#qr-anyway'),
      modalGallery: $('#modal-gallery'),
      galleryList: $('#gallery-list'),
      modalSetup: $('#modal-setup'),
      setupMsg: $('#setup-msg'),
      setupPick: $('#setup-pick'),
      setupAnyway: $('#setup-anyway'),
      setupSkip: $('#setup-skip'),
      reconnect: $('#reconnect-btn'),
      fsBtn: $('#fullscreen-btn'),
      toast: $('#toast'),
      printImg: $('#print-img')
    });
  }

  const currentFrame = () => Frames.list[S.frameIndex];
  const shots = () => CONFIG.SHOTS || 4;

  /* ================================================================
     Small UI helpers
     ================================================================ */

  function toast(message, ms) {
    clearTimeout(S.toastTimer);
    el.toast.textContent = message;
    el.toast.hidden = false;
    S.toastTimer = setTimeout(function () { el.toast.hidden = true; }, ms || 6000);
  }

  function socials() {
    const s = CONFIG.SOCIALS || {};
    return [
      { key: 'tiktok', label: 'TikTok', handle: String(s.tiktok || '').trim() },
      { key: 'instagram', label: 'Instagram', handle: String(s.instagram || '').trim() }
    ].filter(function (x) { return x.handle; });
  }

  function iconSvg(id) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(ns, 'use');
    use.setAttribute('href', '#i-' + id);
    svg.appendChild(use);
    return svg;
  }

  function renderSocials() {
    const list = socials();

    // result: "tag me" with icon + handle (text only, a kiosk never navigates away)
    el.resultSocials.replaceChildren();
    list.forEach(function (s) {
      const li = document.createElement('li');
      li.appendChild(iconSvg(s.key));
      const label = document.createElement('span');
      label.textContent = s.handle;
      label.setAttribute('aria-label', s.label + ' ' + s.handle);
      li.appendChild(label);
      el.resultSocials.appendChild(li);
    });
    el.resultSocials.hidden = list.length === 0;
    el.tagmeArt.style.display = list.length ? '' : 'none';
  }

  let featuredToken = 0;
  /** The 4 newest strips from the Captures folder, grey placeholders for the rest. */
  async function renderFeatured() {
    const token = ++featuredToken;
    let urls = [];
    try {
      urls = await BoothStorage.listCaptures(4);
    } catch (e) {
      urls = [];
    }
    if (token !== featuredToken) return; // a newer refresh is already running
    const rots = [-4, 3, -2, 4];
    el.featured.replaceChildren();
    for (let i = 0; i < 4; i++) {
      const item = document.createElement('div');
      item.className = 'featured__item';
      item.setAttribute('role', 'listitem');
      item.style.setProperty('--rot', rots[i] + 'deg');
      item.style.setProperty('--delay', i * 0.06 + 's');
      if (urls[i]) {
        const img = document.createElement('img');
        img.src = urls[i];
        img.alt = 'Recent photostrip';
        img.draggable = false;
        img.addEventListener('error', function () {
          img.remove();
          item.classList.add('featured__item--empty');
        });
        item.appendChild(img);
      } else {
        item.classList.add('featured__item--empty');
        item.setAttribute('aria-label', 'Empty strip');
      }
      el.featured.appendChild(item);
    }
  }

  /* ================================================================
     Screens + views
     ================================================================ */

  function showScreen(name) {
    const next = document.getElementById('screen-' + name);
    const cur = $('.screen.is-active');
    S.screen = name;
    scheduleIdle();
    if (cur === next) return Promise.resolve();
    if (cur) {
      cur.classList.remove('is-active');
      cur.classList.add('is-leaving');
      cur.inert = true;
      setTimeout(function () {
        if (!cur.classList.contains('is-active')) cur.hidden = true;
        cur.classList.remove('is-leaving');
      }, 360);
    }
    next.hidden = false;
    next.inert = false;
    void next.offsetWidth; // restart the transition
    next.classList.add('is-active');
    return sleep(360);
  }

  function setView(name) {
    $$('#booth-screen .view').forEach(function (v) {
      const on = v.dataset.view === name;
      v.hidden = !on;
      v.classList.toggle('is-active', on);
    });
  }

  /** Lock or unlock every control while the machine is working (red button). */
  function setBusy(busy) {
    S.busy = busy;
    document.body.classList.toggle('is-busy', busy);
    [el.exitBtn, el.framePrev, el.frameNext, el.toggle, el.camRetry]
      .concat($$('.toggle-label'))
      .forEach(function (b) { b.disabled = busy; });
  }

  const MODES = {
    'select':         { label: 'start',  ready: true,  aria: 'Start taking photos with this frame' },
    'camera-loading': { label: 'start',  ready: false, aria: 'Starting the camera' },
    'camera-ready':   { label: 'start',  ready: true,  aria: 'Start taking photos' },
    'capturing':      { label: 'start',  ready: false, aria: 'Taking photos' },
    'camera-error':   { label: 'start',  ready: false, aria: 'Camera not available' },
    'auto-print':     { label: 'print',  ready: false, aria: 'Printing your photos in a moment' },
    'review':         { label: 'print',  ready: true,  aria: 'Print my photos' },
    'printing':       { label: 'print',  ready: false, aria: 'Printing' }
  };

  function setMode(mode) {
    S.mode = mode;
    const m = MODES[mode];
    if (!m) return;
    if (el.controlLabel.textContent !== m.label) {
      el.controlLabel.classList.add('is-changing');
      setTimeout(function () {
        el.controlLabel.textContent = m.label;
        el.controlLabel.classList.remove('is-changing');
      }, 180);
    }
    el.led.classList.toggle('is-ready', m.ready);
    el.led.disabled = !m.ready;
    el.led.setAttribute('aria-label', m.aria);
  }

  /** The big round button. */
  function onLed() {
    if (S.busy || S.screen !== 'booth') return;
    Sfx.ensure();
    if (S.mode === 'select') openCamera(true); // this frame + start right away
    else if (S.mode === 'camera-ready') startCapture();
    else if (S.mode === 'review') printStrip();
  }

  /* ================================================================
     Landing → booth
     ================================================================ */

  async function enterBooth() {
    if (S.busy || S.screen !== 'landing') return;
    Sfx.ensure();
    setBusy(true);
    el.landing.classList.add('is-parting');
    Sfx.tick();
    await sleep(950);
    S.shots = [];
    S.shotUrls = [];
    setView('frames');
    setMode('select');
    applyFilterUI();
    renderFrame(false);
    setBusy(false);
    await showScreen('booth');
    el.landing.classList.remove('is-parting');
    el.led.focus({ preventScroll: true });
  }

  /* ================================================================
     Frame + filter
     ================================================================ */

  function renderFrame(animate) {
    const f = currentFrame();
    // every frame sits slightly crooked, like a photo laid down by hand
    el.frameCanvas.style.setProperty('--tilt', (Math.random() * 4 - 1.2).toFixed(2) + 'deg');
    el.frameName.textContent = f.name;
    el.frameCanvas.setAttribute('aria-label', 'Frame preview: ' + f.name);
    el.booth.style.setProperty('--slot-aspect', Strip.slotAspect(f).toFixed(4));
    Strip.renderPreview(el.frameCanvas, f).then(function () {
      if (!animate) return;
      el.frameCanvas.classList.remove('is-switching');
      void el.frameCanvas.offsetWidth;
      el.frameCanvas.classList.add('is-switching');
    });
  }

  function changeFrame(delta) {
    if (S.busy || S.screen !== 'booth' || S.mode !== 'select') return;
    const n = Frames.list.length;
    S.frameIndex = (S.frameIndex + delta + n) % n;
    Sfx.tick();
    renderFrame(true);
  }

  function applyFilterUI() {
    el.booth.style.setProperty('--live-filter', Strip.FILTERS[S.filter] || 'none');
    el.toggle.setAttribute('aria-checked', String(S.filter === 'color'));
    $$('.toggle-label').forEach(function (b) {
      const on = b.dataset.filter === S.filter;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function setFilter(filter) {
    if (S.busy || S.screen !== 'booth' || S.mode === 'printing') return;
    if (filter !== 'bw' && filter !== 'color') return;
    if (filter === S.filter) return;
    S.filter = filter;
    Sfx.tick();
    applyFilterUI();
  }

  /* ================================================================
     Camera + capture
     ================================================================ */

  function renderProgress(done, current) {
    el.camProgress.replaceChildren();
    for (let i = 0; i < shots(); i++) {
      const dot = document.createElement('span');
      dot.className = 'dot' + (i < done ? ' is-done' : '') + (i === current ? ' is-now' : '');
      el.camProgress.appendChild(dot);
    }
    const label = document.createElement('span');
    label.textContent = done + '/' + shots();
    el.camProgress.appendChild(label);
  }

  function showCount(n) {
    el.camCount.replaceChildren();
    if (n === '' || n === null) return;
    const span = document.createElement('span');
    span.textContent = String(n);
    el.camCount.appendChild(span);
  }

  function flash() {
    el.camFlash.classList.remove('is-on');
    void el.camFlash.offsetWidth;
    el.camFlash.classList.add('is-on');
  }

  /** Turn the camera on; with autoStart the countdowns begin as soon as it is ready. */
  async function openCamera(autoStart) {
    setView('camera');
    setMode('camera-loading');
    el.camLoading.hidden = false;
    el.freeze.hidden = true;
    el.camHint.hidden = false;
    el.camHint.textContent = autoStart ? 'get ready!' : 'press the green button to start';
    showCount('');
    renderProgress(0, -1);
    S.noCamera = false;
    el.cam.classList.remove('is-blank');
    try {
      await Camera.start(el.video);
    } catch (e) {
      if (S.screen !== 'booth' || S.mode !== 'camera-loading') return; // user left meanwhile
      if (e.code === 'notfound') {
        // No camera on this device: carry on anyway, every photo is just black.
        S.noCamera = true;
        el.cam.classList.add('is-blank');
        el.camLoading.hidden = true;
        el.camHint.textContent = 'no camera found: photos will be black';
        setMode('camera-ready');
        if (autoStart) startCapture();
        return;
      }
      el.camError.textContent = e.message;
      setView('error');
      setMode('camera-error');
      return;
    }
    if (S.screen !== 'booth' || S.mode !== 'camera-loading') {
      Camera.stop(el.video); // user left while the camera was starting
      return;
    }
    el.camLoading.hidden = true;
    setMode('camera-ready');
    if (autoStart) startCapture();
  }

  /** Plain black photo, used when the device has no camera. */
  function blackShot(aspect) {
    const c = document.createElement('canvas');
    c.width = 1200;
    c.height = Math.round(1200 / aspect);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, c.width, c.height);
    return c;
  }

  async function startCapture() {
    if (S.busy || S.mode !== 'camera-ready') return;
    setBusy(true);
    setMode('capturing');
    el.camHint.textContent = S.noCamera ? 'no camera found: photos will be black' : 'look at the camera!';
    S.shots = [];
    S.shotUrls = [];
    S.clips = [];
    const aspect = Strip.slotAspect(currentFrame());
    const firstCountdown = CONFIG.FIRST_COUNTDOWN_SECONDS || 5; // time to get into position
    const countdown = CONFIG.COUNTDOWN_SECONDS || 3;
    const recordVideo = videoEnabled();
    let clip = null;

    try {
      for (let i = 0; i < shots(); i++) {
        renderProgress(i, i);
        const total = i === 0 ? firstCountdown : countdown;
        // the video strip records the whole countdown before every photo
        clip = recordVideo ? BoothVideo.createClip(el.video, aspect) : null;
        if (clip) clip.start();
        for (let n = total; n >= 1; n--) {
          showCount(n);
          Sfx.beep(n === 1 ? 988 : 784);
          await sleep(1000);
        }
        showCount('');
        if (clip) { S.clips.push(clip.stop()); clip = null; }
        if (!S.noCamera && (!Camera.isRunning() || !el.video.videoWidth)) {
          throw new Error('The camera stopped. Press try again.');
        }

        flash();
        Sfx.shutter();
        const canvas = S.noCamera ? blackShot(aspect) : Camera.capture(el.video, aspect);
        const url = canvas.toDataURL('image/jpeg', 0.9);
        S.shots.push(canvas);
        S.shotUrls.push(url);

        // 600 ms freeze-frame of the shot
        el.freeze.src = url;
        el.freeze.hidden = false;
        renderProgress(i + 1, -1);
        await sleep(600);
        el.freeze.hidden = true;
        if (i < shots() - 1) await sleep(300);
      }
    } catch (e) {
      if (clip) clip.stop();
      S.clips = [];
      Camera.release(el.video); // camera failed: start fresh on "try again"
      showCount('');
      el.camError.textContent = e.message;
      setView('error');
      setBusy(false);
      setMode('camera-error');
      return;
    }

    Camera.stop(el.video); // paused right after the last shot (kept, so no new permission prompt)
    showReview();

    // Show the 4 photos for a moment, then print automatically (no click needed).
    setMode('auto-print');
    await sleep((CONFIG.REVIEW_SECONDS || 2) * 1000);
    setBusy(false);
    if (S.screen === 'booth' && S.mode === 'auto-print') printStrip();
  }

  function showReview() {
    el.reviewGrid.replaceChildren();
    S.shotUrls.forEach(function (url, i) {
      const item = document.createElement('div');
      item.className = 'review-grid__item';
      item.setAttribute('role', 'listitem');
      item.style.setProperty('--delay', i * 0.08 + 's');
      const img = document.createElement('img');
      img.src = url;
      img.alt = 'Photo ' + (i + 1);
      img.draggable = false;
      item.appendChild(img);
      el.reviewGrid.appendChild(item);
    });
    setView('review');
  }

  /* ================================================================
     Print: compose → save → delivery slot → result
     ================================================================ */

  function saveWarning(save) {
    if (save.reason === 'upload-error') {
      return 'Operator: the strip could not be sent to the booth PC, so ' + save.filename +
        ' was downloaded on this device. Check that XAMPP Apache is running.';
    }
    if (save.reason === 'unsupported') {
      return 'Operator: this browser cannot write to the Captures folder, so ' + save.filename +
        ' was downloaded. Move it into Captures for the QR code to work.';
    }
    if (save.reason === 'permission') {
      return 'Operator: access to the Captures folder was lost, so ' + save.filename +
        ' was downloaded. Press "Reconnect Captures folder" and move the file into Captures.';
    }
    return 'Operator: the strip could not be saved into Captures, so ' + save.filename +
      ' was downloaded. Move it into Captures for the QR code to work.';
  }

  async function printStrip() {
    if (S.busy || (S.mode !== 'review' && S.mode !== 'auto-print') || !S.shots.length) return;
    setBusy(true);
    setMode('printing');

    const date = new Date();
    const frame = currentFrame();
    let canvas;
    let blob;
    try {
      canvas = await Strip.compose({ frame: frame, shots: S.shots, filter: S.filter, date: date });
      blob = await Strip.toBlob(canvas, 'image/png');
    } catch (e) {
      console.warn('[app] composing the strip failed:', e);
      toast('Something went wrong while printing. Please press print again.');
      setBusy(false);
      setMode('review');
      return;
    }

    const filename = BoothStorage.makeFilename(date);
    const save = await BoothStorage.saveStrip(blob, filename);
    const record = {
      id: filename.replace(/\.png$/, ''),
      filename: filename,
      createdAt: date.toISOString(),
      filter: S.filter,
      frameId: frame.id,
      thumb: Strip.makeThumb(canvas, 200),
      savedTo: save.savedTo
    };
    BoothStorage.addRecord(record);

    if (S.strip && S.strip.url) URL.revokeObjectURL(S.strip.url);
    const url = URL.createObjectURL(blob);
    S.strip = { blob: blob, url: url, filename: filename, save: save, record: record, video: null, cloud: null };
    if (save.savedTo === 'captures' || save.savedTo === 'drive') {
      const strip = S.strip;
      sendToCloud(strip, filename, function (c) {
        strip.cloud = c;
        if (c.url) BoothStorage.updateRecord(record.id, { cloudUrl: c.url });
        else if (save.savedTo === 'drive') BoothStorage.updateRecord(record.id, { savedTo: 'download' });
      }, blob);
    }
    startVideo(S.strip, { frame: frame, date: date, filter: S.filter, clips: S.clips, stills: S.shots.slice() });
    S.clips = [];
    el.feedImg.src = url;
    el.resultImg.src = url;
    el.printImg.src = url;

    if (!save.ok) {
      toast(saveWarning(save), 10000);
      if (BoothStorage.getStatus() === 'needs-permission') el.reconnect.hidden = false;
    }

    await showScreen('print');
    await runDelivery();
    await showResult();
  }

  async function runDelivery() {
    const total = CONFIG.DELIVERY_SECONDS || 4;
    el.feedStrip.hidden = true;
    el.feedStrip.classList.remove('is-developing');
    el.feedStrip.style.transform = 'translateY(-101%)';

    function setN(n) {
      el.deliveryN.textContent = String(n);
      el.deliveryN.classList.remove('is-tick');
      void el.deliveryN.offsetWidth;
      el.deliveryN.classList.add('is-tick');
    }

    // countdown with a gentle machine shake and motor whir
    el.slotStage.classList.add('is-shaking');
    Sfx.motorStart();
    for (let n = total; n > 0; n--) {
      setN(n);
      await sleep(1000);
    }
    setN(0);
    el.slotStage.classList.remove('is-shaking');
    Sfx.motorStop();

    await feedStrip();
  }

  /** Feed the strip down from the top of the slot in ~12 printer-like jerks. */
  async function feedStrip() {
    const strip = el.feedStrip;
    strip.hidden = false;
    const feederH = el.feeder.getBoundingClientRect().height;
    const stripH = strip.getBoundingClientRect().height || 1;
    const start = -101; // % of the strip's own height: fully above the opening
    const end = (((feederH - stripH) * 0.2) / stripH) * 100;
    const steps = 12;

    let skipped = false;
    const skip = new Promise(function (resolve) {
      S.skipFeed = function () { skipped = true; resolve(); };
    });

    const feed = (async function () {
      strip.style.transform = 'translateY(' + start + '%)';
      strip.classList.add('is-developing'); // faded, blurred, sepia → sharp over ~1.5 s
      for (let i = 1; i <= steps && !skipped; i++) {
        const from = start + ((end - start) * (i - 1)) / steps;
        const to = start + ((end - start) * i) / steps;
        Sfx.tick();
        const anim = strip.animate(
          [{ transform: 'translateY(' + from + '%)' }, { transform: 'translateY(' + to + '%)' }],
          { duration: 75, easing: 'ease-out', fill: 'forwards' }
        );
        // never wait on rendering alone (a hidden or throttled window pauses animations)
        await Promise.race([anim.finished.catch(function () { /* cancelled */ }), sleep(140)]);
        strip.style.transform = 'translateY(' + to + '%)';
        anim.cancel();
        await sleep(70 + Math.random() * 70);
      }
      if (!skipped) await sleep(1100); // let it finish developing in the tray
    })();

    await Promise.race([feed, skip]);
    S.skipFeed = null;
  }

  /* ================================================================
     Video strip (MP4): made while the print animation runs
     ================================================================ */

  function videoEnabled() {
    return CONFIG.VIDEO !== false && !S.noCamera &&
      typeof BoothVideo !== 'undefined' && BoothVideo.isSupported();
  }

  function startVideo(strip, job) {
    if (!job.clips.length || !job.clips.some(function (c) { return c.length; })) return; // nothing recorded
    strip.video = { state: 'making' };
    updateVideoButton();
    BoothVideo.render(job).then(async function (res) {
      const name = strip.filename.replace(/\.png$/, '.' + res.ext);
      const save = await BoothStorage.saveStrip(res.blob, name);
      BoothStorage.updateRecord(strip.record.id, { videoFilename: name, videoSavedTo: save.savedTo });
      if (!save.ok && S.strip === strip) toast(saveWarning(save), 10000);
      const video = { state: 'ready', filename: name, savedTo: save.savedTo, cloud: null };
      if ((save.savedTo === 'captures' || save.savedTo === 'drive') && await BoothStorage.cloudEnabled()) {
        strip.video = { state: 'uploading' };
        updateVideoButton();
        video.cloud = await new Promise(function (resolve) { sendToCloud(null, name, resolve, res.blob); });
        if (video.cloud.url) BoothStorage.updateRecord(strip.record.id, { videoCloudUrl: video.cloud.url });
        else if (save.savedTo === 'drive') {
          video.savedTo = 'download';
          BoothStorage.updateRecord(strip.record.id, { videoSavedTo: 'download' });
        }
      }
      strip.video = video;
    }).catch(function (e) {
      console.warn('[app] the video strip could not be made:', e);
      strip.video = { state: 'failed' };
    }).then(function () {
      job.clips.length = 0; // free the clip frames
      updateVideoButton();
    });
  }

  /** "View QR for video": hidden without video, "making video…" / "uploading video…" until ready. */
  function updateVideoButton() {
    const v = S.strip && S.strip.video;
    const btn = el.btnQrVideo;
    if (!v || v.state === 'failed') {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;
    btn.disabled = v.state !== 'ready';
    btn.classList.toggle('is-making', v.state !== 'ready');
    el.btnQrVideoLabel.textContent = v.state === 'ready' ? 'View QR for video'
      : v.state === 'uploading' ? 'uploading video…' : 'making video…';
  }

  /* ================================================================
     Google Drive copy: the QR codes then work on any network
     ================================================================ */

  /**
   * Upload a saved file to Google Drive (when api/cloud-config.php is set up).
   * done({state: 'off' | 'ready' | 'failed', url?, error?}) is called once.
   * With a strip, its photo QR button shows "uploading…" meanwhile.
   * blob: the file itself (needed when the browser uploads straight to Drive).
   */
  function sendToCloud(strip, filename, done, blob) {
    BoothStorage.cloudEnabled().then(function (on) {
      if (!on) { done({ state: 'off' }); return; }
      if (strip) { strip.cloud = { state: 'uploading' }; updateQrButton(); }
      BoothStorage.cloudUpload(filename, blob).then(function (r) {
        if (!r.ok) console.warn('[app] Google Drive upload failed for ' + filename + ':', r.error);
        done(r.ok ? { state: 'ready', url: r.url } : { state: 'failed', error: r.error });
        updateQrButton();
      });
    });
  }

  /** "View QR" for the photo: "uploading…" while it goes to Google Drive. */
  function updateQrButton() {
    const c = S.strip && S.strip.cloud;
    const uploading = !!(c && c.state === 'uploading');
    el.btnQr.disabled = uploading;
    el.btnQr.classList.toggle('is-making', uploading);
    el.btnQrLabel.textContent = uploading ? 'uploading…' : 'View QR';
  }

  async function showResult() {
    updateQrButton();
    updateVideoButton();
    S.mode = 'result';
    await showScreen('result');
    setBusy(false);
    el.btnQr.focus({ preventScroll: true });
  }

  /* ================================================================
     Result actions
     ================================================================ */

  function viewUrl(filename) {
    const base = String(CONFIG.PUBLIC_BASE_URL || location.origin).replace(/\/+$/, '');
    return base + '/view.html?f=' + encodeURIComponent(filename);
  }

  function renderQr(filename, isVideo, cloudUrl) {
    const url = cloudUrl || viewUrl(filename);
    el.qrBox.innerHTML = QRCode.toSVG(url, {
      correctLevel: QRCode.CorrectLevel.M,
      border: 2,
      title: isVideo ? 'QR code that opens your video strip on your phone'
        : 'QR code that opens your photostrip on your phone'
    });
    el.qrUrl.textContent = url;
  }

  /**
   * @param {string} filename
   * @param {string} savedTo  'captures' | 'download' (older records have none → captures)
   * @param {object} [cloud]  {state, url}: the Google Drive copy, when there is one
   * (a .mp4 / .webm filename shows the QR code for the video strip)
   */
  function openQr(filename, savedTo, cloud) {
    const isVideo = /\.(mp4|webm)$/.test(filename);
    const cloudUrl = cloud && cloud.url;
    renderQr(filename, isVideo, cloudUrl);
    el.qrLine.textContent = cloud && cloud.state === 'failed'
      ? 'Online upload failed: connect to the booth Wi-Fi, then scan'
      : isVideo ? 'Scan to download your video' : 'Scan to download on your phone';
    const driveFailed = savedTo === 'drive' && !cloudUrl;
    const failed = savedTo === 'download' || driveFailed;
    el.qrOk.hidden = failed;
    el.qrError.hidden = !failed;
    // on a static website there is no local address to fall back to
    el.qrAnyway.style.display = BoothStorage.getStatus() === 'drive' ? 'none' : '';
    if (driveFailed || (savedTo === 'download' && BoothStorage.getStatus() === 'drive')) {
      el.qrErrorText.textContent =
        'This ' + (isVideo ? 'video' : 'strip') + ' could not be uploaded to Google Drive' +
        (cloud && cloud.error ? ' (' + cloud.error + ')' : '') + ', so there is no link for phones. ' +
        'It was downloaded on this device as "' + filename + '". Check the internet connection.';
    } else if (failed) {
      el.qrErrorText.textContent =
        'This ' + (isVideo ? 'video' : 'strip') + ' could not be saved into the Captures folder, so a phone cannot download it yet. ' +
        'It was downloaded on this computer as "' + filename + '". Move that file into the Captures ' +
        'folder and the QR code will work.';
    }
    openDialog(el.modalQr);
    scheduleIdle(); // longer idle time while the QR code is showing
  }

  function restart() {
    if (S.busy) return;
    closeAllDialogs();
    Camera.stop(el.video);
    Sfx.motorStop();
    const old = S.strip;
    S.strip = null;
    S.shots = [];
    S.shotUrls = [];
    S.filter = 'color';
    S.frameIndex = 0;
    S.mode = 'idle';
    applyFilterUI();
    renderFrame(false);
    renderFeatured();
    el.reviewGrid.replaceChildren();
    el.landing.classList.remove('is-parting');
    showScreen('landing').then(function () {
      // free the old strip only once its screen has faded out
      if (old && old.url) URL.revokeObjectURL(old.url);
      el.feedImg.removeAttribute('src');
      el.resultImg.removeAttribute('src');
      el.printImg.removeAttribute('src');
      el.enterBtn.focus({ preventScroll: true });
    });
  }

  /* ================================================================
     Idle reset
     ================================================================ */

  /**
   * After IDLE_RESET_SECONDS without any touch, click or key the page blurs
   * and asks "still there?": continue (back to exactly where the guest was,
   * an open QR code included) or start over (the "enter" screen). Never while
   * capturing / printing; while the QR code is open the guest gets
   * QR_IDLE_SECONDS to scan it.
   */
  function scheduleIdle() {
    clearTimeout(S.idleTimer);
    if (S.screen === 'landing' || (el.modalIdle && el.modalIdle.open)) return;
    const seconds = el.modalQr && el.modalQr.open
      ? (CONFIG.QR_IDLE_SECONDS || CONFIG.IDLE_RESET_SECONDS || 10)
      : (CONFIG.IDLE_RESET_SECONDS || 10);
    S.idleTimer = setTimeout(function () {
      if (S.screen === 'landing') return;
      if (S.busy) { scheduleIdle(); return; } // never interrupt capturing / printing
      openDialog(el.modalIdle);
      el.idleContinue.focus({ preventScroll: true });
    }, seconds * 1000);
  }

  let lastMove = 0;
  function onActivity(e) {
    if (e.type === 'pointermove') {
      const now = Date.now();
      if (now - lastMove < 1000) return;
      lastMove = now;
    }
    scheduleIdle();
  }

  /* ================================================================
     Dialogs
     ================================================================ */

  function openDialog(d) {
    if (!d.open) d.showModal();
  }

  function closeAllDialogs() {
    $$('dialog[open]').forEach(function (d) {
      if (d !== el.modalSetup) d.close();
    });
  }

  function openGallery() {
    const recs = BoothStorage.getRecords();
    el.galleryList.replaceChildren();
    if (!recs.length) {
      const li = document.createElement('li');
      li.className = 'gallery__empty';
      li.textContent = 'no strips yet';
      el.galleryList.appendChild(li);
    }
    recs.forEach(function (rec) {
      const li = document.createElement('li');
      const img = document.createElement('img');
      img.src = rec.thumb || '';
      img.alt = 'Strip ' + rec.filename;
      img.draggable = false;
      const when = document.createElement('span');
      when.textContent = new Date(rec.createdAt).toLocaleString();
      const name = document.createElement('span');
      name.className = 'gallery__name';
      name.textContent = rec.filename;
      const meta = document.createElement('span');
      const frame = Frames.list.find(function (f) { return f.id === rec.frameId; });
      meta.textContent = (frame ? frame.name : rec.frameId) + ' · ' + (rec.filter === 'bw' ? 'b&w' : 'color') +
        (rec.savedTo === 'download' ? ' · downloaded' : '');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn--small';
      btn.append('View QR ', iconSvg('qr'));
      btn.addEventListener('click', function () {
        openQr(rec.filename, rec.savedTo, rec.cloudUrl ? { state: 'ready', url: rec.cloudUrl } : null);
      });
      li.append(img, when, name, meta, btn);
      if (rec.videoFilename) {
        const vbtn = document.createElement('button');
        vbtn.type = 'button';
        vbtn.className = 'btn btn--small';
        vbtn.append('Video QR ', iconSvg('qr'));
        vbtn.addEventListener('click', function () {
          openQr(rec.videoFilename, rec.videoSavedTo, rec.videoCloudUrl ? { state: 'ready', url: rec.videoCloudUrl } : null);
        });
        li.appendChild(vbtn);
      }
      el.galleryList.appendChild(li);
    });
    openDialog(el.modalGallery);
  }

  /* ================================================================
     Operator setup: Captures folder
     ================================================================ */

  function setupMessage(text, ok) {
    el.setupMsg.textContent = text;
    el.setupMsg.classList.toggle('is-ok', !!ok);
    el.setupMsg.hidden = !text;
  }

  async function initStorage() {
    const status = await BoothStorage.init();
    if (status === 'needs-setup') {
      setupMessage('');
      openDialog(el.modalSetup);
    } else if (status === 'needs-permission') {
      el.reconnect.hidden = false;
    } else if (status === 'unsupported') {
      toast('Operator: this browser cannot save into the Captures folder. Strips will be downloaded instead; ' +
        'move them into Captures for the QR codes to work. Use Chrome or Edge on http://localhost for automatic saving.', 12000);
    }
  }

  async function onSetupPick() {
    el.setupAnyway.hidden = true;
    S.pendingHandle = null;
    el.setupPick.disabled = true;
    const r = await BoothStorage.pickFolder();
    el.setupPick.disabled = false;
    if (r.code === 'cancelled') return;
    if (r.code === 'wrong-name') {
      setupMessage('That folder is called "' + r.name + '". Please choose the folder named "' +
        CONFIG.CAPTURES_DIR + '" inside the photobooth project.');
      return;
    }
    if (r.code === 'denied') {
      setupMessage('The browser did not allow saving into that folder. Please try again and choose "Edit files" / "Allow".');
      return;
    }
    if (!r.ok) {
      setupMessage('The folder could not be opened: ' + (r.error || 'unknown error'));
      return;
    }
    if (!r.served) {
      S.pendingHandle = r.handle;
      el.setupAnyway.hidden = false;
      setupMessage('This folder is called "' + CONFIG.CAPTURES_DIR + '", but the web server is not serving it ' +
        '(a test file could not be loaded from /' + CONFIG.CAPTURES_DIR + '/). Make sure you picked the ' +
        CONFIG.CAPTURES_DIR + ' folder inside the project folder the server runs from.');
      return;
    }
    await finishSetup(r.handle);
  }

  async function finishSetup(handle) {
    await BoothStorage.useFolder(handle);
    el.reconnect.hidden = true;
    setupMessage('Captures folder connected. Strips will be saved there.', true);
    await sleep(900);
    el.modalSetup.close();
    toast('Captures folder connected ✓', 3500);
  }

  async function onReconnect() {
    const ok = await BoothStorage.reconnect();
    if (ok) {
      el.reconnect.hidden = true;
      toast('Captures folder reconnected ✓', 3500);
    } else {
      toast('Still no access to the Captures folder. Click "Reconnect Captures folder" and choose Allow.', 6000);
    }
  }

  /* ================================================================
     Fullscreen + kiosk guards
     ================================================================ */

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      const req = document.documentElement.requestFullscreen;
      if (req) req.call(document.documentElement).catch(function () { /* not allowed here */ });
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(function () { /* already left */ });
    }
  }

  function installKioskGuards() {
    document.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    document.addEventListener('dragstart', function (e) { e.preventDefault(); });
    document.addEventListener('gesturestart', function (e) { e.preventDefault(); });
    document.addEventListener('touchmove', function (e) {
      if (e.touches && e.touches.length > 1) e.preventDefault(); // no pinch zoom
    }, { passive: false });
    document.addEventListener('wheel', function (e) {
      if (e.ctrlKey) e.preventDefault(); // no ctrl+wheel zoom
    }, { passive: false });
    document.addEventListener('fullscreenchange', function () {
      el.fsBtn.setAttribute('aria-pressed', String(!!document.fullscreenElement));
    });
  }

  /* ================================================================
     Keyboard: Enter/Space = green button, ←/→ = frame, B/C = filter
     ================================================================ */

  function onKeyDown(e) {
    if (e.ctrlKey || e.metaKey) {
      if (['+', '-', '=', '0'].indexOf(e.key) !== -1) e.preventDefault(); // no browser zoom
      return;
    }
    if (e.altKey || e.repeat) return;
    if ($('dialog[open]')) return; // dialogs handle their own keys (Esc closes)

    const onControl = e.target instanceof Element && e.target.closest('button, a, input, select, textarea');

    if (e.key === 'Enter' || e.key === ' ') {
      if (onControl) return; // native activation of the focused button
      e.preventDefault();
      if (S.screen === 'booth') onLed();
      else if (S.screen === 'landing') enterBooth();
      return;
    }
    if (S.screen === 'booth') {
      if (e.key === 'ArrowLeft') { e.preventDefault(); changeFrame(-1); return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); changeFrame(1); return; }
    }
    const k = e.key.toLowerCase();
    if (S.screen === 'booth' && k === 'b') setFilter('bw');
    else if (S.screen === 'booth' && k === 'c') setFilter('color');
    else if (S.screen === 'landing' && k === 'g') openGallery();
  }

  /* ================================================================
     Wiring
     ================================================================ */

  function bindEvents() {
    el.enterBtn.addEventListener('click', enterBooth);
    el.exitBtn.addEventListener('click', function () {
      if (!S.busy) restart();
    });
    el.framePrev.addEventListener('click', function () { changeFrame(-1); });
    el.frameNext.addEventListener('click', function () { changeFrame(1); });
    el.toggle.addEventListener('click', function () { setFilter(S.filter === 'bw' ? 'color' : 'bw'); });
    $$('.toggle-label').forEach(function (b) {
      b.addEventListener('click', function () { setFilter(b.dataset.filter); });
    });
    el.led.addEventListener('click', onLed);
    el.camRetry.addEventListener('click', function () {
      if (!S.busy && S.mode === 'camera-error') openCamera(true);
    });
    el.feedStrip.addEventListener('click', function () {
      if (S.skipFeed) S.skipFeed();
    });

    el.btnPrint.addEventListener('click', function () {
      if (!S.busy && S.strip) window.print();
    });
    el.btnQr.addEventListener('click', function () {
      if (!S.busy && S.strip) openQr(S.strip.filename, S.strip.save.savedTo, S.strip.cloud);
    });
    el.btnQrVideo.addEventListener('click', function () {
      const v = S.strip && S.strip.video;
      if (!S.busy && v && v.state === 'ready') openQr(v.filename, v.savedTo, v.cloud);
    });
    el.btnRestart.addEventListener('click', restart);

    $$('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { b.closest('dialog').close(); });
    });
    // "still there?": continue = close it (closing restarts the idle timer), start over = enter screen
    el.idleContinue.addEventListener('click', function () { el.modalIdle.close(); });
    el.idleNew.addEventListener('click', function () {
      el.modalIdle.close();
      restart();
    });
    el.modalIdle.addEventListener('close', scheduleIdle);
    // click on the backdrop closes a dialog (except the operator setup); for "still there?" that means continue
    [el.modalQr, el.modalGallery, el.modalIdle].forEach(function (d) {
      d.addEventListener('click', function (e) {
        if (e.target !== d) return;
        const r = d.getBoundingClientRect();
        const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
        if (!inside) d.close();
      });
    });
    el.modalQr.addEventListener('close', scheduleIdle); // back to the short idle time
    el.qrAnyway.addEventListener('click', function () {
      el.qrError.hidden = true;
      el.qrOk.hidden = false;
    });

    el.setupPick.addEventListener('click', onSetupPick);
    el.setupAnyway.addEventListener('click', function () {
      if (S.pendingHandle) finishSetup(S.pendingHandle);
    });
    el.setupSkip.addEventListener('click', function () {
      el.modalSetup.close();
      toast('Strips will be downloaded until the Captures folder is selected (reload to see the setup again).', 7000);
    });
    el.modalSetup.addEventListener('cancel', function () {
      toast('Strips will be downloaded until the Captures folder is selected (reload to see the setup again).', 7000);
    });
    el.reconnect.addEventListener('click', onReconnect);
    el.fsBtn.addEventListener('click', toggleFullscreen);

    document.addEventListener('keydown', onKeyDown);
    ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel'].forEach(function (type) {
      document.addEventListener(type, onActivity, { passive: true });
    });
    // unlock audio on the first touch so the very first sound is not lost
    document.addEventListener('pointerdown', function () { Sfx.ensure(); }, { once: true });
  }

  /**
   * "Line boil": swap the ink between two redraws every 150 ms, only while the
   * booth page or the result page ("your photostrip!") is showing (the filters
   * cost a repaint) and only when the device allows motion.
   */
  function startBoil() {
    const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    setInterval(function () {
      if (document.hidden || (S.screen !== 'booth' && S.screen !== 'result') || (still && still.matches)) return;
      document.documentElement.classList.toggle('boil-b');
    }, 150);
  }

  function init() {
    cacheElements();
    startBoil();
    renderSocials();
    applyFilterUI();
    setMode('select');
    renderFrame(false);
    installKioskGuards();
    bindEvents();
    initStorage().then(renderFeatured, renderFeatured); // featured strips come from the storage in use
    // redraw the preview once the web fonts are in
    Strip.fontsReady().then(function () { renderFrame(false); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
