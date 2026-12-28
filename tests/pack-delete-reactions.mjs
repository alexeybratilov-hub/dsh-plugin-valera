// Скин-паки 1.8.0: удаление пользовательского пакета, реакции из активного пакета, UI/helper для визуалов пакета.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PACK_REACTION_IDS, autoAssignPackReactions, normalizePackReactions, readCustomPack,
  packsDirOf, listSkinPacks, resolveActiveSkin
} from '../lib/valera-skins.js';
import { createReactionPicker, loadReactionManifest } from '../lib/valera-reactions.js';
import { createSkinImporter } from '../lib/valera-skin-import.js';
import { createSkinRouteService } from '../lib/valera-skin-routes.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const capDir = path.join(repo, 'assets', 'capybara');
const src = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');
const tmpRoot = () => fs.mkdtempSync(path.join(repo, '.tmp-pack-delete-test-'));
function seeded(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

function makePack(userRoot, id, count = 5, extra = {}) {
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
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify({ version: 1, id, title: 'Пакет ' + id, source: 'test', skins, ...extra }, null, 2));
  return { dir, skins };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitJob(imp, id, ms = 180000) {
  const t0 = Date.now();
  let st = null;
  while (Date.now() - t0 < ms) {
    st = imp.getStatus(id);
    if (st.state === 'done' || st.state === 'error') return st;
    await sleep(300);
  }
  return st;
}
function uploadBuffer(imp, id, name, buf) {
  for (let off = 0; off < buf.length; off += 500000) {
    imp.receiveUploadFile(id, { name, offset: off, base64: buf.subarray(off, off + 500000).toString('base64') });
  }
}

test('пакеты: автоназначение реакций — 16 привязок, 2–3 своих стикера, neutral все, детерминировано', () => {
  assert.equal(PACK_REACTION_IDS.length, 16);
  const ids = ['skin-001', 'skin-002', 'skin-003', 'skin-004', 'skin-005'];
  const a = autoAssignPackReactions('pack-demo', ids);
  const b = autoAssignPackReactions('pack-demo', ids);
  assert.deepEqual(a, b, 'одинаковый packId+скины дают одинаковое назначение');
  assert.deepEqual(Object.keys(a).sort(), [...PACK_REACTION_IDS].sort());
  assert.deepEqual(a.neutral, ids, 'neutral чередует все стикеры пакета');
  for (const bindingId of PACK_REACTION_IDS) {
    if (bindingId === 'neutral') continue;
    const pool = a[bindingId];
    assert.ok(Array.isArray(pool) && pool.length === 3, bindingId + ' pool size');
    assert.equal(new Set(pool).size, pool.length, bindingId + ' unique');
    for (const id of pool) assert.ok(ids.includes(id), bindingId + ' чужой стикер ' + id);
  }
  const two = autoAssignPackReactions('pack-two', ['skin-001', 'skin-002']);
  for (const bindingId of PACK_REACTION_IDS) assert.deepEqual([...two[bindingId]].sort(), ['skin-001', 'skin-002'], bindingId);
  const one = autoAssignPackReactions('pack-one', ['skin-001']);
  for (const bindingId of PACK_REACTION_IDS) assert.deepEqual(one[bindingId], ['skin-001'], bindingId);
  assert.deepEqual(autoAssignPackReactions('empty', []), {});
});

test('пакеты: старый pack.json без reactions получает назначение при чтении, ручные привязки валидируются', () => {
  const userRoot = tmpRoot();
  try {
    const { dir } = makePack(userRoot, 'old-pack', 5);
    const old = readCustomPack(dir, 'old-pack');
    assert.deepEqual(old.reactions, autoAssignPackReactions('old-pack', old.skins.map((s) => s.id)));
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'pack.json'), 'utf8'));
    raw.reactions = { greeting: ['skin-001', 'skin-002', 'bad-id', 'skin-001'], approval: [], food: ['skin-001'], neutral: ['skin-002'] };
    fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify(raw));
    const edited = readCustomPack(dir, 'old-pack');
    assert.deepEqual(edited.reactions.greeting, ['skin-001', 'skin-002'], 'невалидные/дубли отфильтрованы');
    assert.equal(edited.reactions.approval.length, 3, 'пустая привязка заменена авто');
    assert.equal(new Set(edited.reactions.approval).size, 3);
    assert.deepEqual(edited.reactions.neutral, edited.skins.map((s) => s.id), 'neutral всегда все скины');
    assert.ok(edited.reactions.food.length >= 2 && edited.reactions.food[0] === 'skin-001', 'одиночный ручной пул дополнен до пары');
    assert.equal(new Set(edited.reactions.food).size, edited.reactions.food.length);
    for (const b of Object.values(edited.reactions)) assert.ok(b.length >= 2 && b.length <= 3 || b === edited.reactions.neutral && b.length === 5);
    assert.deepEqual(normalizePackReactions(null, 'x', ['skin-001']).neutral, ['skin-001']);
  } finally { fs.rmSync(userRoot, { recursive: true, force: true }); }
});

test('импорт: новый пакет сохраняет reactions в pack.json', async () => {
  const userRoot = tmpRoot();
  try {
    const imp = createSkinImporter({ userRoot, log: { info() {}, warn() {}, error() {} } });
    const job = imp.createUploadImport('Пакет с реакциями');
    uploadBuffer(imp, job.id, 'first.gif', fs.readFileSync(path.join(capDir, 'stickers', 'sticker-07.gif')));
    uploadBuffer(imp, job.id, 'second.png', fs.readFileSync(path.join(capDir, 'avatars', 'smirk.png')));
    imp.completeUpload(job.id);
    const st = await waitJob(imp, job.id);
    assert.equal(st.state, 'done', st.message + ' ' + JSON.stringify(st.warnings));
    const raw = JSON.parse(fs.readFileSync(path.join(packsDirOf(userRoot), st.packId, 'pack.json'), 'utf8'));
    assert.ok(raw.reactions && Object.keys(raw.reactions).length === 16, 'reactions записаны в manifest');
    assert.equal(raw.reactions.neutral.length, raw.skins.length);
    for (const bindingId of PACK_REACTION_IDS) {
      if (bindingId === 'neutral') continue;
      assert.equal(raw.reactions[bindingId].length, Math.min(3, raw.skins.length), bindingId);
      assert.equal(new Set(raw.reactions[bindingId]).size, raw.reactions[bindingId].length, bindingId);
    }
  } finally { fs.rmSync(userRoot, { recursive: true, force: true }); }
});

test('удаление пакета: POST /skins/delete удаляет каталог, запрещает встроенный/неизвестный/path traversal, сообщает откат', async () => {
  const userRoot = tmpRoot();
  try {
    const activeDir = makePack(userRoot, 'active-pack', 4).dir;
    const spareDir = makePack(userRoot, 'spare-pack', 3).dir;
    const sentinel = path.join(userRoot, 'do-not-delete.txt');
    fs.writeFileSync(sentinel, 'keep');
    let main = { skinPack: 'active-pack', avatarPreset: 'skin-002' };
    const service = createSkinRouteService({
      userRoot, configPaths: {}, readAllConfig: () => ({ main }),
      ctx: { credentials: { describe: async () => ({ configured: false }) } }, log: {}, routePrefix: '/dsh-pet-7340', assetDir: capDir
    });
    const cat = await service.handle({ rest: 'skins', method: 'GET', url: new URL('http://x/skins'), body: undefined });
    const listedActive = cat.obj.packs.find((p) => p.id === 'active-pack');
    assert.ok(listedActive && listedActive.reactions && Object.keys(listedActive.reactions).length === 16, 'каталог отдаёт reactions пользовательского пакета');
    assert.equal(listedActive.reactions.neutral.length, 4);
    assert.equal(cat.obj.packs.find((p) => p.id === 'jonnycapybara').reactions, undefined, 'у встроенного reactions не выдумываются');
    const call = async (packId) => await service.handle({ rest: 'skins/delete', method: 'POST', url: new URL('http://x/skins/delete'), body: JSON.stringify({ packId }) });
    let res = await call('active-pack');
    assert.equal(res.kind, 'json');
    assert.equal(res.obj.ok, true, JSON.stringify(res.obj));
    assert.equal(res.obj.deleted, 'active-pack');
    assert.equal(res.obj.wasActive, true);
    assert.deepEqual(res.obj.active, { packId: 'jonnycapybara', skinId: 'sticker-20' });
    assert.equal(fs.existsSync(activeDir), false, 'каталог активного пакета удалён');
    assert.equal(fs.existsSync(spareDir), true, 'чужой пакет не тронут');
    res = await call('jonnycapybara');
    assert.equal(res.obj.ok, false);
    assert.equal(res.obj.reason, 'builtin');
    assert.ok(listSkinPacks({ assetDir: capDir, userRoot }).some((p) => p.builtin));
    res = await call('no-such-pack');
    assert.equal(res.obj.ok, false);
    res = await call('../do-not-delete.txt');
    assert.equal(res.obj.ok, false);
    assert.equal(fs.existsSync(sentinel), true);
    res = await call('spare-pack');
    assert.equal(res.obj.ok, true);
    assert.equal(res.obj.wasActive, false, 'удаление неактивного пакета не меняет активный');
    assert.deepEqual(res.obj.active, { packId: 'jonnycapybara', skinId: 'sticker-20' });
    assert.equal(fs.existsSync(spareDir), false);
    assert.equal(fs.existsSync(sentinel), true);
    const verdict = resolveActiveSkin({ packId: 'active-pack', skinId: 'skin-002' }, { assetDir: capDir, userRoot });
    assert.equal(verdict.pack.id, 'jonnycapybara');
    assert.equal(verdict.skin.id, 'sticker-20');
    res = await service.handle({ rest: 'skins/delete', method: 'GET', url: new URL('http://x/skins/delete'), body: undefined });
    assert.equal(res.obj.ok, false);
  } finally { fs.rmSync(userRoot, { recursive: true, force: true }); }
});

test('реакции из активного пользовательского пакета: только его стикеры, ротация 2–3 без повторов, neutral все, переключение пакетов', () => {
  const userRoot = tmpRoot();
  try {
    makePack(userRoot, 'pack-a', 5);
    makePack(userRoot, 'pack-b', 4);
    const packA = readCustomPack(path.join(packsDirOf(userRoot), 'pack-a'), 'pack-a');
    const packB = readCustomPack(path.join(packsDirOf(userRoot), 'pack-b'), 'pack-b');
    let current = { pack: packA, skin: packA.skins[2] };
    const picker = createReactionPicker({ random: seeded(42), routePrefix: '/dsh-pet-7340', getActivePack: () => current });
    for (const bindingId of ['greeting', 'approval', 'error_stress']) {
      const pool = packA.reactions[bindingId];
      const picks = [];
      for (let i = 0; i < 9; i += 1) {
        const r = picker.choose('текст', { bindingId });
        assert.equal(r.bindingId, bindingId);
        assert.equal(r.packId, 'pack-a');
        assert.equal(r.kind, 'sticker');
        assert.ok(pool.includes(r.id), bindingId + ' стикер не из пула: ' + r.id);
        assert.ok(r.file.startsWith('images/skin-'), r.file);
        assert.equal(r.url, '/dsh-pet-7340/skin-image?pack=pack-a&skin=' + encodeURIComponent(r.id));
        assert.ok(r.description.startsWith('Скин '), r.description);
        assert.ok(r.durationMs > 0);
        picks.push(r.id);
      }
      assert.equal(new Set(picks.slice(0, 3)).size, 3, bindingId + ' первые 3 — весь пул');
      for (let i = 1; i < picks.length; i += 1) assert.notEqual(picks[i], picks[i - 1], bindingId + ' повтор подряд');
    }
    const neutral = [];
    for (let i = 0; i < 10; i += 1) {
      const r = picker.choose('', { bindingId: 'neutral' });
      assert.equal(r.packId, 'pack-a');
      neutral.push(r.id);
    }
    assert.equal(new Set(neutral.slice(0, 5)).size, 5, 'neutral прошёл все 5 стикеров пакета');
    for (let i = 1; i < neutral.length; i += 1) assert.notEqual(neutral[i], neutral[i - 1]);
    current = { pack: packB, skin: packB.skins[0] };
    for (const bindingId of ['greeting', 'food', 'neutral']) {
      const pool = packB.reactions[bindingId];
      for (let i = 0; i < pool.length + 1; i += 1) {
        const r = picker.choose('текст', { bindingId });
        assert.equal(r.packId, 'pack-b');
        assert.ok(pool.includes(r.id), bindingId + ' после переключения: ' + r.id);
        assert.equal(r.url, '/dsh-pet-7340/skin-image?pack=pack-b&skin=' + encodeURIComponent(r.id));
      }
    }
  } finally { fs.rmSync(userRoot, { recursive: true, force: true }); }
});

test('реакции: встроенный JonnyCapybara через getActivePack остаётся прежним', () => {
  const manifest = loadReactionManifest();
  const builtin = { id: 'jonnycapybara', builtin: true };
  const picker = createReactionPicker({ random: seeded(3), getActivePack: () => ({ pack: builtin, skin: { id: 'sticker-20' } }) });
  const r = picker.choose('Привет, как дела?');
  assert.equal(r.bindingId, 'greeting');
  assert.equal(r.packId, undefined);
  assert.ok(/^(stickers|gifs)\/[A-Za-z0-9._-]+$/.test(r.file), r.file);
  assert.ok(manifest.bindings.find((b) => b.id === 'greeting').stickers.includes(r.id) || r.kind === 'gif');
});

test('UI и helper: крестик удаления с подтверждением и визуалы пользовательского пакета по packId', () => {
  const client = src('lib/client.js');
  for (const marker of ['data-valera-pack-delete', 'data-valera-pack-confirm', 'data-valera-pack-delete-yes', 'data-valera-pack-delete-no', 'Удалить стикерпак', 'Да, удалить', 'Нет', '/skins/delete', 'visual.packId', '/skin-image?pack=']) {
    assert.ok(client.includes(marker), 'client.js: ' + marker);
  }
  assert.ok(client.includes('confirmDeleteId') || client.includes('confirmDelete'), 'состояние подтверждения');
  assert.ok(client.includes('body.wasActive === true'), 'клиент доверяет серверному wasActive при удалении активного пакета');
  const shared = src('runtime/electron-helper/shared-core.js');
  assert.ok(shared.includes('rawVisual.packId') || shared.includes('visual.packId'), 'shared-core: packId в санитайзере visual');
  assert.ok(shared.includes('normalizeReactionVisual') || shared.includes('rawPackId'), 'shared-core: единый санитайзер visual');
  const events = src('runtime/electron-helper/events.js');
  assert.ok(events.includes("BASE + '/skin-image?pack='"), 'events.js: URL визуала пакета');
  assert.ok(events.includes('visual.packId'), 'events.js: проверка packId');
});