// Центр подтверждений Валеры: парсеры голосовых команд, план «всё/сессии»,
// переспрос да/нет, тишина, waterfall-ответчики DSH, HTTP-маршруты и UI-маркеры.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseConfirmationCommand, parseYesNo, extractSessionNumbers, cleanOptionLabel,
  recommendedQuestionAnswer, negativeQuestionAnswer, isYesNoQuestion, createConfirmationManager,
  createApprovalHandler, createQuestionHandler, registerConfirmationAnswerers,
  createConfirmationRouteService, CONFIRMATION_PLAN_TTL_MS,
} from '../lib/valera-confirmations.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeManager(extra = {}) {
  const announcements = [];
  const snapshots = [];
  const manager = createConfirmationManager({
    announceDelayMs: 0,
    announce: (text) => announcements.push(text),
    onChange: (snap) => snapshots.push(snap),
    ...extra,
  });
  return { manager, announcements, snapshots };
}
function addApproval(manager, { sessionNumber = 12, sessionTitle = 'Задача', resolve } = {}) {
  const calls = [];
  const item = manager.addItem({
    kind: 'approval', approval: true, scopeType: 'session', sessionId: 's-' + sessionNumber,
    sessionNumber, sessionTitle, title: 'Требуется разрешение', prompt: 'Разрешить инструмент «pwsh»?',
    detail: 'Нужно выполнить команду', toolName: 'pwsh', reason: 'Нужно выполнить команду',
    options: [
      { id: 'approve', label: 'Разрешить', description: 'Разрешить один раз', recommended: true, value: 'allowed-once' },
      { id: 'reject', label: 'Отклонить', description: 'Запретить', recommended: false, value: 'rejected' },
    ],
    recommendedPayload: 'allowed-once', recommendedLabels: ['Разрешить'], autoConfirmable: true,
    yesNo: true, negativePayload: 'rejected',
    resolve: resolve || (async (payload) => { calls.push(payload); return { ok: true }; }),
  });
  return { item, calls };
}
function addQuestion(manager, questions, opts = {}) {
  const recommended = recommendedQuestionAnswer(questions);
  const negative = negativeQuestionAnswer(questions);
  const yesNo = questions.length === 1 && isYesNoQuestion(questions[0]);
  const calls = [];
  const item = manager.addItem({
    kind: 'question', approval: opts.approval === true, scopeType: 'session', sessionId: 's-' + (opts.sessionNumber || 14),
    sessionNumber: opts.sessionNumber || 14, sessionTitle: opts.sessionTitle || 'Вопросы',
    title: opts.approval ? 'Требуется согласование' : 'Требуется уточнение',
    prompt: questions[0].question, detail: questions[0].detail || '', questions,
    recommendedPayload: recommended ? { answers: recommended.answers } : undefined,
    recommendedLabels: recommended ? recommended.labels : [], autoConfirmable: Boolean(recommended),
    yesNo,
    ...negative ? { negativePayload: { answers: negative.answers } } : {},
    resolve: opts.resolve || (async (payload) => { calls.push(payload); return { ok: true }; }),
  });
  return { item, calls };
}

test('голосовые команды: подтверди всё / подтверждаю все / утверждаю все / отдельные сессии', () => {
  for (const phrase of ['Валера, подтверди всё', 'Валера подтверди все', 'подтверждаю все', 'утверждаю все', 'Валера, подтверждаю', 'подтверди', 'утверждаю, пожалуйста']) {
    assert.deepEqual(parseConfirmationCommand(phrase), { type: 'confirm', scope: 'all', sessions: [] }, phrase);
  }
  assert.deepEqual(parseConfirmationCommand('Валера, подтверди сессию 12'), { type: 'confirm', scope: 'sessions', sessions: [12] });
  assert.deepEqual(parseConfirmationCommand('подтверди в сессии 12 и 14'), { type: 'confirm', scope: 'sessions', sessions: [12, 14] });
  assert.deepEqual(parseConfirmationCommand('утверди сессии двенадцать и четырнадцать'), { type: 'confirm', scope: 'sessions', sessions: [12, 14] });
  assert.deepEqual(parseConfirmationCommand('подтверди только 12'), { type: 'confirm', scope: 'sessions', sessions: [12] });
  assert.deepEqual(parseConfirmationCommand('Валера, подтверди сессию № 7'), { type: 'confirm', scope: 'sessions', sessions: [7] });
  assert.equal(parseConfirmationCommand('расскажи анекдот'), null);
  assert.equal(parseConfirmationCommand('да'), null, 'да — это ответ на переспрос, не отдельная команда');
  assert.equal(parseConfirmationCommand('нет'), null);
  assert.deepEqual(extractSessionNumbers('в сессиях 3, 5 и 9'), [3, 5, 9]);
  assert.equal(cleanOptionLabel('Yes, delete them (Recommended)'), 'Yes, delete them');
});

test('да/нет для переспроса: да — подтвердить, нет — отказаться; «да нет» = нет', () => {
  for (const phrase of ['да', 'Да, верно', 'да, всё верно', 'подтверждаю', 'Валера, да', 'верно', 'угу', 'yes']) assert.equal(parseYesNo(phrase), 'yes', phrase);
  for (const phrase of ['нет', 'Нет, не надо', 'неверно', 'не всё', 'да нет', 'отмена', 'не подтверждаю', 'no']) assert.equal(parseYesNo(phrase), 'no', phrase);
  assert.equal(parseYesNo('расскажи анекдот'), null);
  assert.equal(parseYesNo(''), null);
});

test('центр подтверждений: появление запроса показывает его и один раз озвучивает сессию', () => {
  const { manager, announcements, snapshots } = makeManager();
  try {
    const { item } = addApproval(manager, { sessionNumber: 12 });
    assert.equal(manager.pendingCount, 1);
    assert.equal(announcements.length, 1);
    assert.match(announcements[0], /Требуется решение по сессии: сессия 12/);
    assert.match(announcements[0], /Разрешить инструмент «pwsh»\?/);
    assert.match(announcements[0], /Рекомендуется: «Разрешить»/);
    assert.match(announcements[0], /Скажите «да» или «нет»/);
    const snap = manager.snapshot();
    assert.equal(snap.pending.length, 1);
    assert.equal(snap.pending[0].id, item.id);
    assert.equal(snap.pending[0].sessionNumber, 12);
    assert.equal(snap.pending[0].options[0].recommended, true);
    assert.equal(snap.pending[0].options[0].value, 'allowed-once');
    assert.ok(snapshots.length >= 1);
    assert.equal(snap.plan, null);
  } finally { manager.dispose(); }
});

test('«подтверди всё»: переспрос по всем сессиям, «да» подтверждает рекомендованное и продолжает', async () => {
  const { manager, announcements } = makeManager();
  try {
    const a = addApproval(manager, { sessionNumber: 12 });
    const q = addQuestion(manager, [{ id: 'q1', question: 'Запустить миграцию?', options: [{ label: 'Да, запустить (Recommended)' }, { label: 'Нет' }] }], { sessionNumber: 14 });
    announcements.length = 0;
    const planReply = await manager.handleVoiceInput('Валера, подтверди всё');
    assert.equal(planReply.kind, 'confirmation-plan');
    assert.match(planReply.text, /сессия 12/);
    assert.match(planReply.text, /сессия 14/);
    assert.match(planReply.text, /^Выполнить рекомендуемые действия:/);
    assert.match(planReply.text, /Всё верно\? Скажите «да» или «нет»\./);
    assert.match(planReply.text, /Разрешить/);
    assert.match(planReply.text, /Да, запустить/);
    assert.equal(manager.hasPlan, true);
    assert.deepEqual(a.calls, [], 'до «да» ничего не подтверждено');
    assert.deepEqual(q.calls, []);
    assert.equal(manager.snapshot().plan.items.length, 2);
    const yes = await manager.handleVoiceInput('да');
    assert.equal(yes.kind, 'confirmed');
    assert.equal(yes.confirmed, 2);
    assert.match(yes.text, /Подтверждаю/);
    assert.match(yes.text, /Продолжаю работу/);
    assert.deepEqual(a.calls, ['allowed-once']);
    assert.deepEqual(q.calls, [{ answers: [{ id: 'q1', selected: ['Да, запустить (Recommended)'] }] }]);
    assert.equal(manager.pendingCount, 0);
    assert.equal(manager.snapshot().plan, null);
    assert.equal(manager.snapshot().pending.length, 0);
  } finally { manager.dispose(); }
});

test('подтверждение только выбранных сессий и отсутствующие номера', async () => {
  const { manager } = makeManager();
  try {
    const a = addApproval(manager, { sessionNumber: 12 });
    const b = addApproval(manager, { sessionNumber: 14 });
    const missing = await manager.handleVoiceInput('подтверди сессию 99');
    assert.equal(missing.kind, 'no-pending');
    assert.match(missing.text, /сессии 99/);
    const planReply = await manager.handleVoiceInput('подтверди сессию 12');
    assert.equal(planReply.kind, 'confirmation-plan');
    assert.match(planReply.text, /сессия 12/);
    assert.doesNotMatch(planReply.text, /сессия 14 —/);
    const yes = await manager.handleVoiceInput('да');
    assert.equal(yes.confirmed, 1);
    assert.deepEqual(a.calls, ['allowed-once']);
    assert.deepEqual(b.calls, [], 'сессия 14 не подтверждена');
    assert.equal(manager.pendingCount, 1);
    assert.equal(manager.snapshot().pending[0].sessionNumber, 14);
    // Для 14 при 12 в ожидании: 12 уже нет, 14 осталась.
    const plan2 = await manager.handleVoiceInput('подтверди в сессиях 12 и 14');
    assert.equal(plan2.kind, 'confirmation-plan');
    assert.match(plan2.text, /сессия 14/);
    assert.match(plan2.text, /В сессии 12 нет ожидающих подтверждений/);
    assert.equal(manager.hasPlan, true);
  } finally { manager.dispose(); }
});

test('«нет» и тишина: ничего не подтверждается, запросы остаются в ожидании', async () => {
  let now = 1_000_000;
  const { manager } = makeManager({ now: () => now, planTtlMs: 40 });
  try {
    const a = addApproval(manager, { sessionNumber: 12 });
    const plan1 = await manager.handleVoiceInput('подтверди всё');
    assert.equal(plan1.kind, 'confirmation-plan');
    const no = await manager.handleVoiceInput('нет');
    assert.equal(no.kind, 'plan-cancelled');
    assert.match(no.text, /ничего не подтверждаю/);
    assert.deepEqual(a.calls, []);
    assert.equal(manager.hasPlan, false);
    assert.equal(manager.pendingCount, 1);
    // Тишина: таймер истекает, план исчезает, запрос остаётся.
    await manager.handleVoiceInput('подтверди всё');
    assert.equal(manager.hasPlan, true);
    await sleep(80);
    assert.equal(manager.hasPlan, false);
    assert.equal(manager.pendingCount, 1);
    assert.deepEqual(a.calls, [], 'после тишины ничего не подтверждено');
    // Запоздалое «да» после истечения не подтверждает.
    const late = await manager.handleVoiceInput('да');
    assert.equal(late.kind, 'plan-expired');
    assert.match(late.text, /истекло/);
    assert.deepEqual(a.calls, []);
    // Явный «да» после истечения плана по часам (без таймера) тоже не подтверждает.
    now += 10_000_000;
    const plan2 = await manager.handleVoiceInput('подтверди всё');
    assert.equal(plan2.kind, 'confirmation-plan');
    now += CONFIRMATION_PLAN_TTL_MS + 1;
    const expired = await manager.handleVoiceInput('да');
    assert.equal(expired.kind, 'plan-expired');
    assert.deepEqual(a.calls, []);
    assert.equal(manager.pendingCount, 1);
  } finally { manager.dispose(); }
});

test('вопросы без рекомендации не подтверждаются автоматически; recommended выбирает approve/первый/мультиселект', async () => {
  const { manager } = makeManager();
  try {
    // Свободный вопрос без вариантов — только ручной ответ.
    const free = addQuestion(manager, [{ id: 'free', question: 'Какое имя дать файлу?' }], { sessionNumber: 20 });
    const res = await manager.handleVoiceInput('подтверди всё');
    assert.equal(res.kind, 'needs-input');
    assert.match(res.text, /нужен ваш ответ/);
    assert.equal(manager.hasPlan, false);
    assert.equal(manager.pendingCount, 1);
    // Ответ через диалог/маршрут.
    const answered = await manager.respondItem(free.item.id, { answers: [{ id: 'free', selected: [], custom: 'отчёт.md' }] });
    assert.equal(answered.ok, true);
    assert.deepEqual(free.calls, [{ answers: [{ id: 'free', selected: [], custom: 'отчёт.md' }] }]);
    assert.equal(manager.pendingCount, 0);

    // plan-review: утверждается approve-вариант из intent.
    const review = recommendedQuestionAnswer([{ id: 'p', question: 'Утвердить план?', options: [{ label: 'Approve plan' }, { label: 'Decline' }], intent: { kind: 'plan-review', approve: 'Approve plan' } }]);
    assert.deepEqual(review.answers, [{ id: 'p', selected: ['Approve plan'] }]);
    // intent approval.
    const approval = recommendedQuestionAnswer([{ id: 'a', question: 'Разрешить доступ?', options: [{ label: 'Allow' }, { label: 'Reject' }], intent: { kind: 'approval', approve: 'Allow', reject: 'Reject' } }]);
    assert.deepEqual(approval.answers, [{ id: 'a', selected: ['Allow'] }]);
    // мультиселект: все помеченные (Recommended), иначе первый.
    const multi = recommendedQuestionAnswer([{ id: 'm', question: 'Что включить?', multiSelect: true, options: [{ label: 'A' }, { label: 'B (Recommended)' }, { label: 'C (Recommended)' }] }]);
    assert.deepEqual(multi.answers, [{ id: 'm', selected: ['B (Recommended)', 'C (Recommended)'] }]);
    assert.deepEqual(multi.labels, ['B', 'C']);
    const multiOne = recommendedQuestionAnswer([{ id: 'm2', question: 'Что включить?', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] }]);
    assert.deepEqual(multiOne.answers, [{ id: 'm2', selected: ['A'] }]);
    // два вопроса в одном запросе — рекомендуются оба.
    const two = recommendedQuestionAnswer([
      { id: 'q1', question: 'Первый?', options: [{ label: 'Да (Recommended)' }, { label: 'Нет' }] },
      { id: 'q2', question: 'Второй?', options: [{ label: 'Вариант 1' }, { label: 'Вариант 2' }] },
    ]);
    assert.deepEqual(two.answers, [{ id: 'q1', selected: ['Да (Recommended)'] }, { id: 'q2', selected: ['Вариант 1'] }]);
    // если хотя бы один вопрос без вариантов — автоподтверждение всего пакета невозможно.
    assert.equal(recommendedQuestionAnswer([{ id: 'q1', question: 'Да?', options: [{ label: 'Да' }] }, { id: 'q2', question: 'Имя?' }]), null);
  } finally { manager.dispose(); }
});

test('уточнение Валеры: новый recommended-вариант, замена старого уточнения и удаление при обычном ответе', async () => {
  const { manager, announcements } = makeManager();
  try {
    const calls = [];
    const add = (id) => manager.addItem({
      kind: 'clarify', scopeType: 'pet', petId: 'main', prompt: 'Создать новую сессию?', title: 'Требуется уточнение',
      options: [{ id: 'new', label: 'Новая сессия', recommended: true, value: 'new' }, { id: 'cancel', label: 'Отмена', recommended: false, value: 'cancel' }],
      recommendedPayload: 'new', recommendedLabels: ['Новая сессия'], autoConfirmable: true, dedupeKey: 'clarify:main',
      resolve: async (value) => { calls.push(value); return { ok: true }; },
    });
    const first = add('cl-1');
    assert.equal(announcements.length, 1);
    assert.match(announcements[0], /Требуется решение по сессии: новая задача/);
    assert.match(announcements[0], /рекомендуется: «Новая сессия»/);
    assert.match(announcements[0], /Выполнить рекомендуемые действия\?/);
    const second = add('cl-2');
    assert.equal(manager.pendingCount, 1, 'новое уточнение заменяет старое');
    assert.notEqual(second.id, first.id);
    const plan = await manager.handleVoiceInput('подтверди всё');
    assert.equal(plan.kind, 'confirmation-plan');
    assert.match(plan.text, /новая задача — рекомендуется: «Новая сессия»/);
    const yes = await manager.handleVoiceInput('да');
    assert.equal(yes.confirmed, 1);
    assert.deepEqual(calls, ['new']);
    // removeClarify не вызывает resolve.
    calls.length = 0;
    add('cl-3');
    assert.equal(manager.removeClarify('main'), true);
    assert.equal(manager.pendingCount, 0);
    assert.deepEqual(calls, []);
    assert.equal(manager.removeClarify('main'), false);
  } finally { manager.dispose(); }
});

test('approval waterfall: native unavailable не закрывает окно; ответ Валеры или родного UI завершает запрос; abort отменяет', async () => {
  const { manager } = makeManager();
  const resolveMeta = async (sessionId) => sessionId === 's12' ? { number: 12, title: 'Задача' } : { number: null, title: '' };
  const handler = createApprovalHandler({ manager, resolveSessionMeta: resolveMeta });
  try {
    // 1) Родной UI вернул unavailable → Valera остаётся и ждёт.
    const ac1 = new AbortController();
    const req1 = { agent: { id: 's12', session: { header: { id: 's12', title: 'Задача' } } }, toolName: 'pwsh', reason: 'Нужно выполнить', signal: ac1.signal };
    let nativeSignal1;
    const p1 = handler(req1, async () => { nativeSignal1 = req1.signal; return 'unavailable'; });
    await sleep(10);
    assert.ok(nativeSignal1, 'в next передан дочерний сигнал для родной карточки');
    assert.notEqual(nativeSignal1, ac1.signal);
    assert.equal(nativeSignal1.aborted, false);
    assert.equal(manager.pendingCount, 1);
    const item1 = manager.snapshot().pending[0];
    assert.equal(item1.kind, 'approval');
    assert.equal(item1.sessionNumber, 12);
    assert.equal(item1.prompt, 'Разрешить инструмент «pwsh»?');
    assert.equal(item1.options[0].value, 'allowed-once');
    const answer1 = await manager.respondItem(item1.id, { value: 'allowed-once' });
    assert.equal(answer1.ok, true);
    assert.equal(await p1, 'allowed-once');
    assert.equal(nativeSignal1.aborted, true, 'ответ Валеры закрывает родную карточку DSH');
    assert.equal(ac1.signal.aborted, false, 'исходный запрос инструмента не отменяется');
    assert.equal(manager.pendingCount, 0);

    // 2) Родной UI ответил первым → окно закрывается, возвращается его ответ.
    const ac2 = new AbortController();
    const req2 = { agent: { id: 's12', session: { header: { id: 's12' } } }, toolName: 'bash', signal: ac2.signal };
    let nativeSignal2;
    const p2 = handler(req2, async () => { nativeSignal2 = req2.signal; return 'rejected'; });
    assert.equal(await p2, 'rejected');
    assert.equal(nativeSignal2.aborted, false, 'ответ из родной карточки не отменяет её');
    await sleep(10);
    assert.equal(manager.pendingCount, 0);

    // 3) abort запроса → запрос отменён, пункт исчезает.
    const ac = new AbortController();
    const req3 = { agent: { id: 's12', session: { header: { id: 's12' } } }, toolName: 'bash', signal: ac.signal };
    let nativeSignal3;
    const p3 = handler(req3, async () => { nativeSignal3 = req3.signal; return 'unavailable'; });
    await sleep(10);
    assert.equal(manager.pendingCount, 1);
    ac.abort();
    assert.equal(nativeSignal3.aborted, true, 'отмена запроса отменяет и родную карточку');
    assert.equal(await p3, 'cancelled');
    assert.equal(manager.pendingCount, 0);
  } finally { manager.dispose(); }
});

test('user-questions waterfall: recommended-ответы, родной UI и ответ Валеры, abort', async () => {
  const { manager } = makeManager();
  const resolveMeta = async () => ({ number: 14, title: 'Миграция' });
  const handler = createQuestionHandler({ manager, resolveSessionMeta: resolveMeta });
  const questions = [
    { id: 'q1', question: 'Запустить миграцию?', header: 'Confirm', options: [{ label: 'Да, запустить (Recommended)', description: 'Выполнит перенос' }, { label: 'Нет' }] },
    { id: 'q2', question: 'Удалить старые файлы?', options: [{ label: 'Удалить (Recommended)' }, { label: 'Оставить' }] },
  ];
  try {
    // 1) Родной UI недоступен → ждём Валеру; «подтверди всё» выбирает recommended в обоих вопросах.
    const ac1 = new AbortController();
    const req1 = { agent: { session: { header: { id: 's14', title: 'Миграция' } } }, questions, signal: ac1.signal };
    let nativeSignal1;
    const p1 = handler(req1, async () => { nativeSignal1 = req1.signal; throw new Error('NO_PROVIDER'); });
    await sleep(10);
    assert.ok(nativeSignal1, 'в next передан дочерний сигнал для родной карточки вопроса');
    assert.notEqual(nativeSignal1, ac1.signal);
    assert.equal(nativeSignal1.aborted, false);
    assert.equal(manager.pendingCount, 1);
    const item = manager.snapshot().pending[0];
    assert.equal(item.kind, 'question');
    assert.equal(item.approval, false);
    assert.equal(item.questions.length, 2);
    assert.equal(item.questions[0].options[0].recommended, true);
    assert.equal(item.questions[0].options[0].displayLabel, 'Да, запустить');
    const plan = await manager.handleVoiceInput('подтверди всё');
    assert.equal(plan.kind, 'confirmation-plan');
    assert.match(plan.text, /сессия 14/);
    assert.match(plan.text, /Рекомендуемые ответы готовы \(вопросов: 2\)/);
    const yes = await manager.handleVoiceInput('да');
    assert.equal(yes.confirmed, 1);
    const answer = await p1;
    assert.deepEqual(answer, { answers: [{ id: 'q1', selected: ['Да, запустить (Recommended)'] }, { id: 'q2', selected: ['Удалить (Recommended)'] }] });
    assert.equal(nativeSignal1.aborted, true, 'ответ Валеры закрывает родную карточку вопроса');
    assert.equal(ac1.signal.aborted, false, 'исходный запрос вопроса не отменяется');
    assert.equal(manager.pendingCount, 0);

    // 2) Родной UI ответил первым → возвращается его ответ, пункт закрывается.
    const ac2 = new AbortController();
    const req2 = { agent: { session: { header: { id: 's14' } } }, questions: [questions[0]], signal: ac2.signal };
    let nativeSignal2;
    const p2 = handler(req2, async () => { nativeSignal2 = req2.signal; return { answers: [{ id: 'q1', selected: ['Нет'] }] }; });
    assert.deepEqual(await p2, { answers: [{ id: 'q1', selected: ['Нет'] }] });
    assert.equal(nativeSignal2.aborted, false, 'ответ из родной карточки вопроса не отменяет её');
    await sleep(10);
    assert.equal(manager.pendingCount, 0);

    // 3) Ответ через окно Валеры (кнопки/свой текст).
    const p3 = handler({ agent: { session: { header: { id: 's14' } } }, questions: [questions[0]], signal: new AbortController().signal }, async () => 'unavailable');
    await sleep(10);
    const item3 = manager.snapshot().pending[0];
    const res = await manager.respondItem(item3.id, { answers: [{ id: 'q1', selected: [], custom: 'сначала сделай бэкап' }] });
    assert.equal(res.ok, true);
    assert.deepEqual(await p3, { answers: [{ id: 'q1', selected: [], custom: 'сначала сделай бэкап' }] });
    assert.equal(manager.pendingCount, 0);

    // 4) abort вопроса → обработчик отклоняет, пункт исчезает.
    const ac = new AbortController();
    const req4 = { agent: { session: { header: { id: 's14' } } }, questions: [questions[0]], signal: ac.signal };
    let nativeSignal4;
    const p4 = handler(req4, async () => { nativeSignal4 = req4.signal; return 'unavailable'; });
    await sleep(10);
    assert.equal(manager.pendingCount, 1);
    ac.abort();
    assert.equal(nativeSignal4.aborted, true, 'отмена вопроса отменяет и родную карточку');
    await assert.rejects(p4, (e) => e && e.name === 'AbortError');
    assert.equal(manager.pendingCount, 0);
  } finally { manager.dispose(); }
});

test('регистрация ответчиков: prepend=true для approval/request и user-questions/request; disposer снимает оба', () => {
  const calls = [];
  const ctx = { on: (name, fn, opts) => { calls.push({ name, fn, opts }); return () => { calls.push({ off: name }); }; } };
  const { manager } = makeManager();
  try {
    const dispose = registerConfirmationAnswerers(ctx, { confirmations: manager, resolveSessionMeta: async () => ({ number: null, title: '' }) });
    assert.deepEqual(calls.map((c) => [c.name, c.opts]), [['approval/request', { prepend: true }], ['user-questions/request', { prepend: true }]]);
    assert.equal(typeof calls[0].fn, 'function');
    dispose();
    assert.deepEqual(calls.slice(2), [{ off: 'approval/request' }, { off: 'user-questions/request' }]);
  } finally { manager.dispose(); }
});

test('HTTP-маршруты подтверждений: GET, respond, plan confirm/cancel, ошибки', async () => {
  const { manager } = makeManager();
  const service = createConfirmationRouteService({ getManager: () => manager });
  const call = (rest, method = 'GET', body) => service.handle({ rest, method, url: new URL('http://x/' + rest), body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    const a = addApproval(manager, { sessionNumber: 12 });
    let res = await call('confirmations');
    assert.equal(res.obj.ok, true);
    assert.equal(res.obj.pending.length, 1);
    assert.equal(res.obj.pending[0].id, a.item.id);
    res = await call('confirmations', 'POST', {});
    assert.equal(res.obj.ok, false);
    res = await call('confirmations/respond', 'POST', { id: a.item.id, value: 'bogus' });
    assert.equal(res.obj.ok, false);
    assert.equal(res.obj.reason, 'bad-value');
    assert.equal(manager.pendingCount, 1, 'некорректное значение не закрывает запрос');
    res = await call('confirmations/respond', 'POST', { id: a.item.id, value: 'allowed-once' });
    assert.equal(res.obj.ok, true);
    assert.equal(res.obj.snapshot.pending.length, 0);
    assert.deepEqual(a.calls, ['allowed-once']);
    res = await call('confirmations/respond', 'POST', { id: a.item.id, value: 'allowed-once' });
    assert.equal(res.obj.ok, false);
    assert.equal(res.obj.reason, 'not-found');

    const b = addApproval(manager, { sessionNumber: 14 });
    res = await call('confirmations/plan', 'POST', { action: 'confirm' });
    assert.equal(res.obj.ok, true);
    assert.equal(res.obj.result.kind, 'no-plan');
    res = await manager.handleVoiceInput('подтверди всё');
    assert.equal(res.kind, 'confirmation-plan');
    res = await call('confirmations/plan', 'POST', { action: 'cancel' });
    assert.equal(res.obj.ok, true);
    assert.equal(res.obj.result.kind, 'plan-cancelled');
    assert.deepEqual(b.calls, []);
    assert.equal(manager.pendingCount, 1);
    await manager.handleVoiceInput('подтверди всё');
    res = await call('confirmations/plan', 'POST', { action: 'confirm' });
    assert.equal(res.obj.ok, true);
    assert.equal(res.obj.result.kind, 'confirmed');
    assert.deepEqual(b.calls, ['allowed-once']);
    res = await call('confirmations/plan', 'POST', { action: 'oops' });
    assert.equal(res.obj.ok, false);
    res = await call('confirmations/unknown', 'POST', {});
    assert.equal(res.obj.ok, false);
    assert.equal(res.status, 404);
  } finally { manager.dispose(); }
});

test('однозначный да/нет и выбор: классификация вопросов и отрицательный ответ', () => {
  const yesNo = [{ id: 'q', question: 'Запустить?', options: [{ label: 'Да, запустить (Recommended)' }, { label: 'Нет' }] }];
  assert.equal(isYesNoQuestion(yesNo[0]), true);
  assert.deepEqual(negativeQuestionAnswer(yesNo), { answers: [{ id: 'q', selected: ['Нет'] }], labels: ['Нет'] });
  const approvalQ = [{ id: 'a', question: 'Разрешить?', detail: 'scope', options: [{ label: 'Allow' }, { label: 'Reject' }], intent: { kind: 'approval', approve: 'Allow', reject: 'Reject' } }];
  assert.equal(isYesNoQuestion(approvalQ[0]), true);
  assert.deepEqual(negativeQuestionAnswer(approvalQ).answers, [{ id: 'a', selected: ['Reject'] }]);
  const planQ = [{ id: 'p', question: 'Утвердить план?', detail: 'plan', options: [{ label: 'Approve' }, { label: 'Decline' }], intent: { kind: 'plan-review', approve: 'Approve' } }];
  assert.equal(isYesNoQuestion(planQ[0]), true);
  assert.deepEqual(negativeQuestionAnswer(planQ).answers, [{ id: 'p', selected: ['Decline'] }]);
  const choice = [{ id: 'c', question: 'Что делать?', options: [{ label: 'Вариант 1 (Recommended)' }, { label: 'Вариант 2' }, { label: 'Вариант 3' }] }];
  assert.equal(isYesNoQuestion(choice[0]), false);
  assert.equal(negativeQuestionAnswer(choice), null);
  const multi = [{ id: 'm', question: 'Что включить?', multiSelect: true, options: [{ label: 'A (Recommended)' }, { label: 'B' }] }];
  assert.equal(isYesNoQuestion(multi[0]), false);
});

test('объявление называет конкретный вопрос, сессию и рекомендованный вариант', () => {
  const { manager, announcements } = makeManager();
  try {
    addQuestion(manager, [{ id: 'q1', question: 'Куда сохранить отчёт?', options: [{ label: 'В папку A (Recommended)' }, { label: 'В папку B' }] }], { sessionNumber: 14 });
    assert.equal(announcements.length, 1);
    assert.match(announcements[0], /^Требуется решение по сессии: сессия 14/);
    assert.match(announcements[0], /Требуется решение по сессии: сессия 14/);
    assert.match(announcements[0], /Куда сохранить отчёт\?/);
    assert.match(announcements[0], /Рекомендуется выбрать: «В папку A»/);
    assert.match(announcements[0], /Выполнить рекомендуемые действия\? Скажите «да» или «нет»/);
    const { manager: m2, announcements: a2 } = makeManager();
    try {
      addApproval(m2, { sessionNumber: 7 });
      assert.match(a2[0], /Требуется решение по сессии: сессия 07/);
      assert.match(a2[0], /Разрешить инструмент «pwsh»\?/);
      assert.match(a2[0], /Рекомендуется: «Разрешить»/);
      assert.match(a2[0], /Скажите «да» или «нет»/);
    } finally { m2.dispose(); }
  } finally { manager.dispose(); }
});

test('один однозначный да/нет: «да/подтверждаю» сразу подтверждает, «нет» отклоняет', async () => {
  const { manager } = makeManager();
  try {
    const a = addApproval(manager, { sessionNumber: 12 });
    const yes = await manager.handleVoiceInput('да');
    assert.equal(yes.kind, 'confirmed');
    assert.match(yes.text, /Подтверждаю: сессия 12/);
    assert.match(yes.text, /Продолжаю работу/);
    assert.deepEqual(a.calls, ['allowed-once']);
    assert.equal(manager.pendingCount, 0);
    const b = addApproval(manager, { sessionNumber: 13 });
    const no = await manager.handleVoiceInput('нет');
    assert.equal(no.kind, 'rejected');
    assert.match(no.text, /Отклоняю: сессия 13/);
    assert.deepEqual(b.calls, ['rejected']);
    assert.equal(manager.pendingCount, 0);
    // Вопрос с вариантами «Да (Recommended)» / «Нет»: «подтверждаю» → да, «нет» → нет.
    const q = addQuestion(manager, [{ id: 'q1', question: 'Запустить миграцию?', options: [{ label: 'Да, запустить (Recommended)' }, { label: 'Нет' }] }], { sessionNumber: 14 });
    const qYes = await manager.handleVoiceInput('подтверждаю');
    assert.equal(qYes.kind, 'confirmed');
    assert.deepEqual(q.calls, [{ answers: [{ id: 'q1', selected: ['Да, запустить (Recommended)'] }] }]);
    const q2 = addQuestion(manager, [{ id: 'q2', question: 'Удалить старые файлы?', options: [{ label: 'Да (Recommended)' }, { label: 'Нет' }] }], { sessionNumber: 15 });
    const qNo = await manager.handleVoiceInput('нет');
    assert.equal(qNo.kind, 'rejected');
    assert.deepEqual(q2.calls, [{ answers: [{ id: 'q2', selected: ['Нет'] }] }]);
  } finally { manager.dispose(); }
});

test('выбор и несколько запросов: сначала спрашивает про рекомендуемые действия; «да» подтверждает одной командой', async () => {
  const { manager, announcements } = makeManager();
  try {
    const q = addQuestion(manager, [{ id: 'q1', question: 'Куда сохранить?', options: [{ label: 'В папку A (Recommended)' }, { label: 'В папку B' }, { label: 'В папку C' }] }], { sessionNumber: 14 });
    assert.match(announcements[0], /Выполнить рекомендуемые действия\?/);
    const no = await manager.handleVoiceInput('нет');
    assert.equal(no.kind, 'kept-waiting');
    assert.deepEqual(q.calls, [], 'отказ от предложенных действий не выбирает вариант');
    assert.equal(manager.pendingCount, 1);
    const yes = await manager.handleVoiceInput('да');
    assert.equal(yes.kind, 'confirmed');
    assert.deepEqual(q.calls, [{ answers: [{ id: 'q1', selected: ['В папку A (Recommended)'] }] }]);
    // Два ожидающих запроса: «да» не подтверждает вслепую, а сначала показывает план.
    const a = addApproval(manager, { sessionNumber: 12 });
    const b = addApproval(manager, { sessionNumber: 13 });
    const ask = await manager.handleVoiceInput('да');
    assert.equal(ask.kind, 'confirmation-plan');
    assert.match(ask.text, /^Выполнить рекомендуемые действия:/);
    assert.deepEqual(a.calls, []);
    assert.deepEqual(b.calls, []);
    const confirm = await manager.handleVoiceInput('да');
    assert.equal(confirm.kind, 'confirmed');
    assert.equal(confirm.confirmed, 2);
    assert.deepEqual(a.calls, ['allowed-once']);
    assert.deepEqual(b.calls, ['allowed-once']);
  } finally { manager.dispose(); }
});

test('контекст для Валеры: ожидающие запросы, сессии, рекомендации и активный план', async () => {
  const { manager } = makeManager();
  try {
    assert.match(manager.contextText(), /Ожидающих подтверждений и уточнений сейчас нет\. Старые запросы из истории уже неактуальны/);
    addApproval(manager, { sessionNumber: 12 });
    addQuestion(manager, [{ id: 'q1', question: 'Запустить миграцию?', options: [{ label: 'Да, запустить (Recommended)' }, { label: 'Нет' }] }], { sessionNumber: 14 });
    const ctx = manager.contextText();
    assert.match(ctx, /\[Контекст подтверждений Валеры\]/);
    assert.match(ctx, /Валера — администратор-аудитор и хост, а не решающая сторона/);
    assert.match(ctx, /не принимает решение от имени пользователя/);
    assert.match(ctx, /Ожидают решения \(2\)/);
    assert.match(ctx, /подтверждение — сессия 12: «Разрешить инструмент «pwsh»\?»; рекомендуется: Разрешить/);
    assert.match(ctx, /уточнение — сессия 14: «Запустить миграцию\?»; рекомендуется: Да, запустить/);
    const plan = await manager.handleVoiceInput('подтверди всё');
    assert.equal(plan.kind, 'confirmation-plan');
    const withPlan = manager.contextText();
    assert.match(withPlan, /Активный план подтверждения \(ждёт «да» или «нет»\): Выполнить рекомендуемые действия:/);
    assert.match(withPlan, /не подтверждай сам без явной команды/);
  } finally { manager.dispose(); }
});

test('форма из нескольких вопросов: краткое объявление, «подтверди/подтвердить/да, подтверждаю» и «подтверди всё»', async () => {
  const { manager, announcements } = makeManager();
  const questions = [
    { id: 'niche', question: 'На какой нише?', options: [{ label: 'AI-автоматизация (Recommended)' }, { label: 'Другое' }] },
    { id: 'channel', question: 'Какие каналы?', multiSelect: true, options: [{ label: 'Аутрич (Recommended)' }, { label: 'Партнёрства (Recommended)' }, { label: 'Биржи' }] },
    { id: 'sales', question: 'Готовы продавать?', options: [{ label: 'Готов сам (Recommended)' }, { label: 'Не готов' }] },
  ];
  try {
    for (const phrase of ['подтверди', 'подтвердить', 'да, подтверждаю']) {
      const q = addQuestion(manager, questions, { sessionNumber: 42 });
      assert.equal(announcements.length > 0, true);
      const lastAnnounce = announcements[announcements.length - 1];
      assert.match(lastAnnounce, /Требуется решение по сессии: сессия 42/);
      assert.match(lastAnnounce, /Рекомендуемые ответы готовы \(вопросов: 3\)/);
      assert.match(lastAnnounce, /Выполнить рекомендуемые действия\? Скажите «да» или «нет»/);
      assert.ok(lastAnnounce.length < 350, 'объявление не должно перечислять все варианты: ' + lastAnnounce.length);
      announcements.length = 0;
      const res = await manager.handleVoiceInput(phrase);
      assert.equal(res.kind, 'confirmed', phrase);
      assert.equal(q.calls.length, 1, phrase);
      assert.equal(q.calls[0].answers.length, 3);
      assert.deepEqual(q.calls[0].answers[1].selected, ['Аутрич (Recommended)', 'Партнёрства (Recommended)']);
      assert.equal(manager.pendingCount, 0);
    }
    // Явная команда «подтверди всё» по-прежнему сначала переспрашивает.
    const q = addQuestion(manager, questions, { sessionNumber: 42 });
    const plan = await manager.handleVoiceInput('подтверди всё');
    assert.equal(plan.kind, 'confirmation-plan');
    assert.match(plan.text, /Рекомендуемые ответы готовы/);
    assert.deepEqual(q.calls, []);
    const yes = await manager.handleVoiceInput('да');
    assert.equal(yes.kind, 'confirmed');
    assert.equal(q.calls.length, 1);
    assert.equal(q.calls[0].answers.length, 3);
  } finally { manager.dispose(); }
});

test('интеграция в UI/хост/голос: облачко Валеры, контекст модели, вкладка состояния, голосовые команды, проактивный TTS', () => {
  const client = src('lib/client.js');
  for (const marker of [
    'function makeConfirmationDialog(rt)', 'data-valera-confirm-dialog', 'data-valera-confirm-item', 'data-valera-confirm-option', 'data-valera-confirm-recommended',
    'data-valera-confirm-qoption', 'data-valera-confirm-custom', 'data-valera-confirm-submit', 'data-valera-confirm-close',
    'data-valera-confirm-plan', 'data-valera-plan-confirm', 'data-valera-plan-cancel', 'data-valera-confirm-reopen',
    'data-valera-confirm-recommended-all', 'data-valera-confirm-progress',
    '/confirmations/respond', '/confirmations/plan', 'case "confirmations":', 'setConfirmationState(s.sections.confirmations?.data',
    'extraBubble: props.confirmationState ? h(ConfirmationBubble, { state: props.confirmationState }) : null',
    'confirmationState: p.assetRoot === "main" ? confirmationState : null',
    'className: "dsh-pet-confirm-bubble"', 'data-valera-confirm-bubble',
    'Валера, подтверди всё', 'Валера, подтверди сессию 12',
    '"confirmations",',
  ]) assert.ok(client.includes(marker), 'client.js: ' + marker);
  assert.ok(client.includes('function makeConfirmationDialog(rt) {\n\tconst rawH = rt.h;'), 'диалог оборачивает jsx-runtime h, чтобы children не уходили в key');
  const bubbleBlock = client.slice(client.indexOf('function makeConfirmationDialog(rt)'), client.indexOf('function createPetMulti(rt, Card)'));
  assert.ok(!bubbleBlock.includes('position: "fixed"'), 'подтверждение Валеры не отдельное фиксированное окно, а облачко в корне питомца');
  assert.ok(client.includes('.dsh-pet-confirm-bubble{position:absolute'), 'облачко привязано к корню питомца CSS-классом');
  assert.ok(src('runtime/electron-helper/shared-core.js').includes('"confirmations",'), 'shared-core знает секцию confirmations');
  const index = src('lib/index.js');
  assert.ok(index.includes("import { CONFIRMATION_SECTION, createConfirmationManager, registerConfirmationAnswerers, createConfirmationRouteService } from './valera-confirmations.js';"));
  assert.ok(index.includes('const confirmations = createConfirmationManager({'));
  assert.ok(index.includes('state.writeSection(CONFIRMATION_SECTION, confirmations.snapshot())'));
  assert.ok(index.includes('registerConfirmationAnswerers(ctx, {'));
  assert.ok(index.includes('shouldAutoApprove: ({ sessionId }) => {'));
  assert.ok(client.includes('data-valera-main-switch') && client.includes('Полный доступ и принятие решений за меня'));
  assert.ok(client.includes('fetchValeraAuditor') && client.includes('patchValeraAuditor'));
  assert.ok(index.includes('const confirmationReply = await confirmations.handleVoiceInput(text);'));
  assert.ok(index.includes('if (confirmationReply) return { ok: true, ...confirmationReply };'));
  assert.ok(index.includes('const confirmationContext = typeof deps.confirmationContext === "function" ? deps.confirmationContext() : "";'));
  assert.ok(index.includes('confirmationContext: () => confirmationContextRef.get()'));
  assert.ok(index.includes('confirmationContextRef.get = () => confirmations.contextText();'));
  assert.ok(index.includes('const replySystem = String(baseReplySystem ?? "") + (confirmationContext ? "\\n\\n" + confirmationContext : "");'));
  assert.ok(index.includes('const replyUserText = confirmationContext ? confirmationContext + "\\n\\n" + body.userText : body.userText;'));
  assert.ok(index.includes('kind: "clarify"') && index.includes('confirmations.addItem({'));
  assert.ok(index.includes('confirmations.removeClarify(petId);'));
  assert.ok(index.includes('handleConfirmationRoutes,'));
  assert.ok(index.includes('voice: meta?.source === "voice"'));
  const askBlock = index.slice(index.indexOf('const askClarification = async'), index.indexOf('const resolveClarification = async'));
  assert.ok(!askBlock.includes('sayValera(petId, question)'), 'вопрос-уточнение показывается в диалоговом окне, а не обычным облачком');
  const voice = src('lib/valera-voice-host.js');
  assert.ok(voice.includes("chat(text, { source: 'voice' })"));
  assert.ok(voice.includes("stdio: ['pipe', 'pipe', 'pipe']"));
  assert.ok(voice.includes('function speak(text)') && voice.includes("type: 'speak'"));
  assert.ok(voice.includes('speak, get bridge()'));
  const py = src('engine/voice/valera_voice.py');
  assert.ok(py.includes('TTSSpeakFrame') && py.includes('append_to_context=False'));
  assert.ok(py.includes('def read_control_stdin') && py.includes('control_task = asyncio.create_task(control_loop())'));
  assert.ok(py.includes('valera-voice-control'));
});

test('полный доступ: resolveBest выбирает рекомендованный/первый вариант, а свободный вопрос — на усмотрение исполнителя', async () => {
  const { manager } = makeManager();
  try {
    const questions = [
      { id: 'q1', question: 'Куда?', options: [{ label: 'A' }, { label: 'B', recommended: true }, { label: 'C' }] },
      { id: 'q2', question: 'Что ещё?', options: [{ label: 'Первый' }, { label: 'Второй' }] },
      { id: 'q3', question: 'Свободный?', options: [] },
    ];
    const { item, calls } = addQuestion(manager, questions, { sessionNumber: 50 });
    assert.equal(item.autoConfirmable, false, 'свободный вопрос без вариантов не имеет готовой рекомендации');
    const res = await manager.resolveBest(item.id, 'autopilot');
    assert.equal(res.ok, true);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { answers: [
      { id: 'q1', selected: ['B'] },
      { id: 'q2', selected: ['Первый'] },
      { id: 'q3', selected: [], custom: 'Действуй по своему усмотрению в рамках порученного проекта.' },
    ] });
    const approval = addApproval(manager, { sessionNumber: 51 });
    approval.item.recommendedPayload = undefined; approval.item.autoConfirmable = false;
    const res2 = await manager.resolveBest(approval.item.id, 'autopilot');
    assert.equal(res2.ok, true);
    assert.deepEqual(approval.calls, ['allowed-once']);
  } finally { manager.dispose(); }
});

test('полный доступ: подтверждение инструментов admin-сессии проходит без карточки, чужие запросы остаются в ожидании', async () => {
  const { manager } = makeManager();
  try {
    const handler = createApprovalHandler({
      manager,
      resolveSessionMeta: async () => ({ number: null, title: '' }),
      shouldAutoApprove: async ({ sessionId }) => sessionId === 's-admin',
    });
    const makeReq = (sessionId) => ({ agent: { id: sessionId, session: { id: sessionId, header: { id: sessionId } } }, toolName: 'pwsh', displayReason: 'проверка' });
    const outcome = await handler(makeReq('s-admin'), async () => 'unavailable');
    assert.equal(outcome, 'allowed-once');
    assert.equal(manager.pendingCount, 0, 'карточка не создаётся для admin-сессии в полном доступе');
    void handler(makeReq('s-other'), async () => ({ ok: false }));
    await sleep(10);
    assert.equal(manager.pendingCount, 1, 'запрос из чужой сессии не подтверждается без карточки');
  } finally { manager.dispose(); }
});
