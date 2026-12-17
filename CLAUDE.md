# checkers-pdn

Static site (GitHub Pages, no build step). Code in English, UI text in Ukrainian.
Run tests: `node rules.test.js`. Local preview: `python3 -m http.server 8777`.
Use braces for every if/else/for/while.
Bump ?v=N in index.html script tags on every change to rules.js / vision.js (browser cache).
Recognition regression: open `samples/test.html` in the preview. New sample = image in `samples/<source>/` + entry in `samples/expected.json`.
New magazine/book style: use skill `checkers-new-source` (sample → expected.json → analyze per layer → plan → change → all samples green).
Variants: `Rules` = Russian 8x8 (algebraic), `Rules.intl` = international 10x10 (squares 1-50, majority capture, no mid-capture promotion, PDN GameType 20). Vision boards carry `n` (8 or 10); UI picks engine per game via `game.variant`.

## Batch: PDFs of a source -> .pdn for Aurora Borealis
- `node tools/batch.js --source planeta --in <folder with PDFs> --out <folder>` — writes `<out>/<base>/pdn/*.pdn` (one per PDF), `<out>/<base>/meta/review.html` (diagram image next to the recognized board, author text next to written moves) + `report.json`, and `<out>/<base>.zip` to send. Needs poppler (`pdftohtml`).
- `node tools/verify.js <folder or .pdn>` — independent check: reads finished files back (Windows-1251) and replays every move and variation by the rules. Run after every batch; must end with `проблем 0`.
- Aurora format lives in `Rules.toAuroraPDN` / `Rules.auroraMovetext` / `Rules.encodeCp1251`. Rules are taken from files saved by Aurora itself (see vault `checkers/README.md`); expected strings in `rules.test.js` are copied from them — do not "fix" them to the PDN standard.
- A source = one file in `tools/sources/` exporting `parseDocument`, `readBoard`, `isDiagramImage`, `cleanText`, `fileBase`. Source quirks (date line, author caption, inline references, variation markers) go there, not into `batch.js`.
- Every diagram is written to the `.pdn` (Roman's rule, 2026-12-12). Moves are written only if the board has no doubtful cells and the solution replays to `+`/`=`; otherwise the game is the bare position (`*`) with a comment: the reason and the author's text. Never loosen the replay check to raise the count of solved ones: unsupported notation is fixed in the parser. Item `status` stays (`ok` = with solution), `positionOnly` marks the rest.
- A position is also accepted when the author's text ends with `...` (result `*`): the solution ends where the source ends, do not play it further.
- Source-specific parsing in `tools/sources/planeta.js`: `FIXES` (author's record read differently — never call it an author's typo, the PDF is right), `MANUAL` (positions entered by hand, keyed by FEN), `attachNumberedList` (`№N.` under a diagram + list line `№N. Author "Edition" date solution`), `X`/`Х` as `+`, quoted-problem captions give author and date.
- One PDF = one `.pdn`, always: the page number comes from `-N`, `_N` or ` N` at the end of the PDF name, a repeated name gets `-v2` (`uniqueName`). On 2026-12-17 seven PDFs named `_1`..`_7` overwrote one file and 25 of 280 positions were left; the bot now refuses to send when the number of games differs from the report.
- 10x10 solutions in short numbers (`12, 1, 18, 4 +`, `3(34 A)`): found by `findNumericSolutions` in the source file, read by `tokenizeNumericProblem` in `rules.js`, tried only on 10x10 boards. `ЧПР`/`ППР`/`ПР`, `[ ... ]` and moves inside a sentence are flaws or remarks, never the solution.
- A whole line of numbers with no `+` (`41 16 22 18 11 2 45.`) is a solution with an open end (`bareNumericLine`); a wrapped list of pieces looks alike and is told apart by growing squares / the line above. Full 8x8 records (`1.de5 f:d4 2.hg7 fh6 ... x`, side line `Vp1 5...`) are read by `findGameRecords` and preferred over excerpts. Glued digits in a 10x10 record: `FIXES` entry with `numeric: true`.
- 10x10 boards: cell 23 px, 230 px image, `GameType "20"`, numeric FEN and moves. Brazilian type in Aurora is not confirmed yet — do not guess it.
- Board drawings: `readBoard` in `tools/sources/planeta.js` picks a style by the dark-square colour (`STYLES`), the rest goes to the original orange reader. New drawing = new line in `STYLES` with measured colours. `tools/sane.js` rejects impossible positions (more than 12 men, a plain man on its king row, one side missing): such a board is not written, the report lists it as «НЕ У ФАЙЛІ», and `verify.js` fails on it.
- `node tools/audit.js <report.json>` — every move the author wrote is in the movetext in order, unwritten moves are forced.
- After each batch compare with the previous `report.json`: no position may be lost silently.

## Telegram bot (@CheckersPdnBot)
- Runs on GitHub Actions, not on a laptop: `.github/workflows/bot.yml`, every 10 minutes (GitHub may delay it). Secrets in the repository settings: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `ALLOWED_USER_IDS`. Never commit or print them.
- `node tools/bot.js has` — is a PDF waiting (the workflow installs poppler only then). `run` — one poll: new PDFs from the chat -> pre-check -> `batch.js` + `verify.js` -> zip, then the report as a `.txt` file. `check <pdf>` — pre-check only. `peek` — laptop only (reads `~/Desktop/checkers/.env`), prints names and ids.
- Nothing is stored between runs: Telegram remembers which messages were taken (`confirm`), PDFs, zips and reports stay in the chat. The runner's files vanish after the run.
- The repository is public, so are the Actions logs: the bot prints only counts there. Details of a failure (stage, error text) go to the chat.
- Pre-check (`checkPdf`): real PDF header, readable by `pdfinfo`, not encrypted, no embedded JavaScript, sane page count, at least one board image (square, 8 or 10 cells of 23 px). A refused file gets its reason in the chat.
- Zip is sent only when verify ends with `проблем 0` and at least one diagram was found.
- Every delivery = one zip + one separate report file (Roman, 2026-12-15). Reports go to the chat as `.txt` files, never as long messages (`writeReport`; Roman, 2026-12-15).
- Report contents (`buildReport`): per PDF — how many diagrams went in, rejections grouped by reason with diagram numbers, warnings grouped by kind, the verify line. A new kind of warning in `batch.js` needs a line in `WARNING_KINDS`.
- `node tools/missing.js --out outbox/<name> <report.json>...` — diagrams that were not in the sent files (old reports, status not `ok`) as one extra `.pdn` + `.txt` report per set; works from `report.json`, no PDFs needed. Delivery: commit the folder, then `gh workflow run bot.yml -f send=<name>` (`bot.js send` packs the folder: one zip with `pdn/` + `meta/` (`.html`), and one `.txt` report as a separate file).
- The bot never runs Claude. Rejections and new sources are handled in a session with Roman (`node tools/report.js rejections <report.json>`, `compare <old> <new>`; skill `checkers-new-source`), then pushed — the next PDF is processed by the new parser.
- Poppler on the runner is older than on the laptop: after a parser change that touches text extraction, send a known PDF to the chat and compare the counts with a local run.
