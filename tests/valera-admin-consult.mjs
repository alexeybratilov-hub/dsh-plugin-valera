// Инструмент valera_admin_consult: Валера принимает решения только в режиме «Админ».
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAdminTurnPrompt, createValeraAdminAgent, createValeraAdminTool, runRustAuditor } from '../lib/valera-admin.js';
const top = { agent: { session: { id: 's-lead', header: { id: 's-lead', title: 'Аудит DSH', delegationDepth: 0 } } } };
function stubAgent(status, chats = []) {
  return {
    adminSessionId: 's-admin',
    isPoweredOn: () => status.power !== false,
    isFullAccess: () => status.power !== false && status.full === true,
    async chat(pet, text, meta) { chats.push({ pet, text, meta }); if (status.throw) throw new Error('boom'); return 'РЕШЕНИЕ: делать по плану.'; },
  };
}
test('consult: вне админ-режима инструмент не принимает решение за пользователя', async () => {
  const chats = []; const status = { power: true, full: false };
  const tool = createValeraAdminTool(() => stubAgent(status, chats));
  const off = await tool.execute({ message: 'Какой объём аудита?' }, top);
  assert.equal(off.status, 'admin-off'); assert.equal(off.ok, false); assert.match(off.message, /пользователь/i); assert.equal(chats.length, 0);
  status.full = true; status.power = false;
  const poweredOff = await tool.execute({ message: 'вопрос' }, top); assert.equal(poweredOff.status, 'power-off'); assert.equal(chats.length, 0);
  assert.equal((await createValeraAdminTool(() => null).execute({ message: 'x' }, top)).status, 'unavailable');
});
test('consult: в админ-режиме передаёт контекст, сессию и возвращает ответ Валеры', async () => {
  const chats = []; const status = { power: true, full: true };
  const tool = createValeraAdminTool(() => stubAgent(status, chats));
  const res = await tool.execute({ message: 'Полный аудит, бэкап и Rust: реши объём и пилот.' }, top);
  assert.equal(res.ok, true); assert.equal(res.status, 'reply'); assert.match(res.reply, /^РЕШЕНИЕ:/); assert.match(res.message, /Ответ Валеры/);
  assert.deepEqual(chats[0], { pet: 'admin-consult', text: 'Полный аудит, бэкап и Rust: реши объём и пилот.', meta: { source: 'agent', sessionId: 's-lead', title: 'Аудит DSH' } });
  const rendered = tool.output.render({}, res); assert.equal(rendered[0].text, res.message);
  assert.equal(tool.parameters.required.includes('message'), true); assert.equal(tool.parameters.additionalProperties, false);
});
test('consult: субагент, сама Валера, пустое сообщение и ошибка отклоняются', async () => {
  const status = { power: true, full: true }; const tool = createValeraAdminTool(() => stubAgent(status));
  assert.equal((await tool.execute({ message: 'x' }, { agent: { session: { id: 'sub', header: { id: 'sub', delegationDepth: 1 } } } })).status, 'subagent');
  assert.equal((await tool.execute({ message: 'x' }, { agent: { session: { id: 'sub2', header: { id: 'sub2', origin: 'subagent' } } } })).status, 'subagent');
  assert.equal((await tool.execute({ message: 'x' }, { agent: { session: { id: 's-admin', header: { id: 's-admin' } } } })).status, 'self');
  assert.equal((await tool.execute({ message: '   ' }, top)).status, 'bad-request');
  status.throw = true; const failed = await tool.execute({ message: 'x' }, top); assert.equal(failed.status, 'error'); assert.match(failed.message, /boom/);
});
test('consult: реальный адаптер получает компактный конверт режима и метаданные вызывающей сессии', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-admin-consult-'));
  try {
    fs.writeFileSync(path.join(dir, 'valera-admin-session.json'), JSON.stringify({ sessionId: 's-admin', preset: 'valera-admin' }));
    runRustAuditor(dir, 'update-config', { power: true, fullAccess: true });
    let captured = ''; const listeners = [];
    const emit = (event) => { for (const fn of listeners) fn({ id: 's-admin' }, event); };
    const controller = { async prompt(input) { captured = input.content[0].text; emit({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'ВОПРОСЫ: Какой объём аудита?' }] } } }); emit({ type: 'turn/end', data: { reason: { kind: 'completed' } } }); } };
    const ctx = { on: (name, fn) => { if (name === 'session/event') listeners.push(fn); return () => {}; }, get: (name) => (name === 'sessionController' ? controller : undefined) };
    const agent = createValeraAdminAgent({ ctx, userRoot: dir, log: { warn() {}, info() {} }, speak() {} });
    try {
      const tool = createValeraAdminTool(() => agent);
      const res = await tool.execute({ message: 'Нужно решить по аудиту DSH.' }, top);
      assert.equal(res.status, 'reply'); assert.match(res.reply, /^ВОПРОСЫ:/);
      assert.match(captured, /^\[Режим «Админ»: ВКЛ — решай и действуй сам до результата\]/);
      assert.match(captured, /Обращение агента-исполнителя/); assert.match(captured, /s-lead/); assert.match(captured, /Аудит DSH/); assert.match(captured, /Нужно решить по аудиту DSH/);
      assert.doesNotMatch(captured, /Ты — Валера|постоянный агент-администратор|старший руководитель|полный доступ, инструменты/);
      assert.ok(captured.length < 290, 'конверт хода короткий, без повторения роли: ' + captured.length);
      assert.doesNotMatch(captured, /Запрос пользователя:/);
    } finally { agent.dispose(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('buildAdminTurnPrompt: роль не дублируется, режим и только реально ожидающие решения кратки', () => {
  const off = buildAdminTurnPrompt({ text: 'Привет', fullAccess: false });
  assert.equal(off, '[Режим «Админ»: ВЫКЛ — только советуй; решение и действия за пользователем]\n\nЗапрос пользователя: Привет');
  assert.ok(off.length < 160);
  assert.doesNotMatch(off, /Ты — Валера|постоянный агент-администратор|старший руководитель|valera_admin_consult/);

  const on = buildAdminTurnPrompt({ text: 'Сделай релиз', fullAccess: true, pending: [
    { kind: 'approval', sessionNumber: 7, prompt: 'Разрешить инструмент «pwsh»?', recommendedLabels: ['Да'], toolName: 'pwsh' },
    { kind: 'question', sessionTitle: 'Большая сессия', prompt: 'Продолжать?', recommendedLabels: ['Да (Recommended)'] },
  ] });
  assert.match(on, /^\[Режим «Админ»: ВКЛ — решай и действуй сам до результата\]/);
  assert.match(on, /Ожидают решения: 2/);
  assert.match(on, /- сессия 07 · подтверждение: «Разрешить инструмент «pwsh»\?» — рекомендуется: Да/);
  assert.match(on, /- сессия «Большая сессия» · вопрос: «Продолжать\?» — рекомендуется: Да \(Recommended\)/);
  assert.match(on, /\n\nЗапрос пользователя: Сделай релиз$/);
  assert.doesNotMatch(on, /Ты — Валера|старший руководитель|Последние сигналы аудитора/);
  assert.ok(on.length < 520);

  const many = Array.from({ length: 8 }, (_, i) => ({ kind: 'question', sessionNumber: i + 1, prompt: 'Вопрос ' + i }));
  const capped = buildAdminTurnPrompt({ text: 'x', fullAccess: false, pending: many });
  assert.match(capped, /Ожидают решения: 8/);
  assert.equal((capped.match(/^- /gm) || []).length, 6, '5 пунктов + строка «…ещё 3»');
  assert.match(capped, /…ещё 3/);
});
