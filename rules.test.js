// Run: node rules.test.js
'use strict';
const assert = require('assert');
const R = require('./rules.js');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    console.log('FAIL ' + name + '\n     ' + e.message);
    process.exitCode = 1;
  }
}

const notations = (pos) => R.generateMoves(pos).map(R.notation).sort();

test('initial position: 12 + 12, 7 white moves', () => {
  const pos = R.initialPosition();
  assert.strictEqual(Object.keys(pos.pieces).length, 24);
  assert.deepStrictEqual(notations(pos), ['a3-b4', 'c3-b4', 'c3-d4', 'e3-d4', 'e3-f4', 'g3-f4', 'g3-h4']);
});

test('capture is mandatory', () => {
  const pos = R.fromFEN('W:Wc3,a1:Bd4');
  assert.deepStrictEqual(notations(pos), ['c3:e5']);
});

test('man captures backwards', () => {
  const pos = R.fromFEN('W:We5:Bd4');
  assert.deepStrictEqual(notations(pos), ['e5:c3']);
});

test('multi capture chain', () => {
  const pos = R.fromFEN('W:Wa1:Bb2,d4');
  assert.deepStrictEqual(notations(pos), ['a1:c3:e5']);
});

test('promotion mid-capture continues as king', () => {
  // d6 jumps e7 and promotes on f8, then as a king takes g7 landing h6.
  const pos = R.fromFEN('W:Wd6:Be7,g7');
  assert.deepStrictEqual(notations(pos), ['d6:f8:h6']);
});

test('flying king moves and captures', () => {
  const pos = R.fromFEN('W:WKa1:Bd4');
  const n = notations(pos);
  assert.ok(n.includes('a1:e5'));
  assert.ok(n.includes('a1:h8'));
  assert.ok(n.every((m) => m.includes(':')));
});

test('king must land where capture continues', () => {
  const pos = R.fromFEN('W:WKa1:Bc3,f2');
  // After taking c3 only the d4 landing continues (d4 takes f2 via e3, lands g1).
  assert.deepStrictEqual(notations(pos), ['a1:d4:g1']);
});

test('no double jump over same piece (Turkish strike)', () => {
  const pos = R.fromFEN('W:WKa1:Bc3');
  const moves = R.generateMoves(pos);
  assert.ok(moves.every((m) => m.captured.length === 1));
});

test('findMove matches short capture notation', () => {
  const pos = R.fromFEN('W:Wa1:Bb2,d4');
  const r = R.findMove(pos, 'a1:e5');
  assert.ok(r.move);
  assert.deepStrictEqual(r.move.captured.sort(), ['b2', 'd4']);
});

test('playMoves applies and flags illegal move', () => {
  const { results } = R.playMoves(R.initialPosition(), ['c3-d4', 'f6-e5', 'd4:f6', 'a1-b2']);
  assert.deepStrictEqual(results.map((r) => r.status), ['ok', 'ok', 'ok', 'error']);
});

test('extractMoves from OCR text with cyrillic and confusions', () => {
  const text = '1. с3-d4  f6 - e5\n2. d4:f6 g7xe5 3. bl-c2';
  assert.deepStrictEqual(R.extractMoves(text), ['c3-d4', 'f6-e5', 'd4:f6', 'g7:e5', 'b1-c2']);
});

test('FEN round trip', () => {
  const fen = 'B:Wc3,Kh8:BKd2,a7';
  assert.strictEqual(R.toFEN(R.fromFEN(fen)), fen);
});

test('PDN: setup position, black to move', () => {
  const pdn = R.toPDN({ start: R.fromFEN('B:Wc3:Bd6'), moves: ['d6-e5', 'c3-d4'] });
  assert.ok(pdn.includes('[GameType "25"]'));
  assert.ok(pdn.includes('[FEN "B:Wc3:Bd6"]'));
  assert.ok(pdn.includes('1... d6-e5 2. c3-d4 *'));
});

test('PDN: initial position has no FEN tag', () => {
  const pdn = R.toPDN({ start: R.initialPosition(), moves: ['c3-d4'] });
  assert.ok(!pdn.includes('FEN'));
  assert.ok(pdn.includes('1. c3-d4 *'));
});

test('OCR lost file letter is resolved by legal moves', () => {
  assert.deepStrictEqual(R.extractMoves('2.d4:6 ...'), ['d4:?6']);
  const { results } = R.playMoves(R.initialPosition(), ['c3-d4', 'f6-e5', 'd4:?6']);
  assert.strictEqual(results[2].notation, 'd4:f6');
});

test('OCR misread digit and glued move number', () => {
  assert.deepStrictEqual(R.extractMoves('1... b6-ab 2. c3-b4'), ['b6-a?', 'c3-b4']);
  assert.deepStrictEqual(R.extractMoves('1...b6-a52. c3-b4'), ['b6-a5', 'c3-b4']);
  const start = R.fromFEN('B:Wc3,e3,a1,Kh6:Bf6,b6,Kd8,a7');
  const { results } = R.playMoves(start, ['b6-a?', 'c3-b4']);
  assert.deepStrictEqual(results.map((r) => r.notation), ['b6-a5', 'c3-b4']);
});

test('ambiguous wildcard is reported, not guessed', () => {
  const { results } = R.playMoves(R.initialPosition(), ['c3-?4']);
  assert.strictEqual(results[0].status, 'error');
});

const BOOK = [
  ['W:Wa1,c1,g1,b2,d2,e3,d4,f4,e5:Bh2,g3,g5,d6,h6,a7,c7,e7', 'c5!, d6!!(c5) d4!!(e1) d2, h4(b6) d8(c5) a5(a3) e1!!(d4) d2(e3) f4+ Фейсбук, 07.12.2025, МІФ-2, 10.12.2025', 19],
  ['W:Wc1,e1,g1,g3,b4,d4,a5,c5:Ba3,h4,d6,a7,c7,e7,g7,d8', 'e5!!(f2) g3!, d6!!(e5) b6!!(a7:c5) h6(d4) hd2(e7) h6!(c3) g7(ab2, d2) c3, c5(f6) d6(g5) c7(f4) b8(e3) f2, a7+ Фейсбук, 16.05.2025', 31],
  ['W:Wa1,e1,g1,f2,c3,b4,d4,a5,c5,b6:Bb2,e3,f4,e5,f6,a7,c7,d8,h8', 'h2, f2, f2, e7(a3) f8(b6, b6) h6(g7, c5, c5) hg3!!(ed4A) f4!(c3B) e3(b4) e5(a3) d6(ab2), d4, c3(d6) d4+ A(cd4) b2+ B(b4) e5!, b2(e5) e3(a3) c3+ Фейсбук, 22.03.2025, МІФ-2, 23.03.2025', 33],
  ['W:Wc1,g1,b2,d2,h2,c3,d4,g5,f6,h6:Ba3,b4,h4,a5,c5,e5,b6,g7,f8,h8', 'g3!!(f2) e3(f4) e7, f8, e5, g5, h6(e3) f4, e3, fg5, e3(cb4A) hf4(a3) e5(b4) f6(c5) fd4(g7) h8(d4) c5+ A(ab4) d4, c7/d8+ Фейсбук, 14.02.2025', 33],
];

BOOK.forEach(([fen, sol, halfMoves], i) => {
  test('book problem ' + (i + 1) + ' plays fully (forced moves, file hints, variations)', () => {
    const r = R.playProblem(R.fromFEN(fen), sol);
    assert.strictEqual(r.error, null, r.error && r.error.message);
    assert.deepStrictEqual(r.varErrors, []);
    assert.strictEqual(r.moves.length, halfMoves);
    assert.strictEqual(r.result, '+');
  });
});

test('problem variations land in PDN', () => {
  const r = R.playProblem(R.fromFEN(BOOK[2][0]), BOOK[2][1]);
  const pdn = R.toPDN({ start: R.fromFEN(BOOK[2][0]), moves: r.moves, result: '2-0' });
  assert.ok(pdn.includes('(10... c5-d4 11. a1-b2)'));
  assert.ok(pdn.includes('10. h2-g3!!'));
  assert.ok(pdn.trim().endsWith('2-0'));
});

test('isProblemNotation tells formats apart', () => {
  assert.ok(R.isProblemNotation('c5!, d6!!(c5) d4'));
  assert.ok(!R.isProblemNotation('1. c3-d4 f6-e5 2. d4:f6'));
});

test('splitSolutions maps 001., 002. to numbers', () => {
  const m = R.splitSolutions('001. c5!, d6 f4+ Facebook 002. e5!!(f2) a7+ text');
  assert.ok(m[1].startsWith('c5!'));
  assert.ok(m[2].startsWith('e5!!(f2)'));
});

test('OCR misreads in book notation are recovered', () => {
  const ocr1 = 'c5!, d6!!(c5) d4!!(e1) d2, h4(b6) d8(c5) a5(a3) e1!!(d4) d2(e3) fa+ Decbx, 07.12.2025, 1D-2, 10.12.2025';
  const r1 = R.playProblem(R.fromFEN(BOOK[0][0]), ocr1);
  assert.strictEqual(r1.error, null);
  assert.strictEqual(r1.moves[r1.moves.length - 1].n, 'd2:f4');
  const ocr4 = 'g3!1(f2) e3(f4) e7, 18, e5, g5, h6(e3) f4, e3, fg5, e3(cb4A) hfd(a3) e5(b4) f6(c5) fd4(g7) h8(d4) c5+ A(ab4) d4, c7/d8+ Decbx, 14.02.2025';
  const r4 = R.playProblem(R.fromFEN(BOOK[3][0]), ocr4);
  assert.strictEqual(r4.error, null, r4.error && r4.error.message);
  assert.strictEqual(r4.moves.length, BOOK[3][2]);
});

test('fmjd style: spaced variation markers', () => {
  const fen = 'W:WKa7,g7,b6,f6,g5:Bf8,Kd6,h6,a5,e5,d4';
  const r = R.playProblem(R.fromFEN(fen), 'e7(c7 A), ee3, b8, c1+ A(f4), g5(f4), c7(g3), d8(h2), e7(d4 B), g1+ B(b4), a3(g1), a3-c5+');
  assert.strictEqual(r.error, null, r.error && r.error.message);
  assert.deepStrictEqual(r.varErrors, []);
  assert.strictEqual(r.result, '+');
});

test('findSolutions cuts solutions by format, keeps variations, drops links and notes', () => {
  const ocr = 'e x., 2022.\n1e. d6(ce5), dc7(d6)...\nh://fd.g/da2/ae/16633944472.g\ne7(c7 A), ee3, b8, c1+ A(f4), g5(f4),\nc7(g3), d8(h2), e7(d4 B), g1+ B(b4), a3(g1), a3-c5+\neaa gaa x+a';
  const segs = R.findSolutions(ocr);
  const main = segs.find((x) => x.startsWith('e7(c7'));
  assert.ok(main && main.endsWith('a3-c5+'), JSON.stringify(segs));
  assert.ok(!segs.some((x) => x.includes('//')));
  const book = R.findSolutions('001. c5!, d6 f4+ Фейсбук, 07.12.2025 002. e5!!(f2) a7+ text');
  assert.deepStrictEqual(book, ['001. c5!, d6 f4+', '002. e5!!(f2) a7+']);
});

test('solver proves known problems and says honestly when it cannot', () => {
  const S = require('./solver.js');
  const nar = S.solve(R, R.fromFEN('W:WKa5,c5,c3,g3,a1,c1,e1:BKd8,e7,g7,e5,g5,f4,a3,h2'), 'w', { timeMs: 20000 });
  assert.strictEqual(nar.status, 'win');
  assert.strictEqual(nar.moves[0].n, 'c1-b2');
  const shk = S.solve(R, R.fromFEN('W:WKa7,g7,b6,f6,g5:Bf8,Kd6,h6,a5,e5,d4'), 'w', { timeMs: 30000 });
  assert.strictEqual(shk.status, 'win');
  assert.strictEqual(shk.moves[0].n, 'f6-e7');
  const lost = S.solve(R, R.fromFEN('W:Wc3:Bd4'), 'b', { timeMs: 5000 });
  assert.notStrictEqual(lost.status, 'win'); // black is to lose a man at once
  const quick = S.solve(R, R.fromFEN('W:Wa1:Bh8'), 'w', { timeMs: 1000 });
  assert.strictEqual(quick.status, 'unknown');
});

// ---------- international 10x10 ----------
const I = R.intl;
const inot = (pos) => I.generateMoves(pos).map(I.notation).sort();

test('10x10: numbering 1 = b10, 46 = a1, 50 = i1', () => {
  assert.deepStrictEqual(I.parseSq('1'), [1, 9]);
  assert.deepStrictEqual(I.parseSq('46'), [0, 0]);
  assert.deepStrictEqual(I.parseSq('50'), [8, 0]);
  assert.strictEqual(I.sq(0, 0), '46');
});

test('10x10: initial position 20 + 20, 9 white moves', () => {
  const pos = I.initialPosition();
  assert.strictEqual(Object.keys(pos.pieces).length, 40);
  assert.strictEqual(pos.pieces['31'], 'w');
  assert.strictEqual(pos.pieces['20'], 'b');
  assert.strictEqual(I.generateMoves(pos).length, 9);
});

test('10x10: majority capture is mandatory', () => {
  // 32 can take 27 (one piece) or 28 then 18 (two pieces): only the longer one.
  const pos = I.fromFEN('W:W32,37:B27,28,18,8');
  const n = inot(pos);
  assert.ok(n.every((m) => m.startsWith('32x') || m.startsWith('37x')));
  const moves = I.generateMoves(pos);
  const most = Math.max(...moves.map((m) => m.captured.length));
  assert.ok(moves.every((m) => m.captured.length === most));
});

test('10x10: man passing the last rank mid-capture does not promote', () => {
  const pos = I.fromFEN('W:W13:B8,7'); // 13x2x12: touches rank 10 at 2
  const moves = I.generateMoves(pos);
  const m = moves.find((x) => x.captured.length === 2);
  assert.ok(m, inot(pos).join(' '));
  const after = I.applyMove(pos, m);
  assert.strictEqual(after.pieces[m.path[m.path.length - 1]], 'w');
});

test('10x10: ending on the last rank promotes', () => {
  const after = I.applyMove(I.fromFEN('W:W7:B1'), I.findMove(I.fromFEN('W:W7:B1'), '7-2').move);
  assert.strictEqual(after.pieces['2'], 'W');
});

test('10x10: position from text (ranges, kings, counts, side to move)', () => {
  const a = I.positionFromText('Zwart: 2, 3, 6/14, 16, 19, 23, 24 en 26.\nWit: 22, 28, 31/38, 40, 42, 43, 45, 46 en 48.');
  assert.strictEqual(Object.keys(a.pieces).length, 32);
  assert.strictEqual(a.pieces['10'], 'b');
  assert.strictEqual(a.pieces['36'], 'w');
  const b = I.positionFromText('Zwart een dam op 45 en twee schijven op 8 en 11. Wit vijf schijven op: 22, 27, 32, 33 en 37. Zwart aan zet speelde 11—16.');
  assert.strictEqual(I.toFEN(b), 'B:W37,32,33,27,22:BK45,11,8');
  const c = I.positionFromText('Zwart 5 schijven op 6, 16, 21, 25 en 35. Wit 5 schijven op 23, 31, 34, 37 en 39. Wit speelde 23—19 (25—30)');
  assert.strictEqual(I.toFEN(c), 'W:W37,39,31,34,23:B35,21,25,16,6');
});

test('10x10: game record broken by comments is chained by move numbers', () => {
  const t = '20. 34—29 23×34 21. 40×20 14×25 sans crainte de: (34—30, 38×20) qui perdrait 22. 43—39 10—15 Les blancs. 22. 15—20?';
  const segs = I.findSolutions(t);
  assert.ok(segs.includes('20. 34-29 23x34 21. 40x20 14x25 22. 43-39 10-15 22. 15-20?'), JSON.stringify(segs));
});

test('10x10: game record and PDN', () => {
  const moves = I.extractMoves('1. 32-28 19-23 2. 28x19 14x23');
  assert.deepStrictEqual(moves, ['32-28', '19-23', '28x19', '14x23']);
  const { results } = I.playMoves(I.initialPosition(), moves);
  assert.ok(results.every((r) => r.status === 'ok'), JSON.stringify(results));
  const pdn = I.toPDN({ start: I.fromFEN('W:W32:B19'), moves: ['32-28'] });
  assert.ok(pdn.includes('[GameType "20"]'));
  assert.ok(pdn.includes('[FEN "W:W32:B19"]'));
});

// Expected strings below are copied from files saved by Aurora Borealis 3.6.
test('Aurora PDN: variation on a black move has no move number', () => {
  const line = (t) => t.split(' ');
  const moves = [
    'c3-d4',
    { n: 'g1:f2:a3', vars: [line('g1xf8 a5-b6 f8xa3 c1-b2 a3xe7 d8xg5 h6xh2 b6-g1')] },
    'c1-d2', 'a3xf8', 'd8-e7', 'f8xh4', 'a5-d8', 'h4xe7', 'd8xg5',
  ];
  const text = R.auroraMovetext(moves, 'w', 1);
  assert.strictEqual(text, '1. c3-d4 g1xa3 ( g1xf8 2. a5-b6 f8xa3 3. c1-b2 a3xe7 4. d8xg5 h6xh2 5. b6-g1 ) '
    + '2. c1-d2 a3xf8 3. d8-e7 f8xh4 4. a5-d8 h4xe7 5. d8xg5');
});

test('Aurora PDN: variation on a white move, nested variation, comment', () => {
  const moves = [
    'f6-g7', 'h4xb6',
    { n: 'g7-f8', vars: [['f4-e5', 'a3xc5', 'g7-f8']] },
    'a3xc5', 'f4-e5',
  ];
  assert.strictEqual(R.auroraMovetext(moves, 'w', 1),
    '1. f6-g7 h4xb6 2. g7-f8 ( 2. f4-e5 a3xc5 3. g7-f8 ) a3xc5 3. f4-e5');
  const nested = [
    'd6-b4',
    { n: 'c3xc7', vars: [['f4xd6', 'h2xb8', { n: 'c3xc7', vars: [['e1xg3', 'h4xf2']] }, 'b8xh6']] },
    { n: 'e7-d6', vars: [[{ n: 'a7-b6', comment: 'дв.' }]] },
  ];
  assert.strictEqual(R.auroraMovetext(nested, 'w', 1),
    '1. d6-b4 c3xc7 ( f4xd6 2. h2xb8 c3xc7 ( e1xg3 3. h4xf2 ) 3. b8xh6 ) 2. e7-d6 ( { дв. } 2. a7-b6 )');
});

test('Aurora PDN: tags, FEN with trailing dot, CRLF, result', () => {
  const pdn = R.toAuroraPDN({
    start: R.fromFEN('W:Wc1,g1,b2,f2,d4,h4,b6:Bg3,b4,d6,f6,h6,b8,h8'),
    moves: ['b2-a3', 'g3:f2:e1'], result: '2-0',
    white: 'Шклудов П.', event: 'Планета Петр Шклудов 2022', date: '2022.8.24',
  });
  const lines = pdn.split('\r\n');
  assert.deepStrictEqual(lines.slice(0, 12), [
    '[White "Шклудов П."]', '[Black ""]', '[Event "Планета Петр Шклудов 2022"]', '[Site ""]', '[Round ""]',
    '[Date "2022.8.24"]', '[Result "1-0"]', '[GameType "25"]', '[Setup "1"]',
    '[FEN "W:Wc1,g1,b2,f2,d4,h4,b6:Bg3,b4,d6,f6,h6,b8,h8."]', '', '1. b2-a3 g3xe1 1-0',
  ]);
  assert.ok(!/[^\r]\n/.test(pdn));
  assert.ok(pdn.split('\r\n').every((l) => l.length <= 75));
});

test('Windows-1251 encoding', () => {
  assert.deepStrictEqual(Array.from(R.encodeCp1251('Шклудов П. і№x')),
    [0xD8, 0xEA, 0xEB, 0xF3, 0xE4, 0xEE, 0xE2, 0x20, 0xCF, 0x2E, 0x20, 0xB3, 0xB9, 0x78]);
});

test('problem notation: two markers on one move and numbered markers', () => {
  const p = R.parseProblem('c3(d4 BC), e5(f6 A1), g7+ B(h6), d4+ C(f6), g5+ A1(g1), h2+');
  assert.deepStrictEqual(Object.keys(p.vars), ['B', 'C', 'A1']);
  assert.strictEqual(p.main[1].marker, 'BC');
  assert.strictEqual(p.main[3].marker, 'A1');
  assert.strictEqual(p.vars.A1[0].sq, 'g1');
  const found = R.findSolutions('c3(d4 BC), e5(f6), g5+\nB(h6), d4, g5+ C(f6), fg5(e5), g5+\nтекст');
  assert.strictEqual(found.length, 1);
  assert.ok(found[0].endsWith('g5+'));
});

test('problem notation: skipped reply that is not forced is found by the continuation', () => {
  // after c3 d2:b4, b8 f4:d2, c1:e3 black takes h2:f4:d2 or h6:f4:d2 - the author wrote neither
  const start = R.fromFEN('W:Wc1,b2,a3,e3,g3,g5,a7:Bd2,h2,f4,c5,e5,d6,h6,h8');
  const p = R.playProblem(start, 'c3, b8, e3, a7, g7, c1+');
  assert.strictEqual(p.error, null);
  assert.ok(p.moves.some((m) => m.inferred));
});

test('problem notation: path files before the square, lowercase marker', () => {
  const tk = R.parseProblem('hdg5(c3), a7(b6 a), c7+ A(g3), h2+');
  assert.strictEqual(tk.main[0].from, 'h');
  assert.deepStrictEqual(tk.main[0].via, ['d']);
  assert.strictEqual(tk.main[3].marker, 'A');
  assert.deepStrictEqual(Object.keys(tk.vars), ['A']);
});

test('problem notation: king capture with two stopping squares is one move', () => {
  // f8 takes e7 and b4, ending on a3, via d6 or via c5 - same pieces, same square
  const start = R.fromFEN('W:WKf8,h2:Be7,b4,h8');
  const p = R.playProblem(start, 'a3(g7), g3+');
  assert.strictEqual(p.error, null, JSON.stringify(p.error));
});

test('a misread board is recognised as impossible', () => {
  const { impossible } = require('./tools/sane.js');
  assert.strictEqual(impossible(R.fromFEN('W:Wc3,Kd8:Bf6,Kc1'), 8), '');
  assert.ok(impossible(R.fromFEN('W:Wc3,d8:Bf6'), 8));
  assert.ok(impossible(R.fromFEN('W:W:Bg5'), 8));
  assert.ok(impossible(R.fromFEN('W:Wa1,c1,e1,g1,b2,d2,f2,h2,a3,c3,e3,g3,b4:Bf6'), 8));
  assert.strictEqual(impossible(R.intl.fromFEN('W:W50,K1:B6,K46'), 10), '');
});

test('10x10 short record: destinations only, replies, variations', () => {
  const E = R.intl;
  const start = E.fromFEN('W:W42,33,34,30,21,17,18:B41,38,26,25,20,7,8');
  const p = E.playProblem(start, '17-12, 3(34 A), 43, 12(18 B), 37, 45+ A(17), 21, 18-12, 37, 22(45), 50+ B(8 ), 37, 44/49+');
  assert.strictEqual(p.error, null, JSON.stringify(p.error));
  assert.deepStrictEqual(p.varErrors, []);
  assert.strictEqual(p.result, '+');
  assert.strictEqual(E.auroraMovetext(p.moves.slice(0, 2), 'w', 1), '1. 17-12 38x40');
  const bad = E.playProblem(start, '17-12, 4(34), 43+');
  assert.ok(bad.error);
});

test('planeta: 10x10 solutions are found, flaws and sentences are not', () => {
  const { findNumericSolutions: find } = require('./tools/sources/planeta.js');
  assert.deepStrictEqual(find(['Решение: 12, 1, 18, 4 +', 'ППР: 14, 11, 2, 45 +.']), ['12, 1, 18, 4 +']);
  assert.deepStrictEqual(find(['17-12, 3(34 A), 43, 45+', 'A(17), 21, 50+']), ['17-12, 3(34 A), 43, 45+ A(17), 21, 50+']);
  assert.strictEqual(find(['21, 31, [10, 5, 47 +] 9, 3, 48 +']).length, 1);
  assert.ok(!find(['21, 31, [10, 5, 47 +] 9, 3, 48 +'])[0].includes('47'));
  assert.deepStrictEqual(find(['В этом случае после 32-28(37) 8(48) =.', '9, 3 + или 15, 4 +', 'Лег.: 31(26), 38(32)... =>',
    'Белые: простые 17, 20; черные: простые 7, 9.']), []);
});

test('planeta: a bare line of numbers is a solution, a wrapped list of pieces is not', () => {
  const { findNumericSolutions: find } = require('./tools/sources/planeta.js');
  assert.deepStrictEqual(find(['41 16 22 18 11 2 45.']), ['41, 16, 22, 18, 11, 2, 45 ...']);
  assert.deepStrictEqual(find(['30-24 17 3 20 24 46.']), ['30-24, 17, 3, 20, 24, 46 ...']);
  assert.deepStrictEqual(find(['Белые: простые 17, 20; черные: простые 7, 9, 13,', '15, 26, 32, 35, 37, 38, 44.']), []);
  assert.deepStrictEqual(find(['12, 13, 14, 18, 19, 36, 41, 44.']), []);
});

test('planeta: full game records with a variation', () => {
  const { findGameRecords: find } = require('./tools/sources/planeta.js');
  assert.deepStrictEqual(find(['Mon Aug 07, 2023 02:34', '1.de5 f:d4 2.hg7 fh6 3.df8 bb4 4 a:g3 h:f2 5.bc3 ! d:b2 Vp1',
    '6.fe7 a:c5 7.e:g5 h:f4 8.g:g5 x', 'Vp1 5...a:c5 6.f:a3 d:b2 7.a:g5 h:f4 8.g:g5 x']),
  ['de5 (fd4), hg7 (fh6), df8 (bb4), ag3 (hf2), bc3 (db2 D), fe7 (ac5), eg5 (hf4), gg5+ D(ac5), fa3 (db2), ag5 (hf4), gg5+']);
  assert.deepStrictEqual(find(['1.ef8 h:f2 2.bc3 3.ab6 4.fg5 5.g:g5 x']), ['ef8 (hf2), bc3, ab6, fg5, gg5+']);
  assert.deepStrictEqual(find(['1. d4-e5 d6:d2 2. e1:a1 g5-f4  3. f2-g3 f4-e3 4. g3-f4', 'Во-первых, ничейная позиция. e5(d4)...=.']),
    ['de5 (dd2), ea1 (gf4), fg3 (fe3), gf4 ...']);
  assert.deepStrictEqual(find(['А вдруг 1. это не ход']), []);
});

test('batch: every PDF gets its own .pdn', () => {
  const { pageNumber, uniqueName } = require('./tools/batch.js');
  assert.strictEqual(pageNumber('Иван Навроцкий, 2025г_7.pdf'), '07');
  assert.strictEqual(pageNumber('Петр Шклудов, 2024г-16.pdf'), '16');
  assert.strictEqual(pageNumber('Петр Шклудов, 2024г.pdf'), null);
  const taken = new Set();
  assert.strictEqual(uniqueName('A-2025', taken), 'A-2025.pdn');
  assert.strictEqual(uniqueName('A-2025', taken), 'A-2025-v2.pdn');
});

console.log('\n' + passed + ' passed');
