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
- A position is written only if the board has no doubtful cells and the solution replays to `+`/`=`. Never loosen this to raise the count: unsupported notation is fixed in the parser, the rest stays in the report.
- A position is also accepted when the author's text ends with `...` (result `*`): the solution ends where the source ends, do not play it further.
- Source-specific parsing in `tools/sources/planeta.js`: `FIXES` (author's record read differently — never call it an author's typo, the PDF is right), `MANUAL` (positions entered by hand, keyed by FEN), `attachNumberedList` (`№N.` under a diagram + list line `№N. Author "Edition" date solution`), `X`/`Х` as `+`, quoted-problem captions give author and date.
- 10x10 boards: cell 23 px, 230 px image, `GameType "20"`, numeric FEN and moves. Brazilian type in Aurora is not confirmed yet — do not guess it.
- `node tools/audit.js <report.json>` — every move the author wrote is in the movetext in order, unwritten moves are forced.
- After each batch compare with the previous `report.json`: no position may be lost silently.

## Telegram bot (@CheckersPdnBot)
- `node tools/bot.js peek` — what the bot sees; sends and changes nothing. `node tools/bot.js run` — one poll: new PDFs from the chat -> `~/Desktop/checkers/tg-<local date-time>/{input,output,work}` -> `batch.js` + `verify.js` -> zip + summary back to the chat.
- Zip is sent only when verify ends with `проблем 0` and at least one position is written; otherwise the bot says Roman will look. The bot never runs Claude and never changes the parser.
- Settings: `~/Desktop/checkers/.env` (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `ALLOWED_USER_IDS`) — outside the vault and the repo, never commit or print it. State: `~/Desktop/checkers/.bot-state.json`.
- Schedule: launchd agent `com.checkers.pdnbot`, every 600 s; template `tools/com.checkers.pdnbot.plist`, installed copy in `~/Library/LaunchAgents/`, log `~/Library/Logs/checkers-pdnbot.log`. Stop: `launchctl bootout gui/$(id -u)/com.checkers.pdnbot`.
- New source or format from the chat: handle it in a session with Roman (skill `checkers-new-source`), then rerun `batch.js` on the saved `input` and send the zip.
