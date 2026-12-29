// Тесты нумерации сессий Валеры: формат 01–99, миграция, стабильность, префиксы и выбор.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  formatSessionNumber,
  stripSessionPrefix,
  stripArchivePrefix,
  formatSessionTitle,
  formatArchiveTimestamp,
  formatArchivedTitle,
  shortenSessionTitle,
  MAX_TITLE_LENGTH,
  parseSessionNumberValue,
  createValeraSessionNumbers,
} from '../lib/valera-session-numbers.js';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log((ok ? 'PASS' : 'FAIL') + ' — ' + name + (detail ? ' | ' + detail : ''));
}
const tempDirs = [];
function tempDir() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-numbers-')); tempDirs.push(d); return d; }

// 1. Формат и префиксы.
check('номер 1 → 01, 99 → 99', formatSessionNumber(1) === '01' && formatSessionNumber(99) === '99');
let bad = 0; for (const n of [0, 100, 1.5, 'x']) { try { formatSessionNumber(n); } catch { bad += 1; } }
check('номер вне 1–99 отклоняется', bad === 4);
check('префикс снимается и не дублируется', stripSessionPrefix('01 - Название') === 'Название' && stripSessionPrefix('01 · Название') === 'Название' && formatSessionTitle(7, '07 - Название') === '07 - Название' && formatSessionTitle(3, 'Старое') === '03 - Старое');
check('чужой номер заменяется актуальным', formatSessionTitle(12, '03 - Название') === '12 - Название');
check('префикс архива снимается', stripArchivePrefix('28.12.2026 - 12:54 - 21 - Обработка') === '21 - Обработка' && stripSessionPrefix('28.12.2026 - 12:54 - 21 - Обработка') === 'Обработка', stripSessionPrefix('28.12.2026 - 12:54 - 21 - Обработка'));
check('длинное название режется до 35 символов по границе слова', Array.from(shortenSessionTitle('Очень длинное название сессии про обработку изображений и ещё слова')).length <= MAX_TITLE_LENGTH && shortenSessionTitle('Очень длинное название сессии про обработку изображений и ещё слова').endsWith('…'), shortenSessionTitle('Очень длинное название сессии про обработку изображений и ещё слова'));
check('название ровно 35 символов не меняется', shortenSessionTitle('12345678901234567890123456789012345') === '12345678901234567890123456789012345');
{
  const stamp = new Date(2026, 11, 28, 12, 54).getTime();
  check('дата архива в локальном формате', formatArchiveTimestamp(stamp) === '28.12.2026 - 12:54', formatArchiveTimestamp(stamp));
  check('заголовок архива: дата - время - номер - название', formatArchivedTitle(stamp, '21 - Обработка изображений') === '28.12.2026 - 12:54 - 21 - Обработка изображений' && formatArchivedTitle(stamp, '21 · Обработка изображений') === '28.12.2026 - 12:54 - 21 - Обработка изображений', formatArchivedTitle(stamp, '21 - Обработка изображений'));
}

// 2. Русские числительные и цифры.
for (const [raw, want] of [['3', 3], ['03', 3], ['3-й', 3], ['третьей', 3], ['первой', 1], ['второй', 2], ['одиннадцатой', 11], ['двенадцатой', 12], ['девятнадцатой', 19], ['двадцатой', 20], ['тридцатой', 30], ['сороковой', 40], ['пятидесятой', 50], ['девяностой', 90], ['двадцать первой', 21], ['двадцать третью', 23], ['двадцать первый', 21], ['сорок пятой', 45], ['девяносто первой', 91], ['девяносто девятой', 99], ['двадцать один', 21], ['сто', null], ['100', null], ['3 файла', null]]) {
  const got = parseSessionNumberValue(raw);
  check('разбор номера: ' + raw + ' → ' + want, got === want, String(got));
}

// 3. Миграция, стабильность, формат, атомарная запись, выбор.
function makeRig(options = {}) {
  const dir = tempDir();
  const filePath = options.filePath ?? path.join(dir, 'valera-session-numbers.json');
  const summaries = options.summaries ?? [
    { sessionId: 's-new', origin: undefined, updatedAt: 200, projections: { values: { title: 'Вторая' } } },
    { sessionId: 's-old', origin: undefined, updatedAt: 100, projections: { values: { title: 'Первая' } } },
    { sessionId: 's-arch', origin: undefined, updatedAt: 50, projections: { values: { title: 'Архивная' } } },
    { sessionId: 's-sub', origin: 'subagent', updatedAt: 300, projections: { values: { title: 'Субагент' } } },
    { sessionId: 's-side', origin: 'side', updatedAt: 350, projections: { values: { title: 'Боковая' } } },
  ];
  const headers = options.headers ?? [
    { id: 's-old', createdAt: 100 },
    { id: 's-new', createdAt: 200 },
    { id: 's-arch', createdAt: 50 },
    { id: 's-sub', createdAt: 300 },
    { id: 's-side', createdAt: 350 },
  ];
  const calls = { list: 0, rename: [], userRename: [] };
  const controller = {
    async list() { calls.list += 1; return { items: summaries.map((s) => ({ ...s })) }; },
    async rename({ sessionId, title }) { calls.rename.push({ sessionId, title }); const s = summaries.find((x) => x.sessionId === sessionId); if (s) { s.projections ||= { values: {} }; s.projections.values.title = title; } return { title }; },
  };
  const registry = { list: () => [{ id: 'w', getSessionHeaders: () => headers }], archivedSessionIds: options.archived ?? ['s-arch'] };
  const titles = new Map();
  for (const s of summaries) titles.set(s.sessionId, { title: s.projections?.values?.title ?? '', source: { kind: 'provider' } });
  const titleService = {
    rename(session, title) { calls.userRename.push({ sessionId: session.id, title }); titles.set(session.id, { title, source: { kind: 'user' } }); return { title, eventSeq: 900 }; },
    get(session) { return titles.get(session.id) ?? null; },
  };
  const timers = [];
  const clock = { run: (fn, ms) => { const entry = { fn, ms, cleared: false }; timers.push(entry); return entry; }, clear: (entry) => { if (entry) entry.cleared = true; } };
  const manager = createValeraSessionNumbers({
    filePath,
    getSessionController: () => controller,
    getWorkspaceRegistry: () => registry,
    getSessionTitle: () => titleService,
    log: { warn() {}, info() {} },
    schedule: (fn, ms) => clock.run(fn, ms),
    cancelSchedule: (entry) => clock.clear(entry),
    fallbackPrefixDelayMs: 30000,
    isEligibleUserId: options.isEligibleUserId ?? (() => true),
    now: options.now,
  });
  return { manager, filePath, summaries, calls, timers, titles, headers, registry, dir };
}

{
  const w = makeRig();
  await w.manager.ready();
  const order = w.calls.rename.map((x) => x.sessionId + ':' + x.title);
  check('миграция: top-level по createdAt → 01, 02; архив и субагент пропущены', JSON.stringify(order) === JSON.stringify(['s-old:01 - Первая', 's-new:02 - Вторая']), JSON.stringify(order));
  const saved = JSON.parse(fs.readFileSync(w.filePath, 'utf8'));
  check('файл номеров: version=2, две активные записи 01/02', saved.version === 2 && saved.entries.length === 2 && saved.entries.find((e) => e.sessionId === 's-old')?.number === 1 && saved.entries.find((e) => e.sessionId === 's-new')?.number === 2 && Array.isArray(saved.archived), JSON.stringify(saved));
  check('атомарная запись: временных файлов не осталось', fs.readdirSync(w.dir).filter((n) => n.includes('.tmp')).length === 0);
  const avail = await w.manager.listAvailable();
  check('listAvailable: номера по возрастанию, архив/субагент скрыты, префикс снят', JSON.stringify(avail) === JSON.stringify([{ number: 1, sessionId: 's-old', title: 'Первая' }, { number: 2, sessionId: 's-new', title: 'Вторая' }]), JSON.stringify(avail));

  // Новый пользовательский session/created получает 03; subagent — нет.
  const created = { id: 's-created', header: { id: 's-created', createdAt: 400, origin: undefined } };
  const nNew = await w.manager.handleSessionCreated(created);
  const nSub = await w.manager.handleSessionCreated({ id: 's-sub2', header: { id: 's-sub2', createdAt: 401, origin: 'subagent' } });
  const nSide = await w.manager.handleSessionCreated({ id: 's-side2', header: { id: 's-side2', createdAt: 402, origin: 'side' } });
  check('новая пользовательская сессия → 03; субагентская и side без номера', nNew === 3 && nSub === null && nSide === null && w.manager.getNumber('s-created') === 3 && w.manager.getNumber('s-side') === null && w.manager.getNumber('s-side2') === null, JSON.stringify({ nNew, nSub, nSide, sideNum: w.manager.getNumber('s-side') }));
  // fallback-заголовок не закрепляется сразу: ждём provider или таймаут.
  await w.manager.handleSessionEvent(created, { type: 'session/title', seq: 1, data: { title: 'Черновое название', messageSeqs: [7], source: { kind: 'fallback' } } });
  check('fallback нового заголовка не вызывает rename сразу и планирует отложенный префикс', w.calls.userRename.length === 0 && w.timers.length === 1 && w.timers[0].ms === 30000 && w.manager.getTitle('s-created') === 'Черновое название', JSON.stringify(w.timers.map((t) => t.ms)));
  // provider пришёл — префиксуем через sessionTitle.rename; отложенный fallback уже не должен применяться.
  await w.manager.handleSessionEvent(created, { type: 'session/title', seq: 2, data: { title: 'LLM-название', messageSeqs: [7], source: { kind: 'provider', provider: 'p', model: { provider: 'm', model: 'x' } } } });
  check('provider-название получает 03 - и не блокируется fallback-таймером', w.calls.userRename.length === 1 && w.calls.userRename[0].sessionId === 's-created' && w.calls.userRename[0].title === '03 - LLM-название' && w.timers[0].cleared === true, JSON.stringify(w.calls.userRename));
  // Ручное переименование сохраняет префикс.
  const createdLive = { id: 's-created', title: 'LLM-название' };
  w.titles.set('s-created', { title: 'LLM-название', source: { kind: 'user' } });
  await w.manager.handleSessionEvent(createdLive, { type: 'session/title', seq: 3, data: { title: 'Новое имя', messageSeqs: [], source: { kind: 'user' } } });
  check('ручное переименование без префикса → 03 - Новое имя', w.calls.userRename.length === 2 && w.calls.userRename[1].title === '03 - Новое имя', JSON.stringify(w.calls.userRename));

  // Повторная инициализация в новом экземпляре: номера те же, без новых rename.
  const w2 = makeRig({ filePath: w.filePath, summaries: w.summaries });
  await w2.manager.ready();
  const saved2 = JSON.parse(fs.readFileSync(w.filePath, 'utf8'));
  check('повторный запуск: номера не изменились, title-префиксы уже на месте, лишних rename нет', saved2.version === 2 && saved2.entries.find((e) => e.sessionId === 's-created')?.number === 3 && w2.calls.rename.length === 0 && w.calls.rename.length === 2, JSON.stringify({ saved2, w2renames: w2.calls.rename }));
}

// 4. Исчерпание 99 и отложенный fallback-префикс.
{
  const w = makeRig({ filePath: path.join(tempDir(), 'numbers.json'), summaries: [], headers: [] });
  const full = Array.from({ length: 99 }, (_, i) => ({ sessionId: 'occupied-' + i, number: i + 1, createdAt: i }));
  fs.writeFileSync(w.filePath, JSON.stringify({ version: 1, next: 99, entries: full }));
  await w.manager.ready();
  const a = await w.manager.handleSessionCreated({ id: 's-99', header: { id: 's-99', createdAt: 1, origin: undefined } });
  const b = await w.manager.handleSessionCreated({ id: 's-100', header: { id: 's-100', createdAt: 2, origin: undefined } });
  check('когда заняты все 99 номеров, новый номер не выдаётся', a === null && b === null && w.manager.getNumber('s-100') === null, JSON.stringify({ a, b }));
  const w2 = makeRig({ filePath: path.join(tempDir(), 'numbers2.json'), summaries: [], headers: [] });
  await w2.manager.ready();
  const s = { id: 's-fb', header: { id: 's-fb', createdAt: 10, origin: undefined } };
  await w2.manager.handleSessionCreated(s);
  await w2.manager.handleSessionEvent(s, { type: 'session/title', seq: 1, data: { title: 'Запасное', messageSeqs: [1], source: { kind: 'fallback' } } });
  const timer = w2.timers[0]; if (timer) timer.fn();
  check('если provider не пришёл, по таймауту fallback получает 01 -', w2.calls.userRename.length === 1 && w2.calls.userRename[0].title === '01 - Запасное', JSON.stringify({ timers: w2.timers.length, renames: w2.calls.userRename }));
}

// 3b. Архив: дата/время в заголовке, освобождение номера, повторное использование и короткие названия.
{
  const stamp = new Date(2026, 11, 28, 12, 54).getTime();
  const w = makeRig({ now: () => stamp });
  await w.manager.ready();
  const archived = await w.manager.handleSessionArchived('s-old');
  const target = '28.12.2026 - 12:54 - 01 - Первая';
  check('архив: номер 01 освобождён, дата/время добавлены к заголовку', archived?.number === 1 && archived?.title === target && w.calls.rename.some((x) => x.sessionId === 's-old' && x.title === target), JSON.stringify({ archived, renames: w.calls.rename }));
  const saved = JSON.parse(fs.readFileSync(w.filePath, 'utf8'));
  check('архив: в активных остался только 02, архивная запись хранит дату', saved.entries.length === 1 && saved.entries[0].sessionId === 's-new' && saved.entries[0].number === 2 && saved.archived.some((x) => x.sessionId === 's-old' && x.number === 1 && x.archivedAt === stamp && x.titleApplied === true), JSON.stringify(saved));
  const reused = { id: 's-reuse', header: { id: 's-reuse', createdAt: 500, origin: undefined } };
  const nReused = await w.manager.handleSessionCreated(reused);
  check('архив: новая сессия занимает освободившийся 01, а не 03', nReused === 1 && w.manager.getNumber('s-new') === 2 && w.manager.getNumber('s-reuse') === 1, JSON.stringify({ nReused }));
  const longTitle = 'Очень длинное название сессии про обработку изображений и другие полезные дела';
  await w.manager.handleSessionEvent(reused, { type: 'session/title', seq: 10, data: { title: longTitle, messageSeqs: [1], source: { kind: 'provider', provider: 'p' } } });
  const renamed = w.calls.userRename.at(-1)?.title ?? '';
  const base = stripSessionPrefix(renamed);
  check('короткое имя: сгенерированное название обрезано до 35 символов и сохраняет номер', renamed.startsWith('01 - ') && Array.from(base).length <= MAX_TITLE_LENGTH && base.endsWith('…'), JSON.stringify({ renamed, length: Array.from(base).length }));
  await w.manager.handleSessionArchived('s-new');
  check('архив второй сессии: 28.12.2026 - 12:54 - 02 - Вторая', w.calls.rename.some((x) => x.sessionId === 's-new' && x.title === '28.12.2026 - 12:54 - 02 - Вторая'), JSON.stringify(w.calls.rename.filter((x) => x.sessionId === 's-new')));
  const w2 = makeRig({ filePath: w.filePath, summaries: w.summaries, headers: w.headers, archived: ['s-arch', 's-old', 's-new'], now: () => stamp });
  await w2.manager.ready();
  const next = await w2.manager.handleSessionCreated({ id: 's-after', header: { id: 's-after', createdAt: 600, origin: undefined } });
  check('после перезапуска архивные не перенумерованы, новый получает свободный 02', next === 2 && w2.manager.getNumber('s-reuse') === 1 && w2.manager.getNumber('s-old') === null, JSON.stringify({ next, reuse: w2.manager.getNumber('s-reuse'), old: w2.manager.getNumber('s-old') }));
}

// 3c. Миграция старой карты v1: архивные перестают занимать номера, их заголовки не трогаем задним числом.
{
  const dir = tempDir();
  const filePath = path.join(dir, 'numbers-v1.json');
  const entries = [
    { sessionId: 's-1', number: 1, createdAt: 1 },
    { sessionId: 's-2', number: 2, createdAt: 2 },
    { sessionId: 's-3', number: 3, createdAt: 3 },
    { sessionId: 's-4', number: 4, createdAt: 4 },
  ];
  fs.writeFileSync(filePath, JSON.stringify({ version: 1, next: 5, entries }, null, 2));
  const summaries = [
    { sessionId: 's-1', updatedAt: 1, projections: { values: { title: '01 · Первая' } } },
    { sessionId: 's-2', updatedAt: 2, projections: { values: { title: '02 · Архивная' } } },
    { sessionId: 's-3', updatedAt: 3, projections: { values: { title: '03 · Архивная вторая' } } },
    { sessionId: 's-4', updatedAt: 4, projections: { values: { title: '04 · Четвёртая' } } },
  ];
  const headers = entries.map((e) => ({ id: e.sessionId, createdAt: e.createdAt }));
  const w = makeRig({ filePath, summaries, headers, archived: ['s-2', 's-3'] });
  await w.manager.ready();
  const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  check('миграция v1: активные 01/04 сохранены, 02/03 освобождены и не переименованы', saved.entries.length === 2 && saved.entries.some((e) => e.sessionId === 's-1' && e.number === 1) && saved.entries.some((e) => e.sessionId === 's-4' && e.number === 4) && saved.archived.some((x) => x.sessionId === 's-2' && x.archivedAt === null && x.titleApplied === true) && !w.calls.rename.some((x) => x.sessionId === 's-2' || x.sessionId === 's-3'), JSON.stringify({ entries: saved.entries, archived: saved.archived, renames: w.calls.rename }));
  const n = await w.manager.handleSessionCreated({ id: 's-new-low', header: { id: 's-new-low', createdAt: 9, origin: undefined } });
  check('миграция v1: новая сессия получает свободный 02', n === 2, String(n));
}

for (const d of tempDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }

// 5. Гонка инициализации: если sessionController ещё нет, готовность не считается успешной и новые сессии не получают номер раньше миграции.
{
  const dir = tempDir(); const filePath = path.join(dir, 'numbers-race.json');
  const headers = [{ id: 's-old-1', createdAt: 100 }, { id: 's-old-2', createdAt: 200 }];
  const registry = { list: () => [{ id: 'w', getSessionHeaders: () => headers }], archivedSessionIds: [] };
  const summaries = [
    { sessionId: 's-old-2', updatedAt: 200, projections: { values: { title: 'Вторая старая' } } },
    { sessionId: 's-old-1', updatedAt: 100, projections: { values: { title: 'Первая старая' } } },
  ];
  const renamed = [];
  let controller = undefined;
  const manager = createValeraSessionNumbers({
    filePath,
    getSessionController: () => controller,
    getWorkspaceRegistry: () => registry,
    getSessionTitle: () => undefined,
    log: { warn() {}, info() {} },
    schedule: (fn) => fn,
    cancelSchedule: () => {},
    isEligibleUserId: () => true,
  });
  const firstReady = await manager.ready();
  const premature = await manager.handleSessionCreated({ id: 's-fresh', header: { id: 's-fresh', createdAt: 300, origin: undefined } });
  check('гонка init: без sessionController ready=false, новый session/created не выделяет номер до миграции', firstReady === false && premature === null && manager.getNumber('s-fresh') === null && !fs.existsSync(filePath), JSON.stringify({ firstReady, premature, fresh: manager.getNumber('s-fresh') }));
  controller = {
    list: async () => ({ items: summaries }),
    rename: async ({ sessionId, title }) => { renamed.push({ sessionId, title }); return { title }; },
  };
  const secondReady = await manager.ready();
  const freshNumber = await manager.handleSessionCreated({ id: 's-fresh', header: { id: 's-fresh', createdAt: 300, origin: undefined } });
  const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const numOf = (id) => saved.entries.find((e) => e.sessionId === id)?.number;
  check('гонка init: после появления контроллера старые получили 01,02, новая — 03', secondReady === true && numOf('s-old-1') === 1 && numOf('s-old-2') === 2 && freshNumber === 3 && numOf('s-fresh') === 3 && saved.version === 2 && saved.entries.length === 3, JSON.stringify({ secondReady, freshNumber, saved }));
}


// 6. Allowlist пользовательских сессий: служебные Mnemon-обзоры не нумеруются и не расходуют номера.
{
  const dir = tempDir(); const filePath = path.join(dir, 'numbers-allowlist.json');
  const ids = Array.from({ length: 6 }, (_, i) => 'session-' + String(i + 1).padStart(8, '0') + '-1111-4111-8111-' + String(i + 1).padStart(12, '0'));
  const mn1 = 'mnemon-review-owner-v1-92ba5296-6274-417d-8de2-0b794c706486';
  const mn2 = 'mnemon-review-owner-v1-93f933f0-de06-4db4-9942-dd93d5e338df';
  const entries = [...ids.map((sessionId, i) => ({ sessionId, number: i + 1, createdAt: 100 + i })), { sessionId: mn1, number: 7, createdAt: 200 }, { sessionId: mn2, number: 8, createdAt: 201 }];
  fs.writeFileSync(filePath, JSON.stringify({ version: 1, next: 9, entries }, null, 2));
  const summaries = [...ids.map((sessionId, i) => ({ sessionId, updatedAt: 100 + i, projections: { values: { title: String(i + 1).padStart(2, '0') + ' · Сессия ' + (i + 1) } } })), { sessionId: mn1, updatedAt: 200, projections: { values: { title: '07 · Mnemon · Idle review' } } }, { sessionId: mn2, updatedAt: 201, projections: { values: { title: '08 · Mnemon · Idle review' } } }];
  const headers = [...ids.map((id, i) => ({ id, createdAt: 100 + i })), { id: mn1, createdAt: 200 }, { id: mn2, createdAt: 201 }];
  const renames = [];
  const controller = { list: async () => ({ items: summaries.map((s) => ({ ...s })) }), rename: async ({ sessionId, title }) => { renames.push({ sessionId, title }); const s = summaries.find((x) => x.sessionId === sessionId); if (s) { s.projections ||= { values: {} }; s.projections.values.title = title; } return { title }; } };
  const registry = { list: () => [{ id: 'w', getSessionHeaders: () => headers }], archivedSessionIds: [mn1, mn2] };
  const manager = createValeraSessionNumbers({ filePath, getSessionController: () => controller, getWorkspaceRegistry: () => registry, getSessionTitle: () => undefined, log: { warn() {}, info() {} } });
  const ok = await manager.ready();
  const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  check('allowlist: Mnemon-обзоры 07/08 удалены, пользовательские 01–06 сохранены', ok === true && saved.version === 2 && saved.entries.length === 6 && saved.entries.every((e) => ids.includes(e.sessionId)) && saved.entries.some((e) => e.number === 1) && saved.entries.some((e) => e.number === 6) && manager.getNumber(mn1) === null && manager.getNumber(mn2) === null, JSON.stringify({ n: saved.entries.length, renames }));
  const newId = 'session-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const n = await manager.handleSessionCreated({ id: newId, header: { id: newId, createdAt: 300 } });
  check('allowlist: новая пользовательская сессия получает свободный 07', n === 7 && manager.getNumber(newId) === 7 && JSON.parse(fs.readFileSync(filePath, 'utf8')).entries.length === 7, String(n));
  const bad = await manager.handleSessionCreated({ id: 'mnemon-review-owner-v1-new', header: { id: 'mnemon-review-owner-v1-new', createdAt: 301 } });
  check('allowlist: новый Mnemon-обзор не получает номер', bad === null && manager.getNumber('mnemon-review-owner-v1-new') === null, String(bad));
  summaries.push({ sessionId: newId, updatedAt: 300, projections: { values: { title: '07 - Новая' } } });
  headers.push({ id: newId, createdAt: 300 });
  const avail = await manager.listAvailable();
  check('allowlist: список выбора содержит только пользовательские 01–07', avail.length === 7 && avail.every((x) => !String(x.sessionId).startsWith('mnemon-')) && avail[0]?.number === 1 && avail[6]?.number === 7, JSON.stringify(avail.map((x) => ({ n: x.number, id: x.sessionId.slice(0, 18), title: x.title }))));
  const m2 = createValeraSessionNumbers({ filePath, getSessionController: () => controller, getWorkspaceRegistry: () => registry, getSessionTitle: () => undefined, log: { warn() {}, info() {} } });
  await m2.ready();
  const saved2 = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  check('allowlist: повторный запуск не удаляет пользовательский 07 и идемпотентен', saved2.entries.length === 7 && saved2.entries.find((e) => e.sessionId === newId)?.number === 7 && saved2.version === 2 && renames.length === 6, JSON.stringify({ n: saved2.entries.length, renames }));
}

const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
process.exit(failed.length ? 1 : 0);
