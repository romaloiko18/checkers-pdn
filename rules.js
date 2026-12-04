// Russian draughts (8x8) rules engine + FEN/PDN helpers.
// Works in the browser (window.Rules) and in Node (module.exports).
(function (root) {
  'use strict';

  const FILES = 'abcdefgh';
  const DIRS = [[1, 1], [-1, 1], [1, -1], [-1, -1]];

  function sq(f, r) {
    return FILES[f] + (r + 1);
  }

  function parseSq(s) {
    if (typeof s !== 'string' || s.length !== 2) {
      return null;
    }
    const f = FILES.indexOf(s[0]);
    const r = Number(s[1]) - 1;
    if (f < 0 || !(r >= 0 && r <= 7)) {
      return null;
    }
    return [f, r];
  }

  function onBoard(f, r) {
    return f >= 0 && f < 8 && r >= 0 && r < 8;
  }

  // Playing (dark) squares: a1 is dark.
  function isDark(f, r) {
    return (f + r) % 2 === 0;
  }

  const DARK = [];
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      if (isDark(f, r)) {
        DARK.push(sq(f, r));
      }
    }
  }

  // pieces: { 'c3': 'w' | 'W' | 'b' | 'B' } (uppercase = king)
  function colorOf(p) {
    if (!p) {
      return null;
    }
    return p.toLowerCase();
  }

  function isKing(p) {
    return p === 'W' || p === 'B';
  }

  function initialPosition() {
    const pieces = {};
    for (const s of DARK) {
      const r = Number(s[1]) - 1;
      if (r <= 2) {
        pieces[s] = 'w';
      } else if (r >= 5) {
        pieces[s] = 'b';
      }
    }
    return { pieces, turn: 'w' };
  }

  function emptyPosition() {
    return { pieces: {}, turn: 'w' };
  }

  function clonePos(pos) {
    return { pieces: Object.assign({}, pos.pieces), turn: pos.turn };
  }

  function promoRank(color) {
    return color === 'w' ? 7 : 0;
  }

  // Recursive capture search. `board` has the moving piece removed from its
  // origin; captured pieces stay on board (Turkish strike rule) but cannot be
  // jumped twice.
  function captureChains(board, cur, color, king, path, captured, out) {
    const [f, r] = parseSq(cur);
    const options = []; // { land, target, nowKing }

    for (const [df, dr] of DIRS) {
      if (king) {
        let cf = f + df;
        let cr = r + dr;
        while (onBoard(cf, cr) && !board[sq(cf, cr)]) {
          cf += df;
          cr += dr;
        }
        if (!onBoard(cf, cr)) {
          continue;
        }
        const target = sq(cf, cr);
        if (colorOf(board[target]) === color || captured.includes(target)) {
          continue;
        }
        const lands = [];
        let lf = cf + df;
        let lr = cr + dr;
        while (onBoard(lf, lr) && !board[sq(lf, lr)]) {
          lands.push(sq(lf, lr));
          lf += df;
          lr += dr;
        }
        if (lands.length === 0) {
          continue;
        }
        // Must land on a square that continues the capture, if any does.
        const withCont = lands.filter((land) =>
          canContinue(board, land, color, true, captured.concat([target]))
        );
        const chosen = withCont.length > 0 ? withCont : lands;
        for (const land of chosen) {
          options.push({ land, target, nowKing: true });
        }
      } else {
        const tf = f + df;
        const tr = r + dr;
        const lf = f + 2 * df;
        const lr = r + 2 * dr;
        if (!onBoard(lf, lr)) {
          continue;
        }
        const target = sq(tf, tr);
        const land = sq(lf, lr);
        const tp = board[target];
        const targetIsEnemy = tp && colorOf(tp) !== color && !captured.includes(target);
        if (!targetIsEnemy || board[land]) {
          continue;
        }
        options.push({ land, target, nowKing: lr === promoRank(color) });
      }
    }

    if (options.length === 0) {
      if (captured.length > 0) {
        out.push({ path: path.slice(), captured: captured.slice() });
      }
      return;
    }
    for (const o of options) {
      path.push(o.land);
      captured.push(o.target);
      captureChains(board, o.land, color, o.nowKing, path, captured, out);
      path.pop();
      captured.pop();
    }
  }

  function canContinue(board, from, color, king, captured) {
    const out = [];
    captureChains(board, from, color, king, [from], captured.slice(), out);
    return out.some((m) => m.captured.length > captured.length);
  }

  function generateMoves(pos) {
    const color = pos.turn;
    const captures = [];
    const simple = [];
    for (const from of Object.keys(pos.pieces)) {
      const p = pos.pieces[from];
      if (colorOf(p) !== color) {
        continue;
      }
      const board = Object.assign({}, pos.pieces);
      delete board[from];
      captureChains(board, from, color, isKing(p), [from], [], captures);

      const [f, r] = parseSq(from);
      for (const [df, dr] of DIRS) {
        if (isKing(p)) {
          let cf = f + df;
          let cr = r + dr;
          while (onBoard(cf, cr) && !pos.pieces[sq(cf, cr)]) {
            simple.push({ path: [from, sq(cf, cr)], captured: [] });
            cf += df;
            cr += dr;
          }
        } else {
          const forward = color === 'w' ? 1 : -1;
          const target = sq(f + df, r + dr);
          const canStep = dr === forward && onBoard(f + df, r + dr) && !pos.pieces[target];
          if (canStep) {
            simple.push({ path: [from, target], captured: [] });
          }
        }
      }
    }
    if (captures.length > 0) {
      return dedupe(captures);
    }
    return simple;
  }

  function dedupe(moves) {
    const seen = new Set();
    return moves.filter((m) => {
      const key = m.path.join(':') + '|' + m.captured.slice().sort().join(',');
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }

  function notation(move) {
    if (move.captured.length > 0) {
      return move.path.join(':');
    }
    return move.path[0] + '-' + move.path[1];
  }

  function applyMove(pos, move) {
    const next = clonePos(pos);
    const from = move.path[0];
    const to = move.path[move.path.length - 1];
    let piece = next.pieces[from];
    delete next.pieces[from];
    for (const c of move.captured) {
      delete next.pieces[c];
    }
    const color = colorOf(piece);
    const promoted = move.path.slice(1).some((s) => Number(s[1]) - 1 === promoRank(color));
    if (promoted) {
      piece = piece.toUpperCase();
    }
    next.pieces[to] = piece;
    next.turn = color === 'w' ? 'b' : 'w';
    return next;
  }

  // Normalize OCR-ish move text: "C3 - D4", "c3xd4", "с3:е5" (cyrillic) etc.
  function normalizeMoveText(text) {
    const cyr = { 'а': 'a', 'в': 'b', 'с': 'c', 'д': 'd', 'е': 'e', 'ф': 'f', 'г': 'g', 'һ': 'h', 'н': 'h' };
    let t = String(text).toLowerCase();
    t = t.replace(/[авсдефгһн]/g, (ch) => cyr[ch] || ch);
    t = t.replace(/[x×]/g, ':').replace(/[–—]/g, '-').replace(/\s+/g, '');
    return t;
  }

  function parseMoveText(text) {
    const t = normalizeMoveText(text);
    const squares = t.split(/[-:]/).filter(Boolean);
    // '?' = file letter lost by OCR, resolved against legal moves.
    const valid = (s) => parseSq(s) || /^(\?[1-8]|[a-h]\?)$/.test(s);
    const known = squares.filter((s) => parseSq(s)).length;
    if (squares.length < 2 || known === 0 || squares.some((s) => !valid(s))) {
      return null;
    }
    return { squares, isCapture: t.includes(':') };
  }

  // '?' stands for a file letter or rank digit that OCR lost.
  function sqMatch(actual, pattern) {
    if (!pattern) {
      return false;
    }
    if (pattern[0] === '?') {
      return actual[1] === pattern[1];
    }
    if (pattern[1] === '?') {
      return actual[0] === pattern[0];
    }
    return actual === pattern;
  }

  function containsInOrder(path, wanted) {
    let i = 0;
    for (const s of path) {
      if (i < wanted.length && sqMatch(s, wanted[i])) {
        i++;
      }
    }
    return i === wanted.length;
  }

  // Find the legal move that matches the move text. Returns {move} or {error}.
  function findMove(pos, text) {
    const parsed = parseMoveText(text);
    if (!parsed) {
      return { error: 'не вдалося прочитати хід' };
    }
    const sqs = parsed.squares;
    const legal = generateMoves(pos);
    const matches = legal.filter((m) => {
      const sameEnds = sqMatch(m.path[0], sqs[0]) && sqMatch(m.path[m.path.length - 1], sqs[sqs.length - 1]);
      return sameEnds && containsInOrder(m.path, sqs);
    });
    if (matches.length === 0) {
      return { error: 'нелегальний хід', legal: legal.map(notation) };
    }
    const hasWildcard = sqs.some((s) => s.includes('?'));
    if (hasWildcard && matches.length > 1) {
      return { error: 'нечитабельний хід, підходить кілька', legal: matches.map(notation) };
    }
    return { move: matches[0], ambiguous: matches.length > 1 };
  }

  // Plays a list of move texts. After the first error the rest is unchecked.
  function playMoves(start, texts) {
    let pos = clonePos(start);
    const results = [];
    let broken = false;
    for (const text of texts) {
      if (broken) {
        results.push({ text, status: 'unchecked' });
        continue;
      }
      const found = findMove(pos, text);
      if (found.error) {
        results.push({ text, status: 'error', error: found.error, legal: found.legal, turn: pos.turn });
        broken = true;
        continue;
      }
      const turn = pos.turn;
      pos = applyMove(pos, found.move);
      results.push({ text, status: 'ok', notation: notation(found.move), turn });
    }
    return { results, finalPos: pos };
  }

  // Pull move tokens out of free text (OCR output or a pasted game record).
  // OCR digit look-alikes in the rank position of a square.
  const DIGIT_FIX = { l: '1', i: '1', '|': '1', z: '2', s: '5', t: '7' };

  function fixSquare(part) {
    if (/^[a-h][1-8]$/.test(part)) {
      return part;
    }
    if (/^[1-8]$/.test(part)) {
      return '?' + part;
    }
    const m = /^([a-h])(.)$/.exec(part);
    if (m) {
      return m[1] + (DIGIT_FIX[m[2]] || '?');
    }
    return null;
  }

  // Pull move tokens out of free text (OCR output or a pasted game record).
  // Lost letters/digits become '?' and are resolved later against legal moves.
  function extractMoves(text) {
    const cyr = { 'а': 'a', 'в': 'b', 'с': 'c', 'д': 'd', 'е': 'e', 'ф': 'f', 'г': 'g', 'һ': 'h', 'н': 'h' };
    let t = String(text).toLowerCase().replace(/[авсдефгһн]/g, (ch) => cyr[ch] || ch);
    t = t.replace(/[x×]/g, ':').replace(/[–—]/g, '-');
    t = t.replace(/\s*([-:])\s*/g, '$1');
    // Split move numbers glued to a move: "a52." -> "a5 2."
    t = t.replace(/([a-h].)(\d+\.)/g, '$1 $2');
    // Drop move numbers like "12." or "1...".
    t = t.replace(/(^|\s)\d+\.+/g, ' ');
    const tokens = [];
    for (const word of t.split(/\s+/)) {
      if (!/[-:]/.test(word)) {
        continue;
      }
      const seps = word.match(/[-:]/g);
      const parts = word.split(/[-:]/);
      const fixed = parts.map(fixSquare);
      const ok = fixed.length >= 2 && fixed.every(Boolean) && fixed.some((p) => !p.includes('?'));
      if (!ok) {
        continue;
      }
      let tok = fixed[0];
      for (let i = 1; i < fixed.length; i++) {
        tok += seps[i - 1] + fixed[i];
      }
      tokens.push(tok);
    }
    return tokens;
  }

  function toFEN(pos) {
    const part = (color) =>
      DARK.filter((s) => colorOf(pos.pieces[s]) === color)
        .map((s) => (isKing(pos.pieces[s]) ? 'K' : '') + s)
        .join(',');
    return pos.turn.toUpperCase() + ':W' + part('w') + ':B' + part('b');
  }

  function fromFEN(fen) {
    const pos = emptyPosition();
    const parts = String(fen).trim().split(':');
    pos.turn = parts[0].toUpperCase() === 'B' ? 'b' : 'w';
    for (const part of parts.slice(1)) {
      const color = part[0].toLowerCase();
      for (const item of part.slice(1).split(',').filter(Boolean)) {
        const king = item[0] === 'K';
        const s = king ? item.slice(1) : item;
        pos.pieces[s] = king ? color.toUpperCase() : color;
      }
    }
    return pos;
  }

  function samePosition(a, b) {
    return toFEN(a) === toFEN(b);
  }

  // Build PDN text for one game. moves = array of normalized notations.
  function toPDN(opts) {
    const start = opts.start;
    const moves = opts.moves || [];
    const tags = [
      ['Event', opts.event || ''],
      ['Date', opts.date || '????.??.??'],
      ['White', opts.white || ''],
      ['Black', opts.black || ''],
      ['Result', '*'],
      ['GameType', '25'],
    ];
    if (!samePosition(start, initialPosition())) {
      tags.push(['SetUp', '1']);
      tags.push(['FEN', toFEN(start)]);
    }
    const lines = tags.map(([k, v]) => '[' + k + ' "' + String(v).replace(/"/g, "'") + '"]');
    const body = [];
    let num = 1;
    let turn = start.turn;
    moves.forEach((m, i) => {
      if (turn === 'w') {
        body.push(num + '. ' + m);
      } else {
        if (i === 0) {
          body.push(num + '... ' + m);
        } else {
          body.push(m);
        }
        num++;
      }
      turn = turn === 'w' ? 'b' : 'w';
    });
    body.push('*');
    return lines.join('\n') + '\n\n' + wrap(body.join(' '), 80) + '\n';
  }

  function wrap(text, width) {
    const words = text.split(' ');
    const out = [];
    let line = '';
    for (const w of words) {
      if (line && (line + ' ' + w).length > width) {
        out.push(line);
        line = w;
      } else {
        line = line ? line + ' ' + w : w;
      }
    }
    if (line) {
      out.push(line);
    }
    return out.join('\n');
  }

  const api = {
    FILES, DARK, sq, parseSq, isDark, colorOf, isKing,
    initialPosition, emptyPosition, clonePos,
    generateMoves, applyMove, notation, findMove, playMoves,
    normalizeMoveText, parseMoveText, extractMoves,
    toFEN, fromFEN, samePosition, toPDN,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.Rules = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
