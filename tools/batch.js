#!/usr/bin/env node
// Batch: PDFs of one source -> .pdn files for Aurora Borealis + a review report.
//
//   node tools/batch.js --source planeta --in <folder with PDFs> --out <folder>
//
// Output: <out>/<base>/pdn/<base>-NN.pdn (Windows-1251, CRLF) per PDF,
// <out>/<base>/meta/review.html + report.json, and <out>/<base>.zip to send. Every diagram goes into the .pdn
// (Roman's rule, 2026-12-12): with its solution when the board was read without doubts and the solution
// replays by the rules to the end, otherwise as a bare position with the reason in a comment.
// The report lists which is which. Needs poppler (pdftohtml).
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const R = require('../rules.js');
const { impossible } = require('./sane.js');
const PNG = require('./png.js');

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 2) {
    args[argv[i].replace(/^--/, '')] = argv[i + 1];
  }
  return args;
}

function extractPdf(pdf, workDir) {
  fs.mkdirSync(workDir, { recursive: true });
  const prefix = path.join(workDir, 'p');
  if (!fs.existsSync(prefix + '.xml')) {
    execFileSync('pdftohtml', ['-xml', '-q', pdf, prefix], { stdio: 'ignore' });
  }
  return fs.readFileSync(prefix + '.xml', 'utf8');
}

// Every move of the tree, written as "from x to", must pick one legal move.
function checkAuroraTree(E, start, moves) {
  const problems = [];
  const walk = (pos, line) => {
    let cur = pos;
    for (const raw of line) {
      const m = typeof raw === 'string' ? { n: raw } : raw;
      const play = (node, from) => {
        const squares = node.n.split(/[:x-]/);
        const a = squares[0];
        const b = squares[squares.length - 1];
        const legal = E.generateMoves(from);
        const sameEnds = legal.filter((x) => x.path[0] === a && x.path[x.path.length - 1] === b);
        const exact = legal.find((x) => E.notation(x) === node.n);
        if (!exact) {
          problems.push('хід ' + node.n + ' нелегальний');
          return null;
        }
        const outcomes = new Set(sameEnds.map((x) => x.captured.slice().sort().join(',')));
        if (outcomes.size > 1) {
          problems.push('взяття ' + a + 'x' + b + ' має ' + outcomes.size + ' маршрути з різним результатом');
        }
        return E.applyMove(from, exact);
      };
      for (const v of m.vars || []) {
        walk(cur, v);
      }
      const next = play(m, cur);
      if (!next) {
        return;
      }
      cur = next;
    }
  };
  walk(start, moves);
  return problems;
}

// A diagram whose solution is missing or does not replay still goes into the file: the position
// alone, result "*", and a comment saying why there are no moves (with the author's text, if any).
function positionOnlyPdn(item, event) {
  const parts = ['Лише позиція: ' + item.notes.join('; ') + '.'];
  if (item.source) {
    parts.push('У джерелі: ' + item.source);
  }
  return item.engine.toAuroraPDN({
    start: item.start, moves: [], result: '*', white: item.author, event, date: item.date,
    comment: parts.join(' ').replace(/×/g, 'x'),
  });
}

// Start-end moves entered by hand -> engine notation; null unless every move is legal and unambiguous.
function playManual(E, start, moves) {
  let pos = start;
  const line = [];
  for (const text of moves) {
    const [from, to] = text.split(/[-x]/);
    const same = E.generateMoves(pos).filter((m) => m.path[0] === from && m.path[m.path.length - 1] === to);
    if (same.length !== 1) {
      return null;
    }
    line.push(E.notation(same[0]));
    pos = E.applyMove(pos, same[0]);
  }
  return line;
}

function dropFailedVariations(moves) {
  for (const m of moves) {
    if (m.vars) {
      m.vars = m.vars.filter((v) => !v.failed);
      for (const v of m.vars) {
        dropFailedVariations(v);
      }
    }
  }
}

function collectTaken(moves) {
  const out = [];
  for (const m of moves) {
    if (m.takenSquare) {
      out.push({ text: m.takenSquare, n: m.n });
    }
    for (const v of m.vars || []) {
      out.push(...collectTaken(v));
    }
  }
  return out;
}

function collectTypos(moves) {
  const out = [];
  for (const m of moves) {
    if (m.typo) {
      out.push({ text: m.typo, n: m.n });
    }
    for (const v of m.vars || []) {
      out.push(...collectTypos(v));
    }
  }
  return out;
}

function countInferred(moves) {
  let n = 0;
  for (const m of moves) {
    if (m.inferred) {
      n++;
    }
    for (const v of m.vars || []) {
      n += countInferred(v);
    }
  }
  return n;
}

function pageNumber(file) {
  const m = path.basename(file, '.pdf').match(/[-_ ](\d{1,3})$/);
  return m ? m[1].padStart(2, '0') : null;
}

// Every PDF gets its own .pdn: a name already taken would overwrite the positions of another PDF.
function uniqueName(base, taken) {
  let name = base + '.pdn';
  for (let n = 2; taken.has(name.toLowerCase()); n++) {
    name = base + '-v' + n + '.pdn';
  }
  taken.add(name.toLowerCase());
  return name;
}

function processPdf(pdf, source, workRoot) {
  const name = path.basename(pdf, '.pdf');
  const workDir = path.join(workRoot, name.replace(/[^\p{L}\p{N}]+/gu, '_'));
  const xml = extractPdf(pdf, workDir);
  const decoded = {};
  const isDiagram = (img) => {
    if (decoded[img.src] === undefined) {
      const file = path.join(workDir, path.basename(img.src));
      let d = null;
      if (img.width > 100 && fs.existsSync(file)) {
        try {
          d = PNG.decode(fs.readFileSync(file));
        } catch (e) {
          d = null;
        }
      }
      decoded[img.src] = d && source.isDiagramImage(d) ? d : null;
    }
    return Boolean(decoded[img.src]);
  };
  const doc = source.parseDocument(xml, isDiagram);
  const items = [];
  let k = 0;
  for (const post of doc.posts) {
    const text = source.cleanText(post.lines.map((l) => l.text).join('\n'));
    const candidates = R.findSolutions(text);
    // Solutions of 10x10 boards are written in numbers and are tried only on 10x10 boards.
    const numeric = new Set();
    const findNumeric = source.findNumericSolutions || (() => []);
    const fixOf = {};
    const numericFixes = (source.FIXES || []).filter((f) => f.numeric);
    const numericLines = post.lines.map((l) => numericFixes.reduce((t, f) => t.split(f.was).join(f.now), l.text));
    for (const cand of findNumeric(numericLines)) {
      const fix = numericFixes.find((f) => cand.includes(f.now) && text.includes(f.was));
      if (fix) {
        fixOf[candidates.length] = fix;
      }
      numeric.add(candidates.length);
      candidates.push(cand);
    }
    // Full game records (both sides written) say more than an excerpt of the same post.
    const records = new Set();
    const findRecords = source.findGameRecords || (() => []);
    for (const cand of findRecords(post.lines.map((l) => l.text))) {
      records.add(candidates.length);
      candidates.push(cand);
    }
    // Corrected readings of known author slips: extra candidates after the original ones.
    for (const fix of source.FIXES || []) {
      if (fix.numeric || !text.includes(fix.was)) {
        continue;
      }
      for (const cand of R.findSolutions(text.split(fix.was).join(fix.now))) {
        if (!candidates.includes(cand)) {
          fixOf[candidates.length] = fix;
          candidates.push(cand);
        }
      }
    }
    // Numbered list: the entry of a diagram is its only solution, and nobody else's.
    const listed = new Map();
    for (const d of post.diagrams) {
      if (!d.numbered) {
        continue;
      }
      const own = [];
      for (const cand of R.findSolutions(source.cleanText(d.numbered.solution))) {
        own.push(candidates.length);
        candidates.push(cand);
      }
      listed.set(d, own);
    }
    const reserved = new Set([...listed.values()].flat());
    // the same list entry is also found in the plain text of the post, with its caption's date in front
    const bare = (c) => c.replace(/^[\d.]*\d{4}g\.\s*/, '').trim();
    const listedText = new Set([...reserved].map((ci) => bare(candidates[ci])));
    candidates.forEach((cand, ci) => {
      if (listedText.has(bare(cand))) {
        reserved.add(ci);
      }
    });
    const boards = post.diagrams.map((d) => {
      k++;
      const board = source.readBoard(decoded[d.src], R);
      const E = board.size === 10 ? R.intl : R;
      const pos = E.emptyPosition();
      pos.turn = 'w';
      Object.assign(pos.pieces, board.pieces);
      const plays = [];
      const loose = [];
      const partial = [];
      candidates.forEach((cand, ci) => {
        if (numeric.has(ci) !== (board.size === 10)) {
          return;
        }
        const mine = listed.has(d) ? listed.get(d).includes(ci) : !reserved.has(ci);
        if (!mine) {
          return;
        }
        // "1986g. a3...+": the year in front is the tail of a quoted problem's caption, so this
        // solution belongs only to the diagram that carries that caption.
        const captionYear = cand.match(/^[\d.]*?(\d{4})g\./);
        const captionOf = (d.authorRaw || '') + ' ' + (d.numbered ? d.numbered.raw : '');
        const strayYear = captionYear && !captionOf.includes(captionYear[1]) ? captionYear[1] : null;
        const p = E.playProblem(pos, cand);
        if (strayYear && p.moves.length <= 1) {
          return; // one move with somebody else's year in front: too little to tie it to this diagram
        }
        p.strayYear = strayYear;
        // Roman's rule (2026-12-11): the solution ends where the source ends it - at "+"/"=" or
        // at "..."; the moves written in the source are enough, it is not played on.
        const endsOpen = /\.{3}\s*[+=]?\s*$/.test(cand.replace(/…/g, '...').trim());
        const mainDone = !p.error && (p.result === '+' || p.result === '=' || endsOpen);
        // The solution ends where the source ends: one move is enough when the author closed it himself
        // ("d4+", "g7...+"). A lone move with no ending stays out ("совпала с первым ходом fe3").
        const closed = endsOpen || p.result === '+' || p.result === '=';
        const tooShort = p.moves.length < (closed ? 1 : 2);
        p.oneMoveClosed = p.moves.length === 1 && !endsOpen;
        const complete = mainDone && !tooShort && p.varErrors.length === 0;
        // Main line replays to the end, only a side variation does not: usable without it.
        const mainOnly = mainDone && !tooShort && p.varErrors.length > 0 && p.moves.length >= 6;
        if (complete) {
          plays.push({ ci, cand, p });
        } else if (mainOnly) {
          loose.push({ ci, cand, p });
        } else if (p.moves.length > 0) {
          partial.push({ ci, cand, p });
        }
      });
      if (plays.length === 0) {
        plays.push(...loose);
      }
      return { k, d, board, pos, plays, partial, E };
    });
    const used = new Set();
    const foreignRules = /бразил|международн|чекерс|поддавк/i.test(text);
    for (const b of boards) {
      const item = {
        review: foreignRules ? ['у пості згадано інший вид шашок — перевірити, що це російські'] : [],
        k: b.k, date: b.d.date || post.date, author: b.d.author, authorRaw: b.d.authorRaw, authorFromCaption: b.d.authorFromCaption,
        size: b.board.size, fen: b.E.toFEN(b.pos), img: path.join(workDir, path.basename(b.d.src)), status: 'fail', notes: [], source: '', pdn: '', movetext: '',
        candidates: candidates, start: b.pos, engine: b.E,
      };
      items.push(item);
      if (b.board.doubts.length > 0 || b.board.offDark.length > 0) {
        item.status = 'board';
        item.notes.push('дошка: сумнівні поля ' + b.board.doubts.concat(b.board.offDark).join(', '));
      }
      const wrong = impossible(b.pos, b.board.size);
      if (wrong) {
        item.status = 'board';
        item.unread = true;
        item.notes.push('такої позиції не буває: ' + wrong);
      }
      if (item.status === 'board') {
        continue;
      }
      const manual = (source.MANUAL || {})[item.fen];
      if (manual) {
        const line = playManual(b.E, b.pos, manual.moves);
        if (!line) {
          item.status = 'fail';
          item.notes.push('ручний розв’язок не програється за правилами');
          continue;
        }
        item.status = 'ok';
        item.author = manual.author;
        item.source = manual.moves.join(' ');
        item.review.push(manual.note);
        item.movetext = b.E.auroraMovetext(line, b.pos.turn, 1);
        item.pdn = b.E.toAuroraPDN({
          start: b.pos, moves: line, result: manual.result, white: manual.author, event: doc.event, date: manual.date,
        });
        continue;
      }
      if (b.board.size === 10) {
        // a solution that plays through on another diagram of the post is not this one's
        b.partial = b.partial.filter((x) => !boards.some((o) => o !== b && o.plays.some((y) => y.ci === x.ci)));
      }
      if (b.board.size === 10 && b.plays.length === 0 && b.partial.length === 0) {
        item.status = 'fail';
        item.notes.push('дошка 10×10 прочитана, але ' + (numeric.size > 0 ? 'жоден розв’язок з поста на ній не програється' : 'розв’язку текстом (числами) у пості немає'));
        continue;
      }
      if (b.plays.length === 0) {
        if (b.partial.length > 0) {
          item.status = 'partial';
          b.partial.sort((x, y) => y.p.moves.length - x.p.moves.length);
          item.source = b.partial[0].cand;
          const p = b.partial[0].p;
          const why = [];
          if (p.error) {
            why.push(p.error.message);
          }
          for (const v of p.varErrors) {
            why.push(v.message);
          }
          if (why.length === 0 && p.result !== '+' && p.result !== '=') {
            why.push('немає фіналу (+ або =)');
          }
          if (why.length === 0) {
            why.push('лише один хід');
          }
          item.notes.push(why.join('; '));
          item.partialCi = b.partial[0].ci;
        } else {
          item.notes.push(candidates.length ? 'жоден розв’язок з поста не програється на цій позиції' : 'у пості немає тексту розв’язку');
        }
        continue;
      }
      // Diagrams and solutions go in the same order inside a post: take the first
      // fitting solution not used by an earlier diagram.
      const free = b.plays.filter((x) => !used.has(x.ci));
      // Among solutions that fit, one that needs no guessed move goes first.
      // A one-move excerpt ("d2...+") fits many boards by chance: it is the last choice,
      // and a full solution already used by another diagram still beats it.
      const excerpt = (x) => x.p.moves.length <= 1;
      const full = free.filter((x) => !excerpt(x));
      const sharedFull = b.plays.filter((x) => !excerpt(x));
      let pool = free.length > 0 ? free : b.plays;
      if (full.length > 0) {
        pool = full;
      } else if (sharedFull.length > 0) {
        pool = sharedFull;
      }
      const pick = pool.find((x) => records.has(x.ci)) || pool.find((x) => countInferred(x.p.moves) === 0) || pool[0];
      // "c5+" alone, fitting several diagrams of the post: nothing ties it to this one.
      const fitsElsewhere = boards.some((o) => o !== b && o.plays.some((x) => x.ci === pick.ci));
      if (pick.p.oneMoveClosed && fitsElsewhere) {
        item.status = 'partial';
        item.source = pick.cand;
        item.notes.push('один хід, який підходить і до інших діаграм поста — не прив’язати впевнено');
        continue;
      }
      if (!free.includes(pick)) {
        item.review.push('окремого тексту розв’язку немає — узято той самий, що в іншої діаграми поста');
      }
      used.add(pick.ci);
      const others = boards.filter((o) => o !== b && o.plays.some((x) => x.ci === pick.ci));
      if (others.length > 0) {
        item.review.push('цей розв’язок програється і на діаграмі ' + others.map((o) => o.k).join(', ') + ' — прив’язано за порядком у пості');
      }
      if (free.length > 1) {
        item.review.push('підходить кілька розв’язків (' + free.length + '), взято перший за порядком');
      }
      if (pick.p.strayYear) {
        item.review.push('перед розв’язком у тексті стоїть ' + pick.p.strayYear + ' р. — схоже, це задача іншого автора; у файлі автор і дата з теми, перевірити');
      }
      if (b.d.inSentence) {
        item.review.push('автора взято з речення «' + b.d.authorRaw.slice(0, 70) + '» — перевірити прізвище і відмінок');
      }
      if (b.d.numbered) {
        if (b.d.numbered.author) {
          item.author = b.d.numbered.author;
          item.authorRaw = b.d.numbered.raw;
          item.authorFromCaption = true;
          item.date = b.d.numbered.date || item.date;
        } else {
          item.review.push('у нумерованому списку автора не названо — у файлі автор теми; перевірити');
        }
        if (b.d.numbered.author && !b.d.numbered.date) {
          item.review.push('у списку названо автора без дати — у файлі дата поста');
        }
      }
      if (b.d.yearOnly || (b.d.numbered && b.d.numbered.yearOnly)) {
        item.review.push('у підписі лише рік — день і місяць у даті умовні (1.1)');
      }
      for (const t of collectTaken(pick.p.moves)) {
        item.review.push('автор назвав поле побитої шашки «' + t.text + '» — у файлі це взяття ' + t.n);
      }
      if (fixOf[pick.ci]) {
        item.review.push('ЗАПИС АВТОРА ПРОЧИТАНО ІНАКШЕ: ' + fixOf[pick.ci].note);
      }
      if (pick.p.varErrors.length > 0) {
        dropFailedVariations(pick.p.moves);
        item.review.push('не програвся боковий варіант (' + pick.p.varErrors.map((v) => v.letter).join(', ')
          + ') — у файлі головна лінія без нього: ' + pick.p.varErrors.map((v) => v.message).join('; '));
      }
      for (const t of collectTypos(pick.p.moves)) {
        item.review.push('у джерелі «' + t.text + '», такої шашки немає — узято єдиний можливий хід ' + t.n);
      }
      if (pick.p.moves.length <= 3) {
        item.review.push('дуже короткий розв’язок (' + pick.p.moves.length + ' півходи) — перевірити, що він від цієї діаграми');
      }
      const inferred = countInferred(pick.p.moves);
      if (inferred > 0) {
        item.review.push('автор не уточнив хід (' + inferred + ') — узято той, з яким решта розв’язку програється');
      }
      const problems = checkAuroraTree(b.E, b.pos, pick.p.moves);
      if (problems.length > 0) {
        item.status = 'notation';
        item.source = pick.cand;
        item.notes.push(...problems);
        continue;
      }
      let result = '*'; // ended with "...": the source does not say how it ends
      if (pick.p.result === '=') {
        result = '1-1';
      }
      if (pick.p.result === '+') {
        result = b.pos.turn === 'w' ? '2-0' : '0-2';
      }
      item.status = 'ok';
      item.source = pick.cand;
      item.movetext = b.E.auroraMovetext(pick.p.moves, b.pos.turn, 1);
      item.pdn = b.E.toAuroraPDN({
        start: b.pos, moves: pick.p.moves, result, white: item.author, event: doc.event, date: item.date,
      });
    }
  }
  for (const item of items) {
    if (item.status !== 'ok') {
      // A board that cannot exist was misread: the report names it, the file does not get it.
      item.positionOnly = !item.unread;
      item.pdn = item.unread ? '' : positionOnlyPdn(item, doc.event);
    }
  }
  return { pdf, name, doc, items };
}

const GLYPH = { w: '⛀', W: '⛁', b: '⛂', B: '⛃' };

function boardHtml(fen) {
  const E = /\d\d|[:,]K?\d/.test(fen) ? R.intl : R;
  const size = E === R ? 8 : 10;
  const pos = E.fromFEN(fen);
  let html = '<table class="bd">';
  for (let r = size - 1; r >= 0; r--) {
    html += '<tr>';
    for (let f = 0; f < size; f++) {
      const p = pos.pieces[E.sq(f, r)];
      const cls = (E.isDark(f, r) ? 'd' : 'l') + (p ? ' ' + (R.colorOf(p) === 'w' ? 'pw' : 'pb') : '');
      html += '<td class="' + cls + '">' + (p ? GLYPH[p] : '') + '</td>';
    }
    html += '</tr>';
  }
  return html + '</table>';
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const STATUS_UA = {
  ok: 'з розв’язком', partial: 'лише позиція — розв’язок не пройшов перевірку', fail: 'лише позиція — без розв’язку',
  board: 'дошка під сумнівом — звірити з картинкою', ambiguous: 'лише позиція — неоднозначно', notation: 'лише позиція — запис ходу',
};

function reviewHtml(runs) {
  let body = '';
  for (const run of runs) {
    const ok = run.items.filter((i) => i.status === 'ok').length;
    body += '<h2>' + esc(run.name) + ' → ' + esc(run.outName) + ' <small>(діаграм ' + run.items.length + ', у файлі ' + run.items.filter((i) => !i.unread).length + ', з розв’язком ' + ok + ')</small></h2>';
    let n = 0;
    for (const it of run.items) {
      if (!it.unread) {
        n++;
      }
      const game = it.unread ? 'НЕ У ФАЙЛІ, внести вручну' : 'партія №' + n + ' у файлі';
      const img = 'data:image/png;base64,' + fs.readFileSync(it.img).toString('base64');
      body += '<div class="it ' + it.status + '"><div class="hd">Діаграма ' + it.k + ' · ' + game
        + ' · <b>' + STATUS_UA[it.status] + '</b></div><div class="row"><img src="' + img + '">' + boardHtml(it.fen)
        + '<div class="tx"><div><b>' + esc(it.author) + '</b>, ' + esc(it.date) + (it.authorFromCaption ? '' : ' <i>(автор — з назви теми)</i>')
        + ' <span class="raw">підпис: ' + esc(it.authorRaw) + '</span></div><div class="fen">' + esc(it.fen) + '</div>'
        + (it.source ? '<div><span class="lb">у PDF:</span> ' + esc(it.source) + '</div>' : '')
        + (it.movetext ? '<div><span class="lb">у .pdn:</span> ' + esc(it.movetext) + '</div>' : '')
        + it.notes.map((x) => '<div class="nt">' + esc(x) + '</div>').join('')
        + it.review.map((x) => '<div class="rv">⚠ ' + esc(x) + '</div>').join('')
        + (it.status !== 'ok' && it.candidates.length ? '<div class="raw">текст поста: ' + esc(it.candidates.join(' ‖ ')) + '</div>' : '')
        + '</div></div></div>';
    }
  }
  return '<!doctype html><html lang="uk"><meta charset="utf-8"><title>Звірка: PDF → .pdn</title><style>'
    + 'body{font:14px/1.45 system-ui,sans-serif;margin:20px;color:#222}h2{margin-top:32px}small{font-weight:400;color:#666}'
    + '.it{border:1px solid #ddd;border-left:6px solid #3a3;border-radius:6px;margin:10px 0;padding:8px 12px}'
    + '.it.partial,.it.fail{border-left-color:#c80}.it.board,.it.ambiguous,.it.notation{border-left-color:#c33}'
    + '.hd{color:#555;margin-bottom:6px}.row{display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start}.row img{width:184px;height:184px}'
    + '.bd{border-collapse:collapse;border:1px solid #666}.bd td{width:23px;height:23px;text-align:center;font-size:19px;line-height:23px;padding:0}'
    + '.bd .l{background:#cfd3da}.bd .d{background:#7f8aa3}.bd .pw{color:#f39c12}.bd .pb{color:#111}'
    + '.tx{flex:1 1 340px;min-width:0}.fen{font-family:ui-monospace,monospace;color:#555;margin:4px 0}.lb{color:#777}.nt{color:#b00}.rv{color:#a60}.raw{color:#888;font-size:12px}'
    + '</style><h1>Звірка: діаграма з PDF ↔ розпізнана позиція ↔ ходи</h1>'
    + '<p>Ліворуч — картинка з PDF, поруч — те, що записано у файл (⛁ ⛃ — дамки). «у PDF» — текст автора, «у .pdn» — що отримає Aurora.</p>'
    + body + '</html>';
}

module.exports = { pageNumber, uniqueName };

function main() {
  const args = parseArgs(process.argv);
  if (!args.source || !args.in || !args.out) {
    console.error('usage: node tools/batch.js --source planeta --in <folder> --out <folder>');
    process.exit(2);
  }
  const source = require('./sources/' + args.source + '.js');
  const workRoot = args.work || path.join(args.out, 'work');
  fs.mkdirSync(args.out, { recursive: true });
  let pdnDir = null;
  let metaDir = null;
  let bundle = null;
  const pdfs = fs.readdirSync(args.in).filter((f) => /\.pdf$/i.test(f))
    .sort((a, b) => a.localeCompare(b, 'uk', { numeric: true }));
  const runs = [];
  const summary = [];
  const outNames = new Set();
  for (const f of pdfs) {
    const run = processPdf(path.join(args.in, f), source, workRoot);
    const page = pageNumber(f);
    run.outName = uniqueName(source.fileBase(run.doc.topic) + (page ? '-' + page : ''), outNames);
    const games = run.items.map((i) => i.pdn);
    if (!bundle) {
      // One folder to send: <base>/pdn (files for Aurora) and <base>/meta (review, report).
      bundle = source.fileBase(run.doc.topic);
      pdnDir = path.join(args.out, bundle, 'pdn');
      metaDir = path.join(args.out, bundle, 'meta');
      fs.mkdirSync(pdnDir, { recursive: true });
      fs.mkdirSync(metaDir, { recursive: true });
    }
    fs.writeFileSync(path.join(pdnDir, run.outName), Buffer.from(R.encodeCp1251(games.join(''))));
    const counts = {};
    for (const it of run.items) {
      counts[it.status] = (counts[it.status] || 0) + 1;
    }
    summary.push({ pdf: f, out: run.outName, diagrams: run.items.length, counts });
    console.log(f + ' -> ' + run.outName + ': ' + JSON.stringify(counts));
    runs.push(run);
  }
  fs.writeFileSync(path.join(metaDir, 'review.html'), reviewHtml(runs));
  const report = runs.map((run) => ({
    pdf: path.basename(run.pdf), out: run.outName, topic: run.doc.topic, event: run.doc.event,
    items: run.items.map((i) => ({
      k: i.k, status: i.status, date: i.date, author: i.author, authorRaw: i.authorRaw, fen: i.fen, positionOnly: Boolean(i.positionOnly), unread: Boolean(i.unread), source: i.source, movetext: i.movetext, notes: i.notes, review: i.review,
    })),
  }));
  fs.writeFileSync(path.join(metaDir, 'report.json'), JSON.stringify({ summary, report }, null, 1));
  const zip = path.join(args.out, bundle + '.zip');
  if (fs.existsSync(zip)) {
    fs.unlinkSync(zip);
  }
  execFileSync('zip', ['-q', '-r', bundle + '.zip', bundle], { cwd: args.out });
  console.log('folder: ' + path.join(args.out, bundle) + '  zip: ' + zip);
}

if (require.main === module) {
  main();
}
