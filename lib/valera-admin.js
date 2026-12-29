/**
 * Тонкий JS-адаптер Валеры-администратора.
 * Вся политика аудитора (режимы, категории, безопасные действия, авто-выбор) и
 * журнал сигналов живут в Rust-модуле rust/valera-admin (bin/valera-admin.exe).
 * Здесь остаются только DSH API: постоянная сессия admin-агента через
 * sessionController и приём готового решения Rust (`speak`, `autoResolveId`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const AUDITOR_DEFAULTS = Object.freeze({
  mode: 'notify',
  categories: Object.freeze({ approvals: true, questions: true, safety: true, audit: true }),
  safeActions: Object.freeze({ diagnostics: true, recommendedAnswers: false, safeApprovals: false }),
  dangerousRequireConfirmation: true,
});

function rustBinary() {
  const exe = process.platform === 'win32' ? 'valera-admin.exe' : 'valera-admin';
  const shipped = path.join(HERE, '..', 'bin', exe);
  if (fs.existsSync(shipped)) return shipped;
  return path.join(HERE, '..', 'rust', 'valera-admin', 'target', 'release', exe);
}

/** Событие журнала admin-сессии, означающее «цель выполнена» (update_goal action=complete). */
export function isGoalCompletionEvent(event) {
  if (!event || typeof event !== 'object') return false;
  const type = String(event.type || '');
  if (type !== 'tool/call' && type !== 'tool/ptc-dispatch') return false;
  const d = event.data && typeof event.data === 'object' ? event.data : {};
  if (d.name !== 'update_goal') return false;
  let args = d.arguments ?? d.input ?? d.args;
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { return false; } }
  return Boolean(args && typeof args === 'object' && args.action === 'complete');
}

function eventSessionId(session) {
  return String(session?.id ?? session?.header?.id ?? session?.session?.header?.id ?? session?.session?.id ?? '');
}

function clipAdminText(value, max = 120) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
}

/** Одна ожидающая решение карточка в компактной строке для контекста хода. */
function briefPendingDecision(item) {
  if (!item || typeof item !== 'object') return '';
  const where = Number.isFinite(item.sessionNumber)
    ? 'сессия ' + String(item.sessionNumber).padStart(2, '0')
    : (item.sessionTitle ? 'сессия «' + clipAdminText(item.sessionTitle, 50) + '»' : 'новая задача');
  const kind = item.kind === 'approval' ? 'подтверждение' : item.kind === 'question' ? 'вопрос' : 'уточнение';
  const fallbackQuestion = item.toolName ? 'Разрешить инструмент «' + item.toolName + '»?' : 'без описания';
  const prompt = clipAdminText(item.prompt || item.header || fallbackQuestion, 120);
  const recommended = Array.isArray(item.recommendedLabels) && item.recommendedLabels.length
    ? ' — рекомендуется: ' + clipAdminText(item.recommendedLabels.join(', '), 100)
    : '';
  return where + ' · ' + kind + ': «' + prompt + '»' + recommended;
}

/**
 * Текст хода для admin-сессии: только динамическое состояние + сам запрос.
 * Постоянная роль не дублируется (она в системной персоне пресета и навыке valera-admin).
 */
export function buildAdminTurnPrompt({ text = '', meta = {}, fullAccess = false, pending = [] } = {}) {
  const lines = [fullAccess
    ? '[Режим «Админ»: ВКЛ — решай и действуй сам до результата]'
    : '[Режим «Админ»: ВЫКЛ — только советуй; решение и действия за пользователем]'];
  const items = Array.isArray(pending) ? pending : [];
  if (items.length > 0) {
    lines.push('Ожидают решения: ' + items.length);
    for (const item of items.slice(0, 5)) {
      const brief = briefPendingDecision(item);
      if (brief) lines.push('- ' + brief);
    }
    if (items.length > 5) lines.push('- …ещё ' + (items.length - 5));
  }
  const requestHeading = meta && meta.source === 'agent'
    ? 'Обращение агента-исполнителя через valera_admin_consult (сессия ' + String(meta.sessionId || '?') + (meta.title ? ', «' + String(meta.title) + '»' : '') + '): '
    : 'Запрос пользователя: ';
  lines.push('', requestHeading + String(text ?? ''));
  return lines.join('\n');
}

export function runRustAuditor(userRoot, command, input = {}) {
  const bin = rustBinary();
  if (!fs.existsSync(bin)) throw new Error('Rust-модуль valera-admin не собран: ' + bin);
  const res = spawnSync(bin, ['--root', userRoot, command], {
    input: JSON.stringify(input), encoding: 'utf8', windowsHide: true, timeout: 8000,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error('valera-admin ' + command + ': ' + String(res.stderr || res.stdout || '').trim());
  try { return JSON.parse(String(res.stdout || '{}')); }
  catch (e) { throw new Error('valera-admin вернул не JSON: ' + String(e && e.message || e)); }
}

export function createValeraAdminAgent(options = {}) {
  const { ctx, userRoot, log, speak, getManager } = options;
  const adminPreset = typeof options.adminPreset === 'string' && options.adminPreset ? options.adminPreset : 'valera-admin';
  const sessionFile = path.join(userRoot, 'valera-admin-session.json');
  const contextFile = path.join(userRoot, 'valera-admin-context.json');
  const envLimit = Number(process.env.VALERA_ADMIN_MAX_CONTEXT_TOKENS);
  const maxAdminContextTokens = Number.isFinite(envLimit) && envLimit >= 20000 ? envLimit : 120000;
  let disposed = false;
  let active = null;
  let queue = Promise.resolve();
  let rotating = null;
  function readSessionMeta() {
    try {
      const v = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
      return {
        sessionId: typeof v?.sessionId === 'string' ? v.sessionId : '',
        preset: typeof v?.preset === 'string' ? v.preset : '',
      };
    } catch { return { sessionId: '', preset: '' }; }
  }
  const initialSession = readSessionMeta();
  let adminSessionId = initialSession.sessionId;
  let adminSessionPreset = initialSession.preset;
  let adminContextTokens = 0;
  try {
    const savedContext = JSON.parse(fs.readFileSync(contextFile, 'utf8'));
    if (savedContext && savedContext.sessionId === adminSessionId && Number.isFinite(savedContext.totalTokens)) {
      adminContextTokens = Number(savedContext.totalTokens);
    }
  } catch {}
  function persistContext(tokens) {
    try { fs.writeFileSync(contextFile, JSON.stringify({ sessionId: adminSessionId, totalTokens: tokens, updatedAt: new Date().toISOString() }, null, 2)); } catch {}
  }
  function storeSessionId(id, preset = adminPreset) {
    adminSessionId = id;
    adminSessionPreset = preset;
    try { fs.mkdirSync(userRoot, { recursive: true }); fs.writeFileSync(sessionFile, JSON.stringify({ sessionId: id, preset, updatedAt: new Date().toISOString() }, null, 2)); } catch {}
  }
  function applyAdminPermissions(sessionId) {
    try {
      const pp = ctx?.get?.('permissionPresets');
      if (pp && typeof pp.setPreset === 'function') {
        pp.setPreset({ sessionId, preset: 'danger-full-access' });
      }
    } catch (e) {
      log?.warn?.('[valera-admin] set full-access permission failed: ' + (e instanceof Error ? e.message : String(e)));
    }
  }
  function say(text) {
    const value = String(text || '').trim(); if (!value) return;
    try { speak?.(value); } catch (e) { log?.warn?.('[valera-admin] speak failed: ' + (e instanceof Error ? e.message : String(e))); }
  }
  function getAuditor() { return runRustAuditor(userRoot, 'config').auditor; }
  function setAuditor(patch) { return runRustAuditor(userRoot, 'update-config', patch || {}).auditor; }
  function resetAuditor() { return runRustAuditor(userRoot, 'update-config', { reset: true }).auditor; }
  function signals() { try { return runRustAuditor(userRoot, 'signals').signals || []; } catch { return []; } }
  function status() { const cfg = getAuditor(); const list = signals(); return { auditor: cfg, adminSessionId, busy: Boolean(active), signals: list.slice(-15) }; }
  /** Главный выключатель: true, пока Валера включена (по умолчанию true). */
  function isPoweredOn() { try { return getAuditor().power !== false; } catch { return true; } }
  /** Полный доступ действует только при включённой Валере. */
  function isFullAccess() { try { const a = getAuditor(); return a.power !== false && a.fullAccess === true; } catch { return false; } }
  function mapItem(item) {
    return {
      id: item.id, kind: item.kind, sessionNumber: item.sessionNumber, title: item.title, prompt: item.prompt, header: item.header,
      questions: Array.isArray(item.questions) ? item.questions.map(q => ({ id: q.id, question: q.question })) : [],
      autoConfirmable: item.autoConfirmable === true,
      recommendedPayload: item.recommendedPayload === undefined ? null : item.recommendedPayload,
    };
  }
  function handleAnnouncement(text, items = []) {
    const list = Array.isArray(items) ? items.filter(Boolean).map(mapItem) : [];
    // Выключенная Валера не принимает сигналы, не говорит и не действует.
    if (!isPoweredOn()) return true;
    let decision;
    try { decision = runRustAuditor(userRoot, 'handle-signal', { text: String(text || ''), items: list }); }
    catch (e) { log?.warn?.('[valera-admin] rust signal failed: ' + (e instanceof Error ? e.message : String(e))); return false; }
    const manager = getManager?.();
    const autoIds = Array.isArray(decision.autoResolveIds) && decision.autoResolveIds.length > 0
      ? decision.autoResolveIds.filter((id) => typeof id === 'string' && id)
      : (typeof decision.autoResolveId === 'string' && decision.autoResolveId ? [decision.autoResolveId] : []);
    const fallbackIds = Array.isArray(decision.fallbackIds) ? decision.fallbackIds.filter((id) => typeof id === 'string' && id) : [];
    const speakText = typeof decision.speak === 'string' ? decision.speak : '';
    if (manager && (autoIds.length > 0 || fallbackIds.length > 0)) {
      const total = autoIds.length + fallbackIds.length;
      void (async () => {
        let done = 0;
        for (const id of autoIds) {
          if (typeof manager.resolveRecommended !== 'function') continue;
          try { const res = await manager.resolveRecommended(id, 'auditor'); if (res && res.ok) done += 1; } catch {}
        }
        for (const id of fallbackIds) {
          if (typeof manager.resolveBest !== 'function') continue;
          try { const res = await manager.resolveBest(id, 'autopilot'); if (res && res.ok) done += 1; } catch {}
        }
        if (speakText) say(done > 0 || total === 0 ? speakText : text);
      })().catch(() => { if (speakText) say(text); });
      return true;
    }
    // В полном доступе без менеджера говорим только если Rust вернул текст решения.
    if (decision.speak) say(decision.speak);
    return true;
  }
  /** Включили полный доступ — сразу закрываем уже висящие подтверждения и вопросы. */
  async function flushPendingAutopilot() {
    if (!isPoweredOn() || !isFullAccess()) return 0;
    const manager = getManager?.();
    if (!manager || typeof manager.snapshot !== "function") return 0;
    const pending = Array.isArray(manager.snapshot()?.pending) ? manager.snapshot().pending : [];
    let done = 0;
    for (const item of pending) {
      if (!item || typeof item.id !== "string") continue;
      try {
        const res = item.autoConfirmable === true && typeof manager.resolveRecommended === "function"
          ? await manager.resolveRecommended(item.id, "auditor")
          : (typeof manager.resolveBest === "function" ? await manager.resolveBest(item.id, "autopilot") : null);
        if (res && res.ok) done += 1;
      } catch {}
    }
    return done;
  }
  // Метка: в текущем ходе admin-сессии цель отмечена выполненной — в конце хода выключим полный доступ.
  let goalCompleted = false;
  function onEvent(session, event) {
    if (!session || !event) return;
  const sid = eventSessionId(session);
  if (!adminSessionId || sid !== adminSessionId) return;
    if (event.type === 'assistant/message') {
      const usage = event.data?.usage;
      const total = Number(usage?.totalTokens);
      if (Number.isFinite(total) && total > 0) {
        adminContextTokens = total;
        persistContext(adminContextTokens);
      }
    }
    if (isGoalCompletionEvent(event)) goalCompleted = true;
    if (event.type === 'turn/end' && goalCompleted) {
      goalCompleted = false;
      if (isFullAccess()) {
        try {
          setAuditor({ fullAccess: false });
          say('Проект завершён: полный доступ выключен, Валера вернулась в обычный режим.');
        } catch (e) { log?.warn?.('[valera-admin] auto-off full access failed: ' + (e instanceof Error ? e.message : String(e))); }
      }
    }
    if (!active || sid !== active.sessionId) return;
    if (event.type === 'assistant/message') {
      const content = event.data?.message?.content;
      if (Array.isArray(content)) {
        const text = content.filter(p => p && p.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n').trim();
        if (text) active.text = text;
      }
    } else if (event.type === 'turn/end') {
      const req = active; active = null; clearTimeout(req.timer);
      const reason = event.data?.reason?.kind || 'unknown';
      if (reason === 'completed' && req.text) req.resolve(req.text);
      else req.reject(new Error('admin turn ended: ' + reason + (req.text ? '' : ' without text')));
    }
  }
  let offEvent = null;
  if (typeof ctx?.on === 'function') { try { offEvent = ctx.on('session/event', onEvent); } catch {} }
  let offAgentCreated = null;
  if (typeof ctx?.on === 'function') {
    try {
      offAgentCreated = ctx.on('agent/created', ({ agent } = {}) => {
        try {
          const session = agent?.session;
          const preset = session?.header?.agentPreset;
          if (preset === adminPreset && session?.id) applyAdminPermissions(session.id);
        } catch (e) {
          log?.warn?.('[valera-admin] agent/created permission hook failed: ' + (e instanceof Error ? e.message : String(e)));
        }
      });
    } catch {}
  }
  function controller() { try { return ctx?.get?.('sessionController'); } catch { return undefined; } }
  function isSessionArchived(sessionId) {
    try {
      const registry = ctx?.get?.('workspaceRegistry');
      const archived = registry?.archivedSessionIds;
      return Array.isArray(archived) && archived.includes(sessionId);
    } catch { return false; }
  }
  async function unarchiveSession(sessionId) {
    const registry = ctx?.get?.('workspaceRegistry');
    if (registry && typeof registry.unarchiveSession === 'function') {
      await registry.unarchiveSession(sessionId);
      return;
    }
    const wc = ctx?.get?.('workspaceController');
    if (wc && typeof wc.unarchiveSession === 'function') {
      await wc.unarchiveSession({ sessionId });
      return;
    }
    throw new Error('unarchiveSession недоступен');
  }
  function workspaceId() {
    try {
      const list = ctx?.get?.('workspaceRegistry')?.list?.() || [];
      const ws = list.find(w => /default-workspace/i.test(String(w?.path || ''))) || list[0];
      return String(ws?.workspaceId ?? ws?.id ?? '').trim();
    } catch { return ''; }
  }
  /**
   * A long-lived admin chat accumulates system catalogs, tool outputs and reasoning
   * on every turn. At ~350k tokens even a one-word greeting started taking 10-16 s.
   * Rotate only when the chat is idle: archive the old staff chat and create a
   * fresh persistent one with the same title, so the user still has ONE visible
   * admin chat while prompts stay fast.
   */
  async function rotateAdminSessionIfNeeded() {
    if (rotating) return rotating;
    if (active || !adminSessionId || adminContextTokens < maxAdminContextTokens) return undefined;
    rotating = (async () => {
      const oldId = adminSessionId;
      log?.info?.('[valera-admin] context ' + adminContextTokens + ' tokens exceeds ' + maxAdminContextTokens + '; rotating to a fresh admin session');
      try {
        const registry = ctx?.get?.('workspaceRegistry');
        if (registry && typeof registry.archiveSession === 'function') {
          await registry.archiveSession(oldId, {});
          log?.info?.('[valera-admin] archived bloated admin session ' + oldId);
        }
      } catch (error) {
        log?.warn?.('[valera-admin] could not archive old admin session ' + oldId + ': ' + (error instanceof Error ? error.message : String(error)));
      }
      adminSessionId = '';
      adminSessionPreset = adminPreset;
      adminContextTokens = 0;
      persistContext(0);
      const fresh = await ensureSession();
      log?.info?.('[valera-admin] fresh admin session ' + fresh + ' replaces ' + oldId + ' (context reset)');
    })();
    try { await rotating; } finally { rotating = null; }
    return undefined;
  }
  async function ensureSession() {
    const c = controller();
    if (!c) throw new Error('sessionController недоступен');
    if (adminSessionId && adminSessionPreset === adminPreset) {
      if (!isSessionArchived(adminSessionId)) return adminSessionId;
      try {
        await unarchiveSession(adminSessionId);
        log?.info?.('[valera-admin] unarchived persistent admin session ' + adminSessionId);
      } catch (e) {
        log?.warn?.('[valera-admin] unarchive admin session failed: ' + (e instanceof Error ? e.message : String(e)) + '; creating a new session');
        adminSessionId = '';
        adminSessionPreset = '';
      }
      if (adminSessionId && adminSessionPreset === adminPreset) return adminSessionId;
    }
    if (adminSessionId && adminSessionPreset !== adminPreset) {
      log?.info?.('[valera-admin] existing admin session uses preset "' + (adminSessionPreset || 'unknown') + '"; creating a new session in "' + adminPreset + '" mode');
      adminSessionId = '';
      adminSessionPreset = '';
    }
    if (typeof c.create !== 'function') throw new Error('sessionController.create недоступен');
    const wsId = workspaceId();
    const created = await c.create({ ...(wsId ? { workspaceId: wsId } : {}), agentPreset: adminPreset });
    const id = String(created?.sessionId ?? created?.agent?.id ?? created?.id ?? '').trim();
    if (!id) throw new Error('DSH не вернул sessionId администратора');
    storeSessionId(id, adminPreset);
    applyAdminPermissions(id);
    try { await c.rename?.({ sessionId: id, title: 'Валера — Админ' }); } catch {}
    log?.info?.('[valera-admin] created persistent admin session ' + id + ' in preset ' + adminPreset);
    return id;
  }
  /**
   * Компактный конверт хода. Роль, полномочия и протокол живут в system-персоне пресета
   * и навыке valera-admin, а не повторяются в каждом пользовательском сообщении.
   * Здесь — только изменяемое состояние (режим «Админ») и реально ожидающие решения.
   */
  function pendingDecisions() {
    try {
      const manager = getManager?.();
      const snap = manager && typeof manager.snapshot === 'function' ? manager.snapshot() : null;
      return Array.isArray(snap?.pending) ? snap.pending : [];
    } catch { return []; }
  }
  function adminTurnPrompt(text, meta = {}) {
    return buildAdminTurnPrompt({
      text,
      meta,
      fullAccess: isFullAccess(),
      pending: pendingDecisions(),
    });
  }
  async function runChat(text, meta = {}) {
    if (!isPoweredOn()) throw new Error('Валера выключена: включите тумблер «Валера включена» в левой панели.');
    const c = controller();
    if (!c || typeof c.prompt !== 'function') throw new Error('sessionController.prompt недоступен');
    if (rotating) { try { await rotating; } catch {} }
    await rotateAdminSessionIfNeeded();
    const sessionId = await ensureSession();
    if (active) throw new Error('администратор уже отвечает');
    return await new Promise((resolve, reject) => {
      const req = { sessionId, resolve, reject, text: '', timer: null };
      req.timer = setTimeout(() => { if (active === req) { active = null; reject(new Error('таймаут ответа администратора')); } }, 180000);
      active = req;
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(20000) : undefined;
      Promise.resolve(c.prompt({ sessionId, requestId: randomUUID(), content: [{ type: 'text', text: adminTurnPrompt(text, meta) }], mode: 'queue' }, signal)).catch((e) => {
        if (active === req) { active = null; clearTimeout(req.timer); reject(e); }
      });
    });
  }
  function chat(_petId, text, meta = {}) {
    const run = () => runChat(String(text || '').trim(), meta);
    const p = queue.then(run, run);
    queue = p.then(() => undefined, () => undefined);
    return p;
  }
  function dispose() {
    if (disposed) return; disposed = true;
    try { offEvent?.(); } catch {}
    try { offAgentCreated?.(); } catch {}
    if (active) { clearTimeout(active.timer); try { active.reject(new Error('admin disposed')); } catch {} active = null; }
  }
  return { get auditor() { return getAuditor(); }, get adminSessionId() { return adminSessionId; }, get adminPreset() { return adminPreset; }, getAuditor, setAuditor, resetAuditor, isPoweredOn, isFullAccess, flushPendingAutopilot, handleAnnouncement, chat, status, dispose };
}

const ADMIN_CONSULT_DESCRIPTION = 'Консультация с Валерой — голосовым ассистентом и доверенным лицом пользователя — в режиме «Админ». Используй для существенных решений по проекту (план, объём, приоритеты, компромиссы, выбор подхода), когда админ-режим включён. Передай полный контекст, факты и конкретный вопрос с рекомендацией. Валера ответит «РЕШЕНИЕ: …» или задаст тебе уточняющие вопросы «ВОПРОСЫ: …». Если она задала вопросы, ответь ей через этот же инструмент до начала работы. Не используй для тривиальных фактов. Когда админ-режим выключен, инструмент вернёт status=admin-off: решения принимает пользователь, задай вопрос ему. Только для обычных верхнеуровневых сессий.';

/** DSH-инструмент: лид или работник советуется с Валерой-администратором. */
export function createValeraAdminTool(getAgent) {
  return {
    name: 'valera_admin_consult',
    host: 'independent',
    description: ADMIN_CONSULT_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          description: 'Полный контекст обращения и вопрос к Валере. Если это ответ на её уточняющие вопросы — процитируй вопросы и дай ответы. Приложи факты, варианты и свою рекомендацию.',
        },
      },
      required: ['message'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          status: { type: 'string', enum: ['reply', 'admin-off', 'power-off', 'unavailable', 'subagent', 'self', 'bad-request', 'error'] },
          reply: { type: 'string' },
          message: { type: 'string' },
        },
        required: ['ok', 'status', 'message'],
      },
      render(_args, value) {
        return [{ type: 'text', text: String((value && value.message) || '') }];
      },
    },
    async execute(args, exec = {}) {
      const agent = getAgent?.();
      if (!agent) return { ok: false, status: 'unavailable', message: 'Валера-администратор ещё не готова.' };
      if (typeof agent.isPoweredOn === 'function' && !agent.isPoweredOn()) {
        return { ok: false, status: 'power-off', message: 'Валера выключена. Включите её в левой панели; пока решения принимает пользователь.' };
      }
      if (typeof agent.isFullAccess !== 'function' || !agent.isFullAccess()) {
        return { ok: false, status: 'admin-off', message: 'Режим «Админ» выключен — решения принимает пользователь. Задай вопрос пользователю; ответ Валеры в этом режиме не является решением.' };
      }
      const session = exec?.agent?.session;
      const header = session?.header && typeof session.header === 'object' ? session.header : {};
      const sessionId = String(header.id ?? session?.id ?? '').trim();
      const depth = Number(header.delegationDepth ?? 0);
      if ((Number.isFinite(depth) && depth > 0) || header.origin === 'subagent') {
        return { ok: false, status: 'subagent', message: 'valera_admin_consult доступен только обычной верхнеуровневой сессии; субагент и служебная сессия не могут принимать решения через Валеру.' };
      }
      if (sessionId && sessionId === agent.adminSessionId) {
        return { ok: false, status: 'self', message: 'Это сессия самой Валеры: consult самой себя запрещён.' };
      }
      const message = String(args?.message || '').trim();
      if (!message) return { ok: false, status: 'bad-request', message: 'Пустое обращение: передай контекст и вопрос Валере.' };
      try {
        const title = typeof header.title === 'string' ? header.title : '';
        const reply = await agent.chat('admin-consult', message, { source: 'agent', sessionId, title });
        return { ok: true, status: 'reply', reply, message: 'Ответ Валеры-администратора:\n' + reply };
      } catch (error) {
        return { ok: false, status: 'error', message: 'Валера-администратор не ответила: ' + (error instanceof Error ? error.message : String(error)) };
      }
    },
  };
}

export function createValeraAdminRouteService(getAgent) {
  function ok(obj = {}) { return { kind: 'json', status: 200, obj: { ok: true, ...obj } }; }
  function fail(reason, message, status = 200) { return { kind: 'json', status, obj: { ok: false, reason, message } }; }
  async function handle(input) {
    const { rest, method, body } = input;
    if (rest !== 'admin/auditor') return undefined;
    const agent = getAgent?.();
    if (!agent) return fail('unavailable', 'Аудитор ещё не готов', 503);
    try {
      if (method === 'GET') return ok({ status: agent.status() });
      if (method === 'POST' || method === 'PUT') {
        let patch; try { patch = JSON.parse(body || '{}'); } catch { return fail('invalid-json', 'Некорректный JSON'); }
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return fail('bad-request', 'Ожидался объект настроек');
        let wasFull = false;
        try { wasFull = agent.getAuditor().fullAccess === true; } catch {}
        if (patch.action === 'reset') agent.resetAuditor(); else agent.setAuditor(patch);
        try {
          if (!wasFull && agent.getAuditor().fullAccess === true && typeof agent.flushPendingAutopilot === 'function') {
            Promise.resolve(agent.flushPendingAutopilot()).catch(() => {});
          }
        } catch {}
        return ok({ status: agent.status() });
      }
      return fail('method-not-allowed', 'Метод не поддерживается', 405);
    } catch (e) { return fail('auditor-error', e instanceof Error ? e.message : String(e)); }
  }
  return { handle };
}
