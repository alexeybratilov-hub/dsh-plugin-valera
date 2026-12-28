/**
 * Отдельная база мемных гифок Валеры.
 * Встроенные GIF лежат в assets/capybara/gifs и приходят из манифеста реакций;
 * их можно скрыть из базы (excluded) и вернуть. Пользовательские GIF хранятся
 * отдельно от скин-паков: <userRoot>/meme-gifs/library.json + uploads/<id>.gif.
 * База и настройки периодичности не зависят от активного стикерпака.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadReactionManifest, GIF_MIN_INTERVAL_MS, CAPYBARA_DIR } from './valera-reactions.js';

export const GIF_LIBRARY_DIRNAME = 'meme-gifs';
export const GIF_UPLOADS_DIRNAME = 'uploads';
export const GIF_INCOMING_DIRNAME = '.incoming';
export const GIF_STATE_FILE = 'library.json';
export const GIF_LIBRARY_VERSION = 1;
export const GIF_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const GIF_MAX_BASE64_CHARS = 6 * 1024 * 1024;
export const DEFAULT_GIF_INTERVAL_MS = GIF_MIN_INTERVAL_MS;
export const GIF_INTERVAL_OPTIONS = Object.freeze([
  Object.freeze({ id: '1m', ms: 60 * 1000, label: 'Каждую минуту' }),
  Object.freeze({ id: '3m', ms: 3 * 60 * 1000, label: 'Каждые 3 минуты' }),
  Object.freeze({ id: '5m', ms: 5 * 60 * 1000, label: 'Каждые 5 минут' }),
  Object.freeze({ id: '10m', ms: 10 * 60 * 1000, label: 'Каждые 10 минут' }),
  Object.freeze({ id: '15m', ms: 15 * 60 * 1000, label: 'Каждые 15 минут' }),
  Object.freeze({ id: '30m', ms: 30 * 60 * 1000, label: 'Каждые 30 минут' }),
  Object.freeze({ id: '60m', ms: 60 * 60 * 1000, label: 'Каждый час' })
]);
const ALLOWED_INTERVALS = new Set(GIF_INTERVAL_OPTIONS.map((o) => o.ms));
export const GIF_ID_RE = /^gif-u-[a-f0-9]{8,24}$/;
export const BUILTIN_GIF_RE = /^gif-top-\d{2}$/;
const UPLOAD_REL_RE = /^uploads\/gif-u-[a-f0-9]{8,24}\.gif$/;

export class GifLibraryError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = 'GifLibraryError';
    this.reason = reason;
  }
}

export function isAllowedGifInterval(value) {
  return Number.isFinite(value) && ALLOWED_INTERVALS.has(value);
}
export function gifLibraryDirOf(userRoot) {
  return path.join(userRoot, GIF_LIBRARY_DIRNAME);
}
export function gifStateFileOf(userRoot) {
  return path.join(gifLibraryDirOf(userRoot), GIF_STATE_FILE);
}
export function gifUploadsDirOf(userRoot) {
  return path.join(gifLibraryDirOf(userRoot), GIF_UPLOADS_DIRNAME);
}
export function gifIncomingDirOf(userRoot) {
  return path.join(gifLibraryDirOf(userRoot), GIF_INCOMING_DIRNAME);
}

/** Заголовок имени файла → аккуратная подпись гифки (без пути и управляющих символов). */
export function sanitizeGifTitle(filename) {
  let base = String(filename || '').replace(/\\/g, '/').split('/').pop() || '';
  base = base.trim();
  base = base.replace(/\.[A-Za-z0-9]+$/, '').replace(/[\u0000-\u001f<>:"|?*]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!base) base = 'Гифка';
  const chars = Array.from(base);
  return chars.length > 60 ? chars.slice(0, 59).join('').trim() + '…' : base;
}

function defaultState() {
  return { version: GIF_LIBRARY_VERSION, intervalMs: DEFAULT_GIF_INTERVAL_MS, enabled: true, excluded: [], uploads: [] };
}

/** Состояние базы: битые/чужие поля безопасно заменяются значениями по умолчанию. */
export function readGifLibraryState(userRoot) {
  const state = defaultState();
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(gifStateFileOf(userRoot), 'utf8')); } catch { raw = null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return state;
  if (isAllowedGifInterval(Number(raw.intervalMs))) state.intervalMs = Number(raw.intervalMs);
  state.enabled = raw.enabled !== false;
  const excluded = [];
  for (const id of Array.isArray(raw.excluded) ? raw.excluded : []) {
    if (typeof id === 'string' && BUILTIN_GIF_RE.test(id) && !excluded.includes(id)) excluded.push(id);
  }
  state.excluded = excluded;
  const uploads = [];
  const seen = new Set();
  for (const u of Array.isArray(raw.uploads) ? raw.uploads : []) {
    if (!u || typeof u !== 'object') continue;
    if (typeof u.id !== 'string' || !GIF_ID_RE.test(u.id) || seen.has(u.id)) continue;
    if (typeof u.file !== 'string' || !UPLOAD_REL_RE.test(u.file.replace(/\\/g, '/'))) continue;
    if (u.file.replace(/\\/g, '/').split('/').pop() !== u.id + '.gif') continue;
    seen.add(u.id);
    uploads.push({
      id: u.id,
      name: sanitizeGifTitle(u.name || 'Гифка'),
      file: GIF_UPLOADS_DIRNAME + '/' + u.id + '.gif',
      size: Number.isFinite(Number(u.size)) && Number(u.size) >= 0 ? Number(u.size) : 0,
      addedAt: typeof u.addedAt === 'string' ? u.addedAt.slice(0, 40) : ''
    });
  }
  state.uploads = uploads;
  return state;
}

/** Атомарная запись library.json (временный файл + rename). */
export function writeGifLibraryState(userRoot, state) {
  const dir = gifLibraryDirOf(userRoot);
  fs.mkdirSync(dir, { recursive: true });
  const file = gifStateFileOf(userRoot);
  const temp = file + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  const out = {
    version: GIF_LIBRARY_VERSION,
    intervalMs: isAllowedGifInterval(Number(state.intervalMs)) ? Number(state.intervalMs) : DEFAULT_GIF_INTERVAL_MS,
    enabled: state.enabled !== false,
    excluded: Array.isArray(state.excluded) ? state.excluded.filter((id) => BUILTIN_GIF_RE.test(id)) : [],
    uploads: Array.isArray(state.uploads) ? state.uploads.map((u) => ({ id: u.id, name: u.name, file: u.file, size: u.size, addedAt: u.addedAt })) : []
  };
  fs.writeFileSync(temp, JSON.stringify(out, null, 2), 'utf8');
  fs.renameSync(temp, file);
}

export function readGifLibrarySettings(userRoot) {
  const state = readGifLibraryState(userRoot);
  return { intervalMs: state.intervalMs, enabled: state.enabled };
}

/** Внутреннее представление базы: встроенные (видимые) + пользовательские с существующими файлами. */
export function listGifLibrary(opts = {}) {
  const userRoot = opts.userRoot;
  if (typeof userRoot !== 'string' || !userRoot) throw new GifLibraryError('bad-root', 'Не указан каталог данных Валеры');
  const assetDir = opts.assetDir || CAPYBARA_DIR;
  const routePrefix = typeof opts.routePrefix === 'string' ? opts.routePrefix.replace(/\/+$/, '') : '';
  const state = readGifLibraryState(userRoot);
  let manifest = { gifs: [] };
  try { manifest = loadReactionManifest(assetDir); } catch { manifest = { gifs: [] }; }
  const excluded = new Set(state.excluded);
  const builtins = [];
  let hiddenBuiltinCount = 0;
  const allBuiltins = Array.isArray(manifest.gifs) ? manifest.gifs : [];
  for (const g of allBuiltins) {
    if (!g || typeof g.id !== 'string') continue;
    if (excluded.has(g.id)) { hiddenBuiltinCount += 1; continue; }
    const description = typeof g.description === 'string' ? g.description : '';
    builtins.push({
      id: g.id,
      title: description.trim() ? description.trim() : g.id,
      description,
      builtin: true,
      durationMs: Number.isFinite(g.durationMs) && g.durationMs > 0 ? g.durationMs : 3000,
      url: routePrefix + '/meme-gif?id=' + encodeURIComponent(g.id)
    });
  }
  const uploads = [];
  for (const u of state.uploads) {
    const abs = path.join(gifLibraryDirOf(userRoot), u.file);
    if (!fs.existsSync(abs)) continue;
    let size = u.size;
    try { size = fs.statSync(abs).size; } catch {}
    uploads.push({
      id: u.id,
      title: u.name,
      description: u.name,
      builtin: false,
      durationMs: 3000,
      size,
      addedAt: u.addedAt,
      url: routePrefix + '/meme-gif?id=' + encodeURIComponent(u.id)
    });
  }
  // Загруженные пользователем гифки показываем первыми, чтобы новая гифка была
  // сразу видна в меню, а не в конце длинного списка встроенных.
  return { state, manifest, builtins, uploads, gifs: [...uploads, ...builtins], hiddenBuiltinCount, builtinTotal: allBuiltins.length };
}

/** Каталог для HTTP/UI (без внутренних путей). */
export function listGifCatalog(opts = {}) {
  const lib = listGifLibrary(opts);
  return {
    gifs: lib.gifs,
    counts: {
      builtin: lib.builtins.length,
      uploaded: lib.uploads.length,
      hiddenBuiltin: lib.hiddenBuiltinCount,
      total: lib.gifs.length
    },
    settings: { intervalMs: lib.state.intervalMs, enabled: lib.state.enabled },
    intervalOptions: GIF_INTERVAL_OPTIONS.map((o) => ({ id: o.id, ms: o.ms, label: o.label })),
    limits: { maxFileBytes: GIF_MAX_FILE_BYTES }
  };
}

/**
 * Снимок для пикера реакций: активные встроенные (с привязкой к реакции) и загруженные.
 * Встроенные с выключенной базой тоже возвращаются — решение «не показывать GIF» принимает picker/throttle.
 */
export function getPickerGifLibrary(opts = {}) {
  const lib = listGifLibrary(opts);
  const excluded = new Set(lib.state.excluded);
  const gifs = [];
  for (const g of Array.isArray(lib.manifest.gifs) ? lib.manifest.gifs : []) {
    if (!g || typeof g.id !== 'string' || excluded.has(g.id)) continue;
    gifs.push({
      id: g.id,
      builtin: true,
      binding: typeof g.binding === 'string' ? g.binding : '',
      file: g.file,
      description: typeof g.description === 'string' ? g.description : '',
      tags: Array.isArray(g.tags) ? g.tags : [],
      durationMs: Number.isFinite(g.durationMs) && g.durationMs > 0 ? g.durationMs : 3000
    });
  }
  const byId = new Map(lib.state.uploads.map((u) => [u.id, u]));
  for (const u of lib.uploads) {
    const saved = byId.get(u.id);
    if (!saved) continue;
    gifs.push({
      id: u.id,
      builtin: false,
      binding: '',
      file: saved.file,
      description: u.title,
      tags: [],
      durationMs: 3000
    });
  }
  return { gifs, enabled: lib.state.enabled, intervalMs: lib.state.intervalMs };
}

/** Проверка, что байты — настоящий GIF (сигнатура GIF87a/GIF89a и ненулевые размеры). */
export function validateGifBytes(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 13) return { ok: false, reason: 'bad-format', message: 'Файл не является GIF' };
  const sig = bytes.subarray(0, 6).toString('ascii');
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return { ok: false, reason: 'bad-format', message: 'Поддерживаются только GIF-файлы' };
  const width = bytes.readUInt16LE(6);
  const height = bytes.readUInt16LE(8);
  if (!width || !height) return { ok: false, reason: 'bad-format', message: 'Повреждённый GIF: не указан размер кадра' };
  return { ok: true, width, height };
}

function publicUpload(entry) {
  return { id: entry.id, title: entry.name, description: entry.name, builtin: false, durationMs: 3000, size: entry.size, addedAt: entry.addedAt };
}

/** Добавить пользовательскую гифку в базу (файл хранится под сгенерированным id). */
export function addGifUpload(userRoot, input = {}) {
  let bytes = input.bytes;
  if (typeof bytes === 'string') bytes = Buffer.from(bytes, 'base64');
  if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes || []);
  if (bytes.length === 0) throw new GifLibraryError('bad-format', 'Файл гифки пуст');
  if (bytes.length > GIF_MAX_FILE_BYTES) throw new GifLibraryError('too-large', 'Гифка больше 20 МБ');
  const check = validateGifBytes(bytes);
  if (!check.ok) throw new GifLibraryError(check.reason, check.message);
  const title = sanitizeGifTitle(input.name);
  const state = readGifLibraryState(userRoot);
  let id = '';
  do { id = 'gif-u-' + crypto.randomBytes(6).toString('hex'); } while (state.uploads.some((u) => u.id === id));
  const rel = GIF_UPLOADS_DIRNAME + '/' + id + '.gif';
  const abs = path.join(gifLibraryDirOf(userRoot), rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const temp = abs + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, bytes);
  fs.renameSync(temp, abs);
  const entry = { id, name: title, file: rel, size: bytes.length, addedAt: new Date().toISOString() };
  state.uploads.push(entry);
  try {
    writeGifLibraryState(userRoot, state);
  } catch (e) {
    try { fs.unlinkSync(abs); } catch {}
    throw e;
  }
  return publicUpload(entry);
}

/** Удалить: пользовательская гифка удаляется с диском; встроенная — скрывается (обратимо). */
export function deleteGifFromLibrary(userRoot, id, opts = {}) {
  const gid = typeof id === 'string' ? id.trim() : '';
  if (!BUILTIN_GIF_RE.test(gid) && !GIF_ID_RE.test(gid)) throw new GifLibraryError('bad-id', 'Некорректный идентификатор гифки');
  const state = readGifLibraryState(userRoot);
  if (BUILTIN_GIF_RE.test(gid)) {
    let manifest = { gifs: [] };
    try { manifest = loadReactionManifest(opts.assetDir || CAPYBARA_DIR); } catch {}
    if (!(Array.isArray(manifest.gifs) ? manifest.gifs : []).some((g) => g && g.id === gid)) throw new GifLibraryError('not-found', 'Гифка не найдена');
    let changed = false;
    if (!state.excluded.includes(gid)) { state.excluded.push(gid); changed = true; }
    if (changed) writeGifLibraryState(userRoot, state);
    return { deleted: gid, builtin: true, hidden: true };
  }
  const idx = state.uploads.findIndex((u) => u.id === gid);
  if (idx < 0) throw new GifLibraryError('not-found', 'Гифка не найдена');
  const entry = state.uploads[idx];
  state.uploads.splice(idx, 1);
  writeGifLibraryState(userRoot, state);
  try {
    const abs = path.join(gifLibraryDirOf(userRoot), entry.file);
    if (fs.existsSync(abs)) fs.unlinkSync(abs);
  } catch {}
  return { deleted: gid, builtin: false, hidden: false };
}

/** Вернуть все скрытые встроенные гифки в базу. */
export function restoreBuiltinGifs(userRoot) {
  const state = readGifLibraryState(userRoot);
  const restored = state.excluded.length;
  if (restored > 0) {
    state.excluded = [];
    writeGifLibraryState(userRoot, state);
  }
  return { restored };
}

/** Изменить периодичность появления GIF и/или глобальную видимость базы. */
export function updateGifLibrarySettings(userRoot, patch = {}) {
  const state = readGifLibraryState(userRoot);
  const has = (key) => Object.prototype.hasOwnProperty.call(patch, key);
  if (!has('intervalMs') && !has('enabled')) throw new GifLibraryError('bad-request', 'Нет настроек для изменения');
  if (has('intervalMs')) {
    if (typeof patch.intervalMs !== 'number' || !isAllowedGifInterval(patch.intervalMs)) throw new GifLibraryError('bad-interval', 'Недопустимая периодичность появления гифок');
    state.intervalMs = patch.intervalMs;
  }
  if (has('enabled')) {
    if (typeof patch.enabled !== 'boolean') throw new GifLibraryError('bad-enabled', 'Поле enabled должно быть true или false');
    state.enabled = patch.enabled;
  }
  writeGifLibraryState(userRoot, state);
  return { intervalMs: state.intervalMs, enabled: state.enabled };
}

/** Найти файл гифки для отдачи по HTTP. */
export function findGifForServing(userRoot, id, opts = {}) {
  const gid = typeof id === 'string' ? id.trim() : '';
  const assetDir = opts.assetDir || CAPYBARA_DIR;
  if (BUILTIN_GIF_RE.test(gid)) {
    let manifest = { gifs: [] };
    try { manifest = loadReactionManifest(assetDir); } catch { return null; }
    const g = (Array.isArray(manifest.gifs) ? manifest.gifs : []).find((x) => x && x.id === gid);
    if (!g || typeof g.file !== 'string') return null;
    const base = path.resolve(assetDir);
    const abs = path.resolve(base, g.file);
    if (!abs.startsWith(base + path.sep) || !fs.existsSync(abs)) return null;
    return { file: abs, contentType: 'image/gif' };
  }
  if (GIF_ID_RE.test(gid)) {
    const state = readGifLibraryState(userRoot);
    const entry = state.uploads.find((u) => u.id === gid);
    if (!entry) return null;
    const base = path.resolve(gifUploadsDirOf(userRoot));
    const abs = path.resolve(gifLibraryDirOf(userRoot), entry.file);
    if (!abs.startsWith(base + path.sep) || !fs.existsSync(abs)) return null;
    return { file: abs, contentType: 'image/gif' };
  }
  return null;
}
