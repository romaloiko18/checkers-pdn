#!/usr/bin/env node
// Telegram bot for the PDF -> .pdn pipeline. One run = one poll; GitHub Actions calls it on a schedule
// (.github/workflows/bot.yml). Nothing is kept between runs: Telegram itself remembers which messages
// were already taken, and the PDFs, zips and reports stay in the chat.
//   node tools/bot.js peek          — show what the bot sees, change nothing, send nothing
//   node tools/bot.js has           — is there a PDF waiting? (for the workflow: has=true|false)
//   node tools/bot.js run           — new PDFs from the chat: check, convert, send zip + report back
//   node tools/bot.js check <pdf>   — only the pre-check of one file
//   node tools/bot.js send <folder> — send ready .pdn files and .txt reports from outbox/<name> to the chat
// Settings come from the environment (GitHub secrets) or, on a laptop, from ~/Desktop/checkers/.env:
//   TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, ALLOWED_USER_IDS (comma separated; empty = anyone in the chat).
// Logs must stay free of file names, people's names and ids: on GitHub they are public.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const reportTools = require('./report.js');

const SCRIPTS = path.join(__dirname, '..');
const WORK_ROOT = process.env.CHECKERS_ROOT || path.join(os.homedir(), 'Desktop', 'checkers');
const ENV_FILE = process.env.CHECKERS_ENV || path.join(os.homedir(), 'Desktop', 'checkers', '.env');
const MAX_DOWNLOAD = 20 * 1024 * 1024; // Bot API getFile limit
const MAX_PAGES = 500;
const CELL_PX = 23;
const BOARD_SIZES = [8, 10];
const SOURCE = 'planeta';
const KEYS = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'ALLOWED_USER_IDS'];

function loadSettings() {
  const settings = {};
  if (fs.existsSync(ENV_FILE)) {
    for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
      if (m) {
        settings[m[1]] = m[2];
      }
    }
  }
  for (const key of KEYS) {
    if (process.env[key]) {
      settings[key] = process.env[key];
    }
  }
  return settings;
}

const settings = loadSettings();
const TOKEN = settings.TELEGRAM_BOT_TOKEN || '';
const CHAT_ID = String(settings.TELEGRAM_CHAT_ID || '');
const ALLOWED = (settings.ALLOWED_USER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const API = 'https://api.telegram.org/bot' + TOKEN + '/';

// ---------- Telegram ----------

// Network to Telegram drops now and then: try a few times before giving up.
async function request(url, options) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await fetch(url, options);
    } catch (e) {
      lastError = e;
      await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function call(method, params) {
  const res = await request(API + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params || {}),
  });
  const json = await res.json();
  if (!json.ok) {
    throw new Error(method + ': ' + json.description);
  }
  return json.result;
}

function say(text) {
  return call('sendMessage', { chat_id: CHAT_ID, text: text.slice(0, 4000) });
}

async function sendFile(file, caption) {
  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  form.append('caption', caption.slice(0, 1000));
  form.append('document', new Blob([fs.readFileSync(file)]), path.basename(file));
  const res = await request(API + 'sendDocument', { method: 'POST', body: form });
  const json = await res.json();
  if (!json.ok) {
    throw new Error('sendDocument: ' + json.description);
  }
}

async function download(fileId, dest) {
  const info = await call('getFile', { file_id: fileId });
  const res = await request('https://api.telegram.org/file/bot' + TOKEN + '/' + info.file_path);
  if (!res.ok) {
    throw new Error('download failed: ' + res.status);
  }
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

// Messages not yet taken. Telegram keeps them until confirm() is called (about a day at most).
function waiting() {
  return call('getUpdates', { timeout: 0, allowed_updates: ['message', 'channel_post'] });
}

// Tells Telegram that everything up to this update is handled, so the next run will not see it again.
function confirm(updates) {
  const next = updates[updates.length - 1].update_id + 1;
  return call('getUpdates', { offset: next, limit: 1, timeout: 0, allowed_updates: ['message', 'channel_post'] });
}

function wanted(u) {
  const m = u.message || u.channel_post;
  const inChat = m && String(m.chat.id) === CHAT_ID;
  const fromAllowed = m && (ALLOWED.length === 0 || (m.from && ALLOWED.includes(String(m.from.id))));
  const isPdf = m && m.document && /\.pdf$/i.test(m.document.file_name || '');
  return inChat && fromAllowed && isPdf ? m.document : null;
}

function safeName(name) {
  return path.basename(name).replace(/[^\p{L}\p{N}._ ()-]+/gu, '_');
}

function cleanError(e) {
  return String((e && e.message) || e).split(TOKEN).join('<token>').split('\n')[0].slice(0, 300);
}

// ---------- pre-check of a PDF ----------

// Looks at the file before anything parses it: is it a real, readable PDF of the format we know?
function checkPdf(file) {
  const data = fs.readFileSync(file);
  const result = { ok: false, pages: 0, diagrams: 0, reason: '' };
  if (data.length === 0 || data.subarray(0, 5).toString('latin1') !== '%PDF-') {
    result.reason = 'це не PDF (файл починається не з %PDF)';
    return result;
  }
  let info;
  try {
    info = execFileSync('pdfinfo', [file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    result.reason = 'PDF пошкоджений або не читається';
    return result;
  }
  const field = (name) => ((info.match(new RegExp('^' + name + ':\\s*(.*)$', 'm')) || [])[1] || '').trim();
  result.pages = Number(field('Pages')) || 0;
  if (/^yes/i.test(field('Encrypted'))) {
    result.reason = 'PDF захищений паролем';
    return result;
  }
  if (/^yes/i.test(field('JavaScript'))) {
    result.reason = 'у PDF є вбудований скрипт — такий файл не обробляю';
    return result;
  }
  if (result.pages < 1 || result.pages > MAX_PAGES) {
    result.reason = 'незвична кількість сторінок: ' + result.pages;
    return result;
  }
  let images = '';
  try {
    images = execFileSync('pdfimages', ['-list', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    result.reason = 'не вдалося прочитати картинки з PDF';
    return result;
  }
  for (const line of images.split('\n').slice(2)) {
    const cols = line.trim().split(/\s+/);
    const width = Number(cols[3]);
    const height = Number(cols[4]);
    const isBoard = width === height && BOARD_SIZES.includes(width / CELL_PX);
    if (isBoard) {
      result.diagrams++;
    }
  }
  if (result.diagrams === 0) {
    result.reason = 'не знайшов жодної діаграми у знайомому форматі — схоже, нове джерело';
    return result;
  }
  result.ok = true;
  return result;
}

// ---------- conversion and report ----------

function convert(dir) {
  const out = path.join(dir, 'output');
  execFileSync('node', [path.join(SCRIPTS, 'tools', 'batch.js'), '--source', SOURCE, '--in', path.join(dir, 'input'),
    '--out', out, '--work', path.join(dir, 'work')], { cwd: SCRIPTS, stdio: 'pipe' });
  const zip = fs.readdirSync(out).find((f) => f.endsWith('.zip'));
  if (!zip) {
    throw new Error('batch.js made no zip');
  }
  const base = zip.replace(/\.zip$/, '');
  const verify = execFileSync('node', [path.join(SCRIPTS, 'tools', 'verify.js'), path.join(out, base, 'pdn')],
    { cwd: SCRIPTS, encoding: 'utf8' }).trim().split('\n').pop();
  const report = reportTools.load(path.join(out, base, 'meta', 'report.json'));
  const counts = reportTools.totals(report);
  const unread = report.reduce((n, run) => n + run.items.filter((i) => i.unread).length, 0);
  return { zip: path.join(out, zip), report, verify, clean: /проблем 0\s*$/.test(verify) && gamesInFiles(verify) === counts.total - unread, total: counts.total - unread, unread, ok: counts.ok };
}

// "Разом: партій 280, ..." -> 280: must equal the number of positions in the report, or some were lost.
function gamesInFiles(verify) {
  const m = verify.match(/партій (\d+)/);
  return m ? Number(m[1]) : -1;
}

function rejectionKind(item, acceptedTexts) {
  const notes = item.notes.join('; ');
  if (item.status === 'notation') {
    return 'взяття можливе двома маршрутами';
  }
  if (item.unread) {
    return 'НЕ У ФАЙЛІ: дошку не прочитано, позицію внести вручну';
  }
  if (item.status === 'board') {
    return 'діаграму не вдалося прочитати впевнено';
  }
  if (item.status === 'fail') {
    return 'у пості немає розв’язку до цієї діаграми';
  }
  if (acceptedTexts.has(item.source)) {
    return 'окремого тексту розв’язку немає';
  }
  if (/немає фіналу|лише один/.test(notes)) {
    return 'розв’язок без кінця';
  }
  if (/не єдиний/.test(notes)) {
    return 'пропущений хід, який не відновити однозначно';
  }
  if (/неоднозначний/.test(notes)) {
    return 'неоднозначний хід';
  }
  if (/неможливий/.test(notes)) {
    return 'хід із тексту неможливий на цій діаграмі';
  }
  return 'інше';
}

const WARNING_KINDS = [
  [/іншого автора/, 'схоже, задача іншого автора (у файлі автор теми)'],
  [/автора взято з речення/, 'автора взято з речення — перевірити прізвище'],
  [/лише рік|без дати/, 'дата неповна (лише рік або дата поста)'],
  [/дуже короткий/, 'дуже короткий розв’язок'],
  [/кілька розв|програється і на/, 'розв’язок підходить до кількох діаграм'],
  [/ПРОЧИТАНО ІНАКШЕ/, 'запис автора прочитано інакше'],
  [/варіант/, 'частину варіантів не записано'],
  [/не уточнив хід/, 'автор не уточнив хід — узято той, з яким решта програється'],
  [/інший вид шашок/, 'у пості згадано інший вид шашок'],
  [/окремого тексту/, 'розв’язок спільний з іншою діаграмою поста'],
  [/такої шашки немає/, 'у тексті названо шашку, якої немає — узято єдиний можливий хід'],
];

function warningKind(text) {
  const found = WARNING_KINDS.find((pair) => pair[0].test(text));
  return found ? found[1] : 'інше';
}

function groupLines(groups) {
  return Object.keys(groups)
    .sort((a, b) => groups[b].length - groups[a].length)
    .map((kind) => '  • ' + kind + ' — ' + groups[kind].length + ': №' + groups[kind].join(', '));
}

// Full plain-text report for the chat: what went into the files, what did not and why, what to look at.
function buildReport(result) {
  const lines = [];
  for (const run of result.report) {
    const accepted = run.items.filter((i) => i.status === 'ok');
    const acceptedTexts = new Set(accepted.map((i) => i.source));
    const rejected = {};
    const warnings = {};
    for (const item of run.items) {
      if (item.status !== 'ok') {
        const kind = rejectionKind(item, acceptedTexts);
        rejected[kind] = (rejected[kind] || []).concat(item.k);
        continue;
      }
      for (const kind of new Set(item.review.map(warningKind))) {
        warnings[kind] = (warnings[kind] || []).concat(item.k);
      }
    }
    const flagged = accepted.filter((i) => i.review.length > 0).length;
    lines.push('Звіт: ' + path.basename(run.out));
    const unread = run.items.filter((i) => i.unread).length;
    const bare = run.items.length - accepted.length - unread;
    lines.push('Діаграм ' + run.items.length + ': з розв’язком ' + accepted.length + ', лише позиція ' + bare
      + (unread > 0 ? ', не у файлі ' + unread : '') + '.');
    if (accepted.length < run.items.length) {
      lines.push('Без ходів — ' + (run.items.length - accepted.length) + ':');
      lines.push(...groupLines(rejected));
    }
    if (flagged > 0) {
      lines.push('Варто глянути — ' + flagged + ':');
      lines.push(...groupLines(warnings));
    }
    lines.push('');
  }
  lines.push('Перевірка ходів: ' + result.verify.replace(/^Разом:\s*/, ''));
  lines.push('Номери — це номери діаграм у meta/review.html. Номер партії у файлі такий самий, якщо перед нею немає діаграм «не у файлі».');
  return lines.join('\n');
}

// Reports go to the chat as files, not as long messages (Roman, 2026-12-15). The byte order mark and
// CRLF are for Notepad on an old Windows.
function writeReport(file, text) {
  fs.writeFileSync(file, '\ufeff' + text.replace(/\r?\n/g, '\r\n') + '\r\n');
}

// ---------- modes ----------

async function run() {
  const updates = await waiting();
  const docs = updates.map(wanted).filter(Boolean);
  if (updates.length === 0) {
    console.log('nothing new');
    return;
  }
  if (docs.length === 0) {
    await confirm(updates);
    console.log('messages: ' + updates.length + ', PDFs: 0');
    return;
  }
  const dir = fs.mkdtempSync(path.join(WORK_ROOT, 'tg-'));
  fs.mkdirSync(path.join(dir, 'inbox'));
  fs.mkdirSync(path.join(dir, 'input'));
  const accepted = [];
  const refused = [];
  for (const doc of docs) {
    if (doc.file_size > MAX_DOWNLOAD) {
      refused.push('«' + doc.file_name + '» — більший за 20 МБ, бот не може його завантажити');
      continue;
    }
    const name = safeName(doc.file_name);
    await download(doc.file_id, path.join(dir, 'inbox', name));
    const check = checkPdf(path.join(dir, 'inbox', name));
    if (!check.ok) {
      refused.push('«' + doc.file_name + '» — ' + check.reason);
      continue;
    }
    fs.renameSync(path.join(dir, 'inbox', name), path.join(dir, 'input', name));
    accepted.push('«' + doc.file_name + '» (' + check.diagrams + ' діаграм)');
  }
  // Files are on disk: confirm now, so a file that breaks the conversion is not taken again every run.
  await confirm(updates);
  console.log('PDFs: ' + docs.length + ', accepted: ' + accepted.length + ', refused: ' + refused.length);
  const lines = [];
  if (accepted.length > 0) {
    lines.push('Прийняв: ' + accepted.join(', ') + '. Обробляю.');
  }
  if (refused.length > 0) {
    lines.push('Не беру: ' + refused.join('; ') + '.');
  }
  await say(lines.join('\n'));
  if (accepted.length === 0) {
    return;
  }
  let stage = 'конвертація';
  try {
    const result = convert(dir);
    console.log('positions: ' + result.total + ', with solution: ' + result.ok + ', verify clean: ' + result.clean);
    if (!result.clean || result.total === 0) {
      const why = result.total === 0 ?'жодної позиції не розпізнано' : 'перевірка не пройшла: у звіті позицій ' + result.total + ', у файлах — ' + result.verify;
      await say('Не вийшло: ' + why + '. Файли не надсилаю.');
      process.exitCode = 1;
      return;
    }
    stage = 'відправка';
    await sendFile(result.zip, 'Готово: ' + result.total + ' позицій у файлах, з розв’язком ' + result.ok + '.'
      + (result.unread > 0 ? ' Не прочитано дощок: ' + result.unread + ' — номери у звіті.' : ''));
    const reportFile = result.zip.replace(/\.zip$/i, '') + '-report.txt';
    writeReport(reportFile, buildReport(result));
    await sendFile(reportFile, 'Звіт');
  } catch (e) {
    console.error('failed at stage: ' + (stage === 'конвертація' ? 'convert' : 'send'));
    process.exitCode = 1;
    await say('Не вийшло, етап «' + stage + '»: ' + cleanError(e));
  }
}

// For the workflow: heavy setup (poppler) is needed only when a PDF is waiting.
async function has() {
  const updates = await waiting();
  const pdfs = updates.map(wanted).filter(Boolean).length;
  if (updates.length > 0 && pdfs === 0) {
    await confirm(updates);
  }
  console.log('PDFs waiting: ' + pdfs);
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'has=' + (pdfs > 0) + '\n');
  }
}

// Ready files from a folder of the repository (outbox/<name>), sent like a processed PDF: one zip
// (pdn/ + meta/ with the .html) and one .txt report next to it. Used for one-off deliveries such as
// tools/missing.js output; started by hand (workflow input).
async function send(folder) {
  const dir = path.resolve(SCRIPTS, folder);
  const insideOutbox = dir.startsWith(path.join(SCRIPTS, 'outbox') + path.sep);
  if (!insideOutbox || !fs.existsSync(dir)) {
    throw new Error('send: folder must exist inside outbox/');
  }
  const names = fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const files = names.filter((f) => /\.pdn$/i.test(f));
  const pages = names.filter((f) => /\.html$/i.test(f));
  const texts = names.filter((f) => /\.txt$/i.test(f));
  if (files.length === 0) {
    throw new Error('send: no .pdn in the folder');
  }
  const name = path.basename(dir);
  const base = /^missing-/.test(name) ? 'Shkludov-' + name : name;
  const out = fs.mkdtempSync(path.join(WORK_ROOT, 'send-'));
  fs.mkdirSync(path.join(out, base, 'pdn'), { recursive: true });
  let games = 0;
  for (const f of files) {
    games += (fs.readFileSync(path.join(dir, f), 'latin1').match(/^\[White /gm) || []).length;
    fs.copyFileSync(path.join(dir, f), path.join(out, base, 'pdn', f));
  }
  if (pages.length > 0) {
    fs.mkdirSync(path.join(out, base, 'meta'));
  }
  for (const f of pages) {
    fs.copyFileSync(path.join(dir, f), path.join(out, base, 'meta', f));
  }
  execFileSync('zip', ['-q', '-r', base + '.zip', base], { cwd: out });
  await sendFile(path.join(out, base + '.zip'), 'Готово: файлів .pdn ' + files.length + ', партій ' + games + '. Звіт із картинками — у папці meta.');
  if (texts.length > 0) {
    const parts = texts.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\ufeff/, '').trim());
    const reportFile = path.join(out, base + '-report.txt');
    writeReport(reportFile, parts.join('\n\n----------\n\n'));
    await sendFile(reportFile, 'Звіт');
  }
  console.log('sent zip: 1, .pdn inside: ' + files.length + ', reports: ' + (texts.length > 0 ? 1 : 0));
}

// Laptop only: prints names and ids, never run it on GitHub.
async function peek() {
  const me = await call('getMe');
  console.log('bot: @' + me.username + ' | sees all group messages: ' + me.can_read_all_group_messages);
  const updates = await waiting();
  console.log('updates waiting: ' + updates.length + ' | chat: ' + CHAT_ID + ' | allowed: ' + (ALLOWED.join(',') || 'anyone'));
  for (const u of updates) {
    const m = u.message || u.channel_post || {};
    const from = m.from ? m.from.id + ' ' + (m.from.first_name || '') : '-';
    const what = m.document ? m.document.file_name + ' (' + m.document.file_size + ' B)' : (m.text ? 'text' : 'other');
    console.log(u.update_id + ' | chat ' + (m.chat ? m.chat.id : '-') + ' | from ' + from + ' | ' + what + (wanted(u) ? '  <- PDF to process' : ''));
  }
}

async function main() {
  const mode = process.argv[2];
  const arg = process.argv[3];
  if (mode === 'check' && arg) {
    console.log(JSON.stringify(checkPdf(arg)));
    return;
  }
  if (!TOKEN || !CHAT_ID) {
    // Not an error: the schedule may start before the secrets are added.
    console.log('TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are not set — nothing to do');
    return;
  }
  if (mode === 'peek' && !process.env.GITHUB_ACTIONS) {
    await peek();
  } else if (mode === 'has') {
    await has();
  } else if (mode === 'run') {
    await run();
  } else if (mode === 'send' && arg) {
    await send(arg);
  } else {
    console.log('usage: node tools/bot.js peek | has | run | check <pdf> | send <outbox folder>');
  }
}

module.exports = { buildReport, checkPdf, writeReport };

if (require.main === module) {
  main().catch((e) => {
    console.error(cleanError(e));
    process.exit(1);
  });
}
