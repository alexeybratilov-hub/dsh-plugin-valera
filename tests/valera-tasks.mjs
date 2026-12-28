// Детерминированные тесты маршрутизации задач Валеры, классификатора намерения и статусов.
import {
  classifyIntentHeuristic,
  parseIntentVerdict,
  classifyIntentWithModel,
  createValeraTaskManager,
  promptAttachmentsFromBody,
  findSessionNumberInText,
  parseClarificationAnswer,
  isExplicitNewSessionRequest,
  createValeraClarificationStore,
  isPendingResumeRequest,
  shouldGuardChatReply,
  CHAT_ACTION_HONESTY_GUARD,
} from '../lib/valera-tasks.js';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log((ok ? 'PASS' : 'FAIL') + ' — ' + name + (detail ? ' | ' + detail : ''));
}

// 1. Эвристика: явные действия → задача, обычная беседа → чат.
const taskPhrases = [
  'Создай файл привет.txt с текстом Привет',
  'Запусти сборку и тесты',
  'Исправь ошибку в проекте',
  'Открой калькулятор',
  'Найди в интернете курс доллара',
  'Управляй компьютером: открой браузер',
];
const chatPhrases = [
  'Привет, как дела?',
  'Что ты умеешь?',
  'Расскажи анекдот',
  'Спасибо, ты классная',
  'Кто ты?',
];
for (const phrase of taskPhrases) {
  const r = classifyIntentHeuristic(phrase);
  check('эвристика: действие → task — ' + phrase, r.kind === 'task', JSON.stringify(r));
}
for (const phrase of chatPhrases) {
  const r = classifyIntentHeuristic(phrase);
  check('эвристика: беседа → chat — ' + phrase, r.kind === 'chat', JSON.stringify(r));
}

// 1a. Реальные голосовые фразы, которые ошибочно уходили в чат (регрессия 20.12.2026).
const realVoiceTasks = [
  'дай задание папку ассистент в чат чтобы тебе убрали из правой кнопки меню вкладочку чат потому что она дублирует нашу настройку диало',
  'дай задание',
  'дай задание придумать поздравление',
  'дай задание на завтра',
  'продолжив шестой сессии',
  'я тебе сказал продолжить исследование в шестом чате ты не продолжил что за дела',
];
for (const phrase of realVoiceTasks) {
  const r = classifyIntentHeuristic(phrase);
  check('реальная голосовая фраза → task — ' + phrase.slice(0, 55), r.kind === 'task', JSON.stringify(r));
}
for (const phrase of ['как продолжить работу в шестом чате?', 'что мы обсуждали в шестом чате?', 'продолжить разговор в этом чате', 'Не будем продолжать в шестом чате.', 'Мы не можем продолжать работу в шестом чате.', 'Можно продолжить в шестом чате?', 'Я не хочу продолжать работу в шестом чате.', 'Не хочу продолжать в шестом чате', 'Я не буду продолжать в шестом чате.', 'Мы не собираемся продолжать в шестом чате']) {
  const r = classifyIntentHeuristic(phrase);
  check('вопрос о чате/продолжении без задачи не становится task — ' + phrase, r.kind !== 'task', JSON.stringify(r));
}

// 2. Парсер ответа лёгкого классификатора.
for (const raw of ['task', 'TASK.', 'Ответ: task', '`chat`', ' CHAT! ']) {
  const want = raw.toLowerCase().includes('task') ? 'task' : 'chat';
  check('разбор вердикта модели: ' + raw, parseIntentVerdict(raw) === want, String(parseIntentVerdict(raw)));
}
check('разбор невнятного вердикта: null', parseIntentVerdict('не знаю') === null);

// 3. Классификатор: уверенная эвристика не вызывает модель; спорное — вызывает и парсит.
const calls = [];
const decide = (text, answer) => classifyIntentWithModel(text, {
  askModel: async (input) => { calls.push(input); if (answer instanceof Error) throw answer; return answer; },
});
let r = await decide('Создай файл отчёт.txt', 'chat');
check('уверенная задача не тратит вызов модели', r.kind === 'task' && calls.length === 0, JSON.stringify({ r, calls: calls.length }));
r = await decide('Сегодня хорошая погода', 'task');
check('спорная фраза классифицируется моделью как task', r.kind === 'task' && calls.length === 1, JSON.stringify(r));
r = await decide('Мне нужно разобраться с этим', 'chat');
check('спорная фраза классифицируется моделью как chat', r.kind === 'chat' && calls.length === 2, JSON.stringify(r));
r = await decide('Сегодня хорошая погода', 'не знаю');
check('невнятный ответ модели безопасно трактуется как chat', r.kind === 'chat', JSON.stringify(r));
r = await decide('Сегодня хорошая погода', new Error('model down'));
check('сбой модели безопасно трактуется как chat', r.kind === 'chat', JSON.stringify(r));

// 4. Менеджер задач: создание, выбор рабочей области, prompt, заголовок.
function makeRig(options = {}) {
  const calls = { create: [], prompt: [], rename: [], list: 0 };
  const controller = options.controller === false ? undefined : {
    create: async (request) => { calls.create.push(request); return { sessionId: options.sessionId ?? 'session-task-1' }; },
    prompt: async (request, signal) => { calls.prompt.push(request); if (options.promptError) throw options.promptError; return { accepted: true }; },
    rename: async (request) => { calls.rename.push(request); return { title: request.title }; },
    list: async () => { calls.list += 1; return { items: options.summaries ?? [
      { sessionId: 'old-1', cwd: 'C:/Work/B', updatedAt: 200 },
      { sessionId: 'old-2', cwd: 'C:/Work/A', updatedAt: 100 },
    ] }; },
  };
  const registry = options.registry === undefined ? { list: () => [
    { id: 'ws-a', workspaceId: 'ws-a', path: 'C:/Work/A', updatedAt: '2026-12-19T00:00:00Z' },
    { id: 'ws-b', workspaceId: 'ws-b', path: 'C:/Work/B', updatedAt: '2026-12-19T00:00:00Z' },
  ] } : options.registry;
  const manager = createValeraTaskManager({
    getSessionController: () => controller,
    getWorkspaceRegistry: () => registry,
    getSessionNumbers: () => options.sessionNumbers,
    now: (() => { let t = 1000; return () => ++t; })(),
    makeId: () => options.requestId ?? 'req-1',
    log: { warn() {}, info() {} },
  });
  return { manager, calls };
}

{
  const { manager, calls } = makeRig();
  const task = await manager.startTask({ text: 'Создай файл привет.txt с текстом Привет' });
  check('задача создаёт новую сессию в активной рабочей области', calls.create.length === 1 && calls.create[0]?.workspaceId === 'ws-b', JSON.stringify(calls.create));
  check('задача отправляется в сессию обычным prompt', calls.prompt.length === 1 && calls.prompt[0]?.sessionId === 'session-task-1' && calls.prompt[0]?.mode === 'queue' && calls.prompt[0]?.requestId === 'req-1' && calls.prompt[0]?.content?.[0]?.type === 'text' && calls.prompt[0]?.content?.[0]?.text === 'Создай файл привет.txt с текстом Привет', JSON.stringify(calls.prompt));
  check('задача получает заголовок сессии и статус «Планирует»', task.sessionId === 'session-task-1' && task.status === 'planning' && task.statusText === 'Планирует' && calls.rename[0]?.sessionId === 'session-task-1' && /Создай файл/.test(calls.rename[0]?.title ?? ''), JSON.stringify({ task, rename: calls.rename }));
  check('список задач отдаёт запись с запросом и сессией', manager.list().length === 1 && manager.list()[0].request === 'Создай файл привет.txt с текстом Привет' && manager.get('session-task-1')?.sessionId === 'session-task-1');
  const explicit = makeRig();
  await explicit.manager.startTask({ text: 'Проверь сборку', workspaceId: 'ws-a' });
  check('явно переданная рабочая область уважается', explicit.calls.create[0]?.workspaceId === 'ws-a', JSON.stringify(explicit.calls.create));
}

// 4.1. DSH 0.4: workspace directory lives in its default environment.
{
  const { manager, calls } = makeRig({
    registry: {
      list: () => [
        { id: 'ws-a', workspaceId: 'ws-a', defaultEnvironmentId: 'env-a', updatedAt: '2026-12-19T00:00:00Z' },
        { id: 'ws-b', workspaceId: 'ws-b', defaultEnvironmentId: 'env-b', updatedAt: '2026-12-19T00:00:00Z' },
      ],
      environments: {
        mainDirectory: (id) => id === 'env-a' ? 'C:/Work/A' : id === 'env-b' ? 'C:/Work/B' : undefined,
      },
    },
  });
  const task = await manager.startTask({ text: 'Проверь новую рабочую область' });
  check('DSH 0.4: рабочая область и её каталог читаются из environments.mainDirectory', calls.create[0]?.workspaceId === 'ws-b' && task.cwd === 'C:/Work/B', JSON.stringify({ create: calls.create, cwd: task.cwd }));
}

// 4a. Вложение изображения должно идти в content prompt новой сессии, а не теряться.
{
  const { manager, calls } = makeRig({ requestId: 'req-with-image' });
  await manager.startTask({ text: 'Исправь ошибку на скриншоте', attachments: [{ type: 'image', mediaType: 'image/png', data: 'AAAA', name: 'shot.png' }] });
  const content = calls.prompt[0]?.content ?? [];
  check('вложение задачи передаётся в prompt новой сессии', content.length === 2 && content[0]?.type === 'text' && content[1]?.type === 'image' && content[1]?.mediaType === 'image/png' && content[1]?.data === 'AAAA' && content[1]?.name === 'shot.png', JSON.stringify(content));
}

// 4b. Преобразование проверенного вложения из тела POST /chat в PromptContentPart.
{
  const parts = promptAttachmentsFromBody({ attachment: { mediaType: 'image/png', data: 'AAAA', name: 'shot.png' } });
  check('promptAttachmentsFromBody: изображение + имя → PromptContentPart', parts.length === 1 && parts[0].type === 'image' && parts[0].mediaType === 'image/png' && parts[0].data === 'AAAA' && parts[0].name === 'shot.png', JSON.stringify(parts));
  check('promptAttachmentsFromBody: без вложения или с мусором → пусто', promptAttachmentsFromBody({}).length === 0 && promptAttachmentsFromBody({ attachment: 'x' }).length === 0 && promptAttachmentsFromBody({ attachment: { data: 'AAAA' } }).length === 0);
}

// 5. Статусы по событиям: вопрос → план → утверждение → работа → готово; ответы агента сохраняются.
{
  const { manager } = makeRig();
  const task = await manager.startTask({ text: 'Исправь ошибку в проекте' });
  const sid = task.sessionId;
  manager.handleSessionEvent(sid, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Сначала уточню детали.' }] } } });
  manager.handleSessionEvent(sid, { type: 'tool/ptc-dispatch-start', data: { subCallId: 'q1', name: 'ask_user_question' } });
  check('вопрос пользователю → waiting_answer', manager.get(sid)?.status === 'waiting_answer' && manager.get(sid)?.statusText === 'Ждёт ответа на вопрос', JSON.stringify(manager.get(sid)));
  manager.handleSessionEvent(sid, { type: 'tool/ptc-dispatch', data: { subCallId: 'q1', name: 'ask_user_question', isError: false, content: [{ type: 'text', text: 'ответ пользователя' }] } });
  check('после ответа на вопрос статус возвращается к планированию', manager.get(sid)?.status === 'planning', JSON.stringify(manager.get(sid)));
  manager.handleSessionEvent(sid, { type: 'tool/call', data: { callId: 'p1', name: 'exit_plan_mode' } });
  check('показ плана на утверждение → waiting_plan', manager.get(sid)?.status === 'waiting_plan' && manager.get(sid)?.statusText === 'Ждёт утверждения плана', JSON.stringify(manager.get(sid)));
  manager.handleSessionEvent(sid, { type: 'tool/result', data: { message: { source: { callId: 'p1' }, isError: false, content: [{ type: 'text', text: 'Plan approved. The gate is open for this turn.' }] } } });
  check('прямое утверждение плана в tool/result → работа', manager.get(sid)?.status === 'working' && manager.get(sid)?.statusText === 'Выполняет', JSON.stringify(manager.get(sid)));
  manager.handleSessionEvent(sid, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Готово, ошибка исправлена.' }] } } });
  manager.handleSessionEvent(sid, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  const done = manager.get(sid);
  check('завершение хода → done и последние ответы агента сохранены', done?.status === 'done' && done?.statusText === 'Готово' && done?.lastReply === 'Готово, ошибка исправлена.' && done?.replies.includes('Сначала уточню детали.') && done?.replies.includes('Готово, ошибка исправлена.'), JSON.stringify(done));
}

// 6. Вложенный PTC-вызов плана, отказ и ошибки агента.
{
  const { manager } = makeRig({ requestId: 'req-2' });
  const task = await manager.startTask({ text: 'Проверь проект' });
  const sid = task.sessionId;
  manager.handleSessionEvent(sid, { type: 'tool/ptc-dispatch-start', data: { subCallId: 'p2', name: 'exit_plan_mode' } });
  const waiting = manager.get(sid)?.status === 'waiting_plan';
  manager.handleSessionEvent(sid, { type: 'tool/ptc-dispatch', data: { subCallId: 'p2', name: 'exit_plan_mode', isError: false, content: [{ type: 'text', text: 'Plan approved. The gate is open for this turn.' }] } });
  const working = manager.get(sid)?.status === 'working';
  manager.handleSessionEvent(sid, { type: 'tool/ptc-dispatch-start', data: { subCallId: 'p3', name: 'plan_confirm' } });
  const waiting2 = manager.get(sid)?.status === 'waiting_plan';
  manager.handleSessionEvent(sid, { type: 'tool/ptc-dispatch', data: { subCallId: 'p3', name: 'plan_confirm', isError: false, content: [{ type: 'text', text: 'The user did not approve the plan.' }] } });
  const back = manager.get(sid)?.status;
  manager.handleSessionEvent(sid, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  const afterRejectEnd = manager.get(sid);
  check('отказ от плана + завершение хода не превращает задачу в «Готово»', afterRejectEnd?.status === 'waiting_answer' && afterRejectEnd?.statusText === 'Ждёт ответа на вопрос', JSON.stringify(afterRejectEnd));
  manager.handleAgentError(sid, new Error('model down'));
  const errored = manager.get(sid);
  check('PTC-план: waiting_plan → working; отказ возвращает к планированию; ошибка агента видна', waiting && working && waiting2 && back === 'planning' && errored?.status === 'error' && /model down/.test(errored?.error ?? ''), JSON.stringify({ waiting, working, waiting2, back, errored }));
}

// 7. Ошибка запуска: сервис недоступен или prompt отклонён — честная ошибка, задача не теряется.
{
  const { manager } = makeRig({ controller: false });
  let unavailable = null;
  try { await manager.startTask({ text: 'Создай файл' }); } catch (e) { unavailable = e; }
  check('недоступный сервис сессий → понятная ошибка task-unavailable', unavailable?.code === 'task-unavailable' && /недоступ/i.test(unavailable?.message ?? ''), String(unavailable));
  const { manager: failing, calls } = makeRig({ promptError: new Error('prompt rejected') });
  let fail = null;
  try { await failing.startTask({ text: 'Создай файл' }); } catch (e) { fail = e; }
  const errored = failing.list()[0];
  check('отказ prompt → ошибка возвращается, задача сохраняется в error с сессией', Boolean(fail) && calls.create.length === 1 && errored?.status === 'error' && /prompt rejected/.test(errored?.error ?? '') && errored?.sessionId === 'session-task-1', JSON.stringify({ message: fail?.message, code: fail?.code, errored }));
}

// 8. Игнорирование чужих сессий.
{
  const { manager } = makeRig();
  const task = await manager.startTask({ text: 'Создай файл' });
  manager.handleSessionEvent('foreign-session', { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  check('события чужой сессии не создают и не меняют задачи', manager.list().length === 1 && manager.get(task.sessionId)?.status === 'planning');
}

// 9. Явный номер в просьбе-действии и короткий ответ на уточнение (цифры и русские числительные).
for (const [text, want] of [
  ['В 3 сессии исправь ошибку', 3],
  ['в третьей сессии запусти тесты', 3],
  ['сессия №5, проверь сборку', 5],
  ['в сессии номер 12 исправь файл', 12],
  ['в сессии под номером 5 проверь', 5],
  ['в сессии с номером 6 проверь', 6],
  ['в сессии номер двадцать первой проверь', 21],
  ['в двадцать первой сессии проверь проект', 21],
  ['в сессию 7 продолжи работу', 7],
  ['в сессии с 3 файлами исправь ошибку', null],
  ['продолжить исследование в шестом чате', 6],
  ['в 6 чате проверь', 6],
  ['в чате №5 проверь', 5],
  ['в чате номер 4 проверь', 4],
  ['в рабочем чате 2 файла', null],
  ['в чате 3 сообщения', null],
  ['создай 3 файла', null],
  ['в сессии создай 3 файла', null],
  ['расскажи анекдот', null],
]) {
  const got = findSessionNumberInText(text);
  check('номер сессии в тексте: «' + text + '» → ' + want, got === want, String(got));
}
for (const [text, want] of [
  ['новая', 'new'], ['новую сессию', 'new'], ['создай новую', 'new'], ['Новая сессия', 'new'],
  ['3', 'session:3'], ['03', 'session:3'], ['в третьей', 'session:3'], ['сессия 5', 'session:5'],
  ['продолжи в 3', 'session:3'], ['Валера, 12', 'session:12'], ['двадцать первой', 'session:21'],
  ['отмена', 'cancel'], ['не знаю', 'null'], ['Отмена, я же сказал', 'cancel'],
  ['продолжив шестой сессии', 'session:6'], ['продолжить исследование в шестом чате', 'session:6'],
]) {
  const a = parseClarificationAnswer(text);
  const got = a ? (a.kind === 'session' ? 'session:' + a.number : a.kind) : 'null';
  check('ответ на уточнение: «' + text + '» → ' + want, got === want, got);
}
check('явная просьба «создай новую сессию» распознаётся', isExplicitNewSessionRequest('Создай новую сессию и запиши файл') && isExplicitNewSessionRequest('в новой сессии исправь ошибку') && !isExplicitNewSessionRequest('создай файл'));

// 9a. Напоминание «запускай…» при уже ожидающем уточнении: не терять draft и не уходить в чат.
for (const phrase of [
  'такая чуто не запустил задания запускай то что я тебе',
  'запускай', 'выполняй давай', 'я же сказал что я просил',
]) check('pending-напоминание распознано — ' + phrase, isPendingResumeRequest(phrase) === true, String(isPendingResumeRequest(phrase)));
for (const phrase of ['расскажи анекдот', '3', 'новая', 'как дела?', 'Не запускай, я же сказал', 'Отмена, я же сказал', 'Запусти новую задачу: сделай приветствие']) check('обычный ответ/беседа/отмена не pending-напоминание — ' + phrase, isPendingResumeRequest(phrase) === false, String(isPendingResumeRequest(phrase)));
check('guard: спорный chat-вердикт модели/фолбэка защищён от ложного «запускаю»', shouldGuardChatReply({ kind: 'chat', source: 'model' }) === true && shouldGuardChatReply({ kind: 'chat', source: 'fallback' }) === true, JSON.stringify({ model: shouldGuardChatReply({ kind: 'chat', source: 'model' }), fallback: shouldGuardChatReply({ kind: 'chat', source: 'fallback' }) }));
check('guard: явная эвристическая беседа и task его не получают', shouldGuardChatReply({ kind: 'chat', source: 'heuristic' }) === false && shouldGuardChatReply({ kind: 'task', source: 'model' }) === false && typeof CHAT_ACTION_HONESTY_GUARD === 'string' && CHAT_ACTION_HONESTY_GUARD.length > 30, JSON.stringify({ heuristic: shouldGuardChatReply({ kind: 'chat', source: 'heuristic' }), task: shouldGuardChatReply({ kind: 'task', source: 'model' }) }));

// 10. Временное хранилище уточнений: id, вложения, TTL, очистка.
{
  let t = 5000; let id = 0;
  const store = createValeraClarificationStore({ ttlMs: 1000, now: () => t, makeId: () => 'cid-' + (++id) });
  const e = store.put('main', { text: 'Создай файл', attachments: [{ type: 'text', text: 'вложение' }], workspaceId: 'ws-1' });
  check('уточнение сохраняет id, исходный запрос и вложение', e.id === 'cid-1' && store.get('main')?.text === 'Создай файл' && store.get('main')?.attachments.length === 1 && store.get('main')?.expiresAt === 6000);
  t = 6000;
  check('уточнение истекает по TTL', store.get('main') === null && store.size() === 0);
  store.put('main', { text: 'x' }); store.put('main', { text: 'y' });
  check('новое уточнение заменяет старое, clear с чужим id не удаляет', store.get('main')?.text === 'y' && store.clear('main', 'wrong') === false && store.clear('main', store.get('main')?.id) === true && store.get('main') === null);
}

// 11. Новая задача получает номер перед названием; продолжение существующей не создаёт новую сессию.
{
  const sessionNumbers = { ready: async () => {}, ensureNumber: async () => 7 };
  const { manager, calls } = makeRig({ sessionNumbers, requestId: 'req-num' });
  const task = await manager.startTask({ text: 'Создай файл нумерованный' });
  check('новая задача: заголовок с номером 07 · , ensureNumber вызван для sessionId', task.title === '07 · Создай файл нумерованный' && calls.rename[0]?.title === '07 · Создай файл нумерованный', JSON.stringify({ task: task.title, rename: calls.rename }));

  const { manager: m2, calls: c2 } = makeRig({ requestId: 'req-continue' });
  const first = await m2.continueTaskInSession({ sessionId: 'session-existing-77', text: 'Продолжи исправление', attachments: [{ type: 'image', mediaType: 'image/png', data: 'AAAA' }] });
  check('продолжение существующей: create не вызывается, prompt идёт в session-existing-77 с вложением', c2.create.length === 0 && c2.prompt.length === 1 && c2.prompt[0].sessionId === 'session-existing-77' && c2.prompt[0].mode === 'queue' && c2.prompt[0].content[1]?.type === 'image' && c2.prompt[0].content[1]?.data === 'AAAA' && first.status === 'planning' && first.sessionId === 'session-existing-77', JSON.stringify({ create: c2.create, prompt: c2.prompt }));
  m2.handleSessionEvent('session-existing-77', { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Первый ответ' }] } } });
  m2.handleSessionEvent('session-existing-77', { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  check('продолжение получает статус done и ответ агента', m2.get('session-existing-77')?.status === 'done' && m2.get('session-existing-77')?.lastReply === 'Первый ответ');
  await m2.continueTaskInSession({ sessionId: 'session-existing-77', text: 'Ещё правка' });
  check('повторное продолжение той же сессии: снова prompt, запрос обновлён, ответы очищены, create всё ещё 0', c2.create.length === 0 && c2.prompt.length === 2 && m2.get('session-existing-77')?.request === 'Ещё правка' && m2.get('session-existing-77')?.status === 'planning' && m2.get('session-existing-77')?.replies.length === 0, JSON.stringify({ prompts: c2.prompt.length, task: m2.get('session-existing-77') }));
  const { manager: mFail, calls: cFail } = makeRig({ promptError: new Error('existing rejected') });
  let e = null; try { await mFail.continueTaskInSession({ sessionId: 'session-existing-78', text: 'Проверь' }); } catch (err) { e = err; }
  check('ошибка prompt существующей сессии → task-prompt-failed и статус error', e?.code === 'task-prompt-failed' && mFail.get('session-existing-78')?.status === 'error' && /existing rejected/.test(mFail.get('session-existing-78')?.error ?? '') && cFail.create.length === 0, JSON.stringify({ code: e?.code, task: mFail.get('session-existing-78') }));
}

const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
process.exit(failed.length ? 1 : 0);
