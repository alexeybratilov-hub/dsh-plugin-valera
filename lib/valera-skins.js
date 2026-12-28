/**
 * Каталог скин-паков Валеры.
 * Встроенный пакет — assets/capybara (24 уникальных стикера JonnyCapybara).
 * Пользовательские пакеты — <userRoot>/skin-packs/<packId>/pack.json + images/ + avatars/.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CAPYBARA_DIR, normalizeAvatarPreset, avatarContentType } from './valera-avatars.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const BUILTIN_PACK_ID = 'jonnycapybara';
export const BUILTIN_PACK_TITLE = 'JonnyCapybara';
export const SKIN_PACKS_DIRNAME = 'skin-packs';
export const SKIN_IMAGE_EXTS = new Set(['.png', '.gif', '.webp', '.apng']);
export const SKIN_AVATAR_EXTS = new Set(['.png', '.gif', '.webp']);
const PACK_ID_RE = /^[a-z0-9][a-z0-9_-]{1,40}$/;
const SKIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const VALUE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function isValidPackId(value) {
  return typeof value === 'string' && PACK_ID_RE.test(value);
}
export function isValidSkinId(value) {
  return typeof value === 'string' && SKIN_ID_RE.test(value);
}
/** Значение avatarPreset, пригодное для хранения (полнота проверяется при резолве). */
export function normalizeSkinValue(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  return VALUE_RE.test(id) ? id : '';
}
export function normalizePackValue(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  return isValidPackId(id) ? id : BUILTIN_PACK_ID;
}
export function packsDirOf(userRoot) {
  return path.join(userRoot, SKIN_PACKS_DIRNAME);
}
/** Относительный путь, который остаётся внутри каталога пакета. */
export function safeRelPath(rel, allowedExts) {
  if (typeof rel !== 'string' || rel === '' || rel.includes('\0')) return '';
  const norm = rel.replace(/\\/g, '/');
  if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm) || norm.split('/').some((seg) => seg === '..' || seg === '' || seg === '.')) return '';
  const ext = path.posix.extname(norm).toLowerCase();
  if (allowedExts && !allowedExts.has(ext)) return '';
  return norm;
}
function inside(root, rel) {
  const abs = path.resolve(root, rel);
  const base = path.resolve(root);
  return abs === base || abs.startsWith(base + path.sep) ? abs : '';
}

/** Встроенный пакет из manifest.json (там 24 аватара-визуала, по одному на уникальный стикер). */
export function readBuiltinPack(assetDir = CAPYBARA_DIR) {
  const manifest = JSON.parse(fs.readFileSync(path.join(assetDir, 'manifest.json'), 'utf8'));
  const skins = (Array.isArray(manifest.avatars) ? manifest.avatars : []).map((a) => ({
    id: a.id,
    name: a.name || a.id,
    image: a.idleGif || `stickers/${a.id}.gif`,
    avatar: a.file,
    durationMs: Number(a.durationMs) > 0 ? Number(a.durationMs) : 3000,
    width: 320,
    height: 320
  }));
  return {
    id: BUILTIN_PACK_ID,
    title: BUILTIN_PACK_TITLE,
    builtin: true,
    source: 'telegram:JonnyCapybara',
    dir: assetDir,
    skins,
    aliases: manifest.avatarAliases && typeof manifest.avatarAliases === 'object' ? manifest.avatarAliases : {}
  };
}
export function readCustomPack(packDir, expectedId) {
  const raw = JSON.parse(fs.readFileSync(path.join(packDir, 'pack.json'), 'utf8'));
  if (!raw || raw.version !== 1 || !Array.isArray(raw.skins)) throw new Error('invalid pack.json');
  const id = isValidPackId(raw.id) ? raw.id : expectedId;
  if (!isValidPackId(id) || id === BUILTIN_PACK_ID) throw new Error('invalid pack id');
  if (!isValidPackId(expectedId) || expectedId !== id) throw new Error('pack id does not match directory');
  const skins = [];
  const seen = new Set();
  for (const s of raw.skins) {
    if (!s || typeof s !== 'object' || !isValidSkinId(s.id) || seen.has(s.id)) continue;
    const image = safeRelPath(s.image, SKIN_IMAGE_EXTS);
    const avatar = safeRelPath(s.avatar, SKIN_AVATAR_EXTS);
    if (!image || !avatar) continue;
    const imageAbs = inside(packDir, image);
    const avatarAbs = inside(packDir, avatar);
    if (!imageAbs || !avatarAbs || !fs.existsSync(imageAbs) || !fs.existsSync(avatarAbs)) continue;
    seen.add(s.id);
    skins.push({
      id: s.id,
      name: typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 64) : s.id,
      image,
      avatar,
      durationMs: Number(s.durationMs) > 0 ? Math.min(Number(s.durationMs), 60000) : 3000,
      width: Number(s.width) > 0 ? Number(s.width) : undefined,
      height: Number(s.height) > 0 ? Number(s.height) : undefined
    });
  }
  if (skins.length === 0) throw new Error('pack has no valid skins');
  return {
    id,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 80) : id,
    builtin: false,
    source: typeof raw.source === 'string' ? raw.source.slice(0, 200) : '',
    dir: packDir,
    skins,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.slice(0, 30).map(String) : [],
    reactions: normalizePackReactions(raw.reactions, id, skins.map((s) => s.id)),
    aliases: {}
  };
}
/** Все валидные пакеты: сначала встроенный, затем пользовательские. */
export function listSkinPacks(opts = {}) {
  const assetDir = opts.assetDir || CAPYBARA_DIR;
  const userRoot = opts.userRoot;
  const packs = [];
  try { packs.push(readBuiltinPack(assetDir)); } catch {}
  const packsDir = opts.packsDir || (userRoot ? packsDirOf(userRoot) : '');
  if (packsDir) {
    let entries = [];
    try { entries = fs.readdirSync(packsDir, { withFileTypes: true }); } catch {}
    const custom = [];
    for (const ent of entries) {
      if (!ent.isDirectory() || !isValidPackId(ent.name) || ent.name === BUILTIN_PACK_ID) continue;
      try { custom.push(readCustomPack(path.join(packsDir, ent.name), ent.name)); } catch {}
    }
    custom.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
    packs.push(...custom);
  }
  return packs;
}
export function findSkinPack(packId, opts = {}) {
  const packs = listSkinPacks(opts);
  const id = normalizePackValue(packId);
  return packs.find((p) => p.id === id) || packs.find((p) => p.id === BUILTIN_PACK_ID) || packs[0];
}
/**
 * Активный скин по значениям main-config. Для встроенного пакета поддерживаются
 * старые алиасы (calm → sticker-20) и sticker-02 → sticker-01; для пользовательского —
 * неизвестный скин откатывается на первый скин пакета, неизвестный пакет — на встроенный.
 */
export function resolveActiveSkin(selection = {}, opts = {}) {
  const packs = listSkinPacks(opts);
  const builtin = packs.find((p) => p.id === BUILTIN_PACK_ID) || packs[0];
  if (!builtin) throw new Error('skin packs are unavailable');
  const wantedPack = normalizePackValue(selection.packId);
  const pack = packs.find((p) => p.id === wantedPack) || builtin;
  if (pack.builtin) {
    const id = normalizeAvatarPreset(selection.skinId);
    const skin = pack.skins.find((s) => s.id === id) || pack.skins.find((s) => s.id === 'sticker-20') || pack.skins[0];
    if (skin) return { pack: { ...pack, skins: pack.skins }, skin };
  } else {
    const skin = pack.skins.find((s) => s.id === selection.skinId) || pack.skins[0];
    if (skin) return { pack, skin };
  }
  const skin = builtin.skins.find((s) => s.id === 'sticker-20') || builtin.skins[0];
  return { pack: builtin, skin };
}
export function activeSelectionFromMain(main = {}, opts = {}) {
  const { pack, skin } = resolveActiveSkin({ packId: main.skinPack, skinId: main.avatarPreset }, opts);
  return { packId: pack.id, skinId: skin.id, pack, skin };
}
/** Абсолютный путь к файлу скина (image|avatar) с проверкой, что он внутри каталога пакета. */
export function skinFilePath(pack, skin, kind = 'image') {
  const rel = kind === 'avatar' ? skin.avatar : skin.image;
  const abs = inside(pack.dir, rel);
  return abs && fs.existsSync(abs) ? abs : '';
}
export function skinContentType(file) {
  return avatarContentType(file);
}
/** Чистое имя скина из имени файла: без расширения, мусорных префиксов и лишних пробелов. */
export function skinNameFromFile(filename) {
  let base = String(filename || '').replace(/\\/g, '/').split('/').pop() || '';
  base = base.replace(/\.[A-Za-z0-9]+$/, '').replace(/[\u0000-\u001f]/g, ' ').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!base) base = 'Скин';
  const chars = Array.from(base);
  return chars.length > 48 ? chars.slice(0, 47).join('').trim() + '…' : base;
}
/** Уникальный безопасный id пакета из названия (slug + короткий хэш). */
export function makePackId(title, existing = [], salt = Date.now().toString(36)) {
  const ascii = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  const hash = crypto.createHash('sha1').update(String(title || 'pack') + '|' + salt).digest('hex').slice(0, 8);
  const base = (ascii ? ascii + '-' : 'pack-') + hash;
  let id = base;
  let n = 2;
  const taken = new Set(existing);
  while (taken.has(id) || !isValidPackId(id) || id === BUILTIN_PACK_ID) { id = base + '-' + n; n += 1; }
  return id;
}
export const PACK_REACTION_IDS = Object.freeze([
  'greeting', 'thanks_love', 'approval', 'shock', 'confusion', 'sadness',
  'error_stress', 'idea', 'sarcasm', 'rest', 'food', 'work', 'money', 'heroic', 'farewell', 'neutral'
]);
function reactionSeed(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) || 1;
}
function seededShuffle(list, seed) {
  const out = list.slice();
  let state = seed >>> 0 || 1;
  const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
  for (let i = out.length - 1; i > 0; i -= 1) { const j = Math.floor(next() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}
/** Детерминированный план реакций пакета: по 2–3 своих стикера на реакцию, neutral — все. */
export function autoAssignPackReactions(packId, skinIds) {
  const ids = Array.from(new Set((Array.isArray(skinIds) ? skinIds : []).filter(isValidSkinId)));
  const out = {};
  if (ids.length === 0) return out;
  const shuffled = seededShuffle(ids, reactionSeed(String(packId || 'pack') + '|' + ids.join(',')));
  const n = shuffled.length;
  const poolSize = Math.min(3, n);
  out.neutral = ids.slice();
  let cursor = 0;
  for (const bindingId of PACK_REACTION_IDS) {
    if (bindingId === 'neutral') continue;
    const pool = [];
    for (let k = 0; k < poolSize; k += 1) pool.push(shuffled[(cursor + k) % n]);
    out[bindingId] = pool;
    cursor = (cursor + poolSize) % n;
  }
  return out;
}
/** Валидные реакции из pack.json: ручной выбор 2–3 своих стикеров, neutral — все скины; пустые/битые заменяются автоназначением. */
export function normalizePackReactions(raw, packId, skinIds) {
  const validList = Array.from(new Set((Array.isArray(skinIds) ? skinIds : []).filter(isValidSkinId)));
  const valid = new Set(validList);
  const auto = autoAssignPackReactions(packId, validList);
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const bindingId of PACK_REACTION_IDS) {
    if (bindingId === 'neutral') { out.neutral = auto.neutral || []; continue; }
    const list = Array.isArray(source[bindingId]) ? source[bindingId] : [];
    const autoPool = auto[bindingId] || [];
    const pool = [];
    for (const id of list) {
      if (typeof id !== 'string' || !valid.has(id) || pool.includes(id)) continue;
      pool.push(id);
      if (pool.length >= 3) break;
    }
    if (pool.length === 0) { out[bindingId] = autoPool.slice(); continue; }
    const minSize = Math.min(2, autoPool.length);
    for (const id of autoPool) {
      if (pool.length >= minSize) break;
      if (!pool.includes(id)) pool.push(id);
    }
    out[bindingId] = pool.length > 0 ? pool : autoPool.slice();
  }
  return out;
}
export function defaultSelection() {
  return { packId: BUILTIN_PACK_ID, skinId: 'sticker-20' };
}
