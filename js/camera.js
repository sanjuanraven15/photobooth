/*
 * Photobooth kiosk — camera.
 *
 * Starts the front camera, captures mirrored frames cropped to the frame's
 * slot ratio, and turns browser errors into friendly messages.
 */
(function () {
  'use strict';

  let stream = null;

  const MESSAGES = {
    denied: 'The camera is blocked. Allow camera access in the browser (camera icon in the address bar), then press try again.',
    notfound: 'No camera was found. Plug in a webcam, then press try again.',
    busy: 'The camera is being used by another app. Close that app, then press try again.',
    insecure: 'The camera only works on https. Open the booth at https://' + location.host + location.pathname.replace(/[^/]*$/, '') + ' instead.',
    unsupported: 'This browser cannot use the camera. Please use the latest Chrome or Edge.',
    failed: 'The camera could not start. Press try again.'
  };

  function friendlyError(code, cause) {
    const err = new Error(MESSAGES[code] || MESSAGES.failed);
    err.code = code;
    err.cause = cause;
    return err;
  }

  function codeFor(e) {
    switch (e && e.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'denied';
      case 'NotFoundError':
      case 'OverconstrainedError':
        return 'notfound';
      case 'NotReadableError':
      case 'AbortError':
        return 'busy';
      default:
        return 'failed';
    }
  }

  function waitForMetadata(video) {
    if (video.videoWidth) return Promise.resolve();
    return new Promise(function (resolve) {
      video.addEventListener('loadedmetadata', function () { resolve(); }, { once: true });
    });
  }

  // Software cameras that only work while their app is running.
  const VIRTUAL_CAMERA = /virtual|\bobs\b|snap camera|manycam|xsplit|splitcam|droidcam|iriun|epoccam|camtwist|e2esoft|\bndi\b/i;

  /**
   * After the default camera failed to start: try every real (non-virtual)
   * camera one by one. Labels are only known once camera permission is
   * granted, which is the case when the error is "could not start".
   * @returns {Promise<{stream?: MediaStream, onlyVirtual: boolean}>}
   */
  async function tryRealCameras() {
    let cams = [];
    try {
      cams = (await navigator.mediaDevices.enumerateDevices()).filter(function (d) { return d.kind === 'videoinput'; });
    } catch (e) {
      return { onlyVirtual: false };
    }
    const real = cams.filter(function (d) { return d.label && !VIRTUAL_CAMERA.test(d.label); });
    for (const cam of real) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { deviceId: { exact: cam.deviceId }, width: { ideal: 1920 }, height: { ideal: 1440 } }
        });
        return { stream: s, onlyVirtual: false };
      } catch (e) {
        // this one is busy too: try the next
      }
    }
    const onlyVirtual = cams.length > 0 && cams.every(function (d) { return d.label && VIRTUAL_CAMERA.test(d.label); });
    return { onlyVirtual: onlyVirtual };
  }

  function isLive() {
    return !!stream && stream.getVideoTracks().some(function (t) { return t.readyState === 'live'; });
  }

  /**
   * Start the front camera and show it in `video`.
   * The browser asks for camera permission only the first time: after a guest
   * is done the stream is paused (stop), not released, and simply resumed for
   * the next guest. Many browsers (Safari, Chrome on a self-signed https site)
   * would otherwise ask again for every new getUserMedia call.
   * Rejects with an Error whose .code is one of the MESSAGES keys.
   */
  async function start(video) {
    if (isLive()) {
      stream.getVideoTracks().forEach(function (t) { t.enabled = true; });
      await attach(video);
      return stream;
    }
    release(video);
    if (!window.isSecureContext) throw friendlyError('insecure');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw friendlyError('unsupported');

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: 'user',
          width: { ideal: 1920 },
          height: { ideal: 1440 }
        }
      });
    } catch (e) {
      stream = null;
      let code = codeFor(e);
      if (code === 'busy') {
        // The default camera would not start. It may be a virtual camera
        // (e.g. OBS Virtual Camera while OBS is closed): try the real ones.
        const result = await tryRealCameras();
        if (result.stream) stream = result.stream;
        else if (result.onlyVirtual) code = 'notfound'; // no real camera: treat as none
      }
      if (!stream) throw friendlyError(code, e);
    }

    await attach(video);
    return stream;
  }

  async function attach(video) {
    video.muted = true;
    video.playsInline = true;
    if (video.srcObject !== stream) video.srcObject = stream;
    try {
      await video.play();
    } catch (e) {
      // play() can reject if the element was hidden meanwhile; metadata still arrives.
    }
    await waitForMetadata(video);
  }

  /**
   * Pause the camera between guests: the tracks are disabled (no frames, and
   * most browsers switch the camera light off) but kept, so the next guest
   * does not trigger a new permission prompt.
   */
  function stop(video) {
    if (stream) stream.getVideoTracks().forEach(function (t) { t.enabled = false; });
    if (video) {
      video.pause();
      video.srcObject = null;
    }
  }

  /** Really turn the camera off (after an error, or when the page closes). */
  function release(video) {
    if (stream) {
      stream.getTracks().forEach(function (t) { t.stop(); });
      stream = null;
    }
    if (video) {
      video.pause();
      video.srcObject = null;
    }
  }

  function isRunning() {
    return isLive() && stream.getVideoTracks().some(function (t) { return t.enabled; });
  }

  window.addEventListener('pagehide', function () { release(); });

  /**
   * Grab the current video frame, cover-cropped to `aspect` (w / h) and
   * mirrored so it matches the on-screen preview.
   * @returns {HTMLCanvasElement}
   */
  function capture(video, aspect, maxWidth) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    let cw = vw;
    let ch = vw / aspect;
    if (ch > vh) { ch = vh; cw = vh * aspect; }
    const sx = (vw - cw) / 2;
    const sy = (vh - ch) / 2;

    const outW = Math.round(Math.min(cw, maxWidth || 1400));
    const outH = Math.round(outW / aspect);
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    ctx.translate(outW, 0);
    ctx.scale(-1, 1); // mirror like the preview
    ctx.drawImage(video, sx, sy, cw, ch, 0, 0, outW, outH);
    return canvas;
  }

  window.Camera = {
    start: start,
    stop: stop,
    release: release,
    capture: capture,
    isRunning: isRunning
  };
})();
