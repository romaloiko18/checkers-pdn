// Board detection and piece classification from a screenshot (no AI, runs in the browser).
// Exposes window.Vision.
(function (root) {
  'use strict';

  const DETECT_MAX = 640; // detection runs on a downscaled copy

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
  // Option A: parity 0 cells are non-playing; option B: parity 1.
  function scoreBoard(I, x, y, s, n) {
    n = n || 8;
    const c = s / n;
    // sums: [center0, center1, corner0, corner1] and squares
    let c0 = 0, c1 = 0, k0 = 0, k1 = 0;
    let c0q = 0, c1q = 0, k0q = 0, k1q = 0;
    for (let row = 0; row < n; row++) {
      const cy = y + row * c;
      for (let col = 0; col < n; col++) {
        const cx = x + col * c;
        const center = rectMean(I, cx + c * 0.3, cy + c * 0.3, cx + c * 0.7, cy + c * 0.7);
        const corner = (rectMean(I, cx + c * 0.06, cy + c * 0.06, cx + c * 0.2, cy + c * 0.2) +
          rectMean(I, cx + c * 0.8, cy + c * 0.8, cx + c * 0.94, cy + c * 0.94)) / 2;
        if ((row + col) % 2 === 0) {
          c0 += center; c0q += center * center; k0 += corner; k0q += corner * corner;
        } else {
          c1 += center; c1q += center * center; k1 += corner; k1q += corner * corner;
        }
      }
    }
    const m = n * n / 2;
    const sd = (sum, sq) => Math.sqrt(Math.max(0, sq / m - (sum / m) * (sum / m)));
    // parity 0 non-playing (centers uniform), parity 1 playing (corners uniform)
    const s1 = Math.abs(c0 / m - k1 / m) - 1.5 * (sd(c0, c0q) + sd(k1, k1q));
    const s2 = Math.abs(c1 / m - k0 / m) - 1.5 * (sd(c1, c1q) + sd(k0, k0q));
    if (s1 >= s2) {
      return { score: s1, playingParity: 1 };
    }
    return { score: s2, playingParity: 0 };
  }

  // Grid alignment: contrast across every internal cell boundary, measured in
  // thin strips next to the line (pieces never reach the cell edge).
  function edgeScore(I, x, y, s, n) {
    n = n || 8;
    const c = s / n;
    const w = Math.max(1, c * 0.08);
    let sum = 0;
    for (let k = 1; k < n; k++) {
      const X = x + k * c;
      const Y = y + k * c;
      for (let r = 0; r < n; r++) {
        const a0 = y + r * c + c * 0.15;
        const a1 = y + r * c + c * 0.85;
        sum += Math.abs(rectMean(I, X - w, a0, X, a1) - rectMean(I, X, a0, X + w, a1));
        const b0 = x + r * c + c * 0.15;
        const b1 = x + r * c + c * 0.85;
        sum += Math.abs(rectMean(I, b0, Y - w, b1, Y) - rectMean(I, b0, Y, b1, Y + w));
      }
    }
    return sum / (2 * n * (n - 1));
  }

  function overlaps(a, b) {
    const ix = Math.max(0, Math.min(a.x + a.s, b.x + b.s) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.s, b.y + b.s) - Math.max(a.y, b.y));
    const small = Math.min(a.s, b.s);
    return ix * iy > 0.05 * small * small;
  }

  // Find every board on the image (a book page may hold several diagrams).
  // Returns boards in reading order: rows top to bottom, left to right.
  const GRIDS = [8, 10];

  function detectBoards(img) {
    const { canvas, ctx, scale } = toCanvas(img, DETECT_MAX);
    const w = canvas.width;
    const h = canvas.height;
    const I = integral(ctx.getImageData(0, 0, w, h).data, w, h);
    const minSide = Math.min(w, h);
    const minSize = Math.max(40, Math.round(minSide * 0.2));

    const cands = [];
    const sizeStep = Math.max(2, Math.round(minSide / 120));
    for (let s = minSize; s <= minSide; s += sizeStep) {
      const step = Math.max(2, Math.round(s / 40));
      for (let y = 0; y + s <= h; y += step) {
        for (let x = 0; x + s <= w; x += step) {
          for (const n of GRIDS) {
            const r = scoreBoard(I, x, y, s, n);
            if (r.score > 12) {
              cands.push({ score: r.score, x, y, s, step, n });
            }
          }
        }
      }
    }
    cands.sort((p, q) => q.score - p.score);
    // An 8x8 window inside a 10x10 board fits its grid too: a 10x10 candidate
    // with the same cell size over it wins unless it scores clearly worse.
    const cell = (p) => p.s / p.n;
    const swallowed = (p) => p.n === 8 && cands.some((q) =>
      q.n === 10 && q.score > p.score * 0.75 && overlaps(p, q) &&
      Math.abs(cell(q) - cell(p)) <= Math.max(2, cell(p) * 0.06));
    const pool = cands.filter((p) => !swallowed(p));
    cands.length = 0;
    cands.push(...pool);
    const picked = [];
    for (const cand of cands) {
      if (picked.length > 0 && cand.score < picked[0].score * 0.45) {
        break;
      }
      if (picked.some((p) => overlaps(p, cand))) {
        continue;
      }
      picked.push(cand);
      if (picked.length >= 12) {
        break;
      }
    }
    if (picked.length === 0) {
      return [];
    }

    // Refine each board on the full-resolution image.
    const full = toCanvas(img, 0);
    const FI = integral(full.ctx.getImageData(0, 0, full.canvas.width, full.canvas.height).data, full.canvas.width, full.canvas.height);
    const boards = picked.map((p) => {
      const span = Math.ceil((p.step + 1) / scale);
      const x0 = Math.round(p.x / scale);
      const y0 = Math.round(p.y / scale);
      const s0 = Math.round(p.s / scale);
      let best = { score: -Infinity };
      const coarseStep = Math.max(1, Math.round(span / 4));
      const search = (cx, cy, cs, sp, st) => {
        for (let s = cs - sp; s <= cs + sp; s += st) {
          for (let y = cy - sp; y <= cy + sp; y += st) {
            for (let x = cx - sp; x <= cx + sp; x += st) {
              if (x < 0 || y < 0 || x + s > FI.w || y + s > FI.h) {
                continue;
              }
              const e = edgeScore(FI, x, y, s, p.n);
              if (e > best.score) {
                best = { score: e, x, y, s };
              }
            }
          }
        }
      };
      search(x0, y0, s0, span, coarseStep);
      search(best.x, best.y, best.s, coarseStep, 1);
      const fin = scoreBoard(FI, best.x, best.y, best.s, p.n);
      return {
        n: p.n,
        x: best.x,
        y: best.y,
        size: best.s,
        playingParity: fin.playingParity,
        score: fin.score,
        confident: fin.score > 25,
      };
    });

    // Text blocks can pass the coarse check; a real board keeps its grid at
    // full resolution.
    const real = boards.filter((b) => b.score > 10);
    boards.length = 0;
    boards.push(...real);
    boards.sort((a, b) => {
      const sameRow = Math.abs(a.y - b.y) < Math.min(a.size, b.size) / 2;
      if (sameRow) {
        return a.x - b.x;
      }
      return a.y - b.y;
    });
    return boards;
  }

  function detectBoard(img) {
    const boards = detectBoards(img);
    if (boards.length === 0) {
      return null;
    }
    // The biggest-scoring single board.
    return boards.slice().sort((a, b) => b.score - a.score)[0];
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
    // Spread of block means in the middle 4x4 of the thumbnail: block averaging
    // erases fine hatching but keeps the large flat areas and outlines of a piece.
    const mid = [];
    for (let r = 1; r < 5; r++) {
      for (let q = 1; q < 5; q++) {
        mid.push(thumb[r * 6 + q]);
      }
    }
    const mm = mid.reduce((a, b) => a + b, 0) / mid.length;
    const blockStd = Math.sqrt(mid.reduce((a, b) => a + (b - mm) * (b - mm), 0) / mid.length);
    // Piece height: rows (of 16) in the middle column band that differ clearly
    // from the empty square. Kings drawn as two stacked pieces are taller.
    let first = -1;
    let last = -1;
    for (let k = 0; k < 16; k++) {
      const p = patch(0.3, k / 16, 0.7, (k + 1) / 16);
      if (Math.abs(p.lum - corner.lum) > 50) {
        if (first < 0) {
          first = k;
        }
        last = k;
      }
    }
    return { center, ring, inner, corner, thumb, blockStd, top: first, bottom: last };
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
  // Board coordinates [file, rank] (0-based, a1 = [0, 0]) of an image cell.
  function cellCoords(col, row, playingParity, orientation, n) {
    n = n || 8;
    const mirrored = ((0 + n - 1) % 2) !== playingParity; // bottom-left must be playing
    let f = col;
    let r = n - 1 - row;
    if (mirrored) {
      f = n - 1 - col;
    }
    if (orientation === 1) {
      f = n - 1 - f;
      r = n - 1 - r;
    }
    return [f, r];
  }

  // Square name: algebraic for 8x8, international number (1-50) for 10x10.
  function cellToSquare(col, row, playingParity, orientation, n) {
    n = n || 8;
    const [f, r] = cellCoords(col, row, playingParity, orientation, n);
    if (n === 10) {
      return String((n - 1 - r) * (n / 2) + Math.floor(f / 2) + 1);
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
    const n = rect.n || 8;
    const c = rect.size / n;

    const cells = [];
    const lightCenters = [];
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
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

    // Empty-square reference for the whole board: median color of the corners of
    // all playing squares (corners are never covered by round pieces). A wide
    // center window averages out hatching, so empty squares sit very close to it.
    const ref = {
      r: median(cells.map((cl) => cl.features.corner.r)),
      g: median(cells.map((cl) => cl.features.corner.g)),
      b: median(cells.map((cl) => cl.features.corner.b)),
    };
    // A piece either has inner structure (outline, rim, flat top: blockStd) or is
    // a flat disc of a clearly different color than an empty square.
    const isPiece = (f) => f.blockStd > 0.2 || colorDist(f.inner, ref) > 40;

    const pieces = [];
    cells.forEach((cl) => {
      if (useKnn) {
        cl.label = knn(cl.features.thumb, examples, 3);
        return;
      }
      if (!isPiece(cl.features)) {
        cl.label = '';
        return;
      }
      pieces.push(cl);
    });

    // White vs black: split by the body brightness actually seen on this image
    // (outlined white pieces in books are much darker than a plain white disc).
    const rings = pieces.map((cl) => cl.features.ring.lum);
    const lo = Math.min(...rings);
    const hi = Math.max(...rings);
    const split = hi - lo > 80 ? twoMeansSplit(rings) : 128;
    for (const cl of pieces) {
      cl.label = cl.features.ring.lum > split ? 'w' : 'b';
    }

    // Kings drawn as stacked pieces: clearly taller than a typical piece.
    // The extra disc sticks out both above and below the outline of a man.
    const men = cells.filter((cl) => cl.label === 'w' || cl.label === 'b');
    const medTop = median(men.map((cl) => cl.features.top));
    const medBottom = median(men.map((cl) => cl.features.bottom));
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
        const higher = cl.features.top <= medTop - 1;
        const lower = cl.features.bottom >= medBottom + 2;
        const tall = men.length >= 3 && higher && lower;
        if (stands || tall) {
          cl.label = color.toUpperCase();
        }
      }
    }

    const signature = [lightLum, darkLum, rect.size / Math.max(W, canvas.height)];
    return { cells, signature };
  }

  // Pick orientation: white men should mostly sit on lower ranks.
  function guessOrientation(cells, playingParity, n) {
    n = n || 8;
    let score = 0;
    for (const cl of cells) {
      if (!cl.label) {
        continue;
      }
      const r = cellCoords(cl.col, cl.row, playingParity, 0, n)[1] + 1;
      const mid = (n + 1) / 2;
      if (cl.label.toLowerCase() === 'w') {
        score += mid - r;
      } else {
        score -= mid - r;
      }
    }
    // Diagrams are printed with white at the bottom. In problems white often
    // sits high up, so flip only for crowded game-like positions.
    const count = cells.filter((cl) => cl.label).length;
    const crowded = count >= n * 2;
    if (crowded && score < 0) {
      return 1;
    }
    return 0;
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
    const rects = Array.isArray(rect) ? rect : (rect ? [rect] : []);
    // Paint boards over with the paper color, not white: on a beige newspaper
    // scan a big white block makes the OCR binarizer treat the paper as ink.
    const src = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const inBoard = (px, py) => rects.some((r) => px >= r.x && px < r.x + r.size && py >= r.y && py < r.y + r.size);
    const rs = [];
    const gs = [];
    const bs = [];
    const stride = Math.max(1, Math.round(Math.sqrt(canvas.width * canvas.height / 40000)));
    for (let py = 0; py < canvas.height; py += stride) {
      for (let px = 0; px < canvas.width; px += stride) {
        if (inBoard(px, py)) {
          continue;
        }
        const i = (py * canvas.width + px) * 4;
        rs.push(src[i]);
        gs.push(src[i + 1]);
        bs.push(src[i + 2]);
      }
    }
    const paper = rs.length ? 'rgb(' + median(rs) + ',' + median(gs) + ',' + median(bs) + ')' : '#fff';
    o.fillStyle = paper;
    for (const r of rects) {
      const pad = r.size * 0.06;
      o.fillRect((r.x - pad) * scaleUp, (r.y - pad) * scaleUp, (r.size + 2 * pad) * scaleUp, (r.size + 2 * pad) * scaleUp);
    }
    return out;
  }

  root.Vision = { detectBoard, detectBoards, classify, cellToSquare, guessOrientation, maskedForOcr, scoreBoard };
})(window);
