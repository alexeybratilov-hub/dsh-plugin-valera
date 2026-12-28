import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitBubbleText, bubbleSequenceMs, MAX_BUBBLE_CHARS } from '../lib/valera-bubbles.js';

const cp = (s) => Array.from(s).length;
const noWs = (s) => String(s).replace(/\s+/g, '');

test('bubble split: короткий текст остаётся одним облачком', () => {
  assert.equal(MAX_BUBBLE_CHARS, 100);
  assert.deepEqual(splitBubbleText('  Привет,  это коротко.  '), ['Привет, это коротко.']);
  assert.deepEqual(splitBubbleText(''), []);
});

test('bubble split: длинный текст >100 режется на облачка ≤100 знаков без потери слов', () => {
  const text = 'Спокойно разбираю задачу по шагам. ' +
    'Сначала проверяю факты и риски, затем предлагаю понятный план действий без лишней драмы. ' +
    'Если что-то идёт не по плану, говорю об этом прямо и спокойно исправляю ошибку. ' +
    'В конце коротко подвожу итог, чтобы всё важное осталось на виду.';
  assert.ok(cp(text) > 250);
  const chunks = splitBubbleText(text);
  assert.ok(chunks.length >= 3, 'ожидалось ≥3 облачка, got ' + chunks.length + ': ' + JSON.stringify(chunks));
  for (const c of chunks) { assert.ok(cp(c) > 0 && cp(c) <= 100, 'длина ' + cp(c) + ': ' + c); }
  assert.equal(chunks.map(noWs).join(''), noWs(text));
  assert.ok(chunks.every((c) => !/^[\s.,!?;:]/.test(c)), 'без ведущей пунктуации');
  // предпочтение границе предложения на первом разбиении
  assert.match(chunks[0], /[.!?…]$/);
});

test('bubble split: code points и жёсткий резерв без пробелов', () => {
  const emoji = '😀'.repeat(205);
  const parts = splitBubbleText(emoji, 100);
  assert.equal(parts.length, 3);
  assert.deepEqual(parts.map(cp), [100, 100, 5]);
  assert.equal(parts.join(''), emoji);
  const hard = 'а'.repeat(150);
  assert.deepEqual(splitBubbleText(hard, 100).map(cp), [100, 50]);
  const mixed = 'Слово '.repeat(40) + '😀'.repeat(22);
  const parts2 = splitBubbleText(mixed, 100);
  for (const c of parts2) assert.ok(cp(c) <= 100);
  assert.equal(parts2.map(noWs).join(''), noWs(mixed));
});

test('bubbleSequenceMs: суммарная длительность растёт с числом облачков', () => {
  const one = bubbleSequenceMs(['Короткое облачко.']);
  const many = bubbleSequenceMs(Array.from({ length: 4 }, (_, i) => 'Длинное облачко номер ' + i + '. ' + 'слово '.repeat(10)));
  assert.ok(one > 0 && many > one * 2);
});

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('встроенные тексты: рабочие/сон-комментарии ≤100, афоризмы режутся на ≤100 без потерь', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'assets', 'config.jsonc'), 'utf8'));
  for (const line of [...cfg.workStatusTexts.flat(), ...cfg.sleepStartTexts, ...cfg.sleepEndTexts, ...cfg.sleepRefuseTexts]) {
    assert.ok(cp(line) <= 100, 'встроенный комментарий длиннее 100: ' + cp(line) + ' ' + line);
  }
  const aph = JSON.parse(fs.readFileSync(path.join(repoRoot, 'assets', 'aphorisms.json'), 'utf8'));
  let multi = 0;
  for (const item of aph.items) {
    const parts = splitBubbleText(item.text);
    if (parts.length > 1) multi += 1;
    for (const part of parts) assert.ok(cp(part) <= 100, 'афоризм не влез: ' + cp(part));
    assert.equal(parts.map(noWs).join(''), noWs(item.text));
  }
  assert.ok(multi > 0, 'ожидались афоризмы, требующие нескольких облачков');
});


test('облачко реплик: база 460px и всегда сверху (статическая регрессия)', () => {
  const client = fs.readFileSync(path.join(repoRoot, 'lib', 'client.js'), 'utf8');
  assert.ok(client.includes('resolveFontPx(cfg.font, replySizePx).bubble'));
  assert.ok(client.includes('--dsh-pet-font-whisper'));
  assert.ok(client.includes('"--dsh-pet-font-whisper": props.whisperFontPx'));
  assert.ok(client.includes('whisperFontPx,'));
  assert.equal(client.includes('placeBelow'), false, 'облачко реплик не должно переезжать вниз');
  assert.ok(client.includes('el.classList.remove("is-below");'));
});


test('replySize: отдельная настройка размера окна реплик (default 460, 120–1000)', () => {
  const client = fs.readFileSync(path.join(repoRoot, 'lib', 'client.js'), 'utf8');
  const host = fs.readFileSync(path.join(repoRoot, 'lib', 'index.js'), 'utf8');
  const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'assets', 'config.jsonc'), 'utf8'));
  assert.equal(cfg.pets.find((p) => p.id === 'main').replySize, 460);
  assert.ok(client.includes('replySizeLabel'));
  assert.ok(client.includes('field(t("replySizeLabel"), replySizeInput(pet.replySize ?? 460'));
  assert.ok(client.includes('max: "1000"'));
  assert.ok(client.includes('const replySizePx = Number.isFinite(cfg.replySize) && cfg.replySize >= 120 && cfg.replySize <= 1000 ? cfg.replySize : 460;'));
  assert.ok(client.includes('resolveFontPx(cfg.font, replySizePx).bubble'));
  assert.ok(client.includes('pet.replySize >= 120 && pet.replySize <= 1000'));
  assert.ok(host.includes('function petReplySizeField('));
  assert.ok(host.includes('...petReplySizeField(p.replySize, base.replySize, label, id)'));
  assert.ok(host.includes('pet.replySize = replySize;'));
  const helper = fs.readFileSync(path.join(repoRoot, 'runtime', 'electron-helper', 'sprite', 'init.js'), 'utf8');
  assert.ok(helper.includes('--dsh-pet-font-whisper'));
});
