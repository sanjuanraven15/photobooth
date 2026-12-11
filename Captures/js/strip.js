/*
 * Photobooth kiosk — strip composition.
 *
 * Builds the final 600 × 1800 px strip (2 × 6 in at 300 dpi) on a canvas:
 *   1. fill the frame background
 *   2. frame.draw()      — decorations behind the photos
 *   3. the shots, cover-cropped into their slots (b&w is applied to the
 *      photos only, with ctx.filter — the frame keeps its colors)
 *   4. frame.drawOver()  — decorations on top of the photos
 *   5. frame.overlayPng  — optional PNG overlay from assets/frames/
 */
(function () {
  'use strict';

  const W = 600;
  const H = 1800;

  /** CSS filter strings, shared by the live camera preview and the final strip. */
  const FILTERS = {
    bw: 'grayscale(1) contrast(1.1)',
    color: 'none'
  };

  const PLACEHOLDER_FILL = '#6e6e6e';

  function shotCount() {
    return (typeof CONFIG !== 'undefined' && CONFIG.SHOTS) || 4;
  }

  /** Slot rectangles before per-slot insets (used for card/border drawing). */
  function baseSlots(frame, w, h, count) {
    const L = frame.slotLayout;
    const s = w / W;
    const n = count || shotCount();
    const mx = L.marginX * s;
    const mt = L.marginTop * s;
    const mb = L.marginBottom * s;
    const gap = L.gap * s;
    const slotW = w - mx * 2;
    const slotH = (h - mt - mb - gap * (n - 1)) / n;
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push({ x: mx, y: mt + i * (slotH + gap), w: slotW, h: slotH, r: (L.radius || 0) * s });
    }
    return out;
  }

  /** Final photo rectangles, with the frame's optional per-slot insets applied. */
  function getSlots(frame, w, h, count) {
    const s = w / W;
    const insets = frame.slotLayout.insets || [];
    return baseSlots(frame, w, h, count).map(function (r, i) {
      const k = insets[i];
      if (!k) return r;
      return {
        x: r.x + (k.left || 0) * s,
        y: r.y + (k.top || 0) * s,
        w: r.w - ((k.left || 0) + (k.right || 0)) * s,
        h: r.h - ((k.top || 0) + (k.bottom || 0)) * s,
        r: r.r
      };
    });
  }

  /**
   * Width / height of a regular photo slot of this frame. The camera preview
   * and the captured shots use this ratio, so what you see is what prints.
   */
  function slotAspect(frame) {
    const slots = getSlots(frame, W, H, shotCount());
    const r = slots[slots.length - 1]; // last slot never carries a special inset
    return r.w / r.h;
  }

  /* ----------------------------------------------------------- images */

  const overlayCache = new Map();

  function loadImage(src) {
    if (overlayCache.has(src)) return overlayCache.get(src);
    const p = new Promise(function (resolve) {
      const img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () {
        console.warn('[strip] frame overlay could not be loaded:', src);
        resolve(null);
      };
      img.src = src;
    });
    overlayCache.set(src, p);
    return p;
  }

  let fontsPromise = null;
  /** Make sure the canvas has the web fonts before drawing any text. */
  function fontsReady() {
    if (!fontsPromise) {
      if (!document.fonts || !document.fonts.load) {
        fontsPromise = Promise.resolve();
      } else {
        fontsPromise = Promise.all([
          document.fonts.load('40px "Gochi Hand"'),
          document.fonts.load('300 30px "Montserrat"'),
          document.fonts.load('400 30px "Montserrat"'),
          document.fonts.load('700 30px "Montserrat"')
        ]).catch(function () { /* fall back to system fonts */ });
      }
    }
    return fontsPromise;
  }

  /** Draw `src` (canvas / image / video) into rect `r`, cover-cropped and clipped. */
  function drawCover(ctx, src, r) {
    const sw = src.videoWidth || src.naturalWidth || src.width;
    const sh = src.videoHeight || src.naturalHeight || src.height;
    if (!sw || !sh) return;
    const target = r.w / r.h;
    let cw = sw;
    let ch = sw / target;
    if (ch > sh) { ch = sh; cw = sh * target; }
    const cx = (sw - cw) / 2;
    const cy = (sh - ch) / 2;
    ctx.save();
    Frames.roundRectPath(ctx, r.x, r.y, r.w, r.h, r.r);
    ctx.clip();
    ctx.drawImage(src, cx, cy, cw, ch, r.x, r.y, r.w, r.h);
    ctx.restore();
  }

  function drawPlaceholder(ctx, r) {
    ctx.save();
    Frames.roundRectPath(ctx, r.x, r.y, r.w, r.h, r.r);
    ctx.fillStyle = PLACEHOLDER_FILL;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#3c3c3c';
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Apply a CSS filter string to a copy of an image (one photo). Uses ctx.filter where the
   * browser has it (Chrome/Edge) and a pixel loop for b&w everywhere else.
   */
  function applyFilter(src, css) {
    const out = document.createElement('canvas');
    out.width = src.width;
    out.height = src.height;
    const ctx = out.getContext('2d');
    if (typeof ctx.filter === 'string') {
      ctx.filter = css;
      ctx.drawImage(src, 0, 0);
      ctx.filter = 'none';
      return out;
    }
    ctx.drawImage(src, 0, 0);
    if (css.indexOf('grayscale') !== -1) {
      const data = ctx.getImageData(0, 0, out.width, out.height);
      const d = data.data;
      for (let i = 0; i < d.length; i += 4) {
        let v = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
        v = (v - 128) * 1.1 + 128; // contrast(1.1)
        v = v < 0 ? 0 : v > 255 ? 255 : v;
        d[i] = d[i + 1] = d[i + 2] = v;
      }
      ctx.putImageData(data, 0, 0);
    }
    return out;
  }

  /**
   * Compose a strip.
   * @param {object} opts
   * @param {object} opts.frame    frame definition from frames.js
   * @param {Array}  [opts.shots]  canvases/images, one per slot (missing → grey placeholder)
   * @param {string} [opts.filter] 'bw' | 'color' | 'none' (default 'none')
   * @param {Date}   [opts.date]   date printed on the frame
   * @param {number} [opts.width]  output width (height is always 3 × width)
   * @returns {Promise<HTMLCanvasElement>}
   */
  async function compose(opts) {
    const frame = opts.frame;
    const date = opts.date || new Date();
    const w = opts.width || W;
    const h = w * (H / W);
    await Promise.all([fontsReady(), Frames.ready()]); // web fonts + company logo

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = frame.background || '#ffffff';
    ctx.fillRect(0, 0, w, h);

    const slots = getSlots(frame, w, h, shotCount());
    if (typeof frame.draw === 'function') frame.draw(ctx, w, h, date, slots);

    // The filter (b&w) is applied to the photos only — the frame keeps its colors.
    const css = FILTERS[opts.filter] || 'none';
    slots.forEach(function (r, i) {
      const shot = opts.shots && opts.shots[i];
      if (!shot) drawPlaceholder(ctx, r);
      else drawCover(ctx, css === 'none' ? shot : applyFilter(shot, css), r);
    });

    if (typeof frame.drawOver === 'function') frame.drawOver(ctx, w, h, date, slots);

    if (frame.overlayPng) {
      const img = await loadImage(frame.overlayPng);
      if (img) ctx.drawImage(img, 0, 0, w, h);
    }

    return canvas;
  }

  /**
   * The frame split into two layers for the video strip: `base` is what lies
   * behind the photos (background + draw), `top` what lies on top of them
   * (drawOver + PNG overlay, transparent elsewhere). Each video frame is then
   * base → 4 moving photos → top.
   * @returns {Promise<{base: HTMLCanvasElement, top: HTMLCanvasElement, slots: Array, w: number, h: number}>}
   */
  async function composeLayers(opts) {
    const frame = opts.frame;
    const date = opts.date || new Date();
    const w = opts.width || W;
    const h = w * (H / W);
    await Promise.all([fontsReady(), Frames.ready()]);
    const slots = getSlots(frame, w, h, shotCount());

    const base = document.createElement('canvas');
    base.width = w;
    base.height = h;
    const b = base.getContext('2d');
    b.fillStyle = frame.background || '#ffffff';
    b.fillRect(0, 0, w, h);
    if (typeof frame.draw === 'function') frame.draw(b, w, h, date, slots);

    const top = document.createElement('canvas');
    top.width = w;
    top.height = h;
    const t = top.getContext('2d');
    if (typeof frame.drawOver === 'function') frame.drawOver(t, w, h, date, slots);
    if (frame.overlayPng) {
      const img = await loadImage(frame.overlayPng);
      if (img) t.drawImage(img, 0, 0, w, h);
    }
    return { base: base, top: top, slots: slots, w: w, h: h };
  }

  /** Canvas → Blob (PNG by default). */
  function toBlob(canvas, type, quality) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (blob) resolve(blob);
        else reject(new Error('Could not encode the strip image.'));
      }, type || 'image/png', quality);
    });
  }

  /** ~200 px wide JPEG data URL (quality 0.7) for the localStorage history. */
  function makeThumb(canvas, width) {
    const tw = width || 200;
    const th = Math.round(tw * (canvas.height / canvas.width));
    const t = document.createElement('canvas');
    t.width = tw;
    t.height = th;
    const ctx = t.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, tw, th);
    return t.toDataURL('image/jpeg', 0.7);
  }

  let previewToken = 0;
  /**
   * Draw the frame preview (grey placeholder slots) into a visible canvas.
   * The current filter is applied with CSS on the element, not here.
   */
  async function renderPreview(target, frame) {
    const token = ++previewToken;
    const c = await compose({ frame: frame, shots: null, filter: 'none', width: 300 });
    if (token !== previewToken) return; // a newer frame was chosen meanwhile
    target.width = c.width;
    target.height = c.height;
    target.getContext('2d').drawImage(c, 0, 0);
  }

  window.Strip = {
    W: W,
    H: H,
    FILTERS: FILTERS,
    baseSlots: baseSlots,
    getSlots: getSlots,
    slotAspect: slotAspect,
    compose: compose,
    composeLayers: composeLayers,
    drawCover: drawCover,
    applyFilter: applyFilter,
    toBlob: toBlob,
    makeThumb: makeThumb,
    renderPreview: renderPreview,
    fontsReady: fontsReady
  };
})();
