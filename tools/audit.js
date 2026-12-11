// Second, independent reading of the author's text: does every written move
// appear in the finished movetext, in order, for the right side, and is every
// move the author did not write a forced one?
//   node tools/audit.js <out>/<base>/meta/report.json
// Deliberately does not use Rules.parseProblem / playProblem.
'use strict';
const fs = require('fs');
const R = require('../rules.js');

// "c5(ef4 A), e5+ A(d4), gf4+" -> main line [{side, to, text}] and the number of side lines
function readAuthor(text) {
  const parts = text.split(/[+=]\s*(?=[A-D]\d?\s*\()/);
  const main = [];
  let depth = 0;
  // "h6:d6" = one capture, "f6/h6" = either move (the second becomes a variation)
  const re = /\(|\)|[a-h]{0,3}[a-h][1-8](?:[-:x][a-h][1-8])*(?:\/[a-h]{0,3}[a-h][1-8])*/g;
  const alternatives = (text.match(/[a-h][1-8]\/[a-h]/g) || []).length;
  let m;
  while ((m = re.exec(parts[0])) !== null) {
    if (m[0] === '(') {
      depth++;
    } else if (m[0] === ')') {
      depth--;
    } else {
      const options = m[0].split('/').map((o) => o.slice(-2));
      main.push({ side: depth > 0 ? 'b' : 'w', to: options, text: m[0] });
    }
  }
  return { main, sideLines: parts.length - 1 + alternatives };
}

// Aurora movetext -> main line moves (variations skipped) and number of variations
function readMovetext(movetext) {
  const main = [];
  let depth = 0;
  let variations = 0;
  for (const tk of movetext.split(/\s+/)) {
    if (tk === '(') {
      depth++;
      variations++;
    } else if (tk === ')') {
      depth--;
    } else if (depth === 0 && /^[a-h][1-8][-x][a-h][1-8]$/.test(tk)) {
      main.push(tk);
    }
  }
  return { main, variations };
}

function auditItem(item) {
  const issues = [];
  const author = readAuthor(item.source);
  const file = readMovetext(item.movetext);
  let pos = R.fromFEN(item.fen);
  let at = 0;
  for (const mv of file.main) {
    const [from, to] = mv.split(/[-x]/);
    const legal = R.generateMoves(pos);
    const move = legal.find((x) => x.path[0] === from && x.path[x.path.length - 1] === to);
    if (!move) {
      issues.push('хід ' + mv + ' нелегальний');
      return issues;
    }
    const want = author.main[at];
    const written = want && want.side === pos.turn && want.to.includes(to);
    if (written) {
      at++;
    } else if (legal.length > 1) {
      issues.push('хід ' + mv + ' не написаний автором і не вимушений (варіантів ' + legal.length + ')'
        + (want ? ', в автора далі «' + want.text + '»' : ''));
    }
    pos = R.applyMove(pos, move);
  }
  if (at < author.main.length) {
    issues.push('не всі ходи автора у файлі: лишилось ' + author.main.slice(at).map((x) => x.text).join(' '));
  }
  if (author.sideLines !== file.variations) {
    issues.push('варіантів в автора ' + author.sideLines + ', у файлі ' + file.variations);
  }
  return issues;
}

const report = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).report;
let checked = 0;
let clean = 0;
for (const run of report) {
  for (const item of run.items) {
    if (item.status !== 'ok' || /\d\d/.test(item.fen)) {
      continue;
    }
    checked++;
    const issues = auditItem(item);
    if (issues.length === 0) {
      clean++;
      continue;
    }
    console.log(run.out.slice(-6, -4) + '/' + item.k + ': ' + issues.join('; '));
    console.log('     автор: ' + item.source.slice(0, 150));
    console.log('     ⚠ ' + item.review.join(' | ').slice(0, 150));
  }
}
console.log('Звірено ' + checked + ', без розбіжностей ' + clean + ', з розбіжностями ' + (checked - clean));
