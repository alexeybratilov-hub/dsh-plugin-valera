import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CAPYBARA_DIR = path.join(here, '..', 'assets', 'capybara');
/** Канонический id визуала по умолчанию: прежний спокойный аватар (calm). */
export const DEFAULT_AVATAR_PRESET = 'sticker-20';

function readManifest(assetDir = CAPYBARA_DIR) {
  return JSON.parse(fs.readFileSync(path.join(assetDir, 'manifest.json'), 'utf8'));
}
function manifestOf(manifest) {
  return manifest && Array.isArray(manifest.avatars) ? manifest : readManifest();
}
/** Все визуалы-аватары: по одному на каждый уникальный стикер JonnyCapybara (24 шт.). */
export function loadAvatarPresets(assetDir = CAPYBARA_DIR) {
  const manifest = readManifest(assetDir);
  return Array.isArray(manifest.avatars) ? manifest.avatars : [];
}
/** Канонизация значения avatarPreset: старые имена (calm, hero, ...) и алиас sticker-02 ведут к id стикера. */
export function normalizeAvatarPreset(value, manifest) {
  const m = manifestOf(manifest);
  const avatars = Array.isArray(m.avatars) ? m.avatars : [];
  const aliases = m.avatarAliases && typeof m.avatarAliases === 'object' ? m.avatarAliases : {};
  let id = typeof value === 'string' ? value.trim() : '';
  if (typeof aliases[id] === 'string') id = aliases[id];
  const stickers = Array.isArray(m.stickers) ? m.stickers : [];
  const st = stickers.find((s) => s.id === id);
  if (st && st.aliasOf) id = st.aliasOf;
  if (avatars.some((a) => a.id === id)) return id;
  return avatars.some((a) => a.id === DEFAULT_AVATAR_PRESET) ? DEFAULT_AVATAR_PRESET : (avatars[0]?.id || DEFAULT_AVATAR_PRESET);
}
/** Полный визуал для значения avatarPreset: PNG-аватар для интерфейса + GIF для рабочего стола. */
export function resolveAvatarPreset(manifest, value) {
  const m = manifestOf(manifest);
  const avatars = Array.isArray(m.avatars) ? m.avatars : [];
  const id = normalizeAvatarPreset(value, m);
  const hit = avatars.find((a) => a.id === id);
  if (!hit) return undefined;
  return { ...hit, name: hit.name || id, sticker: hit.sticker || id, idleGif: hit.idleGif || `stickers/${hit.sticker || id}.gif` };
}
/** MIME по расширению файла аватара (PNG для интерфейса, GIF — запасной вариант). */
export function avatarContentType(file) {
  const ext = path.extname(String(file || '')).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.apng') return 'image/apng';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  return 'application/octet-stream';
}
