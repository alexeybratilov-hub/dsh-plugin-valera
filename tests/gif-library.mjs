// Отдельная база мемных гифок Валеры: хранение, загрузка/удаление, периодичность,
// пикер с активным пользовательским стикерпаком, HTTP-маршруты и UI/helper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  GIF_INTERVAL_OPTIONS, DEFAULT_GIF_INTERVAL_MS, GIF_MAX_FILE_BYTES, GIF_MAX_BASE64_CHARS,
  gifLibraryDirOf, gifUploadsDirOf, gifIncomingDirOf, gifStateFileOf,
  readGifLibraryState, listGifCatalog, getPickerGifLibrary, addGifUpload,
  deleteGifFromLibrary, restoreBuiltinGifs, updateGifLibrarySettings, findGifForServing,
  validateGifBytes, sanitizeGifTitle, GifLibraryError
} from '../lib/valera-gif-library.js';
import { createGifLibraryRouteService } from '../lib/valera-gif-routes.js';
import { createGifThrottle, createReactionPicker, loadReactionManifest, GIF_MIN_INTERVAL_MS } from '../lib/valera-reactions.js';
import { readCustomPack, packsDirOf } from '../lib/valera-skins.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const capDir = path.join(repo, 'assets', 'capybara');
const src = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');
const gifBytes = fs.readFileSync(path.join(capDir, 'gifs', 'gif-top-01.gif'));
const pngBytes = fs.readFileSync(path.join(capDir, 'avatars', 'calm.png'));
const PREFIX = '/dsh-pet-7340';
const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'valera-gif-lib-'));
const seeded = (seed) => { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; };
const makeService = (userRoot, assetDir = capDir) => createGifLibraryRouteService({ userRoot, assetDir, routePrefix: PREFIX, log: { info() {}, warn() {} } });
const call = (service, rest, method = 'GET', body, query = '') => service.handle({ rest, method, url: new URL('http://localhost' + PREFIX + '/' + rest + query), body: body === undefined ? undefined : JSON.stringify(body) });

function makePack(userRoot, id, count = 4) {
  const dir = path.join(packsDirOf(userRoot), id);
  fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'avatars'), { recursive: true });
  const skins = [];
  for (let n = 1; n <= count; n += 1) {
    const sid = 'skin-' + String(n).padStart(3, '0');
    fs.copyFileSync(path.join(capDir, 'stickers', 'sticker-07.gif'), path.join(dir, 'images', sid + '.gif'));
    fs.copyFileSync(path.join(capDir, 'avatars', 'calm.png'), path.join(dir, 'avatars', sid + '.png'));
    skins.push({ id: sid, name: 'Скин ' + n, image: 'images/' + sid + '.gif', avatar: 'avatars/' + sid + '.png', durationMs: 3000 });
  }
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify({ version: 1, id, title: 'Пакет ' + id, source: 'test', skins }, null, 2));
  return { pack: readCustomPack(dir, id), dir };
}

test('база GIF по умолчанию: 50 встроенных, 3 минуты, включена; отдельный каталог и безопасная отдача', () => {
  const userRoot = tmpRoot();
  try {
    assert.equal(DEFAULT_GIF_INTERVAL_MS, 180000);
    assert.equal(GIF_MIN_INTERVAL_MS, 180000);
    assert.equal(GIF_MAX_BASE64_CHARS % 4, 0);
    assert.deepEqual(GIF_INTERVAL_OPTIONS.map((o) => o.ms), [60000, 180000, 300000, 600000, 900000, 1800000, 3600000]);
    const state = readGifLibraryState(userRoot);
    assert.deepEqual(state, { version: 1, intervalMs: 180000, enabled: true, excluded: [], uploads: [] });
    assert.equal(fs.existsSync(gifLibraryDirOf(userRoot)), false, 'чтение каталога не создаёт файлы');
    const cat = listGifCatalog({ userRoot, assetDir: capDir, routePrefix: PREFIX });
    assert.deepEqual(cat.counts, { builtin: 50, uploaded: 0, hiddenBuiltin: 0, total: 50 });
    assert.deepEqual(cat.settings, { intervalMs: 180000, enabled: true });
    assert.equal(cat.gifs.length, 50);
    for (const g of cat.gifs) {
      assert.match(g.id, /^gif-top-\d{2}$/);
      assert.equal(g.builtin, true);
      assert.equal(g.url, PREFIX + '/meme-gif?id=' + g.id);
      assert.ok(g.title && g.durationMs > 0);
    }
    const hit = findGifForServing(userRoot, 'gif-top-01', { assetDir: capDir });
    assert.ok(hit && fs.existsSync(hit.file));
    assert.equal(hit.contentType, 'image/gif');
    assert.equal(hit.file, path.join(capDir, 'gifs', 'gif-top-01.gif'));
    for (const bad of ['', '../library.json', 'gifs/gif-top-01.gif', 'gif-u-00000000', 'gif-top-99', null, 42]) {
      assert.equal(findGifForServing(userRoot, bad, { assetDir: capDir }), null, 'плохой id: ' + bad);
    }
    assert.equal(validateGifBytes(gifBytes).ok, true);
    assert.equal(validateGifBytes(pngBytes).ok, false);
    assert.equal(validateGifBytes(Buffer.from('GIF89a')).ok, false, 'слишком короткий заголовок');
    assert.equal(sanitizeGifTitle('../../Мой мем.gif'), 'Мой мем');
    assert.equal(sanitizeGifTitle('  ..\\папка\\кот.gif  '), 'кот');
    assert.ok(Array.from(sanitizeGifTitle('я'.repeat(100))).length <= 60);
  } finally { fs.rmSync(userRoot, { recursive: true, force: true }); }
});

test('загрузка гифки: проверка GIF, безопасное хранение по id, удаление файла; битый state не ломает базу', () => {
  const userRoot = tmpRoot();
  try {
    assert.throws(() => addGifUpload(userRoot, { name: 'Не гифка.gif', bytes: pngBytes }), (e) => e instanceof GifLibraryError && e.reason === 'bad-format');
    assert.throws(() => addGifUpload(userRoot, { name: 'Пусто.gif', bytes: Buffer.alloc(0) }), (e) => e instanceof GifLibraryError && e.reason === 'bad-format');
    assert.throws(() => addGifUpload(userRoot, { name: 'Огромная.gif', bytes: Buffer.alloc(GIF_MAX_FILE_BYTES + 1, 0x47) }), (e) => e instanceof GifLibraryError && e.reason === 'too-large');
    assert.equal(fs.existsSync(gifLibraryDirOf(userRoot)), false, 'отклонённые файлы не создают базу');

    const up = addGifUpload(userRoot, { name: '../../Мой мем.gif', bytes: gifBytes });
    assert.match(up.id, /^gif-u-[a-f0-9]{12}$/);
    assert.equal(up.title, 'Мой мем');
    assert.equal(up.builtin, false);
    assert.equal(up.description, 'Мой мем');
    assert.equal(up.size, gifBytes.length);
    const abs = path.join(gifUploadsDirOf(userRoot), up.id + '.gif');
    assert.equal(fs.existsSync(abs), true, 'файл лежит отдельно от skin-packs');
    assert.deepEqual(fs.readFileSync(abs), gifBytes);
    assert.equal(fs.existsSync(path.join(packsDirOf(userRoot), up.id)), false);
    const saved = JSON.parse(fs.readFileSync(gifStateFileOf(userRoot), 'utf8'));
    assert.equal(saved.version, 1);
    assert.equal(saved.uploads.length, 1);
    assert.equal(saved.uploads[0].file, 'uploads/' + up.id + '.gif');
    assert.equal(saved.uploads[0].name, 'Мой мем');
    let cat = listGifCatalog({ userRoot, assetDir: capDir, routePrefix: PREFIX });
    assert.deepEqual(cat.counts, { builtin: 50, uploaded: 1, hiddenBuiltin: 0, total: 51 });
    assert.deepEqual(cat.gifs.map((g) => g.id), [up.id, ...cat.gifs.filter((g) => g.builtin).map((g) => g.id)], 'загруженные идут первыми, чтобы быть видны в меню');
    assert.equal(cat.gifs[0].url, PREFIX + '/meme-gif?id=' + up.id);
    const served = findGifForServing(userRoot, up.id, { assetDir: capDir });
    assert.equal(served.file, path.resolve(abs));
    assert.equal(served.contentType, 'image/gif');

    const second = addGifUpload(userRoot, { name: 'Второй.gif', bytes: gifBytes });
    assert.notEqual(second.id, up.id);
    const del = deleteGifFromLibrary(userRoot, up.id, { assetDir: capDir });
    assert.deepEqual(del, { deleted: up.id, builtin: false, hidden: false });
    assert.equal(fs.existsSync(abs), false, 'файл удалён с диска');
    assert.equal(fs.existsSync(path.join(gifUploadsDirOf(userRoot), second.id + '.gif')), true, 'чужая гифка не тронута');
    assert.throws(() => deleteGifFromLibrary(userRoot, up.id, { assetDir: capDir }), (e) => e instanceof GifLibraryError && e.reason === 'not-found');
    for (const bad of ['', '../library.json', '../../assets/logo', null]) {
      assert.throws(() => deleteGifFromLibrary(userRoot, bad, { assetDir: capDir }), (e) => e instanceof GifLibraryError && e.reason === 'bad-id');
    }
    cat = listGifCatalog({ userRoot, assetDir: capDir, routePrefix: PREFIX });
    assert.deepEqual(cat.counts, { builtin: 50, uploaded: 1, hiddenBuiltin: 0, total: 51 });

    // Битый library.json: чтение возвращает дефолты; записи с путями вне uploads отбрасываются.
    fs.writeFileSync(gifStateFileOf(userRoot), '{not json');
    assert.equal(readGifLibraryState(userRoot).intervalMs, 180000);
    fs.writeFileSync(gifStateFileOf(userRoot), JSON.stringify({
      version: 1, intervalMs: 12345, enabled: 'yes', excluded: ['gif-top-01', '../evil', 'gif-top-01', 'gif-top-03'],
      uploads: [
        { id: 'gif-u-aaaaaaaaaaaa', name: 'ok', file: 'uploads/gif-u-aaaaaaaaaaaa.gif' },
        { id: 'gif-u-bbbbbbbbbbbb', name: 'evil', file: '../library.json' },
        { id: 'gif-u-cccccccccccc', name: 'wrongname', file: 'uploads/gif-u-dddddddddddd.gif' },
        { id: '../gif-u-eeeeeeeeeeee', name: 'badid', file: 'uploads/gif-u-eeeeeeeeeeee.gif' }
      ]
    }));
    const parsed = readGifLibraryState(userRoot);
    assert.equal(parsed.intervalMs, 180000, 'недопустимый интервал → дефолт');
    assert.equal(parsed.enabled, true, 'enabled не boolean → true');
    assert.deepEqual(parsed.excluded, ['gif-top-01', 'gif-top-03']);
    assert.deepEqual(parsed.uploads.map((u) => u.id), ['gif-u-aaaaaaaaaaaa']);
    assert.equal(GIF_MAX_FILE_BYTES, 20 * 1024 * 1024);
  } finally { fs.rmSync(userRoot, { recursive: true, force: true }); }
});

test('встроенные гифки: скрытие в базе и возврат, файлы в assets не удаляются', () => {
  const userRoot = tmpRoot();
  try {
    const sourceFile = path.join(capDir, 'gifs', 'gif-top-01.gif');
    const before = fs.statSync(sourceFile).size;
    const res = deleteGifFromLibrary(userRoot, 'gif-top-01', { assetDir: capDir });
    assert.deepEqual(res, { deleted: 'gif-top-01', builtin: true, hidden: true });
    let cat = listGifCatalog({ userRoot, assetDir: capDir, routePrefix: PREFIX });
    assert.deepEqual(cat.counts, { builtin: 49, uploaded: 0, hiddenBuiltin: 1, total: 49 });
    assert.equal(cat.gifs.some((g) => g.id === 'gif-top-01'), false);
    assert.equal(fs.existsSync(sourceFile), true, 'файл встроенной гифки остался на месте');
    assert.equal(fs.statSync(sourceFile).size, before);
    const lib = getPickerGifLibrary({ userRoot, assetDir: capDir });
    assert.equal(lib.gifs.some((g) => g.id === 'gif-top-01'), false);
    assert.equal(lib.gifs.length, 49);
    assert.equal(lib.enabled, true);
    assert.equal(lib.intervalMs, 180000);
    // повторное скрытие идемпотентно
    assert.equal(deleteGifFromLibrary(userRoot, 'gif-top-01', { assetDir: capDir }).hidden, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(gifStateFileOf(userRoot), 'utf8')).excluded, ['gif-top-01']);
    assert.equal(deleteGifFromLibrary(userRoot, 'gif-top-02', { assetDir: capDir }).hidden, true);
    assert.equal(readGifLibraryState(userRoot).excluded.length, 2);
    assert.deepEqual(restoreBuiltinGifs(userRoot), { restored: 2 });
    cat = listGifCatalog({ userRoot, assetDir: capDir, routePrefix: PREFIX });
    assert.deepEqual(cat.counts, { builtin: 50, uploaded: 0, hiddenBuiltin: 0, total: 50 });
    assert.deepEqual(restoreBuiltinGifs(userRoot), { restored: 0 });
    assert.throws(() => deleteGifFromLibrary(userRoot, 'gif-top-99', { assetDir: capDir }), (e) => e instanceof GifLibraryError && e.reason === 'not-found');
  } finally { fs.rmSync(userRoot, { recursive: true, force: true }); }
});

test('настройки периодичности и включения: только допустимые значения, сохраняются в library.json', () => {
  const userRoot = tmpRoot();
  try {
    assert.throws(() => updateGifLibrarySettings(userRoot, {}), (e) => e instanceof GifLibraryError && e.reason === 'bad-request');
    assert.throws(() => updateGifLibrarySettings(userRoot, { intervalMs: 12345 }), (e) => e instanceof GifLibraryError && e.reason === 'bad-interval');
    assert.throws(() => updateGifLibrarySettings(userRoot, { intervalMs: '600000' }), (e) => e instanceof GifLibraryError && e.reason === 'bad-interval');
    assert.throws(() => updateGifLibrarySettings(userRoot, { enabled: 'false' }), (e) => e instanceof GifLibraryError && e.reason === 'bad-enabled');
    assert.equal(fs.existsSync(gifStateFileOf(userRoot)), false, 'ошибки не пишут state');
    for (const opt of GIF_INTERVAL_OPTIONS) {
      const settings = updateGifLibrarySettings(userRoot, { intervalMs: opt.ms });
      assert.equal(settings.intervalMs, opt.ms);
      assert.equal(readGifLibraryState(userRoot).intervalMs, opt.ms);
    }
    assert.deepEqual(updateGifLibrarySettings(userRoot, { intervalMs: 600000, enabled: false }), { intervalMs: 600000, enabled: false });
    const onDisk = JSON.parse(fs.readFileSync(gifStateFileOf(userRoot), 'utf8'));
    assert.equal(onDisk.intervalMs, 600000);
    assert.equal(onDisk.enabled, false);
    const cat = listGifCatalog({ userRoot, assetDir: capDir, routePrefix: PREFIX });
    assert.deepEqual(cat.settings, { intervalMs: 600000, enabled: false });
    assert.equal(cat.gifs.length, 50, 'выключение не удаляет гифки из базы');
    assert.deepEqual(updateGifLibrarySettings(userRoot, { enabled: true }), { intervalMs: 600000, enabled: true });
  } finally { fs.rmSync(userRoot, { recursive: true, force: true }); }
});

test('троттлинг GIF: динамический интервал применяется сразу, Infinity при выключении, state переживает перезапуск', () => {
  const dir = tmpRoot();
  try {
    let interval = 180000;
    let now = 10_000_000;
    const stateFile = path.join(dir, 'valera-gif-throttle.json');
    const t = createGifThrottle({ intervalMs: () => interval, stateFile, now: () => now });
    assert.equal(t.intervalMs, 180000);
    assert.equal(t.canShowGif(), true, 'первая гифка разрешена');
    t.markGifShown('gif-top-01');
    assert.equal(t.canShowGif(now + 179999), false);
    assert.equal(t.canShowGif(now + 180000), true);
    interval = 60000;
    assert.equal(t.intervalMs, 60000, 'новый интервал читается без пересоздания');
    assert.equal(t.canShowGif(now + 59999), false);
    assert.equal(t.canShowGif(now + 60000), true);
    assert.equal(t.state().intervalMs, 60000);
    assert.equal(t.state().remainingMs, 60000);
    interval = Infinity;
    assert.equal(t.canShowGif(now + 10_000_000_000), false, 'выключенные GIF не показываются');
    assert.equal(t.remainingMs(now), Infinity);
    assert.equal(t.state().intervalMs, Infinity);
    t.markGifShown('gif-u-aaaaaaaaaaaa');
    const persisted = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(persisted.lastGifId, 'gif-u-aaaaaaaaaaaa');
    assert.equal(persisted.lastGifAt, now);
    assert.equal(persisted.intervalMs, null, 'Infinity не пишется как нечисловое значение');
    interval = 60000;
    assert.equal(t.canShowGif(now + 60000), true);
    // Перезапуск: lastGifAt/lastGifId восстанавливаются из файла.
    now = now + 10_000;
    const t2 = createGifThrottle({ intervalMs: () => 180000, stateFile, now: () => now });
    assert.equal(t2.canShowGif(), false);
    assert.equal(t2.canShowGif(now + 170000), true);
    // Старый числовой API совместим.
    const legacy = createGifThrottle({ intervalMs: 1234, now: () => 5000 });
    assert.equal(legacy.intervalMs, 1234);
    assert.equal(legacy.canShowGif(5000), true);
    assert.equal(legacy.state().remainingMs, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('пикер с пользовательским стикерпаком и базой GIF: чередует стикеры и мемы, выбранная вручную гифка отдаётся как gifId', () => {
  const userRoot = tmpRoot();
  try {
    const { pack } = makePack(userRoot, 'cat-pack', 4);
    const up = addGifUpload(userRoot, { name: 'Мой мем.gif', bytes: gifBytes });
    let now = 50_000_000;
    const settingsNow = () => listGifCatalog({ userRoot, assetDir: capDir }).settings;
    const throttle = createGifThrottle({ intervalMs: () => { const s = settingsNow(); return s.enabled ? s.intervalMs : Infinity; }, now: () => now });
    const picker = createReactionPicker({
      random: seeded(20261225), gifThrottle: throttle, routePrefix: PREFIX,
      getGifLibrary: () => getPickerGifLibrary({ userRoot, assetDir: capDir, routePrefix: PREFIX }),
      getActivePack: () => ({ pack, skin: pack.skins[0] }),
    });
    const packs = packsDirOf(userRoot);
    assert.ok(fs.existsSync(packs) && pack.reactions.greeting.length === 3);
    // 1) Первый выбор — стикер, второй — GIF, затем троттлинг возвращает стикеры.
    let r = picker.choose('Привет, как дела?', { bindingId: 'greeting' });
    assert.equal(r.kind, 'sticker');
    assert.equal(r.packId, 'cat-pack');
    assert.ok(pack.reactions.greeting.includes(r.id));
    r = picker.choose('Привет, как дела?', { bindingId: 'greeting' });
    assert.equal(r.kind, 'gif');
    assert.equal(r.bindingId, 'greeting');
    assert.equal(r.packId, undefined, 'GIF не притворяется стикером пакета');
    assert.ok(['gif-top-01', 'gif-top-02', up.id].includes(r.id), r.id);
    if (r.id === up.id) assert.equal(r.gifId, up.id);
    else {
      assert.equal(r.file, 'gifs/' + r.id + '.gif');
      assert.equal(r.url, PREFIX + '/capybara/gifs/' + r.id + '.gif');
      assert.equal(r.gifId, undefined);
    }
    r = picker.choose('Привет, как дела?', { bindingId: 'greeting' });
    assert.equal(r.kind, 'sticker', 'в пределах интервала вместо гифки стикер');
    r = picker.choose('Привет, как дела?', { bindingId: 'greeting' });
    assert.equal(r.kind, 'sticker', 'троттлинг не даёт GIF сразу после стикера в интервале');
    now += 180000;
    r = picker.choose('Привет, как дела?', { bindingId: 'greeting' });
    assert.equal(r.kind, 'gif', 'через 3 минуты GIF снова доступен');
    // 2) random → 0.999 выбирает последний кандидат — загруженную гифку.
    const upPicker = createReactionPicker({
      random: () => 0.999, gifThrottle: createGifThrottle({ intervalMs: () => 60000, now: () => now }), routePrefix: PREFIX,
      getGifLibrary: () => getPickerGifLibrary({ userRoot, assetDir: capDir, routePrefix: PREFIX }),
      getActivePack: () => ({ pack, skin: pack.skins[0] }),
    });
    const kinds = [];
    let uploadedSeen = 0;
    let builtinSeen = 0;
    for (let i = 0; i < 6; i += 1) {
      const x = upPicker.choose('Привет', { bindingId: 'greeting' });
      kinds.push(x.kind);
      if (x.kind === 'gif') {
        assert.equal(x.packId, undefined);
        if (x.gifId) {
          assert.equal(x.gifId, up.id);
          assert.equal(x.id, up.id);
          assert.equal(x.url, PREFIX + '/meme-gif?id=' + up.id);
          assert.equal(x.description, 'Мой мем');
          assert.equal(x.file, undefined);
          assert.equal(x.durationMs, 3000);
          uploadedSeen += 1;
        } else {
          assert.equal(x.file, 'gifs/' + x.id + '.gif');
          assert.equal(x.url, PREFIX + '/capybara/gifs/' + x.id + '.gif');
          builtinSeen += 1;
        }
      }
      now += 61000;
    }
    assert.ok(uploadedSeen >= 1, 'загруженная гифка появляется в ответах пользовательского пакета');
    assert.ok(builtinSeen >= 1, 'встроенные мемные гифки тоже вернулись');
    assert.ok(kinds.includes('sticker') && kinds.includes('gif'));
    for (let i = 1; i < kinds.length; i += 1) assert.notEqual(kinds[i], kinds[i - 1], 'стикер и GIF чередуются: ' + kinds.join(','));
    // 3) Выключение GIF в настройках → только стикеры пакета; включение возвращает.
    updateGifLibrarySettings(userRoot, { enabled: false });
    const offPicker = createReactionPicker({
      random: seeded(7), gifThrottle: createGifThrottle({ intervalMs: () => { const s = settingsNow(); return s.enabled ? s.intervalMs : Infinity; }, now: () => now }), routePrefix: PREFIX,
      getGifLibrary: () => getPickerGifLibrary({ userRoot, assetDir: capDir, routePrefix: PREFIX }),
      getActivePack: () => ({ pack, skin: pack.skins[0] }),
    });
    for (let i = 0; i < 8; i += 1) {
      const x = offPicker.choose('Привет', { bindingId: 'greeting' });
      assert.equal(x.kind, 'sticker');
      assert.equal(x.packId, 'cat-pack');
      now += 10 * 60 * 1000;
    }
    updateGifLibrarySettings(userRoot, { enabled: true, intervalMs: 60000 });
    const back = [];
    for (let i = 0; i < 6; i += 1) {
      back.push(offPicker.choose('Привет', { bindingId: 'greeting' }).kind);
      now += 61000;
    }
    assert.ok(back.includes('gif'), 'после включения GIF снова появляются: ' + back.join(','));
    assert.ok(back.includes('sticker'));
  } finally { fs.rmSync(userRoot, { recursive: true, force: true }); }
});

test('пикер со встроенным пакетом уважает скрытые и загруженные гифки; без базы поведение прежнее', () => {
  const userRoot = tmpRoot();
  try {
    const up = addGifUpload(userRoot, { name: 'Свежая гифка.gif', bytes: gifBytes });
    deleteGifFromLibrary(userRoot, 'gif-top-01', { assetDir: capDir });
    deleteGifFromLibrary(userRoot, 'gif-top-02', { assetDir: capDir });
    let now = 90_000_000;
    const picker = createReactionPicker({
      random: seeded(11), routePrefix: PREFIX,
      gifThrottle: createGifThrottle({ intervalMs: () => 60000, now: () => now }),
      getGifLibrary: () => getPickerGifLibrary({ userRoot, assetDir: capDir, routePrefix: PREFIX }),
    });
    const seen = new Set();
    let prev = '';
    for (let i = 0; i < 20; i += 1) {
      const r = picker.choose('Привет', { bindingId: 'greeting' });
      assert.ok(r.kind === 'sticker' || r.kind === 'gif');
      assert.notEqual(r.id, prev, 'немедленный повтор');
      prev = r.id;
      if (r.kind === 'gif') {
        seen.add(r.id);
        assert.notEqual(r.id, 'gif-top-01', 'скрытая gif-top-01 не выбирается');
        assert.notEqual(r.id, 'gif-top-02', 'скрытая gif-top-02 не выбирается');
        if (r.id === up.id) assert.equal(r.gifId, up.id);
        else assert.equal(r.file, 'gifs/' + r.id + '.gif');
      }
      now += 61000;
    }
    assert.ok(seen.has(up.id), 'загруженная гифка участвует в ротации встроенного пакета');
    // Без getGifLibrary — ровно прежний режим (все 50 встроенных, без загруженных).
    const legacy = createReactionPicker({ random: seeded(11), gifThrottle: null });
    const legacyGifIds = new Set();
    for (let i = 0; i < 30; i += 1) {
      const r = legacy.choose('Привет', { bindingId: 'greeting' });
      if (r.kind === 'gif') legacyGifIds.add(r.id);
    }
    assert.ok(legacyGifIds.has('gif-top-01'), 'старый пикер без базы использует манифест как раньше');
  } finally { fs.rmSync(userRoot, { recursive: true, force: true }); }
});

test('HTTP-маршруты базы GIF: каталог, чанкованная и одиночная загрузка, отдача, удаление, настройки, восстановление', async () => {
  const userRoot = tmpRoot();
  try {
    const service = makeService(userRoot);
    let res = await call(service, 'meme-gifs');
    assert.equal(res.kind, 'json');
    assert.equal(res.obj.ok, true);
    assert.equal(res.obj.gifs.length, 50);
    assert.deepEqual(res.obj.settings, { intervalMs: 180000, enabled: true });
    assert.equal(res.obj.intervalOptions.length, 7);
    assert.equal(res.obj.limits.maxFileBytes, GIF_MAX_FILE_BYTES);

    // Чанкованная загрузка: init → files → complete.
    const half = Math.floor(gifBytes.length / 2);
    res = await call(service, 'meme-gifs/uploads', 'POST', { name: 'Кот в сапогах.gif' });
    assert.equal(res.obj.ok, true, JSON.stringify(res.obj));
    const uploadId = res.obj.upload.id;
    assert.match(uploadId, /^[a-f0-9]{24}$/);
    res = await call(service, 'meme-gifs/uploads/' + uploadId + '/files', 'POST', { offset: 0, base64: gifBytes.subarray(0, half).toString('base64') });
    assert.equal(res.obj.ok, true, JSON.stringify(res.obj));
    assert.equal(res.obj.received, half);
    assert.equal(res.obj.nextOffset, half);
    res = await call(service, 'meme-gifs/uploads/' + uploadId + '/files', 'POST', { offset: 0, base64: gifBytes.subarray(half).toString('base64') });
    assert.equal(res.obj.ok, false);
    assert.equal(res.obj.reason, 'bad-offset');
    res = await call(service, 'meme-gifs/uploads/' + uploadId + '/files', 'POST', { offset: half, base64: gifBytes.subarray(half).toString('base64') });
    assert.equal(res.obj.ok, true, JSON.stringify(res.obj));
    assert.equal(res.obj.received, gifBytes.length);
    res = await call(service, 'meme-gifs/uploads/' + uploadId + '/complete', 'POST', { name: 'Кот в сапогах.gif' });
    assert.equal(res.obj.ok, true, JSON.stringify(res.obj));
    const uploaded = res.obj.gif;
    assert.match(uploaded.id, /^gif-u-[a-f0-9]{12}$/);
    assert.equal(uploaded.title, 'Кот в сапогах');
    assert.equal(uploaded.builtin, false);
    assert.equal(res.obj.catalog.counts.uploaded, 1);
    assert.equal(res.obj.catalog.counts.total, 51);
    assert.deepEqual(fs.readdirSync(gifIncomingDirOf(userRoot)), [], 'временный .part удалён после complete');
    assert.deepEqual(fs.readFileSync(path.join(gifUploadsDirOf(userRoot), uploaded.id + '.gif')), gifBytes);

    // Отдача файлов.
    res = await call(service, 'meme-gif', 'GET', undefined, '?id=gif-top-01');
    assert.equal(res.kind, 'file');
    assert.equal(res.contentType, 'image/gif');
    assert.equal(res.file, path.join(capDir, 'gifs', 'gif-top-01.gif'));
    res = await call(service, 'meme-gif', 'GET', undefined, '?id=' + uploaded.id);
    assert.equal(res.kind, 'file');
    assert.equal(res.contentType, 'image/gif');
    assert.deepEqual(fs.readFileSync(res.file), gifBytes);
    res = await call(service, 'meme-gif', 'GET', undefined, '?id=../library.json');
    assert.equal(res.kind, 'text');
    assert.equal(res.status, 404);
    res = await call(service, 'meme-gif', 'GET', undefined, '?id=gif-u-000000000000');
    assert.equal(res.status, 404);
    res = await call(service, 'meme-gif', 'POST', {});
    assert.equal(res.obj.ok, false);

    // Одиночная загрузка и отказы.
    res = await call(service, 'meme-gifs/upload', 'POST', { name: 'Раз и готово.gif', base64: gifBytes.toString('base64') });
    assert.equal(res.obj.ok, true, JSON.stringify(res.obj));
    const oneShot = res.obj.gif;
    assert.equal(oneShot.title, 'Раз и готово');
    assert.equal(res.obj.catalog.counts.uploaded, 2);
    res = await call(service, 'meme-gifs/upload', 'POST', { name: 'Подделка.gif', base64: pngBytes.toString('base64') });
    assert.equal(res.obj.ok, false);
    assert.equal(res.obj.reason, 'bad-format');
    res = await call(service, 'meme-gifs/upload', 'POST', { name: 'Мусор.gif', base64: '!!!notbase64!!!' });
    assert.equal(res.obj.ok, false);
    assert.equal(res.obj.reason, 'bad-data');
    assert.equal((await call(service, 'meme-gifs/upload', 'GET')).obj.ok, false);
    res = await call(service, 'meme-gifs/uploads/aaaaaaaaaaaaaaaa/files', 'POST', { offset: 0, base64: gifBytes.toString('base64') });
    assert.equal(res.obj.ok, false);
    assert.equal(res.obj.reason, 'not-found');
    res = await call(service, 'meme-gifs/uploads', 'POST', { name: 'Пустая.gif' });
    const emptyId = res.obj.upload.id;
    res = await call(service, 'meme-gifs/uploads/' + emptyId + '/complete', 'POST', {});
    assert.equal(res.obj.ok, false);
    assert.equal(res.obj.reason, 'bad-format');
    assert.equal(fs.existsSync(path.join(gifIncomingDirOf(userRoot), emptyId + '.part')), false, 'недогруз очищен при ошибке');

    // Удаление пользовательской и скрытие встроенной.
    res = await call(service, 'meme-gifs/delete', 'POST', { id: uploaded.id });
    assert.equal(res.obj.ok, true, JSON.stringify(res.obj));
    assert.equal(res.obj.deleted, uploaded.id);
    assert.equal(res.obj.builtin, false);
    assert.equal(fs.existsSync(path.join(gifUploadsDirOf(userRoot), uploaded.id + '.gif')), false);
    assert.equal(res.obj.catalog.counts.uploaded, 1);
    res = await call(service, 'meme-gifs/delete', 'POST', { id: oneShot.id });
    assert.equal(res.obj.ok, true);
    res = await call(service, 'meme-gifs/delete', 'POST', { id: 'gif-top-05' });
    assert.equal(res.obj.ok, true);
    assert.equal(res.obj.builtin, true);
    assert.equal(res.obj.catalog.counts.builtin, 49);
    assert.equal(res.obj.catalog.counts.hiddenBuiltin, 1);
    assert.equal(fs.existsSync(path.join(capDir, 'gifs', 'gif-top-05.gif')), true);
    res = await call(service, 'meme-gifs/delete', 'POST', { id: '../../library.json' });
    assert.equal(res.obj.ok, false);
    assert.equal(res.obj.reason, 'bad-id');
    res = await call(service, 'meme-gifs/restore', 'POST', {});
    assert.equal(res.obj.ok, true);
    assert.equal(res.obj.restored, 1);
    assert.equal(res.obj.catalog.counts.builtin, 50);
    assert.equal(res.obj.catalog.counts.hiddenBuiltin, 0);

    // Настройки.
    res = await call(service, 'meme-gifs/settings', 'POST', { intervalMs: 600000 });
    assert.equal(res.obj.ok, true, JSON.stringify(res.obj));
    assert.deepEqual(res.obj.settings, { intervalMs: 600000, enabled: true });
    assert.equal(res.obj.catalog.settings.intervalMs, 600000);
    res = await call(service, 'meme-gifs/settings', 'POST', { enabled: false });
    assert.deepEqual(res.obj.settings, { intervalMs: 600000, enabled: false });
    res = await call(service, 'meme-gifs/settings', 'POST', { intervalMs: 7 });
    assert.equal(res.obj.ok, false);
    assert.equal(res.obj.reason, 'bad-interval');
    res = await call(service, 'meme-gifs/settings', 'GET');
    assert.equal(res.obj.ok, false);
    res = await call(service, 'meme-gifs/unknown', 'POST', {});
    assert.equal(res.obj.ok, false);
    assert.equal(res.status, 404);
  } finally { fs.rmSync(userRoot, { recursive: true, force: true }); }
});

test('UI, клиент и helper: портрет открывает меню, вкладки стикерпаков/гифок, загрузка/удаление/периодичность и показ gifId', () => {
  const client = src('lib/client.js');
  for (const marker of [
    '"data-valera-portrait": "main"', 'props.onAppearance?.()', 'onAppearance: () => setAppearanceOpen((v) => !v)', 'appearanceOpen',
    'data-valera-appearance-menu', 'data-valera-appearance-tab', '"Стикерпаки ("', '"Мемные гифки ("',
    'data-valera-gif-panel', 'data-valera-gif-upload', 'data-valera-gif-upload-input', 'data-valera-gif-item', 'data-valera-gif-delete',
    'data-valera-gif-confirm', 'data-valera-gif-delete-yes', 'data-valera-gif-delete-no', 'data-valera-gif-interval', 'data-valera-gif-enabled', 'data-valera-gif-restore',
    'ROUTE_PATH + "/meme-gifs"', 'ROUTE_PATH + "/meme-gifs/uploads"', '"/files"', '"/complete"', 'ROUTE_PATH + "/meme-gifs/settings"', 'ROUTE_PATH + "/meme-gifs/delete"',
    'data-valera-pack', 'data-valera-visual', 'data-valera-pack-delete', 'Да, удалить'
  ]) assert.ok(client.includes(marker), 'client.js: ' + marker);
  assert.ok(client.includes('rawVisual.gifId'), 'санитайзер клиента пропускает gifId');
  assert.ok(client.includes('ROUTE_PATH + "/meme-gif?id=" + encodeURIComponent(visual.gifId)'), 'клиент показывает загруженную гифку через /meme-gif');
  assert.ok(client.includes('ROUTE_PATH + "/meme-gif?id=" + encodeURIComponent(gif.id)'), 'превью базы гифок идёт через /meme-gif');
  const vis = client.slice(client.indexOf('function normalizeReactionVisual'), client.indexOf('function toWorkStatus'));
  assert.ok(vis.includes('gifId: rawVisual.gifId') && vis.includes('kind: "gif"'));
  assert.ok(vis.includes('/^(stickers|gifs)\\/[A-Za-z0-9._-]+$/.test(rawVisual.file)'), 'поле file по-прежнему ограничено встроенными путями');
  const shared = src('runtime/electron-helper/shared-core.js');
  const helperVis = shared.slice(shared.indexOf('function normalizeReactionVisual'), shared.indexOf('function toWorkStatus'));
  assert.ok(helperVis.includes('rawVisual.gifId') && helperVis.includes('gifId: rawVisual.gifId'), 'shared-core пропускает gifId');
  const events = src('runtime/electron-helper/events.js');
  assert.ok(events.includes("BASE + '/meme-gif?id=' + encodeURIComponent(visual.gifId)"), 'events.js грузит загруженную гифку');
  const index = src('lib/index.js');
  assert.ok(index.includes("import { getPickerGifLibrary, readGifLibrarySettings } from './valera-gif-library.js';"));
  assert.ok(index.includes("import { createGifLibraryRouteService } from './valera-gif-routes.js';"));
  assert.ok(index.includes('function handleGifLibraryRoutes(deps, input)'));
  assert.ok(index.includes('handleGifLibraryRoutes,'));
  assert.ok(index.includes('getGifLibrary: currentGifLibrary,'), 'пикер получает отдельную базу гифок');
  assert.ok(index.includes('getPickerGifLibrary({ userRoot: currentPetDataDir(dshHomeDir()), routePrefix: ROUTE_SEGMENT })'));
  assert.ok(index.includes('readGifLibrarySettings(currentPetDataDir(dshHomeDir()))'));
  assert.ok(index.includes('return settings.enabled ? settings.intervalMs : Infinity;'), 'выключенные GIF → Infinity для троттлинга');
  assert.ok(/createGifThrottle\(\{[\s\S]{0,600}intervalMs: \(\) =>/.test(index), 'интервал троттлинга читается динамически');
});
