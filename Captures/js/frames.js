/*
 * Photobooth kiosk — frame definitions.
 *
 * Every frame is drawn in code on a 600 × 1800 canvas (2 × 6 in at 300 dpi).
 * All frames carry the company logo + name (CONFIG.COMPANY_LOGO / COMPANY_NAME)
 * in the footer. A frame object looks like this:
 *
 *   {
 *     id:         'candy-cane',             // unique, stored with each strip
 *     name:       'candy cane',             // shown under the preview
 *     background: '#ffffff',                // canvas fill before anything else
 *     slotLayout: {                         // in 600-px-wide units
 *       marginX, marginTop, marginBottom,   // outer margins around the 4 slots
 *       gap,                                // space between slots
 *       radius,                             // photo corner radius
 *       insets: [ {top,right,bottom,left} ] // optional per-slot shrink (e.g. polaroid)
 *     },
 *     draw(ctx, w, h, date, slots)          // drawn BEHIND the photos
 *     drawOver(ctx, w, h, date, slots)      // optional, drawn ON TOP of the photos
 *     overlayPng: 'assets/frames/x.png'     // optional full-size PNG drawn last
 *   }
 *
 * `slots` is the array of photo rectangles {x, y, w, h, r} in canvas pixels,
 * already scaled to the canvas size (w / 600). Only the photos get the b&w
 * filter; frames always keep their colors.
 *
 * Custom PNG frames: export a transparent 600 × 1800 PNG into assets/frames/
 * and register it at the bottom of this file with Frames.registerPngFrame().
 */
(function () {
  'use strict';

  const CFG = typeof CONFIG !== 'undefined' ? CONFIG : {};
  const COMPANY_NAME = CFG.COMPANY_NAME || 'FUJI-HAYA ELECTRIC CORP. OF PHILS.';
  const COMPANY_LOGO = CFG.COMPANY_LOGO || 'assets/images/logo.png';

  const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY',
    'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

  // Font stacks used inside the canvas (must match the @font-face names in style.css).
  const FONT_HAND = '"Gochi Hand", "Patrick Hand", "Ink Free", "Segoe Print", "Chalkboard SE", "Comic Sans MS", cursive';
  const FONT_SANS = '"Montserrat", "Century Gothic", "Avenir Next", "Segoe UI", Arial, sans-serif';

  /* ------------------------------------------------------------ logo */

  let logoImg = null;
  let logoPromise = null;

  /** Load the company logo once. Resolves even if the file is missing. */
  function ready() {
    if (!logoPromise) {
      logoPromise = new Promise(function (resolve) {
        const img = new Image();
        img.onload = function () { logoImg = img; resolve(); };
        img.onerror = function () {
          console.warn('[frames] company logo could not be loaded:', COMPANY_LOGO);
          resolve();
        };
        img.src = COMPANY_LOGO;
      });
    }
    return logoPromise;
  }

  /* --------------------------------------------------------- helpers */

  /** "11 DECEMBER, 2026" */
  function formatDate(d) {
    return d.getDate() + ' ' + MONTHS[d.getMonth()] + ', ' + d.getFullYear();
  }

  /** "11.12.2026" */
  function shortDate(d) {
    const pad = (n) => String(n).padStart(2, '0');
    return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
  }

  /** Small deterministic PRNG so decorations look the same on every strip. */
  function seeded(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Rounded rectangle path (does not fill or stroke). */
  function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r || 0, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.arcTo(x + w, y, x + w, y + rr, rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
    ctx.lineTo(x + rr, y + h);
    ctx.arcTo(x, y + h, x, y + h - rr, rr);
    ctx.lineTo(x, y + rr);
    ctx.arcTo(x, y, x + rr, y, rr);
    ctx.closePath();
  }

  /** Centered text; letterSpacing is applied where the browser supports it. */
  function centerText(ctx, text, x, y, font, color, spacing) {
    ctx.save();
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if ('letterSpacing' in ctx) ctx.letterSpacing = spacing || '0px';
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  /** Split a name into two lines of similar length ("FUJI-HAYA ELECTRIC" / "CORP. OF PHILS."). */
  function twoLines(text) {
    const words = text.split(/\s+/);
    if (words.length < 2) return [text];
    let best = [text];
    let bestLen = Infinity;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(' ');
      const b = words.slice(i).join(' ');
      const len = Math.max(a.length, b.length);
      if (len < bestLen) { bestLen = len; best = [a, b]; }
    }
    return best;
  }

  /**
   * Company badge across the full width of the strip: logo on the left, the
   * name in two bold lines filling the rest of the row (lines centered on each
   * other). The row is centered on (w / 2, cy) and is maxW wide.
   */
  function drawBrand(ctx, w, cy, color, maxW) {
    const s = w / 600;
    const rowW = maxW || w - 56 * s;
    const size = logoImg ? 100 * s : 0;
    const gap = logoImg ? 18 * s : 0;
    const lines = twoLines(COMPANY_NAME);
    ctx.save();
    // measure at a base size, then grow the font so the text fills the row
    const base = 26 * s;
    const spacing = function (px) { return px * 0.04 + 'px'; };
    ctx.font = '700 ' + base + 'px ' + FONT_SANS;
    if ('letterSpacing' in ctx) ctx.letterSpacing = spacing(base);
    const baseW = Math.max.apply(null, lines.map(function (l) { return ctx.measureText(l).width; }));
    const avail = rowW - size - gap;
    const maxFont = (lines.length > 1 ? 44 : 56) * s; // stay inside the footer's height
    const fontPx = Math.min(maxFont, (base * avail) / baseW);
    const textW = (baseW * fontPx) / base;
    const lineH = fontPx * 1.18;
    let x = w / 2 - (size + gap + textW) / 2;
    if (logoImg) {
      ctx.drawImage(logoImg, x, cy - size / 2, size, size);
      x += size + gap;
    }
    ctx.font = '700 ' + fontPx + 'px ' + FONT_SANS;
    if ('letterSpacing' in ctx) ctx.letterSpacing = spacing(fontPx);
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lines.forEach(function (l, i) {
      ctx.fillText(l, x + textW / 2, cy + (i - (lines.length - 1) / 2) * lineH);
    });
    ctx.restore();
  }

  /**
   * Shared footer: greeting (handwritten), optional date, company badge.
   * The footer lives in the bottom 250 px (every frame uses marginBottom 250).
   */
  function footer(ctx, w, h, date, o) {
    const s = w / 600;
    if (o.greeting) centerText(ctx, o.greeting, w / 2, h - 200 * s, 56 * s + 'px ' + FONT_HAND, o.greetColor);
    if (o.showDate !== false) {
      centerText(ctx, formatDate(date), w / 2, h - 150 * s, '700 ' + 18 * s + 'px ' + FONT_SANS, o.dateColor || o.greetColor, 3 * s + 'px');
    }
    drawBrand(ctx, w, h - 78 * s, o.brandColor, o.maxW);
  }

  /** Doodle-style white photo borders behind every slot. */
  function photoBorders(ctx, slots, pad, radius, fill, stroke, strokeW) {
    ctx.save();
    slots.forEach(function (r) {
      roundRectPath(ctx, r.x - pad, r.y - pad, r.w + pad * 2, r.h + pad * 2, radius);
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke) {
        ctx.lineWidth = strokeW;
        ctx.strokeStyle = stroke;
        ctx.stroke();
      }
    });
    ctx.restore();
  }

  /* ----------------------------------------------------- doodles */

  /** Spiky holly leaf starting at (x, y), pointing along `angle`. */
  function hollyLeaf(ctx, x, y, len, angle) {
    const w = len * 0.36;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    const n = 3;
    for (let i = 1; i <= n; i++) {
      const x0 = (len * (i - 1)) / n;
      const x1 = (len * i) / n;
      const yy = i === n ? 0 : -w * (i === 1 ? 0.9 : 0.8);
      ctx.quadraticCurveTo((x0 + x1) / 2, -w * 0.35, x1, yy);
    }
    for (let i = n; i >= 1; i--) {
      const x1 = (len * (i - 1)) / n;
      const x0 = (len * i) / n;
      const yy = i === 1 ? 0 : w * (i === 2 ? 0.9 : 0.8);
      ctx.quadraticCurveTo((x0 + x1) / 2, w * 0.35, x1, yy);
    }
    ctx.closePath();
    ctx.fillStyle = '#1f7a3a';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#0c3318';
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(len * 0.06, 0);
    ctx.quadraticCurveTo(len * 0.5, -w * 0.08, len * 0.9, 0);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  /** Two holly leaves with three berries, centred on (x, y). */
  function hollyCluster(ctx, x, y, size, angle) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle || 0);
    hollyLeaf(ctx, 0, 0, size, -0.35);
    hollyLeaf(ctx, 0, 0, size, Math.PI + 0.35);
    const r = size * 0.13;
    [[-r * 0.9, -r * 0.7], [r * 0.9, -r * 0.6], [0, r * 0.75]].forEach(function (p) {
      ctx.beginPath();
      ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
      ctx.fillStyle = '#d7192a';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#5c0b12';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p[0] - r * 0.35, p[1] - r * 0.35, r * 0.25, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fill();
    });
    ctx.restore();
  }

  /** Peppermint candy: white disc with red wedges and an ink outline. */
  function peppermint(ctx, x, y, r) {
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.fillStyle = '#d3202f';
    for (let i = 0; i < 8; i += 2) {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      // slightly curved wedge for a swirl look
      const a0 = (i * Math.PI) / 4;
      const a1 = ((i + 1) * Math.PI) / 4;
      ctx.quadraticCurveTo(Math.cos(a0 + 0.5) * r * 0.6, Math.sin(a0 + 0.5) * r * 0.6, Math.cos(a1) * r * 0.94, Math.sin(a1) * r * 0.94);
      ctx.arc(0, 0, r * 0.94, a1, a1 + Math.PI / 4);
      ctx.closePath();
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(2, r * 0.08);
    ctx.strokeStyle = '#111';
    ctx.stroke();
    ctx.restore();
  }

  /** Six-armed doodle snowflake. */
  function snowflake(ctx, x, y, r, alpha) {
    ctx.save();
    ctx.translate(x, y);
    ctx.strokeStyle = 'rgba(255,255,255,' + alpha + ')';
    ctx.lineWidth = Math.max(1.5, r * 0.13);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let k = 0; k < 6; k++) {
      ctx.rotate(Math.PI / 3);
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -r);
      ctx.moveTo(0, -r * 0.55);
      ctx.lineTo(-r * 0.25, -r * 0.8);
      ctx.moveTo(0, -r * 0.55);
      ctx.lineTo(r * 0.25, -r * 0.8);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** Five-pointed star. */
  function star(ctx, x, y, r, color, angle) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle || 0);
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 === 0 ? r : r * 0.45;
      const a = (i * Math.PI) / 5 - Math.PI / 2;
      ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }

  /** One glowing light bulb hanging from (x, y). */
  function bulb(ctx, x, y, size, color, angle) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.fillStyle = '#3a3a3a';
    ctx.fillRect(-size * 0.2, 0, size * 0.4, size * 0.34);
    ctx.beginPath();
    ctx.ellipse(0, size * 0.34 + size * 0.5, size * 0.34, size * 0.52, 0, 0, Math.PI * 2);
    ctx.shadowColor = color;
    ctx.shadowBlur = size * 0.9;
    ctx.fillStyle = color;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = Math.max(1.5, size * 0.07);
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(-size * 0.1, size * 0.62, size * 0.07, size * 0.16, 0.3, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.fill();
    ctx.restore();
  }

  /** A sagging wire from x0 to x1 at height y with `count` coloured bulbs. */
  function lightString(ctx, x0, x1, y, sag, count, size, offset) {
    const colors = ['#ff4d4d', '#ffd54a', '#4dabff', '#6fe08a', '#ff8ad8'];
    const cx = (x0 + x1) / 2;
    const cy = y + sag * 2;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.quadraticCurveTo(cx, cy, x1, y);
    ctx.lineWidth = Math.max(2, size * 0.1);
    ctx.strokeStyle = '#1b1b1b';
    ctx.stroke();
    ctx.restore();
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      const px = (1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * cx + t * t * x1;
      const py = (1 - t) * (1 - t) * y + 2 * (1 - t) * t * cy + t * t * y;
      bulb(ctx, px, py, size, colors[(i + (offset || 0)) % colors.length], i % 2 ? 0.25 : -0.25);
    }
  }

  /** Hanging Christmas bauble on a string from the top edge. */
  function bauble(ctx, x, len, r, color, s) {
    ctx.save();
    ctx.strokeStyle = '#6b5531';
    ctx.lineWidth = 2 * s;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, len);
    ctx.stroke();
    ctx.fillStyle = '#d4a537';
    ctx.fillRect(x - r * 0.3, len, r * 0.6, r * 0.32);
    const cy = len + r * 0.3 + r;
    ctx.beginPath();
    ctx.arc(x, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = 'rgba(255, 226, 140, 0.85)';
    ctx.fillRect(x - r, cy - r * 0.16, r * 2, r * 0.32);
    ctx.restore();
    ctx.lineWidth = 3 * s;
    ctx.strokeStyle = '#111';
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(x - r * 0.38, cy - r * 0.4, r * 0.14, r * 0.26, 0.6, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.fill();
    ctx.restore();
  }

  /** Little pine tree standing on (x, y). */
  function pine(ctx, x, y, hgt, color) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = '#0b2a1f';
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    for (let i = 0; i < 3; i++) {
      const top = y - hgt + i * hgt * 0.24;
      const half = hgt * (0.22 + i * 0.1);
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x + half, top + hgt * 0.42);
      ctx.lineTo(x - half, top + hgt * 0.42);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = '#5b3a1e';
    ctx.fillRect(x - hgt * 0.05, y - hgt * 0.06, hgt * 0.1, hgt * 0.1);
    ctx.restore();
  }

  /* ---------------------------------------------------------- frames */

  // Every frame keeps a 250-px footer for greeting + company badge.
  const FOOT = 250;

  const FRAMES = [
    /* 1 ------------------------------------------------ christmas red */
    {
      id: 'christmas-red',
      name: 'christmas red',
      background: '#b81d2b',
      slotLayout: {
        marginX: 40, marginTop: 40, marginBottom: FOOT, gap: 28, radius: 4,
        // first slot is a polaroid: the photo sits inside a white card with a date under it
        insets: [{ top: 24, right: 28, bottom: 70, left: 28 }]
      },
      draw: function (ctx, w, h, date, slots) {
        const s = w / 600;
        const rnd = seeded(1225);
        for (let i = 0; i < 160; i++) {
          ctx.beginPath();
          ctx.arc(rnd() * w, rnd() * h, (1.5 + rnd() * 3.5) * s, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255,255,255,' + (0.25 + rnd() * 0.35) + ')';
          ctx.fill();
        }
        // green hill band holding the footer
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(0, h - 232 * s);
        for (let x = 0; x <= w; x += 60 * s) ctx.quadraticCurveTo(x + 30 * s, h - 252 * s, x + 60 * s, h - 232 * s);
        ctx.lineTo(w, h);
        ctx.lineTo(0, h);
        ctx.closePath();
        ctx.fillStyle = '#1d6b35';
        ctx.fill();
        ctx.lineWidth = 4 * s;
        ctx.strokeStyle = '#0c3318';
        ctx.stroke();
        ctx.restore();
        // white borders; the first one is a polaroid card
        Strip.baseSlots(this, w, h, slots.length).forEach(function (r, i) {
          ctx.save();
          ctx.shadowColor = 'rgba(0,0,0,0.35)';
          ctx.shadowBlur = 14 * s;
          ctx.shadowOffsetY = 6 * s;
          ctx.fillStyle = '#ffffff';
          if (i === 0) ctx.fillRect(r.x, r.y, r.w, r.h);
          else { roundRectPath(ctx, r.x - 8 * s, r.y - 8 * s, r.w + 16 * s, r.h + 16 * s, 10 * s); ctx.fill(); }
          ctx.restore();
        });
        const p = slots[0];
        centerText(ctx, formatDate(date), p.x + p.w / 2, p.y + p.h + 36 * s,
          '700 ' + 22 * s + 'px ' + FONT_SANS, '#c0182a', 2 * s + 'px');
      },
      drawOver: function (ctx, w, h, date, slots) {
        const s = w / 600;
        const full = Strip.baseSlots(this, w, h, slots.length);
        hollyCluster(ctx, full[0].x + 20 * s, full[0].y + 18 * s, 118 * s, -0.5);
        hollyCluster(ctx, full[1].x + full[1].w - 14 * s, full[1].y + 20 * s, 104 * s, 0.6);
        hollyCluster(ctx, full[2].x + 14 * s, full[2].y + full[2].h - 18 * s, 104 * s, -0.3);
        hollyCluster(ctx, full[3].x + full[3].w - 20 * s, full[3].y + full[3].h - 14 * s, 110 * s, 0.2);
        footer(ctx, w, h, date, { greeting: 'merry christmas!', greetColor: '#ffffff', showDate: false, brandColor: '#ffffff' });
      }
    },

    /* 2 --------------------------------------------------- candy cane */
    {
      id: 'candy-cane',
      name: 'candy cane',
      background: '#ffffff',
      slotLayout: { marginX: 46, marginTop: 46, marginBottom: FOOT, gap: 34, radius: 10 },
      draw: function (ctx, w, h, date, slots) {
        const s = w / 600;
        // diagonal red candy stripes over the whole card
        ctx.save();
        ctx.translate(w / 2, h / 2);
        ctx.rotate(-Math.PI / 4);
        ctx.fillStyle = '#d3202f';
        for (let x = -h; x < h; x += 72 * s) ctx.fillRect(x, -h, 34 * s, h * 2);
        ctx.restore();
        photoBorders(ctx, slots, 12 * s, 18 * s, '#ffffff', '#111', 3 * s);
        // white footer panel
        ctx.save();
        roundRectPath(ctx, 28 * s, h - 232 * s, w - 56 * s, 206 * s, 22 * s);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.lineWidth = 3 * s;
        ctx.strokeStyle = '#111';
        ctx.stroke();
        ctx.restore();
      },
      drawOver: function (ctx, w, h, date, slots) {
        const s = w / 600;
        peppermint(ctx, slots[0].x + 6 * s, slots[0].y + 6 * s, 40 * s);
        peppermint(ctx, slots[1].x + slots[1].w - 6 * s, slots[1].y + slots[1].h - 6 * s, 34 * s);
        peppermint(ctx, slots[2].x + 4 * s, slots[2].y + slots[2].h - 8 * s, 30 * s);
        peppermint(ctx, slots[3].x + slots[3].w - 6 * s, slots[3].y + 8 * s, 36 * s);
        footer(ctx, w, h, date, { greeting: 'sweet holidays!', greetColor: '#d3202f', dateColor: '#555', brandColor: '#1418b8', maxW: w - 100 * s });
      }
    },

    /* 3 ---------------------------------------------- christmas lights */
    {
      id: 'christmas-lights',
      name: 'christmas lights',
      background: '#0f3d24',
      slotLayout: { marginX: 40, marginTop: 56, marginBottom: FOOT, gap: 40, radius: 6 },
      draw: function (ctx, w, h, date, slots) {
        const s = w / 600;
        const rnd = seeded(77);
        for (let i = 0; i < 55; i++) {
          star(ctx, rnd() * w, rnd() * h, (4 + rnd() * 7) * s, 'rgba(255, 214, 107,' + (0.35 + rnd() * 0.5) + ')', rnd() * 2);
        }
        photoBorders(ctx, slots, 8 * s, 10 * s, '#fff8e7', null, 0);
      },
      drawOver: function (ctx, w, h, date, slots) {
        const s = w / 600;
        // strings of lights at the top, in every gap and above the footer
        lightString(ctx, -10 * s, w + 10 * s, 10 * s, 12 * s, 7, 26 * s, 0);
        for (let i = 0; i < slots.length - 1; i++) {
          const y = slots[i].y + slots[i].h + 6 * s;
          lightString(ctx, -10 * s, w + 10 * s, y, 8 * s, 7, 22 * s, i + 1);
        }
        const last = slots[slots.length - 1];
        lightString(ctx, -10 * s, w + 10 * s, last.y + last.h + 6 * s, 8 * s, 7, 22 * s, 3);
        footer(ctx, w, h, date, { greeting: 'happy holidays!', greetColor: '#ffd36b', dateColor: '#f3e7c4', brandColor: '#ffffff' });
      }
    },

    /* 4 --------------------------------------------------- snowy night */
    {
      id: 'snowy-night',
      name: 'snowy night',
      background: '#0b1a36',
      slotLayout: { marginX: 40, marginTop: 40, marginBottom: FOOT, gap: 28, radius: 6 },
      draw: function (ctx, w, h, date, slots) {
        const s = w / 600;
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, '#0b1a36');
        g.addColorStop(1, '#244a86');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
        const rnd = seeded(2512);
        for (let i = 0; i < 45; i++) snowflake(ctx, rnd() * w, rnd() * (h - 240 * s), (7 + rnd() * 12) * s, 0.35 + rnd() * 0.5);
        for (let i = 0; i < 120; i++) {
          ctx.beginPath();
          ctx.arc(rnd() * w, rnd() * h, (1.2 + rnd() * 2.5) * s, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255,255,255,' + (0.3 + rnd() * 0.5) + ')';
          ctx.fill();
        }
        photoBorders(ctx, slots, 6 * s, 10 * s, '#ffffff', null, 0);
        // snow drift that carries the footer
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(0, h - 228 * s);
        ctx.bezierCurveTo(w * 0.25, h - 262 * s, w * 0.45, h - 214 * s, w * 0.62, h - 236 * s);
        ctx.bezierCurveTo(w * 0.8, h - 258 * s, w * 0.9, h - 226 * s, w, h - 240 * s);
        ctx.lineTo(w, h);
        ctx.lineTo(0, h);
        ctx.closePath();
        ctx.fillStyle = '#f7fbff';
        ctx.fill();
        ctx.lineWidth = 3 * s;
        ctx.strokeStyle = '#9fb4d6';
        ctx.stroke();
        ctx.restore();
        pine(ctx, 36 * s, h - 222 * s, 70 * s, '#1e5a40');
        pine(ctx, w - 40 * s, h - 232 * s, 86 * s, '#1e5a40');
      },
      drawOver: function (ctx, w, h, date) {
        footer(ctx, w, h, date, { greeting: 'let it snow!', greetColor: '#16305e', dateColor: '#4a6491', brandColor: '#16305e' });
      }
    },

    /* 5 ------------------------------------------------ gold ornaments */
    {
      id: 'gold-ornaments',
      name: 'gold ornaments',
      background: '#fbf3e4',
      slotLayout: { marginX: 40, marginTop: 150, marginBottom: FOOT, gap: 24, radius: 8 },
      draw: function (ctx, w, h, date, slots) {
        const s = w / 600;
        const rnd = seeded(1224);
        for (let i = 0; i < 70; i++) {
          star(ctx, rnd() * w, rnd() * h, (3 + rnd() * 7) * s, 'rgba(212, 165, 55,' + (0.35 + rnd() * 0.5) + ')', rnd() * 2);
        }
        photoBorders(ctx, slots, 9 * s, 14 * s, '#ffffff', '#d4a537', 3 * s);
        // hanging baubles across the top
        const colors = ['#c62828', '#d4a537', '#1b7a3e', '#c62828', '#d4a537', '#1b7a3e'];
        const lens = [40, 72, 30, 62, 36, 78];
        for (let i = 0; i < 6; i++) {
          bauble(ctx, (56 + i * 98) * s, lens[i] * s, (22 + (i % 3) * 3) * s, colors[i], s);
        }
      },
      drawOver: function (ctx, w, h, date, slots) {
        const s = w / 600;
        star(ctx, slots[0].x + slots[0].w - 10 * s, slots[0].y + 8 * s, 26 * s, '#d4a537', 0.2);
        star(ctx, slots[3].x + 10 * s, slots[3].y + slots[3].h - 8 * s, 22 * s, '#d4a537', -0.3);
        footer(ctx, w, h, date, { greeting: "season's greetings", greetColor: '#b71c1c', dateColor: '#8a6a2a', brandColor: '#1418b8' });
      }
    },

    /* 6 --------------------------------------------------- classic white */
    {
      id: 'classic-white',
      name: 'classic white',
      background: '#fbfbf8',
      slotLayout: { marginX: 36, marginTop: 36, marginBottom: FOOT, gap: 22, radius: 0 },
      draw: function () { /* plain white card */ },
      drawOver: function (ctx, w, h, date, slots) {
        const s = w / 600;
        ctx.save();
        ctx.lineWidth = 3 * s;
        ctx.strokeStyle = '#111';
        slots.forEach(function (r) { ctx.strokeRect(r.x, r.y, r.w, r.h); });
        ctx.restore();
        footer(ctx, w, h, date, { greeting: 'photobooth', greetColor: '#111', dateColor: '#555', brandColor: '#1418b8' });
      }
    },

    /* 7 -------------------------------------------------- film negative */
    {
      id: 'film-negative',
      name: 'film negative',
      background: '#17120e',
      slotLayout: { marginX: 92, marginTop: 60, marginBottom: FOOT, gap: 32, radius: 6 },
      draw: function (ctx, w, h) {
        const s = w / 600;
        ctx.save();
        ctx.fillStyle = '#efe6d4';
        for (let y = 22 * s; y < h - 30 * s; y += 66 * s) {
          roundRectPath(ctx, 22 * s, y, 38 * s, 30 * s, 6 * s);
          ctx.fill();
          roundRectPath(ctx, w - 60 * s, y, 38 * s, 30 * s, 6 * s);
          ctx.fill();
        }
        ctx.restore();
      },
      drawOver: function (ctx, w, h, date, slots) {
        const s = w / 600;
        ctx.save();
        ctx.fillStyle = '#e8892b';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        slots.forEach(function (r, i) {
          ctx.save();
          ctx.translate(76 * s, r.y + r.h / 2);
          ctx.rotate(-Math.PI / 2);
          ctx.font = '700 ' + 18 * s + 'px ' + FONT_SANS;
          ctx.fillText('▸ ' + (i * 2 + 1) + '   ' + (i * 2 + 1) + 'A', 0, 0);
          ctx.restore();
          ctx.save();
          ctx.translate(w - 76 * s, r.y + r.h / 2);
          ctx.rotate(Math.PI / 2);
          ctx.font = '700 ' + 15 * s + 'px ' + FONT_SANS;
          if ('letterSpacing' in ctx) ctx.letterSpacing = 3 * s + 'px';
          ctx.fillText('SAFETY FILM 400', 0, 0);
          ctx.restore();
        });
        ctx.restore();
        footer(ctx, w, h, date, { greeting: '', dateColor: '#e8892b', brandColor: '#f3ece0', maxW: w - 140 * s });
      }
    }
  ];

  /**
   * Register a frame whose look comes from a transparent PNG in assets/frames/.
   * The PNG is stretched over the whole 600 × 1800 strip after the photos are
   * drawn, so leave the photo areas transparent and match `slotLayout` to them.
   */
  function registerPngFrame(def) {
    if (!def || !def.id || !def.overlayPng) {
      console.warn('[frames] registerPngFrame needs at least { id, overlayPng }');
      return;
    }
    FRAMES.push({
      id: def.id,
      name: def.name || def.id,
      background: def.background || '#ffffff',
      slotLayout: def.slotLayout || { marginX: 36, marginTop: 36, marginBottom: FOOT, gap: 24, radius: 0 },
      draw: def.draw || function () {},
      drawOver: def.drawOver,
      overlayPng: def.overlayPng
    });
  }

  function byId(id) {
    return FRAMES.find(function (f) { return f.id === id; }) || FRAMES[0];
  }

  window.Frames = {
    list: FRAMES,
    byId: byId,
    ready: ready,
    registerPngFrame: registerPngFrame,
    drawBrand: drawBrand,
    formatDate: formatDate,
    shortDate: shortDate,
    roundRectPath: roundRectPath,
    FONT_HAND: FONT_HAND,
    FONT_SANS: FONT_SANS
  };

  /*
   * Custom PNG frames go here, one call per frame, for example:
   *
   *   Frames.registerPngFrame({
   *     id: 'my-party',
   *     name: 'party time',
   *     overlayPng: 'assets/frames/my-party.png',
   *     background: '#ffffff',
   *     slotLayout: { marginX: 36, marginTop: 36, marginBottom: 250, gap: 24, radius: 0 }
   *   });
   */
})();
