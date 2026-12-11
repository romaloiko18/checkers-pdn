#!/usr/bin/env node
// Telegram bot for the PDF -> .pdn pipeline. One run = one poll (launchd calls it on a schedule).
//   node tools/bot.js peek           — show what the bot sees, change nothing, send nothing
//   node tools/bot.js run            — new PDFs from the chat: check, convert, send the zip back, then draft review
//   node tools/bot.js check <pdf>    — only the pre-check of one file
//   node tools/bot.js review <dir>   — only the Claude draft step for an already processed batch folder
// Secrets live outside the repo: ~/Desktop/checkers/.env (or CHECKERS_ENV).
// Non-secret settings: ~/Desktop/checkers/bot-config.json { "ownerId": "...", "allowedUserIds": ["..."] }.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const reportTools = require('./report.js');

const ROOT = path.join(os.homedir(), 'Desktop', 'checkers');
const SCRIPTS = path.join(__dirname, '..');
const ENV_FILE = process.env.CHECKERS_ENV || path.join(ROOT, '.env');
const CONFIG_FILE = path.join(ROOT, 'bot-config.json');
const STATE_FILE = path.join(ROOT, '.bot-state.json');
const LOCK_DIR = path.join(ROOT, '.bot-lock');
const MAX_DOWNLOAD = 20 * 1024 * 1024; // Bot API getFile limit
const MAX_PAGES = 500;
const CELL_PX = 23;
const BOARD_SIZES = [8, 10];
const STALE_LOCK_MS = 2 * 60 * 60 * 1000;
const REVIEW_TIMEOUT_MS = 40 * 60 * 1000;
const SOURCE = 'planeta';
const YES_RE = /^\s*(ок|ok|так|да|\+)\s*[.!]*\s*$/i;
const NO_RE = /^\s*(ні|нет|no|-)\s*[.!]*\s*$/i;

if (process.env.CHECKERS_BOT_DISABLED) {
  console.log('bot is disabled in this environment');
  process.exit(0);
}

function loadEnv(file) {
  const env = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m) {
      env[m[1]] = m[2];
    }
  }
  return env;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

const env = loadEnv(ENV_FILE);
const config = readJson(CONFIG_FILE, {});
const TOKEN = env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = String(env.TELEGRAM_CHAT_ID || '');
const envAllowed = (env.ALLOWED_USER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const ALLOWED = envAllowed.length > 0 ? envAllowed : (config.allowedUserIds || []).map(String);
const OWNER_ID = String(env.OWNER_USER_ID || config.ownerId || '');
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

function say(chatId, text) {
  return call('sendMessage', { chat_id: chatId, text: text.slice(0, 4000) });
}

async function sendFile(chatId, file, caption) {
  const form = new FormData();
  form.append('chat_id', chatId);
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

// ---------- state ----------

function readState() {
  const state = readJson(STATE_FILE, {});
  return { offset: state.offset || 0, seen: state.seen || {}, pending: state.pending || [] };
}

function writeState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1));
}

function safeName(name) {
  return path.basename(name).replace(/[^\p{L}\p{N}._ ()-]+/gu, '_');
}

function localStamp() {
  const now = new Date();
  return new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace(/[T:]/g, '-');
}

// ---------- pre-check of a PDF ----------

// Looks at the file before anything parses it: is it a real, readable PDF of the format we know?
function checkPdf(file, seen) {
  const data = fs.readFileSync(file);
  const hash = crypto.createHash('sha256').update(data).digest('hex');
  const result = { ok: false, hash, pages: 0, diagrams: 0, reason: '' };
  if (data.length === 0 || data.subarray(0, 5).toString('latin1') !== '%PDF-') {
    result.reason = 'це не PDF (файл починається не з %PDF)';
    return result;
  }
  if (seen && seen[hash]) {
    result.reason = 'цей самий файл уже оброблено ' + seen[hash];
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

// ---------- conversion ----------

function convert(scripts, dir, outName) {
  const out = path.join(dir, outName);
  execFileSync('node', [path.join(scripts, 'tools', 'batch.js'), '--source', SOURCE, '--in', path.join(dir, 'input'),
    '--out', out, '--work', path.join(dir, 'work')], { cwd: scripts, stdio: 'pipe' });
  const zip = fs.readdirSync(out).find((f) => f.endsWith('.zip'));
  if (!zip) {
    throw new Error('batch.js made no zip');
  }
  const base = zip.replace(/\.zip$/, '');
  const verify = execFileSync('node', [path.join(scripts, 'tools', 'verify.js'), path.join(out, base, 'pdn')],
    { cwd: scripts, encoding: 'utf8' }).trim().split('\n').pop();
  const reportFile = path.join(out, base, 'meta', 'report.json');
  const counts = reportTools.totals(reportTools.load(reportFile));
  return { zip: path.join(out, zip), reportFile, clean: /проблем 0\s*$/.test(verify), total: counts.total, ok: counts.ok };
}

// ---------- Claude draft step ----------

function claudeBinary() {
  const candidates = [process.env.CLAUDE_BIN, path.join(os.homedir(), '.local', 'bin', 'claude'), '/opt/homebrew/bin/claude'];
  return candidates.find((c) => c && fs.existsSync(c));
}

// Claude works on a separate copy of the code (git worktree on its own branch), never on the live parser.
// Returns { improved, zip, ok, total, gained, branch, summary } or { improved: false, why }.
function draftReview(dir, first) {
  const bin = claudeBinary();
  if (!bin) {
    return { improved: false, why: 'claude CLI not found' };
  }
  const stamp = path.basename(dir);
  const branch = 'draft/' + stamp;
  const draft = path.join(dir, 'draft');
  if (!fs.existsSync(draft)) {
    execFileSync('git', ['worktree', 'add', '-q', '-b', branch, draft, 'HEAD'], { cwd: SCRIPTS, stdio: 'pipe' });
  }
  const prompt = fs.readFileSync(path.join(SCRIPTS, 'tools', 'review-prompt.md'), 'utf8')
    .split('{{DIR}}').join(dir).split('{{REPORT}}').join(first.reportFile);
  const allowed = ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash(node tools/report.js:*)', 'Bash(node tools/batch.js:*)',
    'Bash(node tools/verify.js:*)', 'Bash(node tools/audit.js:*)', 'Bash(node rules.test.js:*)'];
  try {
    const log = execFileSync(bin, ['-p', prompt, '--add-dir', dir, '--permission-mode', 'acceptEdits', '--allowedTools', ...allowed], {
      cwd: draft, encoding: 'utf8', timeout: REVIEW_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
      env: Object.assign({}, process.env, { CHECKERS_BOT_DISABLED: '1' }),
    });
    fs.writeFileSync(path.join(dir, 'draft-claude.log'), log);
  } catch (e) {
    fs.writeFileSync(path.join(dir, 'draft-claude.log'), String(e.stdout || '') + '\n' + String(e.stderr || e.message));
    return { improved: false, why: 'Claude step failed or timed out' };
  }
  // Do not trust the draft's own word: rebuild and check here.
  try {
    execFileSync('node', ['rules.test.js'], { cwd: draft, stdio: 'pipe' });
  } catch (e) {
    return { improved: false, why: 'tests fail on the draft' };
  }
  const second = convert(draft, dir, 'output-draft');
  const diff = reportTools.compare(reportTools.load(first.reportFile), reportTools.load(second.reportFile));
  if (!second.clean) {
    return { improved: false, why: 'verify found problems in the draft' };
  }
  if (diff.lost.length > 0) {
    return { improved: false, why: 'draft loses positions: ' + diff.lost.map((x) => x.id).join(', ') };
  }
  if (diff.gained.length === 0 && diff.changed.length === 0) {
    return { improved: false, why: 'nothing gained' };
  }
  execFileSync('git', ['add', '-A'], { cwd: draft, stdio: 'pipe' });
  execFileSync('git', ['commit', '-q', '-m', 'Draft: parser changes for ' + stamp], { cwd: draft, stdio: 'pipe' });
  let summary = '';
  try {
    summary = fs.readFileSync(path.join(dir, 'draft-summary.md'), 'utf8');
  } catch (e) {
    summary = '';
  }
  return { improved: true, zip: second.zip, ok: second.ok, total: second.total, branch, summary,
    gained: diff.gained.map((x) => x.id), changed: diff.changed.map((x) => x.id) };
}

async function reviewAndReport(dir, first, state) {
  const draft = draftReview(dir, first);
  if (!OWNER_ID) {
    console.log('draft: ' + JSON.stringify(draft).slice(0, 500) + ' (no ownerId — nothing sent)');
    return;
  }
  try {
    if (!draft.improved) {
      await say(OWNER_ID, 'Чернетка для ' + path.basename(dir) + ': покращити не вдалося (' + draft.why + '). У групі лишився перший результат: ' + first.ok + ' з ' + first.total + '.');
      return;
    }
    const lines = ['Чернетка для ' + path.basename(dir) + ': ' + draft.ok + ' з ' + draft.total + ' (було ' + first.ok + ').'];
    if (draft.gained.length > 0) {
      lines.push('Додано: ' + draft.gained.join(', ') + '.');
    }
    if (draft.changed.length > 0) {
      lines.push('Змінено: ' + draft.changed.join(', ') + '.');
    }
    lines.push('Напиши «ок» — надішлю в групу і прийму зміни парсера. «ні» — відкину.');
    await sendFile(OWNER_ID, draft.zip, lines.join('\n'));
    if (draft.summary) {
      await say(OWNER_ID, draft.summary);
    }
    state.pending.push({ dir, zip: draft.zip, branch: draft.branch, ok: draft.ok, total: draft.total, before: first.ok });
    writeState(state);
  } catch (e) {
    console.error('could not reach the owner privately: ' + e.message);
    await say(CHAT_ID, 'Є покращена чернетка, але я не можу написати Роману в особисті — Романе, напиши мені /start.');
  }
}

// Owner's private "ок" / "ні" to the oldest waiting draft.
async function handleOwnerReply(text, state) {
  const item = state.pending[0];
  const isYes = YES_RE.test(text);
  const isNo = NO_RE.test(text);
  if (!item || (!isYes && !isNo)) {
    return;
  }
  state.pending.shift();
  writeState(state);
  if (isNo) {
    await say(OWNER_ID, 'Відкинув. Гілка ' + item.branch + ' лишилась, якщо захочеш глянути.');
    return;
  }
  await sendFile(CHAT_ID, item.zip, 'Оновлений результат: ' + item.ok + ' позицій з ' + item.total + ' (було ' + item.before + ').');
  let merged = true;
  try {
    execFileSync('git', ['merge', '-q', '--ff-only', item.branch], { cwd: SCRIPTS, stdio: 'pipe' });
  } catch (e) {
    merged = false;
  }
  await say(OWNER_ID, 'Надіслав у групу. ' + (merged
    ? 'Зміни парсера прийнято локально (без push).'
    : 'Зміни парсера автоматично не злились — гілка ' + item.branch + ', злий вручну.'));
}

// ---------- main poll ----------

function describe(u) {
  const m = u.message || u.channel_post || {};
  const from = m.from ? m.from.id + ' ' + (m.from.first_name || '') : '-';
  const doc = m.document ? m.document.file_name + ' (' + m.document.file_size + ' B)' : (m.text ? 'text' : 'other');
  return u.update_id + ' | chat ' + (m.chat ? m.chat.id + ' ' + m.chat.type : '-') + ' | from ' + from + ' | ' + doc;
}

function wanted(u) {
  const m = u.message || u.channel_post;
  const inChat = m && String(m.chat.id) === CHAT_ID;
  const fromAllowed = m && (ALLOWED.length === 0 || (m.from && ALLOWED.includes(String(m.from.id))));
  const isPdf = m && m.document && /\.pdf$/i.test(m.document.file_name || '');
  return inChat && fromAllowed && isPdf ? m.document : null;
}

function ownerText(u) {
  const m = u.message;
  const isOwnerPrivate = m && OWNER_ID && m.chat.type === 'private' && String(m.from.id) === OWNER_ID;
  return isOwnerPrivate && m.text ? m.text : null;
}

async function run() {
  const state = readState();
  const updates = await call('getUpdates', { offset: state.offset, timeout: 0, allowed_updates: ['message', 'channel_post'] });
  if (updates.length === 0) {
    return;
  }
  state.offset = updates[updates.length - 1].update_id + 1;
  for (const u of updates) {
    const text = ownerText(u);
    if (text) {
      await handleOwnerReply(text, state);
    }
  }
  const docs = updates.map(wanted).filter(Boolean);
  if (docs.length === 0) {
    writeState(state);
    return;
  }
  const dir = path.join(ROOT, 'tg-' + localStamp());
  const inbox = path.join(dir, 'inbox');
  fs.mkdirSync(inbox, { recursive: true });
  fs.mkdirSync(path.join(dir, 'input'), { recursive: true });
  const accepted = [];
  const refused = [];
  for (const doc of docs) {
    if (doc.file_size > MAX_DOWNLOAD) {
      refused.push('«' + doc.file_name + '» — більший за 20 МБ, бот не може його завантажити');
      continue;
    }
    const name = safeName(doc.file_name);
    await download(doc.file_id, path.join(inbox, name));
    const check = checkPdf(path.join(inbox, name), state.seen);
    if (!check.ok) {
      refused.push('«' + doc.file_name + '» — ' + check.reason);
      continue;
    }
    fs.renameSync(path.join(inbox, name), path.join(dir, 'input', name));
    state.seen[check.hash] = new Date().toISOString().slice(0, 10);
    accepted.push('«' + doc.file_name + '» (' + check.diagrams + ' діаграм)');
  }
  // Files are on disk: save the offset now so a failed conversion is not re-downloaded forever.
  writeState(state);
  const lines = [];
  if (accepted.length > 0) {
    lines.push('Прийняв: ' + accepted.join(', ') + '. Обробляю.');
  }
  if (refused.length > 0) {
    lines.push('Не беру: ' + refused.join('; ') + '. Роман подивиться.');
  }
  await say(CHAT_ID, lines.join('\n'));
  if (accepted.length === 0) {
    return;
  }
  let first;
  try {
    first = convert(SCRIPTS, dir, 'output');
    if (!first.clean || first.ok === 0) {
      await say(CHAT_ID, 'Не вийшло: ' + (first.ok === 0 ? 'жодної позиції не розпізнано' : 'перевірка знайшла помилки') + '. Роман подивиться.');
      return;
    }
    await sendFile(CHAT_ID, first.zip, 'Готово: ' + first.ok + ' позицій з ' + first.total + '. Решта — у звіті meta/review.html з причинами.');
  } catch (e) {
    console.error(e);
    await say(CHAT_ID, 'Не вийшло обробити файл. Роман подивиться.');
    return;
  }
  if (first.ok < first.total) {
    await reviewAndReport(dir, first, state);
  }
}

async function peek() {
  const me = await call('getMe');
  console.log('bot: @' + me.username + ' | sees all group messages: ' + me.can_read_all_group_messages);
  const state = readState();
  const updates = await call('getUpdates', { offset: state.offset, timeout: 0, allowed_updates: ['message', 'channel_post'] });
  console.log('updates waiting: ' + updates.length + ' | chat: ' + CHAT_ID + ' | owner: ' + (OWNER_ID || '-') + ' | allowed: ' + (ALLOWED.join(',') || 'anyone') + ' | drafts waiting: ' + state.pending.length);
  for (const u of updates) {
    console.log(describe(u) + (wanted(u) ? '  <- PDF to process' : ''));
  }
}

function takeLock() {
  try {
    const age = Date.now() - fs.statSync(LOCK_DIR).mtimeMs;
    if (age > STALE_LOCK_MS) {
      fs.rmdirSync(LOCK_DIR);
    }
  } catch (e) {
    // no lock yet
  }
  try {
    fs.mkdirSync(LOCK_DIR);
    return true;
  } catch (e) {
    return false;
  }
}

async function main() {
  const mode = process.argv[2];
  const arg = process.argv[3];
  if (mode === 'peek') {
    await peek();
    return;
  }
  if (mode === 'check' && arg) {
    console.log(JSON.stringify(checkPdf(arg, readState().seen)));
    return;
  }
  const isReview = mode === 'review' && arg;
  if (mode !== 'run' && !isReview) {
    console.log('usage: node tools/bot.js peek | run | check <pdf> | review <batch folder>');
    return;
  }
  if (!takeLock()) {
    console.log('another run is in progress');
    return;
  }
  try {
    if (isReview) {
      const dir = path.resolve(arg);
      const first = convert(SCRIPTS, dir, 'output');
      await reviewAndReport(dir, first, readState());
    } else {
      await run();
    }
  } finally {
    fs.rmdirSync(LOCK_DIR);
  }
}

main().catch((e) => {
  console.error(String(e.message || e).split(TOKEN).join('<token>'));
  process.exit(1);
});
