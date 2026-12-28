import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const bin = path.join(root, 'bin', process.platform === 'win32' ? 'valera-admin.exe' : 'valera-admin');
function run(dir, cmd, input = {}) {
  const r = spawnSync(bin, ['--root', dir, cmd], { input: JSON.stringify(input), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return JSON.parse(r.stdout);
}
test('Rust auditor core: defaults, update and notify mode never auto-resolves', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-admin-test-'));
  try {
    assert.equal(run(dir, 'config').auditor.mode, 'notify');
    const upd = run(dir, 'update-config', { mode: 'auto', safeActions: { recommendedAnswers: true } });
    assert.equal(upd.auditor.mode, 'auto');
    const item = { id: 'i1', kind: 'question', sessionNumber: 47, prompt: 'Улучшить сессию?', autoConfirmable: true, recommendedPayload: { answers: [] } };
    const auto = run(dir, 'handle-signal', { text: 'Требуется решение по сессии: сессия 47', items: [item] });
    assert.equal(auto.autoResolveId, 'i1');
    assert.match(auto.speak, /Аудитор автоматически выбрал/);
    run(dir, 'update-config', { mode: 'notify' });
    const notify = run(dir, 'handle-signal', { text: 'Требуется решение по сессии: сессия 47', items: [item] });
    assert.equal(notify.autoResolveId, null);
    assert.equal(notify.speak, 'Требуется решение по сессии: сессия 47');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Rust auditor core: главный выключатель глушит сигналы и не даёт включить полный доступ', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-admin-test-'));
  try {
    const init = run(dir, 'config').auditor;
    assert.equal(init.power, true);
    assert.equal(init.fullAccess, false);
    const on = run(dir, 'update-config', { fullAccess: true });
    assert.equal(on.auditor.fullAccess, true);
    const off = run(dir, 'update-config', { power: false });
    assert.equal(off.auditor.power, false);
    assert.equal(off.auditor.fullAccess, false, 'выключение Валеры сбрасывает полный доступ');
    const item = { id: 'i1', kind: 'question', sessionNumber: 48, prompt: 'Вопрос?', autoConfirmable: true, recommendedPayload: { answers: [] } };
    const silent = run(dir, 'handle-signal', { text: 'Требуется решение', items: [item] });
    assert.equal(silent.power, false);
    assert.equal(silent.speak, '');
    assert.deepEqual(silent.autoResolveIds, []);
    assert.equal(silent.autoResolveId, null);
    assert.equal(silent.signal, null, 'выключенная Валера не записывает сигналы');
    assert.equal(run(dir, 'signals').signals.length, 0);
    const tryOn = run(dir, 'update-config', { power: true, fullAccess: true });
    assert.equal(tryOn.auditor.power, true);
    assert.equal(tryOn.auditor.fullAccess, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Rust auditor core: полный доступ закрывает все пункты — рекомендации и резервные, тихо', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-admin-test-'));
  try {
    run(dir, 'update-config', { fullAccess: true });
    const a = { id: 'a', kind: 'approval', sessionNumber: 47, prompt: 'Разрешить инструмент?', autoConfirmable: true, recommendedPayload: 'allowed-once' };
    const b = { id: 'b', kind: 'question', sessionNumber: 47, prompt: 'Свободный вопрос?', autoConfirmable: false, recommendedPayload: null };
    const c = { id: 'c', kind: 'question', sessionNumber: 49, prompt: 'Ещё вопрос?', autoConfirmable: true, recommendedPayload: { answers: [{ id: 'q1', selected: ['Да'] }] } };
    const res = run(dir, 'handle-signal', { text: 'Требуется решение', items: [a, b, c] });
    assert.deepEqual(res.autoResolveIds, ['a', 'c']);
    assert.deepEqual(res.fallbackIds, ['b']);
    assert.equal(res.autoResolveId, 'a');
    assert.equal(res.speak, '', 'в полном доступе объявления не перебивают работу');
    assert.equal(res.signal.autoResolved, true);
    // Возврат к обычному режиму — снова только одиночный безопасный пункт в mode=auto.
    const normal = run(dir, 'update-config', { fullAccess: false, mode: 'auto', safeActions: { recommendedAnswers: true } });
    assert.equal(normal.auditor.fullAccess, false);
    const two = run(dir, 'handle-signal', { text: 'Два вопроса', items: [a, c] });
    assert.deepEqual(two.autoResolveIds, []);
    assert.equal(two.speak, 'Два вопроса');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
