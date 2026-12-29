// Адаптер Валеры-администратора: главный выключатель, полный доступ и авто-выключение после релиза.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createValeraAdminAgent, createValeraAdminRouteService, runRustAuditor, isGoalCompletionEvent } from '../lib/valera-admin.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function makeAgent(dir, spoken, manager = null) {
  const listeners = [];
  fs.writeFileSync(path.join(dir, 'valera-admin-session.json'), JSON.stringify({ sessionId: 's-admin', preset: 'valera-admin' }));
  const ctx = { on: (name, fn) => { if (name === 'session/event') listeners.push(fn); return () => {}; } };
  const agent = createValeraAdminAgent({ ctx, userRoot: dir, log: { warn() {}, info() {} }, speak: (t) => spoken.push(t), getManager: () => manager });
  const emit = (event) => { for (const fn of listeners) fn({ id: 's-admin' }, event); };
  return { agent, emit };
}

test('isGoalCompletionEvent распознаёт update_goal complete в прямом и PTC-вызове', () => {
  assert.equal(isGoalCompletionEvent({ type: 'tool/call', data: { name: 'update_goal', arguments: JSON.stringify({ action: 'complete', goal_id: 'g1' }) } }), true);
  assert.equal(isGoalCompletionEvent({ type: 'tool/ptc-dispatch', data: { name: 'update_goal', arguments: { action: 'complete' } } }), true);
  assert.equal(isGoalCompletionEvent({ type: 'tool/call', data: { name: 'update_goal', arguments: '{"action":"edit"}' } }), false);
  assert.equal(isGoalCompletionEvent({ type: 'tool/call', data: { name: 'pwsh', arguments: '{"action":"complete"}' } }), false);
  assert.equal(isGoalCompletionEvent(null), false);
});

test('полный доступ: handleAnnouncement сам закрывает рекомендации и резервные пункты; выключенная Валера молчит', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-admin-adapter-'));
  const spoken = [];
  const { agent } = makeAgent(dir, spoken);
  try {
    const rec = [];
    const best = [];
    const manager = {
      resolveRecommended: async (id) => { rec.push(id); return { ok: true }; },
      resolveBest: async (id) => { best.push(id); return { ok: true }; },
    };
    // getManager был передан как null; подменяем через замыкание невозможно — создаём отдельного агента с менеджером.
    const ctx2 = { on: () => () => {} };
    const agent2 = createValeraAdminAgent({ ctx: ctx2, userRoot: dir, log: { warn() {}, info() {} }, speak: (t) => spoken.push(t), getManager: () => manager });
    fs.writeFileSync(path.join(dir, 'valera-admin-session.json'), JSON.stringify({ sessionId: 's-admin', preset: 'valera-admin' }));
    runRustAuditor(dir, 'update-config', { power: true, fullAccess: true });
    const items = [
      { id: 'a', kind: 'approval', sessionNumber: 47, autoConfirmable: true, recommendedPayload: 'allowed-once' },
      { id: 'b', kind: 'question', sessionNumber: 47, autoConfirmable: false, recommendedPayload: null, prompt: 'Свободный вопрос?' },
    ];
    assert.equal(agent2.handleAnnouncement('Требуется решение по сессии: сессия 47', items), true);
    await sleep(150);
    assert.deepEqual(rec, ['a']);
    assert.deepEqual(best, ['b']);
    assert.deepEqual(spoken, [], 'в полном доступе объявления не озвучиваются');
    assert.equal(runRustAuditor(dir, 'signals').signals.length, 1);

    // Главный выключатель выключен: сигналы не принимаются, менеджер не вызывается, голос молчит.
    runRustAuditor(dir, 'update-config', { power: false });
    assert.equal(agent2.handleAnnouncement('Требуется решение по сессии: сессия 47', items), true);
    await sleep(60);
    assert.deepEqual(rec, ['a']);
    assert.deepEqual(best, ['b']);
    assert.deepEqual(spoken, []);
    assert.equal(runRustAuditor(dir, 'signals').signals.length, 1);
    assert.equal(runRustAuditor(dir, 'config').auditor.fullAccess, false);
    agent.dispose(); agent2.dispose();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('авто-выключение полного доступа: update_goal complete → в конце хода admin-сессии fullAccess=false', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-admin-adapter-'));
  const spoken = [];
  try {
    runRustAuditor(dir, 'update-config', { power: true, fullAccess: true });
    const { agent, emit } = makeAgent(dir, spoken);
    assert.equal(runRustAuditor(dir, 'config').auditor.fullAccess, true);
    emit({ type: 'tool/call', data: { name: 'update_goal', arguments: JSON.stringify({ action: 'complete' }) } });
    assert.equal(runRustAuditor(dir, 'config').auditor.fullAccess, true, 'до конца хода доступ ещё действует — идёт отчёт');
    emit({ type: 'turn/end', data: { reason: { kind: 'completed' } } });
    assert.equal(runRustAuditor(dir, 'config').auditor.fullAccess, false);
    assert.match(spoken.join(' '), /полный доступ выключен/i);
    // Обычный ход без завершения цели доступ не трогает.
    runRustAuditor(dir, 'update-config', { fullAccess: true });
    emit({ type: 'tool/call', data: { name: 'pwsh', arguments: '{}' } });
    emit({ type: 'turn/end', data: { reason: { kind: 'completed' } } });
    assert.equal(runRustAuditor(dir, 'config').auditor.fullAccess, true);
    agent.dispose();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('HTTP-маршрут админа: GET/POST переключает power и fullAccess, выключенная Валера не отвечает в чате', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-admin-adapter-'));
  const spoken = [];
  try {
    const { agent } = makeAgent(dir, spoken);
    const service = createValeraAdminRouteService(() => agent);
    const get = await service.handle({ rest: 'admin/auditor', method: 'GET' });
    assert.equal(get.status, 200);
    assert.equal(get.obj.ok, true);
    assert.equal(get.obj.status.auditor.power, true);
    assert.equal(get.obj.status.auditor.fullAccess, false);
    const on = await service.handle({ rest: 'admin/auditor', method: 'POST', body: JSON.stringify({ fullAccess: true }) });
    assert.equal(on.obj.status.auditor.fullAccess, true);
    assert.equal(await agent.isFullAccess(), true);
    const off = await service.handle({ rest: 'admin/auditor', method: 'POST', body: JSON.stringify({ power: false }) });
    assert.equal(off.obj.status.auditor.power, false);
    assert.equal(off.obj.status.auditor.fullAccess, false);
    await assert.rejects(agent.chat('привет'), /выключена/i);
    const back = await service.handle({ rest: 'admin/auditor', method: 'POST', body: JSON.stringify({ power: true }) });
    assert.equal(back.obj.status.auditor.power, true);
    assert.equal(back.obj.status.auditor.fullAccess, false);
    agent.dispose();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('включение полного доступа через HTTP сразу закрывает уже висящие запросы', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-admin-adapter-'));
  const spoken = [];
  try {
    const done = [];
    const manager = {
      snapshot: () => ({ pending: [{ id: 'p1', autoConfirmable: true }, { id: 'p2', autoConfirmable: false }] }),
      resolveRecommended: async (id) => { done.push('rec:' + id); return { ok: true }; },
      resolveBest: async (id) => { done.push('best:' + id); return { ok: true }; },
    };
    const { agent } = makeAgent(dir, spoken, manager);
    const service = createValeraAdminRouteService(() => agent);
    await service.handle({ rest: 'admin/auditor', method: 'POST', body: JSON.stringify({ fullAccess: true }) });
    await sleep(30);
    assert.deepEqual(done.sort(), ['best:p2', 'rec:p1']);
    agent.dispose();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function makeChatAgent(dir, overrides = {}) {
  const listeners = [];
  const archive = [...(overrides.archived ?? [])];
  const unarchived = [];
  const created = [];
  const prompts = [];
  const registry = {
    get archivedSessionIds() { return archive; },
    unarchiveSession: async (id) => {
      if (overrides.failUnarchive) throw new Error('archive store locked');
      unarchived.push(id);
      const index = archive.indexOf(id);
      if (index >= 0) archive.splice(index, 1);
    },
  };
  const controller = {
    create: async (request) => { created.push(request); return { sessionId: 's-new' }; },
    prompt: async (request) => {
      prompts.push(request);
      setTimeout(() => {
        for (const fn of listeners) fn({ id: request.sessionId }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'На связи' }] } } });
        for (const fn of listeners) fn({ id: request.sessionId }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
      }, 0);
    },
  };
  const ctx = {
    on: (name, fn) => { if (name === 'session/event') listeners.push(fn); return () => {}; },
    get: (name) => name === 'sessionController' ? controller : name === 'workspaceRegistry' ? registry : undefined,
  };
  fs.writeFileSync(path.join(dir, 'valera-admin-session.json'), JSON.stringify({ sessionId: 's-admin', preset: 'valera-admin' }));
  const agent = createValeraAdminAgent({ ctx, userRoot: dir, log: { warn() {}, info() {} }, speak: () => {} });
  return { agent, archive, unarchived, created, prompts };
}

test('чат автоматически возвращает архивную admin-сессию из архива', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-admin-adapter-'));
  try {
    runRustAuditor(dir, 'update-config', { power: true, fullAccess: false });
    const { agent, archive, unarchived, created, prompts } = makeChatAgent(dir, { archived: ['s-admin'] });
    const reply = await agent.chat('main', 'Привет');
    assert.equal(reply, 'На связи');
    assert.deepEqual(unarchived, ['s-admin']);
    assert.equal(archive.length, 0);
    assert.equal(created.length, 0);
    assert.equal(prompts[0].sessionId, 's-admin');
    agent.dispose();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('если снять сессию с архива не удалось, создаётся новая admin-сессия', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-admin-adapter-'));
  try {
    runRustAuditor(dir, 'update-config', { power: true, fullAccess: false });
    const { agent, created, prompts } = makeChatAgent(dir, { archived: ['s-admin'], failUnarchive: true });
    const reply = await agent.chat('main', 'Привет');
    assert.equal(reply, 'На связи');
    assert.equal(created.length, 1);
    assert.equal(prompts[0].sessionId, 's-new');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'valera-admin-session.json'), 'utf8'));
    assert.equal(saved.sessionId, 's-new');
    agent.dispose();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
