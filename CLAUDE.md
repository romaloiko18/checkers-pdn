# checkers-pdn

Static site (GitHub Pages, no build step). Code in English, UI text in Ukrainian.
Run tests: `node rules.test.js`. Local preview: `python3 -m http.server 8777`.
Use braces for every if/else/for/while.
Bump ?v=N in index.html script tags on every change to rules.js / vision.js (browser cache).
Recognition regression: open `samples/test.html` in the preview. New sample = image in `samples/<source>/` + entry in `samples/expected.json`.
New magazine/book style: use skill `checkers-new-source` (sample → expected.json → analyze per layer → plan → change → all samples green).
Variants: `Rules` = Russian 8x8 (algebraic), `Rules.intl` = international 10x10 (squares 1-50, majority capture, no mid-capture promotion, PDN GameType 20). Vision boards carry `n` (8 or 10); UI picks engine per game via `game.variant`.
