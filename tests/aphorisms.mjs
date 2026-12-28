import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAphorisms, validateAphorisms, createAphorismDeck } from '../lib/valera-aphorisms.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(repo, 'assets', 'aphorisms.json');
function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const BAD = /\b(поняла|решила|сказала|сделала|уверена|готова|рада|устала|согласна|пришла|ушла|смогла|забыла|нашла|взяла)\b/i;
const COUNT = 110;

test('база фраз: 110 уникальных мемных фраз Стэтхема, 10 тем, чистка списка', () => {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const v = validateAphorisms(raw, { expected: COUNT });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(raw.count, COUNT);
  assert.equal(v.count, COUNT);
  assert.match(raw.title, /Стэтхем/i);
  assert.match(JSON.stringify(raw), /мем/i);
  assert.match(JSON.stringify(raw), /выдум|фейк|не является|не подтвержд/i);
  const items = loadAphorisms(file);
  assert.equal(items.length, COUNT);
  assert.equal(new Set(items.map((x) => x.text)).size, COUNT);
  assert.equal(new Set(items.map((x) => x.theme)).size, 10);
  const texts = items.map((x) => x.text);
  const joined = '\n' + texts.join('\n') + '\n';
  assert.equal(texts[0], 'Если ты заблудился в лесу — иди домой.', 'вводный пример добавлен первым');
  for (const must of [
    'Работать на улице — не одно и то же, что протирать штаны с продюсерами и режиссёрами.',
    'Самое главное в жизни — это найти свой второй носок.',
    'Работа не волк. Никто не волк. Только волк — волк.',
    'Если ты смелый, ловкий и очень сексуальный — иди домой, ты пьян.',
    'Тут — это вам не там.',
    '«Жи-ши» пиши от души.',
    'Безнадёжно — это когда на крышку гроба падает земля. Остальное можно исправить.',
  ]) assert.ok(joined.includes('\n' + must + '\n'), 'нет обязательной фразы: ' + must);
  assert.equal(texts.filter((t) => t === 'Неважно, чем я занимаюсь: прыгаю в воду, гоняю на картинге или готовлю обед, — меня постоянно обуревает дух соперничества.').length, 1, 'дубль №38=№63 удалён');
  for (const item of items) {
    assert.ok(item.text.trim().length > 8, item.text);
    assert.match(item.text, /[А-Яа-яЁё]/, item.text);
    assert.doesNotMatch(item.text, /^\s*\d+[.)]\s/, 'нумерация не должна остаться: ' + item.text);
    assert.doesNotMatch(item.text, /,\s*или\s*\./, 'склейка №100 не должна остаться: ' + item.text);
    assert.doesNotMatch(item.text, BAD, item.text);
  }
  const keys = texts.map((t) => t.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim());
  assert.equal(new Set(keys).size, COUNT);
});

test('колода: все 110 без повторов, 111-й запускает новый цикл без повтора последнего', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-aph-'));
  const stateFile = path.join(tmp, 'state.json');
  const deck = createAphorismDeck({ file, stateFile, random: rng(7) });
  const seen = new Set();
  let last = null;
  for (let i = 0; i < COUNT; i += 1) {
    const item = deck.next();
    assert.ok(item && item.text, 'item ' + i);
    assert.equal(item.cycle, 1);
    assert.ok(!seen.has(item.id), 'repeat ' + item.id);
    seen.add(item.id); last = item;
  }
  assert.equal(seen.size, COUNT);
  const first2 = deck.next();
  assert.equal(first2.cycle, 2);
  assert.notEqual(first2.id, last.id, 'first of new cycle must differ from previous last');
  assert.ok(fs.existsSync(stateFile));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('колода: состояние переживает перезапуск и продолжает цикл', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-aph-'));
  const stateFile = path.join(tmp, 'state.json');
  const first = createAphorismDeck({ file, stateFile, random: rng(11) });
  const head = [];
  for (let i = 0; i < 10; i += 1) head.push(first.next().id);
  const restarted = createAphorismDeck({ file, stateFile, random: rng(99) });
  const seen = new Set(head);
  for (let i = 0; i < COUNT - 10; i += 1) {
    const item = restarted.next();
    assert.equal(item.cycle, 1);
    assert.ok(!seen.has(item.id), 'repeat after restart ' + item.id);
    seen.add(item.id);
  }
  assert.equal(seen.size, COUNT);
  assert.equal(restarted.next().cycle, 2);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('старое состояние колоды из 1000 id отвергается и не ломает загрузку', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-aph-'));
  const stateFile = path.join(tmp, 'old-state.json');
  fs.writeFileSync(stateFile, JSON.stringify({ version: 1, cycle: 5, order: Array.from({ length: 1000 }, (_, i) => i + 1), next: 500, lastId: 500, hybridCount: 3 }), 'utf8');
  const deck = createAphorismDeck({ file, stateFile, random: rng(13) });
  assert.equal(deck.summary().cycle, 1);
  assert.equal(deck.summary().position, 0);
  assert.equal(deck.summary().total, COUNT);
  const seen = new Set();
  for (let i = 0; i < COUNT; i += 1) {
    const item = deck.next();
    assert.equal(item.cycle, 1);
    assert.ok(!seen.has(item.id));
    seen.add(item.id);
  }
  assert.equal(seen.size, COUNT);
  assert.equal(deck.next().cycle, 2);
  const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(saved.order.length, COUNT);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('гибрид: ровно 50/50, чередование, состояние переживает перезапуск', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-aph-'));
  const stateFile = path.join(tmp, 'hybrid.json');
  const deck = createAphorismDeck({ file, stateFile, random: rng(5) });
  const modes = [];
  for (let i = 0; i < 20; i += 1) modes.push(deck.nextMode());
  assert.equal(modes.filter((m) => m === 'aphorism').length, 10);
  assert.equal(modes.filter((m) => m === 'live').length, 10);
  for (let i = 1; i < modes.length; i += 1) assert.notEqual(modes[i], modes[i - 1]);
  const again = createAphorismDeck({ file, stateFile, random: rng(6) });
  assert.notEqual(again.nextMode(), modes[19]);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('валидатор ловит дубли, пустые строки и нехватку; expected по умолчанию берётся из count', () => {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(validateAphorisms(raw).ok, true, 'count=110 принимается без явного expected');
  const base = loadAphorisms(file).slice(0, 5);
  assert.equal(validateAphorisms({ count: 5, items: base }, { expected: 5 }).ok, true);
  assert.equal(validateAphorisms({ items: [...base.slice(0, 4), base[0]] }, { expected: 5 }).ok, false);
  assert.equal(validateAphorisms({ items: [...base.slice(0, 4), { id: 5, theme: 'x', text: '   ' }] }, { expected: 5 }).ok, false);
  assert.equal(validateAphorisms({ items: base }, { expected: 6 }).ok, false);
  assert.equal(validateAphorisms({ count: 6, items: base }).ok, false, 'несовпадение count ловится');
  for (const broken of [null, undefined, {}, [], { items: [] }, { count: 0, items: [] }]) {
    assert.equal(validateAphorisms(broken).ok, false, 'пустой/битый raw без count должен отвергаться: ' + JSON.stringify(broken));
  }
});
