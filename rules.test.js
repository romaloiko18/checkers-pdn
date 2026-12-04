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

console.log('\n' + passed + ' passed');
