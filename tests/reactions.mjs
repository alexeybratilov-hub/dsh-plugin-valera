import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadReactionManifest, validateReactionManifest, createReactionPicker, createGifThrottle, GIF_MIN_INTERVAL_MS } from '../lib/valera-reactions.js';
import { loadAvatarPresets, normalizeAvatarPreset, resolveAvatarPreset, DEFAULT_AVATAR_PRESET, avatarContentType } from '../lib/valera-avatars.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const capDir = path.join(repo, 'assets', 'capybara');
const cfgPath = path.join(repo, 'assets', 'config.jsonc');
function readCfg() { return JSON.parse(fs.readFileSync(cfgPath, 'utf8')); }
function sha(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
const denyGif = { canShowGif: () => false, markGifShown: () => 0, state: () => ({ remainingMs: 1 }) };
function seeded(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

test('манифест: 25 стикеров (24 уникальных файла), 50 общих GIF, 24 аватара; файлы настоящие и уникальные', () => {
  const m = loadReactionManifest();
  assert.equal(m.stickers.length, 25);
  assert.equal(m.stickers.filter((s) => s.aliasOf).length, 1);
  assert.equal(m.gifs.length, 50);
  assert.equal(m.avatars.length, 24);
  const v = validateReactionManifest(m, capDir);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  const files = new Set();
  for (const s of m.stickers) {
    if (s.aliasOf) continue;
    const p = path.join(capDir, s.file);
    assert.ok(fs.existsSync(p), p);
    assert.equal(fs.readFileSync(p).subarray(0, 6).toString('ascii'), 'GIF89a');
    assert.ok(fs.statSync(p).size > 2000);
    files.add(sha(p));
  }
  for (const g of m.gifs) {
    const p = path.join(capDir, g.file);
    assert.ok(fs.existsSync(p), p);
    assert.equal(fs.readFileSync(p).subarray(0, 6).toString('ascii'), 'GIF89a');
    assert.ok(fs.statSync(p).size > 500);
    assert.ok(g.durationMs > 0 && g.width > 0 && g.height > 0);
    assert.ok(g.description && /^https?:\/\//.test(g.sourceUrl), g.id + ' source');
    files.add(sha(p));
  }
  for (const a of m.avatars) {
    const p = path.join(capDir, a.file);
    assert.ok(fs.existsSync(p), p);
    assert.deepEqual([...fs.readFileSync(p).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(fs.statSync(p).size > 5000);
    assert.ok(m.stickers.some((s) => s.id === a.sticker), a.sticker);
    assert.equal(a.id, a.sticker);
    assert.ok(a.name, a.id + ' name');
    assert.equal(a.idleGif, 'stickers/' + a.id + '.gif');
    const gif = path.join(capDir, a.idleGif);
    assert.ok(fs.existsSync(gif), gif);
    assert.equal(fs.readFileSync(gif).subarray(0, 6).toString('ascii'), 'GIF89a');
    files.add(sha(p));
  }
  assert.equal(files.size, 24 + 50 + 24, 'all delivered files are unique');
  assert.ok(m.bindings.every((b) => b.mode === 'alternate' && Array.isArray(b.gifs) && b.gifs.length > 0), 'all 16 contexts alternate sticker/GIF');
  const bound = m.bindings.flatMap((b) => b.gifs);
  assert.equal(bound.length, 50); assert.equal(new Set(bound).size, 50, 'every GIF is bound exactly once');
  assert.ok(!m.gifs.some((g) => /capybara|капибар/i.test([g.description, g.query, ...(g.tags || [])].join(' '))), 'new GIFs are not capybara');
  assert.ok(m.gifs.every((g) => g.source === 'Tenor' && g.rank >= 1 && g.file.startsWith('gifs/gif-top-')));

  // Стикеры: у каждой реакции набор 3–7 подходящих, все 24 уникальных задействованы, neutral = все 24.
  const ids = new Set(m.stickers.map((s) => s.id));
  const aliases = new Set(m.stickers.filter((s) => s.aliasOf).map((s) => s.id));
  const unique = m.stickers.filter((s) => !s.aliasOf).map((s) => s.id);
  assert.equal(unique.length, 24);
  assert.equal(m.bindings.length, 16);
  const used = new Set();
  for (const b of m.bindings) {
    assert.ok(Array.isArray(b.stickers), b.id + ' stickers array');
    if (b.id === 'neutral') assert.equal(b.stickers.length, 24, 'neutral pool size 24');
    else assert.ok(b.stickers.length >= 3 && b.stickers.length <= 7, b.id + ' pool size ' + b.stickers.length);
    assert.equal(new Set(b.stickers).size, b.stickers.length, b.id + ' duplicate in pool');
    assert.equal(b.sticker, b.stickers[0], b.id + ' legacy sticker is first of pool');
    for (const id of b.stickers) {
      assert.ok(ids.has(id), b.id + ' unknown sticker ' + id);
      assert.ok(!aliases.has(id), b.id + ' alias must not be selectable: ' + id);
      used.add(id);
    }
  }
  assert.equal(used.size, 24, 'all unique stickers used across bindings');
  assert.deepEqual([...used].sort(), [...unique].sort());
  const neutral = m.bindings.find((b) => b.id === 'neutral');
  assert.equal(neutral.stickers.length, 24, 'neutral rotates the whole collection');
  assert.deepEqual([...neutral.stickers].sort(), [...unique].sort());
});

test('реакции: явные привязки стикеров и выбор по смыслу (id из набора реакции)', () => {
  const m = loadReactionManifest();
  const pool = (id) => m.bindings.find((b) => b.id === id).stickers;
  const fresh = () => createReactionPicker({ random: () => 0 });
  let r = fresh().choose('Привет, как настроение?');
  assert.equal(r.bindingId, 'greeting'); assert.equal(r.kind, 'sticker'); assert.ok(pool('greeting').includes(r.id), r.id);
  r = fresh().choose('Спасибо, выручил!');
  assert.equal(r.bindingId, 'thanks_love'); assert.equal(r.kind, 'sticker'); assert.ok(pool('thanks_love').includes(r.id), r.id);
  r = fresh().choose('Ошибка, всё сломалось и не работает');
  assert.equal(r.bindingId, 'error_stress'); assert.equal(r.kind, 'sticker'); assert.ok(pool('error_stress').includes(r.id), r.id);
  r = fresh().choose('Непонятно и странно, почему так');
  assert.equal(r.bindingId, 'confusion'); assert.equal(r.kind, 'sticker'); assert.ok(pool('confusion').includes(r.id), r.id);
  r = fresh().choose('Придумал новую идею и план');
  assert.equal(r.bindingId, 'idea'); assert.equal(r.kind, 'sticker'); assert.ok(pool('idea').includes(r.id), r.id);
  r = fresh().choose('Хочу есть, дай кофе и пиццу');
  assert.equal(r.bindingId, 'food'); assert.equal(r.kind, 'sticker'); assert.ok(pool('food').includes(r.id), r.id);
});

test('реакции: чередование стикер/GIF и отсутствие немедленных повторов', () => {
  const p = createReactionPicker({ random: () => 0.1 });
  const seen = [];
  for (let i = 0; i < 12; i += 1) {
    const r = p.choose('Отлично, готово, всё получилось!');
    assert.equal(r.bindingId, 'approval');
    assert.ok(r.kind === 'sticker' || r.kind === 'gif');
    assert.ok(r.file && fs.existsSync(path.join(capDir, r.file)), r.file);
    seen.push(r.kind + ':' + r.id);
  }
  assert.ok(seen.some((x) => x.startsWith('sticker:')), 'sticker used');
  assert.ok(seen.some((x) => x.startsWith('gif:')), 'gif used');
  for (let i = 1; i < seen.length; i += 1) assert.notEqual(seen[i], seen[i - 1]);
  // теперь все контексты чередуют sticker/GIF; несколько gif-кандидатов не залипают на одном
  const gifs = new Set();
  const pg = createReactionPicker({ random: () => 0 });
  let prevGif = null; let sawSticker = false; let sawGif = false;
  for (let i = 0; i < 24; i += 1) {
    const r = pg.choose('Очень грустно и жаль, печаль');
    assert.equal(r.bindingId, 'sadness');
    assert.ok(r.kind === 'sticker' || r.kind === 'gif');
    assert.ok(r.file && fs.existsSync(path.join(capDir, r.file)), r.file);
    if (r.kind === 'gif') { assert.notEqual(r.id, prevGif); prevGif = r.id; gifs.add(r.id); sawGif = true; } else sawSticker = true;
  }
  assert.ok(sawGif && sawSticker, 'sadness alternates sticker/gif');
  assert.ok(gifs.size >= 2, 'gif rotation ' + [...gifs]);
});

test('реакции: нейтральный fallback и разные контексты', () => {
  const p = createReactionPicker({ random: () => 0.3 });
  const r1 = p.choose('бла бла бла нейтральная фраза без ключей');
  assert.equal(r1.bindingId, 'neutral');
  assert.ok(r1.kind === 'sticker' || r1.kind === 'gif');
  assert.ok(fs.existsSync(path.join(capDir, r1.file)));
  const r2 = p.choose('', { context: 'error' });
  assert.equal(r2.bindingId, 'error_stress');
  const r3 = p.choose('', { context: 'success' });
  assert.equal(r3.bindingId, 'approval');
});

test('стикеры: neutral листает все 24 уникальных без повторов до конца круга', () => {
  const m = loadReactionManifest();
  const unique = m.stickers.filter((s) => !s.aliasOf).map((s) => s.id);
  const p = createReactionPicker({ random: seeded(42), gifThrottle: denyGif });
  const picks = [];
  for (let i = 0; i < 48; i += 1) {
    const r = p.choose('просто нейтральная фраза без ключевых слов');
    assert.equal(r.bindingId, 'neutral');
    assert.equal(r.kind, 'sticker');
    picks.push(r.id);
  }
  for (let i = 1; i < picks.length; i += 1) assert.notEqual(picks[i], picks[i - 1], 'немедленный повтор ' + i);
  const first = new Set(picks.slice(0, 24));
  const second = new Set(picks.slice(24, 48));
  assert.equal(first.size, 24, 'первый круг без повторов');
  assert.equal(second.size, 24, 'второй круг без повторов');
  assert.deepEqual([...first].sort(), [...unique].sort(), 'первый круг = все 24 уникальных');
  assert.deepEqual([...second].sort(), [...unique].sort(), 'второй круг = все 24 уникальных');
});

test('стикеры: каждый binding ротирует весь свой набор без повторов', () => {
  const m = loadReactionManifest();
  for (const b of m.bindings) {
    const p = createReactionPicker({ random: seeded(b.id.length * 7 + 3), gifThrottle: denyGif });
    const picks = [];
    for (let i = 0; i < b.stickers.length; i += 1) {
      const r = p.choose('любой текст', { bindingId: b.id });
      assert.equal(r.bindingId, b.id);
      assert.equal(r.kind, 'sticker');
      assert.ok(b.stickers.includes(r.id), b.id + ' вне набора: ' + r.id);
      picks.push(r.id);
    }
    assert.equal(new Set(picks).size, b.stickers.length, b.id + ' весь набор за круг');
    const extra = p.choose('любой текст', { bindingId: b.id });
    assert.notEqual(extra.id, picks[picks.length - 1], b.id + ' новый круг не с последнего');
    assert.ok(b.stickers.includes(extra.id));
  }
});

test('стикеры: переход money → heroic не повторяет последний стикер (находка ревью)', () => {
  const p = createReactionPicker({ random: seeded(5), gifThrottle: denyGif });
  const picks = [];
  for (const [bindingId, n] of [['heroic', 4], ['money', 3], ['heroic', 1]]) {
    for (let i = 0; i < n; i += 1) picks.push(p.choose('x', { bindingId }).id);
  }
  for (let i = 1; i < picks.length; i += 1) assert.notEqual(picks[i], picks[i - 1], 'повтор подряд: ' + picks.join(','));
});

test('стикеры: стресс-переходы между всеми реакциями без немедленных повторов', () => {
  const m = loadReactionManifest();
  const p = createReactionPicker({ random: seeded(20261222), gifThrottle: denyGif });
  const ids = m.bindings.map((b) => b.id);
  let prev = '';
  for (let i = 0; i < 600; i += 1) {
    const b = ids[(i * 7 + 3) % ids.length];
    const r = p.choose('x', { bindingId: b });
    assert.equal(r.kind, 'sticker');
    assert.notEqual(r.id, prev, 'немедленный повтор ' + r.id + ' на шаге ' + i + ' (' + b + ')');
    prev = r.id;
  }
});

test('стикеры: при межреакционном конфликте приоритет — без немедленного повтора (досрочный круг)', () => {
  // Синтетический манифест: a=[01,02,03], b=[02,03,04], c=[03,04,05]. При seeded(314) и последовательности
  // b,a,a,b,a реакция a показывает 01,02; b забирает 03 (другого не-reserved кандидата нет — 02 только что показан),
  // и a вынуждена досрочно начать круг, повторяя 01, чтобы не показать 03 дважды подряд.
  const m = loadReactionManifest();
  const specs = [
    { id: 'a', stickers: ['sticker-01', 'sticker-02', 'sticker-03'] },
    { id: 'b', stickers: ['sticker-02', 'sticker-03', 'sticker-04'] },
    { id: 'c', stickers: ['sticker-03', 'sticker-04', 'sticker-05'] },
  ];
  const mini = { ...m, bindings: specs.map((s) => ({ id: s.id, stickers: s.stickers, sticker: s.stickers[0], gifs: [], mode: 'sticker', keywords: [] })) };
  const rng = seeded(314);
  const picker = createReactionPicker({ manifest: mini, random: rng, gifThrottle: denyGif });
  const seq = ['b', 'a', 'a', 'b', 'a'];
  const picks = [];
  for (const b of seq) { rng(); picks.push(picker.choose('x', { bindingId: b })); } // rng() — как выбор binding в симуляции
  const ids = picks.map((x) => x.id);
  for (let i = 1; i < ids.length; i += 1) assert.notEqual(ids[i], ids[i - 1], 'немедленный повтор: ' + ids.join(','));
  assert.deepEqual(ids.slice(1, 3), ['sticker-01', 'sticker-02']);
  assert.equal(ids[4], 'sticker-01', 'досрочный круг: 03 уже показан b, поэтому a не повторяет его подряд');
  assert.ok(!ids.slice(1, 3).includes('sticker-03'), 'в изолированном круге a третьим был бы 03');
});

test('стикеры: gif-only binding при запрете GIF не падает и отдаёт стикер', () => {
  const m = loadReactionManifest();
  const mini = { ...m, bindings: [{ id: 'gifonly', mode: 'gif', gifs: ['gif-top-01'], keywords: [], sticker: undefined, stickers: undefined }] };
  const picker = createReactionPicker({ manifest: mini, random: () => 0, gifThrottle: denyGif });
  const r = picker.choose('x', { bindingId: 'gifonly' });
  assert.equal(r.bindingId, 'gifonly');
  assert.equal(r.kind, 'sticker');
  assert.equal(r.id, 'sticker-01', 'fallback на первый стикер манифеста');
});

test('стикеры: старый манифест с одиночным sticker остаётся совместимым', () => {
  const m = loadReactionManifest();
  const mini = { ...m, bindings: [{ ...m.bindings.find((b) => b.id === 'greeting'), stickers: undefined, mode: 'sticker' }] };
  const p = createReactionPicker({ manifest: mini, random: () => 0.5 });
  const a = p.choose('Привет!'); const b = p.choose('Привет!');
  assert.equal(a.kind, 'sticker'); assert.equal(b.kind, 'sticker');
  assert.equal(a.id, 'sticker-01'); assert.equal(b.id, 'sticker-01');
});

test('аватары: все 24 уникальных стикера JonnyCapybara, алиасы и дефолт', () => {
  const m = loadReactionManifest();
  const presets = loadAvatarPresets();
  assert.equal(presets.length, 24);
  assert.equal(DEFAULT_AVATAR_PRESET, 'sticker-20');
  const unique = m.stickers.filter((s) => !s.aliasOf).map((s) => s.id);
  assert.deepEqual(presets.map((p) => p.id).sort(), [...unique].sort());
  assert.ok(!presets.some((p) => p.id === 'sticker-02'), 'дубль sticker-02 не отдельный визуал');
  for (const p of presets) {
    assert.ok(typeof p.name === 'string' && p.name.length > 1, p.id + ' name');
    assert.equal(p.sticker, p.id);
    assert.equal(p.idleGif, 'stickers/' + p.id + '.gif');
    const file = path.join(capDir, p.file);
    assert.ok(fs.existsSync(file), p.file);
    assert.deepEqual([...fs.readFileSync(file).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const r = resolveAvatarPreset(m, p.id);
    assert.equal(r.id, p.id); assert.equal(r.file, p.file); assert.equal(r.idleGif, p.idleGif);
  }
  const legacy = { calm: 'sticker-20', skeptic: 'sticker-18', smirk: 'sticker-10', relax: 'sticker-08', hero: 'sticker-22', officer: 'sticker-17' };
  for (const [name, id] of Object.entries(legacy)) {
    assert.equal(normalizeAvatarPreset(name), id);
    assert.equal(normalizeAvatarPreset(name, m), id);
    assert.equal(resolveAvatarPreset(m, name).id, id);
    assert.equal(resolveAvatarPreset(m, name).file, resolveAvatarPreset(m, id).file);
  }
  assert.equal(normalizeAvatarPreset('sticker-02'), 'sticker-01');
  assert.equal(normalizeAvatarPreset('nope'), 'sticker-20');
  assert.equal(resolveAvatarPreset(m, 'bad').id, 'sticker-20');
  assert.equal(avatarContentType('avatars/calm.png'), 'image/png');
  assert.equal(avatarContentType('stickers/sticker-20.gif'), 'image/gif');
  assert.equal(avatarContentType('file.bin'), 'application/octet-stream');
});

test('персона и комментарии: Стэтхем-мемы, мужской род, 6 категорий', () => {
  const cfg = readCfg();
  assert.match(cfg.whisperPrompt, /мужчин/i);
  assert.match(cfg.whisperPrompt, /Стэтхем/i);
  assert.match(cfg.whisperPrompt, /мем/i);
  assert.match(cfg.whisperPrompt, /выдуман|фейк|не настоящ/i);
  assert.match(cfg.voiceName, /^silero\/(aidar|eugene)$/);
  assert.equal(cfg.workStatusTexts.length, 6);
  const bad = /\b(устала|готова|рада|сделала|поняла|решила|сказала|умница|красавица)\b/i;
  for (const cat of cfg.workStatusTexts) {
    assert.ok(Array.isArray(cat) && cat.length >= 6, 'каждая категория >=6 вариантов');
    for (const line of cat) { assert.ok(line.trim().length > 3); assert.doesNotMatch(line, bad, line); }
  }
  for (const line of [...cfg.sleepStartTexts, ...cfg.sleepEndTexts, ...cfg.sleepRefuseTexts]) {
    assert.ok(line.trim().length > 3); assert.doesNotMatch(line, bad, line);
  }
  assert.ok(!cfg.sleepRefuseTexts.join(' ').includes('капибар'), 'старые сонные фразы заменены');
});


test('scope-регрессия: reaction visual вызывается через hub, а не локальной функцией animation-flow', () => {
  const client = fs.readFileSync(path.join(repo, 'lib', 'client.js'), 'utf8');
  assert.equal(/if \(workStatus\.visual\) showReactionVisual\(/.test(client), false);
  assert.equal(/^[ \t]*showReactionVisual\(say\.visual\);$/m.test(client), false);
  assert.ok(client.includes('hub.showReactionVisual?.(say.visual)'));
  assert.ok(client.includes('hub.showReactionVisual?.(workStatus.visual)'));
  assert.ok(client.includes('showReactionVisual,'));
  assert.ok(client.includes('speak: (text, image, url, duration, anim, bubbleChunks)'));
});


test('GIF-троттлинг: раз в 3 минуты, стикер-fallback с ротацией, state переживает перезапуск', () => {
  assert.equal(GIF_MIN_INTERVAL_MS, 180000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-gif-throttle-'));
  const stateFile = path.join(dir, 'valera-gif-throttle.json');
  let now = 2000000;
  const throttle = createGifThrottle({ stateFile, now: () => now });
  const picker = createReactionPicker({ random: () => 0, gifThrottle: throttle });
  const stickerIds = [];
  const take = () => { const x = picker.choose('Ошибка, всё сломалось'); if (x.kind === 'sticker') stickerIds.push(x.id); return x; };
  let r = take();
  assert.equal(r.bindingId, 'error_stress'); assert.equal(r.kind, 'sticker');
  r = take();
  assert.equal(r.kind, 'gif');
  const firstGifAt = now; const firstGifId = r.id;
  let saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(saved.lastGifAt, firstGifAt); assert.equal(saved.lastGifId, firstGifId);
  r = take();
  assert.equal(r.kind, 'sticker', 'immediate next would-be GIF is a sticker');
  now += 179999;
  r = take();
  assert.equal(r.kind, 'sticker', 'still throttled at 179999ms');
  now += 1;
  r = take();
  assert.equal(r.kind, 'gif', 'allowed again at exactly 180000ms');
  assert.ok(throttle.state().lastGifAt === now);
  assert.ok(new Set(stickerIds).size >= 3, 'fallback-стикеры ротируются: ' + stickerIds.join(','));
  for (let i = 1; i < stickerIds.length; i += 1) assert.notEqual(stickerIds[i], stickerIds[i - 1]);
  // Persistence: new throttle/picker with same state file still blocks next GIF.
  const now2 = now + 10000;
  const t2 = createGifThrottle({ stateFile, now: () => now2 });
  assert.equal(t2.canShowGif(), false);
  const p2 = createReactionPicker({ random: () => 0, gifThrottle: t2 });
  const s1 = p2.choose('Отлично, готово!'); // sticker (first)
  r = p2.choose('Отлично, готово!');
  assert.equal(r.kind, 'sticker', 'persisted throttle across restart');
  assert.equal(s1.kind, 'sticker');
  assert.notEqual(r.id, s1.id, 'после reload fallback-стикер не тот же подряд');
  assert.equal(t2.canShowGif(now + 180000), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('workStatus использует те же binding и throttle, а не старый hardcoded gif-объект', () => {
  const host = fs.readFileSync(path.join(repo, 'lib', 'index.js'), 'utf8');
  assert.ok(host.includes('const WORK_STATUS_BINDINGS = Object.freeze({ thinking: \'idea\', working: \'work\', result: \'approval\', waiting: \'confusion\', success: \'approval\', error: \'error_stress\' })'));
  assert.ok(host.includes('workVisual = reactionPicker().choose(snap.task || snap.state, { bindingId: binding })'));
  assert.ok(host.includes('createGifThrottle({'), 'тот же общий throttle для say и workStatus');
  assert.ok(host.includes("import { getPickerGifLibrary, readGifLibrarySettings } from './valera-gif-library.js';"), 'база GIF подключена к пикеру и throttle');
  assert.ok(host.includes('intervalMs: () => {'), 'периодичность GIF читается динамически из настроек базы');
  assert.ok(host.includes('getGifLibrary: currentGifLibrary,'), 'пикер получает активные GIF отдельной базы');
  assert.equal(host.includes('file: "gifs/gif-analyze.gif"'), false);
  assert.ok(host.includes('...workVisual ? { visual: workVisual } : {}'));
});
