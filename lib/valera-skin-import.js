/**
 * Импорт пакетов скинов: чанкованная загрузка файлов, ZIP, Telegram Bot API,
 * асинхронная конвертация (Python/Pillow + Playwright для TGS/WebM) и публикация пакета.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { BUILTIN_PACK_ID, SKIN_PACKS_DIRNAME, makePackId, listSkinPacks, skinNameFromFile, autoAssignPackReactions } from './valera-skins.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const TOOLS = path.join(repoRoot, 'runtime', 'skin-tools');
const ALLOWED_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.apng', '.tgs', '.webm']);
const MOTION_EXTS = new Set(['.tgs', '.webm']);
const MAX_FILES = 200;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 250 * 1024 * 1024;
const MAX_BASE64_CHARS = 6 * 1024 * 1024; // ~4.5 МБ сырых данных на запрос (тело DSH до 10 МБ)

export class SkinImportError extends Error {
  constructor(reason, message) { super(message); this.reason = reason; }
}

function firstExisting(list) {
  for (const p of list) { if (!p) continue; try { if (fs.existsSync(p)) return p; } catch {} }
  return '';
}
function pathDirs() {
  return String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
}
export function resolvePython(explicit) {
  const venv = path.join(repoRoot, 'engine', 'voice', '.venv', 'Scripts', 'python.exe');
  const venvUnix = path.join(repoRoot, 'engine', 'voice', '.venv', 'bin', 'python');
  const dshPython = path.join(os.homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe');
  return firstExisting([explicit, process.env.VALERA_SKIN_PYTHON, venv, venvUnix, dshPython,
    ...pathDirs().map((d) => path.join(d, 'python.exe')), ...pathDirs().map((d) => path.join(d, 'python'))]) || 'python';
}
export function resolveNode(explicit) {
  const explicitPath = firstExisting([explicit, process.env.VALERA_SKIN_NODE,
    ...pathDirs().map((d) => path.join(d, 'node.exe')), ...pathDirs().map((d) => path.join(d, 'node'))]);
  if (explicitPath) return explicitPath;
  // DSH desktop: process.execPath — это Electron; запускаем как Node.
  return process.execPath;
}
function nodeEnv(nodeExe) {
  return nodeExe === process.execPath && process.versions && process.versions.electron
    ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env;
}

function runJson(exe, args, opts = {}) {
  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    let child;
    const childEnv = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', ...(opts.env || {}) };
    try { child = spawn(exe, args, { windowsHide: true, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { reject(e); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error('превышено время ожидания конвертера')); }, opts.timeoutMs || 180000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); if (out.length > 2 * 1024 * 1024) out = out.slice(-1024 * 1024); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); if (err.length > 20000) err = err.slice(-10000); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      let parsed = null;
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try { const v = JSON.parse(lines[i]); if (v && typeof v === 'object') { parsed = v; break; } } catch {}
      }
      if (parsed && parsed.ok === false) { reject(new Error(String(parsed.error || 'ошибка конвертера').slice(0, 300))); return; }
      if (code !== 0 || !parsed) { reject(new Error(('код ' + code + ': ' + (err || out)).trim().slice(0, 300))); return; }
      resolve(parsed);
    });
  });
}

function sanitizeSegment(seg) {
  const s = String(seg || '').replace(/[^\p{L}\p{N}._() -]+/gu, '_').replace(/^[ .]+|[ .]+$/g, '');
  return s && s !== '.' && s !== '..' ? s.slice(0, 120) : '';
}
function safeUploadName(name) {
  const norm = String(name || '').replace(/\\/g, '/');
  const parts = norm.split('/').filter((x) => x && x !== '.');
  if (parts.length === 0 || parts.some((x) => x === '..' || /^[A-Za-z]:/.test(x))) return '';
  const segs = parts.map(sanitizeSegment).filter(Boolean);
  if (segs.length === 0) return '';
  const base = segs[segs.length - 1];
  const prefix = segs.slice(-3, -1).join('__');
  return (prefix ? prefix + '__' : '') + base;
}
function extOf(name) { return path.extname(String(name || '')).toLowerCase(); }
function kindOf(name) {
  const ext = extOf(name);
  if (!ALLOWED_EXTS.has(ext)) return '';
  if (ext === '.tgs') return 'tgs';
  if (ext === '.webm') return 'webm';
  return 'raster';
}
function walkFiles(dir, base = dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, base, out);
    else if (e.isFile()) out.push({ abs: p, name: path.relative(base, p), original: e.name });
  }
  return out;
}
function shortError(e) { return String(e && e.message || e).replace(/\s+/g, ' ').slice(0, 160); }
function normalizeUploadTitle(title) {
  const t = String(title || '').replace(/\.[A-Za-z0-9]+$/, '').replace(/[_\s]+/g, ' ').trim();
  return (t || 'Мой пакет скинов').slice(0, 80);
}

/**
 * @param {{userRoot: string, log?: any, pythonPath?: string, nodePath?: string, telegramApiBase?: string}} options
 */
export function extractTelegramSetName(link) {
  const s = String(link || '').trim();
  if (!s) return '';
  const m = s.match(/(?:t\.me|telegram\.me|telegram\.dog)\/addstickers\/([A-Za-z0-9_]+)/i) || s.match(/tg:\/\/addstickers\?set=([A-Za-z0-9_]+)/i);
  if (m) return m[1];
  if (/^[A-Za-z][A-Za-z0-9_]{2,63}$/.test(s)) return s;
  return '';
}

export function createSkinImporter(options) {
  const userRoot = options.userRoot;
  const log = options.log || { info() {}, warn() {}, error() {} };
  const packsDir = path.join(userRoot, SKIN_PACKS_DIRNAME);
  const importsDir = path.join(userRoot, 'skin-imports');
  fs.mkdirSync(packsDir, { recursive: true });
  fs.mkdirSync(importsDir, { recursive: true });
  const python = resolvePython(options.pythonPath);
  const nodeExe = resolveNode(options.nodePath);
  const apiBase = String(options.telegramApiBase || process.env.VALERA_TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
  const jobs = new Map();

  function view(job) {
    return {
      id: job.id, state: job.state, source: job.source,
      progress: { done: job.done, total: job.total },
      message: job.message || '', warnings: (job.warnings || []).slice(0, 12),
      packId: job.packId || null
    };
  }
  function touch(job) { job.updatedAt = Date.now(); }
  function fail(job, message) {
    job.state = 'error'; job.message = String(message || 'ошибка импорта').slice(0, 500); touch(job);
    log.warn?.('[valera-skins] import ' + job.id + ' failed: ' + job.message);
    try { fs.rmSync(job.dir, { recursive: true, force: true }); } catch {}
  }
  function newJob(source) {
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    const dir = path.join(importsDir, id);
    const rawDir = path.join(dir, 'raw');
    fs.mkdirSync(rawDir, { recursive: true });
    const job = { id, source, state: 'uploading', dir, rawDir, files: new Map(), totalBytes: 0, done: 0, total: 0,
      warnings: [], message: '', packId: null, createdAt: Date.now(), updatedAt: Date.now(), title: '' };
    jobs.set(id, job);
    return job;
  }
  function getJob(id) {
    const job = jobs.get(String(id || ''));
    if (!job) throw new SkinImportError('import-not-found', 'Импорт не найден (возможно, плагин перезапускался)');
    return job;
  }

  function createUploadImport(title) {
    const job = newJob('upload');
    job.title = normalizeUploadTitle(title);
    job.state = 'uploading';
    job.message = 'Загрузка файлов…';
    return view(job);
  }

  function receiveUploadFile(id, payload) {
    const job = getJob(id);
    if (job.state !== 'uploading') throw new SkinImportError('bad-state', 'Импорт уже не принимает файлы');
    const data = payload && typeof payload === 'object' ? payload : {};
    const stored = safeUploadName(data.name);
    if (!stored) throw new SkinImportError('bad-name', 'Недопустимое имя файла');
    const offset = Number(data.offset);
    if (!Number.isFinite(offset) || offset < 0 || Math.floor(offset) !== offset) throw new SkinImportError('bad-offset', 'Недопустимое смещение');
    const b64 = typeof data.base64 === 'string' ? data.base64 : '';
    if (!b64 || b64.length > MAX_BASE64_CHARS) throw new SkinImportError('bad-data', 'Пустой или слишком большой фрагмент');
    const buf = Buffer.from(b64, 'base64');
    if (buf.length === 0 || buf.toString('base64') !== b64) throw new SkinImportError('bad-data', 'Повреждённые данные base64');
    const target = path.join(job.rawDir, stored);
    const rel = path.relative(job.rawDir, target);
    if (rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) throw new SkinImportError('bad-name', 'Недопустимое имя файла');
    let rec = job.files.get(stored);
    if (offset === 0) {
      if (!rec) { rec = { name: stored, original: stored, size: 0 }; job.files.set(stored, rec); }
      fs.writeFileSync(target, Buffer.alloc(0));
      rec.size = 0;
    } else if (!rec) throw new SkinImportError('bad-offset', 'Файл не был начат с нулевого смещения');
    const fd = fs.openSync(target, 'r+');
    try { fs.writeSync(fd, buf, 0, buf.length, offset); } finally { fs.closeSync(fd); }
    rec.size = Math.max(rec.size, offset + buf.length);
    if (rec.size > MAX_FILE_BYTES) throw new SkinImportError('too-large', 'Файл «' + stored + '» больше 20 МБ');
    job.totalBytes += buf.length;
    if (job.totalBytes > MAX_TOTAL_BYTES + MAX_FILE_BYTES) throw new SkinImportError('too-large', 'Импорт превышает лимит 250 МБ');
    touch(job);
    return { ok: true, received: rec.size };
  }

  async function gatherRaw(job) {
    const out = [];
    const all = walkFiles(job.rawDir);
    const zips = all.filter((f) => extOf(f.name) === '.zip');
    for (const f of all) {
      if (extOf(f.name) === '.zip') continue;
      if (kindOf(f.name)) out.push({ abs: f.abs, name: f.name, original: f.original });
    }
    let zi = 0;
    for (const z of zips) {
      zi += 1;
      const dest = path.join(job.dir, 'unzipped-' + zi);
      try {
        const res = await runJson(python, [path.join(TOOLS, 'skins.py'), 'unzip', z.abs, dest], { timeoutMs: 120000 });
        for (const w of res.warnings || []) job.warnings.push(String(w).slice(0, 200));
        for (const f of res.files || []) {
          const p = path.join(dest, f.file);
          if (kindOf(f.file)) out.push({ abs: p, name: f.file, original: f.original || f.file });
        }
      } catch (e) { job.warnings.push('ZIP «' + z.original + '» не распакован: ' + shortError(e)); }
    }
    return out;
  }

  async function convertRaw(job, raw) {
    const packOut = path.join(job.dir, 'pack');
    fs.mkdirSync(path.join(packOut, 'avatars'), { recursive: true });
    fs.mkdirSync(path.join(packOut, 'images'), { recursive: true });
    const list = raw.filter((f) => kindOf(f.name)).slice(0, MAX_FILES);
    if (list.length === 0) throw new Error('В импорте не найдено поддерживаемых стикеров (PNG/JPG/WEBP/GIF/APNG/TGS/WEBM).');
    job.total = list.length; job.done = 0; job.message = 'Конвертация 0 / ' + job.total;
    const skins = [];
    const motion = [];
    let n = 0;
    for (const f of list) {
      n += 1;
      const skinId = 'skin-' + String(n).padStart(3, '0');
      const kind = kindOf(f.name);
      if (kind === 'raster') {
        try {
          const res = await runJson(python, [path.join(TOOLS, 'skins.py'), 'prepare', f.abs, packOut, skinId], { timeoutMs: 120000 });
          skins.push({ id: skinId, name: skinNameFromFile(f.original), image: res.image, avatar: res.avatar, durationMs: res.durationMs, width: res.width, height: res.height });
        } catch (e) { job.warnings.push('Пропущен «' + f.original + '»: ' + shortError(e)); }
        job.done += 1; job.message = 'Конвертация ' + job.done + ' / ' + job.total; touch(job);
      } else {
        motion.push({ id: skinId, kind, src: f.abs, framesDir: path.join(job.dir, 'frames', skinId), original: f.original });
      }
    }
    if (motion.length > 0) {
      job.message = 'Рендер анимаций…';
      const jobsFile = path.join(job.dir, 'motion-jobs.json');
      fs.writeFileSync(jobsFile, JSON.stringify({ jobs: motion.map((m) => ({ id: m.id, kind: m.kind, src: m.src, framesDir: m.framesDir })) }), 'utf8');
      let rendered = [];
      let renderError = '';
      try {
        const res = await runJson(nodeExe, [path.join(TOOLS, 'render_motion.mjs'), jobsFile], { env: nodeEnv(nodeExe), timeoutMs: 600000 });
        rendered = Array.isArray(res.jobs) ? res.jobs : [];
      } catch (e) { renderError = shortError(e); }
      const byId = new Map(rendered.map((r) => [r.id, r]));
      for (const m of motion) {
        const r = byId.get(m.id);
        if (!r || r.ok === false) { job.warnings.push('Пропущен «' + m.original + '»: ' + shortError(r ? r.error : (renderError || 'рендер не удался'))); job.done += 1; continue; }
        try {
          const res = await runJson(python, [path.join(TOOLS, 'skins.py'), 'frames', m.framesDir, packOut, m.id, String(r.fps || 15)], { timeoutMs: 120000 });
          skins.push({ id: m.id, name: skinNameFromFile(m.original), image: res.image, avatar: res.avatar, durationMs: res.durationMs, width: res.width, height: res.height });
        } catch (e) { job.warnings.push('Пропущен «' + m.original + '»: ' + shortError(e)); }
        job.done += 1; job.message = 'Конвертация ' + job.done + ' / ' + job.total; touch(job);
      }
    }
    if (skins.length === 0) throw new Error('Не удалось конвертировать ни один стикер. ' + (job.warnings.slice(0, 2).join('; ') || ''));
    const existing = listSkinPacks({ userRoot }).map((p) => p.id);
    const packId = makePackId(job.title || 'pack', existing);
    const sourceLabel = job.source === 'telegram' ? 'telegram:' + (job.telegramName || '') : (job.sourceLabel || 'upload');
    const reactions = autoAssignPackReactions(packId, skins.map((s) => s.id));
    const manifest = { version: 1, id: packId, title: job.title || packId, source: sourceLabel, createdAt: new Date().toISOString(), skins, reactions, warnings: job.warnings.slice(0, 30) };
    fs.writeFileSync(path.join(packOut, 'pack.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    const finalDir = path.join(packsDir, packId);
    fs.renameSync(packOut, finalDir);
    job.packId = packId; job.state = 'done'; touch(job);
    job.message = 'Готово: ' + skins.length + ' скинов' + (job.warnings.length ? ', предупреждений: ' + job.warnings.length : '');
    log.info?.('[valera-skins] imported ' + packId + ' (' + skins.length + ' skins)');
    try { fs.rmSync(job.dir, { recursive: true, force: true }); } catch {}
  }

  async function runConversion(job, rawPromise) {
    try {
      job.state = 'converting'; job.message = 'Подготовка…'; touch(job);
      const raw = rawPromise ? await rawPromise : await gatherRaw(job);
      if (job.state === 'error') return;
      await convertRaw(job, raw);
    } catch (e) { if (job.state !== 'error') fail(job, e); }
  }

  function completeUpload(id) {
    const job = getJob(id);
    if (job.state !== 'uploading') throw new SkinImportError('bad-state', 'Импорт уже запущен или завершён');
    const count = job.files.size;
    if (count === 0) throw new SkinImportError('empty', 'Файлы не загружены');
    if (count > 400) throw new SkinImportError('too-many', 'Слишком много файлов');
    job.state = 'converting'; job.message = 'Распаковка…';
    void runConversion(job);
    return view(job);
  }

  function createTelegramImport(opts) {
    const setName = extractTelegramSetName(opts && opts.link);
    if (!setName) throw new SkinImportError('bad-link', 'Не удалось распознать ссылку на набор. Пример: https://t.me/addstickers/JonnyCapybara');
    const token = String(opts && opts.token || '').trim();
    if (!token) throw new SkinImportError('token-missing', 'Нужен токен Telegram-бота (BotFather). Он сохранится в DSH Credentials и не будет показан в интерфейсе.');
    const job = newJob('telegram');
    job.telegramName = setName; job.title = setName; job.state = 'fetching'; job.message = 'Скачивание набора из Telegram…';
    void (async () => {
      try {
        const base = apiBase + '/bot' + token + '/';
        const getSet = await (await fetch(base + 'getStickerSet?name=' + encodeURIComponent(setName), { signal: AbortSignal.timeout(30000) })).json().catch(() => null);
        if (!getSet || getSet.ok !== true) throw new Error('Telegram: ' + String(getSet && getSet.description || 'getStickerSet не удался').slice(0, 180));
        const set = getSet.result || {};
        job.title = String(set.title || setName).replace(/\s+/g, ' ').trim().slice(0, 80) || setName;
        const stickers = Array.isArray(set.stickers) ? set.stickers.slice(0, MAX_FILES) : [];
        if (stickers.length === 0) throw new Error('В наборе нет стикеров');
        job.total = stickers.length; job.done = 0;
        let idx = 0;
        for (const st of stickers) {
          idx += 1;
          try {
            const gf = await (await fetch(base + 'getFile?file_id=' + encodeURIComponent(st.file_id), { signal: AbortSignal.timeout(30000) })).json().catch(() => null);
            if (!gf || gf.ok !== true || !gf.result || !gf.result.file_path) throw new Error('getFile ' + String(gf && gf.description || 'failed').slice(0, 80));
            const fp = String(gf.result.file_path);
            let ext = extOf(fp);
            if (!ALLOWED_EXTS.has(ext)) ext = st.is_video ? '.webm' : st.is_animated ? '.tgs' : '.webp';
            const fname = String(idx).padStart(3, '0') + '_' + path.basename(fp, path.extname(fp)).replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 60) + ext;
            const buf = Buffer.from(await (await fetch(apiBase + '/file/bot' + token + '/' + fp.split('/').map(encodeURIComponent).join('/'), { signal: AbortSignal.timeout(60000) })).arrayBuffer());
            if (!buf.length || buf.length > MAX_FILE_BYTES) throw new Error('пустой или слишком большой файл');
            fs.writeFileSync(path.join(job.rawDir, fname), buf);
            job.files.set(fname, { name: fname, original: fname.replace(/^\d+_/, ''), size: buf.length });
          } catch (e) { job.warnings.push('Пропущен стикер ' + idx + ': ' + shortError(e)); }
          job.done += 1; job.message = 'Скачано ' + job.done + ' / ' + job.total; touch(job);
        }
        await runConversion(job);
      } catch (e) { if (job.state !== 'error') fail(job, e); }
    })();
    return view(job);
  }

  function getStatus(id) { return view(getJob(id)); }

  return { createUploadImport, receiveUploadFile, completeUpload, createTelegramImport, getStatus, _jobs: jobs };
}
