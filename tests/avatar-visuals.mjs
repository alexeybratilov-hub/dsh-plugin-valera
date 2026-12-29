// Регрессии универсальных скин-паков Валеры: UI, сохранение выбора, idle-URL на web и рабочем столе.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');

test('client.js: панель скин-паков, галерея, импорт папки/ZIP и Telegram', () => {
  const client = src('lib/client.js');
  assert.ok(client.includes('function makeSkinPacksPanel(rt)'));
  assert.ok(client.includes('function valeraSkinImageUrl(packId, skinId)'));
  assert.ok(client.includes('ROUTE_PATH + "/skins"'), 'каталог скин-паков запрашивается с хоста');
  assert.ok(client.includes('data-valera-pack'), 'переключатель пакетов');
  assert.ok(client.includes('data-valera-visual'), 'плитка скина помечена для проверки');
  assert.ok(client.includes('props.onSelectSkin?.(activePack.id, skin.id)'), 'клик по скину вызывает сохранение');
  assert.ok(client.includes('props.onSelectSkin?.(p.id, first.id)'), 'переключение пакета выбирает первый скин');
  assert.ok(client.includes('Выбрать папку…'), 'выбор локальной папки');
  assert.ok(client.includes('Выбрать ZIP…'), 'выбор ZIP');
  assert.ok(client.includes('Импортировать из Telegram'), 'импорт по ссылке Telegram');
  assert.ok(client.includes('/skins/imports'), 'маршруты импорта');
  assert.ok(client.includes('base64: bytesToBase64(part)'), 'файлы уходят частями');
  assert.ok(client.includes('const usable = (list || []).filter'), 'папка фильтруется: неподдерживаемые/пустые файлы не ломают импорт');
  assert.ok(client.includes('skinPack: nextPack, avatarPreset: nextSkin'), 'выбор сохраняет оба поля');
  assert.ok(client.includes('skinPack: fields.skinPack'), 'skinPack уходит в теле сохранения конфигурации');
  assert.ok(client.includes('if (typeof main.skinPack === "string") patch.skinPack = main.skinPack;'), 'skinPack читается из merged config');
  assert.ok(client.includes('valeraSkinImageUrl(cfg.skinPack, cfg.avatarPreset)'), 'веб-питомец использует /skin-image');
  assert.ok(!client.includes('CAPYBARA_IDLE_BY_PRESET'), 'старая жёсткая карта 6 пресетов удалена');
  assert.ok(!client.includes('VALERA_AVATAR_PRESETS'), 'старый встроенный список 24 аватаров удалён');
});

test('runtime/electron-helper: idle-URL через /skin-image с pack и skin', () => {
  const init = src('runtime/electron-helper/sprite/init.js');
  assert.ok(init.includes("BASE + '/skin-image?pack=' + encodeURIComponent(packId) + '&skin=' + encodeURIComponent(preset)"));
  assert.ok(init.includes("config.skinPack"));
  assert.ok(init.includes("config.avatarPreset"));
  assert.ok(!init.includes('idleByPreset'), 'старая карта пресетов удалена');
  const renderer = src('runtime/electron-helper/renderer.js');
  assert.ok(renderer.includes("skinPack: (merged && merged.main && merged.main.skinPack) || 'jonnycapybara'"));
  assert.ok(renderer.includes("avatarPreset: (merged && merged.main && merged.main.avatarPreset) || 'sticker-20'"));
});

test('конфиг: дефолт skinPack и пакетная версия', () => {
  const cfg = JSON.parse(src('assets/config.jsonc'));
  assert.equal(cfg.skinPack, 'jonnycapybara');
  assert.equal(cfg.avatarPreset, 'sticker-20');
  const pkg = JSON.parse(src('package.json'));
  assert.equal(pkg.version, '2.10.0');
});

test('хост: /logo и /character резолвят активный скин-пак, а /skin-image отдаёт визуал', () => {
  const index = src('lib/index.js');
  const uses = index.split('contentType: skinContentType(presetFile)').length - 1;
  assert.ok(uses >= 2, 'оба маршрута (/logo и /character) берут MIME из skinContentType');
  assert.ok(index.includes('resolveActiveSkin({ packId: mainSkin.skinPack, skinId: mainSkin.avatarPreset }, { userRoot })'));
  assert.ok(index.includes('skinFilePath(resolved.pack, resolved.skin, "avatar")'));
  assert.ok(index.includes('handleSkinRoutes'));
  assert.ok(index.includes('"skinPack"'));
  assert.ok(index.includes('if (avp !== void 0) { outConfig.avatarPreset = cleanAvatarPreset; bodyOwned.add("avatarPreset"); }'), 'сохранение без avatarPreset не сбрасывает выбор');
  assert.ok(index.includes('if (spk !== void 0) { outConfig.skinPack = cleanSkinPack; bodyOwned.add("skinPack"); }'), 'сохранение без skinPack не сбрасывает пакет');
});

test('1.8.0: удаление пакета и визуалы пользовательских реакций подключены в UI и helper', () => {
  const client = src('lib/client.js');
  assert.ok(client.includes('data-valera-pack-delete'), 'крестик удаления пакета');
  assert.ok(client.includes('data-valera-pack-confirm'), 'подтверждение удаления');
  assert.ok(client.includes('Да, удалить') && client.includes('"Нет"'), 'кнопки Да/Нет');
  assert.ok(client.includes('/skins/delete'), 'маршрут удаления');
  assert.ok(client.includes('normalizeReactionVisual'), 'visual с packId проходит санитайзер');
  assert.ok(client.includes("ROUTE_PATH + \"/skin-image?pack=\""), 'клиент показывает реакции пакета через /skin-image');
  const shared = src('runtime/electron-helper/shared-core.js');
  assert.ok(shared.includes('normalizeReactionVisual'), 'shared-core нормализует visual через packId/id');
  const helperVisual = shared.slice(shared.indexOf('function normalizeReactionVisual'), shared.indexOf('function toWorkStatus'));
  assert.ok(helperVisual.includes('rawVisual.packId') && helperVisual.includes('rawVisual.id'), 'shared-core сохраняет packId/id визуала');
  const events = src('runtime/electron-helper/events.js');
  assert.ok(events.includes("BASE + '/skin-image?pack='"), 'electron-helper грузит стикер пакета');
});
