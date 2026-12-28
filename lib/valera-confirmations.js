/**
 * Центр подтверждений, вопросов и уточнений Валеры.
 *
 * Собирает в одном месте:
 *  - запросы разрешения DSH (approval/request waterfall);
 *  - вопросы инструмента ask_user_question (user-questions/request waterfall);
 *  - собственные уточнения Валеры перед запуском задачи.
 *
 * Показывает их в диалоговом окне Валеры и умеет подтверждать рекомендованные
 * варианты голосовой командой. Перед подтверждением Валера переспрашивает,
 * что и в каких сессиях будет утверждено; «да» исполняет план, «нет»/тишина
 * оставляют всё в ожидании.
 */
import { formatSessionNumber, parseSessionNumberValue } from './valera-session-numbers.js';

export const CONFIRMATION_PLAN_TTL_MS = 30_000;
export const CONFIRMATION_ANNOUNCE_DELAY_MS = 250;
export const CONFIRMATION_EXPIRED_GRACE_MS = 5 * 60_000;
export const CONFIRMATION_SECTION = 'confirmations';

function normalizeText(raw) {
  return String(raw ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[«»"“”„]/g, ' ').replace(/\s+/g, ' ').trim();
}
function stripAddress(raw) {
  let text = normalizeText(raw);
  text = text.replace(/^(?:(?:эй|ну|слушай|пожалуйста)[\s,]+)?валера(?=$|[\s,!:.])[\s,!:.]+/u, '').trim();
  text = text.replace(/(?:[\s,]+валера)?[\s!?.]+$/u, '').trim();
  text = text.replace(/\s*,?\s*валера$/u, '').trim();
  return text;
}
export function cleanOptionLabel(label) {
  const raw = String(label ?? '');
  const cleaned = raw.replace(/\s*\(\s*recommended\s*\)\s*/ig, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || raw.trim();
}
export function isRecommendedLabel(label) {
  return /\(\s*recommended\s*\)|\bрекоменд/iu.test(String(label ?? ''));
}
function isAffirmativeLabel(label) {
  const text = cleanOptionLabel(label).toLowerCase().replace(/ё/g, 'е');
  return /^(?:да|yes|ок|окей|ok|разрешить|allow|approve|подтвердить|подтверждаю|запустить|выполнить|продолжить|согласовать|удалить|хорошо)(?=$|[\s,.:;!?—-])/u.test(text);
}
function isNegativeLabel(label) {
  const text = cleanOptionLabel(label).toLowerCase().replace(/ё/g, 'е');
  return /^(?:нет|no|отмена|отменить|отклонить|reject|decline|не\s+надо|не\s+запускать|оставить|позже|пропустить|cancel|skip)(?=$|[\s,.:;!?—-])/u.test(text);
}
function shorten(text, max = 90) {
  const chars = Array.from(String(text ?? '').replace(/\s+/g, ' ').trim());
  return chars.length > max ? chars.slice(0, max - 1).join('').trim() + '…' : chars.join('');
}

/** «да»/«нет» для вопроса-подтверждения плана. Вне плана не используется. */
export function parseYesNo(raw) {
  const text = stripAddress(raw);
  if (!text) return null;
  if (/^(?:да[\s,]+)?(?:нет|неа|неверно|не\s+верно|не\s+вс[её]|не\s+надо|не\s+подтверждаю|не\s+утверждаю|отмена|отмени|отменить|стоп|no|nope)(?:$|[\s,])/u.test(text)) return 'no';
  if (/^(?:да|ага|угу|верно|вс[её]\s+верно|точно|правильно|подтверждаю|подтверди|утверждаю|утверди|yes|ок|окей|хорошо)(?:$|[\s,])/u.test(text)) return 'yes';
  return null;
}

/** Короткое контекстное «да/нет» без объектов вроде «всё» или «сессию 12». */
function directYesNo(raw) {
  const text = stripAddress(raw).replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (/^(?:нет|неа|неверно|не\s+верно|не\s+надо|не\s+подтверждаю|не\s+утверждаю|отмена|отмени|отменить|стоп|no|nope)(?:\s+(?:пожалуйста|спасибо))*$/u.test(text)) return 'no';
  if (/^(?:да|ага|угу|верно|точно|правильно|подтверждаю|подтверди|подтвердить|утверждаю|утверди|утвердить|yes|ок|окей|хорошо)(?:\s+(?:пожалуйста|верно|точно|да|подтверждаю|подтверди|вс[её]\s+верно))*$/u.test(text)) return 'yes';
  return null;
}

/** Номера сессий из фразы «сессию 12 и 14», «двенадцать и четырнадцать», «только 12». */
export function extractSessionNumbers(raw) {
  const tokens = normalizeText(raw).replace(/[.,;:!?()]/g, ' ').replace(/№/g, ' № ').split(/\s+/).filter(Boolean);
  const skip = new Set(['в', 'во', 'на', 'сессия', 'сессии', 'сессию', 'сессией', 'сессиях', 'сессиям', 'сеанс', 'сеансе', 'сеанса', 'сеансы', 'чат', 'чате', 'чату', 'чатом', 'номер', 'номером', 'номера', 'только', 'для', 'и', 'да', 'еще', 'ещё', 'плюс', 'пожалуйста', '№', 'это', 'подтвердить', 'утвердить']);
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (skip.has(token)) { i += 1; continue; }
    let found = null;
    let used = 0;
    for (let len = Math.min(3, tokens.length - i); len >= 1; len -= 1) {
      const value = parseSessionNumberValue(tokens.slice(i, i + len).join(' '));
      if (value !== null && value > 0) { found = value; used = len; break; }
    }
    if (found !== null) { if (!out.includes(found)) out.push(found); i += used; continue; }
    i += 1;
  }
  return out;
}

/**
 * Голосовая команда подтверждения: «подтверди всё», «подтверждаю все»,
 * «утверждаю все», «подтверждаю», «подтверди сессию 12», «утверди 12 и 14».
 * Возвращает null для обычных фраз.
 */
export function parseConfirmationCommand(raw) {
  const text = stripAddress(raw);
  if (!text) return null;
  const match = text.match(/^(?:пожалуйста[\s,]+)?(подтверди|подтвердите|утверди|утвердите|подтверждаю|утверждаю|подтверждаем|утверждаем)(?:[\s,]+(?:пожалуйста[\s,]+)?(.*))?$/u);
  if (!match) return null;
  let rest = (match[2] || '').trim().replace(/^[\s,.:;!?]+|[\s,.:;!?]+$/g, '');
  if (!rest || /^пожалуйста$/u.test(rest)) return { type: 'confirm', scope: 'all', sessions: [] };
  if (/^(?:вс[её]|всех|все\s+варианты|все\s+подтверждения|всю\s+работу|общ\w*|это(?:\s+вс[её])?)(?:\s|$)/u.test(rest)) return { type: 'confirm', scope: 'all', sessions: [] };
  const sessions = extractSessionNumbers(rest);
  if (sessions.length > 0) return { type: 'confirm', scope: 'sessions', sessions };
  return null;
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function publicOption(option) {
  return {
    id: typeof option.id === 'string' ? option.id : '',
    label: typeof option.label === 'string' ? option.label : '',
    displayLabel: cleanOptionLabel(option.label),
    description: typeof option.description === 'string' ? option.description : '',
    recommended: option.recommended === true,
    ...(typeof option.value === 'string' ? { value: option.value } : {}),
  };
}
function publicQuestion(q) {
  return {
    id: String(q.id ?? ''),
    question: typeof q.question === 'string' ? q.question : '',
    detail: typeof q.detail === 'string' ? q.detail : '',
    header: typeof q.header === 'string' ? q.header : '',
    multiSelect: q.multiSelect === true,
    options: Array.isArray(q.options) ? q.options.map(publicOption) : [],
  };
}
function publicItem(item) {
  return {
    id: item.id,
    kind: item.kind,
    approval: item.approval === true,
    scopeType: item.scopeType || 'session',
    sessionId: item.sessionId || '',
    sessionNumber: Number.isFinite(item.sessionNumber) ? item.sessionNumber : null,
    sessionTitle: item.sessionTitle || '',
    title: item.title || '',
    prompt: item.prompt || '',
    detail: item.detail || '',
    header: item.header || '',
    toolName: item.toolName || '',
    reason: item.reason || '',
    options: Array.isArray(item.options) ? item.options.map(publicOption) : [],
    questions: Array.isArray(item.questions) ? item.questions.map(publicQuestion) : [],
    recommendedLabels: Array.isArray(item.recommendedLabels) ? item.recommendedLabels.slice() : [],
    autoConfirmable: item.autoConfirmable === true,
    yesNo: item.yesNo === true,
    createdAt: item.createdAt,
  };
}

/** План действий для одного пункта (для озвучки и UI). */
function summaryFor(item) {
  const where = Number.isFinite(item.sessionNumber)
    ? 'сессия ' + formatSessionNumber(item.sessionNumber)
    : item.sessionTitle ? 'сессия «' + item.sessionTitle + '»' : 'новая задача';
  if (item.kind === 'approval') {
    const chosen = item.options?.find((o) => o.value === item.recommendedPayload);
    const action = chosen ? cleanOptionLabel(chosen.label) : 'разрешить';
    const prompt = item.prompt || (item.toolName ? 'Разрешить инструмент «' + item.toolName + '»?' : 'Разрешить выполнение?');
    return where + ' — «' + shorten(prompt, 120) + '» Рекомендуется: «' + action + '»';
  }
  if (item.kind === 'question') {
    if (Array.isArray(item.questions) && item.questions.length > 1) {
      return where + ' — «' + shorten(item.prompt, 110) + '». Рекомендуемые ответы готовы (вопросов: ' + item.questions.length + ')';
    }
    const labels = item.recommendedLabels?.length ? item.recommendedLabels.join(', ') : 'рекомендованный вариант';
    return where + ' — «' + shorten(item.prompt, 100) + '». Рекомендуется выбрать: «' + labels + '»';
  }
  const chosen = item.options?.find((o) => o.value === item.recommendedPayload);
  return where + ' — рекомендуется: «' + shorten(chosen ? cleanOptionLabel(chosen.label) : 'рекомендованный вариант', 100) + '»';
}

function announcementFor(items) {
  if (items.length === 1) {
    const item = items[0];
    const word = item.kind === 'approval' || item.approval === true ? 'подтверждение' : 'уточнение';
    const summary = summaryFor(item);
    const lead = 'Требуется решение по сессии: ' + summary + '. ';
    if (item.autoConfirmable !== true) return lead + 'Нужен ваш ответ.';
    if (item.yesNo === true) return lead + 'Скажите «да» или «нет».';
    return lead + 'Выполнить рекомендуемые действия? Скажите «да» или «нет».';
  }
  return 'Требуется решение по сессии: ' + items.map(summaryFor).join('; ') + '. Скажите «подтверди всё» или назовите сессию, если хотите выполнить рекомендованное.';
}

export function createConfirmationManager(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const announce = typeof options.announce === 'function' ? options.announce : () => {};
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
  const planTtlMs = Number.isFinite(options.planTtlMs) && options.planTtlMs > 0 ? options.planTtlMs : CONFIRMATION_PLAN_TTL_MS;
  const announceDelayMs = Number.isFinite(options.announceDelayMs) && options.announceDelayMs >= 0 ? options.announceDelayMs : CONFIRMATION_ANNOUNCE_DELAY_MS;
  const pending = new Map();
  let seq = 0;
  let revision = 0;
  let plan = null;
  let planTimer = null;
  let announceTimer = null;
  let announceQueue = [];
  let lastExpiredPlanAt = 0;
  let disposed = false;

  function snapshot() {
    return {
      version: 1,
      revision,
      updatedAt: new Date(now()).toISOString(),
      pending: Array.from(pending.values()).map(publicItem),
      plan: plan ? {
        id: plan.id,
        text: plan.text,
        items: plan.items.map((p) => ({ itemId: p.itemId, sessionNumber: p.sessionNumber, summary: p.summary })),
        createdAt: plan.createdAt,
        expiresAt: plan.expiresAt,
      } : null,
    };
  }
  function emit() {
    revision += 1;
    const snap = snapshot();
    try { onChange(snap); } catch {}
  }
  function clearPlanTimer() {
    if (planTimer !== null) { clearTimeout(planTimer); planTimer = null; }
  }
  function flushAnnouncements() {
    if (announceTimer !== null) { clearTimeout(announceTimer); announceTimer = null; }
    if (disposed) { announceQueue = []; return; }
    const items = announceQueue.filter((it) => pending.has(it.id));
    announceQueue = [];
    if (items.length === 0) return;
    const text = announcementFor(items);
    if (text) { try { announce(text, items); } catch {} }
  }
  function queueAnnouncement(item) {
    announceQueue.push(item);
    if (announceDelayMs === 0) { flushAnnouncements(); return; }
    if (announceTimer === null) {
      announceTimer = setTimeout(() => { announceTimer = null; flushAnnouncements(); }, announceDelayMs);
      announceTimer.unref?.();
    }
  }
  function addItem(desc) {
    if (disposed) throw new Error('confirmation manager disposed');
    const id = 'conf-' + (++seq).toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const item = { ...desc, id, createdAt: now(), status: 'pending' };
    if (item.dedupeKey) {
      for (const [oldId, old] of pending) if (old.dedupeKey === item.dedupeKey) pending.delete(oldId);
    }
    pending.set(id, item);
    if (desc.announce !== false) queueAnnouncement(item);
    emit();
    return item;
  }
  function dropFromPlan(itemId) {
    if (!plan) return;
    plan.items = plan.items.filter((p) => p.itemId !== itemId);
    if (plan.items.length === 0) { clearPlanTimer(); plan = null; }
  }
  async function resolveItemInternal(id, payload, source, skipEmit) {
    const item = pending.get(id);
    if (!item) return { ok: false, reason: 'not-found', message: 'Уже неактуально' };
    pending.delete(id);
    dropFromPlan(id);
    let result;
    let ok = true;
    let message = '';
    try {
      result = await item.resolve(payload);
      if (result && result.ok === false) { ok = false; message = result.message || 'Не удалось выполнить'; }
    } catch (error) {
      ok = false; message = String(error?.message || error);
    }
    if (!skipEmit) emit();
    return { ok, result, message, item: publicItem(item), source };
  }
  async function resolveItem(id, payload, source = 'ui') {
    return await resolveItemInternal(id, payload, source, false);
  }
  function removeItem(id) {
    const item = pending.get(id);
    if (!item) return false;
    pending.delete(id);
    dropFromPlan(id);
    emit();
    return true;
  }
  function expirePlan() {
    if (!plan) return;
    clearPlanTimer();
    plan = null;
    lastExpiredPlanAt = now();
    emit();
  }
  function cancelPlan(reason = 'cancel') {
    if (!plan) return { handled: true, kind: 'no-plan', text: 'Нет активного подтверждения.' };
    clearPlanTimer();
    plan = null;
    lastExpiredPlanAt = 0;
    emit();
    return { handled: true, kind: 'plan-cancelled', text: 'Хорошо, ничего не подтверждаю. Жду вашего решения.' };
  }
  async function confirmPlan() {
    if (!plan) return { handled: true, kind: 'no-plan', text: 'Нет активного подтверждения.' };
    if (now() >= plan.expiresAt) { expirePlan(); return { handled: true, kind: 'plan-expired', text: 'Время на подтверждение истекло, ничего не подтверждаю. Скажите «подтверди всё» ещё раз.' }; }
    const current = plan;
    clearPlanTimer();
    plan = null;
    lastExpiredPlanAt = 0;
    const done = [];
    const failed = [];
    const stale = [];
    for (const p of current.items) {
      if (!pending.has(p.itemId)) { stale.push(p); continue; }
      const res = await resolveItemInternal(p.itemId, p.payload, 'plan', true);
      if (res.ok) done.push(p.summary);
      else if (res.reason === 'not-found') stale.push(p);
      else failed.push({ summary: p.summary, message: res.message });
    }
    emit();
    let text;
    if (done.length > 0) text = 'Подтверждаю: ' + done.join('; ') + '. Продолжаю работу.';
    else text = 'Ничего не подтвердил: подтверждения уже неактуальны.';
    if (failed.length > 0) text += ' Не удалось: ' + failed.map((f) => f.summary + (f.message ? ' (' + f.message + ')' : '')).join('; ') + '.';
    if (stale.length > 0) text += ' Уже неактуально: ' + stale.map((s) => s.summary).join('; ') + '.';
    return { handled: true, kind: 'confirmed', text, confirmed: done.length, failed: failed.length, stale: stale.length };
  }
  function beginPlan(items, meta = {}) {
    if (!items.length) return { handled: true, kind: 'no-pending', text: 'Сейчас нет ожидающих подтверждений или уточнений.' };
    const planned = [];
    const skipped = [];
    for (const item of items) {
      if (item.autoConfirmable === true && item.recommendedPayload !== undefined) planned.push({ itemId: item.id, payload: item.recommendedPayload, sessionNumber: Number.isFinite(item.sessionNumber) ? item.sessionNumber : null, summary: summaryFor(item) });
      else skipped.push(item);
    }
    if (planned.length === 0) {
      const where = skipped.map((it) => Number.isFinite(it.sessionNumber) ? 'сессии ' + formatSessionNumber(it.sessionNumber) : it.sessionTitle ? 'сессии «' + it.sessionTitle + '»' : 'новой задаче').join(', ');
      return { handled: true, kind: 'needs-input', text: 'Автоматически подтвердить нечего: в ' + where + ' нужен ваш ответ. Откройте окно подтверждений.' };
    }
    let text = 'Выполнить рекомендуемые действия: ' + planned.map((p) => p.summary).join('; ') + '? Всё верно? Скажите «да» или «нет».';
    if (meta.missingSessions?.length) text += ' В ' + meta.missingSessions.map((n) => 'сессии ' + formatSessionNumber(n)).join(', ') + ' нет ожидающих подтверждений.';
    if (skipped.length > 0) text += ' Без автоматического подтверждения останутся: ' + skipped.map((it) => Number.isFinite(it.sessionNumber) ? 'сессия ' + formatSessionNumber(it.sessionNumber) : 'новая задача').join(', ') + '.';
    const createdAt = now();
    const expiresAt = createdAt + planTtlMs;
    const planId = 'plan-' + (++seq).toString(36);
    plan = { id: planId, text, items: planned, skipped: skipped.map((it) => it.id), createdAt, expiresAt };
    clearPlanTimer();
    planTimer = setTimeout(() => { if (plan && plan.id === planId) expirePlan(); }, planTtlMs);
    planTimer.unref?.();
    lastExpiredPlanAt = 0;
    emit();
    return { handled: true, kind: 'confirmation-plan', text, planId, itemIds: planned.map((p) => p.itemId), skipped: skipped.map(publicItem) };
  }
  function planFromCommand(cmd) {
    if (!cmd || cmd.type !== 'confirm') return null;
    let items = Array.from(pending.values());
    let missingSessions = [];
    if (cmd.scope === 'sessions') {
      const wanted = new Set(cmd.sessions);
      const found = items.filter((it) => Number.isFinite(it.sessionNumber) && wanted.has(it.sessionNumber));
      const foundNums = new Set(found.map((it) => it.sessionNumber));
      missingSessions = cmd.sessions.filter((n) => !foundNums.has(n));
      if (found.length === 0) {
        const where = cmd.sessions.length === 1 ? 'сессии ' + formatSessionNumber(cmd.sessions[0]) : 'указанных сессиях';
        return { handled: true, kind: 'no-pending', text: 'В ' + where + ' нет ожидающих подтверждений или уточнений.' };
      }
      items = found;
    }
    return beginPlan(items, { missingSessions });
  }
  function handlePlanReply(raw) {
    if (plan) {
      if (now() >= plan.expiresAt) { expirePlan(); }
      else {
        const yn = parseYesNo(raw);
        if (yn === 'yes') return confirmPlan();
        if (yn === 'no') return cancelPlan('no');
        cancelPlan('other');
        return null;
      }
    }
    if (!plan && lastExpiredPlanAt > 0 && now() - lastExpiredPlanAt < CONFIRMATION_EXPIRED_GRACE_MS) {
      const yn = parseYesNo(raw);
      if (yn) { lastExpiredPlanAt = 0; return { handled: true, kind: 'plan-expired', text: 'Время на подтверждение истекло, ничего не подтверждаю. Скажите «подтверди всё» ещё раз, когда будете готовы.' }; }
    }
    return null;
  }
  async function handleVoiceInput(raw) {
    if (disposed) return null;
    const planReply = handlePlanReply(raw);
    if (planReply) return await planReply;
    const items = Array.from(pending.values());
    const auto = items.filter((it) => it.autoConfirmable === true && it.recommendedPayload !== undefined);
    const cmd = parseConfirmationCommand(raw);
    const yn = parseYesNo(raw);
    const direct = directYesNo(raw);
    async function decideDirect(item, answer) {
      if (answer === 'yes') {
        const res = await resolveItemInternal(item.id, item.recommendedPayload, 'voice', false);
        if (res.ok) return { handled: true, kind: 'confirmed', text: 'Подтверждаю: ' + summaryFor(item) + '. Продолжаю работу.', confirmed: 1 };
        return { handled: true, kind: 'confirm-failed', text: 'Не удалось подтвердить: ' + summaryFor(item) + '. ' + (res.message || '') };
      }
      if (item.yesNo === true && item.negativePayload !== undefined) {
        const res = await resolveItemInternal(item.id, item.negativePayload, 'voice', false);
        if (res.ok) return { handled: true, kind: 'rejected', text: 'Отклоняю: ' + summaryFor(item) + '.', rejected: 1 };
        return { handled: true, kind: 'reject-failed', text: 'Не удалось отклонить: ' + summaryFor(item) + '. ' + (res.message || '') };
      }
      return { handled: true, kind: 'kept-waiting', text: 'Хорошо, не выполняю. Жду вашего решения.' };
    }
    if (items.length === 1 && auto.length === 1) {
      const answer = cmd ? direct : (direct || yn);
      if (answer) return await decideDirect(auto[0], answer);
    }
    if (cmd) return planFromCommand(cmd);
    if (yn && auto.length > 0) {
      if (yn === 'yes') {
        const planned = planFromCommand({ type: 'confirm', scope: 'all' });
        if (planned) return planned;
      }
      return { handled: true, kind: 'kept-waiting', text: 'Хорошо, ничего не подтверждаю. Жду вашего решения.' };
    }
    return null;
  }
  /** Текст для модели Валеры: что именно ждёт решения в каких сессиях и что рекомендуется. */
  function contextText() {
    const items = Array.from(pending.values());
    const lines = ['[Контекст подтверждений Валеры]'];
    if (items.length > 0 || plan) {
      lines.push('Валера — администратор-аудитор и хост, а не решающая сторона. Он озвучивает пользователю, какая сессия требует внимания и какую рекомендацию даёт аудит, но не принимает решение от имени пользователя. Подтверждать или отклонять можно только по явной команде пользователя.');
    }
    if (items.length === 0) {
      lines.push('Ожидающих подтверждений и уточнений сейчас нет. Старые запросы из истории уже неактуальны — не упоминай их как ожидающие и не предлагай подтвердить.');
    } else {
      lines.push('Ожидают решения (' + items.length + '):');
      for (const item of items) {
        const kind = item.kind === 'approval' || item.approval === true ? 'подтверждение' : item.kind === 'clarify' ? 'уточнение по новой задаче' : 'уточнение';
        const where = Number.isFinite(item.sessionNumber)
          ? 'сессия ' + formatSessionNumber(item.sessionNumber)
          : item.sessionTitle ? 'сессия «' + shorten(item.sessionTitle, 60) + '»' : item.scopeType === 'pet' ? 'новая задача' : 'сессия без номера';
        const rec = item.autoConfirmable === true
          ? 'рекомендуется: ' + (item.recommendedLabels?.length ? item.recommendedLabels.join(', ') : 'подтвердить')
          : 'нет рекомендованного варианта — нужен ручной ответ';
        lines.push('- ' + kind + ' — ' + where + ': «' + shorten(item.prompt, 160) + '»; ' + rec + '.');
      }
    }
    if (plan) lines.push('Активный план подтверждения (ждёт «да» или «нет»): ' + plan.text);
    lines.push('Пользователь может сказать «да/верно/подтверждаю» — для одного однозначного запроса или активного плана; «нет/отмена» — отказаться; «подтверди всё» или «подтверди сессию N» — запросить подтверждение рекомендованного (Валера переспросит и ждёт «да» или «нет»). Обязательно учитывай этот список: если спрашивают, что подтвердить или уточнить, — перечисли конкретные пункты, сессию и рекомендуемый вариант из списка; не выдумывай сессии и не подтверждай сам без явной команды.');
    return lines.join('\n');
  }
  async function resolveRecommended(id, source = 'auditor') {
    const item = pending.get(id);
    if (!item) return { ok: false, reason: 'not-found', message: 'Уже неактуально' };
    if (item.autoConfirmable !== true || item.recommendedPayload === undefined) return { ok: false, reason: 'not-auto', message: 'Нет рекомендованного варианта для автоматического выбора' };
    return await resolveItemInternal(id, item.recommendedPayload, source, false);
  }
  /** Лучший вариант для автопилота, когда готовой рекомендации нет: первый рекомендованный/первый вариант, иначе — решение на усмотрение исполнителя. */
  function bestPayloadFor(item) {
    if (item.recommendedPayload !== undefined) return item.recommendedPayload;
    if (item.kind === 'approval') return 'allowed-once';
    if (item.kind === 'clarify') return 'new';
    if (item.kind === 'question') {
      const qs = Array.isArray(item.questions) ? item.questions : [];
      if (qs.length === 0) return undefined;
      const answers = qs.map((q) => {
        const id = String(q?.id ?? '');
        const options = Array.isArray(q?.options) ? q.options : [];
        if (options.length === 0) return { id, selected: [], custom: 'Действуй по своему усмотрению в рамках порученного проекта.' };
        const rec = options.filter((o) => o && o.recommended === true && typeof o.label === 'string');
        const chosen = rec.length > 0 ? (q.multiSelect === true ? rec : [rec[0]]) : [options[0]];
        return { id, selected: chosen.map((o) => String(o.label)) };
      });
      return { answers };
    }
    return undefined;
  }
  /** Полный доступ: закрыть пункт лучшим доступным решением (в том числе без рекомендованного ответа). */
  async function resolveBest(id, source = 'autopilot') {
    const item = pending.get(id);
    if (!item) return { ok: false, reason: 'not-found', message: 'Уже неактуально' };
    const payload = bestPayloadFor(item);
    if (payload === undefined) return { ok: false, reason: 'no-best', message: 'Нет варианта для автовыбора' };
    return await resolveItemInternal(id, payload, source, false);
  }
  async function respondItem(id, input) {
    const item = pending.get(id);
    if (!item) return { ok: false, reason: 'not-found', message: 'Уже неактуально' };
    let payload;
    if (item.kind === 'approval') {
      if (input?.value === 'allowed-once' || input?.value === 'rejected') payload = input.value;
      else return { ok: false, reason: 'bad-value', message: 'Некорректное решение' };
    } else if (item.kind === 'question') {
      if (!input || !Array.isArray(input.answers) || input.answers.length === 0) return { ok: false, reason: 'bad-answers', message: 'Нет ответа' };
      const answers = input.answers.filter((a) => a && typeof a.id === 'string').map((a) => ({ id: a.id, selected: Array.isArray(a.selected) ? a.selected.filter((s) => typeof s === 'string') : [], ...(typeof a.custom === 'string' && a.custom.trim() ? { custom: a.custom.trim() } : {}) }));
      if (answers.length === 0) return { ok: false, reason: 'bad-answers', message: 'Нет ответа' };
      payload = { answers };
    } else {
      if (typeof input?.value !== 'string' || !input.value) return { ok: false, reason: 'bad-value', message: 'Некорректный выбор' };
      payload = input.value;
    }
    return await resolveItemInternal(id, payload, 'ui', false);
  }
  function removeClarify(petId) {
    let changed = false;
    for (const [id, item] of pending) {
      if (item.kind === 'clarify' && item.petId === petId) { pending.delete(id); dropFromPlan(id); changed = true; }
    }
    if (changed) emit();
    return changed;
  }
  function dispose() {
    disposed = true;
    clearPlanTimer();
    if (announceTimer !== null) { clearTimeout(announceTimer); announceTimer = null; }
    announceQueue = [];
    pending.clear();
    plan = null;
  }
  return {
    addItem,
    resolveItem,
    removeItem,
    removeClarify,
    respondItem,
    resolveRecommended,
    resolveBest,
    handleVoiceInput,
    handlePlanReply,
    confirmPlan,
    cancelPlan,
    planFromCommand,
    contextText,
    snapshot,
    expirePlan,
    dispose,
    get pendingCount() { return pending.size; },
    get hasPlan() { return Boolean(plan); },
  };
}

/** Локализованный текст причины (предпочтение русскому). */
function reasonText(displayReason) {
  if (typeof displayReason === 'string') return displayReason;
  if (displayReason && typeof displayReason === 'object') {
    if (typeof displayReason.ru === 'string' && displayReason.ru.trim()) return displayReason.ru.trim();
    if (typeof displayReason.en === 'string' && displayReason.en.trim()) return displayReason.en.trim();
    for (const value of Object.values(displayReason)) if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}
function sessionIdOfAgent(agent) {
  const raw = agent?.session?.header?.id ?? agent?.session?.id ?? agent?.id ?? '';
  return typeof raw === 'string' ? raw : String(raw ?? '');
}
function fallbackSessionTitle(agent) {
  const raw = agent?.session?.header?.title ?? agent?.session?.title ?? '';
  return typeof raw === 'string' ? raw : '';
}

/** Какие варианты вопроса считаются рекомендованными (для автоподтверждения и подсветки). */
function recommendedOptionIndices(question) {
  const options = Array.isArray(question?.options) ? question.options : [];
  if (options.length === 0) return [];
  const intent = question?.intent;
  if (intent && (intent.kind === 'approval' || intent.kind === 'plan-review')) {
    const index = options.findIndex((o) => o && o.label === intent.approve);
    return index >= 0 ? [index] : [];
  }
  const marked = options.map((o, i) => isRecommendedLabel(o?.label) ? i : -1).filter((i) => i >= 0);
  if (marked.length > 0) return question?.multiSelect === true ? marked : [marked[0]];
  return [0];
}

/** Рекомендованный ответ на весь пакет вопросов или null, если нужен свободный ответ. */
export function recommendedQuestionAnswer(questions) {
  if (!Array.isArray(questions) || questions.length === 0) return null;
  const answers = [];
  const labels = [];
  for (const question of questions) {
    const options = Array.isArray(question?.options) ? question.options : [];
    if (options.length === 0) return null;
    const indices = recommendedOptionIndices(question);
    if (indices.length === 0) return null;
    const chosen = indices.map((i) => options[i]).filter(Boolean);
    if (chosen.length === 0) return null;
    answers.push({ id: String(question.id ?? ''), selected: chosen.map((o) => String(o.label)) });
    for (const option of chosen) labels.push(cleanOptionLabel(option.label));
  }
  return { answers, labels };
}

/** Однозначный вопрос «да/нет»: approval/plan-review или два варианта да/нет. */
export function isYesNoQuestion(question) {
  if (!question) return false;
  const intent = question.intent;
  if (intent && (intent.kind === 'approval' || intent.kind === 'plan-review')) return true;
  const options = Array.isArray(question.options) ? question.options : [];
  if (question.multiSelect === true || options.length !== 2) return false;
  const rec = recommendedOptionIndices(question);
  if (rec.length !== 1) return false;
  const other = options.findIndex((_o, i) => i !== rec[0]);
  if (other < 0) return false;
  return isAffirmativeLabel(options[rec[0]].label) && isNegativeLabel(options[other].label);
}

/** Отрицательный вариант для однозначного да/нет-вопроса (или null). */
export function negativeQuestionAnswer(questions) {
  if (!Array.isArray(questions) || questions.length !== 1) return null;
  const q = questions[0];
  if (!isYesNoQuestion(q)) return null;
  const options = Array.isArray(q.options) ? q.options : [];
  const rec = recommendedOptionIndices(q);
  const intent = q.intent;
  let negIndex = -1;
  if (intent && intent.kind === 'approval') {
    const label = typeof intent.reject === 'string' ? intent.reject : intent.remember?.reject;
    if (typeof label === 'string') negIndex = options.findIndex((o) => o?.label === label);
  }
  if (negIndex < 0) {
    const candidates = options.map((_o, i) => i).filter((i) => !rec.includes(i));
    negIndex = candidates.find((i) => isNegativeLabel(options[i].label));
    if (negIndex === undefined && candidates.length === 1) negIndex = candidates[0];
    if (negIndex === undefined) negIndex = -1;
  }
  if (negIndex < 0 || rec.includes(negIndex)) return null;
  const label = String(options[negIndex].label);
  return { answers: [{ id: String(q.id ?? ''), selected: [label] }], labels: [cleanOptionLabel(label)] };
}

/**
 * Отдельный сигнал для родного Remote-UI: когда Валера отвечает первым,
 * отменяем только клиентское ожидание (карточка DSH закрывается), не отменяя
 * исходный запрос инструмента. При отмене исходного сигнала — отменяем и дочерний.
 */
function createNativeRequestSync(request) {
  const originalSignal = request?.signal;
  const controller = new AbortController();
  let installed = false;
  let nativeAnswered = false;
  let withdrawn = false;
  const onOriginalAbort = () => {
    if (!controller.signal.aborted) {
      try { controller.abort(originalSignal?.reason ?? new Error('request aborted')); } catch {}
    }
  };
  if (originalSignal) {
    if (originalSignal.aborted) onOriginalAbort();
    else {
      try { originalSignal.addEventListener('abort', onOriginalAbort, { once: true }); } catch {}
    }
  }
  if (request && typeof request === 'object') {
    try {
      request.signal = controller.signal;
      installed = request.signal === controller.signal;
    } catch {}
  }
  return {
    originalSignal,
    get installed() { return installed; },
    signal: controller.signal,
    markNativeAnswer() { nativeAnswered = true; },
    withdrawNative() {
      if (withdrawn) return;
      withdrawn = true;
      if (!nativeAnswered && !controller.signal.aborted) {
        try { controller.abort(new Error('answered in Valera')); } catch {}
      }
    },
    cleanup() {
      if (originalSignal?.removeEventListener) {
        try { originalSignal.removeEventListener('abort', onOriginalAbort); } catch {}
      }
    },
  };
}

export function createApprovalHandler({ manager, resolveSessionMeta, log, shouldAutoApprove } = {}) {
  if (!manager) throw new TypeError('createApprovalHandler: нужен manager');
  return async function approvalHandler(req, next) {
    const agent = req?.agent;
    const sessionId = sessionIdOfAgent(agent);
    let meta = { number: null, title: '' };
    try {
      if (typeof resolveSessionMeta === 'function') meta = (await resolveSessionMeta(sessionId, agent)) || meta;
    } catch (error) { log?.warn?.('[valera-confirm] session meta failed: ' + String(error?.message || error).slice(0, 160)); }
    const sessionTitle = meta.title || fallbackSessionTitle(agent);
    const toolName = typeof req?.toolName === 'string' && req.toolName.trim() ? req.toolName.trim() : 'инструмент';
    const reason = reasonText(req?.displayReason) || (typeof req?.reason === 'string' ? req.reason.trim() : '');
    const prompt = 'Разрешить инструмент «' + toolName + '»?';
    const options = [
      { id: 'approve', label: 'Разрешить', description: reason || 'Разрешить выполнение один раз', recommended: true, value: 'allowed-once' },
      { id: 'reject', label: 'Отклонить', description: 'Не разрешать выполнение', recommended: false, value: 'rejected' },
    ];
    // Полный доступ: инструменты в сессии самого администратора не ждут карточки.
    if (typeof shouldAutoApprove === 'function') {
      let auto = false;
      try { auto = (await shouldAutoApprove({ sessionId, agent, toolName, reason, request: req })) === true; } catch {}
      if (auto) return 'allowed-once';
    }
    const deferred = createDeferred();
    const nativeSync = createNativeRequestSync(req);
    const item = manager.addItem({
      kind: 'approval', approval: true, scopeType: 'session', sessionId, sessionNumber: Number.isFinite(meta.number) ? meta.number : null, sessionTitle,
      title: 'Требуется разрешение', prompt, detail: reason, toolName, reason, options,
      recommendedPayload: 'allowed-once', recommendedLabels: ['Разрешить'], autoConfirmable: true,
      yesNo: true, negativePayload: 'rejected',
      resolve: (payload) => {
        deferred.resolve(payload);
        nativeSync.withdrawNative();
        return { ok: true };
      },
    });
    let finished = false;
    // Передаём запрос дальше родному UI DSH. Если он вернёт unavailable (нет
    // принимающего клиента), Valera остаётся ожидающим ответа.
    void Promise.resolve().then(() => next()).then((outcome) => {
      if (outcome === 'allowed-once' || outcome === 'rejected') {
        nativeSync.markNativeAnswer();
        void manager.resolveItem(item.id, outcome, 'native').catch(() => {});
      }
      return outcome;
    }, () => null);
    const onAbort = () => {
      if (finished) return;
      finished = true;
      manager.removeItem(item.id);
      deferred.resolve('cancelled');
    };
    if (nativeSync.originalSignal) {
      if (nativeSync.originalSignal.aborted) onAbort();
      else nativeSync.originalSignal.addEventListener('abort', onAbort, { once: true });
    }
    try { return await deferred.promise; }
    finally {
      finished = true;
      if (nativeSync.originalSignal?.removeEventListener) { try { nativeSync.originalSignal.removeEventListener('abort', onAbort); } catch {} }
      nativeSync.cleanup();
    }
  };
}

export function createQuestionHandler({ manager, resolveSessionMeta, log } = {}) {
  if (!manager) throw new TypeError('createQuestionHandler: нужен manager');
  return async function questionHandler(request, next) {
    const questions = Array.isArray(request?.questions) ? request.questions : [];
    if (questions.length === 0) return await next();
    const agent = request?.agent;
    const sessionId = sessionIdOfAgent(agent);
    let meta = { number: null, title: '' };
    try {
      if (typeof resolveSessionMeta === 'function') meta = (await resolveSessionMeta(sessionId, agent)) || meta;
    } catch (error) { log?.warn?.('[valera-confirm] session meta failed: ' + String(error?.message || error).slice(0, 160)); }
    const sessionTitle = meta.title || fallbackSessionTitle(agent);
    const recommended = recommendedQuestionAnswer(questions);
    const negative = negativeQuestionAnswer(questions);
    const yesNo = questions.length === 1 && isYesNoQuestion(questions[0]);
    const approvalIntent = questions.some((q) => q?.intent?.kind === 'approval' || q?.intent?.kind === 'plan-review');
    const first = questions[0] || {};
    const prompt = questions.length === 1 ? String(first.question || '') : String(first.question || '') + ' (всего вопросов: ' + questions.length + ')';
    const detail = questions.length === 1 && typeof first.detail === 'string' ? first.detail.slice(0, 6000) : '';
    const publicQuestions = questions.map((q) => ({
      id: String(q?.id ?? ''),
      question: String(q?.question ?? ''),
      detail: typeof q?.detail === 'string' ? q.detail.slice(0, 6000) : '',
      header: typeof q?.header === 'string' ? q.header : '',
      multiSelect: q?.multiSelect === true,
      options: Array.isArray(q?.options) ? q.options.map((o) => ({
        label: String(o?.label ?? ''),
        displayLabel: cleanOptionLabel(o?.label),
        description: typeof o?.description === 'string' ? o.description : '',
        recommended: false,
      })) : [],
    }));
    for (let qi = 0; qi < questions.length; qi += 1) {
      const rec = recommendedOptionIndices(questions[qi]);
      for (const oi of rec) if (publicQuestions[qi].options[oi]) publicQuestions[qi].options[oi].recommended = true;
    }
    const deferred = createDeferred();
    const nativeSync = createNativeRequestSync(request);
    const item = manager.addItem({
      kind: 'question', approval: approvalIntent, scopeType: 'session', sessionId, sessionNumber: Number.isFinite(meta.number) ? meta.number : null, sessionTitle,
      title: approvalIntent ? 'Требуется согласование' : 'Требуется уточнение', prompt, detail,
      header: typeof first.header === 'string' ? first.header : '',
      questions: publicQuestions,
      recommendedPayload: recommended ? { answers: recommended.answers } : undefined,
      recommendedLabels: recommended ? recommended.labels : [],
      autoConfirmable: Boolean(recommended),
      yesNo,
      ...negative ? { negativePayload: { answers: negative.answers } } : {},
      resolve: (payload) => {
        deferred.resolve(payload);
        nativeSync.withdrawNative();
        return { ok: true };
      },
    });
    let finished = false;
    void Promise.resolve().then(() => next()).then((answer) => {
      if (answer && typeof answer === 'object' && Array.isArray(answer.answers)) {
        nativeSync.markNativeAnswer();
        void manager.resolveItem(item.id, answer, 'native').catch(() => {});
      }
      return answer;
    }, () => null);
    const onAbort = () => {
      if (finished) return;
      finished = true;
      manager.removeItem(item.id);
      const error = new Error('user-questions request aborted');
      error.name = 'AbortError';
      deferred.reject(error);
    };
    if (nativeSync.originalSignal) {
      if (nativeSync.originalSignal.aborted) onAbort();
      else nativeSync.originalSignal.addEventListener('abort', onAbort, { once: true });
    }
    try { return await deferred.promise; }
    finally {
      finished = true;
      if (nativeSync.originalSignal?.removeEventListener) { try { nativeSync.originalSignal.removeEventListener('abort', onAbort); } catch {} }
      nativeSync.cleanup();
    }
  };
}

/** Регистрирует ответчики-наблюдатели раньше родного Remote-UI (prepend). */
export function registerConfirmationAnswerers(ctx, options = {}) {
  const handlerOptions = { ...options, manager: options.manager || options.confirmations };
  const approval = createApprovalHandler(handlerOptions);
  const question = createQuestionHandler(handlerOptions);
  const offApproval = ctx.on('approval/request', approval, { prepend: true });
  const offQuestion = ctx.on('user-questions/request', question, { prepend: true });
  return () => {
    try { if (typeof offApproval === 'function') offApproval(); } catch {}
    try { if (typeof offQuestion === 'function') offQuestion(); } catch {}
  };
}

/** Обработчик HTTP-маршрутов подтверждений (GET /confirmations, POST /confirmations/respond|plan). */
export function createConfirmationRouteService(deps = {}) {
  const getManager = typeof deps.getManager === 'function' ? deps.getManager : () => deps.manager;
  function ok(obj = {}) { return { kind: 'json', status: 200, obj: { ok: true, ...obj } }; }
  function fail(reason, message, status = 200) { return { kind: 'json', status, obj: { ok: false, reason, message } }; }
  function parseJson(body) { try { const v = JSON.parse(body ?? ''); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } }
  async function handle(input) {
    const { rest, method, body } = input;
    if (!(rest === 'confirmations' || rest.startsWith('confirmations/'))) return void 0;
    const manager = getManager();
    if (!manager) return fail('unavailable', 'Центр подтверждений ещё не готов');
    if (rest === 'confirmations') {
      if (method !== 'GET') return fail('method-not-allowed', 'Метод не поддерживается', 405);
      return ok(manager.snapshot());
    }
    if (rest === 'confirmations/respond') {
      if (method !== 'POST') return fail('method-not-allowed', 'Метод не поддерживается', 405);
      const raw = parseJson(body);
      if (!raw) return fail('invalid-json', 'Некорректный JSON');
      const id = typeof raw.id === 'string' ? raw.id : '';
      if (!id) return fail('bad-request', 'Не указан идентификатор подтверждения');
      const res = await manager.respondItem(id, raw);
      if (!res.ok) return fail(res.reason || 'respond-failed', res.message || 'Не удалось ответить');
      return ok({ result: res.result ?? null, snapshot: manager.snapshot() });
    }
    if (rest === 'confirmations/plan') {
      if (method !== 'POST') return fail('method-not-allowed', 'Метод не поддерживается', 405);
      const raw = parseJson(body);
      if (!raw) return fail('invalid-json', 'Некорректный JSON');
      if (raw.action === 'confirm') {
        const res = await manager.confirmPlan();
        return ok({ result: res, snapshot: manager.snapshot() });
      }
      if (raw.action === 'cancel') {
        const res = manager.cancelPlan('ui');
        return ok({ result: res, snapshot: manager.snapshot() });
      }
      return fail('bad-action', 'Неизвестное действие с планом подтверждения');
    }
    return fail('not-found', 'Неизвестный маршрут подтверждений', 404);
  }
  return { handle };
}
