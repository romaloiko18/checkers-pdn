#!/usr/bin/env node
// Helpers over batch report.json.
//   node tools/report.js rejections <report.json>        — positions that did not get into .pdn, with reasons
//   node tools/report.js compare <old.json> <new.json>   — what changed between two runs (same PDFs)
'use strict';

const fs = require('fs');
const path = require('path');

function load(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).report;
}

function idOf(run, item) {
  return path.basename(run.out, '.pdn') + '/' + item.k;
}

function totals(report) {
  let total = 0;
  let ok = 0;
  for (const run of report) {
    for (const item of run.items) {
      total++;
      if (item.status === 'ok') {
        ok++;
      }
    }
  }
  return { total, ok };
}

function rejections(report) {
  const list = [];
  for (const run of report) {
    for (const item of run.items) {
      if (item.status !== 'ok') {
        list.push({ id: idOf(run, item), status: item.status, fen: item.fen, notes: item.notes, source: item.source });
      }
    }
  }
  return list;
}

function compare(before, after) {
  const result = { same: 0, changed: [], lost: [], gained: [] };
  before.forEach((run, i) => {
    run.items.forEach((x, j) => {
      const y = after[i] && after[i].items[j];
      const id = idOf(run, x);
      if (!y) {
        if (x.status === 'ok') {
          result.lost.push({ id, why: 'position missing in the new run' });
        }
        return;
      }
      const wasOk = x.status === 'ok';
      const isOk = y.status === 'ok';
      if (wasOk && isOk) {
        const identical = x.movetext === y.movetext && x.author === y.author && x.date === y.date;
        if (identical) {
          result.same++;
        } else {
          result.changed.push({ id, before: x.source, after: y.source, authorBefore: x.author, authorAfter: y.author });
        }
      } else if (wasOk) {
        result.lost.push({ id, why: y.notes.join('; ') });
      } else if (isOk) {
        result.gained.push({ id, author: y.author, source: y.source, review: y.review });
      }
    });
  });
  return result;
}

module.exports = { load, totals, rejections, compare };

if (require.main === module) {
  const [mode, a, b] = process.argv.slice(2);
  if (mode === 'rejections' && a) {
    const report = load(a);
    const list = rejections(report);
    console.log(JSON.stringify(totals(report)));
    for (const r of list) {
      console.log('\n' + r.id + ' [' + r.status + '] ' + r.fen + '\n  reason: ' + r.notes.join('; ') + '\n  text: ' + r.source);
    }
  } else if (mode === 'compare' && a && b) {
    const c = compare(load(a), load(b));
    for (const x of c.lost) {
      console.log('LOST ' + x.id + ' | ' + x.why);
    }
    for (const x of c.changed) {
      console.log('CHANGED ' + x.id + ' | ' + x.authorBefore + ' => ' + x.authorAfter + '\n  ' + x.before + '\n  ' + x.after);
    }
    for (const x of c.gained) {
      console.log('GAIN ' + x.id + ' | ' + x.author + ' | ' + x.source + (x.review.length ? ' | ' + x.review.join(' | ') : ''));
    }
    console.log(JSON.stringify({ same: c.same, changed: c.changed.length, lost: c.lost.length, gained: c.gained.length }));
  } else {
    console.log('usage: node tools/report.js rejections <report.json> | compare <old.json> <new.json>');
  }
}
