// Board detection and piece classification from a screenshot (no AI, runs in the browser).
// Exposes window.Vision.
(function (root) {
  'use strict';

  const DETECT_MAX = 480; // detection runs on a downscaled copy

  function lum(r, g, b) {
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }

  function toCanvas(img, maxSide) {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const scale = maxSide ? Math.min(1, maxSide / Math.max(w, h)) : 1;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return { canvas: c, ctx, scale };
  }

  // Integral images of luminance and luminance^2 for O(1) patch mean/variance.
  function integral(data, w, h) {
    const S = new Float64Array((w + 1) * (h + 1));
    const S2 = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      let row2 = 0;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const v = lum(data[i], data[i + 1], data[i + 2]);
        row += v;
        row2 += v * v;
        const k = (y + 1) * (w + 1) + (x + 1);
        S[k] = S[k - (w + 1)] + row;
        S2[k] = S2[k - (w + 1)] + row2;
      }
    }
    return { S, S2, w, h };
  }

  function rectMean(I, x0, y0, x1, y1) {
    x0 = Math.max(0, Math.min(I.w, Math.round(x0)));
    x1 = Math.max(0, Math.min(I.w, Math.round(x1)));
    y0 = Math.max(0, Math.min(I.h, Math.round(y0)));
    y1 = Math.max(0, Math.min(I.h, Math.round(y1)));
    const W = I.w + 1;
    const area = (x1 - x0) * (y1 - y0);
    if (area <= 0) {
      return 0;
    }
    const s = I.S[y1 * W + x1] - I.S[y0 * W + x1] - I.S[y1 * W + x0] + I.S[y0 * W + x0];
    return s / area;
  }

  function stats(arr) {
    const n = arr.length;
    let m = 0;
    for (const v of arr) {
      m += v;
    }
    m /= n;
    let s = 0;
    for (const v of arr) {
      s += (v - m) * (v - m);
    }
    return { mean: m, std: Math.sqrt(s / n) };
  }

  // Score a candidate board square. Non-playing squares are always empty and
  // uniform; corners of playing squares are never covered by round pieces.
  function scoreBoard(I, x, y, s) {
    const c = s / 8;
    const a = [];
    const b = [];
    const ca = [];
    const cb = [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const cx = x + col * c;
        const cy = y + row * c;
        const center = rectMean(I, cx + c * 0.3, cy + c * 0.3, cx + c * 0.7, cy + c * 0.7);
        const k1 = rectMean(I, cx + c * 0.06, cy + c * 0.06, cx + c * 0.2, cy + c * 0.2);
        const k2 = rectMean(I, cx + c * 0.8, cy + c * 0.8, cx + c * 0.94, cy + c * 0.94);
        const corner = (k1 + k2) / 2;
        if ((row + col) % 2 === 0) {
          a.push(center);
          ca.push(corner);
        } else {
          b.push(center);
          cb.push(corner);
        }
      }
    }
    // Option 1: parity A is non-playing (uniform centers), B is playing (uniform corners)
    const sa = stats(a);
    const scb = stats(cb);
    const s1 = Math.abs(sa.mean - scb.mean) - 1.5 * (sa.std + scb.std);
    const sb = stats(b);
    const sca = stats(ca);
    const s2 = Math.abs(sb.mean - sca.mean) - 1.5 * (sb.std + sca.std);
    if (s1 >= s2) {
      return { score: s1, playingParity: 1 };
    }
    return { score: s2, playingParity: 0 };
  }

  function detectBoard(img) {
    const { canvas, ctx, scale } = toCanvas(img, DETECT_MAX);
    const w = canvas.width;
    const h = canvas.height;
    const I = integral(ctx.getImageData(0, 0, w, h).data, w, h);
    const minSide = Math.min(w, h);

    let best = { score: -Infinity };
    const sizeStep = Math.max(2, Math.round(minSide / 120));
    for (let s = Math.round(minSide * 0.3); s <= minSide; s += sizeStep) {
      const step = Math.max(2, Math.round(s / 48));
      for (let y = 0; y + s <= h; y += step) {
        for (let x = 0; x + s <= w; x += step) {
          const r = scoreBoard(I, x, y, s);
          if (r.score > best.score) {
            best = { score: r.score, x, y, s, playingParity: r.playingParity, step };
          }
        }
      }
    }
    if (!isFinite(best.score)) {
      return null;
    }
    // Refine with 1px steps around the best candidate.
    const span = Math.max(best.step, sizeStep);
    const coarse = best;
    for (let s = coarse.s - span; s <= coarse.s + span; s++) {
      for (let y = coarse.y - span; y <= coarse.y + span; y++) {
        for (let x = coarse.x - span; x <= coarse.x + span; x++) {
          if (x < 0 || y < 0 || x + s > w || y + s > h) {
            continue;
          }
          const r = scoreBoard(I, x, y, s);
          if (r.score > best.score) {
            best = { score: r.score, x, y, s, playingParity: r.playingParity, step: 1 };
          }
        }
      }
    }
    return {
      x: best.x / scale,
      y: best.y / scale,
      size: best.s / scale,
      playingParity: best.playingParity,
      score: best.score,
      confident: best.score > 25,
    };
  }

  // Features of one cell from the full-resolution image.
  function cellFeatures(data, W, x, y, c) {
    function patch(fx0, fy0, fx1, fy1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let l = 0;
      let l2 = 0;
      let n = 0;
      const x0 = Math.round(x + c * fx0);
      const x1 = Math.round(x + c * fx1);
      const y0 = Math.round(y + c * fy0);
      const y1 = Math.round(y + c * fy1);
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * W + xx) * 4;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          const v = lum(data[i], data[i + 1], data[i + 2]);
          l += v;
          l2 += v * v;
          n++;
        }
      }
      n = Math.max(1, n);
      const m = l / n;
      return { r: r / n, g: g / n, b: b / n, lum: m, std: Math.sqrt(Math.max(0, l2 / n - m * m)) };
    }
    const center = patch(0.3, 0.3, 0.7, 0.7);
    // Piece body color away from the middle, where a king mark may sit.
    const ringParts = [
      patch(0.2, 0.45, 0.3, 0.55), patch(0.7, 0.45, 0.8, 0.55),
      patch(0.45, 0.2, 0.55, 0.3), patch(0.45, 0.7, 0.55, 0.8),
    ].sort((p, q) => p.lum - q.lum);
    const ring = { lum: (ringParts[1].lum + ringParts[2].lum) / 2 };
    const inner = patch(0.22, 0.22, 0.78, 0.78);
    const c1 = patch(0.05, 0.05, 0.17, 0.17);
    const c2 = patch(0.83, 0.83, 0.95, 0.95);
    const c3 = patch(0.83, 0.05, 0.95, 0.17);
    const c4 = patch(0.05, 0.83, 0.17, 0.95);
    const corner = {
      r: (c1.r + c2.r + c3.r + c4.r) / 4,
      g: (c1.g + c2.g + c3.g + c4.g) / 4,
      b: (c1.b + c2.b + c3.b + c4.b) / 4,
      lum: (c1.lum + c2.lum + c3.lum + c4.lum) / 4,
    };
    // 6x6 thumbnail of luminance, relative to the corner color (for k-NN learning).
    const thumb = [];
    for (let ty = 0; ty < 6; ty++) {
      for (let tx = 0; tx < 6; tx++) {
        const p = patch(0.1 + tx * 0.8 / 6, 0.1 + ty * 0.8 / 6, 0.1 + (tx + 1) * 0.8 / 6, 0.1 + (ty + 1) * 0.8 / 6);
        thumb.push((p.lum - corner.lum) / 64);
      }
    }
    return { center, ring, inner, corner, thumb };
  }

  function colorDist(a, b) {
    return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
  }

  // 1D two-means: threshold between the dark and light groups of values.
  function twoMeansSplit(values) {
    let a = Math.min(...values);
    let b = Math.max(...values);
    for (let i = 0; i < 20; i++) {
      const t = (a + b) / 2;
      const low = values.filter((v) => v <= t);
      const high = values.filter((v) => v > t);
      if (low.length === 0 || high.length === 0) {
        break;
      }
      a = low.reduce((x, y) => x + y, 0) / low.length;
      b = high.reduce((x, y) => x + y, 0) / high.length;
    }
    return (a + b) / 2;
  }

  function median(arr) {
    if (arr.length === 0) {
      return 0;
    }
    const s = arr.slice().sort((p, q) => p - q);
    return s[Math.floor(s.length / 2)];
  }

  // Map image cell (col,row; row 0 at top) to a board square for an orientation.
  // orientation: 0 = white at bottom, 1 = rotated 180; mirror if the image's
  // bottom-left cell is not a playing square.
  function cellToSquare(col, row, playingParity, orientation) {
    const mirrored = ((0 + 7) % 2) !== playingParity; // bottom-left (col0,row7) must be playing
    let f = col;
    let r = 7 - row;
    if (mirrored) {
      f = 7 - col;
    }
    if (orientation === 1) {
      f = 7 - f;
      r = 7 - r;
    }
    return 'abcdefgh'[f] + (r + 1);
  }

  function knn(thumb, examples, k) {
    const d = examples.map((e) => {
      let s = 0;
      for (let i = 0; i < thumb.length; i++) {
        const t = thumb[i] - e.thumb[i];
        s += t * t;
      }
      return { label: e.label, d: s };
    });
    d.sort((p, q) => p.d - q.d);
    const votes = {};
    for (const x of d.slice(0, k)) {
      votes[x.label] = (votes[x.label] || 0) + 1 / (x.d + 1e-6);
    }
    return Object.keys(votes).sort((p, q) => votes[q] - votes[p])[0];
  }

  // Returns { cells: [{col,row,features,label}], signature }
  function classify(img, rect, examples) {
    const { canvas, ctx } = toCanvas(img, 0);
    const W = canvas.width;
    const data = ctx.getImageData(0, 0, W, canvas.height).data;
    const c = rect.size / 8;

    const cells = [];
    const lightCenters = [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const x = rect.x + col * c;
        const y = rect.y + row * c;
        const playing = (row + col) % 2 === rect.playingParity;
        if (!playing) {
          lightCenters.push(cellFeatures(data, W, x, y, c).center);
          continue;
        }
        cells.push({ col, row, features: cellFeatures(data, W, x, y, c) });
      }
    }
    const lightLum = median(lightCenters.map((p) => p.lum));
    const darkLum = median(cells.map((cl) => cl.features.corner.lum));
    const useKnn = examples && examples.length >= 32;

    // Texture of an empty playing square: on printed boards the dark squares
    // are often hatched, so "empty" is not the same as "uniform".
    const lumClose = (f) => Math.abs(f.center.lum - f.corner.lum) < 20 && Math.abs(f.ring.lum - f.corner.lum) < 20;
    const emptyLike = cells.filter((cl) => lumClose(cl.features));
    const emptyStd = median(emptyLike.map((cl) => cl.features.inner.std));
    const stdLimit = Math.max(25, emptyStd * 1.3);

    const pieces = [];
    for (const cl of cells) {
      const f = cl.features;
      if (useKnn) {
        cl.label = knn(f.thumb, examples, 3);
        continue;
      }
      const isEmpty = lumClose(f) && colorDist(f.center, f.corner) < 45 && f.inner.std < stdLimit;
      if (isEmpty) {
        cl.label = '';
        continue;
      }
      pieces.push(cl);
    }

    // White vs black: split by the body brightness actually seen on this image
    // (outlined white pieces in books are much darker than a plain white disc).
    const rings = pieces.map((cl) => cl.features.ring.lum);
    const lo = Math.min(...rings);
    const hi = Math.max(...rings);
    const split = hi - lo > 80 ? twoMeansSplit(rings) : 128;
    for (const cl of pieces) {
      cl.label = cl.features.ring.lum > split ? 'w' : 'b';
    }

    // Kings: noticeably more internal detail than the men of the same color.
    for (const color of ['w', 'b']) {
      const group = cells.filter((cl) => cl.label === color);
      if (useKnn || group.length === 0) {
        continue;
      }
      // Lower median: with few pieces, a king must not become the baseline itself.
      const stds = group.map((cl) => cl.features.inner.std).sort((p, q) => p - q);
      const base = stds[Math.floor((stds.length - 1) / 2)];
      for (const cl of group) {
        const s = cl.features.inner.std;
        const stands = s > Math.max(18, base * 1.8);
        if (stands) {
          cl.label = color.toUpperCase();
        }
      }
    }

    const signature = [lightLum, darkLum, rect.size / Math.max(W, canvas.height)];
    return { cells, signature };
  }

  // Pick orientation: white men should mostly sit on lower ranks.
  function guessOrientation(cells, playingParity) {
    let score = 0;
    for (const cl of cells) {
      if (!cl.label) {
        continue;
      }
      const s = cellToSquare(cl.col, cl.row, playingParity, 0);
      const r = Number(s[1]);
      if (cl.label.toLowerCase() === 'w') {
        score += 4.5 - r;
      } else {
        score -= 4.5 - r;
      }
    }
    return score >= 0 ? 0 : 1;
  }

  // Draw the board area white so OCR reads only the text around it.
  function maskedForOcr(img, rect) {
    const { canvas, ctx } = toCanvas(img, 0);
    const scaleUp = canvas.width < 1400 ? 2 : 1;
    const out = document.createElement('canvas');
    out.width = canvas.width * scaleUp;
    out.height = canvas.height * scaleUp;
    const o = out.getContext('2d');
    o.imageSmoothingEnabled = true;
    o.drawImage(canvas, 0, 0, out.width, out.height);
    if (rect) {
      o.fillStyle = '#fff';
      const pad = rect.size * 0.06;
      o.fillRect((rect.x - pad) * scaleUp, (rect.y - pad) * scaleUp, (rect.size + 2 * pad) * scaleUp, (rect.size + 2 * pad) * scaleUp);
    }
    return out;
  }

  root.Vision = { detectBoard, classify, cellToSquare, guessOrientation, maskedForOcr, scoreBoard };
})(window);
