// Draughts rules engines + FEN/PDN helpers:
// Russian 8x8 (algebraic squares, window.Rules) and international 10x10
// (numeric squares 1-50, window.Rules.intl).
// Works in the browser (window.Rules) and in Node (module.exports).
(function (root) {
  'use strict';

  const VARIANTS = {
    ru: { id: 'ru', size: 8, rows: 3, numeric: false, maxCapture: false, promoteMidCapture: true, gameType: '25' },
    intl: { id: 'intl', size: 10, rows: 4, numeric: true, maxCapture: true, promoteMidCapture: false, gameType: '20' },
    // Brazilian: Russian board and notation, international rules. GameType 26 is the PDN standard;
    // what Aurora writes for it is not confirmed yet.
    br: { id: 'br', size: 8, rows: 3, numeric: false, maxCapture: true, promoteMidCapture: false, gameType: '26' },
  };

  function makeEngine(V) {
  const N = V.size;
  const FILES = 'abcdefghij'.slice(0, N);
  const DIRS = [[1, 1], [-1, 1], [1, -1], [-1, -1]];

  // Numeric squares (10x10): 1 is the leftmost dark square of the top rank
  // (black's side), counting left to right, top to bottom; a1 = 46.
  function sq(f, r) {
    if (V.numeric) {
      const t = N - 1 - r;
      return String(t * (N / 2) + Math.floor(f / 2) + 1);
    }
    return FILES[f] + (r + 1);
  }

  function parseSq(s) {
    if (typeof s !== 'string') {
      return null;
    }
    if (V.numeric) {
      if (!/^\d{1,2}$/.test(s)) {
        return null;
      }
      const n = Number(s);
      if (n < 1 || n > N * N / 2) {
        return null;
      }
      const t = Math.floor((n - 1) / (N / 2));
      const k = (n - 1) % (N / 2);
      const f = t % 2 === 0 ? 2 * k + 1 : 2 * k;
      return [f, N - 1 - t];
    }
    if (s.length !== 2) {
      return null;
    }
    const f = FILES.indexOf(s[0]);
    const r = Number(s[1]) - 1;
    if (f < 0 || !(r >= 0 && r < N)) {
      return null;
    }
    return [f, r];
  }

  function onBoard(f, r) {
    return f >= 0 && f < N && r >= 0 && r < N;
  }

  // Playing (dark) squares: a1 is dark.
  function isDark(f, r) {
    return (f + r) % 2 === 0;
  }

  const DARK = [];
  for (let r = 0; r < N; r++) {
    for (let f = 0; f < N; f++) {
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
      const r = parseSq(s)[1];
      if (r < V.rows) {
        pieces[s] = 'w';
      } else if (r >= N - V.rows) {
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
    return color === 'w' ? N - 1 : 0;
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
        // Russian: must land on a square that continues the capture, if any
        // does. International: the majority rule filters the chains instead.
        let chosen = lands;
        if (!V.maxCapture) {
          const withCont = lands.filter((land) =>
            canContinue(board, land, color, true, captured.concat([target]))
          );
          chosen = withCont.length > 0 ? withCont : lands;
        }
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
        const promotes = V.promoteMidCapture && lr === promoRank(color);
        options.push({ land, target, nowKing: promotes });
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
      if (V.maxCapture) {
        const most = Math.max(...captures.map((m) => m.captured.length));
        return dedupe(captures.filter((m) => m.captured.length === most));
      }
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
      if (V.numeric) {
        return move.path[0] + 'x' + move.path[move.path.length - 1];
      }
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
    const landed = V.promoteMidCapture ? move.path.slice(1) : [to];
    const promoted = landed.some((s) => parseSq(s)[1] === promoRank(color));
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
    if (V.numeric) {
      const t = String(text).toLowerCase().replace(/[x×:]/g, 'x').replace(/[–—]/g, '-').replace(/\s+/g, '');
      const squares = t.split(/[-x]/).filter(Boolean);
      if (squares.length < 2 || squares.some((q) => !parseSq(q))) {
        return null;
      }
      return { squares, isCapture: t.includes('x') };
    }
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
      return { error: 'нелегальний хід', legal: [...new Set(legal.map(notation))] };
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
    if (V.numeric) {
      let t = String(text).toLowerCase().replace(/[×:]/g, 'x').replace(/[–—]/g, '-');
      t = t.replace(/\s*([-x])\s*/g, '$1');
      t = t.replace(/(^|\s)\d+\.+/g, ' ');
      return t.split(/\s+/)
        .map((w) => w.replace(/[!?,;.)]+$/, '').replace(/^\(/, ''))
        .filter((w) => /^\d{1,2}([-x]\d{1,2})+$/.test(w) && parseMoveText(w));
    }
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

  // ---------- book problem notation ----------
  // "c5!, d6!!(c5) hd2(e7) e3(cb4A) h6(g7, c5) c7/d8+ A(ab4) d4+"
  // Outside parentheses: moves of the side to move; inside: the opponent.
  // A move may name only its destination (optionally with the source file:
  // "hd2"). A missing reply (comma, two moves in a row) is the forced move.
  // A capital letter after a move marks a variation given later as "A(...)".

  const CYR_LOWER = { 'а': 'a', 'в': 'b', 'с': 'c', 'д': 'd', 'е': 'e', 'ф': 'f', 'г': 'g', 'һ': 'h', 'н': 'h' };
  const CYR_UPPER = { 'А': 'A', 'В': 'B', 'С': 'C', 'Д': 'D' };

  function isProblemNotation(text) {
    const t = String(text);
    if (/[()]/.test(t)) {
      return true;
    }
    // a bare destination square ("c5!") never appears in ordinary game records
    return /(^|[\s,])[a-h]?[a-h][1-8][!?]*(?=[\s,+=]|$)/.test(t);
  }

  // 10x10 short record: "17-12, 3(34 A), 43, 12(18 B), 37, 45+ A(17), 21, 50+".
  // Same grammar as the 8x8 one, a move is a destination square or "from-to".
  function tokenizeNumericProblem(text) {
    const t = String(text)
      .replace(/[АВСД]/g, (ch) => CYR_UPPER[ch])
      .replace(/[x×]/g, ':')
      .replace(/[–—]/g, '-')
      .replace(/(\d[!?]*)\s+((?:[A-D]\d?)+|[a-d])(?=\s*\))/g, (m, mv, mark) => mv + mark.toUpperCase());
    const moveRe = /^(\d{1,2})((?:[-:]\d{1,2})*)([!?]*)([+=])?((?:[A-D]\d?)+)?(?![\dA-Za-z])/;
    const tokens = [];
    let i = 0;
    while (i < t.length) {
      const ch = t[i];
      const rest = t.slice(i);
      const atWordStart = i === 0 || !/[\dA-Za-z]/.test(t[i - 1]);
      const varName = atWordStart ? /^([A-D]\d?)\s*\(/.exec(rest) : null;
      const m = atWordStart ? moveRe.exec(rest) : null;
      if (ch === '(' || ch === ')' || ch === '/') {
        tokens.push({ type: ch });
        i++;
      } else if ((ch === '+' || ch === '=') && tokens.length > 0) {
        tokens.push({ type: 'term', value: ch });
        i++;
      } else if (varName) {
        tokens.push({ type: 'var', letter: varName[1] });
        i += varName[1].length;
      } else if (m && [m[1]].concat(m[2].split(/[-:]/).filter(Boolean)).every((q) => parseSq(q))) {
        tokens.push({
          type: 'move', text: m[1] + m[2], from: null, via: [], sq: m[1],
          rest: m[2].split(/[-:]/).filter(Boolean), ann: m[3] || '', term: m[4] || '', marker: m[5] || '',
        });
        i += m[0].length;
      } else {
        i++;
      }
    }
    return tokens;
  }

  function tokenizeProblem(text) {
    if (V.numeric) {
      return tokenizeNumericProblem(text);
    }
    const t = String(text)
      .replace(/[авсдефгһн]/g, (ch) => CYR_LOWER[ch])
      .replace(/[АВСД]/g, (ch) => CYR_UPPER[ch])
      .replace(/[x×]/g, ':')
      .replace(/[–—]/g, '-')
      .replace(/!(?:1|l|I|\|)/g, '!!') // OCR reads "!!" as "!1"
      // "(c7 A)", "(d4 B)": variation marker separated by a space.
      // Several markers on one move ("(d4 BC)") and numbered ones ("(c5 A1)") too.
      .replace(/([a-h][1-8?][!?]*)\s+([a-d])(?=\s*\))/g, (m, mv, mark) => mv + ' ' + mark.toUpperCase()) // "(b6 a)"
      .replace(/([a-h][1-8?][!?]*)\s+((?:[A-D]\d?)+)(?=\s*\))/g, '$1$2');
    const tokens = [];
    // Rank may be misread as a letter ("fa+" for "f4+", "hfd" for "hf4"): it becomes '?'.
    const moveRe = /^([a-h]{1,3})?([a-h])([1-8?]|[a-z](?=[^a-z0-9]|$))((?:[-:][a-h][1-8?])*)([!?]*)([+=])?((?:[A-D]\d?)+(?![a-z0-9(]))?/;
    // File misread as "1" ("18" for "f8"): becomes '?'.
    const digitRe = /^1([1-8])([!?]*)([+=])?(?=[\s,()+=!?]|$)/;
    let i = 0;
    while (i < t.length) {
      const ch = t[i];
      if (ch === '(' || ch === ')' || ch === '/') {
        tokens.push({ type: ch });
        i++;
        continue;
      }
      if ((ch === '+' || ch === '=') && tokens.length > 0) {
        tokens.push({ type: 'term', value: ch });
        i++;
        continue;
      }
      const varName = /[A-D]/.test(ch) ? /^([A-D]\d?)\s*\(/.exec(t.slice(i)) : null;
      if (varName) {
        tokens.push({ type: 'var', letter: varName[1] });
        i += varName[1].length;
        continue;
      }
      const prev = i > 0 ? t[i - 1] : ' ';
      const atWordStart = !/[a-z0-9]/i.test(prev);
      const m = /[a-h]/.test(ch) && atWordStart ? moveRe.exec(t.slice(i)) : null;
      if (m) {
        const next = t[i + m[0].length] || ' ';
        if (!/[a-z0-9]/i.test(next)) {
          const rank = /[1-8?]/.test(m[3]) ? m[3] : '?';
          tokens.push({
            type: 'move',
            text: m[0].replace(/[+=]?(?:[A-D]\d?)*$/, '').replace(/[!?]+$/, ''),
            from: m[4] ? null : (m[1] ? m[1][0] : null),
            // "hdg5", "fed8": files of the squares a capture lands on along the way
            via: m[4] || !m[1] ? [] : m[1].slice(1).split(''),
            sq: m[2] + rank,
            rest: m[4] ? m[4].split(/[-:]/).filter(Boolean) : [],
            ann: m[5] || '',
            term: m[6] || '',
            marker: m[7] || '',
          });
          i += m[0].length;
          continue;
        }
      }
      const d = ch === '1' && /[\s,(]/.test(prev) ? digitRe.exec(t.slice(i)) : null;
      if (d) {
        tokens.push({ type: 'move', text: d[0].replace(/[+=]$/, ''), from: null, sq: '?' + d[1], rest: [], ann: d[2] || '', term: d[3] || '', marker: '' });
        i += d[0].length;
        continue;
      }
      i++;
    }
    return tokens;
  }

  // -> { main: [item], vars: { A: [item] }, result }
  function parseProblem(text) {
    const tokens = tokenizeProblem(text);
    const out = { main: [], vars: {}, result: '' };
    let line = out.main;
    let depth = 0;
    let closed = false; // current line ended with + or =
    let alt = false;
    let last = null;
    for (const tk of tokens) {
      if (tk.type === 'var') {
        line = out.vars[tk.letter] = [];
        closed = false;
        depth = 0;
        continue;
      }
      if (closed) {
        continue; // source notes after the solution ("Facebook, 07.12.2025")
      }
      if (tk.type === '(') {
        depth++;
      } else if (tk.type === ')') {
        depth = Math.max(0, depth - 1);
      } else if (tk.type === '/') {
        alt = true;
      } else if (tk.type === 'term') {
        if (last) {
          last.term = tk.value;
        }
        if (depth === 0) {
          closed = true;
          if (line === out.main) {
            out.result = tk.value;
          }
        }
      } else if (tk.type === 'move') {
        const item = Object.assign({ depth, alt }, tk);
        alt = false;
        line.push(item);
        last = item;
        if (item.term && depth === 0) {
          closed = true;
          if (line === out.main) {
            out.result = item.term;
          }
        }
      }
    }
    return out;
  }

  function matchItem(pos, item) {
    const legal = generateMoves(pos);
    const matches = legal.filter((m) => {
      const end = m.path[m.path.length - 1];
      if (item.rest.length > 0) {
        const sqs = [item.sq].concat(item.rest);
        return sqMatch(m.path[0], sqs[0]) && sqMatch(end, sqs[sqs.length - 1]) && containsInOrder(m.path, sqs);
      }
      if (!sqMatch(end, item.sq)) {
        return false;
      }
      if (item.from && m.path[0][0] !== item.from) {
        return false;
      }
      let at = 1;
      for (const file of item.via || []) {
        while (at < m.path.length - 1 && m.path[at][0] !== file) {
          at++;
        }
        if (at >= m.path.length - 1) {
          return false;
        }
        at++;
      }
      return true;
    });
    // A king may stop on different squares mid-capture and still take the same
    // pieces and end on the same square: that is one move, not two.
    const seen = new Set();
    const distinct = matches.filter((m) => {
      const key = m.path[0] + '>' + m.path[m.path.length - 1] + '|' + m.captured.slice().sort().join(',');
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
    return { legal, matches: distinct };
  }

  function sideName(turn) {
    return turn === 'w' ? 'білих' : 'чорних';
  }

  // Play one line. Returns { moves: [{n, ann, auto, term}], error, markers }
  function playLine(start, items, mainSide) {
    let pos = clonePos(start);
    const moves = [];
    const markers = {};
    for (let k = 0; k < items.length; k++) {
      const item = items[k];
      if (item.alt) {
        // "c7/d8": d8 is an alternative to the previous move
        const prevStart = moves.length > 0 ? moves[moves.length - 1].posBefore : null;
        if (prevStart) {
          const { matches } = matchItem(prevStart, item);
          if (matches.length === 1) {
            const prevMove = moves[moves.length - 1];
            prevMove.vars = prevMove.vars || [];
            prevMove.vars.push([{ n: notation(matches[0]), ann: item.ann, term: item.term }]);
          }
        }
        continue;
      }
      const side = item.depth > 0 ? (mainSide === 'w' ? 'b' : 'w') : mainSide;
      if (pos.turn !== side) {
        let forced = generateMoves(pos);
        let inferred = false;
        if (forced.length > 1) {
          // The author skipped a reply that is not forced (usually a capture that
          // can go two ways). Keep the replies after which the rest plays through;
          // the first goes to the line, the others become variations.
          const rest = items.slice(k);
          const fits = [];
          for (const m of forced) {
            const sub = playLine(applyMove(pos, m), rest, mainSide);
            if (!sub.error) {
              fits.push({ m, sub });
            }
          }
          if (fits.length > 0) {
            const first = { n: notation(fits[0].m), ann: '', auto: true, inferred: true, posBefore: pos };
            first.vars = fits.slice(1).map((f) => [{ n: notation(f.m), ann: '', auto: true, inferred: true, posBefore: pos }].concat(f.sub.moves));
            if (first.vars.length === 0) {
              delete first.vars;
            }
            moves.push(first);
            pos = applyMove(pos, fits[0].m);
            forced = [];
            inferred = true;
          }
        }
        if (!inferred && forced.length !== 1) {
          return {
            moves, markers,
            error: {
              item: item.text,
              message: 'перед ходом «' + item.text + '» пропущено хід ' + sideName(pos.turn) + ', але він не єдиний',
              legal: forced.map(notation),
            },
          };
        }
        if (!inferred) {
          moves.push({ n: notation(forced[0]), ann: '', auto: true, posBefore: pos });
          pos = applyMove(pos, forced[0]);
        }
      }
      const { legal } = matchItem(pos, item);
      let { matches } = matchItem(pos, item);
      let typo = false;
      if (matches.length === 0 && item.from && item.rest.length === 0 && !item.sq.includes('?')) {
        // "dc3" with no piece on the d-file: an author's slip, if exactly one piece can go to c3.
        const anyFrom = matchItem(pos, Object.assign({}, item, { from: null, via: [] })).matches;
        if (anyFrom.length === 1) {
          matches = anyFrom;
          typo = true;
        }
      }
      const hasWildcard = item.sq.includes('?') || item.rest.some((x) => x.includes('?'));
      let pickedByRest = false;
      if (matches.length > 1) {
        // Two pieces can make the move ("b8": a7-b8 or c7-b8), or OCR lost a character:
        // keep the reading with which the rest of the solution plays through.
        const fits = matches.filter((m) => !playLine(applyMove(pos, m), items.slice(k + 1), mainSide).error);
        if (fits.length === 1) {
          matches = fits;
          pickedByRest = !hasWildcard;
        }
      }
      if (matches.length !== 1) {
        const why = matches.length === 0 ? 'неможливий' : 'неоднозначний';
        return {
          moves, markers,
          error: {
            item: item.text,
            message: 'хід ' + sideName(pos.turn) + ' «' + item.text + '» ' + why,
            legal: (matches.length > 1 ? matches : legal).map(notation),
          },
        };
      }
      const mv = { n: notation(matches[0]), ann: item.ann, term: item.term, auto: false, posBefore: pos };
      if (pickedByRest) {
        mv.inferred = true;
      }
      if (typo) {
        mv.typo = item.text;
      }
      moves.push(mv);
      for (const name of (item.marker || '').match(/[A-D]\d?/g) || []) {
        markers[name] = mv;
      }
      pos = applyMove(pos, matches[0]);
    }
    return { moves, markers, error: null, finalPos: pos };
  }

  // Full problem: main line plus lettered variations attached to their moves.
  function playProblem(start, text) {
    const parsed = parseProblem(text);
    const mainSide = start.turn;
    const main = playLine(start, parsed.main, mainSide);
    const varErrors = [];
    // Markers may sit inside a variation ("A(f4) ... e7(d4 B)"): resolve in waves.
    const markers = Object.assign({}, main.markers);
    const pending = Object.keys(parsed.vars);
    let progress = true;
    while (pending.length > 0 && progress) {
      progress = false;
      for (let i = 0; i < pending.length; i++) {
        const letter = pending[i];
        const at = markers[letter];
        if (!at) {
          continue;
        }
        pending.splice(i, 1);
        i--;
        progress = true;
        const v = playLine(at.posBefore, parsed.vars[letter], mainSide);
        at.vars = at.vars || [];
        at.vars.push(v.moves);
        if (v.error) {
          v.moves.failed = letter; // callers may drop a variation that does not play through
        }
        Object.assign(markers, v.markers);
        if (v.error) {
          varErrors.push({ letter, message: 'варіант ' + letter + ': ' + v.error.message, legal: v.error.legal });
        }
      }
    }
    for (const letter of pending) {
      varErrors.push({ letter, message: 'варіант ' + letter + ' не прив\'язаний до ходу' });
    }
    return { moves: main.moves, error: main.error, varErrors, result: parsed.result, parsed };
  }

  // Position written as text under a 10x10 diagram (Dutch / French / English):
  //   "Zwart: 2, 3, 6/14, 16 en 26. Wit: 22, 28, 31/38 en 48."
  //   "Zwart een dam op 45 en twee schijven op 8 en 11. Wit vijf schijven op: 22, 27."
  // "6/14" is a range. Returns { white: {men, kings}, black: {...}, turn } or null.
  const SIDE_WORDS = { zwart: 'b', noir: 'b', noirs: 'b', black: 'b', wit: 'w', blanc: 'w', blancs: 'w', white: 'w' };
  const KING_WORDS = /^(dam|dammen|dame|dames|king|kings|d)$/;
  const MAN_WORDS = /^(schijf|schijven|pion|pions|man|men|piece|pieces)$/;
  const FILLER = /^(een|twee|drie|vier|vijf|zes|zeven|acht|negen|tien|elf|twaalf|op|en|et|and|on|sur|à|a|un|une|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|one|two|three|four|five)$/;

  function parsePositionText(text) {
    if (!V.numeric) {
      return null;
    }
    const words = String(text).toLowerCase()
      .replace(/[–—]/g, '-')
      .replace(/(\d)\s*\/\s*(\d)/g, '$1/$2')
      .replace(/[:;,.()]/g, ' $& ')
      .split(/\s+/)
      .filter(Boolean);
    const found = { w: null, b: null };
    let side = null;
    let mode = 'man';
    let got = 0;
    const max = N * N / 2;
    const add = (n) => {
      if (n >= 1 && n <= max) {
        found[side][mode === 'king' ? 'kings' : 'men'].push(String(n));
        got++;
      }
    };
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      // A side's list is read once; later mentions ("Zwart aan zet speelde
      // 11-16") are ordinary text.
      if (SIDE_WORDS[w] && !(found[SIDE_WORDS[w]] && found[SIDE_WORDS[w]].done)) {
        if (side && got > 0) {
          found[side].done = true;
        }
        side = SIDE_WORDS[w];
        if (!found[side]) {
          found[side] = { men: [], kings: [] };
        }
        mode = 'man';
        got = 0;
        continue;
      }
      if (!side) {
        continue;
      }
      const next = words[i + 1] || '';
      if (/^\d+$/.test(w) && (KING_WORDS.test(next) || MAN_WORDS.test(next))) {
        continue; // a count ("5 schijven"), not a square
      }
      if (KING_WORDS.test(w)) {
        mode = 'king';
        continue;
      }
      if (MAN_WORDS.test(w)) {
        mode = 'man';
        continue;
      }
      const range = /^(\d{1,2})\/(\d{1,2})$/.exec(w);
      if (range) {
        for (let n = Number(range[1]); n <= Number(range[2]); n++) {
          add(n);
        }
        continue;
      }
      const kingSq = /^d(\d{1,2})$/.exec(w);
      if (kingSq) {
        mode = 'king';
        add(Number(kingSq[1]));
        mode = 'man';
        continue;
      }
      if (/^\d{1,2}$/.test(w)) {
        add(Number(w));
        continue;
      }
      if (FILLER.test(w) || /^[:;,.()]$/.test(w)) {
        if (w === '.' && got > 0) {
          found[side].done = true;
          side = null; // sentence over
        }
        continue;
      }
      if (got > 0) {
        found[side].done = true;
        side = null; // an ordinary word: the list is over
      }
    }
    if (!found.w || !found.b) {
      return null;
    }
    const total = ['w', 'b'].reduce((a, c) => a + found[c].men.length + found[c].kings.length, 0);
    if (total === 0) {
      return null;
    }
    const lower = String(text).toLowerCase();
    let turn = 'w';
    if (/zwart\s+(is\s+)?aan\s+(zet|slag)|(les\s+)?noirs?\s+(jouent|au\s+trait)|black\s+to\s+(move|play)/.test(lower)) {
      turn = 'b';
    }
    return { white: found.w, black: found.b, turn };
  }

  function positionFromText(text) {
    const p = parsePositionText(text);
    if (!p) {
      return null;
    }
    const pos = emptyPosition();
    pos.turn = p.turn;
    for (const [color, part] of [['w', p.white], ['b', p.black]]) {
      for (const s of part.men) {
        pos.pieces[s] = color;
      }
      for (const s of part.kings) {
        pos.pieces[s] = color.toUpperCase();
      }
    }
    return pos;
  }

  // Cut free text (OCR of a page) into candidate solutions by their format only:
  // a run of move-like words, ended by "+" or "=" unless lettered variations
  // ("A(f4) ...") follow. Which board a candidate belongs to is decided later
  // by playing it, never by numbers or position on the page.
  function isNotationWord(w) {
    if (/^\d+\.+$/.test(w)) {
      return true; // move number "12." / "1..."
    }
    if (/^\d{1,2}([-x:]\d{1,2})+[,!?+=)]*$/.test(w)) {
      return true; // numeric 10x10 move "32-28"
    }
    if (/^(?:[A-D]\d?){1,3}\)[,.]*$/.test(w)) {
      return true; // variation marker split off by a space: "(c7 A),"
    }
    if (/^1[1-8][!?+=,)]*$/.test(w)) {
      return true; // OCR "18" for "f8"
    }
    return /^[a-hA-D0-9:x\-!?()+=\/,.|]+$/.test(w) && /[a-h]/.test(w);
  }

  function findSolutions(text) {
    const words = String(text)
      .replace(/[авсдефгһн]/g, (ch) => CYR_LOWER[ch])
      .replace(/[АВСД]/g, (ch) => CYR_UPPER[ch])
      .replace(/[–—]/g, '-')
      .replace(/×/g, 'x')
      .replace(/\S*:\/\/\S*/g, ' \u0000 ') // links break a run
      .split(/\s+/)
      .filter(Boolean);
    const out = [];
    let cur = [];
    const flush = () => {
      if (cur.length > 0) {
        out.push(cur.join(' '));
      }
      cur = [];
    };
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (!isNotationWord(w)) {
        flush();
        continue;
      }
      cur.push(w);
      if (/\.\.\.$/.test(w) && !/^\d+\.+$/.test(w)) {
        flush(); // "dc7(d6)..." - an excerpt, not a full solution
        continue;
      }
      const ends = /[+=][,.)]*$/.test(w);
      const next = words[i + 1] || '';
      const variationFollows = /^[A-D]\d?\(/.test(next);
      if (ends && !variationFollows) {
        flush();
      }
    }
    flush();
    return out.concat(chainGameRecord(out));
  }

  // A game record broken by comments ("23. 39-34 9-14 sans crainte de: (...)
  // 24. 33-29 12-17"): pieces whose move numbers continue are joined into one
  // more candidate. Pieces without a leading move number (variations) are left out.
  function chainGameRecord(segs) {
    const numbered = segs.map((seg) => {
      const nums = (seg.match(/(^|\s)(\d+)\.+(?=\s|$)/g) || []).map((x) => parseInt(x, 10));
      const leads = /^\d+\.+(\s|$)/.test(seg);
      return { seg, first: nums[0], last: nums[nums.length - 1], leads };
    });
    const chains = [];
    let cur = null;
    for (const p of numbered) {
      const solved = /[+=][,.)]*$/.test(p.seg); // a finished problem solution, not a game piece
      if (!p.leads || solved) {
        continue;
      }
      const continues = cur && p.first >= cur.last && p.first <= cur.last + 1;
      if (continues) {
        cur.parts.push(p.seg);
        cur.last = p.last;
        continue;
      }
      if (cur && cur.parts.length > 1) {
        chains.push(cur.parts.join(' '));
      }
      cur = { parts: [p.seg], last: p.last };
    }
    if (cur && cur.parts.length > 1) {
      chains.push(cur.parts.join(' '));
    }
    return chains;
  }

  // Split a page of solutions "001. ... 002. ..." into { 1: '...', 2: '...' }.
  function splitSolutions(text) {
    const out = {};
    const re = /(?:^|[^\d])(\d{3})\s*[.,]/g;
    const marks = [];
    let m;
    while ((m = re.exec(text)) !== null) {
      marks.push({ n: Number(m[1]), at: m.index + m[0].length });
    }
    marks.forEach((mk, i) => {
      const end = i + 1 < marks.length ? marks[i + 1].at - 5 : text.length;
      out[mk.n] = text.slice(mk.at, end).trim();
    });
    return out;
  }

  // ---------- PDN ----------
  // moves: strings or { n, ann, vars: [[move...]] }
  function movetext(moves, turn, num) {
    const out = [];
    let needNum = true;
    for (const raw of moves) {
      const m = typeof raw === 'string' ? { n: raw } : raw;
      if (turn === 'w') {
        out.push(num + '. ' + m.n + (m.ann || ''));
      } else if (needNum) {
        out.push(num + '... ' + m.n + (m.ann || ''));
      } else {
        out.push(m.n + (m.ann || ''));
      }
      needNum = false;
      for (const v of m.vars || []) {
        out.push('(' + movetext(v, turn, num) + ')');
        needNum = true;
      }
      if (turn === 'b') {
        num++;
      }
      turn = turn === 'w' ? 'b' : 'w';
    }
    return out.join(' ');
  }

  // Build PDN text for one game.
  function toPDN(opts) {
    const start = opts.start;
    const moves = opts.moves || [];
    const result = opts.result || '*';
    const tags = [
      ['Event', opts.event || ''],
      ['Date', opts.date || '????.??.??'],
      ['White', opts.white || ''],
      ['Black', opts.black || ''],
      ['Result', result],
      ['GameType', V.gameType],
    ];
    if (!samePosition(start, initialPosition())) {
      tags.push(['SetUp', '1']);
      tags.push(['FEN', toFEN(start)]);
    }
    const lines = tags.map(([k, v]) => '[' + k + ' "' + String(v).replace(/"/g, "'") + '"]');
    let body = movetext(moves, start.turn, 1);
    if (opts.comment) {
      body = '{' + String(opts.comment).replace(/[{}]/g, '') + '} ' + body;
    }
    body = (body ? body + ' ' : '') + result;
    return lines.join('\n') + '\n\n' + wrap(body, 80) + '\n';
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

  // ---------- PDN, Aurora Borealis dialect ----------
  // Format taken from files saved by Aurora Borealis 3.6 itself:
  //   captures "a3xg5" (start and end square only), black moves never numbered,
  //   a variation is "( ... )" right after the move it replaces, comments "{ ... }".
  function auroraMove(n) {
    const isCapture = n.indexOf(':') >= 0 || n.indexOf('x') >= 0;
    const squares = n.split(/[:x-]/);
    return squares[0] + (isCapture ? 'x' : '-') + squares[squares.length - 1];
  }

  function auroraComment(text) {
    return '{ ' + String(text).replace(/[{}]/g, '').replace(/\s+/g, ' ').trim() + ' }';
  }

  function auroraMovetext(moves, turn, num) {
    const out = [];
    for (const raw of moves) {
      const m = typeof raw === 'string' ? { n: raw } : raw;
      if (m.comment) {
        out.push(auroraComment(m.comment));
      }
      const text = auroraMove(m.n);
      out.push(turn === 'w' ? num + '. ' + text : text);
      for (const v of m.vars || []) {
        out.push('( ' + auroraMovetext(v, turn, num) + ' )');
      }
      if (turn === 'b') {
        num++;
      }
      turn = turn === 'w' ? 'b' : 'w';
    }
    return out.join(' ');
  }

  const AURORA_RESULTS = { '2-0': '1-0', '0-2': '0-1', '1-1': '1/2-1/2' };

  // Build one game the way Aurora Borealis writes it. Text only: save the file
  // as Windows-1251 with CRLF line ends (see encodeCp1251).
  function toAuroraPDN(opts) {
    const start = opts.start;
    const result = AURORA_RESULTS[opts.result] || opts.result || '*';
    const tags = [
      ['White', opts.white || ''],
      ['Black', opts.black || ''],
      ['Event', opts.event || ''],
      ['Site', opts.site || ''],
      ['Round', opts.round || ''],
      ['Date', opts.date || ''],
      ['Result', result],
      ['GameType', V.gameType],
      ['Setup', '1'],
      ['FEN', toFEN(start) + '.'],
    ];
    const lines = tags.map(([k, v]) => '[' + k + ' "' + String(v).replace(/"/g, "'") + '"]');
    let body = auroraMovetext(opts.moves || [], start.turn, 1);
    if (opts.comment) {
      body = auroraComment(opts.comment) + (body ? ' ' + body : '');
    }
    body = (body ? body + ' ' : '') + result;
    return (lines.join('\n') + '\n\n' + wrap(body, 75) + '\n\n').replace(/\n/g, '\r\n');
  }

  return {
    toAuroraPDN, auroraMovetext,
    variant: V.id, size: N, FILES, DARK, sq, parseSq, isDark, colorOf, isKing,
    initialPosition, emptyPosition, clonePos,
    generateMoves, applyMove, notation, findMove, playMoves,
    normalizeMoveText, parseMoveText, extractMoves,
    toFEN, fromFEN, samePosition, toPDN,
    isProblemNotation, parseProblem, playProblem, splitSolutions, findSolutions, positionFromText, movetext,
  };
  }

  const api = makeEngine(VARIANTS.ru);
  api.intl = makeEngine(VARIANTS.intl);
  api.ru = api;
  api.br = makeEngine(VARIANTS.br);
  api.forVariant = (id) => (id === 'intl' ? api.intl : (id === 'br' ? api.br : api));

  // Windows-1251 bytes (Aurora Borealis reads PDN files in this encoding).
  // Characters outside the code page become "?".
  const CP1251_EXTRA = {
    'Ё': 0xA8, 'ё': 0xB8, 'Є': 0xAA, 'є': 0xBA, 'І': 0xB2, 'і': 0xB3, 'Ї': 0xAF, 'ї': 0xBF,
    'Ґ': 0xA5, 'ґ': 0xB4, '№': 0xB9, '«': 0xAB, '»': 0xBB, '–': 0x96, '—': 0x97, '…': 0x85,
    '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, ' ': 0xA0,
  };
  api.encodeCp1251 = (text) => {
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const code = text.charCodeAt(i);
      if (code < 0x80) {
        bytes[i] = code;
      } else if (code >= 0x410 && code <= 0x44F) {
        bytes[i] = code - 0x410 + 0xC0;
      } else if (CP1251_EXTRA[ch] !== undefined) {
        bytes[i] = CP1251_EXTRA[ch];
      } else {
        bytes[i] = 0x3F;
      }
    }
    return bytes;
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.Rules = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
