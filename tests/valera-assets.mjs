// Регрессии консоли/ассетов Валеры: каждое имя анимации из config.jsonc должно иметь файл,
// а старый UI-хинт «Нажмите на рабочий стол…» не должен попадать в пул действий питомца.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = path.join(repo, 'assets', 'config.jsonc');
const webmDir = path.join(repo, 'assets', 'webm');
const capyDir = path.join(repo, 'assets', 'capybara');

function parseJsonc(raw) {
  let out = ''; let inStr = false; let esc = false; let i = 0;
  while (i < raw.length) {
    const c = raw[i];
    if (inStr) { out += c; if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; i += 1; continue; }
    if (c === '"') { inStr = true; out += c; i += 1; continue; }
    if (c === '/' && raw[i + 1] === '/') { while (i < raw.length && raw[i] !== '\n') i += 1; continue; }
    if (c === '/' && raw[i + 1] === '*') { i += 2; while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i += 1; i += 2; continue; }
    out += c; i += 1;
  }
  return JSON.parse(out.replace(/,\s*([}\]])/g, '$1'));
}

function configAnimationNames(a) {
  const names = [];
  const push = (list) => { if (Array.isArray(list)) for (const n of list) if (typeof n === 'string' && n) names.push(n); };
  push(a.idle); push(a.turn); push(a.drag); push(a.clicks); push(a.impacts);
  for (const c of a.categories || []) push(c.actions);
  for (const m of a.moves?.actions || []) if (m && typeof m.name === 'string') names.push(m.name);
  for (const pool of Object.values(a.events || {})) {
    if (!Array.isArray(pool)) continue;
    for (const item of pool) { if (typeof item === 'string') names.push(item); else if (Array.isArray(item)) push(item); }
  }
  for (const s of a.sleep || []) { push(s.start); push(s.loop); push(s.end); }
  push(a.baifan);
  return [...new Set(names)];
}

test('config.jsonc: все имена анимаций имеют файл assets/webm/<name>.webm', () => {
  const cfg = parseJsonc(fs.readFileSync(configPath, 'utf8'));
  const names = configAnimationNames(cfg.animations);
  const files = new Set(fs.readdirSync(webmDir));
  const missing = names.filter((n) => !files.has(n + '.webm'));
  assert.ok(names.length > 100, 'пул анимаций не должен быть пустым');
  assert.deepEqual(missing, [], 'нет 404 из-за несовпадения имён анимаций: ' + missing.join(' | '));
});

test('config.jsonc: старый хинт про рабочий стол не попадает в действия питомца', () => {
  const raw = fs.readFileSync(configPath, 'utf8');
  const cfg = parseJsonc(raw);
  const actions = (cfg.animations?.categories || []).flatMap((c) => c.actions || []);
  assert.ok(!raw.includes('Нажмите на рабочий стол, чтобы взаимодействовать.'), 'хинта нет в config.jsonc');
  assert.ok(!actions.some((a) => String(a).includes('чтобы взаимодействовать')), 'хинта нет в списке действий');
  assert.ok(!JSON.stringify(cfg.animations).includes('Нажмите на рабочий стол'), 'хинта нет в animations');
});

test('capybara manifest: все стикеры, GIF и аватары существуют', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(capyDir, 'manifest.json'), 'utf8'));
  const missing = [];
  for (const group of [manifest.stickers, manifest.gifs, manifest.avatars]) {
    for (const item of group || []) if (!fs.existsSync(path.join(capyDir, item.file))) missing.push(item.id + ':' + item.file);
  }
  assert.deepEqual(missing, [], 'все файлы манифеста на месте');
});
