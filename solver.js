// Problem solver: proves a forced win (or a held draw) by full search, with
// no heuristic evaluation. Works in the browser (window.Solver), in a Web
// Worker (self.Solver) and in Node (module.exports).
//
// A result is claimed only when proven:
//   win  - every defence was searched and every line ends in a real win;
//   none - the search ran out of moves everywhere (no horizon hit): no win exists;
//   unknown - the time or depth limit was hit before either was proven.
(function (root) {
  'use strict';

  const WIN = 1;
  const NO = 0;
  const UNKNOWN = -1;

  class Timeout extends Error {}

  function makeSolver(R, opts) {
    const deadline = Date.now() + (opts.timeMs || 20000);
    const tt = new Map(); // key -> { win: minimal plies, no: true, open: max plies without win }
    let nodes = 0;
    let cycles = 0;

    function key(pos) {
      const parts = Object.keys(pos.pieces).sort();
      return pos.turn + parts.map((s) => s + pos.pieces[s]).join(',');
    }

    function tick() {
      nodes++;
      if ((nodes & 1023) === 0 && Date.now() > deadline) {
        throw new Timeout();
      }
    }

    // attacker: the side that must win. Plies `d` count both sides' moves.
    function search(pos, d, attacker, path) {
      tick();
      const k = key(pos);
      if (path.has(k)) {
        cycles++;
        return NO; // a forced win never needs to repeat a position
      }
      const e = tt.get(k);
      if (e) {
        if (e.no) {
          return NO;
        }
        if (e.win !== undefined && e.win <= d) {
          return WIN;
        }
        if (e.open !== undefined && e.open >= d) {
          return UNKNOWN;
        }
      }
      const moves = R.generateMoves(pos);
      const attackerMoves = pos.turn === attacker;
      if (moves.length === 0) {
        return attackerMoves ? NO : WIN; // no move = lost
      }
      if (d <= 0) {
        return UNKNOWN;
      }
      const cyclesBefore = cycles;
      path.add(k);
      let result;
      if (attackerMoves) {
        result = NO;
        // Forcing moves first: the fewer replies the defender has, the
        // sooner a win (if any) is found. Zero replies is a win right away.
        const kids = moves.map((m) => {
          const child = R.applyMove(pos, m);
          return { child, replies: R.generateMoves(child).length };
        });
        kids.sort((a, b) => a.replies - b.replies);
        for (const kid of kids) {
          if (kid.replies === 0) {
            result = WIN;
            break;
          }
          if (d <= 1) {
            result = UNKNOWN;
            continue;
          }
          const r = search(kid.child, d - 1, attacker, path);
          if (r === WIN) {
            result = WIN;
            break;
          }
          if (r === UNKNOWN) {
            result = UNKNOWN;
          }
        }
      } else {
        result = WIN;
        for (const m of moves) {
          const r = search(R.applyMove(pos, m), d - 1, attacker, path);
          if (r === NO) {
            result = NO;
            break;
          }
          if (r === UNKNOWN) {
            result = UNKNOWN;
          }
        }
      }
      path.delete(k);
      const entry = tt.get(k) || {};
      if (result === WIN) {
        entry.win = Math.min(entry.win === undefined ? Infinity : entry.win, d);
      } else if (result === UNKNOWN) {
        entry.open = Math.max(entry.open || 0, d);
      } else if (cycles === cyclesBefore) {
        entry.no = true; // proven without help from the path: safe to reuse
      }
      tt.set(k, entry);
      return result;
    }

    // Smallest ply count within `limit` that wins from pos, or null.
    function minWin(pos, limit, attacker) {
      for (let d = 0; d <= limit; d++) {
        if (search(pos, d, attacker, new Set()) === WIN) {
          return d;
        }
      }
      return null;
    }

    // Full solution tree: at the attacker's turn the fastest win (other moves
    // that win as fast are duals), at the defender's turn every reply, the
    // longest defence first.
    function buildTree(pos, d, attacker, budget) {
      const moves = R.generateMoves(pos);
      if (moves.length === 0) {
        return { end: true };
      }
      if (budget.left-- <= 0) {
        throw new Error('дерево розв\'язку завелике');
      }
      if (pos.turn === attacker) {
        let best = null;
        const scored = [];
        for (const m of moves) {
          const w = minWin(R.applyMove(pos, m), d - 1, attacker);
          if (w !== null) {
            scored.push({ m, w });
            if (!best || w < best.w) {
              best = { m, w };
            }
          }
        }
        const duals = scored.filter((x) => x.w === best.w && x.m !== best.m).map((x) => R.notation(x.m));
        const child = R.applyMove(pos, best.m);
        return { move: best.m, n: R.notation(best.m), duals, next: buildTree(child, best.w, attacker, budget) };
      }
      const replies = moves.map((m) => {
        const child = R.applyMove(pos, m);
        const w = minWin(child, d - 1, attacker);
        return { m, w };
      });
      replies.sort((a, b) => b.w - a.w);
      return {
        replies: replies.map((r) => ({
          move: r.m,
          n: R.notation(r.m),
          next: buildTree(R.applyMove(pos, r.m), r.w, attacker, budget),
        })),
      };
    }

    return { search, minWin, buildTree, stats: () => ({ nodes }), Timeout };
  }

  // Proof-number search: best-first, always expands the line where the win is
  // cheapest to prove (the defender has fewest replies). Suits forcing
  // combinations. Nodes keep only their move; positions are replayed from the root.
  const INF = 1e15;

  function pns(R, start, attacker, opts) {
    const deadline = Date.now() + (opts.timeMs || 20000);
    const maxNodes = opts.maxNodes || 3000000;
    let count = 1;
    const posKey = (pos) => pos.turn + Object.keys(pos.pieces).sort().map((q) => q + pos.pieces[q]).join(',');

    function makeNode(parent, move, pos, path) {
      const node = { parent, move, children: null, or: pos.turn === attacker, pn: 1, dn: 1 };
      if (path.has(posKey(pos))) {
        node.pn = INF; // repetition: a forced win never needs it
        node.dn = 0;
        return node;
      }
      const n = R.generateMoves(pos).length;
      if (n === 0) {
        if (node.or) {
          node.pn = INF;
          node.dn = 0;
        } else {
          node.pn = 0;
          node.dn = INF;
        }
        return node;
      }
      if (!node.or) {
        node.pn = n; // more replies = harder to prove
      }
      return node;
    }

    function update(node) {
      if (node.or) {
        node.pn = Math.min(...node.children.map((c) => c.pn));
        node.dn = Math.min(INF, node.children.reduce((a, c) => a + c.dn, 0));
      } else {
        node.pn = Math.min(INF, node.children.reduce((a, c) => a + c.pn, 0));
        node.dn = Math.min(...node.children.map((c) => c.dn));
      }
    }

    const root = makeNode(null, null, start, new Set());
    let iter = 0;
    while (root.pn !== 0 && root.dn !== 0) {
      if ((++iter & 255) === 0) {
        if (Date.now() > deadline) {
          return { root, status: 'unknown', nodes: count };
        }
        if (opts.onProgress) {
          opts.onProgress({ nodes: count });
        }
      }
      if (count > maxNodes) {
        return { root, status: 'unknown', nodes: count };
      }
      // Select the most-proving node, replaying the position.
      let node = root;
      let pos = start;
      const path = new Set([posKey(pos)]);
      while (node.children) {
        let best = node.children[0];
        for (const c of node.children) {
          if (node.or ? c.pn < best.pn : c.dn < best.dn) {
            best = c;
          }
        }
        node = best;
        pos = R.applyMove(pos, node.move);
        path.add(posKey(pos));
      }
      // Expand.
      path.delete(posKey(pos));
      path.add(posKey(pos));
      node.children = R.generateMoves(pos).map((m) => makeNode(node, m, R.applyMove(pos, m), path));
      count += node.children.length;
      // Back up.
      for (let n = node; n; n = n.parent) {
        const pn = n.pn;
        const dn = n.dn;
        update(n);
        if (n.pn === pn && n.dn === dn && n !== node) {
          break;
        }
      }
    }
    return { root, status: root.pn === 0 ? 'proved' : 'disproved', nodes: count };
  }

  // Length (plies) of the proof below a proved node.
  function proofDepth(node, memo) {
    if (!node.children) {
      return 0;
    }
    if (memo.has(node)) {
      return memo.get(node);
    }
    let d;
    if (node.or) {
      d = 1 + Math.min(...node.children.filter((c) => c.pn === 0).map((c) => proofDepth(c, memo)));
    } else {
      d = 1 + Math.max(...node.children.map((c) => proofDepth(c, memo)));
    }
    memo.set(node, d);
    return d;
  }

  // Solution tree from a proved PNS tree: at the attacker's turn the proved
  // move with the shortest proof (other proved moves are duals), at the
  // defender's turn every reply, the longest first.
  function pnsTree(R, node, pos, memo) {
    if (!node.children) {
      return { end: true };
    }
    if (node.or) {
      const proved = node.children.filter((c) => c.pn === 0);
      proved.sort((a, b) => proofDepth(a, memo) - proofDepth(b, memo));
      const best = proved[0];
      const duals = proved.slice(1).filter((c) => proofDepth(c, memo) === proofDepth(best, memo)).map((c) => R.notation(c.move));
      return { move: best.move, n: R.notation(best.move), duals, next: pnsTree(R, best, R.applyMove(pos, best.move), memo) };
    }
    const kids = node.children.slice().sort((a, b) => proofDepth(b, memo) - proofDepth(a, memo));
    return {
      replies: kids.map((c) => ({ move: c.move, n: R.notation(c.move), next: pnsTree(R, c, R.applyMove(pos, c.move), memo) })),
    };
  }

  // Independent check of a solution tree with the rules engine only: every
  // attacker move legal, every defender reply covered, every line ends with
  // the defender unable to move.
  function verifyTree(R, pos, tree, attacker) {
    const moves = R.generateMoves(pos);
    if (tree.end) {
      return moves.length === 0 && pos.turn !== attacker;
    }
    if (pos.turn === attacker) {
      const legal = moves.some((m) => samePath(m, tree.move));
      return legal && verifyTree(R, R.applyMove(pos, tree.move), tree.next, attacker);
    }
    if (!tree.replies || tree.replies.length !== moves.length) {
      return false;
    }
    return moves.every((m) => {
      const r = tree.replies.find((x) => samePath(x.move, m));
      return r && verifyTree(R, R.applyMove(pos, m), r.next, attacker);
    });
  }

  function samePath(a, b) {
    return a.path.join() === b.path.join() && a.captured.slice().sort().join() === b.captured.slice().sort().join();
  }

  // Main line (longest defence) with the other defences as variations, in the
  // shape Rules.movetext / toPDN expect.
  function treeToMoves(tree, depth) {
    const out = [];
    let t = tree;
    while (t && !t.end) {
      if (t.move) {
        out.push({ n: t.n, duals: t.duals });
        t = t.next;
        continue;
      }
      const [main, ...others] = t.replies;
      const mv = { n: main.n };
      if (depth < 1 && others.length > 0) {
        mv.vars = others.map((o) => [{ n: o.n }].concat(treeToMoves(o.next, depth + 1)));
      }
      out.push(mv);
      t = main.next;
    }
    return out;
  }

  // goal: 'w' | 'b' (that side wins) | 'draw' (the side to move holds).
  function solve(R, start, goal, opts) {
    opts = opts || {};
    const attacker = goal === 'draw' ? (start.turn === 'w' ? 'b' : 'w') : goal;
    const res = pns(R, start, attacker, opts);
    if (res.status === 'unknown') {
      return { status: 'unknown', nodes: res.nodes };
    }
    if (res.status === 'disproved') {
      return { status: goal === 'draw' ? 'draw' : 'none', nodes: res.nodes };
    }
    if (goal === 'draw') {
      return { status: 'none', reason: 'суперник виграє', nodes: res.nodes };
    }
    const memo = new Map();
    const tree = pnsTree(R, res.root, start, memo);
    if (!verifyTree(R, start, tree, attacker)) {
      return { status: 'error', reason: 'розв\'язок не пройшов перевірку' };
    }
    return { status: 'win', plies: proofDepth(res.root, memo), moves: treeToMoves(tree, 0), duals: collectDuals(tree), nodes: res.nodes };
  }

  // Duals on the main line only: another attacker move that wins as fast.
  // A last capture that may land on several squares is not a dual.
  function collectDuals(tree) {
    const out = [];
    let t = tree;
    let ply = 0;
    while (t && !t.end) {
      if (t.move) {
        const last = t.next && t.next.end;
        const from = t.move.path[0];
        const real = t.duals.filter((d) => !(last && d.startsWith(from)));
        if (real.length > 0) {
          out.push({ ply, move: t.n, also: real });
        }
        t = t.next;
      } else {
        t = t.replies[0].next;
      }
      ply++;
    }
    return out;
  }

  const api = { solve, verifyTree, makeSolver, pns };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.Solver = api;
  }
})(typeof self !== 'undefined' ? self : globalThis);
