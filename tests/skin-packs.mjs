// Скин-паки Валеры: универсальный каталог, маршруты, импорт и конвертация форматов.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { readBuiltinPack, listSkinPacks, resolveActiveSkin, skinFilePath, packsDirOf,
  normalizePackValue, normalizeSkinValue, makePackId, skinNameFromFile } from '../lib/valera-skins.js';
import { createSkinImporter } from '../lib/valera-skin-import.js';
import { createSkinRouteService } from '../lib/valera-skin-routes.js';
import { avatarContentType } from '../lib/valera-avatars.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const capDir = path.join(repo, 'assets', 'capybara');
// Системный %TEMP% может быть недоступен для записи Python-процессу (ACL), поэтому используем каталог внутри repo.
const tmpRoot = () => fs.mkdtempSync(path.join(repo, '.tmp-skin-test-'));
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
const hasEdge = fs.existsSync('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
const hasPlaywright = fs.existsSync(path.join(repo, 'node_modules', 'playwright'));

test('скин-паки: встроенный JonnyCapybara, 24 скина, алиасы и безопасный fallback', () => {
  const b = readBuiltinPack(capDir);
  assert.equal(b.id, 'jonnycapybara');
  assert.equal(b.builtin, true);
  assert.equal(b.skins.length, 24);
  assert.ok(!b.skins.some((s) => s.id === 'sticker-02'));
  const calm = resolveActiveSkin({ packId: 'jonnycapybara', skinId: 'calm' }, { assetDir: capDir });
  assert.equal(calm.skin.id, 'sticker-20');
  assert.ok(fs.existsSync(skinFilePath(calm.pack, calm.skin, 'avatar')));
  assert.ok(fs.existsSync(skinFilePath(calm.pack, calm.skin, 'image')));
  const unknown = resolveActiveSkin({ packId: 'nope', skinId: 'zzz' }, { assetDir: capDir });
  assert.equal(unknown.pack.id, 'jonnycapybara');
  assert.equal(unknown.skin.id, 'sticker-20');
  assert.equal(normalizePackValue('Bad Pack!'), 'jonnycapybara');
  assert.equal(normalizePackValue('my-pack-1'), 'my-pack-1');
  assert.equal(normalizeSkinValue('../x'), '');
  assert.equal(normalizeSkinValue('skin-007'), 'skin-007');
  assert.match(makePackId('Мой пакет', ['jonnycapybara'], 'salt'), /^pack-[a-f0-9]{8}$/);
  assert.equal(skinNameFromFile('001_Мой стикер.webp'), '001 Мой стикер');
  assert.equal(avatarContentType('images/x.apng'), 'image/apng');
});

test('пользовательский пакет: чтение, выбор скина, защита от path traversal', () => {
  const userRoot = tmpRoot();
  const packDir = path.join(packsDirOf(userRoot), 'my-pack');
  fs.mkdirSync(path.join(packDir, 'avatars'), { recursive: true });
  fs.mkdirSync(path.join(packDir, 'images'), { recursive: true });
  fs.copyFileSync(path.join(capDir, 'avatars', 'calm.png'), path.join(packDir, 'avatars', 'a.png'));
  fs.copyFileSync(path.join(capDir, 'stickers', 'sticker-20.gif'), path.join(packDir, 'images', 'a.gif'));
  fs.writeFileSync(path.join(packDir, 'pack.json'), JSON.stringify({ version: 1, id: 'my-pack', title: 'Мой пакет', source: 'test', skins: [
    { id: 'skin-001', name: 'Первый', image: 'images/a.gif', avatar: 'avatars/a.png', durationMs: 3000 }
  ] }));
  const list = listSkinPacks({ assetDir: capDir, userRoot });
  assert.equal(list.length, 2);
  const mine = list.find((p) => p.id === 'my-pack');
  assert.equal(mine.title, 'Мой пакет');
  assert.equal(mine.skins.length, 1);
  const r = resolveActiveSkin({ packId: 'my-pack', skinId: 'nope' }, { assetDir: capDir, userRoot });
  assert.equal(r.pack.id, 'my-pack');
  assert.equal(r.skin.id, 'skin-001');
  assert.ok(fs.existsSync(skinFilePath(r.pack, r.skin, 'image')));
  // Пакет с выходом за пределы своего каталога не принимается.
  const badDir = path.join(packsDirOf(userRoot), 'bad-pack');
  fs.mkdirSync(badDir, { recursive: true });
  fs.copyFileSync(path.join(capDir, 'avatars', 'calm.png'), path.join(userRoot, 'evil.png'));
  fs.writeFileSync(path.join(badDir, 'pack.json'), JSON.stringify({ version: 1, id: 'bad-pack', title: 'Bad', skins: [
    { id: 'skin-001', name: 'evil', image: '../evil.png', avatar: '../evil.png' }
  ] }));
  assert.ok(!listSkinPacks({ assetDir: capDir, userRoot }).some((p) => p.id === 'bad-pack'));
  fs.rmSync(userRoot, { recursive: true, force: true });
});

test('маршрут /skins и /skin-image: каталог, активный выбор, отдача файла', async () => {
  const userRoot = tmpRoot();
  const service = createSkinRouteService({
    userRoot, configPaths: {}, readAllConfig: () => ({ main: { skinPack: 'jonnycapybara', avatarPreset: 'smirk' } }),
    ctx: { credentials: { describe: async () => ({ configured: false }) } }, log: {}, routePrefix: '/dsh-pet-7340', assetDir: capDir
  });
  const cat = await service.handle({ rest: 'skins', method: 'GET', url: new URL('http://x/skins'), body: undefined });
  assert.equal(cat.obj.ok, true);
  assert.equal(cat.obj.packs[0].skins.length, 24);
  assert.equal(cat.obj.packs[0].skins[0].imageUrl.startsWith('/dsh-pet-7340/skin-image?pack=jonnycapybara&skin='), true);
  assert.equal(cat.obj.active.skinId, 'sticker-10');
  assert.equal(cat.obj.telegramTokenConfigured, false);
  const img = await service.handle({ rest: 'skin-image', method: 'GET', url: new URL('http://x/skin-image?pack=jonnycapybara&skin=sticker-07'), body: undefined });
  assert.equal(img.kind, 'file');
  assert.equal(img.contentType, 'image/gif');
  assert.ok(img.file.endsWith('sticker-07.gif'));
  fs.rmSync(userRoot, { recursive: true, force: true });
});

test('импорт папки: PNG и GIF конвертируются, пакет появляется в каталоге', async () => {
  const userRoot = tmpRoot();
  const imp = createSkinImporter({ userRoot, log: { info() {}, warn() {}, error() {} } });
  const job = imp.createUploadImport('Мой тестовый пакет');
  uploadBuffer(imp, job.id, 'sticker-07.gif', fs.readFileSync(path.join(capDir, 'stickers', 'sticker-07.gif')));
  uploadBuffer(imp, job.id, 'pic.png', fs.readFileSync(path.join(capDir, 'avatars', 'smirk.png')));
  imp.completeUpload(job.id);
  const st = await waitJob(imp, job.id);
  assert.equal(st.state, 'done', st.message + ' ' + JSON.stringify(st.warnings));
  assert.ok(st.packId);
  const pack = listSkinPacks({ assetDir: capDir, userRoot }).find((p) => p.id === st.packId);
  assert.ok(pack, 'новый пакет в каталоге');
  assert.equal(pack.skins.length, 2);
  assert.equal(pack.title, 'Мой тестовый пакет');
  for (const s of pack.skins) {
    assert.ok(fs.existsSync(skinFilePath(pack, s, 'avatar')), s.avatar);
    assert.ok(fs.existsSync(skinFilePath(pack, s, 'image')), s.image);
    const av = fs.readFileSync(skinFilePath(pack, s, 'avatar'));
    assert.equal(av.subarray(0, 4).toString('hex'), '89504e47');
  }
  assert.ok(pack.skins.some((s) => s.image.endsWith('.webp')));
  const resolved = resolveActiveSkin({ packId: st.packId, skinId: pack.skins[0].id }, { assetDir: capDir, userRoot });
  assert.equal(resolved.pack.id, st.packId);
  fs.rmSync(userRoot, { recursive: true, force: true });
});

test('импорт TGS и WebM (нужен Edge/Playwright)', { skip: !(hasEdge && hasPlaywright) }, async () => {
  const userRoot = tmpRoot();
  const imp = createSkinImporter({ userRoot, log: { info() {}, warn() {}, error() {} } });
  const tgsLottie = { v: '5.5.7', fr: 30, ip: 0, op: 30, w: 128, h: 128, nm: 't', ddd: 0, assets: [], layers: [
    { ddd: 0, ind: 1, ty: 4, nm: 'rect', sr: 1, ks: { o: { a: 0, k: 100 }, r: { a: 0, k: 10 }, p: { a: 0, k: [64, 64, 0] }, a: { a: 0, k: [0, 0, 0] }, s: { a: 0, k: [100, 100, 100] } }, ao: 0, shapes: [{ ty: 'gr', it: [
      { ty: 'rc', d: 1, s: { a: 0, k: [60, 60] }, p: { a: 0, k: [0, 0] }, r: { a: 0, k: 10 } },
      { ty: 'fl', c: { a: 0, k: [1, 0.5, 0, 1] }, o: { a: 0, k: 100 } },
      { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } }
    ] }], ip: 0, op: 30, st: 0, bm: 0 }
  ] };
  const webmDir = path.join(repo, 'assets', 'webm');
  const webmName = fs.readdirSync(webmDir).filter((f) => f.endsWith('.webm')).sort()[0];
  const job = imp.createUploadImport('TGS and WebM');
  uploadBuffer(imp, job.id, 'mini.tgs', zlib.gzipSync(Buffer.from(JSON.stringify(tgsLottie))));
  uploadBuffer(imp, job.id, 'sample.webm', fs.readFileSync(path.join(webmDir, webmName)));
  imp.completeUpload(job.id);
  const st = await waitJob(imp, job.id);
  assert.equal(st.state, 'done', st.message + ' ' + JSON.stringify(st.warnings));
  const pack = listSkinPacks({ assetDir: capDir, userRoot }).find((p) => p.id === st.packId);
  assert.equal(pack.skins.length, 2, JSON.stringify(st.warnings));
  for (const s of pack.skins) {
    assert.ok(fs.existsSync(skinFilePath(pack, s, 'avatar')), s.avatar);
    assert.ok(fs.existsSync(skinFilePath(pack, s, 'image')), s.image);
    assert.ok(s.image.endsWith('.webp'), s.image);
  }
  fs.rmSync(userRoot, { recursive: true, force: true });
});

test('импорт по ссылке Telegram через mock Bot API', async () => {
  const userRoot = tmpRoot();
  const token = '123:FAKE';
  const png = fs.readFileSync(path.join(capDir, 'avatars', 'smirk.png'));
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/bot' + token + '/getStickerSet') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { name: 'TestPack', title: 'Тестовый набор', stickers: [{ file_id: 'a', is_animated: false, is_video: false }] } }));
      return;
    }
    if (u.pathname === '/bot' + token + '/getFile') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { file_path: 'stickers/a.png' } }));
      return;
    }
    if (u.pathname === '/file/bot' + token + '/stickers/a.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(png);
      return;
    }
    res.writeHead(404); res.end('no');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + srv.address().port;
  try {
    const imp = createSkinImporter({ userRoot, telegramApiBase: base, log: { info() {}, warn() {}, error() {} } });
    assert.throws(() => imp.createTelegramImport({ link: 'https://example.com/nope', token }), /Не удалось распознать/);
    assert.throws(() => imp.createTelegramImport({ link: 'https://t.me/addstickers/TestPack', token: '' }), /токен/i);
    const job = imp.createTelegramImport({ link: 'https://t.me/addstickers/TestPack', token });
    const st = await waitJob(imp, job.id);
    assert.equal(st.state, 'done', st.message + ' ' + JSON.stringify(st.warnings));
    const pack = listSkinPacks({ assetDir: capDir, userRoot }).find((p) => p.id === st.packId);
    assert.ok(pack);
    assert.equal(pack.title, 'Тестовый набор');
    assert.equal(pack.skins.length, 1);
  } finally { srv.close(); fs.rmSync(userRoot, { recursive: true, force: true }); }
});
