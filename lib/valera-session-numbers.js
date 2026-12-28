/**
 * Валера: номера пользовательских сессий DSH (01–99), постоянная карта
 * «номер ↔ sessionId», миграция существующих сессий и префикс к заголовку.
 * Модуль не импортирует рантайм DSH — сервисы передаются геттерами.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const MAX_SESSION_NUMBER = 99;
const TITLE_SEPARATOR = " · ";

export function formatSessionNumber(number) {
  const n = Number(number);
  if (!Number.isInteger(n) || n < 1 || n > MAX_SESSION_NUMBER) throw new RangeError("Номер сессии должен быть целым числом от 1 до 99");
  return String(n).padStart(2, "0");
}

/** Снимает наш префикс «01 · » (в том числе повторный), не трогая остальной текст. */
export function stripSessionPrefix(title) {
  let text = String(title ?? "").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 4; i += 1) {
    const next = text.replace(/^\d{2}\s*·\s*/u, "");
    if (next === text) break;
    text = next.trim();
  }
  return text;
}

export function formatSessionTitle(number, title) {
  const base = stripSessionPrefix(title) || "Сессия";
  return formatSessionNumber(number) + TITLE_SEPARATOR + base;
}

function normalizeText(value) {
  return String(value ?? "").toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
}

function ordinalForms(stem, kind = "standard") {
  if (kind === "ov") return [stem + "ой", stem + "ая", stem + "ое", stem + "ую", stem + "ом", stem + "ого"];
  if (kind === "soft") return [stem + "ий", stem + "ья", stem + "ье", stem + "ью", stem + "ьей", stem + "ьем", stem + "ьего"];
  return [stem + "ый", stem + "ая", stem + "ое", stem + "ую", stem + "ой", stem + "ом", stem + "ого"];
}

const NUMBER_WORDS = (() => {
  const map = new Map();
  const add = (n, forms) => { for (const form of forms) map.set(normalizeText(form), n); };
  // Порядковые 1–19 (мужской, женский, средний, винительный, предложный/родительный/дательный формы).
  add(1, ["первый", "первая", "первое", "первую", "первой", "первом", "первого"]);
  add(2, ["второй", "вторая", "второе", "вторую", "втором", "второго"]);
  add(3, ["третий", "третья", "третье", "третью", "третьей", "третьем", "третьего"]);
  add(4, ["четвертый", "четвертая", "четвертое", "четвертую", "четвертой", "четвертом", "четвертого"]);
  add(5, ["пятый", "пятая", "пятое", "пятую", "пятой", "пятом", "пятого"]);
  add(6, ["шестой", "шестая", "шестое", "шестую", "шестом", "шестого"]);
  add(7, ["седьмой", "седьмая", "седьмое", "седьмую", "седьмом", "седьмого"]);
  add(8, ["восьмой", "восьмая", "восьмое", "восьмую", "восьмом", "восьмого"]);
  add(9, ["девятый", "девятая", "девятое", "девятую", "девятой", "девятом", "девятого"]);
  add(10, ["десятый", "десятая", "десятое", "десятую", "десятой", "десятом", "десятого"]);
  const teens = {
    11: "одиннадцат", 12: "двенадцат", 13: "тринадцат", 14: "четырнадцат", 15: "пятнадцат",
    16: "шестнадцат", 17: "семнадцат", 18: "восемнадцат", 19: "девятнадцат",
  };
  for (const [n, stem] of Object.entries(teens)) add(Number(n), ordinalForms(stem));
  // Точные десятки: порядковые.
  const tensOrdinal = { 20: "двадцат", 30: "тридцат", 40: "сороков", 50: "пятидесят", 60: "шестидесят", 70: "семидесят", 80: "восьмидесят", 90: "девяност" };
  for (const [n, stem] of Object.entries(tensOrdinal)) add(Number(n), n === "40" ? ordinalForms(stem, "ov") : ordinalForms(stem));
  // Составные порядковые: двадцать первой, тридцать второй, … девяносто девятой.
  const tensCardinal = { 20: "двадцать", 30: "тридцать", 40: "сорок", 50: "пятьдесят", 60: "шестьдесят", 70: "семьдесят", 80: "восемьдесят", 90: "девяносто" };
  const unitOrdinal = {
    1: ["первый", "первая", "первое", "первую", "первой", "первом", "первого"],
    2: ["второй", "вторая", "второе", "вторую", "втором", "второго"],
    3: ["третий", "третья", "третье", "третью", "третьей", "третьем", "третьего"],
    4: ["четвертый", "четвертая", "четвертое", "четвертую", "четвертой", "четвертом", "четвертого"],
    5: ["пятый", "пятая", "пятое", "пятую", "пятой", "пятом", "пятого"],
    6: ["шестой", "шестая", "шестое", "шестую", "шестом", "шестого"],
    7: ["седьмой", "седьмая", "седьмое", "седьмую", "седьмом", "седьмого"],
    8: ["восьмой", "восьмая", "восьмое", "восьмую", "восьмом", "восьмого"],
    9: ["девятый", "девятая", "девятое", "девятую", "девятой", "девятом", "девятого"],
  };
  for (const [t, tWord] of Object.entries(tensCardinal)) for (const [u, forms] of Object.entries(unitOrdinal)) add(Number(t) + Number(u), forms.map((form) => tWord + " " + form));
  // Количественные формы (ответ на вопрос «какой номер?»).
  const cardinals = ["один", "два", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять", "десять", "одиннадцать", "двенадцать", "тринадцать", "четырнадцать", "пятнадцать", "шестнадцать", "семнадцать", "восемнадцать", "девятнадцать", "двадцать"];
  cardinals.forEach((word, index) => add(index + 1, [word]));
  add(1, ["одна", "одно", "одну"]); add(2, ["две"]);
  for (const [t, tWord] of Object.entries(tensCardinal)) add(Number(t), [tWord]);
  for (const [t, tWord] of Object.entries(tensCardinal)) for (let u = 1; u <= 9; u += 1) add(Number(t) + u, [tWord + " " + cardinals[u - 1]]);
  return map;
})();

/** Разбирает номер сессии из цифр («3», «03», «3-й») или русского числительного 1–99. */
export function parseSessionNumberValue(raw) {
  if (typeof raw === "number") return Number.isInteger(raw) && raw >= 1 && raw <= MAX_SESSION_NUMBER ? raw : null;
  const text = normalizeText(raw).replace(/^№\s*/u, "").replace(/[.!?]+$/u, "").trim();
  if (text === "") return null;
  const digit = text.match(/^(\d{1,2})(?:[-–]?(?:й|ой|ий|ей|ый))?$/u);
  if (digit) { const n = Number(digit[1]); return n >= 1 && n <= MAX_SESSION_NUMBER ? n : null; }
  return NUMBER_WORDS.get(text) ?? null;
}

/** Настоящая пользовательская сессия DSH имеет id вида session-<uuid>. Служебные Mnemon-обзоры — нет. */
export const USER_SESSION_ID_RE = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUserSessionId(value) { return USER_SESSION_ID_RE.test(String(value ?? "").trim()); }

function summaryTitle(summary) {
  const title = summary?.projections?.values?.title;
  return typeof title === "string" && title !== "" ? title : null;
}

function sessionIdOf(session) {
  return String(session?.header?.id ?? session?.id ?? "").trim();
}

function headerOf(session) {
  return session?.header ?? session ?? {};
}

function eligibleHeader(header, isEligibleUserId = isUserSessionId) {
  if (!header) return false;
  const headerId = String(header.id ?? header.sessionId ?? "").trim();
  if (headerId !== "" && !isEligibleUserId(headerId)) return false;
  if (header.origin === "subagent" || header.origin === "side") return false;
  const depth = Number(header.delegationDepth ?? 0);
  return !(Number.isFinite(depth) && depth > 0);
}

function timeoutSignal(ms) {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined;
}

/**
 * Менеджер номеров. Хранит {version:1,next,entries:[{sessionId,number,createdAt}]} в JSON,
 * мигрирует существующие пользовательские сессии и следит за заголовками.
 */
export function createValeraSessionNumbers(options = {}) {
  if (typeof options.filePath !== "string" || options.filePath.trim() === "") throw new TypeError("valera-session-numbers: filePath is required");
  const filePath = options.filePath;
  const getController = typeof options.getSessionController === "function" ? options.getSessionController : () => undefined;
  const getRegistry = typeof options.getWorkspaceRegistry === "function" ? options.getWorkspaceRegistry : () => undefined;
  const getSessionTitle = typeof options.getSessionTitle === "function" ? options.getSessionTitle : () => undefined;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const log = options.log ?? {};
  const fallbackPrefixDelayMs = Number.isFinite(options.fallbackPrefixDelayMs) && options.fallbackPrefixDelayMs > 0 ? options.fallbackPrefixDelayMs : 30000;
  const schedule = typeof options.schedule === "function" ? options.schedule : (fn, ms) => setTimeout(fn, ms);
  const cancelSchedule = typeof options.cancelSchedule === "function" ? options.cancelSchedule : (handle) => clearTimeout(handle);
  const isEligibleUserId = typeof options.isEligibleUserId === "function" ? options.isEligibleUserId : isUserSessionId;

  let state = emptyState();
  let loaded = false;
  let initPromise = null;
  let disposed = false;
  const byId = new Map();
  const byNumber = new Map();
  const titleCache = new Map();
  const archivedIds = new Set();
  const fallbackTimers = new Map();

  function emptyState() { return { version: 1, next: 1, entries: [] }; }

  function normalizeState(raw) {
    const entries = [];
    const seenIds = new Set();
    const seenNumbers = new Set();
    if (raw && typeof raw === "object" && Array.isArray(raw.entries)) {
      for (const item of raw.entries) {
        if (!item || typeof item !== "object") continue;
        const sessionId = String(item.sessionId ?? "").trim();
        const number = Number(item.number);
        if (!sessionId || !Number.isInteger(number) || number < 1 || number > MAX_SESSION_NUMBER) continue;
        if (seenIds.has(sessionId) || seenNumbers.has(number)) continue;
        seenIds.add(sessionId); seenNumbers.add(number);
        entries.push({ sessionId, number, createdAt: Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : 0 });
      }
    }
    let max = 0; for (const item of entries) if (item.number > max) max = item.number;
    let next = max + 1;
    if (raw && typeof raw === "object" && Number.isInteger(Number(raw.next)) && Number(raw.next) > next) next = Number(raw.next);
    if (next > MAX_SESSION_NUMBER + 1) next = MAX_SESSION_NUMBER + 1;
    if (next < 1) next = 1;
    return { version: 1, next, entries };
  }

  function rebuildMaps() {
    byId.clear(); byNumber.clear();
    for (const entry of state.entries) { byId.set(entry.sessionId, entry.number); byNumber.set(entry.number, entry.sessionId); }
  }

  function loadState() {
    if (loaded) return;
    loaded = true;
    if (existsSync(filePath)) {
      try {
        state = normalizeState(JSON.parse(readFileSync(filePath, "utf8")));
      } catch (error) {
        log.warn?.("[valera] Не удалось прочитать файл номеров сессий, начинаю с пустой карты: " + (error instanceof Error ? error.message : String(error)));
        state = emptyState();
      }
    } else state = emptyState();
    rebuildMaps();
  }

  // Миграция ошибки 1.2.0: служебные Mnemon-обзоры могли получить число, пока были пустыми.
  // Удаляем только не-пользовательские id; 01–06 не перенумеровываются. next пересчитывается по валидным.
  function pruneIneligibleEntries() {
    const kept = [];
    let removed = 0;
    for (const entry of state.entries) {
      if (isEligibleUserId(entry.sessionId)) kept.push(entry);
      else removed += 1;
    }
    if (removed === 0) return false;
    state.entries = kept;
    let max = 0;
    for (const entry of kept) if (entry.number > max) max = entry.number;
    state.next = Math.min(MAX_SESSION_NUMBER + 1, max + 1);
    rebuildMaps();
    saveState();
    log.info?.("[valera] Удалены номера служебных сессий: " + removed + "; next=" + state.next);
    return true;
  }

  function saveState() {
    let tmp = "";
    try {
      mkdirSync(dirname(filePath), { recursive: true });
      tmp = filePath + ".tmp-" + process.pid + "-" + Date.now() + "-" + Math.random().toString(36).slice(2);
      writeFileSync(tmp, JSON.stringify({ version: 1, next: state.next, entries: state.entries }, null, 2), "utf8");
      renameSync(tmp, filePath);
      tmp = "";
    } catch (error) {
      log.warn?.("[valera] Не удалось сохранить номера сессий: " + (error instanceof Error ? error.message : String(error)));
    } finally {
      if (tmp) { try { if (existsSync(tmp)) unlinkSync(tmp); } catch {} }
    }
  }

  function allocate(sessionId, createdAt) {
    const id = String(sessionId ?? "").trim();
    if (!id || !isEligibleUserId(id)) return null;
    if (byId.has(id)) return byId.get(id);
    if (state.next > MAX_SESSION_NUMBER) return null;
    const number = state.next;
    state.next = number + 1;
    state.entries.push({ sessionId: id, number, createdAt: Number.isFinite(Number(createdAt)) ? Number(createdAt) : now() });
    byId.set(id, number); byNumber.set(number, id);
    saveState();
    return number;
  }

  function readArchived(registry) {
    const set = new Set();
    try { for (const id of registry?.archivedSessionIds ?? []) set.add(String(id)); } catch {}
    return set;
  }

  function clearFallbackTimer(sessionId) {
    const handle = fallbackTimers.get(sessionId);
    if (handle === undefined) return;
    fallbackTimers.delete(sessionId);
    try { cancelSchedule(handle); } catch {}
  }

  function scheduleFallbackPrefix(session, sessionId, rawTitle, number) {
    clearFallbackTimer(sessionId);
    if (disposed) return;
    const handle = schedule(() => {
      fallbackTimers.delete(sessionId);
      if (disposed) return;
      try {
        const service = getSessionTitle();
        const snapshot = typeof service?.get === "function" ? service.get(session) : undefined;
        const currentRaw = snapshot?.title !== undefined ? snapshot.title : (titleCache.get(sessionId) ?? rawTitle);
        if (stripSessionPrefix(currentRaw) !== stripSessionPrefix(rawTitle)) return;
        if (snapshot?.source?.kind && snapshot.source.kind !== "fallback") return;
        const target = formatSessionTitle(number, currentRaw);
        if (target === currentRaw) return;
        if (typeof service?.rename === "function") {
          service.rename(session, target);
          titleCache.set(sessionId, target);
        }
      } catch (error) {
        log.warn?.("[valera] Не удалось добавить номер к резервному названию сессии: " + (error instanceof Error ? error.message : String(error)));
      }
    }, fallbackPrefixDelayMs);
    if (handle && typeof handle.unref === "function") handle.unref();
    fallbackTimers.set(sessionId, handle);
  }

  async function runInit() {
    loadState();
    pruneIneligibleEntries();
    if (disposed) return;
    let controller;
    try { controller = getController(); } catch {}
    if (!controller || typeof controller.list !== "function") return false;
    let items = [];
    try {
      const listed = await controller.list({}, timeoutSignal(5000));
      items = Array.isArray(listed?.items) ? listed.items : [];
    } catch (error) {
      log.warn?.("[valera] Не удалось получить список сессий для нумерации: " + (error instanceof Error ? error.message : String(error)));
    }
    let registry;
    try { registry = getRegistry(); } catch {}
    archivedIds.clear();
    for (const id of readArchived(registry)) archivedIds.add(id);
    const headerById = new Map();
    try {
      const workspaces = registry?.list?.() ?? [];
      for (const workspace of workspaces) {
        const headers = typeof workspace?.getSessionHeaders === "function" ? workspace.getSessionHeaders() : [];
        for (const header of Array.isArray(headers) ? headers : []) if (header?.id) headerById.set(String(header.id), header);
      }
    } catch (error) {
      log.warn?.("[valera] Не удалось прочитать заголовки сессий для нумерации: " + (error instanceof Error ? error.message : String(error)));
    }
    const activeById = new Map();
    const excludedSummaryIds = new Set();
    for (const summary of items) {
      if (!summary || typeof summary.sessionId !== "string") continue;
      if (!isEligibleUserId(summary.sessionId)) { excludedSummaryIds.add(summary.sessionId); continue; }
      if (summary.origin === "subagent" || summary.origin === "side") excludedSummaryIds.add(summary.sessionId);
      if (summary.origin === "subagent" || summary.origin === "side" || archivedIds.has(summary.sessionId)) continue;
      activeById.set(summary.sessionId, summary);
      const title = summaryTitle(summary);
      if (title !== null) titleCache.set(summary.sessionId, title);
    }
    // На случай, если list() не вернул часть пользовательских сессий, но они есть в рабочих областях.
    for (const [id, header] of headerById) {
      if (activeById.has(id) || archivedIds.has(id) || excludedSummaryIds.has(id) || !eligibleHeader(header, isEligibleUserId)) continue;
      activeById.set(id, { sessionId: id, updatedAt: Number(header.createdAt ?? 0), projections: undefined });
    }
    const unmapped = [...activeById.values()].filter((summary) => !byId.has(summary.sessionId));
    unmapped.sort((a, b) => {
      const ah = headerById.get(a.sessionId); const bh = headerById.get(b.sessionId);
      const at = Number(ah?.createdAt ?? a.createdAt ?? a.updatedAt ?? 0);
      const bt = Number(bh?.createdAt ?? b.createdAt ?? b.updatedAt ?? 0);
      return at - bt || String(a.sessionId).localeCompare(String(b.sessionId));
    });
    let changed = false;
    for (const summary of unmapped) {
      if (state.next > MAX_SESSION_NUMBER) break;
      const header = headerById.get(summary.sessionId);
      const number = state.next;
      state.next = number + 1;
      state.entries.push({ sessionId: summary.sessionId, number, createdAt: Number(header?.createdAt ?? summary.createdAt ?? summary.updatedAt ?? now()) });
      byId.set(summary.sessionId, number); byNumber.set(number, summary.sessionId);
      changed = true;
    }
    if (changed) saveState();

    // Проставляем префиксы уже существующим сессиям (идемпотентно: только если заголовок ещё без нужного префикса).
    const orderedActive = [...activeById.entries()].filter(([id]) => byId.has(id)).sort((a, b) => byId.get(a[0]) - byId.get(b[0]));
    for (const [id, summary] of orderedActive) {
      if (disposed) break;
      const number = byId.get(id);
      if (!number) continue;
      const title = titleCache.get(id) ?? summaryTitle(summary);
      if (!title) continue;
      const target = formatSessionTitle(number, title);
      if (target === title) { titleCache.set(id, title); continue; }
      try {
        if (typeof controller.rename === "function") await controller.rename({ sessionId: id, title: target });
        titleCache.set(id, target);
      } catch (error) {
        log.warn?.("[valera] Не удалось добавить номер к заголовку сессии " + id + ": " + (error instanceof Error ? error.message : String(error)));
      }
    }
    return true;
  }

  /** Запускает (однократно) загрузку карты, миграцию и префиксацию; безопасно вызывать многократно. */
  function ready() {
    if (!initPromise) {
      initPromise = runInit().then((ok) => {
        if (!ok) initPromise = null;
        return ok;
      }, (error) => {
        log.warn?.("[valera] Ошибка инициализации номеров сессий: " + (error instanceof Error ? error.message : String(error)));
        initPromise = null;
        return false;
      });
    }
    return initPromise;
  }

  async function handleSessionCreated(session) {
    if (!(await ready()) || disposed) return null;
    const sid = sessionIdOf(session);
    if (!sid || !isEligibleUserId(sid)) return null;
    const header = headerOf(session);
    if (!eligibleHeader(header, isEligibleUserId)) return null;
    if (archivedIds.has(sid)) return null;
    return allocate(sid, header.createdAt ?? now());
  }

  async function handleSessionEvent(session, event) {
    if (!event || event.type !== "session/title") return;
    if (!(await ready()) || disposed) return;
    const sid = sessionIdOf(session);
    if (!sid || !isEligibleUserId(sid)) return;
    const header = headerOf(session);
    let number = byId.get(sid);
    if (number === undefined) {
      if (!eligibleHeader(header, isEligibleUserId) || archivedIds.has(sid)) return;
      number = allocate(sid, header.createdAt ?? now());
      if (number === null) return;
    }
    const rawTitle = String(event.data?.title ?? "");
    if (rawTitle === "") return;
    titleCache.set(sid, rawTitle);
    const target = formatSessionTitle(number, rawTitle);
    if (target === rawTitle) { clearFallbackTimer(sid); return; }
    const sourceKind = event.data?.source?.kind ?? "fallback";
    if (sourceKind === "fallback") {
      // Не закрепляем fallback пользовательским rename: ждём provider-название,
      // а если провайдер не ответит — добавим префикс по таймауту.
      scheduleFallbackPrefix(session, sid, rawTitle, number);
      return;
    }
    clearFallbackTimer(sid);
    try {
      const service = getSessionTitle();
      if (typeof service?.rename === "function") {
        service.rename(session, target);
        titleCache.set(sid, target);
      }
    } catch (error) {
      log.warn?.("[valera] Не удалось добавить номер к заголовку сессии " + sid + ": " + (error instanceof Error ? error.message : String(error)));
    }
  }

  /** Текущие пронумерованные пользовательские сессии: номер, sessionId, название без префикса. */
  async function listAvailable() {
    if (!(await ready())) return [];
    const controller = getController();
    let items = [];
    try { const listed = await controller?.list?.({}, timeoutSignal(5000)); items = Array.isArray(listed?.items) ? listed.items : []; }
    catch (error) { log.warn?.("[valera] Не удалось получить список сессий для выбора: " + (error instanceof Error ? error.message : String(error))); }
    let registry; try { registry = getRegistry(); } catch {}
    const archived = readArchived(registry);
    const active = new Set();
    for (const summary of items) {
      if (!summary || typeof summary.sessionId !== "string") continue;
      if (!isEligibleUserId(summary.sessionId) || summary.origin === "subagent" || summary.origin === "side" || archived.has(summary.sessionId)) continue;
      active.add(summary.sessionId);
    }
    return state.entries
      .filter((entry) => isEligibleUserId(entry.sessionId) && byId.get(entry.sessionId) === entry.number && active.has(entry.sessionId))
      .sort((a, b) => a.number - b.number)
      .map((entry) => {
        const summary = items.find((item) => item.sessionId === entry.sessionId);
        const raw = summaryTitle(summary) ?? titleCache.get(entry.sessionId) ?? "";
        const title = stripSessionPrefix(raw).trim();
        return { number: entry.number, sessionId: entry.sessionId, title: title || "Без названия" };
      });
  }

  return {
    ready,
    init: ready,
    handleSessionCreated,
    handleSessionEvent,
    listAvailable,
    async ensureNumber(sessionId, createdAt) { if (!(await ready())) return null; return allocate(sessionId, createdAt); },
    getNumber(sessionId) { return byId.get(String(sessionId ?? "")) ?? null; },
    getTitle(sessionId) { return titleCache.get(String(sessionId ?? "")) ?? null; },
    dispose() {
      disposed = true;
      for (const [sid, handle] of fallbackTimers) { try { cancelSchedule(handle); } catch {} fallbackTimers.delete(sid); }
      initPromise = null;
    },
  };
}
