#!/usr/bin/env node
// Diagrams that did not get into the sent .pdn files -> one extra .pdn per set + a text report.
// Works from report.json alone (every diagram is there with its FEN, reason and author's text),
// so the PDFs are not needed.
//
//   node tools/missing.js --out <folder> <report.json> [<report.json> ...]
//
// Output: <out>/<base>-missing.pdn (Windows-1251, CRLF; bare positions, result "*", the reason in a
// comment) and <out>/<base>-missing.txt. Check the files with tools/verify.js afterwards.
'use strict';
const fs = require('fs');
const path = require('path');
const R = require('../rules.js');

const { impossible } = require('./sane.js');

const KIND = {
  partial: 'розв’язок із тексту не програється або не має кінця',
  fail: 'у пості немає розв’язку до цієї діаграми',
  board: 'діаграму не вдалося прочитати впевнено',
  notation: 'взяття можливе двома маршрутами',
  ambiguous: 'неоднозначно',
  reread: 'позицію перечитано за картинкою, без розв’язку',
};

function engineOf(fen) {
  return /\d\d|[:,]K?\d/.test(fen) ? R.intl : R;
}

function baseOf(out) {
  return out.replace(/(-\d+)?\.pdn$/i, '');
}

function main() {
  const args = process.argv.slice(2);
  const outAt = args.indexOf('--out');
  if (outAt < 0 || args.length < 3) {
    console.error('usage: node tools/missing.js --out <folder> <report.json> [...]');
    process.exit(2);
  }
  const outDir = args[outAt + 1];
  const files = args.filter((a, i) => i !== outAt && i !== outAt + 1);
  fs.mkdirSync(outDir, { recursive: true });
  const sets = new Map();
  for (const file of files) {
    for (const run of JSON.parse(fs.readFileSync(file, 'utf8')).report) {
      const base = baseOf(run.out);
      if (!sets.has(base)) {
        sets.set(base, []);
      }
      sets.get(base).push(run);
    }
  }
  for (const [base, runs] of sets) {
    runs.sort((a, b) => a.out.localeCompare(b.out, 'en', { numeric: true }));
    const games = [];
    const lines = ['Позиції, яких не було в надісланих файлах: ' + base, ''];
    let n = 0;
    let diagrams = 0;
    for (const run of runs) {
      const missed = run.items.filter((i) => i.status !== 'ok');
      diagrams += run.items.length;
      lines.push(run.pdf + ' (' + run.out + '): пропущено ' + missed.length + ' з ' + run.items.length);
      const byKind = {};
      for (const item of missed) {
        const E = engineOf(item.fen);
        const wrong = impossible(E.fromFEN(item.fen), E === R.intl ? 10 : 8);
        if (wrong) {
          const unreadKind = 'НЕ У ФАЙЛІ: дошку не прочитано, позицію внести вручну';
          byKind[unreadKind] = (byKind[unreadKind] || []).concat('діаграма ' + item.k);
          continue;
        }
        n++;
        const where = run.out.replace(/\.pdn$/i, '') + ', діаграма ' + item.k;
        const parts = [where + '. Лише позиція: ' + item.notes.join('; ') + '.'];
        if (item.source) {
          parts.push('У джерелі: ' + item.source);
        }
        games.push(E.toAuroraPDN({
          start: E.fromFEN(item.fen), moves: [], result: '*', white: item.author, event: run.event, date: item.date,
          comment: parts.join(' ').replace(/×/g, 'x'),
        }));
        const kind = KIND[item.status] || 'інше';
        byKind[kind] = (byKind[kind] || []).concat('діаграма ' + item.k + ' = партія №' + n);
      }
      for (const kind of Object.keys(byKind).sort((a, b) => byKind[b].length - byKind[a].length)) {
        lines.push('  • ' + kind + ' — ' + byKind[kind].length + ': ' + byKind[kind].join('; '));
      }
      lines.push('');
    }
    lines.push('Разом: ' + n + ' позицій з ' + diagrams + ' діаграм. Ходів у цих партіях немає: причина і текст автора — у коментарі.');
    lines.push('Номер діаграми — як у meta/review.html відповідного набору.');
    fs.writeFileSync(path.join(outDir, base + '-missing.pdn'), Buffer.from(R.encodeCp1251(games.join(''))));
    fs.writeFileSync(path.join(outDir, base + '-missing.txt'), lines.join('\n') + '\n');
    console.log(base + ': ' + n + ' of ' + diagrams + ' -> ' + base + '-missing.pdn');
  }
}

main();
