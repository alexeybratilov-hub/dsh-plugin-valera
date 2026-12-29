/**
 * Валера: номера пользовательских сессий DSH (01–99), постоянная карта
 * «номер ↔ sessionId», миграция существующих сессий и префикс к заголовку.
 * Модуль не импортирует рантайм DSH — сервисы передаются геттерами.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const MAX_SESSION_NUMBER = 99;
export const MAX_TITLE_LENGTH = 35;
const TITLE_SEPARATOR = " - ";
const ARCHIVE_PREFIX_RE = /^\d{2}\.\d{2}\.\d{4} - \d{2}:\d{2} - /u;
const NUMBER_PREFIX_RE = /^\d{2}\s*(?:·|-)\s*/u;

export function formatSessionNumber(number) {
  const n = Number(number);
  if (!Number.isInteger(n) || n < 1 || n > MAX_SESSION_NUMBER) throw new RangeError("Номер сессии должен быть целым числом от 1 до 99");
  return String(n).padStart(2, "0");
}

/** Снимает префикс архива «28.12.2026 - 12:54 - ». */
export function stripArchivePrefix(title) {
  return String(title ?? "").replace(ARCHIVE_PREFIX_RE, "").trim();
}

/**
 * Укорачивает название до maxLength символов (code points), по возможности
 * по границе слова, и добавляет многоточие. Итог никогда не длиннее лимита.
 */
export function shortenSessionTitle(title, maxLength = MAX_TITLE_LENGTH) {
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : MAX_TITLE_LENGTH;
  const text = String(title ?? "").replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  if (limit === 1) return "…";
  let head = chars.slice(0, limit - 1);
  const lastSpace = head.lastIndexOf(" ");
  if (lastSpace >= Math.max(1, Math.floor((limit - 1) * 0.4))) head = head.slice(0, lastSpace);
  let base = head.join("").replace(/[\s,.;:!?—–-]+$/u, "");
  // Не оставляем в конце обрезанного названия предлог/союз, который ни на что не указывает.
  for (let i = 0; i < 3; i += 1) {
    const trimmed = base.replace(/(?:^|\s)(?:и|а|но|или|в|во|на|для|с|со|по|о|об|от|до|из|к|ко|у|за|под|над|при|без|про|что|как|the|a|an|of|for|and|or|to|in|on|with)$/iu, "").trim();
    if (trimmed === "" || trimmed === base) break;
    base = trimmed.replace(/[\s,.;:!?—–-]+$/u, "");
  }
  if (base === "") base = chars.slice(0, limit - 1).join("");
  return base + "…";
}

/** Снимает наш префикс «01 - » / старый «01 · » (в том числе повторный) и префикс архива. */
export function stripSessionPrefix(title) {
  let text = stripArchivePrefix(String(title ?? "").replace(/\s+/g, " ").trim());
  for (let i = 0; i < 4; i += 1) {
    const next = text.replace(NUMBER_PREFIX_RE, "");
    if (next === text) break;
    text = next.trim();
  }
  return text;
}

export function formatSessionTitle(number, title) {
  const base = shortenSessionTitle(stripSessionPrefix(title)) || "Сессия";
  return formatSessionNumber(number) + TITLE_SEPARATOR + base;
}

/** Локальная дата и время архивации: «28.12.2026 - 12:54». */
export function formatArchiveTimestamp(timestamp) {
  const date = new Date(Number.isFinite(Number(timestamp)) ? Number(timestamp) : Date.now());
  const pad = (value) => String(value).padStart(2, "0");
  return pad(date.getDate()) + "." + pad(date.getMonth() + 1) + "." + date.getFullYear()
    + " - " + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

/** Заголовок архивной сессии: «28.12.2026 - 12:54 - 21 - Обработка изображений». */
export function formatArchivedTitle(timestamp, title) {
  const prefix = formatArchiveTimestamp(timestamp);
  let base = stripArchivePrefix(String(title ?? "").replace(/\s+/g, " ").trim());
  const legacyNumber = base.match(/^(\d{2})\s*·\s*(.*)$/u);
  if (legacyNumber) base = legacyNumber[1] + TITLE_SEPARATOR + legacyNumber[2];
  if (base.startsWith(prefix + TITLE_SEPARATOR)) return base;
  return prefix + TITLE_SEPARATOR + (base || "Сессия");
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

  function emptyState() { return { version: 2, entries: [], archived: [] }; }

  function normalizeArchivedRecord(item, seenArchivedIds) {
    if (!item || typeof item !== "object") return null;
    const sessionId = String(item.sessionId ?? "").trim();
    if (!sessionId || seenArchivedIds.has(sessionId)) return null;
    const number = Number(item.number);
    const archivedAtRaw = Number(item.archivedAt);
    seenArchivedIds.add(sessionId);
    return {
      sessionId,
      number: Number.isInteger(number) && number >= 1 && number <= MAX_SESSION_NUMBER ? number : null,
      archivedAt: Number.isFinite(archivedAtRaw) && archivedAtRaw > 0 ? archivedAtRaw : null,
      titleApplied: item.titleApplied !== false,
    };
  }

  function normalizeState(raw) {
    const entries = [];
    const archived = [];
    const seenIds = new Set();
    const seenNumbers = new Set();
    const seenArchivedIds = new Set();
    if (raw && typeof raw === "object" && Array.isArray(raw.entries)) {
      for (const item of raw.entries) {
        if (!item || typeof item !== "object") continue;
        const sessionId = String(item.sessionId ?? "").trim();
        const number = Number(item.number);
        if (!sessionId || !Number.isInteger(number) || number < 1 || number > MAX_SESSION_NUMBER) continue;
        if (item.archivedAt !== undefined && item.archivedAt !== null) {
          const record = normalizeArchivedRecord({ ...item, titleApplied: item.titleApplied !== false }, seenArchivedIds);
          if (record) archived.push(record);
          continue;
        }
        if (seenIds.has(sessionId) || seenNumbers.has(number)) continue;
        seenIds.add(sessionId); seenNumbers.add(number);
        entries.push({ sessionId, number, createdAt: Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : 0 });
      }
    }
    if (raw && typeof raw === "object" && Array.isArray(raw.archived)) {
      for (const item of raw.archived) {
        const record = normalizeArchivedRecord(item, seenArchivedIds);
        if (!record) continue;
        // Если запись одновременно активна (редкий случай ручной правки), активная запись важнее.
        if (seenIds.has(record.sessionId)) continue;
        archived.push(record);
      }
    }
    return { version: 2, entries, archived };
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
  // Удаляем только не-пользовательские id; номера остальных не перенумеровываются.
  function pruneIneligibleEntries() {
    const keptEntries = [];
    const keptArchived = [];
    let removed = 0;
    for (const entry of state.entries) {
      if (isEligibleUserId(entry.sessionId)) keptEntries.push(entry);
      else removed += 1;
    }
    for (const entry of state.archived) {
      if (isEligibleUserId(entry.sessionId)) keptArchived.push(entry);
      else removed += 1;
    }
    if (removed === 0) return false;
    state.entries = keptEntries;
    state.archived = keptArchived;
    rebuildMaps();
    saveState();
    log.info?.("[valera] Удалены номера служебных сессий: " + removed);
    return true;
  }

  function saveState() {
    let tmp = "";
    try {
      mkdirSync(dirname(filePath), { recursive: true });
      tmp = filePath + ".tmp-" + process.pid + "-" + Date.now() + "-" + Math.random().toString(36).slice(2);
      writeFileSync(tmp, JSON.stringify({ version: 2, entries: state.entries, archived: state.archived }, null, 2), "utf8");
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
    if (archivedIds.has(id)) return null;
    let number = null;
    for (let candidate = 1; candidate <= MAX_SESSION_NUMBER; candidate += 1) {
      if (!byNumber.has(candidate)) { number = candidate; break; }
    }
    if (number === null) return null;
    state.entries.push({ sessionId: id, number, createdAt: Number.isFinite(Number(createdAt)) ? Number(createdAt) : now() });
    byId.set(id, number); byNumber.set(number, id);
    saveState();
    return number;
  }

  function detachEntry(sessionId) {
    const index = state.entries.findIndex((entry) => entry.sessionId === sessionId);
    if (index < 0) return null;
    const [entry] = state.entries.splice(index, 1);
    if (byId.get(sessionId) === entry.number) byId.delete(sessionId);
    if (byNumber.get(entry.number) === sessionId) byNumber.delete(entry.number);
    return entry;
  }

  function rememberArchived(record) {
    const index = state.archived.findIndex((entry) => entry.sessionId === record.sessionId);
    if (index >= 0) state.archived[index] = { ...state.archived[index], ...record };
    else state.archived.push(record);
  }

  function forgetArchived(sessionId) {
    const index = state.archived.findIndex((entry) => entry.sessionId === sessionId);
    if (index < 0) return null;
    return state.archived.splice(index, 1)[0] ?? null;
  }

  async function fetchCurrentTitle(sessionId) {
    const cached = titleCache.get(sessionId);
    if (cached) return cached;
    try {
      const controller = getController();
      if (typeof controller?.list === "function") {
        const listed = await controller.list({}, timeoutSignal(5000));
        const items = Array.isArray(listed?.items) ? listed.items : [];
        const summary = items.find((item) => item?.sessionId === sessionId);
        const title = summaryTitle(summary);
        if (title !== null) { titleCache.set(sessionId, title); return title; }
      }
    } catch (error) {
      log.warn?.("[valera] Не удалось прочитать заголовок сессии " + sessionId + ": " + (error instanceof Error ? error.message : String(error)));
    }
    return null;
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
    const summaryTitleById = new Map();
    for (const summary of items) {
      if (!summary || typeof summary.sessionId !== "string") continue;
      const title = summaryTitle(summary);
      if (title !== null) summaryTitleById.set(summary.sessionId, title);
    }
    // Миграция v1: архивные сессии больше не занимают номера. Дату архивации
    // задним числом не придумываем — старые архивные заголовки не переименовываем.
    let stateChanged = false;
    for (const entry of [...state.entries]) {
      if (!archivedIds.has(entry.sessionId)) continue;
      const detached = detachEntry(entry.sessionId);
      if (!detached) continue;
      if (!state.archived.some((item) => item.sessionId === detached.sessionId)) {
        state.archived.push({ sessionId: detached.sessionId, number: detached.number, archivedAt: null, titleApplied: true });
      }
      stateChanged = true;
    }
    if (stateChanged) saveState();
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
    for (const summary of unmapped) {
      const header = headerById.get(summary.sessionId);
      if (allocate(summary.sessionId, Number(header?.createdAt ?? summary.createdAt ?? summary.updatedAt ?? now())) === null) break;
    }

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

    // Доводим архивные заголовки, если прошлый rename не успел (например, DSH закрыли сразу после архивации).
    let archivedChanged = false;
    for (const record of state.archived) {
      if (disposed) break;
      if (record.titleApplied || !record.archivedAt || !archivedIds.has(record.sessionId)) continue;
      const title = summaryTitleById.get(record.sessionId) ?? titleCache.get(record.sessionId);
      if (!title) continue;
      const target = formatArchivedTitle(record.archivedAt, title);
      if (target === title) { record.titleApplied = true; archivedChanged = true; continue; }
      try {
        if (typeof controller.rename === "function") await controller.rename({ sessionId: record.sessionId, title: target });
        titleCache.set(record.sessionId, target);
        record.titleApplied = true;
        archivedChanged = true;
      } catch (error) {
        log.warn?.("[valera] Не удалось проставить дату архива в заголовке сессии " + record.sessionId + ": " + (error instanceof Error ? error.message : String(error)));
      }
    }
    if (archivedChanged) saveState();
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

  /**
   * Архивирование: заголовок получает локальные дату и время архивации,
   * например «28.12.2026 - 12:54 - 21 - Обработка изображений», а номер
   * освобождается для следующих сессий.
   */
  async function handleSessionArchived(sessionId) {
    if (!(await ready()) || disposed) return null;
    const sid = String(sessionId ?? "").trim();
    if (!sid || !isEligibleUserId(sid)) return null;
    archivedIds.add(sid);
    clearFallbackTimer(sid);
    const existing = state.archived.find((item) => item.sessionId === sid);
    const entry = detachEntry(sid);
    const archivedAt = now();
    const number = entry?.number ?? existing?.number ?? null;
    const rawTitle = await fetchCurrentTitle(sid);
    const target = rawTitle ? formatArchivedTitle(archivedAt, rawTitle) : null;
    let titleApplied = target !== null && target === rawTitle;
    rememberArchived({ sessionId: sid, number, archivedAt, titleApplied });
    saveState();
    if (target !== null && !titleApplied) {
      try {
        const controller = getController();
        if (typeof controller?.rename === "function") {
          await controller.rename({ sessionId: sid, title: target });
          titleCache.set(sid, target);
          const record = state.archived.find((item) => item.sessionId === sid);
          if (record) { record.titleApplied = true; saveState(); }
          titleApplied = true;
        }
      } catch (error) {
        log.warn?.("[valera] Не удалось добавить дату архива в заголовок сессии " + sid + ": " + (error instanceof Error ? error.message : String(error)));
      }
    } else if (target !== null) {
      titleCache.set(sid, target);
    }
    return { sessionId: sid, number, archivedAt, title: target, titleApplied };
  }

  /** Разархивирование: снимаем дату архива и выдаём свободный номер заново. */
  async function handleSessionUnarchived(sessionId) {
    if (!(await ready()) || disposed) return null;
    const sid = String(sessionId ?? "").trim();
    if (!sid || !isEligibleUserId(sid)) return null;
    archivedIds.delete(sid);
    const record = forgetArchived(sid);
    const rawTitle = await fetchCurrentTitle(sid);
    let number = byId.get(sid);
    if (number === undefined) {
      number = allocate(sid, Number.isFinite(Number(record?.archivedAt)) ? Number(record.archivedAt) : now());
      if (number === null) { saveState(); return null; }
    }
    if (rawTitle) {
      const target = formatSessionTitle(number, rawTitle);
      if (target !== rawTitle) {
        try {
          const controller = getController();
          if (typeof controller?.rename === "function") {
            await controller.rename({ sessionId: sid, title: target });
            titleCache.set(sid, target);
          }
        } catch (error) {
          log.warn?.("[valera] Не удалось вернуть номер в заголовок сессии " + sid + ": " + (error instanceof Error ? error.message : String(error)));
        }
      } else {
        titleCache.set(sid, target);
      }
    }
    saveState();
    return { sessionId: sid, number };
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
    handleSessionArchived,
    handleSessionUnarchived,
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
