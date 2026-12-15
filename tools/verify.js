#!/usr/bin/env node
// Independent check of finished Aurora .pdn files: reads them back from disk
// (Windows-1251) and replays every move and every variation by the rules.
//
//   node tools/verify.js <folder or .pdn> [...]
//
// Reports per file: games, moves played, and every problem found (illegal move,
// capture that can go two ways, bad tag, non-CRLF line, wrong encoding).
'use strict';
const fs = require('fs');
const path = require('path');
const R = require('../rules.js');
const { impossible } = require('./sane.js');

function tokenize(body) {
  const tokens = [];
  const re = /\{[^}]*\}|\(|\)|\$\d+|\d+\.(?:\.\.)?|1-0|0-1|1\/2-1\/2|\*|[a-h][1-8][-x][a-h][1-8]|\d{1,2}[-x]\d{1,2}(?![-\d])|\S+/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    tokens.push(m[0]);
  }
  return tokens;
}

const RESULTS = ['1-0', '0-1'];
const MOVE_RE = /^(?:[a-h][1-8][-x][a-h][1-8]|\d{1,2}[-x]\d{1,2})$/;

function findMove(E, pos, text) {
  const capture = text.includes('x');
  const [from, to] = text.split(/[-x]/);
  const same = E.generateMoves(pos).filter((m) => m.path[0] === from && m.path[m.path.length - 1] === to && (m.captured.length > 0) === capture);
  const outcomes = new Set(same.map((m) => m.captured.slice().sort().join(',')));
  return { move: same[0] || null, ambiguous: outcomes.size > 1 };
}

function checkGame(tags, body, problems) {
  let stats = { moves: 0, variations: 0 };
  const fen = (tags.FEN || '').replace(/\.$/, '');
  if (!/^[WB]:W[^:]*:B[^:]*$/.test(fen)) {
    problems.push('FEN не розібрано: ' + tags.FEN);
    return stats;
  }
  for (const key of ['White', 'Event', 'Date']) {
    if (!tags[key]) {
      problems.push('порожній тег ' + key);
    }
  }
  if (tags.Date && !/^\d{4}\.\d{1,2}\.\d{1,2}$/.test(tags.Date)) {
    problems.push('дата не у форматі РРРР.М.Д: ' + tags.Date);
  }
  const tokens = tokenize(body);
  // stack of { pos: position now, before: position before the last move }
  // GameType 20 = international 10x10 (squares 1-50), 25 = Russian 8x8
  const E = tags.GameType === '20' ? R.intl : R;
  const wrong = impossible(E.fromFEN(fen), tags.GameType === '20' ? 10 : 8);
  if (wrong) {
    problems.push('такої позиції не буває: ' + wrong);
  }
  const stack = [{ pos: E.fromFEN(fen), before: null }];
  let result = null;
  for (const tk of tokens) {
    const top = stack[stack.length - 1];
    if (tk === '(') {
      if (!top.before) {
        problems.push('варіант без ходу перед ним');
        return stats;
      }
      stack.push({ pos: top.before, before: null });
      stats.variations++;
    } else if (tk === ')') {
      if (stack.length < 2) {
        problems.push('зайва дужка )');
        return stats;
      }
      stack.pop();
    } else if (MOVE_RE.test(tk) && !RESULTS.includes(tk)) {
      const found = findMove(E, top.pos, tk);
      if (!found.move) {
        problems.push('хід ' + tk + ' нелегальний (хід ' + (top.pos.turn === 'w' ? 'білих' : 'чорних') + ')');
        return stats;
      }
      if (found.ambiguous) {
        problems.push('взяття ' + tk + ' можливе кількома маршрутами з різним результатом');
      }
      top.before = top.pos;
      top.pos = E.applyMove(top.pos, found.move);
      stats.moves++;
    } else if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(tk)) {
      result = tk;
    } else if (!/^\{|^\$\d+$|^\d+\.(\.\.)?$/.test(tk)) {
      problems.push('незрозумілий запис: ' + tk);
    }
  }
  if (stack.length !== 1) {
    problems.push('незакрита дужка (');
  }
  if (result !== tags.Result) {
    problems.push('результат у ходах (' + result + ') не збігається з тегом (' + tags.Result + ')');
  }
  return stats;
}

function checkFile(file) {
  const buf = fs.readFileSync(file);
  const problems = [];
  let utf8Valid = true;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch (e) {
    utf8Valid = false;
  }
  const hasHighBytes = buf.some((b) => b >= 0x80);
  if (utf8Valid && hasHighBytes) {
    problems.push('файл у UTF-8, Aurora чекає Windows-1251');
  }
  const text = new TextDecoder('windows-1251').decode(buf);
  if (/[^\r]\n/.test(text)) {
    problems.push('рядки не CRLF');
  }
  const games = text.split(/\r?\n(?=\[White )/).filter((g) => g.trim());
  const total = { games: games.length, moves: 0, variations: 0, kings: 0 };
  games.forEach((g, i) => {
    const tags = {};
    for (const m of g.matchAll(/^\[(\w+) "([^"]*)"\]/gm)) {
      tags[m[1]] = m[2];
    }
    const body = g.replace(/^\[.*\]\s*$/gm, '').trim();
    const own = [];
    const stats = checkGame(tags, body, own);
    total.moves += stats.moves;
    total.variations += stats.variations;
    total.kings += ((tags.FEN || '').match(/K/g) || []).length;
    for (const p of own) {
      problems.push('партія №' + (i + 1) + ' (' + (tags.Date || '?') + '): ' + p);
    }
  });
  return { total, problems };
}

function main() {
  const files = [];
  for (const arg of process.argv.slice(2)) {
    if (fs.statSync(arg).isDirectory()) {
      for (const f of fs.readdirSync(arg).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
        if (/\.pdn$/i.test(f)) {
          files.push(path.join(arg, f));
        }
      }
    } else {
      files.push(arg);
    }
  }
  let bad = 0;
  const sum = { games: 0, moves: 0, variations: 0, kings: 0 };
  for (const f of files) {
    const { total, problems } = checkFile(f);
    for (const key of Object.keys(sum)) {
      sum[key] += total[key];
    }
    console.log(path.basename(f) + ': партій ' + total.games + ', ходів ' + total.moves + ', варіантів ' + total.variations
      + ', дамок на діаграмах ' + total.kings + (problems.length ? ' — ПРОБЛЕМ: ' + problems.length : ' — ок'));
    for (const p of problems) {
      console.log('  ! ' + p);
    }
    bad += problems.length;
  }
  console.log('Разом: партій ' + sum.games + ', ходів ' + sum.moves + ', варіантів ' + sum.variations + ', дамок ' + sum.kings + ', проблем ' + bad);
  process.exit(bad ? 1 : 0);
}

main();
