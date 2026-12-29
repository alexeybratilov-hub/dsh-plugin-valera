// Булавка Валеры: кнопка кругового меню, постоянная фиксация позиции и запрет самостоятельного движения.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(repo, 'lib', 'client.js'), 'utf8');

test('булавка: восьмая кнопка кругового меню с pushpin-иконкой и активным стилем', () => {
  assert.match(source, /const RADIAL_COUNT = 8;/);
  assert.ok(source.includes("pin: '<path d=\"M9 3h6l-1 6 4 3v2H6v-2l4-3-1-6z\"/><path d=\"M12 14v7\"/>',"));
  assert.ok(source.includes('{ action: "valera-pin", role: "switch", icon: "pin", title: "Булавка", label: "Булавка"'));
  assert.ok(source.includes('[data-valera-radial-action=valera-pin][aria-checked=true] .dsh-pet-radial__icon'));
  assert.ok(source.includes('state = { ...state, pinned: next, error: "" };'));
  assert.ok(source.includes('localStorage.getItem(VALERA_PIN_STORAGE_KEY) === "1"'));
});

test('булавка: helper читает состояние из control API, иначе из localStorage', () => {
  const start = source.indexOf('const VALERA_PIN_STORAGE_KEY');
  const end = source.indexOf('/** Круговое меню', start);
  assert.ok(start >= 0 && end > start);
  const block = source.slice(start, end);
  const run = ({ control, stored }) => {
    const sandbox = { window: control === undefined ? {} : { __valeraControl: control }, localStorage: { getItem: (k) => k === 'valera.position-pinned.v1' ? stored : null } };
    if (control === undefined) delete sandbox.window.__valeraControl;
    vm.createContext(sandbox);
    vm.runInContext(block + '\nthis.result = valeraPositionPinnedNow();', sandbox);
    return sandbox.result;
  };
  assert.equal(run({ control: { isPinned: () => true }, stored: '0' }), true, 'control.isPinned имеет приоритет');
  assert.equal(run({ control: { isPinned: () => false }, stored: '1' }), false);
  assert.equal(run({ control: undefined, stored: '1' }), true, 'без control читается localStorage');
  assert.equal(run({ control: undefined, stored: '0' }), false);
});

test('булавка: останавливает авто-уход, случайную ходьбу и прерывает уже начатую прогулку; ручной drag не блокирует', () => {
  const avoidStart = source.indexOf('const autoAvoidAllowed = () => {');
  const avoidEnd = source.indexOf('\n\t\t\t};', avoidStart);
  assert.ok(avoidStart >= 0 && avoidEnd > avoidStart);
  const avoid = source.slice(avoidStart, avoidEnd);
  assert.match(avoid, /control\.isPinned\(\) === true\) return false;/);
  assert.match(avoid, /isAutoAvoidEnabled\(\) !== false/);
  assert.ok(source.includes('tryMove: (name) => valeraPositionPinnedNow() ? false : motion.walk.tryMove(name),'));
  assert.ok(source.includes('tryWalk: (name) => valeraPositionPinnedNow() ? false : motion.walk.tryMove(name)'));
  const walkStart = source.indexOf('function createWalk(');
  const walkEnd = source.indexOf('function createCardMotion(', walkStart);
  assert.ok(walkStart >= 0 && walkEnd > walkStart);
  const walk = source.slice(walkStart, walkEnd);
  assert.match(walk, /if \(valeraPositionPinnedNow\(\)\) \{\s*frame = null;\s*deps\.commit\(boxToRatio\(safeBox, viewport, \{ w: halfW, h: halfH \}\)\);\s*return;\s*\}/);
  // Ручное перетаскивание остаётся доступным: drag.onPointerDown не проверяет булавку.
  assert.match(source, /onPointerDown: \(e\) => \{ entry\.cancelHoverMenu\(\); drag\.onPointerDown\(e\); \}/);
});

test('булавка: control API хранит состояние и уведомляет питомца', () => {
  assert.match(source, /let positionPinned = false;[\s\S]{0,140}localStorage\.getItem\(VALERA_PIN_STORAGE_KEY\) === "1"/);
  assert.match(source, /function setPositionPinned\(next\) \{[\s\S]{0,500}localStorage\.setItem\(VALERA_PIN_STORAGE_KEY, positionPinned \? "1" : "0"\)[\s\S]{0,200}updateBadge\(\);/);
  assert.ok(source.includes('isPinned: () => positionPinned,'));
  assert.ok(source.includes('setPinned: (next) => { setPositionPinned(next === true); },'));
});
