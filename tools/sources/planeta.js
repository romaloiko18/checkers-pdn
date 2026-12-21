// Source profile: forum "Планета" (shashki.forum2x2 style pages saved as PDF),
// diagrams drawn by fmjd.org/dias2 (184 px, orange = white, black = black,
// a king carries a crown of the opposite colour).
//
// Everything specific to this source lives here: how a post, its date, the
// author caption and the diagrams are found, and how a board image is read.
// A new source = a new file with the same exports.
'use strict';

const MONTHS = { 'Янв': 1, 'Фев': 2, 'Мар': 3, 'Апр': 4, 'Май': 5, 'Июн': 6, 'Июл': 7, 'Авг': 8, 'Сен': 9, 'Окт': 10, 'Ноя': 11, 'Дек': 12 };
const DATE_RE = /(?:Пн|Вт|Ср|Чт|Пт|Сб|Вс)\s+(Янв|Фев|Мар|Апр|Май|Июн|Июл|Авг|Сен|Окт|Ноя|Дек)\s+(\d{1,2}),\s+(\d{4})\s+\d{1,2}:\d{2}\s*(?:am|pm)/;
// "Петр Шклудов, 2022г." / "А.Бердар, П.Шклудов, 2022г."
// A fresh post has a relative date: "waby Сегодня в 11:10 am", "Вчера в 9:02 pm".
const RELATIVE_DATE_RE = /(?:Сегодня|Вчера)\s+в\s+\d{1,2}:\d{2}\s*(?:am|pm)/;
const AUTHOR_RE = /^\s*([А-ЯЁA-Z][^\d"«»:;()]*?),\s*(\d{4})\s*г\.?\s*$/;
const SIDEBAR_LEFT = 1300; // author card of the post sits to the right of this
const CELL_PX = 23; // dias2 draws every cell 23 px: 8x8 = 184 px, 10x10 = 230 px
const BOARD_SIZES = [8, 10];
const COLUMN_BREAK = ' \u0000 '; // text of the neighbouring column: never part of the same move run

function decodeEntities(s) {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

// pdftohtml -xml output -> { texts: [{top,left,text}], images: [{top,left,src}] }
// Pages are stacked so "top" grows through the whole document.
function parseXml(xml) {
  const texts = [];
  const images = [];
  let offset = 0;
  let pageHeight = 0;
  const re = /<page [^>]*height="(\d+)"[^>]*>|<image top="(-?\d+)" left="(-?\d+)" width="(\d+)" height="(\d+)" src="([^"]+)"\/>|<text top="(-?\d+)" left="(-?\d+)" width="(\d+)" height="(\d+)" font="\d+">([\s\S]*?)<\/text>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    if (m[1] !== undefined) {
      offset += pageHeight;
      pageHeight = Number(m[1]);
    } else if (m[6] !== undefined) {
      images.push({ top: offset + Number(m[2]), left: Number(m[3]), width: Number(m[4]), src: m[6] });
    } else {
      const text = decodeEntities(m[11]);
      if (text.trim()) {
        texts.push({ top: offset + Number(m[7]), left: Number(m[8]), width: Number(m[9]), text, linked: /<a\s/.test(m[11]) });
      }
    }
  }
  return { texts, images };
}

// A relative post date ("Сегодня") is not a date: take the first "26-09-2025" of the post instead.
function postDate(head, lines) {
  const m = head.match(DATE_RE);
  if (m) {
    return formatDate(m);
  }
  for (const l of lines) {
    const d = l.text.match(/(?:^|\s)(\d{2})-(\d{2})-(\d{4})(?=[,\s]|$)/);
    if (d) {
      return d[3] + '.' + Number(d[2]) + '.' + Number(d[1]);
    }
  }
  return '';
}

function formatDate(m) {
  return m[3] + '.' + MONTHS[m[1]] + '.' + Number(m[2]);
}

// "Петр Шклудов" -> "Шклудов П.", "П.Шклудов" -> "Шклудов П."
function formatOneAuthor(name) {
  const n = name.trim().replace(/\s+/g, ' ');
  const initialFirst = n.match(/^([А-ЯЁA-Z])\.\s*([А-ЯЁA-Z][^\s.]+)$/);
  if (initialFirst) {
    return initialFirst[2] + ' ' + initialFirst[1] + '.';
  }
  const twoWords = n.match(/^([А-ЯЁA-Z])[^\s.]*\s+([А-ЯЁA-Z][^\s.]+)$/);
  if (twoWords) {
    return twoWords[2] + ' ' + twoWords[1] + '.';
  }
  return n;
}

// A caption is a list of names and nothing else ("Пока нашел только А.Бакуменко" is not).
const NAME_RE = /^(?:[А-ЯЁA-Z]\.\s*[А-ЯЁA-Z][^\s.,]+|[А-ЯЁA-Z][^\s.,]+\s+[А-ЯЁA-Z][^\s.,]+)$/;

function isAuthorCaption(text) {
  const m = text.match(AUTHOR_RE);
  return Boolean(m) && m[1].split(',').every((part) => NAME_RE.test(part.trim()));
}

// Caption of a quoted problem right above its diagram:
// 'Д.Камчицкий "МиФ" 17.10.2019г.', 'Адамович "Шашки" 1975г.', 'С.Устьянов 15-й ч-т Москвы 1988г.'
// Also with words in front: 'ИП на эндшпиль - Л.Захаревич "Крымская светлица" 1997г.',
// '№4. ИП на эндшпиль Мацкявичюс "Планета" 30.01.2017г.'. The name is the word right before
// the quoted publication; without quotes the line must start with "И.Фамилия".
const QUOTED_DATE = '(?:(\\d{1,2})\\.(\\d{1,2})\\.)?(\\d{4})\\s*г\\.?\\s*$';
const QUOTED_NAME = '((?:[А-ЯЁA-Z]\\.\\s?){0,2}[А-ЯЁA-Z][а-яёa-z-]+)';
// between the name and the publication: 'МК', 'конкурс'; after it: '№9'
const QUOTED_RE = new RegExp(QUOTED_NAME + '\\s+(?:[А-ЯЁ]{1,4}\\s+|конкурс\\s+|журнал\\s+|газета\\s+)?["«][^"»]+["»]\\s*(?:№\\s*\\d+\\s*)?' + QUOTED_DATE);
// the whole line is a name and a year: 'Мишин 1925г.'
const QUOTED_BARE_RE = new RegExp('^\\s*' + QUOTED_NAME + '\\s+()()(\\d{4})\\s*г\\.?\\s*$');
const QUOTED_PLAIN_RE = new RegExp('^\\s*([А-ЯЁA-Z]\\.\\s?[А-ЯЁA-Z][а-яёa-z-]+)\\s+[^"«»]{0,40}?' + QUOTED_DATE);
// second line of a two-line caption: '"МиФ" 16.12.2016г.' under 'А.Фурманова (обработка Д.Камчицкого)'
const QUOTED_TAIL_RE = new RegExp('^\\s*["«][^"»]+["»]\\s*' + QUOTED_DATE);
const QUOTED_HEAD_RE = new RegExp('^\\s*' + QUOTED_NAME + '(?=\\s|$)');

function quotedCaption(text, lineAbove) {
  if (isAuthorCaption(text)) {
    return null;
  }
  let m = text.match(QUOTED_RE) || text.match(QUOTED_PLAIN_RE) || text.match(QUOTED_BARE_RE);
  if (!m) {
    const tail = text.match(QUOTED_TAIL_RE);
    const head = tail && lineAbove ? lineAbove.match(QUOTED_HEAD_RE) : null;
    if (!head) {
      return null;
    }
    m = [null, head[1], tail[1], tail[2], tail[3]];
    m.index = 0;
  }
  // the name stands inside a sentence ("Забыл привести мини Левандовского ..."): may be in the wrong case
  const inSentence = /[А-Яа-яЁё]{3}/.test(text.slice(0, m.index || 0).replace(/^\s*№\s*\d+\.?/, ''));
  const yearOnly = !m[2];
  return {
    author: formatOneAuthor(m[1].replace(/\.(?=\S)/g, '. ').trim()),
    date: m[4] + '.' + (yearOnly ? '1.1' : Number(m[3]) + '.' + Number(m[2])),
    yearOnly, inSentence,
  };
}

// A post with several diagrams labelled "№4." under each picture and a list below:
//   №1. b4 ... X.
//   №3. Бойчук МК "Днепр" 2016г. d2 ... X.
//   №2. В.Ворушило, 8-ой ч-ат Новополоцка 2007г.      <- solution on the next line
//   dc5, b6 ... X.
// Each list entry belongs to the diagram with the same number.
function attachNumberedList(diagrams, lines, texts) {
  const byNumber = {};
  for (const t of texts) {
    const m = t.text.match(/^\s*№\s*(\d+)\.?\s*$/);
    if (!m) {
      continue;
    }
    const under = diagrams
      .filter((d) => d.top < t.top && t.top - d.top < 300 && Math.abs(t.left - d.left) < 90)
      .sort((a, b) => b.top - a.top)[0];
    if (under) {
      byNumber[m[1]] = under;
    }
  }
  const hasSolution = (s) => /\.{3}|…|[XХ]\.?\s*$|\+/.test(s);
  lines.forEach((line, i) => {
    const m = line.text.match(/^\s*№\s*(\d+)\.\s*(\S.*)$/);
    const d = m ? byNumber[m[1]] : null;
    if (!d || d.numbered) {
      return;
    }
    let rest = m[2];
    if (!hasSolution(rest) && lines[i + 1] && !/^\s*№/.test(lines[i + 1].text)) {
      rest += ' ' + lines[i + 1].text;
    }
    let caption = '';
    let solution = rest;
    const years = [...rest.matchAll(/\d{4}\s*г\.?/g)];
    const nameOnly = rest.match(/^([А-ЯЁ][а-яё]{3,})\.\s+(.*)$/);
    if (years.length > 0) {
      const last = years[years.length - 1];
      caption = rest.slice(0, last.index + last[0].length);
      solution = rest.slice(last.index + last[0].length);
    } else if (nameOnly) {
      caption = nameOnly[1];
      solution = nameOnly[2];
    }
    const info = { solution: solution.trim(), raw: line.text.trim() };
    const plain = caption.replace(/["«][^"»]*["»]/g, ' ');
    const name = plain.match(/(?:[А-ЯЁA-Z]\.\s?){0,2}[А-ЯЁA-Z][а-яёa-z-]{3,}/);
    const date = caption.match(/(?:(\d{1,2})\.(\d{1,2})\.)?(\d{4})\s*г/);
    if (name) {
      info.author = formatOneAuthor(name[0].replace(/\.(?=\S)/g, '. ').trim());
    }
    if (name && date) {
      info.yearOnly = !date[1];
      info.date = date[3] + '.' + (date[1] ? Number(date[2]) + '.' + Number(date[1]) : '1.1');
    }
    d.numbered = info;
  });
}

function formatAuthors(caption) {
  return caption.split(',').map(formatOneAuthor).join(', ');
}

// Topic title "Петр Шклудов, 2022г." -> event "Планета Петр Шклудов 2022"
function eventName(topicTitle) {
  return 'Планета ' + topicTitle.replace(/,?\s*(\d{4})\s*г\.?\s*$/, ' $1').replace(/\s+-\s+/, ' ').trim();
}

// Lines of the main column between two vertical positions.
function linesBetween(texts, from, to) {
  const rows = texts
    .filter((t) => t.top >= from && t.top < to && t.left < SIDEBAR_LEFT)
    .sort((a, b) => a.top - b.top || a.left - b.left);
  const lines = [];
  for (const t of rows) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.top - t.top) <= 6) {
      // pieces of one sentence (bold move inside a line) touch each other: keep them glued
      const touching = t.left - last.right <= 6;
      last.text += (touching ? '' : COLUMN_BREAK) + t.text;
      last.right = t.left + t.width;
    } else {
      lines.push({ top: t.top, left: t.left, right: t.left + t.width, text: t.text });
    }
  }
  return lines;
}

// The page title. A quoted problem's caption looks the same and may come first (page 14 of 2023 opens
// with "В.Соков, 1939г."), so take the author and year met most often.
function topicTitle(texts) {
  const groups = new Map();
  for (const t of texts) {
    if (isAuthorCaption(t.text) && !/Re:/.test(t.text)) {
      const m = t.text.match(AUTHOR_RE);
      const key = formatAuthors(m[1]) + ' ' + m[2];
      const group = groups.get(key) || { text: t.text.trim(), count: 0 };
      group.count++;
      groups.set(key, group);
    }
  }
  let best = { text: '', count: 0 };
  for (const group of groups.values()) {
    if (group.count > best.count) {
      best = group;
    }
  }
  return best.text;
}

// A date in the text that only points at an old post ("вариация Ср Июн 27, 2018 9:22 am planet-ka...",
// "см.Сб Мар 10, 2018 7:04 am", a date with a link) does not start a post or a quote.
function isDateReference(t) {
  const around = t.text.replace(DATE_RE, ' ').replace(RELATIVE_DATE_RE, ' ');
  return t.linked || /planet-ka|forum2x2/.test(around) || /(?:^|\s)(?:см|в|от)(?:[.\s]|$)|[а-яё]{4}/.test(around);
}

// Topic without "Name, 2022 г.": the name in front of the bracket ("Re: Шклудов (перенос с ШВР - тема ...)")
// or the whole topic when it is just a name ("Re: C.Юшкевич", Latin or Cyrillic initial).
function forumTopicAuthor(texts) {
  for (const t of texts) {
    const m = t.text.match(/^\s*Re:\s*([А-ЯЁA-Z]\.\s*[А-ЯЁ][а-яё]{3,}|(?:[А-ЯЁ][а-яё]+\s)?[А-ЯЁ][а-яё]{3,})\s*(?:\(|$)/);
    if (m) {
      return formatOneAuthor(m[1]);
    }
  }
  return '';
}

// The forum heading: the most common "Re: <topic>" line of the posts.
function forumHeading(texts) {
  const counts = new Map();
  for (const t of texts) {
    const m = t.text.match(/^\s*Re:\s*(.+?)\s*$/);
    if (m) {
      counts.set(m[1], (counts.get(m[1]) || 0) + 1);
    }
  }
  let best = '';
  for (const [line, n] of counts) {
    if (!best || n > counts.get(best)) {
      best = line;
    }
  }
  return best;
}

// Heading that is not "Name, 2022 г." ("Александр Власенко - 64", "C.Юшкевич"): the name before " - " or "(".
function headingAuthor(heading) {
  const m = heading.match(/^([А-ЯЁA-Z]\.\s*[А-ЯЁ][а-яё]{3,}|(?:[А-ЯЁ][а-яё]+\s)?[А-ЯЁ][а-яё]{3,})\s*(?:\(|\s-\s|$)/);
  return m ? formatOneAuthor(m[1]) : '';
}

// -> { topic, posts: [{ date, top, bottom, lines, diagrams: [{ src, top, left, author, authorRaw }] }] }
function parseDocument(xml, isDiagram) {
  const { texts, images } = parseXml(xml);
  // A caption quoted inside a post ("П.Шклудов, 2024г." in Власенко's topic) must not win over the forum heading.
  const heading = forumHeading(texts);
  const fromHeading = heading && !AUTHOR_RE.test(heading) ? headingAuthor(heading) : '';
  const topic = fromHeading ? heading : topicTitle(texts);
  let topicAuthor = forumTopicAuthor(texts);
  if (fromHeading) {
    topicAuthor = fromHeading;
  } else if (topic) {
    topicAuthor = formatAuthors(topic.match(AUTHOR_RE)[1]);
  }
  const heads = texts
    .filter((t) => (DATE_RE.test(t.text) || RELATIVE_DATE_RE.test(t.text)) && t.left < SIDEBAR_LEFT && !/редактировалось/.test(t.text) && !isDateReference(t))
    .sort((a, b) => a.top - b.top);
  const diagrams = images.filter(isDiagram).sort((a, b) => a.top - b.top || a.left - b.left);
  const end = Math.max(0, ...texts.map((t) => t.top), ...images.map((i) => i.top)) + 1;
  const posts = heads.map((h, i) => {
    const bottom = i + 1 < heads.length ? heads[i + 1].top - 40 : end; // next post title sits above its date line
    const lines = linesBetween(texts, h.top + 10, bottom);
    const captions = texts
      .filter((t) => t.top > h.top && t.top < bottom && t.left < SIDEBAR_LEFT && isAuthorCaption(t.text) && !/Re:/.test(t.text));
    const own = diagrams.filter((d) => d.top > h.top && d.top < bottom).map((d) => {
      const above = captions.filter((c) => c.top < d.top);
      let caption = null;
      for (const c of above) {
        const closer = !caption || c.top > caption.top + 6
          || (Math.abs(c.top - caption.top) <= 6 && Math.abs(c.left - d.left) < Math.abs(caption.left - d.left));
        if (closer) {
          caption = c;
        }
      }
      const authorRaw = caption ? caption.text.trim() : topic;
      const author = caption ? formatAuthors(caption.text.match(AUTHOR_RE)[1]) : topicAuthor;
      // a quoted problem: its own caption sits in the line right above the picture
      const aboveLines = lines.filter((l) => l.top < d.top && l.top > d.top - 110).sort((a, b) => b.top - a.top);
      const near = aboveLines[0] && aboveLines[0].top > d.top - 70 ? aboveLines[0] : null;
      const q = near ? quotedCaption(near.text, aboveLines[1] ? aboveLines[1].text : '') : null;
      if (q) {
        return {
          src: d.src, top: d.top, left: d.left, author: q.author, authorRaw: near.text.trim(), authorFromCaption: true,
          date: q.date, yearOnly: q.yearOnly, inSentence: q.inSentence,
        };
      }
      return { src: d.src, top: d.top, left: d.left, author, authorRaw, authorFromCaption: Boolean(caption) };
    });
    attachNumberedList(own, lines, texts.filter((t) => t.top > h.top && t.top < bottom && t.left < SIDEBAR_LEFT));
    return { date: postDate(h.text, lines), top: h.top, bottom, lines, diagrams: own };
  });
  return { topic, event: eventName(topic), posts };
}

// ---------- board image -> position ----------
// Returns { fen-ready pieces, doubts: [square] }. Thresholds measured on 621
// diagrams: empty 0/0, black man 0.74 dark, white man 0.62 orange,
// black king 0.63 dark + 0.06 orange, white king 0.53 orange + 0.08 dark.
function readBoard(img, rules) {
  const style = STYLES.find((st) => near(colorAt(img, DARK_CORNER.x, DARK_CORNER.y), st.empty, 4));
  return style ? readStyledBoard(img, rules, style) : readOrangeBoard(img, rules);
}

// Other board drawings of the forum: average colour of the middle of a cell, measured on pages 2, 11-18
// of 2023 (30 boards). Every man is drawn with the same pixels, so a colour that is not in the table
// (a king, a new drawing) is a doubtful square, never a guess.
const STYLES = [
  { name: 'wood, blue and white men', empty: [171, 85, 0], white: [241, 241, 219], black: [53, 53, 77] },
  { name: 'amber', empty: [188, 119, 30], white: [236, 236, 218], black: [87, 87, 105] },
  { name: 'gray, brown and cream men', empty: [168, 176, 184], white: [240, 228, 195], black: [110, 69, 50] },
  { name: 'lilac, orange and black men (toernooibase applet)', empty: [152, 160, 192], white: [231.6, 178.3, 104.3], black: [85.2, 78.8, 66.6] },
];
const DARK_CORNER = { x: 1, y: CELL_PX + 1 }; // corner of a7, a dark square: the board colour even under a man

function colorAt(img, x, y) {
  const i = (y * img.width + x) * 3;
  return [img.rgb[i], img.rgb[i + 1], img.rgb[i + 2]];
}

function near(a, b, tolerance) {
  return a.every((v, k) => Math.abs(v - b[k]) <= tolerance);
}

function readStyledBoard(img, rules, style) {
  const size = img.width / CELL_PX;
  const R = size === 10 ? rules.intl : rules;
  const pieces = {};
  const doubts = [];
  for (let r = 0; r < size; r++) {
    for (let f = 0; f < size; f++) {
      if (!R.isDark(f, r)) {
        continue;
      }
      const sum = [0, 0, 0];
      for (let y = 6; y < 17; y++) {
        for (let x = 6; x < 17; x++) {
          colorAt(img, f * CELL_PX + x, (size - 1 - r) * CELL_PX + y).forEach((v, k) => {
            sum[k] += v;
          });
        }
      }
      const mean = sum.map((v) => v / 121);
      const s = R.sq(f, r);
      if (near(mean, style.white, 2)) {
        pieces[s] = 'w';
      } else if (near(mean, style.black, 2)) {
        pieces[s] = 'b';
      } else if (!near(mean, style.empty, 2)) {
        doubts.push(s);
      }
    }
  }
  return { pieces, doubts, offDark: [], size };
}

function readOrangeBoard(img, rules) {
  const size = img.width / CELL_PX;
  const R = size === 10 ? rules.intl : rules;
  const cell = CELL_PX;
  const pieces = {};
  const doubts = [];
  const offDark = [];
  for (let r = 0; r < size; r++) {
    for (let f = 0; f < size; f++) {
      const cx = Math.floor((f + 0.5) * cell);
      const cy = Math.floor((size - 1 - r + 0.5) * cell);
      let orange = 0;
      let dark = 0;
      let n = 0;
      for (let dy = -8; dy <= 8; dy++) {
        for (let dx = -8; dx <= 8; dx++) {
          const i = ((cy + dy) * img.width + cx + dx) * 3;
          const red = img.rgb[i];
          const green = img.rgb[i + 1];
          const blue = img.rgb[i + 2];
          n++;
          if (red > 170 && red - blue > 70) {
            orange++;
          }
          if (red < 70 && green < 70 && blue < 70) {
            dark++;
          }
        }
      }
      const o = orange / n;
      const d = dark / n;
      const s = R.sq(f, r);
      let piece = null;
      if (o > 0.3 && o > d) {
        piece = d > 0.03 ? 'W' : 'w';
      } else if (d > 0.3) {
        piece = o > 0.03 ? 'B' : 'b';
      }
      const clearCut = (o < 0.01 && d < 0.01) || (piece === 'w' && o > 0.58 && d < 0.005) || (piece === 'b' && d > 0.7 && o < 0.005)
        || (piece === 'W' && o > 0.48 && d > 0.05 && d < 0.12) || (piece === 'B' && d > 0.58 && o > 0.04 && o < 0.1);
      if (!clearCut) {
        doubts.push(s);
      }
      if (piece) {
        if (R.isDark(f, r)) {
          pieces[s] = piece;
        } else {
          offDark.push(s);
        }
      }
    }
  }
  return { pieces, doubts, offDark, size };
}

function isDiagramImage(decoded) {
  return decoded.width === decoded.height && BOARD_SIZES.includes(decoded.width / CELL_PX);
}

// Text clean-up before looking for solutions (things that break a move run).
function cleanText(text) {
  // A reference dropped into the middle of a solution: " - Я.Зельцер, 1959. - ",
  // " - В.Остринский - ", " - ван Эмбден, 1785г. - ". The moves go on after it.
  const inlineRef = /\s[-–—]\s+(?=[^\n]{0,60}?[а-яё]{3})[^\n–—-]{2,60}?\s*[-–—]\s/g;
  // Same with a year, any name: " - Н.Н.Неведомский-Незнамов, 7529г. - ", " - J.Garcez, 1684г -", " - NN, 2022г. - "
  const inlineRefYear = /\s[-–—]\s+(?:(?!\s[-–—]\s)[^\n]){1,70}?\d{4}\s*г?\.?\s*[-–—]\s*/g;
  // A solution wrapped in the middle of a reference or of a bracket:
  // "f4 -\nS.Lautenbach, 1955. - (g3 B)", "(g3\nC), e5". Unicode ellipsis = "...".
  // Other writers of the forum end a solution with "X" / "X." instead of "+":
  // "f4 (c3) c1 X.", "d2 ... X."
  const joined = text
    // A reference in square brackets inside a solution, maybe wrapped:
    // "f8 [А. Лукьянов, Белорусская нива, 19-02-2011] (e3), h6(f2)". The moves go on after it.
    .replace(/\s*\[[^\]\n]*(?:\n[^\]\n]*)?\]\s*(,?)/g, '$1 ') // "e7(d4) [ref], f8" -> "e7(d4), f8
    .replace(/([a-hс][1-8][!?]*)\s+(\.{3}|…)/g, '$1$2') // "d2 ... X." -> "d2... X."
    // "g7...X. Варианты рассмотрите самостоятельно." — the sentence after the ending is not part of the solution
    .replace(/((?:\.{3}|…)\s*[XХ])\.[ \t]+(?=[А-ЯЁ])/g, '$1.\n')
    // Lowercase too: "e3(h2), g1x." (a capture "a3xc5" has a square after the x and stays)
    .replace(/([a-hс][1-8][!?]*|\)|\.{3}|…)\s*[XХxх]\.?(?=\s|$)/gm, '$1+')
    // A reference wrapped after the name: "d8 – А.Буткевич,\n1975г. - (c1 A)"
    .replace(/(\s[-–—]\s+[^\n–—-]{2,40},)[ \t]*\n\s*(?=\d{4}\s*г?\.?\s*[-–—])/g, '$1 ')
    .replace(/…/g, '...')
    .replace(/([a-h][1-8][!?]*\)?,?)\s+[-–—]\s*\n\s*(?=\S[^\n]{0,60}?\d{4})/g, '$1 - ')
    .replace(/(\([a-h]{1,3}[1-8][!?]*(?:\s+VP\d*)*)\s*\n\s*((?:(?:[A-D]\d?|VP\d*)\s*)+\))/g, '$1 $2');
  let t = joined.replace(inlineRefYear, ' ').replace(inlineRef, ' ');
  // A plain Russian word right before a solution ("на две: f4(fe5), ...") is made of letters
  // that look like move files (н->h, а->a, д->d, в->b, е->e) and glues to the moves. This
  // source has a text layer: a lowercase word with no digit is never a move.
  t = t.replace(/(^|\s)[а-яё]+[,.:;!?]*(?=\s|$)/gm, '$1' + COLUMN_BREAK.trim());
  // Two continuations after a common start, each after " I ":
  // "ed6(f2), I d4(g1), ..., f6+ I ab6(e5), ..., e7(h6)=" -> one full line per continuation.
  t = t.split('\n').map((line) => {
    const parts = line.split(/\s+I\s+/);
    const branches = parts.slice(1);
    const sharedStart = parts.length >= 3 && /,\s*$/.test(parts[0]);
    const allEnd = branches.every((b) => /[+=]\s*$/.test(b));
    if (!sharedStart || !allEnd) {
      return line;
    }
    return branches.map((b) => parts[0].trim() + ' ' + b.trim()).join('\n');
  }).join('\n');
  // "VP1", "VP2" variation markers -> a letter A-D this post does not use yet.
  const used = new Set();
  for (const m of t.matchAll(/(?:^|[\s,+=])([A-D])\s*\(|[a-h][1-8][!?]*\s*([A-D]+)\s*\)/g)) {
    for (const ch of (m[1] || m[2])) {
      used.add(ch);
    }
  }
  const names = [...new Set(t.match(/VP\d*/g) || [])];
  for (const name of names) {
    const letter = ['D', 'C', 'B', 'A'].find((ch) => !used.has(ch));
    if (!letter) {
      break;
    }
    used.add(letter);
    t = t.split(name).join(letter);
  }
  return t;
}

// Short solutions of 10x10 problems: "12, 1, 18, 4 +", "17-12, 3(34 A), 43, 12(18 B), 37, 45+" with
// "A(17), 21, 50+" on the next line. Side solutions found by a checker are flaws of the problem,
// not its solution: lines with "ЧПР" / "ППР" / "ПР", "и т.д." or a choice with "или", and parts in [ ].
// Moves inside a sentence ("без 11 после 32-28(37) 8(48) =") speak about something else: a solution
// opens its line, only "Решение:" or "№1" may stand before it.
const NUMERIC_MOVE = '\\d{1,2}(?:[-:xх]\\d{1,2})*[!?]*';
const NUMERIC_RUN = new RegExp('(?:[A-DАВС]\\d?\\s*\\(\\s*)?' + NUMERIC_MOVE + '(?:[\\s,()/]|' + NUMERIC_MOVE + '|[A-Da-dАВСавс]\\d?(?=\\s*[)(]))*(?:\\.{3}\\s*(?:[+=](?!>))?|[+=](?!>))', 'g');

// A whole line of moves with no ending: "41 16 22 18 11 2 45.", "9,3,38(37),26,44.". It stops where
// the author stopped ("..." = open end). A wrapped list of pieces ("15, 26, 32, 35.") looks the same:
// its squares only grow, or the line above is an unfinished "Белые: ... черные: ...".
const BARE_LINE = /^\s*\d{1,2}(?:-\d{1,2})?(?:\s*\(\d{1,2}\))?(?:[\s,]+\d{1,2}(?:-\d{1,2})?(?:\s*\(\d{1,2}\))?){4,}\s*\.?\s*$/;

function bareNumericLine(line, lineAbove) {
  if (!BARE_LINE.test(line)) {
    return null;
  }
  const squares = line.match(/\d+/g).map(Number);
  const isPieceList = squares.every((q, i) => i === 0 || q > squares[i - 1]);
  const continuesList = /Белые|[Чч][её]рные/.test(lineAbove || '') && /[\d,]\s*$/.test(lineAbove);
  if (isPieceList || continuesList) {
    return null;
  }
  return line.replace(/\.\s*$/, '').trim().replace(/\s+\(/g, '(').split(/[\s,]+/).join(', ') + ' ...';
}

// A full game record of an 8x8 problem, both sides written: "1.de5 f:d4 2.hg7 fh6 ... 8.g:g5 x",
// with a variation below ("Vp1 5...a:c5 6.f:a3 d:b2 ... x"). Turned into the short notation the
// solver reads: "de5 (fd4), hg7 (fh6), ... gg5+ D(ac5), ...". With no "x" at the end it stays open ("...").
const RECORD_MOVE = /(?:([a-h])[1-8]?\s?[-:]?\s?)?([a-h][1-8])/y;
const RECORD_LABELS = { 'Vp1': 'D', 'Vp2': 'C', 'А': 'A', 'В': 'B' };

function readRecord(part) {
  const letterOf = (name) => RECORD_LABELS[name] || name;
  const branches = [{ name: null, moves: [], marks: [], end: '', lastEnd: 0 }];
  let i = 0;
  while (i < part.length) {
    const branch = branches[branches.length - 1];
    const rest = part.slice(i);
    const wordStart = i === 0 || !/[A-Za-zА-Яа-яё]/.test(part[i - 1]);
    const opens = wordStart && /^(Vp\d|[A-DАВ])\s*\d+\s*\.{3}/.exec(rest);
    const mark = wordStart && /^(Vp\d|[A-DАВ])(?![A-Za-zА-Яа-яё])/.exec(rest);
    const ends = wordStart && /^[xхXХ](?=\s|$)/.test(rest);
    RECORD_MOVE.lastIndex = i;
    const move = wordStart && !branch.end ? RECORD_MOVE.exec(part) : null;
    if (opens) {
      branches.push({ name: letterOf(opens[1]), moves: [], marks: [], end: '', lastEnd: i + opens[0].length });
      i += opens[0].length;
    } else if (mark && !branch.end && branch.moves.length > 0) {
      branch.marks[branch.moves.length - 1] = letterOf(mark[1]);
      i += mark[0].length;
    } else if (ends) {
      branch.end = '+';
      i++;
    } else if (move) {
      const between = part.slice(branch.lastEnd, i);
      const numbered = /\d\s*\.\s*$/.test(between);
      const before = branch.moves[branch.moves.length - 1];
      const startsBlack = branch.name !== null;
      // a number in front = White moves; White twice in a row = the forced reply is left out
      const black = !numbered && (before ? !before.black : startsBlack);
      branch.moves.push({ text: (move[1] || '') + move[2], black, numbered, afterProse: /[а-яё]{3}/.test(between) });
      i += move[0].length;
      branch.lastEnd = i;
    } else {
      i++;
    }
  }
  // With no "x" the text goes on after the record, and squares named there are not its moves.
  for (const b of branches.filter((x) => !x.end)) {
    const last = b.moves.map((m) => m.numbered).lastIndexOf(true);
    const reply = b.moves[last + 1];
    b.moves.length = Math.min(b.moves.length, last + (reply && !reply.afterProse ? 2 : 1));
  }
  return branches;
}

function writeRecordBranch(b) {
  const body = b.moves.map((m, n) => {
    const next = b.moves[n + 1];
    const comma = next && !next.black ? ',' : '';
    const mark = b.marks[n] ? ' ' + b.marks[n] : '';
    return (m.black ? '(' + m.text + mark + ')' : m.text) + comma;
  }).join(' ');
  return (b.name || '') + body + (b.end || ' ...');
}

function findGameRecords(lines) {
  const latin = { 'а': 'a', 'в': 'b', 'с': 'c', 'д': 'd', 'е': 'e' };
  const text = ('\n' + lines.join('\n'))
    .replace(/[авсде](?=[1-8])/g, (ch) => latin[ch])
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^()]*[а-яё]{3}[^()]*\)/g, ' ');
  const out = [];
  for (const part of text.split(/(?:^|\s)(?=1\.\s*[a-h])/).slice(1)) {
    const [main, ...others] = readRecord(part);
    if (main.moves.length < 6 || !/\s2\.\s*[a-h]/.test(part)) {
      continue;
    }
    const side = others.filter((b) => main.marks.includes(b.name) && b.moves.length > 0);
    main.marks = main.marks.map((name) => (side.some((b) => b.name === name) ? name : undefined));
    out.push([main, ...side].map(writeRecordBranch).join(' '));
  }
  return out;
}

function findNumericSolutions(lines) {
  const out = [];
  let previous = -2; // index of the line the last solution came from
  lines.forEach((line, i) => {
    const bare = bareNumericLine(line, lines[i - 1]);
    if (bare) {
      out.push(bare);
      return;
    }
    if (/П[РP](?![а-яё])|п\/р|Лег\.|и т\.\s?д|\sили\s|https?:|Белые|[Чч][её]рные/.test(line)) {
      return;
    }
    const text = line.replace(/[–—]/g, '-').replace(/…/g, '...').replace(/\[[^\]]*\]/g, ' ')
      // a reference between the last move and "+": "2 - (Каналеяс - Гуерро - Тимонеда)+"
      .replace(/\s-\s*\([^()]*[а-яё]{3}[^()]*\)\s*(?=[+=])/g, '');
    for (const m of text.matchAll(NUMERIC_RUN)) {
      const before = text.slice(0, m.index);
      const run = m[0].trim();
      const label = before.replace(/Решение\s*:?|№\s*\d+\.?/g, '').replace(new RegExp(NUMERIC_RUN.source, 'g'), '');
      const loneExcerpt = /^\d{1,2}\s*\.{3}$/.test(run);
      if (/[\dA-Za-zА-Яа-яё%(]/.test(label) || loneExcerpt) {
        continue;
      }
      const isVariation = /^[A-DАВС]\d?\s*\(/.test(run);
      if (isVariation && out.length > 0 && i - previous <= 1) {
        out[out.length - 1] += ' ' + run;
      } else if (!isVariation) {
        out.push(run);
      } else {
        continue;
      }
      previous = i;
    }
  });
  return out;
}

const TRANSLIT = {
  'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e', 'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k',
  'л': 'l', 'м': 'm', 'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u', 'ф': 'f', 'х': 'kh', 'ц': 'ts',
  'ч': 'ch', 'ш': 'sh', 'щ': 'shch', 'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya', 'і': 'i', 'ї': 'yi', 'є': 'ye', 'ґ': 'g',
};

function translit(text) {
  return text.replace(/[а-яёіїєґ]/gi, (ch) => {
    const t = TRANSLIT[ch.toLowerCase()];
    const upper = ch !== ch.toLowerCase();
    return upper ? t.charAt(0).toUpperCase() + t.slice(1) : t;
  });
}

// File name base, latin only (Windows unzip): "Петр Шклудов, 2022г." -> "Shkludov-2022"
function fileBase(topic) {
  const m = topic.match(AUTHOR_RE);
  if (!m) {
    return translit(topic).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'planeta';
  }
  const surname = formatAuthors(m[1]).split(',')[0].trim().split(' ')[0];
  return translit(surname) + '-' + m[2];
}

// Positions whose solution the source gives only as a picture. Entered by hand
// from that picture, keyed by the position the board reader returns; the moves
// are still replayed by the rules before anything is written.
const MANUAL = {
  'W:W50,K45,K15:BK32,35,26': {
    author: 'Garcez J.',
    date: '1684.1.1', // only the year is known
    moves: ['15-38', '32x49', '50-44', '49x40', '45x18'],
    result: '2-0',
    note: 'розв’язок узято вручну зі скріншота Aurora в пості (у тексті його немає); автор J.Garcez, 1684 — відомий лише рік, у даті стоїть 1.1',
  },
};

// Author's slips in the written solution. Each was checked by hand: as written the
// move is impossible, with the correction the whole solution plays to the end.
// The corrected text is tried next to the original, never instead of it, and
// every position that uses it is flagged in the review.
const FIXES = [
  { was: 'c7(c5), b6(g1)', now: 'c7(d4), b6(g1)', note: 'в автора «c7(c5)» — названо поле шашки, яку б’ють; у файлі це взяття d8:b6:d4 (через c5). Ходи ті самі, що в автора' },
  { was: 'b4, f2, f2(d4), b4+', now: 'b4, f2(d4), b4+', note: 'в автора «f2, f2» — другий хід на f2 у цій позиції неможливий (перенесено з сусіднього розв’язку); узято один' },
  { was: 'h2(c70,', now: 'h2(c7),', note: 'в автора «h2(c70» — нуль замість дужки; узято h2(c7)' },
  { was: 'f8(a3), d4(d6), c5+', now: 'f8(a3), c3(d6), c5+', note: 'в автора «d4» — такий хід неможливий, єдина шашка йде b2-c3; узято c3' },
  { was: 'b8(ab4), c5, a7(f4)', now: 'b8(ab4), b8:d6, a7(f4)', note: 'в автора «c5» — такий хід неможливий; узято взяття дамкою b8:d6, єдине, з яким решта розв’язку програється' },
  { was: 'h8, d5(h2)', now: 'h8, d4(h2)', note: 'в автора «d5» — це світле поле; узято d4' },
  { was: 'c3, c3, c7(c3), f4(b2 A)', now: 'c3, c3, b8(c3), f4(b2 A)', note: 'в автора «c7» — такий хід неможливий; узято a7-b8, єдиний, з яким решта розв’язку програється' },
  { numeric: true, was: '7, 439 +', now: '7, 43-39 +', note: 'у джерелі «439» — цифри злиплися; прочитано як 43-39, з цим ходом розв’язок програється' },
];

module.exports = {
  fileBase, MANUAL, FIXES,
  id: 'planeta', findNumericSolutions, findGameRecords, parseDocument, readBoard, isDiagramImage, cleanText, formatAuthors, eventName, DATE_RE,
};
