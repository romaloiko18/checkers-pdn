# checkers-pdn

Web page that turns a screenshot of a Russian draughts (8×8) position into a PDN file for Aurora Borealis.

- Paste a screenshot with Cmd+V / Ctrl+V.
- The board is detected and pieces are classified in the browser (no AI, no server).
- Move text next to the board is read with Tesseract.js OCR; every move is checked against the rules, so OCR mistakes show up in red.
- Fix the board by clicking squares, then download `.pdn`.
- "Навчання під джерело" stores corrected boards per source in localStorage and uses k-NN for that source next time.

## Files

- `index.html` — UI
- `rules.js` — Russian draughts rules, FEN/PDN
- `vision.js` — board detection and piece classification
- `rules.test.js` — `node rules.test.js`
