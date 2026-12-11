/*
 * Photobooth kiosk — moving strip (MP4 video).
 *
 * 1. createClip(): during the WHOLE countdown before every photo, small frames
 *    of the camera are grabbed (10 per second, mirrored and cropped like the
 *    photo), so each photo gets a clip of everything that led up to it.
 * 2. render(): the guest's frame is drawn once (layers from Strip), then each
 *    slot plays its clip in fast-forward (VIDEO_SPEED × faster), ends on the
 *    real photo for a moment and starts again: a loop. The canvas is recorded
 *    with MediaRecorder at the strip's 600 × 1800 size. MP4 (H.264) is used
 *    where the browser can record it (Chrome / Edge 2024+, Safari); otherwise
 *    WebM.
 *
 * Exposed as window.BoothVideo.
 */
(function () {
  'use strict';

  const CFG = typeof CONFIG !== 'undefined' ? CONFIG : {};

  const CLIP_FPS = 10;                         // camera frames grabbed per second
  const CLIP_MAX_SECONDS = 8;                  // safety cap per photo (long countdowns)
  const CLIP_WIDTH = 360;                      // clip frame width in px (slots are ~520 px wide)
  const SPEED = CFG.VIDEO_SPEED || 3;          // fast-forward: 3 = three times faster
  const OUT_FPS = Math.min(60, CLIP_FPS * SPEED); // every grabbed frame is shown once → SPEED × faster
  const HOLD_SECONDS = 0.5;                    // each loop ends on the real photo this long
  const VIDEO_SECONDS = CFG.VIDEO_SECONDS || 6; // length of the video file
  const BITRATE = 4000000;                     // 4 Mbit/s → a 6 s video is about 3 MB

  // Best first. avc1.xx0028 = H.264 level 4.0, needed for a 600 × 1800 picture.
  const FORMATS = [
    { mime: 'video/mp4;codecs=avc1.640028', ext: 'mp4' },
    { mime: 'video/mp4;codecs=avc1.4D0028', ext: 'mp4' },
    { mime: 'video/mp4;codecs=avc1.42E028', ext: 'mp4' },
    { mime: 'video/mp4;codecs=avc1', ext: 'mp4' },
    { mime: 'video/mp4', ext: 'mp4' },
    { mime: 'video/webm;codecs=vp9', ext: 'webm' },
    { mime: 'video/webm;codecs=vp8', ext: 'webm' },
    { mime: 'video/webm', ext: 'webm' }
  ];

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function formats() {
    if (typeof window.MediaRecorder !== 'function' || !MediaRecorder.isTypeSupported) return [];
    return FORMATS.filter(function (f) { return MediaRecorder.isTypeSupported(f.mime); });
  }

  function isSupported() {
    const c = document.createElement('canvas');
    return typeof c.captureStream === 'function' && formats().length > 0;
  }

  /**
   * Records the camera while running (start → stop), up to CLIP_MAX_SECONDS.
   * @param {HTMLVideoElement} video  the live camera preview
   * @param {number} aspect           slot width / height (same crop as the photo)
   */
  function createClip(video, aspect) {
    const max = Math.round(CLIP_FPS * CLIP_MAX_SECONDS);
    const width = CLIP_WIDTH;
    const height = Math.round(width / aspect);
    const frames = [];
    let timer = null;

    function grab() {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh || frames.length >= max) return;
      let cw = vw;
      let ch = vw / aspect;
      if (ch > vh) { ch = vh; cw = vh * aspect; }
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      const ctx = c.getContext('2d');
      ctx.setTransform(-1, 0, 0, 1, width, 0); // mirror like the preview and the photo
      ctx.drawImage(video, (vw - cw) / 2, (vh - ch) / 2, cw, ch, 0, 0, width, height);
      frames.push(c);
    }

    return {
      start: function () {
        if (timer) return;
        grab();
        timer = setInterval(grab, 1000 / CLIP_FPS);
      },
      /** Stop and hand back the frames, oldest first. */
      stop: function () {
        clearInterval(timer);
        timer = null;
        return frames.slice();
      }
    };
  }

  /** Record `draw(step)` for `steps` frames at OUT_FPS with one format. */
  function record(canvas, format, steps, draw) {
    return new Promise(function (resolve, reject) {
      let stream;
      let recorder;
      try {
        stream = canvas.captureStream(OUT_FPS);
        recorder = new MediaRecorder(stream, { mimeType: format.mime, videoBitsPerSecond: BITRATE });
      } catch (e) {
        if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
        reject(e);
        return;
      }
      const chunks = [];
      let failed = null;
      recorder.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      recorder.onerror = function (e) { failed = (e && e.error) || new Error('recording failed'); };
      recorder.onstop = function () {
        stream.getTracks().forEach(function (t) { t.stop(); });
        const type = format.mime.split(';')[0];
        const blob = new Blob(chunks, { type: type });
        if (failed || !blob.size) reject(failed || new Error('the video came out empty'));
        else resolve({ blob: blob, ext: format.ext, mime: type });
      };

      (async function () {
        draw(0);
        recorder.start(1000);
        const frameMs = 1000 / OUT_FPS;
        const t0 = performance.now();
        for (let s = 1; s < steps && !failed; s++) {
          const wait = t0 + s * frameMs - performance.now();
          if (wait > 0) await sleep(wait);
          draw(s);
        }
        await sleep(frameMs * 2); // let the last frame reach the encoder
        if (recorder.state !== 'inactive') recorder.stop();
      })().catch(function (e) {
        failed = e;
        if (recorder.state !== 'inactive') recorder.stop();
      });
    });
  }

  /**
   * Make the moving strip.
   * @param {object} job
   * @param {object} job.frame    frame definition
   * @param {Date}   job.date
   * @param {string} job.filter   'bw' | 'color'
   * @param {Array<HTMLCanvasElement[]>} job.clips   one frame list per photo
   * @param {HTMLCanvasElement[]} job.stills         the 4 photos (end of each loop)
   * @returns {Promise<{blob: Blob, ext: string, mime: string}>}
   */
  async function render(job) {
    const list = formats();
    if (!list.length) throw new Error('This browser cannot record video.');

    const layers = await Strip.composeLayers({ frame: job.frame, date: job.date });
    const css = Strip.FILTERS[job.filter] || 'none';
    const canvas = document.createElement('canvas');
    canvas.width = layers.w;
    canvas.height = layers.h;
    const ctx = canvas.getContext('2d');
    // b&w on the photos only: ctx.filter where supported, else convert the frames once
    const liveFilter = css !== 'none' && typeof ctx.filter === 'string';
    const convert = css !== 'none' && !liveFilter;

    // Each slot: its whole countdown, then the real photo held for a moment.
    const hold = Math.max(1, Math.round(HOLD_SECONDS * OUT_FPS));
    const loops = layers.slots.map(function (r, i) {
      let frames = (job.clips[i] || []).slice();
      let still = job.stills[i] || frames[frames.length - 1];
      if (convert) {
        frames = frames.map(function (c) { return Strip.applyFilter(c, css); });
        if (still) still = Strip.applyFilter(still, css);
      }
      const seq = frames.slice();
      for (let k = 0; k < hold && still; k++) seq.push(still);
      return seq;
    });
    const steps = Math.round(VIDEO_SECONDS * OUT_FPS);

    function draw(step) {
      ctx.drawImage(layers.base, 0, 0);
      if (liveFilter) ctx.filter = css;
      layers.slots.forEach(function (r, i) {
        const seq = loops[i];
        if (seq.length) Strip.drawCover(ctx, seq[step % seq.length], r); // each slot loops on its own
      });
      if (liveFilter) ctx.filter = 'none';
      ctx.drawImage(layers.top, 0, 0);
    }

    let lastError = null;
    for (const format of list) {
      try {
        return await record(canvas, format, steps, draw);
      } catch (e) {
        lastError = e; // e.g. this H.264 profile is listed but the encoder refuses it: try the next
        console.warn('[video] recording as ' + format.mime + ' failed:', e);
      }
    }
    throw lastError || new Error('Could not record the video.');
  }

  window.BoothVideo = {
    isSupported: isSupported,
    formats: formats,
    createClip: createClip,
    render: render,
    SPEED: SPEED
  };
})();
