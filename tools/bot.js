#!/usr/bin/env node
// Telegram bot for the PDF -> .pdn pipeline. One run = one poll (launchd calls it on a schedule).
//   node tools/bot.js peek   — show what the bot sees, change nothing, send nothing
//   node tools/bot.js run    — download new PDFs from the chat, convert, send the zip back
// Settings live outside the repo: ~/Desktop/checkers/.env (or CHECKERS_ENV).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(os.homedir(), 'Desktop', 'checkers');
const ENV_FILE = process.env.CHECKERS_ENV || path.join(ROOT, '.env');
const STATE_FILE = path.join(ROOT, '.bot-state.json');
const LOCK_DIR = path.join(ROOT, '.bot-lock');
const MAX_DOWNLOAD = 20 * 1024 * 1024; // Bot API getFile limit
const SOURCE = 'planeta';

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

const env = loadEnv(ENV_FILE);
const TOKEN = env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = String(env.TELEGRAM_CHAT_ID || '');
const ALLOWED = (env.ALLOWED_USER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const API = 'https://api.telegram.org/bot' + TOKEN + '/';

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
  return call('sendMessage', { chat_id: CHAT_ID, text });
}

async function sendFile(file, caption) {
  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  form.append('caption', caption);
  form.append('document', new Blob([fs.readFileSync(file)]), path.basename(file));
  const res = await fetch(API + 'sendDocument', { method: 'POST', body: form });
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

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (e) {
    return { offset: 0 };
  }
}

function safeName(name) {
  return path.basename(name).replace(/[^\p{L}\p{N}._ ()-]+/gu, '_');
}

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

function convert(dir) {
  const scripts = path.join(__dirname, '..');
  const out = path.join(dir, 'output');
  execFileSync('node', [path.join(scripts, 'tools', 'batch.js'), '--source', SOURCE, '--in', path.join(dir, 'input'),
    '--out', out, '--work', path.join(dir, 'work')], { cwd: scripts, stdio: 'pipe' });
  const zip = fs.readdirSync(out).find((f) => f.endsWith('.zip'));
  if (!zip) {
    throw new Error('batch.js made no zip');
  }
  const base = zip.replace(/\.zip$/, '');
  const verify = execFileSync('node', [path.join(scripts, 'tools', 'verify.js'), path.join(out, base, 'pdn')],
    { cwd: scripts, encoding: 'utf8' }).trim().split('\n').pop();
  const report = JSON.parse(fs.readFileSync(path.join(out, base, 'meta', 'report.json'), 'utf8')).report;
  let total = 0;
  let ok = 0;
  for (const run of report) {
    for (const item of run.items) {
      total++;
      if (item.status === 'ok') {
        ok++;
      }
    }
  }
  return { zip: path.join(out, zip), verify, total, ok };
}

async function run() {
  const state = readState();
  const updates = await call('getUpdates', { offset: state.offset, timeout: 0, allowed_updates: ['message', 'channel_post'] });
  if (updates.length === 0) {
    return;
  }
  const docs = updates.map(wanted).filter(Boolean);
  const nextOffset = updates[updates.length - 1].update_id + 1;
  if (docs.length === 0) {
    fs.writeFileSync(STATE_FILE, JSON.stringify({ offset: nextOffset }));
    return;
  }
  const now = new Date();
  const stamp = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace(/[T:]/g, '-'); // local time
  const dir = path.join(ROOT, 'tg-' + stamp);
  fs.mkdirSync(path.join(dir, 'input'), { recursive: true });
  const saved = [];
  for (const doc of docs) {
    if (doc.file_size > MAX_DOWNLOAD) {
      await say('Файл «' + doc.file_name + '» більший за 20 МБ — бот не може його завантажити. Роман обробить вручну.');
      continue;
    }
    await download(doc.file_id, path.join(dir, 'input', safeName(doc.file_name)));
    saved.push(doc.file_name);
  }
  // Files are on disk: move the offset now so a failed conversion is not re-downloaded forever.
  fs.writeFileSync(STATE_FILE, JSON.stringify({ offset: nextOffset }));
  if (saved.length === 0) {
    return;
  }
  await say('Прийняв: ' + saved.join(', ') + '. Обробляю.');
  try {
    const r = convert(dir);
    const clean = /проблем 0\s*$/.test(r.verify);
    if (!clean || r.ok === 0) {
      await say('Не вийшло: ' + (r.ok === 0 ? 'жодної позиції не розпізнано (схоже, новий формат)' : 'перевірка знайшла помилки') + '. Роман подивиться.');
      return;
    }
    await sendFile(r.zip, 'Готово: ' + r.ok + ' позицій з ' + r.total + '. Решта — у звіті meta/review.html з причинами.');
  } catch (e) {
    console.error(e);
    await say('Не вийшло обробити файл. Роман подивиться.');
  }
}

async function peek() {
  const me = await call('getMe');
  console.log('bot: @' + me.username + ' | sees all group messages: ' + me.can_read_all_group_messages);
  const updates = await call('getUpdates', { offset: readState().offset, timeout: 0, allowed_updates: ['message', 'channel_post'] });
  console.log('updates waiting: ' + updates.length + ' | expected chat: ' + CHAT_ID);
  for (const u of updates) {
    console.log(describe(u) + (wanted(u) ? '  <- PDF to process' : ''));
  }
}

async function main() {
  const mode = process.argv[2];
  if (mode === 'peek') {
    await peek();
    return;
  }
  if (mode !== 'run') {
    console.log('usage: node tools/bot.js peek|run');
    return;
  }
  try {
    fs.mkdirSync(LOCK_DIR);
  } catch (e) {
    console.log('another run is in progress');
    return;
  }
  try {
    await run();
  } finally {
    fs.rmdirSync(LOCK_DIR);
  }
}

main().catch((e) => {
  console.error(String(e.message || e).split(TOKEN).join('<token>'));
  process.exit(1);
});
