/**
 * HTTP-маршруты скин-паков Валеры:
 *   GET  /skins                      — каталог пакетов, скинов, активный выбор, наличие токена TG
 *   GET  /skin-image?pack=&skin=     — idle-визуал выбранного скина (GIF/PNG/WebP)
 *   POST /skins/imports              — начать импорт (upload | telegram)
 *   POST /skins/imports/<id>/files   — загрузить фрагмент файла {name, offset, base64}
 *   POST /skins/imports/<id>/complete— завершить загрузку и запустить конвертацию
 *   GET  /skins/imports/<id>         — состояние импорта
 */
import fs from 'node:fs';
import path from 'node:path';
import { credentialRef } from '@deepseek-ai/dsh-credentials';
import { CAPYBARA_DIR } from './valera-avatars.js';
import { BUILTIN_PACK_ID, isValidPackId, packsDirOf, listSkinPacks, resolveActiveSkin, skinFilePath, skinContentType, activeSelectionFromMain } from './valera-skins.js';
import { createSkinImporter, SkinImportError, extractTelegramSetName } from './valera-skin-import.js';

export const TELEGRAM_TOKEN_REF = 'VALERA_TELEGRAM_BOT_TOKEN';

function ok(obj = {}) { return { kind: 'json', status: 200, obj: { ok: true, ...obj } }; }
function fail(reason, message, status = 200) { return { kind: 'json', status, obj: { ok: false, reason, message } }; }
function textError(status, body) { return { kind: 'text', status, body }; }
function parseJson(body) { try { const v = JSON.parse(body ?? ''); return v && typeof v === 'object' ? v : null; } catch { return null; } }

/**
 * @param {{userRoot: string, configPaths: any, readAllConfig: (p:any)=>any, ctx?: any, log?: any, routePrefix: string, assetDir?: string, importer?: any}} deps
 */
export function createSkinRouteService(deps) {
  const userRoot = deps.userRoot;
  const assetDir = deps.assetDir || CAPYBARA_DIR;
  const opts = { userRoot, assetDir };
  const log = deps.log || { info() {}, warn() {} };
  const importer = deps.importer || createSkinImporter({ userRoot, log });
  const routePrefix = deps.routePrefix;

  function getMain() { try { return deps.readAllConfig(deps.configPaths)?.main || {}; } catch { return {}; } }
  async function tokenConfigured() {
    try { const info = await deps.ctx?.credentials?.describe?.(credentialRef(TELEGRAM_TOKEN_REF)); return info?.configured === true; } catch { return false; }
  }
  async function resolveToken(provided) {
    if (typeof provided === 'string' && provided.trim()) return provided.trim();
    try { const hit = await deps.ctx?.credentials?.resolve?.(credentialRef(TELEGRAM_TOKEN_REF)); return typeof hit?.value === 'string' ? hit.value : ''; } catch { return ''; }
  }
  async function saveToken(token) {
    try {
      const setter = deps.ctx?.credentials?.set;
      if (typeof setter !== 'function') return false;
      await setter.call(deps.ctx.credentials, credentialRef(TELEGRAM_TOKEN_REF), token);
      return true;
    } catch (e) { log.warn?.('[valera-skins] не удалось сохранить токен в DSH Credentials: ' + String(e?.message || e).slice(0, 120)); return false; }
  }
  function catalog(activePackId, activeSkinId, configured) {
    const packs = listSkinPacks(opts).map((p) => ({
      id: p.id, title: p.title, builtin: !!p.builtin, source: p.source || '', skinCount: p.skins.length,
      ...p.reactions ? { reactions: p.reactions } : {},
      skins: p.skins.map((s) => ({
        id: s.id, name: s.name, durationMs: s.durationMs || 3000,
        imageUrl: routePrefix + '/skin-image?pack=' + encodeURIComponent(p.id) + '&skin=' + encodeURIComponent(s.id)
      }))
    }));
    return { packs, active: { packId: activePackId, skinId: activeSkinId }, telegramTokenConfigured: configured };
  }

  async function handle(input) {
    const { rest, method, url, body } = input;
    if (rest === 'skins' || rest.startsWith('skins/')) {
      if (rest === 'skins' && method === 'GET') {
        const main = getMain();
        const active = activeSelectionFromMain(main, opts);
        return ok(catalog(active.packId, active.skinId, await tokenConfigured()));
      }
      if (rest === 'skins/delete') {
        if (method !== 'POST') return fail('method-not-allowed', 'Метод не поддерживается', 405);
        const raw = parseJson(body);
        const packId = raw && typeof raw.packId === 'string' ? raw.packId.trim() : '';
        if (packId === BUILTIN_PACK_ID) return fail('builtin', 'Встроенный пакет JonnyCapybara удалить нельзя');
        if (!isValidPackId(packId)) return fail('bad-pack', 'Некорректный идентификатор пакета');
        const packsDir = path.resolve(packsDirOf(userRoot));
        const dir = path.resolve(packsDir, packId);
        let isDir = false;
        try { isDir = fs.statSync(dir).isDirectory(); } catch {}
        if (path.dirname(dir) !== packsDir || !isDir) return fail('not-found', 'Пакет не найден');
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch (e) {
          log.warn?.('[valera-skins] delete failed ' + packId + ': ' + String(e?.message || e).slice(0, 160));
          return fail('delete-failed', 'Не удалось удалить пакет');
        }
        const main = getMain();
        const active = activeSelectionFromMain(main, opts);
        log.info?.('[valera-skins] deleted ' + packId);
        return ok({ deleted: packId, wasActive: main.skinPack === packId, active: { packId: active.packId, skinId: active.skinId } });
      }
      if (rest === 'skins/imports' && method === 'POST') {
        const raw = parseJson(body);
        if (!raw) return fail('invalid-json', 'Некорректный JSON');
        try {
          if (raw.source === 'upload') {
            const job = importer.createUploadImport(raw.title);
            return ok({ import: job });
          }
          if (raw.source === 'telegram') {
            if (!extractTelegramSetName(raw.link)) return fail('bad-link', 'Не удалось распознать ссылку на набор. Пример: https://t.me/addstickers/JonnyCapybara');
            let token = typeof raw.token === 'string' ? raw.token.trim() : '';
            if (token) {
              if (!(await saveToken(token))) return fail('credential-save-failed', 'Не удалось сохранить токен в DSH Credentials. Импорт не запущен.');
            } else {
              token = await resolveToken('');
            }
            if (!token) return fail('token-missing', 'Нужен токен Telegram-бота (BotFather). Он сохранится в DSH Credentials и не будет показан в интерфейсе.');
            const job = importer.createTelegramImport({ link: raw.link, token });
            return ok({ import: job });
          }
          return fail('bad-source', 'Неизвестный источник импорта');
        } catch (e) {
          if (e instanceof SkinImportError) return fail(e.reason || 'bad-request', e.message);
          log.warn?.('[valera-skins] create import failed: ' + String(e?.message || e).slice(0, 200));
          return fail('import-error', 'Не удалось начать импорт');
        }
      }
      const m = rest.match(/^skins\/imports\/([a-f0-9]{1,40})(?:\/(files|complete))?$/);
      if (m) {
        const id = m[1];
        try {
          if (!m[2] && method === 'GET') return ok({ import: importer.getStatus(id) });
          if (m[2] === 'files' && method === 'POST') {
            const raw = parseJson(body);
            if (!raw) return fail('invalid-json', 'Некорректный JSON');
            importer.receiveUploadFile(id, raw);
            return ok({ import: importer.getStatus(id) });
          }
          if (m[2] === 'complete' && method === 'POST') {
            const job = importer.completeUpload(id);
            return ok({ import: job });
          }
          return fail('method-not-allowed', 'Метод не поддерживается', 405);
        } catch (e) {
          if (e instanceof SkinImportError) return fail(e.reason || 'bad-request', e.message);
          log.warn?.('[valera-skins] import route failed: ' + String(e?.message || e).slice(0, 200));
          return fail('import-error', 'Ошибка импорта');
        }
      }
      return fail('not-found', 'Неизвестный маршрут скин-паков', 404);
    }
    if (rest === 'skin-image') {
      if (method !== 'GET') return fail('method-not-allowed', 'Метод не поддерживается', 405);
      const packId = url.searchParams.get('pack') || '';
      const skinId = url.searchParams.get('skin') || '';
      let resolved;
      try { resolved = resolveActiveSkin({ packId, skinId }, opts); } catch { return textError(404, 'dsh-pet: skin image not found'); }
      const file = skinFilePath(resolved.pack, resolved.skin, 'image');
      if (!file) return textError(404, 'dsh-pet: skin image not found');
      return { kind: 'file', file, contentType: skinContentType(file) };
    }
    return void 0;
  }

  return { handle, importer, getMain };
}
