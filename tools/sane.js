// Can this position stand on a board at all? A misread diagram usually cannot: empty squares become men.
// -> reason in Ukrainian, or '' when the position is possible.
'use strict';

function impossible(pos, size) {
  const limit = size === 10 ? 20 : 12;
  const count = { w: 0, b: 0 };
  let stuck = '';
  for (const [square, piece] of Object.entries(pos.pieces)) {
    const color = piece.toLowerCase();
    count[color]++;
    const row = size === 10 ? 10 - Math.floor((Number(square) - 1) / 5) : Number(square[1]);
    const lastRow = color === 'w' ? size : 1;
    if (piece === color && row === lastRow) {
      stuck = 'проста ' + (color === 'w' ? 'біла' : 'чорна') + ' на дамковому полі ' + square;
    }
  }
  if (count.w > limit || count.b > limit) {
    return 'забагато шашок: білих ' + count.w + ', чорних ' + count.b;
  }
  if (count.w === 0 || count.b === 0) {
    return 'немає ' + (count.w === 0 ? 'білих' : 'чорних');
  }
  return stuck;
}

module.exports = { impossible };
