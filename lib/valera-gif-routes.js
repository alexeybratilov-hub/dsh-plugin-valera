/**
 * HTTP-маршруты отдельной базы мемных гифок Валеры:
 *   GET  /meme-gifs                         — каталог гифок, периодичность, лимиты
 *   GET  /meme-gif?id=<id>                  — файл гифки (встроенной или загруженной)
 *   POST /meme-gifs/upload {name, base64}   — одиночная загрузка (до ~4,5 МБ)
 *   POST /meme-gifs/uploads {name}          — начать чанкованную загрузку → {upload:{id}}
 *   POST /meme-gifs/uploads/<id>/files      — фрагмент {name, offset, base64}
 *   POST /meme-gifs/uploads/<id>/complete   — завершить и сохранить гифку
 *   POST /meme-gifs/delete {id}             — удалить пользовательскую / скрыть встроенную
 *   POST /meme-gifs/settings {intervalMs?, enabled?}
 *   POST /meme-gifs/restore                 — вернуть скрытые встроенные гифки
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  GifLibraryError, GIF_MAX_BASE64_CHARS, GIF_MAX_FILE_BYTES,
  addGifUpload, deleteGifFromLibrary, findGifForServing, gifIncomingDirOf,
  listGifCatalog, restoreBuiltinGifs, updateGifLibrarySettings
} from './valera-gif-library.js';
import { CAPYBARA_DIR } from './valera-reactions.js';

const JOB_TTL_MS = 30 * 60 * 1000;
const MAX_JOBS = 40;

function ok(obj = {}) { return { kind: 'json', status: 200, obj: { ok: true, ...obj } }; }
function fail(reason, message, status = 200) { return { kind: 'json', status, obj: { ok: false, reason, message } }; }
function parseJson(body) { try { const v = JSON.parse(body ?? ''); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } }

export function createGifLibraryRouteService(deps) {
  const userRoot = deps.userRoot;
  const assetDir = deps.assetDir || CAPYBARA_DIR;
  const routePrefix = typeof deps.routePrefix === 'string' ? deps.routePrefix.replace(/\/+$/, '') : '';
  const log = deps.log || { info() {}, warn() {} };
  const libOpts = { userRoot, assetDir, routePrefix };
  const jobs = new Map();

  function catalog() { return listGifCatalog(libOpts); }
  function cleanupJob(id) {
    const job = jobs.get(id);
    if (!job) return;
    jobs.delete(id);
    try { if (fs.existsSync(job.part)) fs.unlinkSync(job.part); } catch {}
  }
  function sweep() {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [id, job] of jobs) if (job.createdAt < cutoff) cleanupJob(id);
    try {
      const dir = gifIncomingDirOf(userRoot);
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.part')) continue;
        const abs = path.join(dir, name);
        try { if (fs.statSync(abs).mtimeMs < cutoff) fs.unlinkSync(abs); } catch {}
      }
    } catch {}
  }
  function decodeChunk(raw) {
    const b64 = raw && typeof raw.base64 === 'string' ? raw.base64 : '';
    if (!b64) return { error: fail('bad-data', 'Пустой фрагмент') };
    if (b64.length > GIF_MAX_BASE64_CHARS) return { error: fail('too-large', 'Слишком большой фрагмент') };
    if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return { error: fail('bad-data', 'Некорректные данные base64') };
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length === 0 || bytes.toString('base64') !== b64) return { error: fail('bad-data', 'Некорректные данные base64') };
    return { bytes };
  }
  function storeUpload(bytes, name) {
    try {
      const gif = addGifUpload(userRoot, { name, bytes });
      return ok({ gif, catalog: catalog() });
    } catch (e) {
      if (e instanceof GifLibraryError) return fail(e.reason, e.message);
      log.warn?.('[valera-gifs] save failed: ' + String(e && e.message || e).slice(0, 160));
      return fail('upload-failed', 'Не удалось сохранить гифку');
    }
  }

  async function handle(input) {
    const { rest, method, url, body } = input;
    if (rest === 'meme-gif') {
      if (method !== 'GET') return fail('method-not-allowed', 'Метод не поддерживается', 405);
      const hit = findGifForServing(userRoot, url.searchParams.get('id') || '', { assetDir });
      if (!hit) return { kind: 'text', status: 404, body: 'dsh-pet: gif not found' };
      return { kind: 'file', file: hit.file, contentType: hit.contentType };
    }
    if (!(rest === 'meme-gifs' || rest.startsWith('meme-gifs/'))) return void 0;

    if (rest === 'meme-gifs') {
      if (method !== 'GET') return fail('method-not-allowed', 'Метод не поддерживается', 405);
      return ok(catalog());
    }
    if (rest === 'meme-gifs/upload') {
      if (method !== 'POST') return fail('method-not-allowed', 'Метод не поддерживается', 405);
      const raw = parseJson(body);
      if (!raw) return fail('invalid-json', 'Некорректный JSON');
      const decoded = decodeChunk({ base64: raw.base64 });
      if (decoded.error) return decoded.error;
      if (decoded.bytes.length > GIF_MAX_FILE_BYTES) return fail('too-large', 'Гифка больше 20 МБ');
      return storeUpload(decoded.bytes, typeof raw.name === 'string' ? raw.name : 'gif.gif');
    }
    if (rest === 'meme-gifs/uploads') {
      if (method !== 'POST') return fail('method-not-allowed', 'Метод не поддерживается', 405);
      sweep();
      if (jobs.size >= MAX_JOBS) return fail('busy', 'Слишком много одновременных загрузок, попробуйте позже');
      const raw = parseJson(body) || {};
      const id = crypto.randomBytes(12).toString('hex');
      const dir = gifIncomingDirOf(userRoot);
      let part;
      try {
        fs.mkdirSync(dir, { recursive: true });
        part = path.join(dir, id + '.part');
        fs.writeFileSync(part, Buffer.alloc(0));
      } catch {
        return fail('io-error', 'Не удалось подготовить загрузку гифки');
      }
      jobs.set(id, { part, name: typeof raw.name === 'string' ? raw.name : '', received: 0, createdAt: Date.now() });
      return ok({ upload: { id, nextOffset: 0 } });
    }
    const uploadMatch = rest.match(/^meme-gifs\/uploads\/([a-f0-9]{24})\/(files|complete)$/);
    if (uploadMatch) {
      if (method !== 'POST') return fail('method-not-allowed', 'Метод не поддерживается', 405);
      const id = uploadMatch[1];
      const action = uploadMatch[2];
      const job = jobs.get(id);
      if (!job) return fail('not-found', 'Загрузка не найдена или истекла');
      if (action === 'files') {
        const raw = parseJson(body);
        if (!raw) return fail('invalid-json', 'Некорректный JSON');
        const decoded = decodeChunk(raw);
        if (decoded.error) return decoded.error;
        const offset = raw.offset === undefined ? job.received : Number(raw.offset);
        if (!Number.isInteger(offset) || offset !== job.received) return fail('bad-offset', 'Фрагмент пришёл не по порядку; ожидался offset=' + job.received);
        if (job.received + decoded.bytes.length > GIF_MAX_FILE_BYTES) {
          cleanupJob(id);
          return fail('too-large', 'Гифка больше 20 МБ');
        }
        try {
          fs.appendFileSync(job.part, decoded.bytes);
        } catch {
          cleanupJob(id);
          return fail('io-error', 'Не удалось записать гифку');
        }
        job.received += decoded.bytes.length;
        return ok({ received: job.received, nextOffset: job.received });
      }
      // complete
      let bytes;
      try { bytes = fs.readFileSync(job.part); } catch { bytes = Buffer.alloc(0); }
      const raw = parseJson(body) || {};
      const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name : job.name;
      cleanupJob(id);
      if (bytes.length === 0) return fail('bad-format', 'Файл гифки пуст');
      if (bytes.length > GIF_MAX_FILE_BYTES) return fail('too-large', 'Гифка больше 20 МБ');
      return storeUpload(bytes, name);
    }
    if (rest === 'meme-gifs/delete') {
      if (method !== 'POST') return fail('method-not-allowed', 'Метод не поддерживается', 405);
      const raw = parseJson(body);
      if (!raw) return fail('invalid-json', 'Некорректный JSON');
      try {
        const res = deleteGifFromLibrary(userRoot, typeof raw.id === 'string' ? raw.id : '', { assetDir });
        log.info?.('[valera-gifs] deleted ' + res.deleted + (res.builtin ? ' (builtin hidden)' : ''));
        return ok({ ...res, catalog: catalog() });
      } catch (e) {
        if (e instanceof GifLibraryError) return fail(e.reason, e.message);
        log.warn?.('[valera-gifs] delete failed: ' + String(e && e.message || e).slice(0, 160));
        return fail('delete-failed', 'Не удалось удалить гифку');
      }
    }
    if (rest === 'meme-gifs/settings') {
      if (method !== 'POST') return fail('method-not-allowed', 'Метод не поддерживается', 405);
      const raw = parseJson(body);
      if (!raw) return fail('invalid-json', 'Некорректный JSON');
      const patch = {};
      if (Object.prototype.hasOwnProperty.call(raw, 'intervalMs')) patch.intervalMs = raw.intervalMs;
      if (Object.prototype.hasOwnProperty.call(raw, 'enabled')) patch.enabled = raw.enabled;
      try {
        const settings = updateGifLibrarySettings(userRoot, patch);
        return ok({ settings, catalog: catalog() });
      } catch (e) {
        if (e instanceof GifLibraryError) return fail(e.reason, e.message);
        return fail('settings-failed', 'Не удалось сохранить настройки гифок');
      }
    }
    if (rest === 'meme-gifs/restore') {
      if (method !== 'POST') return fail('method-not-allowed', 'Метод не поддерживается', 405);
      try {
        const res = restoreBuiltinGifs(userRoot);
        return ok({ ...res, catalog: catalog() });
      } catch {
        return fail('restore-failed', 'Не удалось вернуть встроенные гифки');
      }
    }
    return fail('not-found', 'Неизвестный маршрут базы гифок', 404);
  }

  return { handle, catalog };
}
