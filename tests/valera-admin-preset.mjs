// Режим «Валера Админ»: отдельный пресет, полный доступ и миграция старой admin-сессии.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createValeraAdminAgent, runRustAuditor } from '../lib/valera-admin.js';

function makeCtx(controller, permissions) {
  const listeners = new Map();
  return {
    listeners,
    ctx: {
      on(name, fn) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); return () => {}; },
      get(name) {
        if (name === 'sessionController') return controller;
        if (name === 'permissionPresets') return permissions;
        if (name === 'workspaceRegistry') return { list: () => [{ workspaceId: 'ws-1', path: 'D:\\DSH\\default-workspace' }] };
        return undefined;
      },
    },
  };
}

test('ensureSession создаёт сессию в пресете valera-admin и включает полный доступ', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-admin-preset-'));
  try {
    fs.writeFileSync(path.join(dir, 'valera-admin-session.json'), JSON.stringify({ sessionId: 's-old', preset: 'ptc' }));
    runRustAuditor(dir, 'update-config', { power: true, fullAccess: true });
    const created = []; const perms = []; const renamed = [];
    let listeners;
    const controller = {
      async create(opts) { created.push(opts); return { sessionId: 's-new' }; },
      async rename(opts) { renamed.push(opts); },
      async prompt() {
        for (const fn of listeners.get('session/event') || []) fn({ id: 's-new' }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'готово' }] } } });
        for (const fn of listeners.get('session/event') || []) fn({ id: 's-new' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
      },
    };
    const built = makeCtx(controller, { setPreset(req) { perms.push(req); } });
    listeners = built.listeners;
    const agent = createValeraAdminAgent({ ctx: built.ctx, userRoot: dir, log: { warn() {}, info() {} }, speak() {}, getManager: () => null });
    try {
      assert.equal(agent.adminPreset, 'valera-admin');
      const reply = await agent.chat('привет');
      assert.equal(reply, 'готово');
      assert.equal(created.length, 1);
      assert.equal(created[0].agentPreset, 'valera-admin');
      assert.equal(created[0].workspaceId, 'ws-1');
      assert.deepEqual(perms[0], { sessionId: 's-new', preset: 'danger-full-access' });
      assert.equal(renamed[0].title, 'Валера — Админ');
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'valera-admin-session.json'), 'utf8'));
      assert.equal(saved.sessionId, 's-new');
      assert.equal(saved.preset, 'valera-admin');
    } finally { agent.dispose(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('agent/created включает полный доступ только для пресета valera-admin', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-admin-preset-'));
  try {
    fs.writeFileSync(path.join(dir, 'valera-admin-session.json'), JSON.stringify({ sessionId: 's-admin', preset: 'valera-admin' }));
    const perms = [];
    const built = makeCtx({}, { setPreset(req) { perms.push(req); } });
    const agent = createValeraAdminAgent({ ctx: built.ctx, userRoot: dir, log: { warn() {}, info() {} }, speak() {}, getManager: () => null });
    try {
      const created = built.listeners.get('agent/created') || [];
      assert.equal(created.length, 1);
      created[0]({ agent: { session: { id: 's-x', header: { agentPreset: 'valera-admin' } } } });
      created[0]({ agent: { session: { id: 's-y', header: { agentPreset: 'standard' } } } });
      assert.deepEqual(perms, [{ sessionId: 's-x', preset: 'danger-full-access' }]);
    } finally { agent.dispose(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
