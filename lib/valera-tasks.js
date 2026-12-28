/**
 * Валера: маршрутизация реальных задач в DSH и классификация намерения.
 *
 * Модуль не импортирует рантайм DSH: сервисы передаются через геттеры, поэтому
 * его логика детерминированно проверяется обычными Node-тестами. Задача
 * создаётся через штатный SessionController (create + prompt с обычным
 * пользовательским сообщением), а события session/event обновляют её статус.
 */
import { randomUUID } from "node:crypto";
import { formatSessionTitle, parseSessionNumberValue } from "./valera-session-numbers.js";

export const TASK_STATUS_TEXT = Object.freeze({
  created: "Создана",
  planning: "Планирует",
  waiting_answer: "Ждёт ответа на вопрос",
  waiting_plan: "Ждёт утверждения плана",
  working: "Выполняет",
  done: "Готово",
  error: "Ошибка",
});

export const INTENT_CLASSIFIER_SYSTEM = [
  "Ты — быстрый классификатор намерения для голосового пульта DSH.",
  "Определи, требует ли сообщение пользователя ВАЛЕРЕ выполнить реальное действие в DSH или это обычная беседа с ней.",
  "task — просьба или поручение что-то изменить, создать, записать, найти, запустить, проверить, исправить, открыть, посчитать, настроить, отправить или сделать на компьютере; просьбы управлять ПК, файлами, проектом, терминалом, браузером.",
  "chat — приветствие, вопрос о самочувствии или возможностях Валеры, шутка, поддержка, рассказ или стих, объяснение или совет без просьбы изменить окружение.",
  "Сомневаешься между обычным ответом и реальным действием — выбирай chat.",
  "Ответь строго одним словом: task или chat. Без пояснений и знаков.",
].join("\n");

const PLAN_TOOLS = new Set(["exit_plan_mode", "plan_confirm"]);

const STRONG_ACTION_RE = /^(?:пожалуйста[, ]+)?(?:дай(?:те)?\s+(?:мне\s+)?(?:задание|поручение|задачу)|создай(?:те)?|сделай(?:те)?|исправ(?:ь|ьте)|почин(?:и|ите)|измени(?:те)?|обнови(?:те)?|запусти(?:те)?|перезапусти(?:те)?|останови(?:те)?|отмени(?:те)?|открой(?:те)?|закрой(?:те)?|провер(?:ь|ьте)|посмотри(?:те)?|глянь(?:те)?|найд(?:и|ите)|удал(?:и|ите)|переименуй(?:те)?|скопируй(?:те)?|перемест(?:и|ите)|перенес(?:и|ите)|сохран(?:и|ите)|установ(?:и|ите)|скачай(?:те)?|подключ(?:и|ите)|настрой(?:те)?|выполн(?:и|ите)|закоммить(?:те)?|запуш(?:ь|ьте)|протестируй(?:те)?|сгенерируй(?:те)?|сформируй(?:те)?|отправ(?:ь|ьте)|заполн(?:и|ите)|посчитай(?:те)?|реши(?:те)?|переведи(?:те)?|прочитай(?:те)?|изучи(?:те)?|разберись(?:те)?|сверстай(?:те)?|убер(?:и|ите)|постав(?:ь|ьте)|включ(?:и|ите)|выключ(?:и|ите)|нажм(?:и|ите)|кликн(?:и|ите)|перейд(?:и|ите)|введ(?:и|ите)|набер(?:и|ите)|управляй(?:те)?|покаж(?:и|ите)|запиш(?:и|ите)|отметь(?:те)?|сравни(?:те)?|проанализируй(?:те)?)(?=$|[\s,.!?;:])/;
// Не превращать в задачу вопрос/отрицание про продолжение («не будем продолжать», «можно продолжить…?»).
const CONTINUE_REJECT_RE = /\?|(?:^|\s)(?:не|нельзя)(?:\s+[^\s]+){0,2}\s+продолж(?:ать|айте|ай|и|ить|аем|у|ем|им)(?=$|\s)|^(?:можно|нельзя|стоит|следует)(?=$|\s)/u;
const AMBIGUOUS_ACTION_RE = /^(?:пожалуйста[, ]+)?(?:напиш(?:и|ите)|можешь|можете|не мог бы|не могли бы|прошу|помоги(?:те)?|давай(?:те)?|хочу,?\s*чтобы|мне нужно|мне надо|нам нужно|нам надо|нужно|надо)(?=$|[\s,.!?;:])/;
const EXPLAIN_START_RE = /^(?:расскажи(?:те)?|объясни(?:те)?|подскажи(?:те)?|поясни(?:те)?)(?=$|[\s,.!?;:])/;
const QUESTION_START_RE = /^(?:что|кто|как|почему|зачем|где|когда|какой|какая|какое|какие|сколько|можно ли|стоит ли|верно ли|правда ли)(?=$|[\s,.!?;:])/;
const CHAT_PATTERN_RE = /^(?:привет|здравствуй(?:те)?|хай|доброе утро|добрый день|добрый вечер|как дела|как ты|как настроение|что делаешь|кто ты|как тебя зовут|что ты умеешь|что ты можешь|спасибо|благодарю|пока|до свидания|расскажи (?:о себе|анекдот|шутку|сказку|стих|историю)|пошути|рассмеши|поддержи меня|ты (?:меня )?слышишь)(?=$|[\s,.!?;:])/;
const CREATIVE_START_RE = /^(?:напиш(?:и|ите)|сочини(?:те)?|придумай(?:те)?|опиши(?:те)?)(?=$|[\s,.!?;:])/;
const WORK_NOUN_RE = /(?:файл|папк|каталог|проект|репозитор|код(?=$|[^а-яё])|скрипт|программ|приложени|терминал|консол|команд|тест|сборк|сервер|сайт|страниц|документ|таблиц|презентац|архив|zip(?=$|[^a-z])|word(?=$|[^a-z])|excel(?=$|[^a-z])|docx?(?=$|[^a-z])|xlsx?(?=$|[^a-z])|pdf(?=$|[^a-z])|заметк|письм|почт|календар|браузер|компьютер|пк(?=$|[^а-яё])|рабоч(?:ий|ем) стол|окн[оа]?(?=$|[^а-яё])|кнопк|процесс|служб|порт(?=$|[^а-яё])|маршрут|api(?=$|[^a-z])|баз[аыу] |бд |sql |лог|настройк|конфиг|интернет|курс(?=$|[^а-яё])|цен[аыу] ?)/i;
const PC_ACTION_RE = /(?:компьютер|пк(?=$|[^а-яё])|рабоч(?:ий|ем) стол|калькулятор|проводник|браузер|курсор|мышь|экран|скриншот|нажми|кликни|перейди|переключи)/i;

/**
 * Преобразует уже проверенное вложение из тела POST /chat в PromptContentPart
 * для SessionController.prompt. Возвращает пустой массив, если вложения нет.
 * @param {unknown} body разобранное JSON-тело запроса.
 * @returns {object[]} части изображения (base64 + mediaType) для prompt.
 */
export function promptAttachmentsFromBody(body) {
  const raw = body && typeof body === "object" && body.attachment && typeof body.attachment === "object" && !Array.isArray(body.attachment) ? body.attachment : null;
  if (!raw || typeof raw.mediaType !== "string" || typeof raw.data !== "string") return [];
  const name = typeof raw.name === "string" && raw.name.trim() !== "" ? raw.name.trim() : void 0;
  return [{ type: "image", mediaType: raw.mediaType, data: raw.data, ...(name ? { name } : {}) }];
}

export class ValeraTaskError extends Error {
  constructor(message, code = "task-error", options) {
    super(message, options);
    this.name = "ValeraTaskError";
    this.code = code;
  }
}

function normalizeCommandText(input) {
  let text = String(input ?? "").toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
  text = text.replace(/^валера(?:[,!:]|\s)+/u, "");
  return text.trim();
}

/**
 * Быстрая эвристика. Уверенные явные действия сразу становятся task, явная
 * беседа — chat; всё спорное помечается unsure и уходит лёгкому классификатору.
 * @param {string} input текст пользователя.
 * @returns {{kind:'task'|'chat'|'unsure', score:number, reason:string}} решение и признаки.
 */
export function classifyIntentHeuristic(input) {
  const text = normalizeCommandText(input);
  if (!text) return { kind: "unsure", score: 0, reason: "empty" };
  const hasWork = WORK_NOUN_RE.test(text);
  const hasPc = PC_ACTION_RE.test(text);
  const chatLike = CHAT_PATTERN_RE.test(text);
  const explainLike = EXPLAIN_START_RE.test(text);
  const questionLike = QUESTION_START_RE.test(text);
  const strongAction = STRONG_ACTION_RE.test(text);
  const ambiguousAction = AMBIGUOUS_ACTION_RE.test(text);

  if (strongAction) return { kind: "task", score: 4, reason: "direct-action" };
  if (chatLike) return { kind: "chat", score: -4, reason: "chat-pattern" };
  if (explainLike) {
    if (hasWork || hasPc) return { kind: "unsure", score: 2, reason: "explain-work" };
    return { kind: "chat", score: -3, reason: "explain-chat" };
  }
  if (questionLike) {
    if (hasWork || hasPc) return { kind: "unsure", score: 2, reason: "question-work" };
    return { kind: "chat", score: -3, reason: "question-chat" };
  }
  if (/^(?:что такое|кто такой|кто такая|кто такие)\b/.test(text)) {
    return hasWork ? { kind: "unsure", score: 2, reason: "definition-work" } : { kind: "chat", score: -3, reason: "definition-chat" };
  }
  // «продолжив шестой сессии», «продолжить исследование в шестом чате»: только при распознанном номере,
  // иначе обычный разговор/вопрос не должен превращаться в задачу.
  if (!CONTINUE_REJECT_RE.test(text) && /(?:^|\s)продолж(?:ать|ить|и|ите|айте|ив|ай|у|ем|им)(?=$|\s)/u.test(text) && findSessionNumberInText(text) !== null) {
    return { kind: "task", score: 4, reason: "continue-session" };
  }
  if (ambiguousAction) {
    if (hasWork || hasPc) return { kind: "task", score: 4, reason: "request-with-work" };
    if (CREATIVE_START_RE.test(text)) return { kind: "chat", score: -2, reason: "creative-writing" };
    return { kind: "unsure", score: 1, reason: "ambiguous-request" };
  }
  if (hasWork || hasPc) return { kind: "unsure", score: 2, reason: "work-without-request" };
  return { kind: "unsure", score: 0, reason: "no-clear-intent" };
}

/**
 * Разбирает короткий ответ классификатора. Возвращает null, если вердикт
 * неоднозначен — тогда вызывающий использует безопасный эвристический откат.
 * @param {unknown} raw ответ модели.
 * @returns {'task'|'chat'|null} распознанный вердикт.
 */
export function parseIntentVerdict(raw) {
  let text = String(raw ?? "").toLowerCase().replace(/[\`"'*_]/g, "").trim();
  text = text.replace(/[.!?,;:]+$/g, "").trim();
  if (text === "task" || text === "chat") return text;
  const labelled = text.match(/(?:ответ|вердикт|итог|класс|kind|intent|classification)\s*[:=\-]?\s*(task|chat)\b/);
  if (labelled) return labelled[1];
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= 2) {
    if (words.includes("task")) return "task";
    if (words.includes("chat")) return "chat";
  }
  const hasTask = /\btask\b/.test(text);
  const hasChat = /\bchat\b/.test(text);
  if (hasTask !== hasChat) return hasTask ? "task" : "chat";
  return null;
}

/**
 * Классифицирует намерение: уверенная эвристика не тратит вызов модели,
 * спорные формулировки уточняются лёгким запросом, при сбое — безопасный chat.
 * @param {string} text сообщение пользователя.
 * @param {{askModel?: (text:string, meta:object)=>Promise<unknown>|unknown, heuristic?: object, log?: {warn?: Function}}} opts зависимости.
 * @returns {Promise<{kind:'task'|'chat', source:'heuristic'|'model'|'fallback', reason:string}>} итог.
 */
export async function classifyIntentWithModel(text, opts = {}) {
  const heuristic = opts.heuristic ?? classifyIntentHeuristic(text);
  if (heuristic.kind === "task" || heuristic.kind === "chat") {
    return { kind: heuristic.kind, source: "heuristic", reason: heuristic.reason };
  }
  if (typeof opts.askModel === "function") {
    try {
      const raw = await opts.askModel(text, { system: INTENT_CLASSIFIER_SYSTEM, heuristic });
      const kind = parseIntentVerdict(raw);
      if (kind) return { kind, source: "model", reason: "model-verdict" };
      opts.log?.warn?.("[valera] Классификатор намерения вернул неясный ответ: " + String(raw).slice(0, 120));
    } catch (error) {
      opts.log?.warn?.("[valera] Классификатор намерения недоступен: " + errorMessageOf(error));
    }
  }
  return { kind: heuristic.score >= 4 ? "task" : "chat", source: "fallback", reason: heuristic.reason || "fallback" };
}

function errorMessageOf(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.message || String(value);
  if (typeof value === "object") {
    if (typeof value.message === "string" && value.message) return value.message;
    if (value.error !== undefined) {
      const nested = errorMessageOf(value.error);
      if (nested) return nested;
    }
    if (typeof value.code === "string") return value.code;
    try {
      const json = JSON.stringify(value);
      if (json && json !== "{}") return json.slice(0, 800);
    } catch {}
  }
  return String(value);
}

function taskTitleOf(text) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length <= 72 ? clean : chars.slice(0, 71).join("") + "…";
}

function workspaceKey(workspace) {
  if (!workspace) return "";
  return String(workspace.workspaceId ?? workspace.id ?? "").trim();
}

function samePath(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = left.trim().replace(/[\\/]+$/g, "").replace(/\//g, "\\").toLowerCase();
  const b = right.trim().replace(/[\\/]+$/g, "").replace(/\//g, "\\").toLowerCase();
  return a !== "" && a === b;
}

/**
 * DSH 0.4 stores a workspace's directories in its default environment instead
 * of on Workspace.path. Keep the old field as a fallback for host stubs.
 */
function workspaceDirectory(registry, workspace) {
  if (!workspace) return "";
  const environments = registry && typeof registry === "object" ? registry.environments : undefined;
  const environmentId = workspace.defaultEnvironmentId;
  try {
    if (typeof environmentId === "string" && environmentId !== "" && environments && typeof environments.mainDirectory === "function") {
      const directory = environments.mainDirectory(environmentId);
      if (typeof directory === "string") return directory;
    }
  } catch {}
  return typeof workspace.path === "string" ? workspace.path : "";
}

function lastAssistantTextFromEvent(event) {
  const content = event?.data?.message?.content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (block?.type === "text" && typeof block.text === "string" && block.text.trim() !== "") parts.push(block.text.trim());
  }
  return parts.join("\n").trim();
}

function resultTextOf(event) {
  const data = event?.data;
  let content = data?.content;
  if (!Array.isArray(content)) content = data?.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

function planVerdictFromText(text) {
  if (!text) return null;
  if (/\bPlan approved\b/i.test(text)) return true;
  if (/\bnot approved\b|\bdid not approve\b|\bNOT approved\b|\bnot approve\b|Keep planning/i.test(text)) return false;
  return null;
}

function isPlanApprovedEvent(event) {
  const text = resultTextOf(event);
  const verdict = planVerdictFromText(text);
  if (verdict !== null) return verdict;
  // exit_plan_mode в PTC-режиме возвращает значение的工具 отдельным полем value.
  const value = event?.data?.value;
  if (value && typeof value === "object" && typeof value.approved === "boolean") return value.approved;
  return false;
}

function normalizeNumberText(value) {
  return String(value ?? "").toLowerCase().replace(/ё/g, "е").replace(/[.,!?;:()"'«»]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Разбирает короткий ответ на уточнение «новая сессия или номер».
 * @param {unknown} raw текст ответа пользователя.
 * @returns {{kind:"new"}|{kind:"session", number:number}|{kind:"cancel"}|null} выбор или null.
 */
export function parseClarificationAnswer(raw) {
  let text = normalizeNumberText(raw);
  text = text.replace(/^валера(?:\s+|[,!?:;]+\s*)/u, "").trim();
  if (!text) return null;
  if (/^(?:отмена|отмени|отменить|стоп|назад|ничего|не\s+надо|cancel)(?=$|\s|[,.!?;:])/u.test(text)) return { kind: "cancel" };
  if (/^(?:(?:создай|создайте|создать|открой|откройте|открыть|выбери|выберите|выбрать|давай|давайте|начни|начните|начинай|делай)\s+)?(?:нов(?:ую|ая|ый|ое|ой)(?:\s+сессию)?|новая\s+сессия)(?:\s+пожалуйста)?$/u.test(text)) return { kind: "new" };
  let rest = text.replace(/^в(?:о)?\s+/u, "").trim();
  const words = rest.split(/\s+/).filter((word) => !["в", "во", "пожалуйста", "это", "номер", "сессия", "сессии", "сессию", "сеанс", "сеансе", "сеанса", "сеансу", "продолжи", "продолжить", "работай", "работать", "открой", "открыть", "выбери", "выбрать", "возьми", "возьмите"].includes(word));
  rest = words.join(" ");
  const number = parseSessionNumberValue(rest);
  if (number !== null) return { kind: "session", number };
  const embedded = findSessionNumberInText(raw);
  if (embedded !== null) return { kind: "session", number: embedded };
  return null;
}

/**
 * Ищет явный номер сессии в просьбе-действии: «в 3 сессии», «в третьей сессии»,
 * «сессия №5», «сессия номер 5». Числа рядом с «файла/раза» без слова сессия/сеанс не считаются.
 * @param {unknown} raw текст запроса.
 * @returns {number|null} номер 1–99 или null.
 */
export function findSessionNumberInText(raw) {
  const text = normalizeNumberText(raw);
  const tokens = text.split(/\s+/).filter(Boolean);
  const parseFollowing = (start) => {
    for (let len = 3; len >= 1; len -= 1) {
      const n = parseSessionNumberValue(tokens.slice(start, start + len).join(" "));
      if (n !== null) return n;
    }
    return null;
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const isSessionWord = /^(?:сесси|сеанс)/u.test(token);
    // «шестой чат» — разговорный синоним сессии; строгие контексты ниже, чтобы не путать с «чате 3 сообщения».
    const isChatWord = /^(?:чат|чате|чату|чатом|чатик(?:а|е|у|ом)?)$/u.test(token);
    if (!isSessionWord && !isChatWord) continue;
    // Слева: «3 сессии», «третьей сессии», «двадцать первой сессии», «в шестом чате».
    for (let len = 3; len >= 1; len -= 1) {
      if (i - len < 0) continue;
      const n = parseSessionNumberValue(tokens.slice(i - len, i).join(" "));
      if (n !== null) return n;
    }
    const after = tokens[i + 1] ?? "";
    if (isChatWord) {
      // Справа для «чат»: только «чат №5», «чат номер 5» или число в самом конце («в чате 6»).
      if (after.startsWith("№")) {
        const n = parseSessionNumberValue(after);
        if (n !== null) return n;
      }
      if (after === "номер" || after === "номером" || after === "№") {
        const n = parseFollowing(i + 2);
        if (n !== null) return n;
      }
      if (i + 2 === tokens.length) {
        const n = parseSessionNumberValue(after);
        if (n !== null) return n;
      }
      continue;
    }
    // Справа: «сессия 3», «сессия двадцать первой», «сессия №5».
    for (let len = 3; len >= 1; len -= 1) {
      const n = parseSessionNumberValue(tokens.slice(i + 1, i + 1 + len).join(" "));
      if (n !== null) return n;
    }
    if (after === "номер" || after === "номером" || after === "№" || after.startsWith("№")) {
      const viaNum = parseFollowing(i + 2);
      if (viaNum !== null) return viaNum;
    }
    // «под номером 5» / «с номером 5»: союз/предлог допустим только вместе со словом «номер».
    if ((after === "под" || after === "с") && (tokens[i + 2] === "номер" || tokens[i + 2] === "номером")) {
      const viaNum = parseFollowing(i + 3);
      if (viaNum !== null) return viaNum;
    }
  }
  return null;
}

/** Явно ли пользователь просит создать новую сессию (без вопроса «новую или существующую?»). */
export function isExplicitNewSessionRequest(raw) {
  const text = normalizeNumberText(raw);
  return /(?:^|\s)(?:созда(?:й|йте|ть)|открой(?:те)?|начни(?:те)?|запусти(?:те)?|давай(?:те)?)\s+(?:мне\s+)?нов(?:ую|ая|ый|ое|ой)?\s+сесси/iu.test(text)
    || /(?:^|\s)в\s+нов(?:ой|ую)\s+сесси/iu.test(text)
    || /^новая\s+сессия(?:\s|$)/u.test(text);
}

/** Похоже ли сообщение на нетерпеливое «запускай/давай» без выбора сессии. */
export function isPendingResumeRequest(raw) {
  const text = normalizeNumberText(raw);
  if (!text) return false;
  // Отмена/запрет важнее слов «я же сказал» и не должны трактоваться как «продолжай».
  if (/^(?:отмена|отмени|отменить|стоп|назад|хватит|прекрати|перестань|не\s+надо|не\s+запускай|не\s+запускайте|не\s+выполняй|не\s+начинай|не\s+продолжай|не\s+продолжайте)(?=$|\s)/u.test(text)) return false;
  if (/(?:то что я тебе|как я сказал|как я тебе сказал|что я просил|что я тебе сказал|уже сказал|я же сказал|я тебе сказал)/u.test(text)) {
    return !/(?:не\s+запускай|не\s+надо|не\s+выполняй|не\s+начинай|не\s+продолжай|отмен)/u.test(text);
  }
  // Одно только короткое «запускай / давай уже / поехали» без содержательного нового поручения.
  const nudgeWords = new Set(["запускай", "запускайте", "запусти", "запустите", "выполняй", "выполняйте", "выполни", "стартуй", "начинай", "начинайте", "продолжай", "продолжайте", "поехали", "жми", "давай", "давайте", "уже", "же", "ну", "быстрее", "вперёд", "вперед"]);
  const words = text.split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 4 && words.every((word) => nudgeWords.has(word));
}

/** Короткая инструкция для спорного chat-ответа: не обещать запуск без реальной задачи. */
export const CHAT_ACTION_HONESTY_GUARD = "Сейчас ты отвечаешь в режиме обычной беседы, а не в режиме задачи. Не утверждай, что ты запустила, начала, выполнила или передала поручение, если система не сообщила об успешном запуске задачи. Если пользователь просит действие, честно скажи, что задача пока не запущена, и предложи повторить просьбу как задачу.";

/** Нужен ли chat-ответу предохранитель от ложного «уже запускаю». */
export function shouldGuardChatReply(verdict) {
  return Boolean(verdict && verdict.kind === "chat" && verdict.source !== "heuristic");
}

/**
 * Временное хранилище ожидающих уточнений по питомцу (только память хоста).
 * @param {{ttlMs?:number, now?:()=>number, makeId?:()=>string}} opts параметры.
 * @returns {object} store с put/get/clear/dispose.
 */
export function createValeraClarificationStore(opts = {}) {
  const ttlMs = Number.isFinite(opts.ttlMs) && opts.ttlMs > 0 ? opts.ttlMs : 10 * 60 * 1000;
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const makeId = typeof opts.makeId === "function" ? opts.makeId : () => randomUUID();
  const pending = new Map();
  function keyOf(petId) { return String(petId ?? ""); }
  function get(petId) {
    const key = keyOf(petId);
    const entry = pending.get(key);
    if (!entry) return null;
    if (now() >= entry.expiresAt) { pending.delete(key); return null; }
    return entry;
  }
  return {
    put(petId, draft) {
      const key = keyOf(petId);
      const stamp = now();
      const entry = {
        id: String(makeId()),
        petId: key,
        text: String(draft?.text ?? ""),
        attachments: Array.isArray(draft?.attachments) ? draft.attachments : [],
        workspaceId: typeof draft?.workspaceId === "string" ? draft.workspaceId : "",
        createdAt: stamp,
        expiresAt: stamp + ttlMs,
      };
      pending.set(key, entry);
      return entry;
    },
    get,
    clear(petId, id) {
      const key = keyOf(petId);
      const entry = get(key);
      if (!entry) return false;
      if (id !== undefined && id !== null && entry.id !== String(id)) return false;
      pending.delete(key);
      return true;
    },
    dispose() { pending.clear(); },
    size() { return pending.size; },
  };
}

/**
 * Создаёт менеджер задач. Все зависимости опциональны и доступны для подмены в тестах.
 * @param {object} deps зависимости менеджера.
 * @param {() => any} [deps.getSessionController] геттер SessionController (ленивый).
 * @param {() => any} [deps.getWorkspaceRegistry] геттер workspaceRegistry.
 * @param {() => number} [deps.now] часы.
 * @param {() => string} [deps.makeId] генератор requestId.
 * @param {{warn?: Function, info?: Function}} [deps.log] лог.
 * @returns {object} API менеджера задач.
 */
export function createValeraTaskManager(deps = {}) {
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const makeId = typeof deps.makeId === "function" ? deps.makeId : () => randomUUID();
  const getController = typeof deps.getSessionController === "function" ? deps.getSessionController : () => undefined;
  const getRegistry = typeof deps.getWorkspaceRegistry === "function" ? deps.getWorkspaceRegistry : () => undefined;
  const getSessionNumbers = typeof deps.getSessionNumbers === "function" ? deps.getSessionNumbers : () => undefined;
  const log = deps.log ?? {};
  const maxTasks = Number.isFinite(deps.maxTasks) && deps.maxTasks > 0 ? Math.floor(deps.maxTasks) : 30;
  const maxReplies = Number.isFinite(deps.maxReplies) && deps.maxReplies > 0 ? Math.floor(deps.maxReplies) : 4;
  const promptTimeoutMs = Number.isFinite(deps.promptTimeoutMs) && deps.promptTimeoutMs > 0 ? deps.promptTimeoutMs : 20000;
  const tasks = new Map();

  function publicTask(task) {
    if (!task) return null;
    return {
      sessionId: task.sessionId,
      request: task.request,
      title: task.title,
      status: task.status,
      statusText: TASK_STATUS_TEXT[task.status] ?? "В работе",
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      replies: [...task.replies],
      lastReply: task.replies.length ? task.replies[task.replies.length - 1] : "",
      ...(task.workspaceId ? { workspaceId: task.workspaceId } : {}),
      ...(task.cwd ? { cwd: task.cwd } : {}),
      ...(task.error ? { error: task.error } : {}),
    };
  }

  function touch(task) {
    task.updatedAt = now();
  }

  function setStatus(task, status) {
    if (task.status === status) { touch(task); return; }
    task.status = status;
    touch(task);
  }

  function prune() {
    if (tasks.size <= maxTasks) return;
    const order = [...tasks.values()].sort((a, b) => a.createdAt - b.createdAt);
    while (tasks.size > maxTasks && order.length > 0) {
      const victim = order.shift();
      if (victim) tasks.delete(victim.sessionId);
    }
  }

  function findPending(task, key, name) {
    if (!task._wait) return null;
    if (key && task._wait.has(key)) {
      const found = task._wait.get(key);
      task._wait.delete(key);
      return found;
    }
    if (name) {
      for (const [candidateKey, value] of task._wait) {
        if (value.name === name) {
          task._wait.delete(candidateKey);
          return value;
        }
      }
    }
    return null;
  }

  function startTool(task, name, key) {
    if (!name || task._wait === undefined) task._wait = new Map();
    const isQuestion = name === "ask_user_question";
    const isPlan = PLAN_TOOLS.has(name);
    if (!isQuestion && !isPlan) return;
    const resume = task.status === "working" ? "working" : "planning";
    if (key !== undefined && key !== null && key !== "") task._wait.set(String(key), { name, resume });
    else task._wait.set("name:" + name, { name, resume });
    setStatus(task, isQuestion ? "waiting_answer" : "waiting_plan");
  }

  function finishTool(task, key, event, explicitName) {
    const data = event?.data ?? {};
    const name = explicitName ?? data.name;
    const pending = findPending(task, key, name);
    const toolName = pending?.name ?? name;
    if (toolName === "ask_user_question") {
      if (task.status === "waiting_answer") setStatus(task, pending?.resume === "working" ? "working" : "planning");
      return;
    }
    if (PLAN_TOOLS.has(toolName)) {
      const approved = isPlanApprovedEvent(event);
      task._planRejected = !approved;
      setStatus(task, approved ? "working" : "planning");
    }
  }

  async function resolveWorkspace(controller, requestedWorkspaceId) {
    let registry;
    try { registry = getRegistry?.(); } catch {}
    let workspaces = [];
    try {
      const listed = registry?.list?.();
      if (Array.isArray(listed)) workspaces = listed;
    } catch (error) {
      log.warn?.("[valera] Не удалось прочитать список рабочих областей: " + errorMessageOf(error));
    }
    if (requestedWorkspaceId) {
      const requested = workspaces.find((w) => workspaceKey(w) === requestedWorkspaceId);
      if (requested) return requested;
    }
    let items = [];
    try {
      const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(2500) : undefined;
      const listed = await controller.list({}, signal);
      if (Array.isArray(listed?.items)) items = listed.items;
    } catch (error) {
      log.warn?.("[valera] Не удалось выбрать последнюю рабочую область по сессиям: " + errorMessageOf(error));
    }
    items = items.filter((item) => item && typeof item.cwd === "string").sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 1760000000000));
    for (const item of items) {
      const found = workspaces.find((w) => samePath(workspaceDirectory(registry, w), item.cwd));
      if (found) return found;
    }
    if (workspaces.length > 0) {
      const sorted = [...workspaces].sort((a, b) => Date.parse(b.updatedAt ?? "") - Date.parse(a.updatedAt ?? "") || 0);
      return Number.isFinite(Date.parse(sorted[0]?.updatedAt ?? "")) ? sorted[0] : workspaces[0];
    }
    return undefined;
  }

  /**
   * Создаёт новую сессию DSH в выбранной (или последней активной) рабочей области
   * и отправляет в неё обычный prompt. Запись задачи создаётся до prompt, чтобы
   * ранние события сессии уже обновляли её статус.
   * @param {{text:string, workspaceId?:string, attachments?: object[]}} input запрос пользователя и вложения PromptContentPart.
   * @returns {Promise<object>} созданная задача.
   */
  async function startTask(input) {
    const text = typeof input === "string" ? input.trim() : String(input?.text ?? "").trim();
    if (!text) throw new ValeraTaskError("Пустая задача", "task-empty");
    // Вложения идут следом за текстом в content обычного prompt: так изображение
    // не теряется при маршрутизации задачи и попадает в новую сессию DSH.
    const attachments = Array.isArray(input?.attachments)
      ? input.attachments.filter((part) => part && typeof part === "object" && typeof part.type === "string")
      : [];
    const requestedWorkspaceId = typeof input?.workspaceId === "string" ? input.workspaceId.trim() : "";
    let controller;
    try { controller = getController?.(); } catch {}
    if (!controller || typeof controller.create !== "function" || typeof controller.prompt !== "function") {
      throw new ValeraTaskError("Сервис сессий DSH недоступен — не могу запустить задачу.", "task-unavailable");
    }
    const workspace = await resolveWorkspace(controller, requestedWorkspaceId);
    let workspaceRegistry;
    try { workspaceRegistry = getRegistry?.(); } catch {}
    let created;
    try {
      const request = workspace ? { workspaceId: workspaceKey(workspace) } : {};
      created = await controller.create(request);
    } catch (error) {
      throw new ValeraTaskError("Не удалось создать новую сессию DSH: " + (errorMessageOf(error) || "неизвестная ошибка"), "task-create-failed", { cause: error });
    }
    const sessionId = String(created?.sessionId ?? created?.agent?.id ?? created?.id ?? "").trim();
    if (!sessionId) throw new ValeraTaskError("DSH не вернул идентификатор новой сессии.", "task-create-failed");
    let taskTitle = taskTitleOf(text);
    const sessionNumbers = typeof getSessionNumbers === "function" ? getSessionNumbers() : undefined;
    if (sessionNumbers) {
      try {
        if (typeof sessionNumbers.ready === "function") await sessionNumbers.ready();
        const number = typeof sessionNumbers.ensureNumber === "function" ? await sessionNumbers.ensureNumber(sessionId, now()) : null;
        if (number !== null && number !== undefined) taskTitle = formatSessionTitle(number, taskTitle);
      } catch (error) {
        log.warn?.("[valera] Не удалось назначить номер новой сессии: " + errorMessageOf(error));
      }
    }
    const stamp = now();
    const task = {
      sessionId,
      request: text,
      title: taskTitle,
      status: "created",
      createdAt: stamp,
      updatedAt: stamp,
      replies: [],
      error: null,
      workspaceId: workspaceKey(workspace),
      cwd: workspaceDirectory(workspaceRegistry, workspace),
      _wait: new Map(),
      _planRejected: false,
    };
    tasks.set(sessionId, task);
    prune();
    try {
      if (typeof controller.rename === "function") {
        try {
          const renamed = await controller.rename({ sessionId, title: task.title });
          if (typeof renamed?.title === "string" && renamed.title.trim() !== "") task.title = renamed.title;
        } catch (error) {
          log.warn?.("[valera] Не удалось задать заголовок сессии задачи: " + errorMessageOf(error));
        }
      }
      const requestId = String(makeId() ?? randomUUID());
      const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(promptTimeoutMs) : undefined;
      await controller.prompt({
        sessionId,
        requestId,
        content: [{ type: "text", text }, ...attachments],
        mode: "queue",
      }, signal);
      if (task.status === "created") setStatus(task, "planning");
      return publicTask(task);
    } catch (error) {
      task.status = "error";
      task.error = errorMessageOf(error) || "Не удалось отправить задачу агенту";
      touch(task);
      throw new ValeraTaskError("Не удалось отправить задачу агенту: " + task.error, "task-prompt-failed", { cause: error });
    }
  }

  /**
   * Продолжает работу в уже существующей сессии (выбранной по номеру): без create,
   * обычный prompt в неё. Если для сессии ещё не было карточки задачи, создаём её,
   * чтобы статус и ответы отслеживались событиями session/event.
   * @param {{sessionId:string, text:string, attachments?:object[], title?:string}} input выбор и запрос.
   * @returns {Promise<object>} задача, отражённая в /valera/tasks.
   */
  async function continueTaskInSession(input = {}) {
    const sessionId = String(input?.sessionId ?? "").trim();
    if (!sessionId) throw new ValeraTaskError("Не указана сессия для продолжения.", "task-bad-session");
    const text = String(input?.text ?? "").trim();
    if (!text) throw new ValeraTaskError("Пустая задача", "task-empty");
    const attachments = Array.isArray(input?.attachments)
      ? input.attachments.filter((part) => part && typeof part === "object" && typeof part.type === "string")
      : [];
    let controller;
    try { controller = getController?.(); } catch {}
    if (!controller || typeof controller.prompt !== "function") {
      throw new ValeraTaskError("Сервис сессий DSH недоступен — не могу продолжить работу в сессии.", "task-unavailable");
    }
    const stamp = now();
    let task = tasks.get(sessionId);
    if (task) {
      task.request = text;
      task.title = taskTitleOf(text);
      task.status = "created";
      task.createdAt = stamp;
      task.updatedAt = stamp;
      task.replies = [];
      task.error = null;
      task._wait = new Map();
      task._planRejected = false;
    } else {
      task = {
        sessionId,
        request: text,
        title: taskTitleOf(text),
        status: "created",
        createdAt: stamp,
        updatedAt: stamp,
        replies: [],
        error: null,
        _wait: new Map(),
        _planRejected: false,
      };
      tasks.set(sessionId, task);
      prune();
    }
    try {
      const requestId = String(makeId() ?? randomUUID());
      const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(promptTimeoutMs) : undefined;
      await controller.prompt({
        sessionId,
        requestId,
        content: [{ type: "text", text }, ...attachments],
        mode: "queue",
      }, signal);
      if (task.status === "created") setStatus(task, "planning");
      return publicTask(task);
    } catch (error) {
      task.status = "error";
      task.error = errorMessageOf(error) || "Не удалось отправить запрос в сессию";
      touch(task);
      throw new ValeraTaskError("Не удалось продолжить работу в выбранной сессии: " + task.error, "task-prompt-failed", { cause: error });
    }
  }

  function handleSessionEvent(sessionId, event) {
    const id = typeof sessionId === "string" ? sessionId : String(sessionId ?? "");
    const task = tasks.get(id);
    if (!task || !event || typeof event !== "object") return;
    const data = event.data ?? {};
    switch (event.type) {
      case "turn/start":
        task.error = null;
        if (task.status !== "waiting_answer" && task.status !== "waiting_plan") setStatus(task, "planning");
        else touch(task);
        break;
      case "user/message": {
        const kind = data.source?.kind;
        if (kind === undefined || kind === "user" || kind === "user-question-reply") {
          task.error = null;
          task._planRejected = false;
          setStatus(task, "planning");
        }
        break;
      }
      case "assistant/message": {
        const text = lastAssistantTextFromEvent(event);
        if (text && task.replies[task.replies.length - 1] !== text) {
          task.replies.push(text);
          if (task.replies.length > maxReplies) task.replies.splice(0, task.replies.length - maxReplies);
          touch(task);
        }
        break;
      }
      case "tool/call":
        startTool(task, String(data.name ?? ""), String(data.callId ?? ""));
        break;
      case "tool/result": {
        const callId = String(data.callId ?? data.message?.source?.callId ?? data.toolCallId ?? "");
        const isError = data.isError === true || data.message?.isError === true;
        finishTool(task, callId, event, undefined);
        if (isError && task.status === "waiting_answer") setStatus(task, "planning");
        break;
      }
      case "tool/ptc-dispatch-start":
        startTool(task, String(data.name ?? ""), String(data.subCallId ?? ""));
        break;
      case "tool/ptc-dispatch":
        finishTool(task, String(data.subCallId ?? ""), event, String(data.name ?? ""));
        break;
      case "turn/end": {
        task._wait = new Map();
        const kind = String(data.reason?.kind ?? "completed");
        if (kind === "completed") {
          task.error = null;
          if (task._planRejected) {
            // План отклонён (Discuss/Keep planning): работа не одобрена, это не «Готово».
            // Задача снова ждёт ответа пользователя; следующее его сообщение вернёт планирование.
            task._planRejected = false;
            setStatus(task, "waiting_answer");
          } else {
            setStatus(task, task.status === "waiting_answer" || task.status === "waiting_plan" ? "planning" : "done");
          }
        } else if (kind === "cancelled" || kind === "cancelled-user" || kind === "aborted") {
          task.error = "Задача остановлена";
          setStatus(task, "error");
        } else {
          const reason = data.reason ?? {};
          const detail = errorMessageOf(reason.error) || errorMessageOf(reason.message) || errorMessageOf(reason);
          task.error = kind === "max-tokens" ? "Достигнут лимит ответа модели" : (detail || "Агент завершил ход с ошибкой");
          setStatus(task, "error");
        }
        break;
      }
      default:
        break;
    }
  }

  function handleAgentError(sessionId, error) {
    const task = tasks.get(String(sessionId ?? ""));
    if (!task) return;
    task.error = errorMessageOf(error) || "Ошибка агента";
    setStatus(task, "error");
  }

  return {
    startTask,
    continueTaskInSession,
    handleSessionEvent,
    handleAgentError,
    get(sessionId) { return publicTask(tasks.get(String(sessionId ?? ""))); },
    list() { return [...tasks.values()].sort((a, b) => b.createdAt - a.createdAt).map(publicTask); },
    dispose() { tasks.clear(); },
  };
}
