import { appendFileSync, closeSync, createReadStream, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, resolve, sep, win32 } from "node:path";
import { resolveDshHome } from "@deepseek-ai/dsh-home-paths";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { BlockAssembler, ReasoningEffortId, createAssistantMessage, createUserMessage } from "@deepseek-ai/dsh-llm";
import { createValeraTaskManager, classifyIntentWithModel, promptAttachmentsFromBody, createValeraClarificationStore, parseClarificationAnswer, findSessionNumberInText, isExplicitNewSessionRequest, isPendingResumeRequest, shouldGuardChatReply, CHAT_ACTION_HONESTY_GUARD } from './valera-tasks.js';
import { createValeraSessionNumbers, formatSessionNumber } from './valera-session-numbers.js';
import { SpeechEngine } from './engine.js';
import { createAphorismDeck } from './valera-aphorisms.js';
import { createReactionPicker, createGifThrottle, GIF_MIN_INTERVAL_MS } from './valera-reactions.js';
import { normalizeSkinValue, normalizePackValue, resolveActiveSkin, skinFilePath, skinContentType } from './valera-skins.js';
import { createSkinRouteService } from './valera-skin-routes.js';
import { getPickerGifLibrary, readGifLibrarySettings } from './valera-gif-library.js';
import { createGifLibraryRouteService } from './valera-gif-routes.js';
import { CONFIRMATION_SECTION, createConfirmationManager, registerConfirmationAnswerers, createConfirmationRouteService } from './valera-confirmations.js';
import { createValeraAdminAgent, createValeraAdminRouteService, createValeraAdminTool } from './valera-admin.js';
import { splitBubbleText, bubbleSequenceMs } from './valera-bubbles.js';
import { SILERO_DEFAULT_SPEAKER, createSileroVoiceProvider, migrateVoiceName, sileroVoiceId } from './valera-silero.js';
import { createValeraVoiceHost } from './valera-voice-host.js';

let valeraReactionPicker = null;
let valeraGifThrottle = null;
let valeraReactionPackSource = null;
const WORK_STATUS_BINDINGS = Object.freeze({ thinking: 'idea', working: 'work', result: 'approval', waiting: 'confusion', success: 'approval', error: 'error_stress' });
function currentGifLibrarySettings() {
	try { return readGifLibrarySettings(currentPetDataDir(dshHomeDir())); } catch { return { enabled: true, intervalMs: GIF_MIN_INTERVAL_MS }; }
}
function currentGifLibrary() {
	try { return getPickerGifLibrary({ userRoot: currentPetDataDir(dshHomeDir()), routePrefix: ROUTE_SEGMENT }); } catch { return null; }
}
function reactionGifThrottle() {
	if (!valeraGifThrottle) valeraGifThrottle = createGifThrottle({
		// Периодичность и вкл/выкл читаются из отдельной базы GIF на каждой проверке.
		intervalMs: () => {
			const settings = currentGifLibrarySettings();
			return settings.enabled ? settings.intervalMs : Infinity;
		},
		stateFile: join(currentPetDataDir(dshHomeDir()), 'valera-gif-throttle.json')
	});
	return valeraGifThrottle;
}
function reactionPicker() {
	if (!valeraReactionPicker) valeraReactionPicker = createReactionPicker({
		gifThrottle: reactionGifThrottle(),
		routePrefix: ROUTE_SEGMENT,
		getGifLibrary: currentGifLibrary,
		getActivePack: () => {
			if (typeof valeraReactionPackSource !== 'function') return null;
			try { return valeraReactionPackSource(); } catch { return null; }
		}
	});
	return valeraReactionPicker;
}

// Возможности, отключённые и перенесённые в archive/ (см. archive/README.md).
const VALERA_ARCHIVE_DISABLED = { balance: true, pictures: true, display: true };

//#region src/host/dsh-home.ts
/** Плагин DSH Исправлено имя подкаталога в основном каталоге..  */
const PET_DATA_DIR_NAME = "dsh-pet";
function dshHomeDir() {
	const userProfile = process.env.USERPROFILE || process.env.HOME || "";
	return process.env.DSH_HOME || join(userProfile, ".dsh");
}
function petDataDir(home, localDir) {
	return localDir ?? join(home, PET_DATA_DIR_NAME);
}

//#endregion
//#region src/host/pet-data-location.ts
const DATA_DIR_ENV = "DSH_PET_DATA_DIR";
function currentPetDataDir(home) {
	return process.env[DATA_DIR_ENV] || petDataDir(home);
}

//#endregion
//#region src/host/balance/types.ts
const DEFAULT_BALANCE_TIMEOUT_MS = 2e4;
/** provider id форма: kebab-case, Избегайте пробелов в конфигурации, Косые черты и другие формы, которые необходимо экранировать.  */
const PROVIDER_ID_PATTERN$3 = /^[a-z0-9][a-z0-9-]*$/;
/** Непустая строка После: `trim` еще есть контент.  */
function isFilledString$2(value) {
	return typeof value === "string" && value.trim().length > 0;
}
function validateBalanceProvider(def) {
	if (!def || typeof def !== "object") throw new TypeError("Баланс provider Определение должно быть объектом");
	const provider = def;
	if (typeof provider.id !== "string" || !PROVIDER_ID_PATTERN$3.test(provider.id)) throw new TypeError(`provider id должно быть в нижнем регистре kebab-case, Получено ${JSON.stringify(provider.id)}`);
	if (!isFilledString$2(provider.name)) throw new TypeError(`provider ${provider.id} Валера name должна быть непустой строкой`);
	if (typeof provider.fetch !== "function") throw new TypeError(`provider ${provider.id} Валера fetch должна быть функцией`);
	const credential = provider.credential;
	if (credential !== void 0) {
		if (!credential || typeof credential !== "object") throw new TypeError(`provider ${provider.id} Валера credential должен быть объектом`);
		const spec = credential;
		if (spec.mode === "ref") {
			if (!isFilledString$2(spec.ref)) throw new TypeError(`provider ${provider.id} Валера credential.ref должна быть непустой строкой`);
		} else if (spec.mode !== "none") throw new TypeError(`provider ${provider.id} Валера credential.mode должно быть ref или none, Получено ${JSON.stringify(spec.mode)}`);
	}
	const timeoutMs = provider.timeoutMs;
	if (timeoutMs !== void 0 && (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) throw new TypeError(`provider ${provider.id} Валера timeoutMs должно быть положительным конечным числом, Получено ${JSON.stringify(timeoutMs)}`);
}

//#endregion
//#region src/host/balance/registry.ts
/** Зарегистрированный поставщик услуг: provider id → Определение Порядок вставки; Map — это внешний порядок..  */
const providers$3 = new Map();
function registerBalanceProvider(def) {
	validateBalanceProvider(def);
	if (providers$3.has(def.id)) throw new TypeError(`provider id зарегистрирован: ${def.id}`);
	providers$3.set(def.id, def);
	return () => {
		if (providers$3.get(def.id) === def) providers$3.delete(def.id);
	};
}
function resolveBalanceProvider(provider) {
	return providers$3.get(provider);
}
function listBalanceProviders() {
	return { providers: [...providers$3.values()].map((provider) => ({
		id: provider.id,
		name: provider.name
	})) };
}

//#endregion
//#region src/host/balance/deepseek-common.ts
const DEEPSEEK_FULL_BALANCE = {
	CNY: "20",
	USD: "5"
};
function deepseekFullBalance(currency) {
	return DEEPSEEK_FULL_BALANCE[currency];
}
function deepseekPricingTier(now = new Date()) {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: "Asia/Shanghai",
		weekday: "short",
		hour: "2-digit",
		hourCycle: "h23"
	}).formatToParts(now);
	const pick = (type) => parts.find((p) => p.type === type)?.value;
	const weekday = pick("weekday");
	const hour = Number(pick("hour"));
	if (weekday === "Sat" || weekday === "Sun") return "idle";
	return hour >= 9 && hour < 12 || hour >= 14 && hour < 18 ? "peak" : "idle";
}

//#endregion
//#region src/host/balance/internal.ts
/**
* Внутренний инструмент для восстановления баланса (host Половина стороны): Сетевая стратегия, Проверка ответа и обработка суммы. 
*
* только дай ./providers/* использовать, Не включает знания поставщиков услуг, также не несет ответственности за регистрацию и маршрутизацию.. 
* Объединение 20s Тайм-аут плюс 3 повторные попытки: Большинство целевых конечных точек находятся за границей., Время реального измерения периодически прерывается.. 
* Зависит от глобальных fetch; всегда выполняется: Если обязательное поле отсутствует или является недопустимым, будет выдана ошибка., Никогда не молчи 0. 
*
* @module dsh-pet/src/host/balance/internal
*/
/** Тайм-аут однократного сканирования (ms).  */
const FETCH_TIMEOUT_MS = 2e4;
/** Число повторных попыток после одного сбоя сканирования.  */
const RETRIES$1 = 3;
/** Интервал между повторными попытками (ms).  */
const RETRY_DELAY_MS$1 = 800;
const QUERY_BUDGET_MS = FETCH_TIMEOUT_MS * (RETRIES$1 + 1) + RETRY_DELAY_MS$1 * RETRIES$1 + 1e3;
/** Инициировать тайм-аут fetch; Выдавать ошибку при сбое, Повторить ли попытку решает вызывающий абонент.  */
async function fetchOnce$1(url, key) {
	return fetch(url, {
		headers: {
			Authorization: "Bearer " + key,
			"User-Agent": "dsh-pet-balance"
		},
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
	});
}
async function fetchWithRetry(url, key) {
	let last;
	for (let i = 0; i <= RETRIES$1; i++) try {
		return await fetchOnce$1(url, key);
	} catch (e) {
		last = e;
		if (i < RETRIES$1) await new Promise((r) => setTimeout(r, RETRY_DELAY_MS$1));
	}
	throw last instanceof Error ? last : new Error(String(last));
}
function num(value, what) {
	const n = Number(value);
	if (!Number.isFinite(n)) throw new Error("dsh-pet: Недопустимое поле данных баланса " + what);
	return n;
}
function str$1(value, what) {
	if (typeof value !== "string" || value.length === 0) throw new Error("dsh-pet: Недопустимое поле данных баланса " + what);
	return value;
}
function looseNum(value) {
	if (value === void 0 || value === null || value === "") return void 0;
	const n = Number(value);
	return Number.isFinite(n) ? n : void 0;
}
function obj(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
/**
* Нормализованное время сброса: Строка возвращается как есть, Цифровая временная метка автоматически распознает секунды./миллисекунды. 
* 0, Возвращены отрицательные числа и недопустимые значения. undefined —— Окно ожидания в сообщении resetAt: 0 — заполнитель, Нет 1970 лет. 
*/
function resetTime(value) {
	if (typeof value === "string") return value.length > 0 ? value : void 0;
	const n = looseNum(value);
	if (n === void 0 || n <= 0) return void 0;
	const ms = n < 1e12 ? n * 1e3 : n;
	const d = new Date(ms);
	return Number.isNaN(d.getTime()) ? void 0 : d.toISOString();
}
function readWindow(value) {
	const w = obj(value);
	if (!w) return void 0;
	const used = looseNum(w.used);
	const cap = looseNum(w.cap);
	if (used === void 0 || cap === void 0 || cap <= 0) return void 0;
	return {
		percent: Math.max(0, used / cap * 100),
		capUsd: cap,
		resetsAt: resetTime(w.resetAt)
	};
}
function queryString(params) {
	const pairs = Object.entries(params).filter(([, v]) => v !== void 0);
	return pairs.length > 0 ? "?" + pairs.map(([k, v]) => k + "=" + encodeURIComponent(v)).join("&") : "";
}
function money(value, what) {
	const raw = str$1(value, what);
	const n = Number(raw);
	if (!Number.isFinite(n)) throw new Error("dsh-pet: Сумма остатка на счете недопустима. " + what);
	return n.toFixed(2);
}
function sumMoney(a, b) {
	return ((Math.round(Number(a) * 100) + Math.round(Number(b) * 100)) / 100).toFixed(2);
}

//#endregion
//#region src/host/balance/providers/deepseek-account.ts
const DEEPSEEK_ACCOUNT_PROVIDER_ID = "deepseek-account";
function parseAccountBalance(snapshot, provider) {
	if (!snapshot) throw new Error("dsh-pet: Не выполнен вход в учетную запись (deepseek-account)");
	if (snapshot.status !== "ready") throw new Error("dsh-pet: Не удалось выполнить запрос баланса аккаунта");
	const wallets = Array.isArray(snapshot.value) ? snapshot.value : [];
	if (wallets.length === 0) throw new Error("dsh-pet: На аккаунте нет баланса кошелька для пополнения счета.");
	const candidates = wallets.map((w) => obj(w)).filter((w) => w !== void 0);
	if (candidates.length === 0) throw new Error("dsh-pet: Структура кошелька аккаунта недопустима.");
	const toppedUpBy = new Map();
	for (const w of candidates) {
		const currency = typeof w.currency === "string" && w.currency.length > 0 ? w.currency : "CNY";
		const amount = money(w.balance, "balance");
		const prev = toppedUpBy.get(currency);
		toppedUpBy.set(currency, prev === void 0 ? amount : sumMoney(prev, amount));
	}
	const grantedBy = new Map();
	for (const raw of Array.isArray(snapshot.bonusWallets) ? snapshot.bonusWallets : []) {
		const w = obj(raw);
		if (!w || typeof w.currency !== "string" || w.currency.length === 0) continue;
		const amount = money(w.balance, "bonus balance");
		const prev = grantedBy.get(w.currency);
		grantedBy.set(w.currency, prev === void 0 ? amount : sumMoney(prev, amount));
	}
	for (const currency of grantedBy.keys()) if (!toppedUpBy.has(currency)) toppedUpBy.set(currency, "0.00");
	const walletsOut = [...toppedUpBy.entries()].map(([currency, toppedUp]) => {
		const granted = grantedBy.get(currency) ?? "0.00";
		const fullBalance = deepseekFullBalance(currency);
		return {
			currency,
			total: sumMoney(granted, toppedUp),
			granted,
			toppedUp,
			...fullBalance === void 0 ? {} : { fullBalance }
		};
	});
	return {
		ok: true,
		provider,
		shape: "money",
		data: {
			wallets: walletsOut,
			tier: deepseekPricingTier()
		}
	};
}
const deepseekAccount = {
	id: DEEPSEEK_ACCOUNT_PROVIDER_ID,
	name: "DSH Аккаунт",
	credential: { mode: "none" },
	async fetch({ provider, resolveAccount }) {
		if (!resolveAccount) throw new Error("dsh-pet: Отсутствует служба учетной записи (" + provider + ")");
		return parseAccountBalance(await resolveAccount(), provider);
	}
};
function ensureDeepseekAccountProvider() {
	if (resolveBalanceProvider(DEEPSEEK_ACCOUNT_PROVIDER_ID)) return;
	registerBalanceProvider(deepseekAccount);
}

//#endregion
//#region src/host/balance/providers/commandcode.ts
const COMMANDCODE_PROVIDER_ID = "commandcode";
/** Базовый адрес плоскости управления (/alpha/* Исправлено имя корневого домена.).  */
const API_BASE = "https://api.commandcode.ai";
/** Отображаемое имя прокручивающегося окна.: Этот поставщик услуг 5h Окно windowLimits.fiveHour.  */
const ROLLING_LABEL$1 = "5h";
/** Поймай один раз JSON, HTTP Нет 2 2xx Ошибка выдачи; label — путь к интерфейсу, Используется только для сообщений об ошибках..  */
async function fetchJson$1(url, key, label) {
	const res = await fetchWithRetry(url, key);
	if (!res.ok) throw new Error("commandcode " + label + " HTTP " + res.status);
	return await res.json();
}
/**
* Откуда usage Использование интервала чтения ответа (Накоплено за этот период); Возврат только тогда, когда все пять полей заполнены., Если один из них отсутствует, данные считаются отсутствующими.. 
*
* Эти поля получены в результате пакетного агрегирования. (Процент окон отображается в реальном времени.), Поэтому я бы предпочел не публиковать всю страницу, Не используйте половину чисел, чтобы сделать карту, которая будет исчезать.. 
*/
function readUsage(summary) {
	const totalTokens = looseNum(summary?.totalTokens);
	const inputTokens = looseNum(summary?.totalTokensIn);
	const outputTokens = looseNum(summary?.totalTokensOut);
	const requests = looseNum(summary?.totalCount);
	const spentUsd = looseNum(summary?.totalCost);
	if (totalTokens === void 0 || inputTokens === void 0 || outputTokens === void 0 || requests === void 0 || spentUsd === void 0) return void 0;
	return {
		totalTokens,
		inputTokens,
		outputTokens,
		requests,
		spentUsd
	};
}
function parseCommandCode(creditsBody, subscriptionBody, summaryBody, provider) {
	const root = obj(creditsBody);
	const credits = obj(root?.credits);
	if (!credits) throw new Error("dsh-pet: commandcode Ответ отсутствует credits");
	const creditFields = [
		credits.monthlyCredits,
		credits.purchasedCredits,
		credits.freeCredits
	];
	if (creditFields.every((v) => looseNum(v) === void 0)) throw new Error("dsh-pet: commandcode credits В ответе отсутствует поле кредита");
	const remaining = creditFields.reduce((sum, v) => sum + Math.max(0, looseNum(v) ?? 0), 0);
	const summary = obj(summaryBody);
	const spentRaw = summary?.totalCost;
	if (spentRaw === void 0 || spentRaw === null) throw new Error("dsh-pet: commandcode usage Ответ отсутствует totalCost");
	const spent = Math.max(0, num(spentRaw, "totalCost"));
	const pool = spent + remaining;
	const data = { monthly: pool > 0 ? spent / pool * 100 : 0 };
	if (pool > 0) data.monthlyCapUsd = pool;
	const usage = readUsage(summary);
	if (usage) data.usage = usage;
	const subscription = obj(obj(subscriptionBody)?.data);
	const periodEnd = subscription?.currentPeriodEnd;
	if (typeof periodEnd === "string" && periodEnd.length > 0) data.monthlyResetsAt = periodEnd;
	const limits = obj(root?.windowLimits) ?? obj(credits.windowLimits);
	if (limits?.limited === true) {
		const fiveHour = readWindow(limits.fiveHour);
		if (fiveHour) {
			data.rolling = fiveHour.percent;
			data.rollingCapUsd = fiveHour.capUsd;
			data.rollingLabel = ROLLING_LABEL$1;
			if (fiveHour.resetsAt) data.rollingResetsAt = fiveHour.resetsAt;
		}
		const weekly = readWindow(limits.weekly);
		if (weekly) {
			data.weekly = weekly.percent;
			data.weeklyCapUsd = weekly.capUsd;
			if (weekly.resetsAt) data.weeklyResetsAt = weekly.resetsAt;
		}
	}
	return {
		ok: true,
		provider,
		shape: "windows",
		data
	};
}
const commandCode = {
	id: COMMANDCODE_PROVIDER_ID,
	name: "commandcode",
	credential: {
		mode: "ref",
		ref: "COMMANDCODE_API_KEY"
	},
	timeoutMs: QUERY_BUDGET_MS,
	async fetch({ key, provider }) {
		const whoami = obj(await fetchJson$1(API_BASE + "/alpha/whoami" + queryString({ limits: "1" }), key, "/alpha/whoami"));
		const org = obj(whoami?.org);
		const orgId = typeof org?.id === "string" && org.id.length > 0 ? org.id : void 0;
		const credits = await fetchJson$1(API_BASE + "/alpha/billing/credits" + queryString({ orgId }), key, "/alpha/billing/credits");
		let subscription;
		try {
			subscription = await fetchJson$1(API_BASE + "/alpha/billing/subscriptions" + queryString({ orgId }), key, "/alpha/billing/subscriptions");
		} catch {
			subscription = void 0;
		}
		const summary = await fetchJson$1(API_BASE + "/alpha/usage/summary" + queryString({ orgId }), key, "/alpha/usage/summary");
		return parseCommandCode(credits, subscription, summary, provider);
	}
};
function ensureCommandCodeProvider() {
	if (resolveBalanceProvider(COMMANDCODE_PROVIDER_ID)) return;
	registerBalanceProvider(commandCode);
}

//#endregion
//#region src/host/balance/index.ts
/**
* Результат ошибки конструкции: Три вида reason Идите по тому же выходу, Избегайте везде рукописных полей. 
* `message` Этот ключ не прописан по умолчанию——Форма листа — это внешний контракт, Еще один undefined ключ нарушает строгое сравнение. 
*/
function failed(provider, reason, message) {
	return message === void 0 ? {
		ok: false,
		provider,
		reason
	} : {
		ok: false,
		provider,
		reason,
		message
	};
}
/** Нормализовать исключения доступа в fetch-error (Встроенный тот же калибр, что и у стороннего производителя.).  */
function fetchFailed(provider, e) {
	return failed(provider, "fetch-error", e instanceof Error ? e.message : String(e));
}
async function queryBalance(provider, resolveKey, resolveAccount) {
	const def = resolveBalanceProvider(provider);
	if (!def) return failed(provider, "unsupported");
	const credential = def.credential;
	let key = "";
	if (credential?.mode === "ref") {
		const resolved = await resolveKey(credential.ref);
		if (!resolved) return failed(provider, "credential-missing", "Отсутствуют учетные данные " + credential.ref);
		key = resolved;
	} else if (credential?.mode === "none" && !resolveAccount) return failed(provider, "credential-missing", "Отсутствует служба учетной записи (" + provider + ")");
	const account = credential?.mode === "none" ? resolveAccount : void 0;
	const budgetMs = def.timeoutMs ?? DEFAULT_BALANCE_TIMEOUT_MS;
	let timer;
	try {
		const timeout = new Promise((_, reject) => {
			timer = setTimeout(() => reject(new Error("Тайм-аут запроса баланса (" + Math.round(budgetMs / 1e3) + " секунд), Пожалуйста, повторите попытку позже.")), budgetMs);
			timer.unref();
		});
		return await Promise.race([def.fetch({
			provider,
			key,
			resolveAccount: account
		}), timeout]);
	} catch (e) {
		return fetchFailed(provider, e);
	} finally {
		if (timer !== void 0) clearTimeout(timer);
	}
}

//#endregion
//#region src/host/voice/types.ts
const VOICE_ID_SEPARATOR = "/";
/** provider id форма: kebab-case, Избегайте пробелов в конфигурации, Косые черты и другие формы, которые необходимо экранировать.  */
const PROVIDER_ID_PATTERN$2 = /^[a-z0-9][a-z0-9-]*$/;
const VOICE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*\/[^\s/]+$/;
const DEFAULT_PROVIDER_TIMEOUT_MS = 15e3;
function limitedVoiceId(providerId, voiceId) {
	return providerId + VOICE_ID_SEPARATOR + voiceId;
}
function splitVoiceId(limitedId) {
	const separatorAt = limitedId.indexOf(VOICE_ID_SEPARATOR);
	if (separatorAt <= 0) return void 0;
	const providerId = limitedId.slice(0, separatorAt);
	const voiceId = limitedId.slice(separatorAt + 1);
	if (voiceId.length === 0 || voiceId.includes(VOICE_ID_SEPARATOR)) return void 0;
	return {
		providerId,
		voiceId
	};
}
/** Непустая строка После: `trim` еще есть контент.  */
function isFilledString$1(value) {
	return typeof value === "string" && value.trim().length > 0;
}
function validateVoiceProvider(def) {
	if (!def || typeof def !== "object") throw new TypeError("Голос provider Определение должно быть объектом");
	const provider = def;
	if (typeof provider.id !== "string" || !PROVIDER_ID_PATTERN$2.test(provider.id)) throw new TypeError(`provider id должно быть в нижнем регистре kebab-case, Получено ${JSON.stringify(provider.id)}`);
	if (!isFilledString$1(provider.name)) throw new TypeError(`provider ${provider.id} Валера name должна быть непустой строкой`);
	if (typeof provider.synthesize !== "function") throw new TypeError(`provider ${provider.id} Валера synthesize должна быть функцией`);
	const format = provider.format;
	if (format !== void 0 && format !== "mp3" && format !== "wav") throw new TypeError(`provider ${provider.id} Валера format должно быть mp3 или wav, Получено ${JSON.stringify(format)}`);
	const timeoutMs = provider.timeoutMs;
	if (timeoutMs !== void 0 && (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) throw new TypeError(`provider ${provider.id} Валера timeoutMs должно быть положительным конечным числом, Получено ${JSON.stringify(timeoutMs)}`);
	const voices = provider.voices;
	if (!Array.isArray(voices) || voices.length === 0) throw new TypeError(`provider ${provider.id} Валера voices должен быть непустым массивом`);
	const seen = new Set();
	for (const rawVoice of voices) {
		if (!rawVoice || typeof rawVoice !== "object") throw new TypeError(`provider ${provider.id} Валера voices Элемент должен быть объектом`);
		const voice = rawVoice;
		if (!isFilledString$1(voice.id) || voice.id.includes(VOICE_ID_SEPARATOR)) throw new TypeError(`provider ${provider.id} тембр id не должно быть пустым и не содержать '/' строка, Получено ${JSON.stringify(voice.id)}`);
		if (!isFilledString$1(voice.name)) throw new TypeError(`provider ${provider.id} тембр ${voice.id} Отсутствует name`);
		if (seen.has(voice.id)) throw new TypeError(`provider ${provider.id} тембр id Повторить: ${voice.id}`);
		seen.add(voice.id);
	}
}

//#endregion
//#region src/host/voice/registry.ts
/** Зарегистрированная реализация: provider id → Определение Порядок вставки; Map — это внешний порядок..  */
const providers$2 = new Map();
function registerVoiceProvider(def) {
	validateVoiceProvider(def);
	if (providers$2.has(def.id)) throw new TypeError(`provider id зарегистрирован: ${def.id}`);
	providers$2.set(def.id, def);
	return () => {
		if (providers$2.get(def.id) === def) providers$2.delete(def.id);
	};
}
function resolveVoice(limitedId) {
	const parts = splitVoiceId(limitedId);
	if (!parts) return void 0;
	const provider = providers$2.get(parts.providerId);
	if (!provider) return void 0;
	const voice = provider.voices.find((item) => item.id === parts.voiceId);
	if (!voice) return void 0;
	return {
		provider,
		voice,
		limitedId
	};
}
function listCatalog() {
	return { providers: [...providers$2.values()].map((provider) => ({
		id: provider.id,
		name: provider.name,
		voices: provider.voices.map((voice) => ({
			id: limitedVoiceId(provider.id, voice.id),
			name: voice.name,
			...voice.tag === void 0 ? {} : { tag: voice.tag }
		}))
	})) };
}

//#endregion
//#region src/host/voice/speech-types.ts
var SpeechUnavailableError = class extends Error {
	constructor(message) {
		super(message);
		this.name = "SpeechUnavailableError";
	}
};
const DEFAULT_SPEECH_TIMEOUT_MS = 3e4;
/** provider id форма: kebab-case, Избегайте пробелов в конфигурации, Косые черты и другие формы, которые необходимо экранировать.  */
const PROVIDER_ID_PATTERN$1 = /^[a-z0-9][a-z0-9-]*$/;
/** Непустая строка После: `trim` еще есть контент.  */
function isFilledString(value) {
	return typeof value === "string" && value.trim().length > 0;
}
function validateSpeechProvider(def) {
	if (!def || typeof def !== "object") throw new TypeError("Распознавание речи provider Определение должно быть объектом");
	const provider = def;
	if (typeof provider.id !== "string" || !PROVIDER_ID_PATTERN$1.test(provider.id)) throw new TypeError(`provider id должно быть в нижнем регистре kebab-case, Получено ${JSON.stringify(provider.id)}`);
	if (!isFilledString(provider.name)) throw new TypeError(`provider ${provider.id} Валера name должна быть непустой строкой`);
	if (typeof provider.transcribe !== "function") throw new TypeError(`provider ${provider.id} Валера transcribe должна быть функцией`);
	const timeoutMs = provider.timeoutMs;
	if (timeoutMs !== void 0 && (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) throw new TypeError(`provider ${provider.id} Валера timeoutMs должно быть положительным конечным числом, Получено ${JSON.stringify(timeoutMs)}`);
}

//#endregion
//#region src/host/voice/speech-registry.ts
/** Зарегистрированная реализация: provider id → Определение Порядок вставки; Map — это внешний порядок..  */
const providers$1 = new Map();
function registerSpeechProvider(def) {
	validateSpeechProvider(def);
	if (providers$1.has(def.id)) throw new TypeError(`Идентификация provider id зарегистрирован: ${def.id}`);
	providers$1.set(def.id, def);
	return () => {
		if (providers$1.get(def.id) === def) providers$1.delete(def.id);
	};
}
function resolveSpeechProvider(id) {
	return providers$1.get(id);
}
function listSpeechCatalog() {
	return { providers: [...providers$1.values()].map((provider) => ({
		id: provider.id,
		name: provider.name
	})) };
}

//#endregion
//#region src/host/chat-memory-provider.ts
const NATIVE_MEMORY_ID = "native";
const DEFAULT_MEMORY_TIMEOUT_MS = 15e3;
/** provider id форма: Нижний регистр kebab-case, Избегайте пробелов в конфигурации, Косые черты и другие формы, которые необходимо экранировать.  */
const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
/** Встроенная реализация: Не читать файл, Не записывать файлы; Отзовите и верните собранное ядро напрямую..  */
const nativeProvider = {
	id: NATIVE_MEMORY_ID,
	name: "Встроенная память",
	recall: (req) => req.prepared
};
/** Зарегистрированная реализация: provider id → Определение Порядок вставки; Map — это внешний порядок..  */
const providers = new Map([[NATIVE_MEMORY_ID, nativeProvider]]);
/**
* Проверка определения регистрации; Выбросить, если незаконно, Вызывающий абонент звонит перед записью в реестр. 
*
* @param def - Исходное значение, переданное владельцем регистрации. 
* @throws {TypeError} Любое поле отсутствует, Тип не соответствует, id Когда форма недопустима или встроенный идентификатор занят. 
*/
function validateMemoryProvider(def) {
	if (!def || typeof def !== "object") throw new TypeError("память provider Определение должно быть объектом");
	const provider = def;
	if (typeof provider.id !== "string" || !PROVIDER_ID_PATTERN.test(provider.id)) throw new TypeError(`provider id должно быть в нижнем регистре kebab-case, Получено ${JSON.stringify(provider.id)}`);
	if (provider.id === NATIVE_MEMORY_ID) throw new TypeError(`Невозможно занять встроенный идентификатор реализации: ${NATIVE_MEMORY_ID}`);
	if (typeof provider.name !== "string" || provider.name.trim() === "") throw new TypeError(`provider ${provider.id} Валера name должна быть непустой строкой`);
	if (typeof provider.recall !== "function" && typeof provider.capture !== "function" && typeof provider.generate !== "function") throw new TypeError(`provider ${provider.id} Валера recall / capture / generate Хотя бы одна из них должна быть функцией`);
	const timeoutMs = provider.timeoutMs;
	if (timeoutMs !== void 0 && (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) throw new TypeError(`provider ${provider.id} Валера timeoutMs должно быть положительным конечным числом, Получено ${JSON.stringify(timeoutMs)}`);
}
function registerChatMemoryProvider(def) {
	validateMemoryProvider(def);
	if (providers.has(def.id)) throw new TypeError(`память provider id зарегистрирован: ${def.id}`);
	providers.set(def.id, def);
	return () => {
		if (providers.get(def.id) === def) providers.delete(def.id);
	};
}
function resolveChatMemoryProvider(id) {
	return providers.get(id) ?? providers.get(NATIVE_MEMORY_ID) ?? nativeProvider;
}
function listChatMemoryProviders() {
	return { providers: [...providers.values()].map((provider) => ({
		id: provider.id,
		name: provider.name
	})) };
}

//#endregion
//#region src/shared/fonts.ts
const FONT_PRESETS = [
	{
		id: "candy",
		stack: "\"ShangshouSoftCandy\",\"Yuanti SC\",\"YouYuan\",\"Ююань\",\"Comic Sans MS\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
	},
	{
		id: "yahei",
		stack: "\"Microsoft YaHei\",\"PingFang SC\",sans-serif"
	},
	{
		id: "youyuan",
		stack: "\"YouYuan\",\"Yuanti SC\",sans-serif"
	},
	{
		id: "kaiti",
		stack: "\"KaiTi\",\"STKaiti\",serif"
	},
	{
		id: "simsun",
		stack: "\"SimSun\",\"Songti SC\",serif"
	},
	{
		id: "comic",
		stack: "\"Comic Sans MS\",\"Comic Sans\",cursive"
	},
	{
		id: "system",
		stack: "system-ui,sans-serif"
	}
];
const FONT_SIZE_MIN = 4;
const FONT_SIZE_MAX = 200;
const FONT_REF_SIZE = 462;
const BUBBLE_FONT_BASE_PX = .0455 * FONT_REF_SIZE;
const TIP_FONT_BASE_PX = .026 * FONT_REF_SIZE;

//#endregion
//#region src/shared/config.ts
const PET_DISPLAYS = [
	"web",
	"desktop",
	"both",
	"none"
];

//#endregion
//#region src/host/log-file.ts
function isFileLogger(value) {
	if (!value || typeof value !== "object") return false;
	const candidate = value;
	return candidate.isFileLogger === true && typeof candidate.flush === "function" && typeof candidate.file === "string";
}
const LOG_MAX_BYTES = 1024 * 1024;
const LOG_KEEP_BYTES = 512 * 1024;
const LOG_FLUSH_MS = 1e3;
const LOG_FLUSH_LINES = 64;
const LOG_MAX_PENDING = 1e3;
function redactSensitive(text) {
	return text.replace(/(x-dsh-pet-token["'\s:=]+)[A-Za-z0-9_-]{16,}/gi, "$1***").replace(/(token["'\s:=]+)[A-Za-z0-9_-]{32,}/gi, "$1***").replace(/(#token=)[A-Za-z0-9_-]{16,}/g, "$1***").replace(/(DSH_PET_SITE_URL=)\S+/g, "$1***");
}
function tailForTrim(content, keepBytes) {
	if (content.length <= keepBytes) return content;
	return content.subarray(content.length - keepBytes);
}
/** местное время ISO Форма (Смещение хвостовой ленты, Если `2026-11-11T16:40:58.123+08:00`): Журналы необходимо читать в соответствии с часовым поясом пользователя..  */
function localIso(now) {
	const pad = (value, width = 2) => String(Math.abs(Math.floor(value))).padStart(width, "0");
	const offsetMin = -now.getTimezoneOffset();
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}${offsetMin >= 0 ? "+" : "-"}${pad(offsetMin / 60)}:${pad(offsetMin % 60)}`;
}
function formatLogLine(level, message, now) {
	return `${localIso(now)} [${level}] ${message}\n`;
}
function createFileLogger(options) {
	const file = options.file;
	const maxBytes = options.maxBytes ?? LOG_MAX_BYTES;
	const keepBytes = Math.max(0, Math.min(options.keepBytes ?? LOG_KEEP_BYTES, maxBytes));
	const flushMs = options.flushIntervalMs ?? LOG_FLUSH_MS;
	const threshold = Math.max(1, options.flushThreshold ?? LOG_FLUSH_LINES);
	const maxPending = Math.max(threshold, options.maxPending ?? LOG_MAX_PENDING);
	const debugEnabled = options.debugEnabled ?? false;
	const now = options.now ?? (() => new Date());
	let pending = [];
	let dropped$1 = 0;
	/** ушел pending, Текст, который еще не был зафиксирован в файле; Выход против. dispose Положитесь на него, чтобы написать.  */
	let activeChunk = "";
	let flushing = null;
	let disposed = false;
	/** Каталог создается только один раз (Первый раз flush время); Больше никаких повторных попыток после сбоя, Журнал автоматического перехода на более раннюю версию */
	let dirReady = null;
	const ensureDir = () => dirReady ?? (dirReady = mkdir(dirname(file), { recursive: true }).then(() => void 0).catch(() => void 0));
	/** Удалить текущий буфер (Содержит подсказку о переполнении); После удаления pending пусто, Вместо этого текст сохраняется у вызывающего абонента.  */
	const takePending = () => {
		const note = dropped$1 > 0 ? formatLogLine("warn", `Переполнение буфера журнала, Отбросить ${dropped$1} Статья`, now()) : "";
		const chunk = note + pending.join("");
		pending = [];
		dropped$1 = 0;
		return chunk;
	};
	/** Синхронное представление activeChunk; После отправки эта пачка текстов не имеет никакого отношения к памяти., Путь выхода не будет записываться повторно.  */
	const commit = () => {
		const chunk = activeChunk;
		activeChunk = "";
		if (!chunk) return;
		try {
			appendFileSync(file, chunk, "utf8");
		} catch {}
	};
	/** Выход против. dispose Общее дополнение; Возможно, каталог первого запуска еще не существует., Поэтому сначала создайте каталог синхронно.  */
	const flushSync = () => {
		activeChunk += takePending();
		if (!activeChunk) return;
		try {
			mkdirSync(dirname(file), { recursive: true });
		} catch {}
		commit();
	};
	const push = (level, message) => {
		if (level === "debug" && !debugEnabled) return;
		try {
			options.base?.[level]?.(message);
		} catch {}
		pending.push(formatLogLine(level, redactSensitive(String(message)), now()));
		if (pending.length > maxPending) {
			dropped$1 += pending.length - maxPending;
			pending.splice(0, pending.length - maxPending);
		}
		if (disposed) flushSync();
		else if (pending.length >= threshold) flush();
	};
	const flush = async () => {
		for (;;) {
			if (flushing) {
				await flushing;
				continue;
			}
			if (pending.length === 0) return;
			activeChunk = takePending();
			flushing = (async () => {
				await ensureDir();
				commit();
				try {
					const info = await stat(file);
					if (info.size > maxBytes) {
						const content = await readFile(file);
						if (!disposed) await writeFile(file, tailForTrim(content, keepBytes));
					}
				} catch {}
			})().finally(() => {
				flushing = null;
			});
			await flushing;
		}
	};
	const timer = setInterval(() => {
		flush();
	}, flushMs);
	timer.unref?.();
	const onExit = () => flushSync();
	process.once("exit", onExit);
	return {
		file,
		isFileLogger: true,
		info: (message) => push("info", message),
		warn: (message) => push("warn", message),
		error: (message) => push("error", message),
		debug: (message) => push("debug", message),
		flush,
		dispose() {
			if (disposed) return;
			disposed = true;
			clearInterval(timer);
			process.removeListener("exit", onExit);
			flushSync();
		}
	};
}
/**
* Экспорт по умолчанию на уровне модуля——Не могу понять `ctx.logger` используется как чистый модуль (./config, ./chat, ./whisper). 
*
* Эти модули представляют собой чистые функции., Не должно быть по одному сигналу тревоги в подписи. logger, Но их warn Пользователи настольных компьютеров также могут
* Виденные подсказки. Хост apply В начале `setDefaultLogger(log)`, сразу после `defaultLog('warn', ...)`; 
* Одиночный тест или очень ранняя стадия нет Вернуться, когда logger Валера 2 console, Поведение не изменилось. 
*/
let defaultLogger = null;
function setDefaultLogger(logger) {
	defaultLogger = logger;
}
function defaultLog(level, message) {
	const sink = defaultLogger?.[level];
	if (sink) {
		sink.call(defaultLogger, message);
		return;
	}
	if (level === "debug") {
		if (process.env.DSH_PET_LOG_DEBUG === "1") console.debug(message);
		return;
	}
	if (level === "info") console.info(message);
	else if (level === "warn") console.warn(message);
	else console.error(message);
}

//#endregion
//#region src/host/config/constants.ts
/** Белый список углов локаций */
const CORNERS = [
	"top-left",
	"top-right",
	"bottom-left",
	"bottom-right"
];
const CORNER_SET = new Set(CORNERS);
const PET_DISPLAY_SET = new Set(PET_DISPLAYS);
const FONT_FAMILY_SET = new Set(FONT_PRESETS.map((preset) => preset.id));
const ID_FORBIDDEN = /[\\/:\x00-\x1f]/;
const MAX_PET_ID_LENGTH = 64;
function isValidPetId(value) {
	if (value === "." || value === "..") return false;
	return value !== "" && value.length <= MAX_PET_ID_LENGTH && !ID_FORBIDDEN.test(value);
}
const DIALOGUE_MODE_MAX_SECONDS = 60;
const GLOBAL_DEFAULT_KEYS = [
	"physics",
	"animationWeights",
	"font",
	"confineToScreen",
	"voiceEnabled",
	"voiceName",
	"voiceVolume",
	"dialogueModeSeconds",
	"voiceWhisperEnabled",
	"voiceTodoEnabled",
	"voiceNotifyEnabled",
	"speechProvider",
	"balanceProvider",
	"whisperImageEnabled",
	"chatImageEnabled",
	"chatAnimationEnabled",
	"chatImageLimit",
	"notePanelScale",
	"chatMemoryRounds",
	"avatarPreset",
	"skinPack",
	"memory",
	"whisperModel",
	"chatModel",
	"eventsRefreshSec"
];
/** Уже предупрежден Файл:поле (Дедупликация внутри процесса: Сигнал тревоги только один раз по одной и той же проблеме, Избегайте обновления экрана при каждом запросе.; Перезагрузка, сброс) */
const warnedKeys = new Set();
function warnOnce(key, message) {
	if (warnedKeys.has(key)) return;
	warnedKeys.add(key);
	defaultLog("warn", "dsh-pet: " + message);
}

//#endregion
//#region src/host/config/jsonc.ts
/** Удалить только те, которые находятся за пределами строки JSONC Комментарии, Сохранять экранирование строк, Новая строка и соседние строки разделение JSON token Валера 3.  */
function stripJsonc(src) {
	let out = "";
	let inString = false;
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (inString) {
			out += ch;
			if (ch === "\\" && i + 1 < src.length) out += src[++i];
			else if (ch === "\"") inString = false;
		} else if (ch === "\"") {
			inString = true;
			out += ch;
		} else if (ch === "/" && src[i + 1] === "/") {
			out += " ";
			while (i + 1 < src.length && src[i + 1] !== "\r" && src[i + 1] !== "\n") i++;
		} else if (ch === "/" && src[i + 1] === "*") {
			const end = src.indexOf("*/", i + 2);
			if (end === -1) throw new SyntaxError("Unterminated JSONC block comment");
			out += src.slice(i, end + 2).replace(/[^\r\n]/g, " ");
			i = end + 1;
		} else out += ch;
	}
	return out.trim();
}
function readJsonc(path) {
	try {
		const raw = JSON.parse(stripJsonc(readFileSync(path, "utf8")));
		return raw && typeof raw === "object" ? raw : void 0;
	} catch {
		return void 0;
	}
}
function readUserConfig(paths) {
	const file = effectiveUserFile(paths);
	return file ? readJsonc(file) : void 0;
}
function userConfigUnparsable(paths) {
	const file = effectiveUserFile(paths);
	return file !== void 0 && readJsonc(file) === void 0;
}
function effectiveUserFile(paths) {
	if (existsSync(paths.userFile)) return paths.userFile;
	if (paths.legacyUserFile && existsSync(paths.legacyUserFile)) return paths.legacyUserFile;
	return void 0;
}

//#endregion
//#region src/shared/constants.ts
const HIT_BOX = {
	x0: 200,
	y0: 50,
	x1: 440,
	y1: 335
};
const ROUTE_SEGMENT = "/dsh-pet-7340";
function mountPrefixOf(baseURI) {
	if (baseURI === void 0 || baseURI === "") return "";
	try {
		const url = new URL(baseURI);
		if (url.protocol !== "http:" && url.protocol !== "https:") return "";
		return url.pathname.replace(/\/+$/, "");
	} catch {
		return "";
	}
}
function routePathOf(baseURI) {
	return mountPrefixOf(baseURI) + ROUTE_SEGMENT;
}
const ROUTE_PATH = routePathOf(typeof document === "undefined" ? void 0 : document.baseURI);

//#endregion
//#region src/shared/pet-size.ts
/** Отношение ширины символа к ширине рамки; Обратный ход из хитбокса (240/640), Не пишите еще где-нибудь 0.375.  */
const BODY_WIDTH_RATIO = (HIT_BOX.x1 - HIT_BOX.x0) / 640;
const SIZE_PERCENT_MIN = 1;
const SIZE_PERCENT_DEFAULT = 20;
function isValidSizePercent(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= SIZE_PERCENT_MIN;
}

//#endregion
//#region src/host/config/validate.ts
/** Количество слотов для встроенной игровой анимации: `animations.baifan` Должно быть ровно столько (Приказ представляет собой игровой контракт., См. shared/types Валера Animations).  */
const ACTIVITY_SLOTS = 5;
/** Максимальная длина покрытия города погодой: Независимо от того, насколько оно длинное, это не может быть названием места..  */
const ENVIRONMENT_CITY_MAX_LENGTH = 32;
/** Поставщик услуг Максимальная длина id Валера 4: Для регистрации требуются строчные буквы kebab-case, Сколько бы времени ни прошло, оно не может быть прежним id.  */
const PROVIDER_ID_MAX_LENGTH = 64;
/** Вспомнить имя протокола: Только признавать `scheme` сам, Не принимать всю статью URL——Этот элемент конфигурации не может стать«Откройте любой URL»переключатель.  */
const REVEAL_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]{0,31}$/;
/** Проверка пула имен анимации: Каждый элемент массива должен быть непустой строкой; Метод объединения пустого массива (= Эта функция отключена).  */
function animNamePoolValid(value) {
	return Array.isArray(value) && value.every((name$1) => typeof name$1 === "string" && name$1.length > 0);
}
/** animations Проверка целостности сегмента (и старые assertAnimationsHost Тот же набор правил; Нет 3 throw, Незаконный возврат false) */
function animationsValid(a) {
	if (!a || typeof a !== "object") return false;
	const anims = a;
	for (const key of [
		"idle",
		"turn",
		"drag",
		"clicks"
	]) if (!Array.isArray(anims[key])) return false;
	const moves = anims.moves;
	if (!moves || typeof moves !== "object" || typeof moves.default !== "object" || moves.default === null || !Array.isArray(moves.actions)) return false;
	if (!Array.isArray(anims.categories)) return false;
	const ev = anims.events;
	if (!ev || typeof ev !== "object" || Array.isArray(ev)) return false;
	const evEntries = ev;
	for (const pool of Object.values(evEntries)) {
		if (!Array.isArray(pool) || pool.length === 0) return false;
		for (const slot of pool) if (typeof slot === "string") {
			if (slot.length === 0) return false;
		} else if (Array.isArray(slot)) {
			if (slot.length === 0) return false;
			for (const name$1 of slot) if (typeof name$1 !== "string" || name$1.length === 0) return false;
		} else return false;
	}
	const balance = evEntries.balance;
	if (!Array.isArray(balance) || balance.length === 0) return false;
	if (anims.baifan !== void 0 && !activitySlotsValid(anims.baifan)) return false;
	if (anims.impacts !== void 0 && !animNamePoolValid(anims.impacts)) return false;
	return anims.sleep === void 0 || sleepValid(anims.sleep);
}
/** sleep Проверка сегмента: Непустой массив, В каждом наборе должен быть непустой start / loop / end Массив строк. 
*  Незаписанное, выпущено вызывающим абонентом (Необязательные поля); Здесь мы имеем дело только с«написал»форма 2.  */
function sleepValid(value) {
	if (!Array.isArray(value) || value.length === 0) return false;
	for (const set of value) {
		if (!set || typeof set !== "object" || Array.isArray(set)) return false;
		const entry = set;
		for (const phase of [
			"start",
			"loop",
			"end"
		]) {
			const pool = entry[phase];
			if (!Array.isArray(pool) || pool.length === 0) return false;
			for (const name$1 of pool) if (typeof name$1 !== "string" || name$1.length === 0) return false;
		}
	}
	return true;
}
/** baifan Проверка сегмента: Точно {@link ACTIVITY_SLOTS} непустые имена анимаций. 
*  Писать меньше или больше запрещено.——Доступ к слоту по индексу, Единственное, чего не хватает, так это отсутствия анимации, которую можно было бы воспроизвести в этот момент..  */
function activitySlotsValid(value) {
	if (!Array.isArray(value) || value.length !== ACTIVITY_SLOTS) return false;
	return value.every((name$1) => typeof name$1 === "string" && name$1.length > 0);
}
/** animationWeights Проверка сегмента (idle/turn/move Три неотрицательных числа) */
function weightsValid(w) {
	if (!w || typeof w !== "object") return false;
	const weights = w;
	for (const key of [
		"idle",
		"turn",
		"move"
	]) {
		const v = Number(weights[key]);
		if (!Number.isFinite(v) || v < 0) return false;
	}
	return true;
}
function physicsValid(value) {
	if (!value || typeof value !== "object") return false;
	const p = value;
	const g = Number(p.gravity);
	const r = Number(p.restitution);
	const f = Number(p.groundFriction);
	const tp = Number(p.throwPower);
	return Number.isFinite(g) && g >= 0 && Number.isFinite(r) && r >= 0 && r <= 1 && Number.isFinite(f) && f >= 0 && typeof p.ceilingBounce === "boolean" && Number.isFinite(tp) && tp > 0 && typeof p.petCollision === "boolean" && (p.hapticEnabled === void 0 || typeof p.hapticEnabled === "boolean") && (p.tiltGravity === void 0 || typeof p.tiltGravity === "boolean") && (p.shakeThrow === void 0 || typeof p.shakeThrow === "boolean") && (p.dragSpring === void 0 || typeof p.dragSpring === "boolean") && (p.impactAnimEnabled === void 0 || typeof p.impactAnimEnabled === "boolean") && (p.flightTilt === void 0 || typeof p.flightTilt === "boolean");
}
function fontValid(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const f = value;
	if (typeof f.family !== "string" || !FONT_FAMILY_SET.has(f.family)) return false;
	const size = Number(f.size);
	if (!Number.isFinite(size) || size < FONT_SIZE_MIN || size > FONT_SIZE_MAX) return false;
	return typeof f.followPet === "boolean";
}
function memoryValid(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const memory = value;
	if (typeof memory.provider !== "string" || memory.provider.trim() === "") return false;
	const conf = memory.powercontext;
	if (!conf || typeof conf !== "object" || Array.isArray(conf)) return false;
	const pc = conf;
	if (typeof pc.endpoint !== "string" || !/^https?:\/\/\S+$/i.test(pc.endpoint.trim())) return false;
	return typeof pc.token === "string" && typeof pc.optimizeQuery === "boolean";
}
function modelSelectionValid(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const m = value;
	if (typeof m.provider !== "string" || typeof m.model !== "string") return false;
	return m.provider.trim() === "" === (m.model.trim() === "");
}
/** workStatusTexts Проверка сегмента: Двумерный массив——Каждый элемент внешнего слоя представляет собой непустой массив строк. (Копия механизма, Каждый файл может содержать несколько случайных предложений.); Пустой массив недоступен */
function workStatusTextsValid(value) {
	if (!Array.isArray(value) || value.length === 0) return false;
	for (const group of value) {
		if (!Array.isArray(group) || group.length === 0) return false;
		for (const text of group) if (typeof text !== "string" || text.length === 0) return false;
	}
	return true;
}
function topFieldValid(key, value) {
	switch (key) {
		case "whisperPrompt": return typeof value === "string" && value.length > 0;
		case "chatMemoryRounds": {
			const n = Number(value);
			return Number.isFinite(n) && n >= 0;
		}
		case "chatImageLimit": {
			const n = Number(value);
			return Number.isFinite(n) && n >= 0;
		}
		case "notePanelScale": {
			const n = Number(value);
			return Number.isFinite(n) && n > 0;
		}
		case "notificationsEnabled": return typeof value === "boolean";
		case "notifyWhenFocused": return typeof value === "boolean";
		case "clickSoundEnabled": return typeof value === "boolean";
		case "nameTooltipEnabled": return typeof value === "boolean";
		case "automationSilent": return typeof value === "boolean";
		case "whisperImageEnabled": return typeof value === "boolean";
		case "voiceEnabled": return typeof value === "boolean";
		case "voiceName": return typeof value === "string" && VOICE_ID_PATTERN.test(value);
		case "voiceVolume": return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
		case "dialogueModeSeconds": return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= DIALOGUE_MODE_MAX_SECONDS;
		case "voiceWhisperEnabled": return typeof value === "boolean";
		case "voiceTodoEnabled": return typeof value === "boolean";
		case "voiceNotifyEnabled": return typeof value === "boolean";
		case "speechProvider": return typeof value === "string" && value.trim().length > 0;
		case "balanceProvider": return typeof value === "string" && value.trim() === value && value.length <= PROVIDER_ID_MAX_LENGTH;
		case "memory": return memoryValid(value);
		case "environmentCity": return typeof value === "string" && value.trim().length <= ENVIRONMENT_CITY_MAX_LENGTH;
		case "revealScheme": return typeof value === "string" && REVEAL_SCHEME_PATTERN.test(value);
		case "chatImageEnabled": return typeof value === "boolean";
		case "chatAnimationEnabled": return typeof value === "boolean";
		case "confineToScreen": return typeof value === "boolean";
		case "trayEnabled": return typeof value === "boolean";
		case "animations": return animationsValid(value);
		case "menu": return menuValid(value);
		case "animationWeights": return weightsValid(value);
		case "eventsRefreshSec": return eventsRefreshSecValid(value);
		case "physics": return physicsValid(value);
		case "font": return fontValid(value);
		case "whisperModel":
		case "chatModel": return modelSelectionValid(value);
		case "workStatusTexts": return workStatusTextsValid(value);
		case "sleepRefuseTexts":
		case "sleepStartTexts":
		case "sleepEndTexts": {
			if (!Array.isArray(value) || value.length === 0) return false;
			return value.every((text) => typeof text === "string" && text.length > 0);
		}
		default: return true;
	}
}
/**
* Проверка выбранного поля меню первого уровня: Массив строк, Элемент не пустой. 
*
* Проверяются только фигуры, но не ключи Клавиша: известна только тогда, когда каждый игрок пытается составить меню. (В настольной версии есть элементы, недоступные в веб-версии.), 
* Неизвестные ключи игнорируются потребителем.——Ввод неправильного ключа не должен приводить к откату всей конфигурации.. 
*/
function menuValid(value) {
	if (!Array.isArray(value)) return false;
	return value.every((item) => typeof item === "string" && item.trim() !== "");
}
/**
* eventsRefreshSec Проверка сегмента: Название события → Интервал в секундах (Положительное конечное число). 
* Это все поле замены: Недостающие ключи оставлены потребителям. (1800 / 300), Перезаписанные ключи остаются нетронутыми; Пустые объекты допустимы. 
*/
function eventsRefreshSecValid(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	for (const v of Object.values(value)) {
		const n = Number(v);
		if (!Number.isFinite(n) || n <= 0) return false;
	}
	return true;
}

//#endregion
//#region src/host/config/merge.ts
function packBase(base, mainOverlay) {
	if (!mainOverlay) return base;
	let out;
	for (const key of GLOBAL_DEFAULT_KEYS) {
		const own$1 = mainOverlay[key];
		if (own$1 === void 0 || !topFieldValid(key, own$1)) continue;
		out ?? (out = { ...base });
		out[key] = own$1;
	}
	return out ?? base;
}
function mergeEntry(base, overlay, label, basePets, seenIds) {
	const out = {};
	for (const key of Object.keys(base)) {
		if (key === "pets") {
			out.pets = mergePets(basePets, overlay?.[key], label, seenIds);
			continue;
		}
		const own$1 = overlay ? overlay[key] : void 0;
		if (own$1 === void 0) {
			out[key] = base[key];
			continue;
		}
		if (!topFieldValid(key, own$1)) {
			warnOnce(`${label}:${key}`, `«${label}»Валера ${key} Незаконно, принял значение по умолчанию`);
			out[key] = base[key];
			continue;
		}
		out[key] = own$1;
	}
	return out;
}
/** pets Объединение массивов: Файл не записывается/пусто 2 → Список по умолчанию; Слияние экземпляров (Отсутствует поле → Встроенная настройка по умолчанию pets[0], Тишина).  */
function mergePets(basePets, raw, label, seenIds) {
	const basePet = basePets[0] ?? {};
	if (!Array.isArray(raw) || raw.length === 0) {
		warnOnce(`${label}:pets`, `«${label}»Валера pets отсутствует или пусто, Список питомцев по умолчанию взят`);
		return basePets;
	}
	const out = [];
	for (const item of raw) {
		const pet = mergePet(basePet, item, label, seenIds);
		if (pet) out.push(pet);
	}
	if (out.length === 0) {
		warnOnce(`${label}:pets`, `«${label}»Валера pets Все пропущено (id Незаконно/Повторить/Конфликт), Список питомцев по умолчанию взят`);
		return basePets;
	}
	return out;
}
/** Поле экземпляра домашнего животного принимает номер; отсутствует → Тихий умолчанию (Структурная нормальность); Явно написано, но незаконно → Тревога + По умолчанию */
function petNumber(own$1, def, min, label, field, id) {
	const n = Number(own$1);
	if (own$1 !== void 0 && own$1 !== null && Number.isFinite(n) && n >= min) return n;
	if (own$1 !== void 0 && own$1 !== null) warnOnce(`${label}:${field}:${id}`, `Питомец«${id}»Валера ${field} Незаконно, принял значение по умолчанию`);
	return Number(def);
}
/** Уровень экземпляра sizePercent: Удаление ключа только после записи допустимого значения; Ни ключ по умолчанию, ни ключ за пределами границ не будут удалены., Сторона рендеринга обрабатывается по умолчанию. 
*  Не заполняйте значение по умолчанию——Компенсируйте это.«Нетронутый»становится явным при сохранении, Конфигурационный файл возникает из воздуха, и непоследовательная форма без пользовательского слоя.  */
function petSizePercentField(own$1, def, label, id) {
	const value = own$1 ?? def;
	if (value === void 0 || value === null) return {};
	if (isValidSizePercent(value)) return { sizePercent: value };
	warnOnce(`${label}:sizePercent:${id}`, `Питомец«${id}»Валера sizePercent Незаконно (должно быть не менее ${SIZE_PERCENT_MIN} числа), игнорируется (По умолчанию 2 ${SIZE_PERCENT_DEFAULT} Обработка)`);
	return {};
}
/** Поле экземпляра домашнего животного принимает логическое значение; отсутствует → Тихий умолчанию; Явно написано, но незаконно → Тревога + По умолчанию */
/** Размер окна реплик (эталонная ширина в px): только reply-облачка, независимо от размера питомца. По умолчанию 460. */
function petReplySizeField(own$1, def, label, id) {
	const fallback = Number(def);
	const safe = Number.isFinite(fallback) && fallback >= 120 && fallback <= 1000 ? fallback : 460;
	if (own$1 === void 0 || own$1 === null) return { replySize: safe };
	const n = Number(own$1);
	if (Number.isFinite(n) && n >= 120 && n <= 1000) return { replySize: n };
	warnOnce(`${label}:replySize:${id}`, `Питомец«${id}»Валера replySize Незаконно (нужно 120–1000), принято значение по умолчанию ${safe}`);
	return { replySize: safe };
}
function petBool(own$1, def, label, field, id) {
	if (typeof own$1 === "boolean") return own$1;
	if (own$1 !== void 0 && own$1 !== null) warnOnce(`${label}:${field}:${id}`, `Питомец«${id}»Валера ${field} Незаконно, принял значение по умолчанию`);
	return Boolean(def);
}
/** Перечисление белого списка полей экземпляра домашнего животного; отсутствует → Тихий умолчанию; Явно написано, но незаконно → Тревога + По умолчанию */
function petEnum(own$1, set, def, label, field, id) {
	if (typeof own$1 === "string" && set.has(own$1)) return own$1;
	if (own$1 !== void 0 && own$1 !== null) warnOnce(`${label}:${field}:${id}`, `Питомец«${id}»Валера ${field} Незаконно, принял значение по умолчанию`);
	return typeof def === "string" ? def : "";
}
/** Экземпляр → Пример готового продукта (id Должен быть собственным и уникальным во всем мире.; Остальные поля не пишутся Домашнее животное/Незаконно → По умолчанию + Тревога) */
function mergePet(base, raw, label, seenIds) {
	const p = raw && typeof raw === "object" ? raw : {};
	const id = typeof p.id === "string" ? p.id.trim() : "";
	if (!isValidPetId(id) || seenIds.has(id)) {
		warnOnce(`${label}:id:${id || "(пусто 2)"}`, `«${label}»Валера 5 id«${id || "(пусто 2)"}»Незаконно, Дублируется или уже существует, Этот экземпляр пропущен`);
		return null;
	}
	seenIds.add(id);
	const rawName = typeof p.name === "string" ? p.name.trim() : "";
	const name$1 = rawName || id;
	if (!rawName) warnOnce(`${label}:name:${id}`, `Питомец«${id}»Отсутствует name, нажата Слияние id Обработка`);
	const basePos = base.position && typeof base.position === "object" ? base.position : {};
	const ownPos = p.position && typeof p.position === "object" ? p.position : {};
	return {
		id,
		name: name$1,
		size: petNumber(p.size, base.size, 1, label, "size", id),
		...petSizePercentField(p.sizePercent, base.sizePercent, label, id),
		...petReplySizeField(p.replySize, base.replySize, label, id),
		balanceEnabled: petBool(p.balanceEnabled, base.balanceEnabled, label, "balanceEnabled", id),
		whisperEnabled: petBool(p.whisperEnabled, base.whisperEnabled, label, "whisperEnabled", id),
		workStatusEnabled: petBool(p.workStatusEnabled, base.workStatusEnabled, label, "workStatusEnabled", id),
		fixedEnabled: petBool(p.fixedEnabled, base.fixedEnabled, label, "fixedEnabled", id),
		display: petEnum(p.display, PET_DISPLAY_SET, base.display, label, "display", id),
		position: {
			corner: petEnum(ownPos.corner, CORNER_SET, basePos.corner, label, "position.corner", id),
			marginX: petNumber(ownPos.marginX, basePos.marginX, -Infinity, label, "position.marginX", id),
			marginY: petNumber(ownPos.marginY, basePos.marginY, -Infinity, label, "position.marginY", id)
		},
		...petPersonaField(p.whisperPrompt, label, id)
	};
}
/**
* Уровень экземпляра whisperPrompt Валера 6: написал непустую строку → Оставьте всё как есть; В противном случае возвращает пустой объект (Этот ключ не отображается). 
* Явно написанный нестроковый код (Номер/объект/Логическое значение)считается ошибкой конфигурации. → Предупредить один раз и игнорировать (Резервная запись), и petNumber Тот же калибр. 
*/
function petPersonaField(own$1, label, id) {
	if (typeof own$1 === "string") return own$1.trim() === "" ? {} : { whisperPrompt: own$1 };
	if (own$1 !== void 0 && own$1 !== null) warnOnce(`${label}:whisperPrompt:${id}`, `Питомец«${id}»Валера whisperPrompt Незаконно, игнорируется (Вернуть вводимый символ)`);
	return {};
}

//#endregion
//#region src/host/config/read.ts
function migrateUserConfig(paths, log) {
	const legacy = paths.legacyUserFile;
	if (!legacy || !existsSync(legacy) || existsSync(paths.userFile)) return false;
	try {
		renameSync(legacy, paths.userFile);
	} catch {
		return false;
	}
	log?.(`Конфигурация пользователя перенесена в JSONC: ${legacy} → ${paths.userFile}`);
	return true;
}
/** Сканировать pet/ Оглавление: <имя>-config.(json|jsonc) → запись (Сортировать по имени файла) */
function scanPetFiles(petDir) {
	let entries;
	try {
		entries = readdirSync(petDir, { withFileTypes: true });
	} catch {
		return [];
	}
	return entries.filter((e) => e.isFile()).map((e) => e.name).filter((name$1) => /^.+?-config\.(json|jsonc)$/.test(name$1)).sort().map((name$1) => ({
		prefix: name$1.replace(/-config\.(json|jsonc)$/, ""),
		path: join(petDir, name$1)
	}));
}
function readPetConfigEntry(paths, entry) {
	const hit = scanPetFiles(paths.petDir).find((f) => f.prefix === entry);
	return hit ? {
		path: hit.path,
		raw: readJsonc(hit.path)
	} : void 0;
}
/** Перевести сохранённый голос старой Валеры (Edge/DeepSeek) на Silero-пресет, не переписывая остальной JSONC. */
function migrateValeraVoiceConfig(paths, log) {
	let file;
	try { file = effectiveUserFile(paths); } catch { return false; }
	if (!file || !existsSync(file)) return false;
	const parsed = readJsonc(file);
	if (!parsed || typeof parsed !== "object" || typeof parsed.voiceName !== "string") return false;
	const migrated = migrateVoiceName(parsed.voiceName);
	if (!migrated.changed) return false;
	let raw;
	try { raw = readFileSync(file, "utf8"); } catch { return false; }
	const re = /("voiceName"\s*:\s*)"[^"\r\n]*"/;
	if (!re.test(raw)) return false;
	const next = raw.replace(re, (_, prefix) => prefix + JSON.stringify(migrated.to));
	try {
		writeFileSync(file, next, "utf8");
		log?.(`Голос Валеры переведён на Silero: ${migrated.from} → ${migrated.to}`);
		return true;
	} catch { return false; }
}
function readAllConfig(paths) {
	const base = readJsonc(paths.defaultFile);
	if (!base) throw new Error("dsh-pet: Встроенная конфигурация по умолчанию отсутствует или ее не удается проанализировать. (Поврежденная установка): " + paths.defaultFile);
	const basePets = Array.isArray(base.pets) ? base.pets : [];
	const seenIds = new Set();
	const out = {};
	const userFile = effectiveUserFile(paths);
	const mainOverlay = userFile ? readJsonc(userFile) : void 0;
	if (userFile && !mainOverlay) warnOnce("file:" + userFile, "Не удалось разрешить основную конфигурацию пользователя., Обработано как отсутствие пользовательской конфигурации: " + userFile);
	out.main = mergeEntry(base, mainOverlay, "main-config.jsonc", basePets, seenIds);
	try { out.main.voiceName = migrateVoiceName(out.main.voiceName).to; } catch {}
	const filePetBase = packBase(base, mainOverlay);
	for (const file of scanPetFiles(paths.petDir)) {
		const parsed = readJsonc(file.path);
		if (!parsed) {
			warnOnce("file:" + file.path, "Не удалось проанализировать конфигурацию файла pet., пропущено: " + file.path);
			continue;
		}
		out[file.prefix] = mergeEntry(filePetBase, parsed, file.prefix + "-config.json", basePets, seenIds);
	}
	return out;
}
function readDefaultConfig(paths) {
	const base = readJsonc(paths.defaultFile);
	if (!base) throw new Error("dsh-pet: Встроенная конфигурация по умолчанию отсутствует или ее не удается проанализировать. (Поврежденная установка): " + paths.defaultFile);
	return base;
}
function flattenPetList(merged) {
	const out = [];
	for (const conf of Object.values(merged)) if (Array.isArray(conf?.pets)) out.push(...conf.pets);
	return out;
}
function findPetInstance(merged, petId) {
	for (const [entry, conf] of Object.entries(merged)) {
		const pets = Array.isArray(conf?.pets) ? conf.pets : [];
		const found = pets.find((p) => String(p.id) === petId);
		if (found) return {
			entry,
			conf,
			pet: found
		};
	}
	return void 0;
}

//#endregion
//#region src/host/config/save.ts
function saveUserConfig(raw, existing) {
	const o = raw && typeof raw === "object" ? raw : {};
	const arr = Array.isArray(o.pets) ? o.pets : null;
	if (!arr || !arr.length) return null;
	const out = [];
	const seenIds = new Set();
	for (const p of arr) {
		if (!p || typeof p !== "object") return null;
		const pp = p;
		const id = typeof pp.id === "string" ? pp.id.trim() : "";
		if (!isValidPetId(id) || seenIds.has(id)) return null;
		seenIds.add(id);
		const size = Number(pp.size);
		if (!Number.isFinite(size) || size <= 0) return null;
		const sizePercent = pp.sizePercent;
		if (sizePercent !== void 0 && sizePercent !== null && !isValidSizePercent(sizePercent)) return null;
		let replySize;
		if (pp.replySize !== void 0 && pp.replySize !== null) {
			const n = Number(pp.replySize);
			if (!Number.isFinite(n) || n < 120 || n > 1000) return null;
			replySize = n;
		}
		let name$1 = typeof pp.name === "string" ? pp.name.trim() : "";
		if (!name$1) {
			defaultLog("warn", `dsh-pet: pet«${id}»Отсутствует name, Нажата по умолчанию ${id} (Питомец id)Обработка`);
			name$1 = id;
		}
		const balanceEnabled = pp.balanceEnabled;
		if (typeof balanceEnabled !== "boolean") return null;
		const whisperEnabled = pp.whisperEnabled;
		if (whisperEnabled !== void 0 && typeof whisperEnabled !== "boolean") return null;
		const workStatusEnabled = pp.workStatusEnabled;
		if (workStatusEnabled !== void 0 && typeof workStatusEnabled !== "boolean") return null;
		const fixedEnabled = pp.fixedEnabled;
		if (fixedEnabled !== void 0 && typeof fixedEnabled !== "boolean") return null;
		const display = String(pp.display ?? "");
		if (!PET_DISPLAY_SET.has(display)) return null;
		const pos = pp.position && typeof pp.position === "object" ? pp.position : {};
		const corner = String(pos.corner ?? "");
		if (!CORNER_SET.has(corner)) return null;
		const marginX = Number(pos.marginX);
		const marginY = Number(pos.marginY);
		if (!Number.isFinite(marginX) || !Number.isFinite(marginY)) return null;
		const rawPersona = pp.whisperPrompt;
		if (rawPersona !== void 0 && rawPersona !== null && typeof rawPersona !== "string") return null;
		const persona = typeof rawPersona === "string" ? rawPersona.trim() : "";
		const pet = {
			id,
			name: name$1,
			size,
			balanceEnabled,
			whisperEnabled,
			workStatusEnabled,
			fixedEnabled,
			display,
			position: {
				corner,
				marginX,
				marginY
			}
		};
		if (persona) pet.whisperPrompt = persona;
		if (sizePercent !== void 0 && sizePercent !== null) pet.sizePercent = sizePercent;
		if (replySize !== void 0) pet.replySize = replySize;
		out.push(pet);
	}
	const ne = o.notificationsEnabled;
	if (ne !== void 0 && typeof ne !== "boolean") return null;
	const nwf = o.notifyWhenFocused;
	if (nwf !== void 0 && typeof nwf !== "boolean") return null;
	const cse = o.clickSoundEnabled;
	if (cse !== void 0 && typeof cse !== "boolean") return null;
	const nte = o.nameTooltipEnabled;
	if (nte !== void 0 && typeof nte !== "boolean") return null;
	const aus = o.automationSilent;
	if (aus !== void 0 && typeof aus !== "boolean") return null;
	const mn = o.menu;
	if (mn !== void 0 && !topFieldValid("menu", mn)) return null;
	const wie = o.whisperImageEnabled;
	if (wie !== void 0 && typeof wie !== "boolean") return null;
	const cie = o.chatImageEnabled;
	if (cie !== void 0 && typeof cie !== "boolean") return null;
	const cae = o.chatAnimationEnabled;
	if (cae !== void 0 && typeof cae !== "boolean") return null;
	const cts = o.confineToScreen;
	if (cts !== void 0 && typeof cts !== "boolean") return null;
	const ve = o.voiceEnabled;
	if (ve !== void 0 && typeof ve !== "boolean") return null;
	const vn = o.voiceName;
	if (vn !== void 0 && !topFieldValid("voiceName", vn)) return null;
	const sp = o.speechProvider;
	if (sp !== void 0 && !topFieldValid("speechProvider", sp)) return null;
	const bp = o.balanceProvider;
	if (bp !== void 0 && !topFieldValid("balanceProvider", bp)) return null;
	const mem = o.memory;
	if (mem !== void 0 && !topFieldValid("memory", mem)) return null;
	const ec = o.environmentCity;
	if (ec !== void 0 && !topFieldValid("environmentCity", ec)) return null;
	const vv = o.voiceVolume;
	if (vv !== void 0 && !topFieldValid("voiceVolume", vv)) return null;
	const dms = o.dialogueModeSeconds;
	if (dms !== void 0 && !topFieldValid("dialogueModeSeconds", dms)) return null;
	const vwe = o.voiceWhisperEnabled;
	if (vwe !== void 0 && !topFieldValid("voiceWhisperEnabled", vwe)) return null;
	const vte = o.voiceTodoEnabled;
	if (vte !== void 0 && !topFieldValid("voiceTodoEnabled", vte)) return null;
	const vne = o.voiceNotifyEnabled;
	if (vne !== void 0 && !topFieldValid("voiceNotifyEnabled", vne)) return null;
	const te = o.trayEnabled;
	if (te !== void 0 && typeof te !== "boolean") return null;
	const ph = o.physics;
	if (ph !== void 0 && !physicsValid(ph)) return null;
	const aw = o.animationWeights;
	if (aw !== void 0 && !topFieldValid("animationWeights", aw)) return null;
	const fo = o.font;
	if (fo !== void 0 && !fontValid(fo)) return null;
	const wm = o.whisperModel;
	if (wm !== void 0 && !modelSelectionValid(wm)) return null;
	const cm = o.chatModel;
	if (cm !== void 0 && !modelSelectionValid(cm)) return null;
	const cmr = o.chatMemoryRounds;
	if (cmr !== void 0 && !topFieldValid("chatMemoryRounds", cmr)) return null;
	const cil = o.chatImageLimit;
	if (cil !== void 0 && !topFieldValid("chatImageLimit", cil)) return null;
	const nps = o.notePanelScale;
	if (nps !== void 0 && !topFieldValid("notePanelScale", nps)) return null;
	const avp = o.avatarPreset;
	if (avp !== void 0 && typeof avp !== "string") return null;
	const cleanAvatarPreset = normalizeSkinValue(avp) || "sticker-20";
	const spk = o.skinPack;
	if (spk !== void 0 && typeof spk !== "string") return null;
	const cleanSkinPack = normalizePackValue(spk);
	const cleanModel = (v) => ({
		provider: String(v.provider).trim(),
		model: String(v.model).trim()
	});
	const cleanWeights = (v) => ({
		idle: Number(v.idle),
		turn: Number(v.turn),
		move: Number(v.move)
	});
	const cleanMemory = (v) => {
		const pc = v.powercontext ?? {};
		return {
			provider: String(v.provider).trim(),
			powercontext: {
				endpoint: String(pc.endpoint).trim(),
				token: String(pc.token).trim(),
				optimizeQuery: pc.optimizeQuery === true
			}
		};
	};
	const outConfig = { pets: out };
	if (ne !== void 0) outConfig.notificationsEnabled = ne;
	if (nwf !== void 0) outConfig.notifyWhenFocused = nwf;
	if (cse !== void 0) outConfig.clickSoundEnabled = cse;
	if (nte !== void 0) outConfig.nameTooltipEnabled = nte;
	if (aus !== void 0) outConfig.automationSilent = aus;
	if (mn !== void 0) outConfig.menu = mn;
	if (wie !== void 0) outConfig.whisperImageEnabled = wie;
	if (cie !== void 0) outConfig.chatImageEnabled = cie;
	if (cae !== void 0) outConfig.chatAnimationEnabled = cae;
	if (cts !== void 0) outConfig.confineToScreen = cts;
	if (ve !== void 0) outConfig.voiceEnabled = ve;
	if (vn !== void 0) outConfig.voiceName = vn;
	if (vv !== void 0) outConfig.voiceVolume = vv;
	if (dms !== void 0) outConfig.dialogueModeSeconds = dms;
	if (vwe !== void 0) outConfig.voiceWhisperEnabled = vwe;
	if (vte !== void 0) outConfig.voiceTodoEnabled = vte;
	if (vne !== void 0) outConfig.voiceNotifyEnabled = vne;
	if (sp !== void 0) outConfig.speechProvider = sp;
	if (bp !== void 0) outConfig.balanceProvider = bp;
	if (mem !== void 0) outConfig.memory = cleanMemory(mem);
	if (ec !== void 0) outConfig.environmentCity = String(ec).trim();
	if (te !== void 0) outConfig.trayEnabled = te;
	if (ph !== void 0) outConfig.physics = ph;
	if (aw !== void 0) outConfig.animationWeights = cleanWeights(aw);
	if (fo !== void 0) outConfig.font = fo;
	if (wm !== void 0) outConfig.whisperModel = cleanModel(wm);
	if (cm !== void 0) outConfig.chatModel = cleanModel(cm);
	if (cmr !== void 0) outConfig.chatMemoryRounds = Number(cmr);
	if (cil !== void 0) outConfig.chatImageLimit = Number(cil);
	if (nps !== void 0) outConfig.notePanelScale = Number(nps);
	const bodyOwned = new Set(["pets"]);
	if (avp !== void 0) { outConfig.avatarPreset = cleanAvatarPreset; bodyOwned.add("avatarPreset"); }
	if (spk !== void 0) { outConfig.skinPack = cleanSkinPack; bodyOwned.add("skinPack"); }
	if (ne !== void 0) bodyOwned.add("notificationsEnabled");
	if (nwf !== void 0) bodyOwned.add("notifyWhenFocused");
	if (cse !== void 0) bodyOwned.add("clickSoundEnabled");
	if (nte !== void 0) bodyOwned.add("nameTooltipEnabled");
	if (aus !== void 0) bodyOwned.add("automationSilent");
	if (mn !== void 0) bodyOwned.add("menu");
	if (wie !== void 0) bodyOwned.add("whisperImageEnabled");
	if (cie !== void 0) bodyOwned.add("chatImageEnabled");
	if (cae !== void 0) bodyOwned.add("chatAnimationEnabled");
	if (cts !== void 0) bodyOwned.add("confineToScreen");
	if (ve !== void 0) bodyOwned.add("voiceEnabled");
	if (vn !== void 0) bodyOwned.add("voiceName");
	if (vv !== void 0) bodyOwned.add("voiceVolume");
	if (dms !== void 0) bodyOwned.add("dialogueModeSeconds");
	if (vwe !== void 0) bodyOwned.add("voiceWhisperEnabled");
	if (vte !== void 0) bodyOwned.add("voiceTodoEnabled");
	if (vne !== void 0) bodyOwned.add("voiceNotifyEnabled");
	if (sp !== void 0) bodyOwned.add("speechProvider");
	if (bp !== void 0) bodyOwned.add("balanceProvider");
	if (mem !== void 0) bodyOwned.add("memory");
	if (ec !== void 0) bodyOwned.add("environmentCity");
	if (te !== void 0) bodyOwned.add("trayEnabled");
	if (ph !== void 0) bodyOwned.add("physics");
	if (aw !== void 0) bodyOwned.add("animationWeights");
	if (fo !== void 0) bodyOwned.add("font");
	if (wm !== void 0) bodyOwned.add("whisperModel");
	if (cm !== void 0) bodyOwned.add("chatModel");
	if (cmr !== void 0) bodyOwned.add("chatMemoryRounds");
	if (cil !== void 0) bodyOwned.add("chatImageLimit");
	if (nps !== void 0) bodyOwned.add("notePanelScale");
	if (existing && typeof existing === "object") for (const key of Object.keys(existing)) {
		if (bodyOwned.has(key)) continue;
		outConfig[key] = existing[key];
	}
	return outConfig;
}
function syncUserConfigFromDefault(paths) {
	const raw = readFileSync(paths.defaultFile, "utf8");
	mkdirSync(dirname(paths.userFile), { recursive: true });
	writeFileSync(paths.userFile, raw, "utf8");
}
function sliceMemoryRounds(messages, rounds) {
	return rounds > 0 ? messages.slice(-Math.floor(rounds) * 2) : [];
}
function removeRoundsByTs(messages, ts) {
	const doomed = new Set(ts);
	const messages_ = messages.filter((m) => !doomed.has(m.ts));
	return {
		messages: messages_,
		removed: messages.length - messages_.length
	};
}

//#endregion
//#region src/host/menu.ts
/**
* Сторонний реестр контекстного меню (Состояние памяти процесса, DSH Очистить при перезапуске, Нет размещения). 
*
* Зарегистрированная сторона использует собственную owner Зарегистрировать пункт меню, Используйте тот же самый снова owner Проверьте«Нажали ли на мой объект-, На какое животное нажали»; 
* не несет ответственности за рендеринг меню и клики. (Нажмите оба конца target Отфильтруйте и напишите сами«Еще»). всегда должно выполняться: Регистрация завершена owner уровень
* Общий охват, Жизненный цикл пункта меню соответствует подключаемому модулю.; Щелчок — это защелка, а не очередь (Нажмите дважды, чтобы увидеть только один раз); Запрос и очистка (читать
* Это потребление, Не подтверждено и не отправлено повторно); один owner Должен быть только один потребитель, Два процесса проверяют и конкурируют друг с другом одновременно. 
* Пределы см. в константах ниже.; Посмотреть договор API.md и openapi.yaml. 
* @module dsh-pet/src/host/menu
*/
/** owner Максимальная длина.  */
const OWNER_MAX = 64;
/** Отдельный пункт меню label Максимальная длина (Ширина панели 150–240px, Еще больше, и оно будет обрезано многоточием.).  */
const LABEL_MAX = 32;
/** Каждые owner Верхний предел пункта меню.  */
const ITEMS_MAX = 20;
/** Глобальный owner Верхний предел.  */
const OWNERS_MAX = 32;
const MENU_WAIT_MAX_MS = 1e4;
/** управляющие символы (Перевод строки, Табуляция и т. д. приведет к разрушению макета меню., Всегда отклонять).  */
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
/** законно target значение.  */
const MENU_TARGETS = new Set([
	"web",
	"desktop",
	"both"
]);
/** По умолчанию 3 target = Показать оба конца (= Поведение перед добавлением этого поля).  */
const DEFAULT_TARGET = "both";
/** Проверка отображаемой строки: должно быть string, trim не пуст после, Не слишком долго, Нет управляющих символов.  */
function displayText(value, max) {
	if (typeof value !== "string") return null;
	const text = value.trim();
	if (text === "" || text.length > max || CONTROL_CHARS.test(text)) return null;
	return text;
}
var MenuRegistry = class {
	constructor() {
		this.owners = new Map();
		this.waiters = new Map();
	}
	/**
	* Зарегистрироваться (Общий охват): `{ owner, labels: string[], target?: 'web' | 'desktop' | 'both' }`. 
	*
	* Детализация покрытия – это вся owner: Зарегистрированная сторона должна каждый раз описывать полный список«Что у меня есть сейчас-», Плевать, что было зарегистрировано в прошлый раз, 
	* Никакие офлайн-зомби-предметы не останутся позади. `target` Необязательно, По умолчанию 3 `both` (Никаких изменений для старых абонентов), и labels перезаписываются вместе. 
	*/
	register(raw) {
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {
			ok: false,
			reason: "bad-request",
			message: "body должно быть { owner, labels, target? }"
		};
		const body = raw;
		const owner = displayText(body.owner, OWNER_MAX);
		if (owner === null) return {
			ok: false,
			reason: "invalid-owner",
			message: `owner должно быть 1–${OWNER_MAX} строка символов (Запрещенные управляющие символы)`
		};
		const rawLabels = body.labels;
		if (!Array.isArray(rawLabels) || rawLabels.length === 0) return {
			ok: false,
			reason: "invalid-labels",
			message: "labels должен быть непустым массивом"
		};
		if (rawLabels.length > ITEMS_MAX) return {
			ok: false,
			reason: "too-many-items",
			message: `каждый owner большинство ${ITEMS_MAX} элемент`
		};
		const labels = [];
		for (const rawLabel of rawLabels) {
			const label = displayText(rawLabel, LABEL_MAX);
			if (label === null) return {
				ok: false,
				reason: "invalid-label",
				message: `каждый label должно быть 1–${LABEL_MAX} строка символов (Запрещенные управляющие символы)`
			};
			if (!labels.includes(label)) labels.push(label);
		}
		if (!this.owners.has(owner) && this.owners.size >= OWNERS_MAX) return {
			ok: false,
			reason: "too-many-owners",
			message: `большинство ${OWNERS_MAX} Валера 7 owner`
		};
		const rawTarget = body.target;
		let target = DEFAULT_TARGET;
		if (rawTarget !== void 0 && rawTarget !== null) {
			if (typeof rawTarget !== "string" || !MENU_TARGETS.has(rawTarget)) return {
				ok: false,
				reason: "invalid-target",
				message: "target Это может быть только web / desktop / both (Не пиши = both)"
			};
			target = rawTarget;
		}
		this.owners.set(owner, {
			target,
			items: new Map(labels.map((label) => [label, null]))
		});
		return { ok: true };
	}
	/**
	* Удалить один Все пункты меню для owner Валера 8 (Выбросьте неубранную с него метку триггера.). 
	*
	* Идемпотент: owner Изначально не существовало → `removed: 0`, По-прежнему считается успешным, Вызывающий абонент не должен видеть ошибку при повторной попытке выхода из системы.. 
	* Подожди Длинный опрос на owner проснется, Не могу найти его после пробуждения owner → Обратный путь `unknown-owner`. 
	*/
	clear(rawOwner) {
		const owner = displayText(rawOwner, OWNER_MAX);
		if (owner === null) return {
			ok: false,
			reason: "invalid-owner",
			message: `owner должно быть 1–${OWNER_MAX} строка символов (Запрещенные управляющие символы)`
		};
		const entry = this.owners.get(owner);
		if (!entry) return {
			ok: true,
			removed: 0
		};
		const removed = entry.items.size;
		this.owners.delete(owner);
		const waiters = this.waiters.get(owner);
		this.waiters.delete(owner);
		if (waiters) for (const wake of [...waiters]) wake();
		return {
			ok: true,
			removed
		};
	}
	/** Полный снимок (напишите state; Заказ = Порядок регистрации + Порядок списка, Порядок рендеринга на обоих концах соответствует ему).  */
	snapshot() {
		const out = [];
		for (const [owner, entry] of this.owners) for (const label of entry.items.keys()) out.push({
			owner,
			label,
			target: entry.target
		});
		return out;
	}
	/**
	* Сторона рендеринга сообщает о клике: Отметить этот элемент как«был petId Щелчок», и разбудите Длинный опрос висит на owner Валера 9. 
	*
	* `delivered = false` (элемент не существует: Меню просто закрыто, Еще не зарегистрирован)Не считается ошибкой——Сторона рендеринга использует предыдущий снимок.
	* /state Снимок, Это меню кадра изменилось, Это нормальное состояние конкуренции., Маршрут все еще возвращается 200. 
	*/
	click(raw) {
		const body = raw && typeof raw === "object" ? raw : {};
		const owner = typeof body.owner === "string" ? body.owner : "";
		const label = typeof body.label === "string" ? body.label : "";
		const pet = typeof body.pet === "string" ? body.pet.trim() : "";
		const entry = this.owners.get(owner);
		if (!entry || !entry.items.has(label) || pet === "") return {
			ok: true,
			delivered: false
		};
		entry.items.set(label, pet);
		const waiters = this.waiters.get(owner);
		if (waiters) for (const wake of [...waiters]) wake();
		return {
			ok: true,
			delivered: true
		};
	}
	/**
	* Триггер запроса: Возврат `{ label: petId | null }` Полное сопоставление, Вернитесь, чтобы очистить эти теги.. 
	*
	* `waitMs > 0` и на данный момент триггера нет → ожидается ожидание (был нажат, тайм-аут, Проснется, если его накрыть), Возврат в обычном режиме после таймаута.
	* Все Отображение null Валера 10. owner не существует → null (Обратный путь 404, Звонящий знает, что необходимо перерегистрироваться). 
	*/
	async poll(owner, waitMs) {
		const entry = this.owners.get(owner);
		if (!entry) return null;
		if (waitMs > 0 && !hasFired(entry.items)) await new Promise((resolve$1) => {
			const set = this.waiters.get(owner) ?? new Set();
			this.waiters.set(owner, set);
			const hold = {};
			let settled = false;
			const finish = () => {
				if (settled) return;
				settled = true;
				if (hold.timer !== void 0) clearTimeout(hold.timer);
				set.delete(finish);
				if (set.size === 0 && this.waiters.get(owner) === set) this.waiters.delete(owner);
				resolve$1();
			};
			hold.timer = setTimeout(finish, Math.min(waitMs, MENU_WAIT_MAX_MS));
			set.add(finish);
		});
		const current = this.owners.get(owner);
		if (!current) return null;
		const out = {};
		for (const [label, pet] of current.items) {
			out[label] = pet;
			current.items.set(label, null);
		}
		return out;
	}
};
/** Валера 11 owner Был ли нажат какой-либо элемент в данный момент-.  */
function hasFired(items) {
	for (const pet of items.values()) if (pet !== null) return true;
	return false;
}

//#endregion
//#region src/host/page-visibility.ts
const PAGE_VISIBLE_TTL_MS = 6e4;
var PageVisibilityStore = class {
	constructor() {
		this.visible = false;
		this.updatedAtMs = 0;
	}
	/**
	* Записать отчет. 
	*
	* @param visible - Видна ли страница в данный момент. 
	* @param nowMs - Время отчета; Тестовое введение фиксированных часов. 
	*/
	set(visible, nowMs = Date.now()) {
		this.visible = visible;
		this.updatedAtMs = nowMs;
	}
	/**
	* Прочитать текущий вывод. 
	*
	* @param nowMs - Время суда; Тестовое введение фиксированных часов. 
	* @returns видно, и вызвана ли невидимость истечением срока действия. 
	*/
	read(nowMs = Date.now()) {
		const expired = this.visible && nowMs - this.updatedAtMs >= PAGE_VISIBLE_TTL_MS;
		return {
			visible: this.visible && !expired,
			expired
		};
	}
};

//#endregion
//#region src/host/paths.ts
const PACKAGE_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PACKAGE_ROOT_ASSETS = join(PACKAGE_ROOT, "assets");
const PACKAGE_MEMES_DIR = join(PACKAGE_ROOT_ASSETS, "memes");

//#endregion
//#region src/shared/playback.ts
const TERMINAL_STATUSES = [
	"ended",
	"failed",
	"cancelled"
];
const REPORTABLE_STATUSES = [
	"playing",
	"ended",
	"failed",
	"cancelled"
];

//#endregion
//#region src/host/playback/status.ts
const PLAYBACK_KEEP_MS = 60 * 1e3;
const MAX_PLAYBACK_WAIT_MS = 10 * 1e3;
/** Набор для определения окончательного состояния.  */
const TERMINAL = new Set(TERMINAL_STATUSES);
/** Предъявлено судебное разбирательство.  */
const REPORTABLE = new Set(REPORTABLE_STATUSES);
const isTerminalStatus = (s) => TERMINAL.has(s);
const isPlaybackStatus = (s) => s === "accepted" || REPORTABLE.has(s);
const isReportableStatus = (s) => REPORTABLE.has(s);

//#endregion
//#region src/host/playback/parse.ts
function parsePlaybackPath(rest) {
	const m = /^playback\/([^/]+)(\/report)?$/.exec(rest);
	if (!m) return void 0;
	return {
		playbackId: m[1] ?? "",
		isReport: m[2] === "/report"
	};
}
function parseWaitQuery(waitRaw, timeoutRaw) {
	if (waitRaw === null && timeoutRaw === null) return { kind: "none" };
	if (waitRaw === null || timeoutRaw === null) return {
		kind: "error",
		error: "wait and timeout must be used together"
	};
	const wait = waitRaw.split(",").map((s) => s.trim()).filter((s) => s !== "");
	const bad = wait.find((s) => !isPlaybackStatus(s));
	if (wait.length === 0 || bad !== void 0) return {
		kind: "error",
		error: `invalid wait status: ${bad ?? waitRaw}`
	};
	if (!/^\d+$/.test(timeoutRaw)) return {
		kind: "error",
		error: `invalid timeout (expect 0..${MAX_PLAYBACK_WAIT_MS})`
	};
	const timeoutMs = Number(timeoutRaw);
	if (!Number.isFinite(timeoutMs) || timeoutMs > MAX_PLAYBACK_WAIT_MS) return {
		kind: "error",
		error: `invalid timeout (expect 0..${MAX_PLAYBACK_WAIT_MS})`
	};
	return {
		kind: "ok",
		wait,
		timeoutMs
	};
}

//#endregion
//#region src/host/playback/store.ts
var PlaybackStore = class {
	constructor() {
		this.records = new Map();
		this.waiters = new Map();
		this.activeByPet = new Map();
		this.seq = 0;
	}
	/**
	* Принять один запрос по требованию: Создать запись (accepted), и поместите питомца в следующую игру (Если он все еще находится в нефинальном состоянии)отмечен как cancelled/superseded. 
	* @returns Новый рекорд (Вызывающий абонент получает playbackId Отправлено вызывающему абоненту). 
	*/
	create(petId, name$1) {
		this.sweep();
		const prev = this.activeByPet.get(petId);
		if (prev !== void 0) this.finish(prev, "cancelled", "superseded");
		const now = Date.now();
		const record = {
			playbackId: "pb-" + now.toString(36) + "-" + (++this.seq).toString(36),
			petId,
			name: name$1,
			status: "accepted",
			createdAt: now,
			updatedAt: now
		};
		this.records.set(record.playbackId, record);
		this.activeByPet.set(petId, record.playbackId);
		return record;
	}
	/** Проверить записи; не существует / Срок возврата истек undefined (Обратный путь 404).  */
	get(playbackId) {
		this.sweep();
		return this.records.get(playbackId);
	}
	/**
	* Конец рендеринга сообщает о статусе один раз. 
	*
	* Все отчеты после окончательного состояния ignored (поздно ended Перезапись запрещена cancelled), Сообщить то же, что и текущий статус
	* ignored; В обоих случаях маршрут возвращается 200——Для стороны, сообщившей сообщение«Уже нравится это»— успех. 
	*/
	report(playbackId, status, reason) {
		this.sweep();
		const record = this.records.get(playbackId);
		if (!record) return "unknown";
		const next = typeof status === "string" ? status : "";
		if (!isReportableStatus(next)) return "invalid";
		if (isTerminalStatus(record.status) || record.status === next) return "ignored";
		const why = typeof reason === "string" && reason !== "" ? reason : void 0;
		this.finish(playbackId, next, why);
		return "ok";
	}
	/**
	* Отстранить официанта. 
	* @returns Отмена функции; Возвращается, если номер не существует. undefined (Маршрут немедленно возвращается соответственно 404, Не вешайте трубку). 
	*/
	wait(args) {
		this.sweep();
		const record = this.records.get(args.playbackId);
		if (!record) return void 0;
		const waiter = {
			wait: new Set(args.wait),
			onWake: args.onWake,
			record,
			timer: void 0
		};
		let set = this.waiters.get(args.playbackId);
		if (!set) {
			set = new Set();
			this.waiters.set(args.playbackId, set);
		}
		set.add(waiter);
		waiter.timer = setTimeout(() => {
			this.dropWaiter(args.playbackId, waiter);
			waiter.onWake(waiter.record, false);
		}, Math.max(0, args.timeoutMs));
		waiter.timer.unref?.();
		return () => this.dropWaiter(args.playbackId, waiter);
	}
	/** Завершить все ожидающие ожидания (Удаление плагина / Путь выхода хоста); При пробуждении matched=false, Вызывающий абонент немедленно завершает работу соответственно.  */
	cancelAll() {
		for (const [playbackId, set] of [...this.waiters]) for (const waiter of [...set]) {
			this.dropWaiter(playbackId, waiter);
			waiter.onWake(waiter.record, false);
		}
	}
	/**
	* Очистить записи окончательного состояния с истекшим сроком действия. (Ленивый вызов: create / get / report Отрегулируйте один раз каждый, Очень мало записей, Незначительная стоимость). 
	*
	* Тех, кто все еще ждет, надо сначала разбудить: Лимит ожидания (10s)обычно намного короче срока хранения. (60s), Но вызывающий абонент может просто
	* Зарегистрируйте равное количество в конце окна хранения окончательной записи.«Другой статус Официант»Валера 12——Если ты не проснешься, ты станешь висящим официантом, который никогда не сможет ждать.. 
	*
	* @param now - Время впрыска (Для одиночного тестирования; По умолчанию — текущее время.). 
	*/
	sweep(now = Date.now()) {
		for (const [playbackId, record] of this.records) {
			if (!isTerminalStatus(record.status)) continue;
			if (now - record.updatedAt < PLAYBACK_KEEP_MS) continue;
			const set = this.waiters.get(playbackId);
			if (set) for (const waiter of [...set]) {
				this.dropWaiter(playbackId, waiter);
				waiter.onWake(waiter.record, false);
			}
			this.records.delete(playbackId);
		}
	}
	/** Номер текущей записи (Тест / Для наблюдения).  */
	count() {
		return this.records.size;
	}
	/** Текущее количество официантов (Тест / Для наблюдения: Убедитесь в отсутствии утечек).  */
	waiterCount() {
		let n = 0;
		for (const set of this.waiters.values()) n += set.size;
		return n;
	}
	/**
	* Переход в конечное состояние: Запись статуса, Время обновления, Взлет«в данный момент активен», Разбудите человека, ожидающего этого состояния. 
	* Это единственная точка, где пишется статус, Значит, пробуждение официанта происходит только здесь (Не требуется diff, Сравнение не требуется). 
	*/
	finish(playbackId, status, reason) {
		const record = this.records.get(playbackId);
		if (!record) return;
		record.status = status;
		record.updatedAt = Date.now();
		if (status === "ended") record.endedAt = record.updatedAt;
		if (reason !== void 0) record.reason = reason;
		if (this.activeByPet.get(record.petId) === playbackId) this.activeByPet.delete(record.petId);
		const set = this.waiters.get(playbackId);
		if (!set) return;
		for (const waiter of [...set]) {
			if (!waiter.wait.has(status)) continue;
			this.dropWaiter(playbackId, waiter);
			waiter.onWake(waiter.record, true);
		}
	}
	/** Удалить официанта (Очистить таймер + Удалить из коллекции + Переработка пустой коллекции).  */
	dropWaiter(playbackId, waiter) {
		if (waiter.timer !== void 0) {
			clearTimeout(waiter.timer);
			waiter.timer = void 0;
		}
		const set = this.waiters.get(playbackId);
		if (!set) return;
		set.delete(waiter);
		if (set.size === 0) this.waiters.delete(playbackId);
	}
};

//#endregion
//#region src/host/http.ts
const MIME = {
	".webm": "video/webm",
	".mov": "video/quicktime",
	".mp4": "video/mp4",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".wav": "audio/wav",
	".json": "application/json; charset=utf-8",
	".jsonc": "application/json; charset=utf-8",
	".ttf": "font/ttf",
	".woff": "font/woff",
	".woff2": "font/woff2"
};
const IMAGE_HEAD_BYTES = 16;
function imageTypeOf(header, size) {
	if (size >= 8 && header.readUInt32BE(0) === 2303741511 && header.readUInt32BE(4) === 218765834) return "image/png";
	if (size >= 3 && header[0] === 255 && header[1] === 216 && header[2] === 255) return "image/jpeg";
	if (size >= 6) {
		const tag = header.toString("latin1", 0, 6);
		if (tag === "GIF87a" || tag === "GIF89a") return "image/gif";
	}
	if (size >= 12 && header.toString("latin1", 0, 4) === "RIFF" && header.toString("latin1", 8, 12) === "WEBP") return "image/webp";
	return void 0;
}
function imageExtOf(contentType) {
	if (contentType === "image/png") return ".png";
	if (contentType === "image/jpeg") return ".jpg";
	if (contentType === "image/webp") return ".webp";
	if (contentType === "image/gif") return ".gif";
	return void 0;
}
function resolveAsset(root, rel) {
	if (rel.length === 0) return void 0;
	const candidate = normalize(join(root, rel));
	const rootWithSep = root.endsWith(sep) ? root : root + sep;
	if (candidate !== root && !candidate.startsWith(rootWithSep)) return void 0;
	return candidate;
}
function resolveExisting(root, rel) {
	const candidate = resolveAsset(root, rel);
	return candidate && existsSync(candidate) ? candidate : void 0;
}
function parseRange(header, totalBytes) {
	if (!header || totalBytes <= 0) return null;
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
	if (!match) return null;
	const startText = match[1] ?? "";
	const endText = match[2] ?? "";
	if (startText === "" && endText === "") return null;
	if (startText === "") {
		const suffixLength = Number(endText);
		if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null;
		return {
			start: Math.max(0, totalBytes - suffixLength),
			end: totalBytes - 1
		};
	}
	const start = Number(startText);
	const end = endText === "" ? totalBytes - 1 : Number(endText);
	if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
	if (start > end || start >= totalBytes) return "unsatisfiable";
	return {
		start,
		end: Math.min(end, totalBytes - 1)
	};
}
function sendFile(req, res, file, contentType) {
	const stream = createReadStream(file);
	stream.once("open", (fd) => {
		if (res.destroyed || res.writableEnded) {
			stream.destroy();
			return;
		}
		let totalBytes;
		try {
			totalBytes = fstatSync(fd).size;
		} catch {
			res.writeHead(200, {
				"content-type": contentType,
				"cache-control": "public, max-age=3600"
			});
			stream.pipe(res);
			return;
		}
		const decision = parseRange(req.headers.range, totalBytes);
		if (decision === "unsatisfiable") {
			stream.destroy();
			res.writeHead(416, {
				"content-type": contentType,
				"content-range": `bytes */${totalBytes}`,
				"accept-ranges": "bytes",
				"cache-control": "public, max-age=3600"
			});
			res.end();
			return;
		}
		if (decision !== null) {
			stream.destroy();
			const ranged = createReadStream(file, {
				start: decision.start,
				end: decision.end
			});
			res.writeHead(206, {
				"content-type": contentType,
				"content-length": decision.end - decision.start + 1,
				"content-range": `bytes ${decision.start}-${decision.end}/${totalBytes}`,
				"accept-ranges": "bytes",
				"cache-control": "public, max-age=3600"
			});
			ranged.pipe(res);
			ranged.on("error", () => res.destroy());
			res.on("close", () => ranged.destroy());
			return;
		}
		res.writeHead(200, {
			"content-type": contentType,
			"content-length": totalBytes,
			"accept-ranges": "bytes",
			"cache-control": "public, max-age=3600"
		});
		stream.pipe(res);
	});
	stream.on("error", () => res.destroy());
	res.on("close", () => stream.destroy());
}
function sendJson(res, status, obj$1, headers = {}) {
	const body = JSON.stringify(obj$1);
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"content-length": Buffer.byteLength(body),
		...headers
	});
	res.end(body);
}
function sendText(res, status, body) {
	res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
	res.end(body);
}
const MAX_BODY_BYTES = 10 * 1024 * 1024;
function readBody(req) {
	return new Promise((resolve2, reject) => {
		const chunks = [];
		let size = 0;
		let settled = false;
		/**
		* Приземлился один раз: 'close' также сработает после нормального ответа, Отклоните вторую посадку, полагаясь на положение флага. 
		* Нет мониторинга——Объект запроса перерабатывается при соединении, Вместо этого для мониторинга выдержек требуется, чтобы вызывающий абонент предоставил полную on/off Да (Обычно только тестовые заглушки on). 
		*/
		const settle = (finish) => {
			if (settled) return;
			settled = true;
			finish();
		};
		const onData = (chunk) => {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				settle(() => reject(Object.assign(new Error("request body too large"), { code: "body-too-large" })));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		};
		const onEnd = () => settle(() => resolve2(Buffer.concat(chunks).toString("utf8")));
		const onError = (error) => settle(() => reject(error));
		const onAborted = () => settle(() => reject(Object.assign(new Error("client aborted"), { code: "client-aborted" })));
		req.on("data", onData);
		req.on("end", onEnd);
		req.on("error", onError);
		req.on("close", onAborted);
		req.on("aborted", onAborted);
	});
}

//#endregion
//#region src/host/state.ts
const MAX_STATE_WAIT_MS = 10 * 1e3;
function parseStateWaitQuery(sinceRaw, timeoutRaw) {
	if (sinceRaw === null && timeoutRaw === null) return { kind: "none" };
	if (sinceRaw === null || timeoutRaw === null) return {
		kind: "error",
		error: "since and timeout must be used together"
	};
	if (!/^\d+$/.test(sinceRaw)) return {
		kind: "error",
		error: "invalid since (expect a non-negative integer)"
	};
	if (!/^\d+$/.test(timeoutRaw)) return {
		kind: "error",
		error: `invalid timeout (expect 0..${MAX_STATE_WAIT_MS})`
	};
	const since = Number(sinceRaw);
	const timeoutMs = Number(timeoutRaw);
	if (!Number.isFinite(since)) return {
		kind: "error",
		error: "invalid since (expect a non-negative integer)"
	};
	if (!Number.isFinite(timeoutMs) || timeoutMs > MAX_STATE_WAIT_MS) return {
		kind: "error",
		error: `invalid timeout (expect 0..${MAX_STATE_WAIT_MS})`
	};
	return {
		kind: "ok",
		since,
		timeoutMs
	};
}
/** Пустые листья: counter=0 означает, что никогда не писалось——Передняя часть использует его как базовую линию, После counter Изменения отображаются.  */
const emptyLeaf = () => ({
	counter: 0,
	data: null
});
var PollStateStore = class {
	constructor() {
		this.last = 0;
		this.sections = {
			balance: emptyLeaf(),
			workStatus: emptyLeaf(),
			notify: emptyLeaf(),
			config: emptyLeaf(),
			menu: emptyLeaf(),
			focusSession: emptyLeaf(),
			env: emptyLeaf()
		};
		this.pets = new Map();
		this.waiters = new Set();
	}
	/** Далее counter.  */
	next() {
		this.last = Math.max(Date.now(), this.last + 1);
		return this.last;
	}
	/**
	* Записать глобальный лист (Баланс / Рабочий статус / Уведомление / Сигнал изменения конфигурации). 
	* Заменить конечный объект целиком вместо изменения полей на месте.: `read()` Таким образом, полученная ссылка не будет наполовину новой или наполовину старой.. 
	*/
	writeSection(name$1, data) {
		this.sections[name$1] = {
			counter: this.next(),
			data
		};
		this.wakeWaiters();
	}
	/** Напишите домашний листочек (Если запись о домашнем животном не существует, она будет создана автоматически., Все слоты объединены в единое целое, Постоянная форма).  */
	writePet(petId, leaf, data) {
		if (leaf === "say" && data && typeof data === "object" && data.clear !== true && typeof data.text === "string" && data.text.trim() !== "") {
			let next = { ...data };
			if (!Array.isArray(next.bubbleChunks)) {
				const chunks = splitBubbleText(next.text);
				next.bubbleChunks = chunks;
				if (chunks.length > 1 && next.duration !== 0) {
					const needed = bubbleSequenceMs(chunks);
					if (typeof next.duration !== "number" || next.duration < needed) next.duration = needed;
				}
			}
			if (!next.visual) {
				try {
					const visual = reactionPicker().choose(next.text);
					if (visual) next.visual = visual;
				} catch {}
			}
			data = next;
		}
		let entry = this.pets.get(petId);
		if (!entry) {
			entry = {
				say: emptyLeaf(),
				anim: emptyLeaf(),
				position: emptyLeaf(),
				throw: emptyLeaf(),
				lock: emptyLeaf(),
				sleep: emptyLeaf()
			};
			this.pets.set(petId, entry);
		}
		entry[leaf] = {
			counter: this.next(),
			data
		};
		this.wakeWaiters();
	}
	/**
	* Текущий Тело ответа S (GET /state Валера 13). 
	* sections — неполная копия, pets — новый объект——Сам конечный объект является общим, Но письмо всегда заменяет все, 
	* Следовательно, потребитель не будет читать наполовину написанные листы.. 
	*/
	read() {
		return {
			counter: this.last,
			sections: { ...this.sections },
			pets: Object.fromEntries(this.pets)
		};
	}
	/**
	* Отстранить официанта: Пока `last` становится не равным `since`, или тайм-аут, или вызывающий абонент отменяет вызов.. 
	*
	* Три замыкания означают для вызывающего абонента одно и то же. (Иди `read()` Получите последний статус), Таким образом, обратный вызов не принимает никаких параметров. 
	*
	* @returns Отмена функции (Очистите таймер таймаута и удалите официанта). 
	*/
	wait(args) {
		const waiter = {
			since: args.since,
			onWake: args.onWake,
			timer: void 0
		};
		this.waiters.add(waiter);
		waiter.timer = setTimeout(() => {
			this.dropWaiter(waiter);
			waiter.onWake();
		}, Math.max(0, args.timeoutMs));
		if (process.env.NODE_TEST_CONTEXT === void 0) waiter.timer.unref?.();
		return () => this.dropWaiter(waiter);
	}
	/**
	* Завершить все ожидающие ожидания (Удаление плагина / Путь выхода хоста). 
	* При пробуждении не выдается флаг различия.: Вызывающий абонент немедленно завершает работу соответственно, вместо того, чтобы оставлять висящий ответ. 
	*/
	cancelAll() {
		for (const waiter of [...this.waiters]) {
			this.dropWaiter(waiter);
			waiter.onWake();
		}
	}
	/** Текущее количество официантов (Тест / Для наблюдения: Убедитесь в отсутствии утечек).  */
	waiterCount() {
		return this.waiters.size;
	}
	/**
	* Разбудите всех просроченных официантов (Единственных точек вызова — две write Метод, и должно быть после написания листьев). 
	* `since === this.last` пропустить: Такой официант уже последний, Пробуждение равно холостому ходу. 
	* должно быть записано в `this.sections[name] = …` После: поставить next() приведет к выполнению обратного вызова до назначения, Вызывающий считывает старое состояние. 
	*/
	wakeWaiters() {
		if (this.waiters.size === 0) return;
		for (const waiter of [...this.waiters]) {
			if (waiter.since === this.last) continue;
			this.dropWaiter(waiter);
			waiter.onWake();
		}
	}
	/** Удалить официанта (Очистить таймер + Удалить из коллекции).  */
	dropWaiter(waiter) {
		if (waiter.timer !== void 0) {
			clearTimeout(waiter.timer);
			waiter.timer = void 0;
		}
		this.waiters.delete(waiter);
	}
};

//#endregion
//#region src/host/work-status.ts
const HOST_WORK_STATUS_STATES = [
	"thinking",
	"working",
	"result",
	"waiting",
	"success",
	"error"
];
/** Причина завершения раунда → шестерня; null = Этот раунд беседы завершен, Вызывающий абонент вернул его в режим ожидания——Если оставить предыдущую передачу, раунд будет
*  Всегда зависает после прерывания working.  */
function turnEndState(kind) {
	if (kind === "completed") return "success";
	if (kind === "error" || kind === "max-tokens" || kind === "timeout") return "error";
	return null;
}
/** ask_user_question название инструмента: Модель ожидает ответа пользователя с несколькими вариантами ответов. → приписывается waiting (Ожидание подтверждения)а не обычная работа.  */
const USER_QUESTION_TOOL$1 = "ask_user_question";
const GOAL_UPDATE_TOOL = "update_goal";
function goalUpdateAction(args) {
	try {
		const o = JSON.parse(args);
		const action = String(o?.action ?? "");
		if (action === "complete" || action === "blocked") return action;
	} catch {}
	return null;
}
function completedState(turn) {
	if (!turn?.goalRound) return "success";
	if (turn.closing === "blocked") return "error";
	if (turn.closing === "complete") return "success";
	return "result";
}
function reduceWorkStatus(event, turn) {
	switch (event?.type) {
		case "turn/start": return "thinking";
		case "tool/call": {
			if (String(event?.data?.name ?? "") === USER_QUESTION_TOOL$1) return "waiting";
			return "working";
		}
		case "tool/result": return "result";
		case "approval/asked": return "waiting";
		case "turn/end": {
			const reason = turnEndState(String(event?.data?.reason?.kind ?? ""));
			if (reason === "success") return completedState(turn);
			return reason;
		}
		default: return null;
	}
}
const TASK_TEXT_MAX = 40;
function currentTaskFromTodo(event) {
	const todos = Array.isArray(event?.data?.todos) ? event.data.todos : [];
	let current;
	for (const t of todos) if (t?.status === "in_progress") current = t;
	if (!current) current = todos.find((t) => t?.status === "pending");
	const content = String(current?.content ?? "").trim();
	if (!content) return null;
	const points = Array.from(content);
	return points.length > TASK_TEXT_MAX ? `${points.slice(0, TASK_TEXT_MAX).join("")}…` : content;
}
const WORK_STATUS_PRIORITY = {
	waiting: 60,
	error: 50,
	success: 45,
	working: 40,
	thinking: 30,
	result: 25
};
function pickDisplayed(entries) {
	let best;
	for (const entry of entries) if (!best || WORK_STATUS_PRIORITY[entry.state] > WORK_STATUS_PRIORITY[best.state] || WORK_STATUS_PRIORITY[entry.state] === WORK_STATUS_PRIORITY[best.state] && entry.seq > best.seq) best = entry;
	return best;
}
var WorkStatusStore = class {
	constructor() {
		this.sessions = new Map();
		this.snap = {
			state: null,
			task: null,
			sessionId: null,
			ts: 0
		};
	}
	/** Есть ли в данный момент активные записи для этого сеанса (Решение todo/write Стоит ли еще обновлять его копию-).  */
	has(sessionId) {
		return this.sessions.has(sessionId);
	}
	/** Текущая передача этой сессии (Нет записей / Очищено и возвращено undefined).  */
	stateOf(sessionId) {
		return this.sessions.get(sessionId)?.state;
	}
	/** Подробности текущей задачи этого сеанса (Записи не возвращены null).  */
	taskOf(sessionId) {
		return this.sessions.get(sessionId)?.task ?? null;
	}
	/** Запись состояния сеанса (Сохранить существующий task); Тот же статус и seq Если не обновляется, не писать и вернуть false (Защита от смахивания).  */
	setState(sessionId, state, seq = 0) {
		const prev = this.sessions.get(sessionId);
		if (prev?.state === state && prev.seq >= seq) return false;
		this.sessions.set(sessionId, {
			state,
			seq,
			task: prev?.task ?? null,
			sessionId
		});
		this.refresh();
		return true;
	}
	/** Запишите сведения о задаче для этого сеанса (null = Очистить); В сеансе нет активных записей → Не двигаюсь (Не будет отображаться).  */
	setTask(sessionId, task) {
		const prev = this.sessions.get(sessionId);
		if (!prev || prev.task === task) return false;
		this.sessions.set(sessionId, {
			...prev,
			task
		});
		this.refresh();
		return true;
	}
	/** Очистить сеанс (Конец раунда / Срок действия конечного состояния истекает): это task исчезните вместе, не останется в последующих действиях.  */
	clear(sessionId) {
		if (!this.sessions.delete(sessionId)) return false;
		this.refresh();
		return true;
	}
	/** Показать снимок (Ссылка на объект стабильна, Предоставить /work-status Прямая сериализация).  */
	snapshot() {
		return this.snap;
	}
	/** Отображение перерасчета: state / task / sessionId Обновлять только при любых изменениях ts (Сторона опроса срабатывает соответственно, Оба конца полагаются на него для обновления).  */
	refresh() {
		const best = pickDisplayed(this.sessions.values());
		const nextState = best?.state ?? null;
		const nextTask = best?.task ?? null;
		const nextSession = best?.sessionId ?? null;
		if (nextState === this.snap.state && nextTask === this.snap.task && nextSession === this.snap.sessionId) return;
		this.snap.state = nextState;
		this.snap.task = nextTask;
		this.snap.sessionId = nextSession;
		this.snap.ts = Date.now();
	}
};

//#endregion
//#region src/host/plugin/setup.ts
function createHostSetup(ctx) {
	const dshHome = resolveDshHome();
	const userRoot = currentPetDataDir(dshHome);
	const reusedLog = isFileLogger(ctx.logger) ? ctx.logger : void 0;
	const log = reusedLog ?? createFileLogger({
		file: join(userRoot, "logs.txt"),
		base: ctx.logger,
		debugEnabled: process.env.DSH_PET_LOG_DEBUG === "1"
	});
	setDefaultLogger(log);
	if (!reusedLog) ctx.effect(() => () => {
		log.flush();
		log.dispose();
	}, "dsh-pet: log file");
	/**
	* Программный доступ к дополнительным услугам, предоставляемым хостом (DSH Валера `ctx.get(name, required)` Семантика: Отсутствует возврат undefined, Не бросайте). 
	*
	* нельзя прочитать напрямую `ctx.xxx`: DSH Валера ctx строгий getter, Прочитано, а не записано Служба inject выдаст исключение вместо возврата undefined
	* ——Уникально для автономного режима. standaloneAi / shutdownApp Ничего не введено inject, Чтение без одежды заставит задуматься tick Неправильный бросок на каждом ударе, 
	* /quit Ответить 500 вместо {canQuit:false}. в тесте fake ctx Нет 4 get, Просто вернитесь к чтению атрибутов.. 
	*/
	const optionalService = (name$1) => {
		const get = ctx.get;
		if (typeof get === "function") return get.call(ctx, name$1, false);
		return ctx[name$1];
	};
	/** Суинсуинская стратегия авторизации в независимом режиме (Дополнительные возможности): DSH Хост 2 undefined → Возврат к просмотру pet.whisperEnabled.  */
	const standaloneAiPolicy = () => optionalService("standaloneAi");
	/** Ваучер баланса в автономном режиме (Дополнительные возможности): DSH Хост 2 undefined → Откат к модели поставщика услуг вместо credential store. 
	*  Биография provider Получите ключ этого столбца сервиса——Поставщик услуг баланса может отличаться от поставщика услуг разговора.  */
	const standaloneAiBalance = (provider) => {
		const service = optionalService("standaloneAi");
		return service?.balanceAuth?.(provider);
	};
	/** Независимый режим сохраняется отдельно DeepSeek Голосовая клавиша: Разговор и голосовая связь могут использовать разных поставщиков услуг..  */
	const standaloneDeepseekKey = () => {
		const service = optionalService("standaloneAi");
		const key = service?.deepseekKey?.();
		return key ? key : void 0;
	};
	const userConfigPath = join(userRoot, "main-config.jsonc");
	const legacyUserConfigPath = join(userRoot, "main-config.json");
	const petConfigDir = join(userRoot, "pet");
	const configPaths = {
		defaultFile: join(PACKAGE_ROOT, "assets", "config.jsonc"),
		userFile: userConfigPath,
		legacyUserFile: legacyUserConfigPath,
		petDir: petConfigDir
	};
	migrateUserConfig(configPaths, (msg) => log.info("[dsh-pet] " + msg));
	migrateValeraVoiceConfig(configPaths, (msg) => log.info("[dsh-pet] " + msg));
	const thumbUserRoot = join(userRoot, "main-animation");
	const memesUserRoot = join(userRoot, "memes");
	/**
	* Цепочка каталогов пакетов смайлов, и анимационные материалы (/thumb)Тот же набор семантики атрибуции: `pet/<Материальный корень>-memes/` Если он существует, просто проверьте его; 
	* В противном случае каталог пользователя имеет приоритет., Внутренний карман сумки. Пул (readMemePool)и маршрутизация (/pic/memes)должен использовать ту же функцию, 
	* В противном случае невозможно получить имена маршрутов, которые можно выбрать в пуле., Облачные изображения будут разрываться. 
	* Материальный корень происходит от URL раздел, должен пройти первым resolveAsset, избегать Windows вкл. %5C Необернутая обратная косая черта экранирует корень пользователя. 
	*/
	const memeDirsFor = (assetRoot) => {
		const own$1 = resolveAsset(petConfigDir, assetRoot + "-memes");
		if (own$1 !== void 0 && existsSync(own$1)) return [own$1];
		return [memesUserRoot, PACKAGE_MEMES_DIR];
	};
	const state = new PollStateStore();
	const menuRegistry = new MenuRegistry();
	ctx.provide("petApi7340", {
		balance: {
			register: registerBalanceProvider,
			list: listBalanceProviders
		},
		voice: {
			register: registerVoiceProvider,
			list: listCatalog
		},
		speech: {
			register: registerSpeechProvider,
			list: listSpeechCatalog
		},
		memory: {
			register: registerChatMemoryProvider,
			list: listChatMemoryProviders,
			resolve: resolveChatMemoryProvider
		}
	});
	const playback = new PlaybackStore();
	const pageVisibility = new PageVisibilityStore();
	const workStatus = new WorkStatusStore();
	/** Внешний слот записи: Фиксированная сессия id, Вступает в силу последняя запись; Нет арбитража с несколькими авторами/Аренда/Управление сеансами */
	const EXTERNAL_WORK_SESSION = "api";
	let externalWorkSeq = 0;
	/** Увеличьте порядковый номер внешней записи и верните новое значение.: Перемещайтесь на один такт каждый раз, когда происходит внешняя запись., На основе этого внешний интерфейс определяет, является ли это новой записью..  */
	const nextExternalWorkSeq = () => externalWorkSeq += 1;
	return {
		userRoot,
		log,
		configPaths,
		userConfigPath,
		petConfigDir,
		thumbUserRoot,
		memesUserRoot,
		memeDirsFor,
		optionalService,
		standaloneAiPolicy,
		standaloneAiBalance,
		standaloneDeepseekKey,
		state,
		menuRegistry,
		playback,
		pageVisibility,
		workStatus,
		EXTERNAL_WORK_SESSION,
		nextExternalWorkSeq
	};
}

//#endregion
//#region src/host/fetch-json.ts
/**
* Исходящий Единственный вход в JSON GET Валера 14: с таймаутом и одной повторной попыткой, Нет 2 2xx всегда будет выдавать ошибку, если синтаксический анализ не удался.. 
*
* Погода и местоположение используются в этом месте; Принесите свою долю остатка Bearer Голова, Не выполнять принудительное слияние. 
* всегда выполняется: Возвращает результаты анализа в случае успеха. JSON значение 2; Текст ошибки содержит только имя конечной точки и код состояния., без полного URL и тело ответа. 
* @module dsh-pet/src/host/fetch-json
*/
/** Тайм-аут одиночного запроса (ms): Измерение холодного запуска зарубежного интерфейса 3~6s, Оставьте достаточный запас.  */
const TIMEOUT_MS$1 = 15e3;
/** Количество неудачных попыток: Компенсация дрожания сети производится только один раз., Любое большее значение приведет к задержке запроса на полминуты..  */
const RETRIES = 1;
/** Подождите, прежде чем повторить попытку. (ms).  */
const RETRY_DELAY_MS = 400;
var FetchJsonError = class extends Error {
	/**
	* @param code - Классификация отказов. 
	* @param message - Сообщение для журналов и пользователей, Параметры запроса и тела ответа не должны включаться. 
	* @param cause - Исходное исключение, для облегчения устранения неполадок. 
	*/
	constructor(code, message, cause) {
		super(message, { cause });
		this.name = "FetchJsonError";
		this.code = code;
	}
};
async function fetchJson(url, options) {
	const fetchImpl = options.fetchImpl ?? fetch;
	const sleep = options.sleep ?? delayOf;
	const timeoutMs = options.timeoutMs ?? TIMEOUT_MS$1;
	let last;
	for (let attempt = 0; attempt <= RETRIES; attempt++) try {
		return await fetchOnce(fetchImpl, url, timeoutMs, options.label);
	} catch (e) {
		last = e instanceof FetchJsonError ? e : new FetchJsonError("network", options.label + " Запрос не выполнен.", e);
		if (last.code !== "timeout" && last.code !== "network" || attempt === RETRIES) break;
		await sleep(RETRY_DELAY_MS);
	}
	throw last ?? new FetchJsonError("network", options.label + " Запрос не выполнен.");
}
/** Одиночный захват: Определение тайм-аута, код состояния, JSON Синтаксис и ошибки передачи.  */
async function fetchOnce(fetchImpl, url, timeoutMs, label) {
	const signal = AbortSignal.timeout(timeoutMs);
	let response;
	try {
		response = await fetchImpl(url, {
			signal,
			headers: { "user-agent": "dsh-pet" }
		});
	} catch (e) {
		const timedOut = signal.aborted || e instanceof Error && e.name === "TimeoutError";
		throw new FetchJsonError(timedOut ? "timeout" : "network", label + (timedOut ? " Тайм-аут запроса" : " Запрос не выполнен."), e);
	}
	if (!response.ok) throw new FetchJsonError("http-status", label + " Возврат HTTP " + response.status);
	try {
		return await response.json();
	} catch (e) {
		if (signal.aborted || e instanceof Error && e.name === "TimeoutError") throw new FetchJsonError("timeout", label + " Тайм-аут запроса", e);
		if (e instanceof SyntaxError) throw new FetchJsonError("bad-json", label + " возвращает нет JSON", e);
		throw new FetchJsonError("network", label + " Не удалось прочитать ответ", e);
	}
}
/** Ожидание реализации по умолчанию.  */
function delayOf(ms) {
	return new Promise((resolve$1) => setTimeout(resolve$1, ms));
}

//#endregion
//#region src/host/ip-city.ts
/** Срок действия кэша (ms): IP Переписка с городами становится очень медленной.  */
const CACHE_TTL_MS$1 = 6 * 60 * 60 * 1e3;
/** Предпочтительная конечная точка: Бесплатно, Бесплатно 2 key, Китайские топонимы; Цена в том, что вы можете использовать только открытый текст. HTTP.  */
const IP_API_URL = "http://ip-api.com/json/?lang=zh-CN&fields=status,city,regionName,country";
/** Конечная точка: HTTPS, Бесплатно 2 key, Город на английском языке.  */
const IP_WHO_URL = "https://ipwho.is/";
/** Последний успешный результат; Одна запись в процессе, Ключ“Эта машина в настоящее время экспортирует”.  */
let cached$1 = null;
/** Запрос выполняется; Одновременные вызовы разделяют его, Избегайте одновременного подключения к двум конечным точкам.  */
let inFlight$1 = null;
async function locateCity(deps = {}) {
	const now = deps.now ?? Date.now;
	if (deps.force !== true && cached$1 !== null && now() - cached$1.at < CACHE_TTL_MS$1) return cached$1.value;
	if (inFlight$1 !== null) return inFlight$1;
	const pending = locateFresh(deps).finally(() => {
		inFlight$1 = null;
	});
	inFlight$1 = pending;
	return pending;
}
/** Опросите две конечные точки по очереди, Запись в кэш при любом успехе.  */
async function locateFresh(deps) {
	const now = deps.now ?? Date.now;
	const value = await askIpApi(deps) ?? await askIpWho(deps);
	if (value !== null) cached$1 = {
		value,
		at: now()
	};
	return value;
}
/** ip-api.com: `status` Нет success Рассматривается как не найденное.  */
async function askIpApi(deps) {
	try {
		const body = recordOf$2(await fetchJson(IP_API_URL, {
			label: "ip-api",
			fetchImpl: deps.fetchImpl,
			sleep: deps.sleep
		}));
		if (body === void 0 || body.status !== "success") return null;
		const city = textOf$2(body.city);
		if (city === void 0) return null;
		return {
			city,
			region: textOf$2(body.regionName) ?? "",
			country: textOf$2(body.country) ?? ""
		};
	} catch {
		return null;
	}
}
/** ipwho.is: `success` Не для true или если города нет, то он будет считаться не найденным..  */
async function askIpWho(deps) {
	try {
		const body = recordOf$2(await fetchJson(IP_WHO_URL, {
			label: "ipwho.is",
			fetchImpl: deps.fetchImpl,
			sleep: deps.sleep
		}));
		if (body === void 0 || body.success !== true) return null;
		const city = textOf$2(body.city);
		if (city === void 0) return null;
		return {
			city,
			region: textOf$2(body.region) ?? "",
			country: textOf$2(body.country) ?? ""
		};
	} catch {
		return null;
	}
}
/** Получить обычные объекты; массив, null Возвращает другие типы undefined.  */
function recordOf$2(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
/** Получить непустую строку; Вернуть другие типы или пустые строки undefined.  */
function textOf$2(value) {
	return typeof value === "string" && value.trim() !== "" ? value : void 0;
}

//#endregion
//#region src/host/uapi.ts
/** конечная точка: Без city при восходящем пресс-клиенте IP Автоматическое позиционирование (Фактический коэффициент измерения ip-api Точно 2, Образовательная сеть IP Может упасть в Наньчан).  */
const UAPI_URL = "https://uapis.cn/api/v1/misc/weather?extended=true";
/** Срок действия кэша результатов (ms): Восходящий поток — данные сайта, 5~10 Каждую минуту, и диалог - это высокочастотный тракт, 1 часов слишком много времени.  */
const CACHE_TTL_MS = 10 * 60 * 1e3;
/** Шкала Бофорта Медианное значение диапазона скоростей ветра 0–12 Валера 15 (km/h); Уровень за пределами таблицы на 12 Валера 16.  */
const WIND_KPH_BY_LEVEL = [
	.5,
	3,
	8.5,
	15.5,
	24.5,
	34.5,
	44.5,
	55.5,
	68,
	81,
	94,
	108,
	118
];
/** Название стиля национального стандарта → Серия Бофорта; Апстрим вернется«Бриз»Этот тип чисто китайской письменности.  */
const WIND_LEVEL_BY_NAME = new Map([
	["Без ветра", 0],
	["мягкий ветер", 1],
	["Бриз 2", 2],
	["Бриз", 3],
	["Японский стиль", 4],
	["Цинфэн", 5],
	["Сильный ветер", 6],
	["Гейл", 7],
	["Сильный ветер 2", 8],
	["Гейл 2", 9],
	["Сильный ветер 3", 10],
	["Шторм", 11],
	["ураган", 12]
]);
/**
* UAPI код значка → Существующий WMO код; Внешний интерфейс 27 кнопки со значками WMO живопись, Итак, преобразование выполняется на хосте. 
*
* Upstream следует японскому стилю Количество 100–999 Валера 17; Объединение синонимичных кодов в один файл (Нажмите и мелкий дождь, и моросящий дождь. WMO 61), 
* Коды вне таблицы возвращаются к 3 (Инь), Запретить неизвестному коду очищать значок. 
*/
const WMO_BY_UAPI_ICON = new Map([
	[100, 0],
	[150, 0],
	[101, 1],
	[102, 1],
	[103, 2],
	[104, 3],
	[300, 80],
	[301, 81],
	[302, 95],
	[303, 95],
	[304, 96],
	[305, 61],
	[309, 61],
	[306, 63],
	[314, 63],
	[307, 65],
	[308, 65],
	[310, 65],
	[311, 65],
	[312, 65],
	[315, 65],
	[316, 65],
	[317, 65],
	[318, 65],
	[399, 61],
	[313, 66],
	[400, 71],
	[408, 71],
	[499, 71],
	[404, 71],
	[405, 71],
	[406, 71],
	[401, 73],
	[409, 73],
	[402, 75],
	[403, 75],
	[410, 75],
	[407, 85],
	[500, 45],
	[501, 45],
	[509, 45],
	[514, 45],
	[515, 45],
	[502, 45],
	[511, 45],
	[512, 45],
	[513, 45],
	[503, 45],
	[504, 45],
	[507, 45],
	[508, 45]
]);
/** Последний успешный результат (Только«Автоматическое позиционирование»Этот тип ключа, Одна запись в процессе).  */
let cached = null;
/** Запрос выполняется; Одновременные вызовы разделяют его, Избегайте одновременного обращения к восходящему потоку дважды..  */
let inFlight = null;
function resetUapiCache() {
	cached = null;
	inFlight = null;
}
async function fetchUapiWeather(deps = {}) {
	const now = deps.now ?? Date.now;
	if (deps.force !== true && cached !== null && now() - cached.at < CACHE_TTL_MS) return cached.value;
	if (inFlight !== null) return inFlight;
	const pending = requestUapi(deps).then((value) => {
		if (value !== null) cached = {
			value,
			at: now()
		};
		return value;
	}).finally(() => {
		inFlight = null;
	});
	inFlight = pending;
	return pending;
}
/** Действительно поразил верховья; Любое исключение сворачивается в null.  */
async function requestUapi(deps) {
	const city = (deps.city ?? "").trim();
	const url = city === "" ? UAPI_URL : UAPI_URL + "&city=" + encodeURIComponent(city);
	let body;
	try {
		body = recordOf$1(await fetchJson(url, {
			label: "uapis.cn",
			fetchImpl: deps.fetchImpl,
			sleep: deps.sleep
		}));
	} catch {
		return null;
	}
	return body === void 0 ? null : toEnvironment(body, (deps.now ?? Date.now)());
}
/**
* Восходящее сообщение → Города и снимки. 
*
* Обязательное поле (Город, Текст погоды, Температура, Влажность)Если один отсутствует, весь набор выйдет из строя.——Лучше отступить, Не давайте фронтенду половину погоды. 
* Нажмите на температуру, чтобы получить изображение нижней части тела, когда вы теряете ощущение тела (Не передается в восходящий поток extended Возможно, не хватает таланта, Всегда берите с собой expanded). 
*
* @param body - вверх по течению JSON объект. 
* @param nowMs - Текущее время, используемое для преобразования относительного времени обновления.. 
* @returns Результат после нормализации; Когда поля не заполнены null. 
*/
function toEnvironment(body, nowMs) {
	const city = textOf$1(body.city);
	const summary = textOf$1(body.weather);
	const temperatureC = numOf(body.temperature);
	const humidityPercent = numOf(body.humidity);
	if (city === void 0 || summary === void 0 || temperatureC === void 0 || humidityPercent === void 0) return null;
	const apparentC = numOf(body.feels_like) ?? temperatureC;
	return {
		region: textOf$1(body.province) ?? "",
		city,
		weather: {
			city,
			summary,
			temperatureC,
			apparentC,
			humidityPercent,
			windKph: windKphOf(textOf$1(body.wind_power)),
			code: wmoOf(numOf(body.weather_icon)),
			observedAt: observedAtOf(body.report_time, nowMs)
		}
	};
}
/**
* Текст уровня ветра → Скорость ветра (km/h). 
*
* Три способа записи восходящего потока: Название стиля национального стандарта («Бриз»), Цифровой уровень («2уровень 2»«Level 1»), интервал («4-5»). 
* @param text - вверх по течению wind_power; Отсутствующая или пустая обработка считается нераспознанной.. 
* @returns 0–118; Когда невозможно распознать 0 («Без ветра»Иди 2 0.5, Эти два понятия несовместимы.). 
*/
function windKphOf(text) {
	const raw = text?.trim() ?? "";
	if (raw === "") return 0;
	const named = WIND_LEVEL_BY_NAME.get(raw);
	if (named !== void 0) return WIND_KPH_BY_LEVEL[named] ?? 0;
	const range = /(\d+)\s*[-~~Приехать]\s*(\d+)/.exec(raw);
	if (range !== null) return (kphOfLevel(Number(range[1])) + kphOfLevel(Number(range[2]))) / 2;
	const single = /(\d+)/.exec(raw);
	return single === null ? 0 : kphOfLevel(Number(single[1]));
}
/** Серия → Скорость ветра; Пресса за пределами поля 0–12 Зажим.  */
function kphOfLevel(level) {
	return WIND_KPH_BY_LEVEL[Math.min(Math.max(level, 0), WIND_KPH_BY_LEVEL.length - 1)] ?? 0;
}
/** код значка → WMO код; Нажмите все за пределами стола«Инь».  */
function wmoOf(icon) {
	if (icon === void 0) return 3;
	return WMO_BY_UAPI_ICON.get(icon) ?? 3;
}
/**
* Время обновления → `HH:mm`. 
*
* Два способа записи восходящего потока: Внутренние«7 Опубликовано несколько минут назад», За границей«2026-11-13 15:00»; Первое основано на текущем моменте., 
* Использовать текущее время, если его не распознали——Сноски в виде пузырьков используются только для обозначения«Когда эти данные-», Не оставляйте это поле пустым.. 
*/
function observedAtOf(raw, nowMs) {
	const text = typeof raw === "string" ? raw : "";
	const absolute = /(\d{1,2}):(\d{2})/.exec(text);
	if (absolute !== null) return pad2$1(Number(absolute[1])) + ":" + absolute[2];
	const relative = /(\d+)\s*минут назад/.exec(text);
	const at = relative === null ? nowMs : nowMs - Number(relative[1]) * 60 * 1e3;
	const date = new Date(at);
	return pad2$1(date.getHours()) + ":" + pad2$1(date.getMinutes());
}
/** Двухбитовое заполнение нулями.  */
function pad2$1(value) {
	return String(value).padStart(2, "0");
}
/** Получить обычные объекты; массив, null Возвращает другие типы undefined.  */
function recordOf$1(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
/** Получить непустую строку.  */
function textOf$1(value) {
	return typeof value === "string" && value.trim() !== "" ? value : void 0;
}
/** Возьмите конечное значение; Строковые номера также принимаются. (Восходящий поток иногда записывает температуру в виде строки).  */
function numOf(value) {
	if (typeof value !== "number" && typeof value !== "string") return void 0;
	if (typeof value === "string" && value.trim() === "") return void 0;
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : void 0;
}

//#endregion
//#region src/host/wmo-code.ts
/** WMO Погодный код → Китайская фраза; Вернуть код, которого нет в таблице“Неизвестная погода”, Не гадай.  */
/** код → Китайский; Только принять Open-Meteo Валера current / daily Те коды, которые будут использоваться.  */
const TEXT_BY_CODE = {
	0: "Очистить 2",
	1: "Небольшая облачность",
	2: "Облачно",
	3: "Инь",
	45: "туман",
	48: "Иней",
	51: "дождь",
	53: "дождь 2",
	55: "Сильный дождь",
	56: "Ледяной дождь",
	57: "Сильный ледяной дождь",
	61: "Сяоюй",
	63: "Умеренный дождь",
	65: "Сильный дождь 2",
	66: "Ледяной дождь 2",
	67: "Сильный ледяной дождь 2",
	71: "Сяосюэ",
	73: "Чжунсюэ",
	75: "Сильный снегопад",
	77: "Частицы снега",
	80: "Легкий ливень",
	81: "Душ",
	82: "Сильный ливень",
	85: "Небольшой снегопад",
	86: "Сильный снегопад 2",
	95: "Гроза",
	96: "Гроза с градом",
	99: "Сильный ливень с грозой и градом"
};
function wmoText(code) {
	return TEXT_BY_CODE[code] ?? "Погода неизвестна";
}

//#endregion
//#region src/host/weather.ts
/** Срок действия кэша координат (ms): Города не будут перемещаться.  */
const GEO_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
/** Срок действия кэша погоды (ms): 1 часов——Не нужно использовать это слово в светской беседе."в реальном времени"Изменение каждого запроса.  */
const WEATHER_TTL_MS = 60 * 60 * 1e3;
/** Верхний предел записи в кэше координат: Количество городов, появляющихся в диалоге, ограничено., 32 достаточно.  */
const GEO_CACHE_MAX = 32;
/** Поиск по названию места: Берите только первый, Предпочтительно китайское имя.  */
const GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh&format=json&name=";
/** Текущая конечная точка погоды.  */
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
/** требуется current поле.  */
const CURRENT_FIELDS = "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code";
/** Название города → Местоположение, Со временем записи.  */
const geoCache = new Map();
/** Последние результаты погоды Ключи; — это координаты, Проверьте еще раз, не изменились ли координаты..  */
let weatherCache = null;
async function queryWeather(city, deps = {}) {
	const name$1 = city.trim();
	if (name$1 === "") return null;
	const place = await geocode(name$1, deps);
	if (place === null) return null;
	const key = place.latitude.toFixed(4) + "," + place.longitude.toFixed(4);
	const now = deps.now ?? Date.now;
	if (deps.force !== true && weatherCache !== null && weatherCache.key === key && now() - weatherCache.at < WEATHER_TTL_MS) return weatherCache.value;
	const snapshot = await fetchCurrent(place, deps);
	if (snapshot !== null) weatherCache = {
		key,
		value: snapshot,
		at: now()
	};
	return snapshot;
}
/** Название города → координаты; Больше никаких запросов при попадании в кеш; Если исходное имя не найдено, измените форму на другую и повторите попытку..  */
async function geocode(city, deps) {
	const now = deps.now ?? Date.now;
	const hit = geoCache.get(city);
	if (deps.force !== true && hit !== void 0 && now() - hit.at < GEO_TTL_MS) return hit.place;
	const alternate = alternateCityName(city);
	const place = await searchPlace(city, deps) ?? (alternate === null ? null : await searchPlace(alternate, deps));
	if (place === null) return null;
	rememberPlace(city, place, now());
	return place;
}
/**
* Другой способ написать тот же город: С«Город 2 / Округ / Район / флаг»Удалить суффикс из суффикса, Дополнение без суффикса«Город 2». 
*
* @param city - Уже trim название города. 
* @returns Другой способ записи; Возвращается, если после удаления суффикса осталось менее двух символов. null (Чтобы не«Шаши»Разрезать на«песок»Проверьте еще раз). 
*/
function alternateCityName(city) {
	const bare = city.replace(/[Флаг города, округа и района]$/u, "");
	if (bare !== city) return bare.length >= 2 ? bare : null;
	return city + "Город 2";
}
/** Поиск по названию места 2: Получите координаты и китайское название первого результата.  */
async function searchPlace(name$1, deps) {
	let body;
	try {
		body = recordOf(await fetchJson(GEOCODE_URL + encodeURIComponent(name$1), {
			label: "open-meteo-geocoding",
			fetchImpl: deps.fetchImpl,
			sleep: deps.sleep
		}));
	} catch {
		return null;
	}
	const results = body?.results;
	if (!Array.isArray(results) || results.length === 0) return null;
	const first = recordOf(results[0]);
	const latitude = numberOrUndefined(first?.latitude);
	const longitude = numberOrUndefined(first?.longitude);
	if (latitude === void 0 || longitude === void 0) return null;
	return {
		name: textOf(first?.name) ?? name$1,
		latitude,
		longitude
	};
}
/** Получить текущую погоду; Если какое-либо обязательное поле отсутствует или не является числовым, запрос завершится неудачно..  */
async function fetchCurrent(place, deps) {
	const url = FORECAST_URL + "?latitude=" + place.latitude + "&longitude=" + place.longitude + "&current=" + CURRENT_FIELDS + "&timezone=auto";
	let body;
	try {
		body = recordOf(await fetchJson(url, {
			label: "open-meteo-forecast",
			fetchImpl: deps.fetchImpl,
			sleep: deps.sleep
		}));
	} catch {
		return null;
	}
	const current = recordOf(body?.current);
	if (current === void 0) return null;
	const temperatureC = numberOrUndefined(current.temperature_2m);
	const apparentC = numberOrUndefined(current.apparent_temperature);
	const humidityPercent = numberOrUndefined(current.relative_humidity_2m);
	const windKph = numberOrUndefined(current.wind_speed_10m);
	const code = numberOrUndefined(current.weather_code);
	const observedAt = textOf(current.time);
	if (temperatureC === void 0 || apparentC === void 0 || humidityPercent === void 0 || windKph === void 0 || code === void 0 || observedAt === void 0) return null;
	return {
		city: place.name,
		temperatureC,
		apparentC,
		humidityPercent,
		windKph,
		code,
		summary: wmoText(code),
		observedAt
	};
}
/** Запись в кэш координат; При превышении верхнего предела сначала отбрасывается самый старый..  */
function rememberPlace(city, place, at) {
	if (geoCache.size >= GEO_CACHE_MAX && !geoCache.has(city)) {
		let oldestKey;
		let oldestAt = Number.POSITIVE_INFINITY;
		for (const [key, entry] of geoCache) if (entry.at < oldestAt) {
			oldestAt = entry.at;
			oldestKey = key;
		}
		if (oldestKey !== void 0) geoCache.delete(oldestKey);
	}
	geoCache.set(city, {
		place,
		at
	});
}
/** Получить обычные объекты; массив, null Возвращает другие типы undefined.  */
function recordOf(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
/** Получить непустую строку; Вернуть другие типы или пустые строки undefined.  */
function textOf(value) {
	return typeof value === "string" && value.trim() !== "" ? value : void 0;
}
/** Возьмите конечное значение; Строки также принимаются. (Upstream иногда записывает числа в виде строк).  */
function numberOrUndefined(value) {
	if (typeof value !== "number" && typeof value !== "string") return void 0;
	if (typeof value === "string" && value.trim() === "") return void 0;
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : void 0;
}

//#endregion
//#region src/host/environment.ts
/** Порт чтения погоды в городе в конфигурации; Вводится один раз при запуске хоста, Таким образом, два пути доступа автоматически согласуются..  */
let cityProvider = () => void 0;
function setCityProvider(provider) {
	cityProvider = provider;
}
async function currentEnvironment(deps = {}) {
	const city = (deps.city ?? cityProvider() ?? "").trim();
	try {
		const uapi = await fetchUapiWeather(city === "" ? deps : {
			...deps,
			city
		});
		if (uapi !== null) return {
			...uapi.region === "" ? {} : { region: uapi.region },
			city: uapi.city,
			weather: uapi.weather
		};
		if (city !== "") {
			const weather$1 = await queryWeather(city, deps);
			return weather$1 === null ? { city } : {
				city: weather$1.city,
				weather: weather$1
			};
		}
		const located = await locateCity(deps);
		if (located === null) return {};
		const weather = await queryWeather(located.city, deps);
		return {
			...located.region === "" ? {} : { region: located.region },
			city: located.city,
			...weather === null ? {} : { weather }
		};
	} catch {
		return {};
	}
}

//#endregion
//#region src/host/routes/result.ts
function failureBody(reason, message, extra) {
	return {
		...extra,
		ok: false,
		reason,
		message
	};
}
function okResult(obj$1 = {}, headers) {
	return {
		kind: "json",
		status: 200,
		obj: obj$1,
		headers
	};
}
function failResult(reason, message, extra) {
	return {
		kind: "json",
		status: 200,
		obj: failureBody(reason, message, extra)
	};
}
function invalidJson(message = "invalid JSON body") {
	return rejected(400, "invalid-json", message);
}
function methodNotAllowed(message = "method not allowed") {
	return rejected(405, "method-not-allowed", message);
}
function payloadTooLarge(message = "request body too large") {
	return rejected(413, "payload-too-large", message);
}
/** Протокол не выполнен: Реальный код состояния + Сущность той же формы, что и банкротство предприятия.  */
function rejected(status, reason, message) {
	return {
		kind: "json",
		status,
		obj: failureBody(reason, message)
	};
}

//#endregion
//#region src/host/pet-avatar.ts
/** Последовательность обнаружения: Обычно для одного корня материала существует только один файл аватара., Порядок влияет на порядок обхода только при наличии нескольких копий одновременно..  */
const AVATAR_EXTS = [
	".png",
	".jpg",
	".jpeg",
	".webp",
	".gif"
];
function petAvatarFile(avatarDir, petId) {
	let best;
	let bestMtime = -Infinity;
	for (const ext of AVATAR_EXTS) {
		const file = resolveAsset(avatarDir, petId + "-avatar" + ext);
		if (file === void 0 || !existsSync(file)) continue;
		let mtime;
		try {
			mtime = statSync(file).mtimeMs;
		} catch {
			continue;
		}
		if (mtime > bestMtime) {
			bestMtime = mtime;
			best = {
				file,
				contentType: MIME[ext] ?? "application/octet-stream"
			};
		}
	}
	return best;
}
function savePetAvatar(avatarDir, petId, bytes) {
	const contentType = imageTypeOf(bytes, Math.min(bytes.length, IMAGE_HEAD_BYTES));
	const ext = contentType === void 0 ? void 0 : imageExtOf(contentType);
	if (ext === void 0) return {
		ok: false,
		reason: "not-image"
	};
	const file = resolveAsset(avatarDir, petId + "-avatar" + ext);
	if (file === void 0) return {
		ok: false,
		reason: "write-failed"
	};
	for (const other of AVATAR_EXTS) {
		if (other === ext) continue;
		const stale = resolveAsset(avatarDir, petId + "-avatar" + other);
		if (stale === void 0) continue;
		try {
			unlinkSync(stale);
		} catch {}
	}
	try {
		writeFileSync(file, bytes);
	} catch {
		return {
			ok: false,
			reason: "write-failed"
		};
	}
	return { ok: true };
}

//#endregion
//#region src/host/routes/assets.ts
async function handleAssetsRoutes(deps, input) {
	const { assetRootFor, configPaths, memeDirsFor, petConfigDir, userRoot, userRootFor } = deps;
	const { rest, url } = input;
	const [scope, ...restParts] = rest.split("/");
	if (scope === "logo") {
		if (restParts.length > 0) return {
			kind: "text",
			status: 400,
			body: "dsh-pet: expected /dsh-pet-7340/logo"
		};
		const assetRoot = (url.searchParams.get("root") ?? "").trim();
		if (assetRoot !== "" && assetRoot !== "main") {
			if (!isValidPetId(assetRoot)) return {
				kind: "text",
				status: 400,
				body: "dsh-pet: invalid asset root"
			};
			const own$1 = petAvatarFile(petConfigDir, assetRoot);
			if (own$1 !== void 0) return {
				kind: "file",
				file: own$1.file,
				contentType: own$1.contentType
			};
		}
		if (assetRoot === "" || assetRoot === "main") {
			let mainSkin = {};
			try { mainSkin = readAllConfig(configPaths)?.main || {}; } catch {}
			let resolved = null;
			try { resolved = resolveActiveSkin({ packId: mainSkin.skinPack, skinId: mainSkin.avatarPreset }, { userRoot }); } catch {}
			const presetFile = resolved ? skinFilePath(resolved.pack, resolved.skin, "avatar") : void 0;
			if (presetFile !== void 0) return {
				kind: "file",
				file: presetFile,
				contentType: skinContentType(presetFile)
			};
		}
		const logo = resolveExisting(join(PACKAGE_ROOT, "assets"), "logo.png");
		if (logo === void 0) return {
			kind: "text",
			status: 404,
			body: "dsh-pet: logo not found"
		};
		return {
			kind: "file",
			file: logo,
			contentType: MIME[".png"] ?? "image/png"
		};
	}
	if (scope === "font") {
		const fontRoot = join(PACKAGE_ROOT, "assets", "fonts");
		const fontFile = resolveExisting(fontRoot, restParts.join("/"));
		if (fontFile === void 0) return {
			kind: "text",
			status: 404,
			body: "dsh-pet: font not found"
		};
		const ext$1 = fontFile.slice(fontFile.lastIndexOf(".")).toLowerCase();
		return {
			kind: "file",
			file: fontFile,
			contentType: MIME[ext$1] ?? "application/octet-stream"
		};
	}
	if (scope === "pic") {
		if (restParts[0] === "memes") {
			const segs = restParts.slice(1);
			const scoped = segs.length >= 2;
			const assetRoot = scoped ? segs[0] : "main";
			if (scoped && !isValidPetId(assetRoot)) return {
				kind: "text",
				status: 400,
				body: "dsh-pet: invalid asset root"
			};
			const rel = (scoped ? segs.slice(1) : segs).join("/");
			let picFile$1;
			for (const dir of memeDirsFor(assetRoot)) {
				picFile$1 = resolveExisting(dir, rel);
				if (picFile$1 !== void 0) break;
			}
			if (picFile$1 === void 0) return {
				kind: "text",
				status: 404,
				body: "dsh-pet: pic not found"
			};
			const ext$2 = picFile$1.slice(picFile$1.lastIndexOf(".")).toLowerCase();
			return {
				kind: "file",
				file: picFile$1,
				contentType: MIME[ext$2] ?? "application/octet-stream"
			};
		}
		const picRel = restParts.join("/");
		const picFile = resolveExisting(join(userRoot, "pic"), picRel) ?? resolveExisting(join(PACKAGE_ROOT, "assets", "pic"), picRel);
		if (picFile === void 0) return {
			kind: "text",
			status: 404,
			body: "dsh-pet: pic not found"
		};
		const ext$1 = picFile.slice(picFile.lastIndexOf(".")).toLowerCase();
		return {
			kind: "file",
			file: picFile,
			contentType: MIME[ext$1] ?? "application/octet-stream"
		};
	}
	if (scope === "sound") {
		const soundRoot = join(PACKAGE_ROOT, "assets", "sound");
		const soundFile = resolveExisting(soundRoot, restParts.join("/"));
		if (soundFile === void 0) return {
			kind: "text",
			status: 404,
			body: "dsh-pet: sound not found"
		};
		const ext$1 = soundFile.slice(soundFile.lastIndexOf(".")).toLowerCase();
		return {
			kind: "file",
			file: soundFile,
			contentType: MIME[ext$1] ?? "application/octet-stream"
		};
	}
	if (scope === "capybara") {
		const rel = restParts.join("/");
		const file = resolveExisting(join(PACKAGE_ROOT, "assets", "capybara"), rel);
		if (file === void 0) return {
			kind: "text",
			status: 404,
			body: "dsh-pet: capybara asset not found"
		};
		const ext$cap = file.slice(file.lastIndexOf(".")).toLowerCase();
		return {
			kind: "file",
			file,
			contentType: MIME[ext$cap] ?? "application/octet-stream"
		};
	}
	if (scope !== "thumb") return {
		kind: "text",
		status: 400,
		body: "dsh-pet: expected /dsh-pet-7340/thumb/<petId>/<file>"
	};
	const [petId, ...nameParts] = restParts;
	if (!petId || nameParts.length === 0) return {
		kind: "text",
		status: 400,
		body: "dsh-pet: expected /dsh-pet-7340/thumb/<petId>/<file>"
	};
	if (!isValidPetId(petId)) return {
		kind: "text",
		status: 400,
		body: "dsh-pet: invalid pet id"
	};
	const fileName = nameParts.join("/");
	const ext = fileName.slice(fileName.lastIndexOf(".")).toLowerCase();
	if (ext !== ".webm" && ext !== ".mov") return {
		kind: "text",
		status: 400,
		body: "dsh-pet: unsupported animation format (expected .webm or .mov)"
	};
	const extraAnimDir = resolveAsset(petConfigDir, petId + "-animation");
	/** Поиск одноимённых материалов по расширению (Эксклюзивные каталоги имеют приоритет; В противном случае пользователь root → Бао Нэгэн) */
	const findAnim = (e) => {
		const name$1 = fileName.replace(/\.(webm|mov)$/i, "") + e;
		return extraAnimDir !== void 0 && existsSync(extraAnimDir) ? resolveExisting(extraAnimDir, name$1) : resolveExisting(userRootFor(e), name$1) ?? resolveExisting(assetRootFor(e), name$1);
	};
	let file = findAnim(ext);
	let servedExt = ext;
	if (file === void 0 && ext === ".mov") {
		const fb = findAnim(".webm");
		if (fb !== void 0) {
			file = fb;
			servedExt = ".webm";
		}
	}
	if (file === void 0) return {
		kind: "text",
		status: 404,
		body: "dsh-pet: asset not found"
	};
	return {
		kind: "file",
		file,
		contentType: MIME[servedExt] ?? "application/octet-stream"
	};
}

//#endregion
//#region src/host/routes/attachment.ts
/** Вложение Юридическая форма id Валера 18 (Те же правила, что и для службы подключения хоста): `sha256:` + 64 строчные буквы hex.  */
const ATTACHMENT_ID = /^sha256:[a-f0-9]{64}$/;
async function handleAttachmentRoutes(deps, input) {
	const { method, rest, url } = input;
	if (rest === "attachment") {
		if (method !== "GET") return {
			kind: "text",
			status: 405,
			body: "dsh-pet: method not allowed"
		};
		const id = url.searchParams.get("id") ?? "";
		if (!ATTACHMENT_ID.test(id)) return {
			kind: "text",
			status: 400,
			body: "dsh-pet: invalid attachment id"
		};
		const sink = deps.optionalService("attachments");
		const file = locate(sink, id);
		if (file === void 0) return {
			kind: "text",
			status: 404,
			body: "dsh-pet: attachment not found"
		};
		const contentType = sniffImageType(file);
		if (contentType === void 0) return {
			kind: "text",
			status: 404,
			body: "dsh-pet: attachment is not a displayable image"
		};
		return {
			kind: "file",
			file,
			contentType
		};
	}
	return void 0;
}
/** Поиск объектов с помощью сервисов вложений; Отсутствует услуга, Серверная часть, не основанная на файлах, Возвращается, если ссылка недопустима или объект удален. undefined.  */
function locate(sink, id) {
	if (typeof sink?.imageHostPath !== "function") return void 0;
	try {
		const file = sink.imageHostPath({ attachmentId: id });
		return file !== void 0 && existsSync(file) ? file : void 0;
	} catch {
		return void 0;
	}
}
/** Определить тип изображения по заголовку файла; Распознавать только четыре типа служб вложений, которые будут сохранены, Невозможно прочитать или распознать возврат undefined.  */
function sniffImageType(file) {
	try {
		const fd = openSync(file, "r");
		try {
			const head = Buffer.alloc(IMAGE_HEAD_BYTES);
			return imageTypeOf(head, readSync(fd, head, 0, IMAGE_HEAD_BYTES, 0));
		} finally {
			closeSync(fd);
		}
	} catch {
		return void 0;
	}
}

//#endregion
//#region src/host/routes/avatar.ts
/** Верхний предел декодированных байтов: Независимо определяется размером аватара, Независимо от ограничения тела запроса.  */
const MAX_AVATAR_BYTES = 768 * 1024;
async function handleAvatarRoutes(deps, input) {
	if (input.rest === "pet-avatar") return acceptUpload(deps, input);
	return void 0;
}
/**
* Принять одну загрузку. 
*
* @param deps - Зависимости уровня маршрутизации (Используется только каталог файла pet.). 
* @param input - Запрос решен (Метод, URL, Тело запроса). 
* @returns Успех, или бизнес, сегментированный по причине/Протокол не выполнен. 
*/
async function acceptUpload(deps, input) {
	if (input.method !== "POST") return methodNotAllowed();
	const assetRoot = (input.url.searchParams.get("root") ?? "").trim();
	if (assetRoot === "") return failResult("bad-request", "Не указан параметр root (корень ресурсов)");
	if (!isValidPetId(assetRoot)) return failResult("bad-request", "Недопустимый корень ресурсов");
	if (assetRoot === "main") return failResult("bad-request", "Встроенной записи нельзя сменить аватар: main не записывается в каталог pet/");
	let raw;
	try {
		raw = JSON.parse(input.body ?? "");
	} catch {
		return invalidJson();
	}
	const base64 = typeof raw === "object" && raw !== null ? raw.base64 : void 0;
	if (typeof base64 !== "string" || base64 === "") return failResult("bad-request", "Поле base64 должно быть непустой строкой");
	const bytes = Buffer.from(base64, "base64");
	if (bytes.length === 0 || bytes.toString("base64") !== base64) return failResult("bad-request", "Некорректные данные base64");
	if (bytes.length > MAX_AVATAR_BYTES) return payloadTooLarge("Аватар превышает 768 KiB");
	const saved = savePetAvatar(deps.petConfigDir, assetRoot, bytes);
	if (!saved.ok) return saved.reason === "not-image" ? failResult("unsupported", "Поддерживаются только PNG / JPEG / WebP / GIF") : failResult("internal-error", "Не удалось записать аватар");
	return okResult({ ok: true });
}

//#endregion
//#region src/host/routes/balance.ts
async function handleBalanceRoutes(deps, input) {
	const { configPaths, lockBlocked, refreshBalance, requirePet, surfaceBlocked } = deps;
	const { method, rest, url } = input;
	if (rest === "balance/providers") {
		if (method !== "GET") return methodNotAllowed();
		if (VALERA_ARCHIVE_DISABLED.balance) return failResult("disabled", "Баланс отключён и перенесён в архив");
		return okResult({
			ok: true,
			...deps.balance.list()
		});
	}
	if (rest !== "balance") return void 0;
	if (VALERA_ARCHIVE_DISABLED.balance) return failResult("disabled", "Баланс отключён и перенесён в архив");
	if (method !== "POST") return methodNotAllowed();
	const requested = String(url.searchParams.get("pet") ?? "").trim();
	const provider = String(url.searchParams.get("provider") ?? "").trim() || void 0;
	if (requested === "") {
		await refreshBalance(true, void 0, provider);
		return okResult({ ok: true });
	}
	try {
		const cfg = readAllConfig(configPaths);
		const who = requirePet(url.searchParams, () => cfg, { surface: true });
		if (!who.ok) return who.res;
		const noSurface = surfaceBlocked(cfg, who.petId, url.searchParams);
		if (noSurface) return noSurface;
		const blocked = lockBlocked(who.petId, url.searchParams);
		if (blocked) return blocked;
		await refreshBalance(true, who.petId, provider);
		return okResult({ ok: true });
	} catch (e) {
		return failResult("generate-error", e instanceof Error ? e.message : String(e));
	}
}

//#endregion
//#region src/host/routes/character.ts
/** Внутри сумки assets корень: Кнопка изображения персонажа `<Материальный корень>-character.<ext>` Плитка здесь, и `logo.png` Тот же слой.  */
const PACKAGE_ASSETS_DIR = join(PACKAGE_ROOT, "assets");
/** Последовательность обнаружения: Обычно только одна копия, Порядок влияет только на то, какая копия будет сделана, если сосуществуют несколько копий..  */
const CHARACTER_EXTS = [
	".png",
	".jpg",
	".jpeg",
	".webp",
	".gif"
];
async function handleCharacterRoutes(deps, input) {
	if (input.rest !== "character") return void 0;
	const { configPaths, userRoot } = deps;
	const assetRoot = (input.url.searchParams.get("root") ?? "").trim();
	if (assetRoot === "") return {
		kind: "text",
		status: 400,
		body: "dsh-pet: expected /dsh-pet-7340/character?root=<Материальный корень>"
	};
	if (!isValidPetId(assetRoot)) return {
		kind: "text",
		status: 400,
		body: "dsh-pet: invalid asset root"
	};
	if (assetRoot === "main") {
		let mainSkin = {};
		try { mainSkin = readAllConfig(configPaths)?.main || {}; } catch {}
		let resolved = null;
		try { resolved = resolveActiveSkin({ packId: mainSkin.skinPack, skinId: mainSkin.avatarPreset }, { userRoot }); } catch {}
		const presetFile = resolved ? skinFilePath(resolved.pack, resolved.skin, "avatar") : void 0;
		if (presetFile !== void 0) return {
			kind: "file",
			file: presetFile,
			contentType: skinContentType(presetFile)
		};
	}
	const found = findCharacter(deps.petConfigDir, assetRoot);
	if (found === void 0) return {
		kind: "text",
		status: 404,
		body: "dsh-pet: character not found"
	};
	return {
		kind: "file",
		file: found.file,
		contentType: found.contentType
	};
}
/**
* Найти изображения персонажей по корню материала: `pet/` Приоритет, Внутренний карман сумки. 
*
* Расширения занесены только в белый список, Не сканировать по каталогу: В каталоге пользователя могут быть другие файлы, При сканировании ненужные файлы рассматриваются как графы символов.. 
* @param petDir - `pet/` Оглавление (pet pack Расположение корня материала). 
* @param assetRoot - Подтвержденный корень материала. 
* @returns хит-файл; Нет 5 undefined. 
*/
function findCharacter(petDir, assetRoot) {
	const name$1 = assetRoot + "-character";
	for (const dir of [petDir, PACKAGE_ASSETS_DIR]) for (const ext of CHARACTER_EXTS) {
		const hit = resolveExisting(dir, name$1 + ext);
		if (hit !== void 0) return {
			file: hit,
			contentType: MIME[ext] ?? "application/octet-stream"
		};
	}
	return void 0;
}

//#endregion
//#region src/shared/chat/length.ts
const CHAT_MESSAGE_LIMIT = 2e3;

//#endregion
//#region src/host/image-attachment.ts
/** Разрешенные типы мультимедиа; Порядок, используемый для ошибочного копирования, Сохраняйте копию фактов в белом списке службы прикрепления хоста..  */
const MEDIA_TYPES = [
	"image/png",
	"image/jpeg",
	"image/webp",
	"image/gif"
];
/** base64 Максимальное количество символов: 5 MiB После декодирования примерно 6,990,508 символ; Верхний предел тела запроса 10 MiB, Остальное остается на усмотрение JSON Оболочка и текст Один из.  */
const MAX_BASE64_CHARS = 7e6;
function parseImageAttachment(raw) {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {
		ok: false,
		message: "attachment должен быть объектом"
	};
	const { mediaType, data } = raw;
	if (typeof mediaType !== "string" || !MEDIA_TYPES.includes(mediaType)) return {
		ok: false,
		message: `attachment.mediaType должно быть ${MEDIA_TYPES.join(" / ")} Валера 19`
	};
	if (typeof data !== "string" || data === "") return {
		ok: false,
		message: "attachment.data не должно быть пустым base64 строка 2"
	};
	if (data.length > MAX_BASE64_CHARS) return {
		ok: false,
		message: "attachment.data слишком долго (Пожалуйста, сожмите или уменьшите разрешение.)"
	};
	const decoded = Buffer.from(data, "base64");
	if (decoded.length === 0 || decoded.toString("base64") !== data) return {
		ok: false,
		message: "attachment.data незаконно base64"
	};
	return {
		ok: true,
		mediaType,
		bytes: new Uint8Array(decoded)
	};
}

//#endregion
//#region src/host/routes/chat.ts
async function handleChatRoutes(deps, input) {
	const { configPaths, log, memoryPath, memoryRounds, readMemory, requirePet } = deps;
	const { body, method, rest, url } = input;
	if (rest === "chat/memory") {
		if (method !== "GET" && method !== "DELETE") return methodNotAllowed();
		try {
			if (method === "DELETE") return okResult(await deps.deleteOrphans());
			return okResult({
				ok: true,
				orphans: await deps.orphanHistory()
			});
		} catch (e) {
			return failResult("generate-error", e instanceof Error ? e.message : String(e));
		}
	}
	if (rest === "chat") {
		if (method !== "GET" && method !== "POST" && method !== "DELETE") return methodNotAllowed();
		try {
			const roundsRaw = method === "GET" ? url.searchParams.get("rounds") : null;
			let roundsOverride = null;
			if (roundsRaw !== null && roundsRaw.trim() !== "") {
				const n = Number(roundsRaw);
				if (!Number.isInteger(n) || n < 0 || n > 200) return failResult("bad-request", "rounds должно быть целым числом 0–200 (если не указано — берётся из настроек)");
				roundsOverride = n;
			}
			let tsList;
			if (method === "DELETE") {
				const parsed = parseTsList(url.searchParams.getAll("ts"));
				if (parsed === null) return failResult("bad-request", "ts должно быть неотрицательным целым числом (метка времени в миллисекундах)");
				tsList = parsed.length > 0 ? parsed : void 0;
			}
			let cfgCache;
			const cfg = () => cfgCache ?? (cfgCache = readAllConfig(configPaths));
			const who = requirePet(url.searchParams, cfg, { surface: method === "POST" });
			if (!who.ok) return who.res;
			const petId = who.petId;
			if (method === "GET") {
				const mem = await readMemory();
				const rawMessages = mem[who.entry]?.[petId]?.messages;
				const list = Array.isArray(rawMessages) ? rawMessages.filter((m) => m && typeof m.content === "string") : [];
				if (rawMessages !== void 0 && !Array.isArray(rawMessages)) log.error(`[dsh-pet] Аномальная структура памяти (messages не является массивом)pet=${petId}, Обработка как пустая история: ${memoryPath}`);
				const rounds = roundsOverride ?? memoryRounds(who.conf);
				const sliced = sliceMemoryRounds(list, rounds);
				// Старые мемы в истории не показываем и не отдаём; сами записи memory.json не меняем, чтобы архив вернул их.
				const messages = VALERA_ARCHIVE_DISABLED.pictures ? sliced.map((m) => {
					if (!m || typeof m !== "object" || m.meme === void 0) return m;
					const copy = { ...m };
					delete copy.meme;
					return copy;
				}) : sliced;
				return okResult({
					ok: true,
					messages,
					rounds
				});
			}
			if (method === "DELETE") return okResult(await deps.deleteHistory(petId, tsList));
			return await postChat(deps, petId, body);
		} catch (e) {
			return failResult("generate-error", e instanceof Error ? e.message : String(e));
		}
	}
	return void 0;
}
/**
* Анализ DELETE Валера `?ts=` (Повторяемый). 
*
* @param raws - Все в строке запроса Исходное значение `ts` Валера 20. 
* @returns Массив временных меток после дедупликации; Возвращается, если какое-либо значение не является неотрицательным целым числом. `null` (Переадресация звонящего bad-request). 
*/
function parseTsList(raws) {
	const out = [];
	for (const raw of raws) {
		const n = Number(raw);
		if (raw.trim() === "" || !Number.isInteger(n) || n < 0) return null;
		out.push(n);
	}
	return [...new Set(out)];
}
/**
* POST /chat: Парсинг текста и дополнительных изображений, Оставьте генерацию ответов на уровне диалога.. 
*
* @param deps - Зависимости маршрутизации. 
* @param petId - Домашние животные, существование которых подтверждено id. 
* @param body - Исходный текст тела запроса; незаконно 2 JSON Ши Хуэй 400. 
* @returns Тот же ответ, что и перед добавлением изображения: Успех приносит только `text` (Рядом с картинкой есть еще один `image`). 
*/
async function postChat(deps, petId, body) {
	let parsed;
	try {
		parsed = JSON.parse(body ?? "null") ?? {};
	} catch {
		return invalidJson();
	}
	const text = typeof parsed.text === "string" ? parsed.text.trim() : "";
	if (!text) return failResult("bad-request", "Пустое сообщение");
	if (text.length > CHAT_MESSAGE_LIMIT) return failResult("bad-request", `Сообщение слишком длинное (Ограниченный ${CHAT_MESSAGE_LIMIT} слова)`);
	const admitted = await admitImage(deps, parsed.attachment);
	if (!admitted.ok) return admitted.res;
	if (typeof deps.chatOrTask === "function") return okResult(await deps.chatOrTask(petId, text, admitted.ref, parsed));
	return okResult(await deps.chatWithPet(petId, text, admitted.ref));
}
/**
* Проверьте параметры изображения и отправьте его в службу вложений хоста для размещения.. 
*
* @param deps - Зависимости маршрутизации (Опыт работы с вложениями optionalService мягкая выборка, Не вхожу inject). 
* @param raw - в теле запроса `attachment` исходное значение; `undefined` означает, что изображение не загружено.. 
* @returns Ссылка на изображение, размещенное на рынке, или ответ об ошибке, который может быть возвращен напрямую. 
*/
async function admitImage(deps, raw) {
	if (raw === void 0) return { ok: true };
	const parsed = parseImageAttachment(raw);
	if (!parsed.ok) return {
		ok: false,
		res: failResult("bad-request", parsed.message)
	};
	const sink = deps.optionalService("attachments");
	if (typeof sink?.saveImages !== "function") return {
		ok: false,
		res: failResult("bad-request", "Текущий режим не поддерживает изображения (нет службы вложений)")
	};
	const maxBytes = sink.imageLimits?.maxImageBytes;
	if (maxBytes !== void 0 && parsed.bytes.length > maxBytes) return {
		ok: false,
		res: failResult("bad-request", `Изображение слишком большое (Верхний предел ${maxBytes} Байт, Пожалуйста, сожмите или уменьшите разрешение.)`)
	};
	try {
		const [ref] = await sink.saveImages([{
			data: parsed.bytes,
			mediaType: parsed.mediaType
		}]);
		if (ref === void 0) return {
			ok: false,
			res: failResult("generate-error", "Служба вложений не вернула ссылку на изображение")
		};
		return {
			ok: true,
			ref
		};
	} catch (e) {
		return {
			ok: false,
			res: failResult("generate-error", e instanceof Error ? e.message : String(e))
		};
	}
}

//#endregion
//#region src/host/storage-paths.ts
const DESKTOP_APP_NAME = "dsh-pet-electron-helper";
/** Electron Загрузить имя кэшированного приложения (@electron/get Написать до смерти env-paths('electron'), не имеет ничего общего с названием плагина).  */
const ELECTRON_PATHS_NAME = "electron";
/**
* Рабочий стол Эквивалентный вывод userData Оглавление (Electron app.getPath('userData') Валера 21). 
* Выравнивание по платформам Electron Калибр: win32 = %APPDATA%\<name>, darwin = ~/Library/Application Support/<name>, 
* linux = $XDG_CONFIG_HOME/<name>, Правила не установлены ~/.config/<name>. 
*/
function desktopUserDataDir(input) {
	const { home, env = process.env, platform = process.platform } = input;
	if (platform === "win32") return join(env.APPDATA || join(home, "AppData", "Roaming"), DESKTOP_APP_NAME);
	if (platform === "darwin") return join(home, "Library", "Application Support", DESKTOP_APP_NAME);
	return join(env.XDG_CONFIG_HOME || join(home, ".config"), DESKTOP_APP_NAME);
}
/**
* Electron Каталог кэша загрузки установочного пакета (@electron/get По умолчанию cacheRoot = env-paths('electron').cache). 
* win32 в LOCALAPPDATA Еще один слой ниже Cache, macOS Использовать ~/Library/Caches, Linux Использовать $XDG_CACHE_HOME
*  (По умолчанию ~/.cache). Этот каталог похож на другие Совместное использование инструментов для @electron/get Валера 22, Удалите его и в следующий раз просто скачайте заново.. 
*/
function electronCacheDir(input) {
	const { home, env = process.env, platform = process.platform } = input;
	if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), ELECTRON_PATHS_NAME, "Cache");
	if (platform === "darwin") return join(home, "Library", "Caches", ELECTRON_PATHS_NAME);
	return join(env.XDG_CACHE_HOME || join(home, ".cache"), ELECTRON_PATHS_NAME);
}
function storageEntries(input) {
	const items = [
		{
			key: "userData",
			path: input.userDataRoot
		},
		{
			key: "electron",
			path: input.electronDir
		},
		{
			key: "desktopCache",
			path: desktopUserDataDir(input)
		},
		{
			key: "electronCache",
			path: electronCacheDir(input)
		},
		{
			key: "package",
			path: input.packageRoot
		}
	];
	return items.map((it) => ({
		...it,
		exists: existsSync(it.path)
	}));
}
function profileNameFrom(packageRoot$1) {
	const m = /[\\/]profiles[\\/]([^\\/]+)[\\/]node_modules[\\/][^\\/]+[\\/]?$/.exec(packageRoot$1);
	return m?.[1];
}

//#endregion
//#region src/host/helper/electron.ts
const packageRoot = PACKAGE_ROOT;
const defaultHelperMain = resolve(packageRoot, "runtime", "electron-helper", "main.js");
const DESKTOP_DEBUG_PORT = 0;
/** Сила XWayland Валера Chromium переключатель 2: Wayland Расположение маленьких окон в основном режиме/Закрепить вверху/Проникновение недоступно.  */
const OZONE_X11_SWITCH = "--ozone-platform=x11";
function shouldForceXWayland(env = process.env, platform = process.platform) {
	return platform === "linux" && Boolean(env.WAYLAND_DISPLAY) && Boolean(env.DISPLAY);
}
function helperLaunchArgs$1(helperPath, options = {}) {
	const debugPort = options.debugPort ?? DESKTOP_DEBUG_PORT;
	const switches = [];
	if (options.forceX11 === true) switches.push(OZONE_X11_SWITCH);
	if (debugPort > 0) switches.push("--remote-debugging-port=" + debugPort);
	return [...switches, helperPath];
}
/** Выполняйте только базовую проверку файлов: Не проверять двоичный формат, И при этом он фактически не выдвигает кандидата.  */
function isNonEmptyFile(path) {
	try {
		const stat$1 = statSync(path);
		return stat$1.isFile() && stat$1.size > 0;
	} catch {
		return false;
	}
}
function resolveElectronPath(candidates = []) {
	const seen = new Set();
	const list = [];
	const push = (value) => {
		if (!value || seen.has(value)) return;
		seen.add(value);
		list.push(value);
	};
	for (const value of candidates) push(value);
	if (process.env.DSH_PET_ELECTRON_PATH) push(process.env.DSH_PET_ELECTRON_PATH);
	push(defaultElectronExe());
	return list.find(isNonEmptyFile);
}
function hasGraphicalDisplay() {
	if (process.platform !== "linux") return true;
	if (process.env.DSH_PET_DESKTOP_FORCE === "1") return true;
	return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}
/** Текущий идентификатор платформы (win32 / darwin / linux).  */
const PLAT = process.platform;
/** $DSH_HOME/electron В целевом каталоге, Относительный путь к исполняемому файлу (Пресс-платформа).  */
const ELECTRON_REL = PLAT === "win32" ? "electron.exe" : PLAT === "darwin" ? join("Electron.app", "Contents", "MacOS", "Electron") : "electron";
function electronLandingDir() {
	return join(dshHomeDir(), "electron");
}
function defaultElectronExe() {
	return join(electronLandingDir(), ELECTRON_REL);
}
function readElectronVersion(electronExe) {
	try {
		const version = readFileSync(join(dirname(electronExe), "version"), "utf8").trim();
		return /^\d+\.\d+\.\d+/.test(version) ? version : void 0;
	} catch {
		return void 0;
	}
}
async function ensureElectronDownload(options = {}) {
	const version = options.version || process.env.DSH_PET_ELECTRON_VERSION || "45.5.0";
	const mirror = options.mirror || process.env.DSH_PET_ELECTRON_MIRROR || "https://npmmirror.com/mirrors/electron/";
	const timeoutMs = options.timeoutMs ?? 10 * 60 * 1e3;
	const targetDir = electronLandingDir();
	const exe = defaultElectronExe();
	if (isNonEmptyFile(exe)) return exe;
	const sink = options.logger ?? console;
	const log = (message) => sink.info?.(`[dsh-pet] ${message}`);
	const warn = (message) => sink.warn?.(`[dsh-pet] ${message}`);
	const info = (consoleText, text, done = false) => {
		log(consoleText);
		options.onLog?.({
			text,
			level: "info",
			done
		});
	};
	const fail = (consoleText, text) => {
		warn(consoleText);
		options.onLog?.({
			text,
			level: "warn",
			done: true
		});
	};
	const startedAt = Date.now();
	if (existsSync(exe)) info(`Electron cache is empty or not a regular file: ${exe}`, "Electron Кэш недействителен, Приготовьтесь к повторной загрузке");
	info(`Electron not found, downloading v${version} (${PLAT}-${process.arch}) ...`, `Загрузка Electron ${version}`);
	try {
		mkdirSync(targetDir, { recursive: true });
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(new Error(`Electron download timed out after ${timeoutMs}ms`)), timeoutMs);
		timer.unref?.();
		let nextLogAt = Date.now() + 3e3;
		try {
			const { downloadArtifact } = await import("@electron/get");
			const zipPath = await downloadArtifact({
				version: `v${version}`,
				artifactName: "electron",
				mirrorOptions: { mirror: mirror.replace(/\/$/, "") + "/" },
				downloadOptions: {
					signal: controller.signal,
					quiet: true,
					getProgressCallback: async (progress) => {
						const now = Date.now();
						if (!progress.total || now < nextLogAt) return;
						nextLogAt = now + 3e3;
						const doneMb = (progress.transferred / 1024 / 1024).toFixed(1);
						const totalMb = (progress.total / 1024 / 1024).toFixed(1);
						const percent = Math.min(100, Math.floor(progress.transferred / progress.total * 100));
						info(`downloading ${doneMb}MB / ${totalMb}MB`, `Electron Скачать ${percent}% · ${doneMb}/${totalMb}MB`);
					}
				}
			});
			const seconds = ((Date.now() - startedAt) / 1e3).toFixed(1);
			info(`download complete (${seconds}s), extracting to ${targetDir} ...`, `Загрузка завершена (${seconds}s), Распаковка`);
			const { default: extract } = await import("@electron-internal/extract-zip");
			await extract(zipPath, { dir: targetDir });
			if (!isNonEmptyFile(exe)) throw new Error(`Electron zip extracted, but ${ELECTRON_REL} is missing, empty or not a regular file`);
			const readySeconds = ((Date.now() - startedAt) / 1e3).toFixed(1);
			info(`ready in ${readySeconds}s: ${exe}`, `Electron Готово (${readySeconds}s), Запуск домашнего питомца на рабочем столе`, true);
			return exe;
		} finally {
			clearTimeout(timer);
		}
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		fail(`ensure failed: ${reason}`, `Electron Не удалось загрузить: ${reason}`);
		warn("desktop pet unavailable. Set DSH_PET_ELECTRON_PATH to an existing Electron, or retry later.");
		return void 0;
	}
}
function defaultLaunch(options = {}) {
	const electronPath = resolveElectronPath([options.electronPath]);
	if (!electronPath) throw new Error("dsh-pet: cannot resolve Electron executable. Set DSH_PET_ELECTRON_PATH or install electron.");
	const helperPath = options.helperPath || defaultHelperMain;
	return {
		command: electronPath,
		args: helperLaunchArgs$1(helperPath, { forceX11: shouldForceXWayland() })
	};
}

//#endregion
//#region src/host/helper/bridge.ts
const BRIDGE_PREFIX = "dsh-pet-bridge:";

//#endregion
//#region src/host/helper/restart.ts
const HELPER_STOP_TIMEOUT_MS = 3e3;
const HELPER_STOP_GRACE_MS = 1e3;
const HELPER_STABLE_MS = 3 * 60 * 1e3;
/** Electron Код выхода при сбое инициализации песочницы Два метода отчетности 0x80000003 (STATUS_BREAKPOINT); Node основаны на `>>> 0` Объединить.  */
const SANDBOX_INIT_FAILED_CODE = 2147483651;
/** Отступать только в течение этого временного окна, и нет строки вывода, рассматривает выход только как«Невозможно запустить песочницу.».  */
const SANDBOX_FALLBACK_WINDOW_MS = 5e3;
function restartBackoffDelayMs(consecutiveFailures, baseMs = 750) {
	const MAX = 3e4;
	const raw = baseMs * 2 ** Math.max(0, consecutiveFailures);
	return Math.min(raw, MAX);
}
function shouldCircuitBreak(consecutiveFailures, limit = 12) {
	return consecutiveFailures >= limit;
}
function helperRunIsStable(elapsedMs) {
	return elapsedMs >= HELPER_STABLE_MS;
}
/** Windows NTSTATUS Код выхода → Китайская фраза; Только принять«Процесс был немедленно прекращен системой»Эта категория, Остальные не включены.  */
const WINDOWS_EXIT_MEANINGS = {
	3221225477: "Нарушение прав доступа",
	[SANDBOX_INIT_FAILED_CODE]: "Точка останова (Не удалось инициализировать песочницу)",
	3221225781: "Отсутствует DLL",
	3221225794: "DLL Не удалось инициализировать"
};
/**
* Переведите код завершения дочернего процесса в человеческое предложение.. 
*
* Только признавать Windows Валера NTSTATUS Форма 2 (беззнаковое значение ≥ 0x80000000): POSIX Код выхода только 0–255, не попадет в эту таблицу. 
* Введите женьшень и одновременно распознайте его Два способа сообщить о Node Валера 23——`3221225477` и `-1073741819` указывает на то же самое `0xC0000005`. 
* @param code - Код завершения дочернего процесса; null означает завершение по сигналу. 
* @returns Китайская фраза; Не включено или code для Возвращается, когда null Валера 24 undefined. 
*/
function explainExitCode(code) {
	if (code === null) return void 0;
	return WINDOWS_EXIT_MEANINGS[code >>> 0];
}
function describeExit(code, signal) {
	return `code=${String(code)}${describeCodeDetail(code)}, signal=${String(signal)}`;
}
/** Описание кода выхода в скобках: Морфологический образ NTSTATUS Просто добавьте шестнадцатеричный код, Если значение не включено, остается только шестнадцатеричное число..  */
function describeCodeDetail(code) {
	if (code === null) return "";
	const unsigned = code >>> 0;
	if (unsigned < 2147483648) return "";
	const hex = `0x${unsigned.toString(16).toUpperCase()}`;
	const meaning = explainExitCode(code);
	return ` (${meaning ? `${hex} ${meaning}` : hex})`;
}
function crashLoopAdvice(platform) {
	const raise = "Или предположим, DSH_PET_RESTART_MAX_FAILURES Перезапуск после увеличения лимита повторных попыток.. ";
	if (platform === "win32") return `Изменить еще один Electron версия (Удалить журнал Каталог, на который указывает electron= Валера 25, Использовать DSH_PET_ELECTRON_VERSION Перезагрузка после указания доступной версии), Или используйте DSH_PET_ELECTRON_PATH указывает на окно, которое может открыть этот компьютер. electron.exe; ${raise}`;
	if (platform === "linux") return `Подтвердите, что среда отображения доступна (DISPLAY / WAYLAND_DISPLAY, Используется при отсутствии дисплея Xvfb Параллельно DSH_PET_DESKTOP_FORCE=1); ${raise}`;
	return `Использовать DSH_PET_ELECTRON_PATH указывает на окно, которое может открыть этот компьютер. Electron; ${raise}`;
}
function shouldFallbackToNoSandbox(input) {
	if (input.alreadyApplied || input.customCommand || input.sandboxOptOut) return false;
	if (input.code === null || input.code >>> 0 !== SANDBOX_INIT_FAILED_CODE) return false;
	if (input.sawOutput) return false;
	return input.ranMs < SANDBOX_FALLBACK_WINDOW_MS;
}
function helperOutputIsMeaningful(chunk) {
	return Boolean(chunk.trim());
}
const RESTART_BASE_MS_DEFAULT = 750;
const RESTART_MAX_FAILURES_DEFAULT = 12;
function envPositiveInt(value, fallback) {
	const parsed = Number.parseInt(String(value ?? ""), 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
function waitForChildExit(child, timeoutMs, onTimeout) {
	if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
	return new Promise((resolve$1) => {
		let giveUpTimer;
		const done = () => {
			clearTimeout(killTimer);
			if (giveUpTimer) clearTimeout(giveUpTimer);
			child.removeListener("exit", done);
			resolve$1();
		};
		const killTimer = setTimeout(() => {
			onTimeout();
			giveUpTimer = setTimeout(done, HELPER_STOP_GRACE_MS);
			giveUpTimer.unref?.();
		}, timeoutMs);
		killTimer.unref?.();
		child.once("exit", done);
	});
}
function waitChildExitWithin(child, timeoutMs) {
	if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
	return new Promise((resolve$1) => {
		const done = () => {
			clearTimeout(timer);
			child.removeListener("exit", done);
			resolve$1();
		};
		const timer = setTimeout(done, Math.max(0, timeoutMs));
		timer.unref?.();
		child.once("exit", done);
	});
}

//#endregion
//#region src/host/helper/quit.ts
const HELPER_QUIT_PATH = "/quit";
const HELPER_QUIT_REQUEST_MS = 1e3;
const HELPER_QUIT_WAIT_MS = 1500;
function quitUrlOf(callbackUrl) {
	return callbackUrl.endsWith("/respond") ? `${callbackUrl.slice(0, -8)}${HELPER_QUIT_PATH}` : callbackUrl;
}
async function requestHelperQuit(options) {
	const { callbackUrl, token, timeoutMs = HELPER_QUIT_REQUEST_MS, fetchImpl } = options;
	if (!callbackUrl || !token) return false;
	try {
		const resp = await (fetchImpl ?? fetch)(quitUrlOf(callbackUrl), {
			method: "POST",
			headers: { "x-dsh-pet-helper-token": token },
			signal: AbortSignal.timeout(timeoutMs)
		});
		return resp.ok;
	} catch {
		return false;
	}
}

//#endregion
//#region src/host/helper/child.ts
/** Идентификатор времени выполнения в журналах: ` · electron=<путь> (<версия>)`; Если версию невозможно прочитать, остается только путь..  */
function electronIdentity(electronExe) {
	const version = readElectronVersion(electronExe);
	return ` · electron=${electronExe}${version ? ` (${version})` : ""}`;
}
function helperSpawnEnv(hostPid, extra) {
	const env = {
		...process.env,
		DSH_PET_HOST_PID: String(hostPid),
		...extra
	};
	delete env.ELECTRON_RUN_AS_NODE;
	return env;
}
function helperLaunchArgs(baseArgs, opts) {
	return opts.sandboxFallback && !opts.customCommand ? ["--no-sandbox", ...baseArgs] : [...baseArgs];
}
var HelperProcess = class {
	constructor(options = {}, logger = console) {
		this.options = options;
		this.logger = logger;
		this.child = void 0;
		this.stopping = false;
		this.restartTimer = void 0;
		this.restartFailures = 0;
		this.lastStartAt = 0;
		this.stdoutBuffer = "";
		this.stderrBuffer = "";
		this.launchIdentity = "";
		this.hasSandboxFallbackApplied = false;
		this.hasChildOutput = false;
		this.callbackUrl = "";
		this.callbackToken = "";
	}
	/** Запустить дочерний процесс; Непосредственно возвращайте существующий дескриптор при запуске или остановке существующего дочернего процесса..  */
	start() {
		if (this.child || this.stopping) return this.child;
		this.lastStartAt = Date.now();
		const helperPath = this.options.helperPath || defaultHelperMain;
		const launch = this.options.command ? {
			command: this.options.command,
			args: this.options.args || [helperPath]
		} : defaultLaunch(this.options);
		const command = launch.command;
		const args = helperLaunchArgs(this.options.args || launch.args, {
			sandboxFallback: this.hasSandboxFallbackApplied,
			customCommand: Boolean(this.options.command)
		});
		if (!this.options.command && shouldForceXWayland()) this.logger.info?.("dsh-pet desktop helper: Wayland сеанс, Сила XWayland (--ozone-platform=x11)");
		else if (!this.options.command && process.platform === "linux" && process.env.WAYLAND_DISPLAY) this.logger.warn?.("dsh-pet desktop helper: чистый Wayland Нет 6 XWayland, Расположение в режиме рабочего стола/Закрепить вверху/Проникновение недоступно 2; Пожалуйста, используйте вместо этого X11 сеанс");
		this.hasChildOutput = false;
		const callbackToken = randomBytes(16).toString("hex");
		this.callbackToken = callbackToken;
		this.callbackUrl = "";
		this.launchIdentity = electronIdentity(command);
		const cwd = this.options.cwd || dshHomeDir();
		mkdirSync(cwd, { recursive: true });
		const child = spawn(command, args, {
			cwd,
			env: helperSpawnEnv(process.pid, {
				...this.options.env,
				DSH_PET_CALLBACK_TOKEN: callbackToken
			}),
			stdio: [
				"pipe",
				"pipe",
				"pipe"
			],
			windowsHide: true
		});
		this.child = child;
		const stableTimer = setTimeout(() => {
			if (this.child === child && !this.stopping) this.logger.info?.(`dsh-pet desktop helper stable for ${HELPER_STABLE_MS / 6e4}m${this.launchIdentity}`);
		}, HELPER_STABLE_MS);
		stableTimer.unref?.();
		child.once("error", (error) => {
			this.logger.error?.(`dsh-pet desktop helper failed to start: ${error.message}${this.launchIdentity}`);
			if (child.pid === void 0 && this.child === child) {
				this.child = void 0;
				clearTimeout(stableTimer);
				this.scheduleRestart();
			}
		});
		child.once("exit", (code, signal) => {
			if (this.child !== child) return;
			this.child = void 0;
			clearTimeout(stableTimer);
			if (!this.stopping) {
				if (this.applySandboxFallback(code)) return;
				this.logger.warn?.(`dsh-pet desktop helper exited (${describeExit(code, signal)})${this.launchIdentity}; restarting`);
				this.scheduleRestart();
			}
		});
		child.stdout.on("data", (chunk) => {
			const text = String(chunk);
			if (helperOutputIsMeaningful(text)) this.hasChildOutput = true;
			this.onStdoutChunk(text);
		});
		child.stderr.on("data", (chunk) => {
			this.stderrBuffer += String(chunk);
			let nl;
			while ((nl = this.stderrBuffer.indexOf("\n")) >= 0) {
				const line = this.stderrBuffer.slice(0, nl).trim();
				this.stderrBuffer = this.stderrBuffer.slice(nl + 1);
				if (!line) continue;
				const callback = /bridge callback: (http:\/\/127\.0\.0\.1:\d+)\/respond/.exec(line);
				if (callback) this.callbackUrl = `${callback[1]}/respond`;
				if (helperOutputIsMeaningful(line)) {
					this.hasChildOutput = true;
					this.logger.warn?.(`[dsh-pet desktop helper] ${line}`);
				}
			}
		});
		child.stdin?.on("error", () => {});
		return child;
	}
	/** stdout Буферизация строк: `dsh-pet-bridge:` Префикс всей строки = Запрос протокола, Отдых = строка журнала.  */
	onStdoutChunk(chunk) {
		this.stdoutBuffer += chunk;
		let nl;
		while ((nl = this.stdoutBuffer.indexOf("\n")) >= 0) {
			const line = this.stdoutBuffer.slice(0, nl);
			this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1);
			const trimmed = line.trim();
			if (!trimmed) continue;
			if (trimmed.startsWith(BRIDGE_PREFIX)) {
				this.handleBridgeLine(trimmed);
				continue;
			}
			this.logger.debug?.(`[dsh-pet desktop helper] ${trimmed}`);
		}
	}
	/** Обработка запроса протокола: Отдайте хостеру bridgeHandler, Результат нажатия id POST Ответить main.js сервер обратного вызова
	*   (cb передается по строке запроса; Не ухожу stdin —— Electron Основной процесс не может получить piped stdin) */
	async handleBridgeLine(line) {
		const child = this.child;
		if (!child?.stdin || !this.options.bridgeHandler) return;
		let req;
		try {
			req = JSON.parse(line.slice(BRIDGE_PREFIX.length));
		} catch {
			this.logger.warn?.("[dsh-pet desktop helper] bridge Соглашение незаконно, игнорируется");
			return;
		}
		if (typeof req.id !== "number") return;
		if (typeof req.cb === "string" && /^https?:[/][/]/.test(req.cb)) this.callbackUrl = req.cb;
		try {
			const resp = await this.options.bridgeHandler(req);
			this.sendBridgeResponse(req, resp);
		} catch (e) {
			this.sendBridgeResponse(req, {
				id: req.id,
				status: 500,
				contentType: "application/json; charset=utf-8",
				body: JSON.stringify({ error: `bridge handler error: ${e instanceof Error ? e.message : String(e)}` })
			});
		}
	}
	/** Отправить ответ обратно main.js: Приоритет POST передается в строке запроса cb (Локальный сервер обратного вызова); Нет 6 cb время обратной записи stdin (Совместимо с более ранними версиями).  */
	sendBridgeResponse(req, resp) {
		const cb = typeof req.cb === "string" && /^https?:[/][/]/.test(req.cb) ? req.cb : "";
		if (cb) {
			fetch(cb, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(resp)
			}).catch(() => {});
			return;
		}
		const child = this.child;
		if (!child?.stdin || child.stdin.destroyed) return;
		try {
			child.stdin.write(BRIDGE_PREFIX + JSON.stringify(resp) + "\n");
		} catch {}
	}
	/** Установите стоповый бит и очистите таймер перезапуска.: Затем дочерний процесс exit больше нельзя рассматривать как сбой и перезапуск.  */
	beginStop(reason) {
		this.stopping = true;
		if (this.restartTimer) clearTimeout(this.restartTimer);
		this.restartTimer = void 0;
		this.logger.debug?.(`dsh-pet desktop helper stopping (${reason})`);
	}
	/** Стоп helper: отправить SIGTERM возвращает, Не ждите, пока он выйдет. Хост выходит / Используйте этот путь в качестве пути для удаления плагина.——Хост скоро исчезнет
	*   (Windows Да 2 job объект, POSIX Да 2 helper собственный host-liveness Скажи правду). 
	*  В сценариях, требующих немедленного перезапуска после остановки, необходимо использовать stopAndWait(), В противном случае старые и новые процессы на короткое время будут перекрываться..  */
	stop(reason = "plugin-disposed") {
		this.beginStop(reason);
		const child = this.child;
		if (!child) return;
		child.kill();
	}
	/**
	* Стоп helper и подождите, пока он действительно выйдет: Отправляется только один раз SIGTERM Просто spawn Новые процессы запрещены——Electron Получено SIGTERM После 2
	* Закрыть окно, Уничтожить GPU/Наборщик анимации работает асинхронно. (Сотни ms из), старое окно (старый размер)еще не исчез, Нарисовано новое окно, 
	* ненадолго появится на рабочем столе«Два питомца». Итак: ① предшествует `stopping` (автор beginStop() Завершено), На этот раз логика Стража не должна измениться.
	* Активная остановка, ошибочно расцененная как сбой, и автоматический перезапуск; ② Пожалуйста, сначала попросите его отступить (POST /quit): Windows вкл. kill() Да 3 TerminateProcess, 
	* Сигнал не может быть достигнут JS, before-quit Не беги, Никто не удаляет значок в трее——Перезапустите несколько раз, чтобы увеличить количество областей уведомлений.«Значок призрака»; ③ Просто подожди
	* `exit` Нет, подождите `close`——stdio Канал закрывается задолго до фактического завершения процесса; ④ `timeoutMs` — общий бюджет всей остановки.: Пожалуйста, отмените
	* Запрос, Подождите, пока он отступит сам., и т. д. kill вступает в силу с того же deadline пряжка; Обновление после исчерпания бюджета SIGKILL Дай еще раз 1s Грейс, 
	* Сохранение конфигурации не должно висеть бесконечно. 
	*/
	async stopAndWait(reason = "plugin-disposed", timeoutMs = HELPER_STOP_TIMEOUT_MS) {
		this.beginStop(reason);
		const child = this.child;
		if (!child) return;
		const deadline = Date.now() + timeoutMs;
		const remaining = () => Math.max(0, deadline - Date.now());
		const canRequestQuit = Boolean(this.callbackUrl && this.callbackToken);
		const accepted = canRequestQuit ? await requestHelperQuit({
			callbackUrl: this.callbackUrl,
			token: this.callbackToken,
			timeoutMs: Math.max(1, Math.min(HELPER_QUIT_REQUEST_MS, remaining()))
		}) : false;
		if (!canRequestQuit) this.logger.debug?.(`dsh-pet desktop helper Нет адреса обратного вызова/токен, Убить напрямую (${reason})`);
		else if (!accepted) this.logger.warn?.(`dsh-pet desktop helper Не удалось вывести средства., Возврат к жесткому убийству (${reason})`);
		if (accepted) {
			await waitChildExitWithin(child, Math.min(HELPER_QUIT_WAIT_MS, remaining()));
			if (this.child !== child) return;
		}
		try {
			child.kill();
		} catch {}
		const killBudget = remaining();
		await waitForChildExit(child, killBudget, () => {
			this.logger.warn?.(`dsh-pet desktop helper Не здесь Выйти через ${killBudget}ms Валера 26, Обновление SIGKILL (${reason})`);
			try {
				child.kill("SIGKILL");
			} catch {}
		});
	}
	/** Особый сбой при сбое инициализации песочницы. → Вместо этого используйте `--no-sandbox` Попробуйте еще раз сейчас, Не включено в квоты на отсрочку и автоматический выключатель..  */
	applySandboxFallback(code) {
		const applied = shouldFallbackToNoSandbox({
			code,
			sawOutput: this.hasChildOutput,
			ranMs: Date.now() - this.lastStartAt,
			alreadyApplied: this.hasSandboxFallbackApplied,
			customCommand: Boolean(this.options.command),
			sandboxOptOut: process.env.DSH_PET_GPU_SANDBOX === "1"
		});
		if (!applied) return false;
		this.hasSandboxFallbackApplied = true;
		this.logger.warn?.(`dsh-pet desktop helper Потому что Chromium Инициализация песочницы завершилась мгновенно. (${describeExit(code, null)}), Вместо этого используйте --no-sandbox Попробуйте еще раз${this.launchIdentity}`);
		this.start();
		return true;
	}
	scheduleRestart() {
		if (this.restartTimer || this.stopping) return;
		if (helperRunIsStable(Date.now() - this.lastStartAt)) this.restartFailures = 0;
		else this.restartFailures += 1;
		if (shouldCircuitBreak(this.restartFailures, this.resolveMaxFailures())) {
			this.logger.error?.(`dsh-pet desktop helper crashed ${this.restartFailures} consecutive times; circuit breaker tripped, no more restarts${this.launchIdentity} · Предложения: ${crashLoopAdvice(process.platform)}`);
			return;
		}
		const base = this.resolveRestartBaseMs();
		const delay = restartBackoffDelayMs(this.restartFailures - 1, base);
		this.logger.warn?.(`dsh-pet desktop helper exited; restarting in ${Math.round(delay)}ms (attempt ${this.restartFailures}, consecutive-crash limit ${this.resolveMaxFailures()})`);
		this.restartTimer = setTimeout(() => {
			this.restartTimer = void 0;
			this.start();
		}, delay);
		this.restartTimer.unref?.();
	}
	/** Базовое значение отсрочки: DSH_PET_RESTART_BASE_MS (ms, >0)Регулируемый, По умолчанию 750.  */
	resolveRestartBaseMs() {
		return envPositiveInt(process.env.DSH_PET_RESTART_BASE_MS, RESTART_BASE_MS_DEFAULT);
	}
	/** Порог распада: DSH_PET_RESTART_MAX_FAILURES (раз, >0)Регулируемый, По умолчанию 12.  */
	resolveMaxFailures() {
		return envPositiveInt(process.env.DSH_PET_RESTART_MAX_FAILURES, RESTART_MAX_FAILURES_DEFAULT);
	}
};

//#endregion
//#region src/host/todo/types.ts
const TODO_FILE_VERSION = 1;
const TODO_TEXT_MAX = 200;
const TODO_BODY_MAX_BYTES = 16 * 1024;
function normalizeTodoText(raw) {
	if (typeof raw !== "string") return null;
	const text = raw.trim();
	if (text === "") return null;
	if (Array.from(text).length > TODO_TEXT_MAX) return null;
	return text;
}
function normalizeTodoDueAt(raw) {
	if (raw === null || raw === void 0) return {
		ok: true,
		value: null
	};
	if (typeof raw !== "number" || !Number.isFinite(raw)) return { ok: false };
	if (Math.abs(raw) > 864e13) return { ok: false };
	return {
		ok: true,
		value: raw
	};
}
/** Прочитать конечное число, Отступить, если это незаконно.  */
function finiteOr$1(raw, fallback) {
	return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
}
function parseTodoRecord(raw) {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const record = raw;
	if (typeof record.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(record.id)) return null;
	const text = normalizeTodoText(record.text);
	if (text === null) return null;
	const due = normalizeTodoDueAt(record.dueAt);
	if (!due.ok) return null;
	const createdAt = finiteOr$1(record.createdAt, 0);
	const updatedAt = finiteOr$1(record.updatedAt, createdAt);
	const done = record.done === true;
	const completedAt = done ? finiteOr$1(record.completedAt, updatedAt) : null;
	const lastRemindedAt = typeof record.lastRemindedAt === "number" && Number.isFinite(record.lastRemindedAt) ? record.lastRemindedAt : null;
	return {
		id: record.id,
		text,
		dueAt: due.value,
		done,
		createdAt,
		updatedAt,
		completedAt,
		lastRemindedAt
	};
}
function parseTodoFile(raw) {
	const root = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
	const list = Array.isArray(root.todos) ? root.todos : [];
	const out = [];
	const seen = new Set();
	for (const item of list) {
		const todo = parseTodoRecord(item);
		if (todo === null || seen.has(todo.id)) continue;
		seen.add(todo.id);
		out.push(todo);
	}
	return out;
}
function cloneTodo(todo) {
	return { ...todo };
}
function sortTodos(list) {
	return [...list].sort((a, b) => {
		if (a.done !== b.done) return a.done ? 1 : -1;
		if (a.done) return (b.completedAt ?? 0) - (a.completedAt ?? 0);
		const aDue = a.dueAt ?? Number.POSITIVE_INFINITY;
		const bDue = b.dueAt ?? Number.POSITIVE_INFINITY;
		if (aDue !== bDue) return aDue - bDue;
		return a.createdAt - b.createdAt;
	});
}

//#endregion
//#region src/host/todo/store.ts
const TODO_FILE_NAME = "todos.json";
/** Исключение → Причина, читаемая в одну строку (Для ведения журнала, Не разглашается HTTP ответ).  */
function messageOf$1(error) {
	return error instanceof Error ? error.message : String(error);
}
var TodoStore = class {
	constructor(options) {
		this.file = options.file;
		this.log = options.log;
		this.now = options.now ?? (() => Date.now());
		this.queue = Promise.resolve();
		this.cached = null;
		this.seq = 0;
	}
	/** Все, что нужно сделать (Отсортированная копия).  */
	list() {
		return this.run(async () => {
			await this.ensureLoaded();
			return sortTodos(this.cached ?? []).map(cloneTodo);
		});
	}
	/**
	* Создайте новый. 
	*
	* id по временной метке + Генерация серийного номера в процессе: После перезапуска временные метки меняются., старый id Не попадет. 
	*
	* @param input - Подтвержденный текст и срок действия. 
	* @returns Запись копии после успешного размещения. 
	*/
	create(input) {
		return this.run(async () => {
			await this.ensureLoaded();
			const at = this.now();
			this.seq += 1;
			const todo = {
				id: `todo-${at.toString(36)}-${this.seq.toString(36)}`,
				text: input.text,
				dueAt: input.dueAt,
				done: false,
				createdAt: at,
				updatedAt: at,
				completedAt: null,
				lastRemindedAt: null
			};
			await this.persist([...this.cached ?? [], todo]);
			return cloneTodo(todo);
		});
	}
	/**
	* Обновление одно. 
	*
	* Оно будет очищено, если вы измените дату истечения срока действия или откроете его повторно. `lastRemindedAt`: Напоминание перенесено в соответствии с новым сроком действия. 
	*
	* @returns Обновлена запись; id не существует, возврат null. 
	*/
	update(id, patch) {
		return this.run(async () => {
			await this.ensureLoaded();
			const list = this.cached ?? [];
			const index = list.findIndex((todo) => todo.id === id);
			if (index < 0) return null;
			const prev = list[index];
			const at = this.now();
			const next = {
				...prev,
				updatedAt: at
			};
			if (patch.text !== void 0) next.text = patch.text;
			if (patch.dueAt !== void 0) {
				next.dueAt = patch.dueAt;
				next.lastRemindedAt = null;
			}
			if (patch.done !== void 0) {
				next.done = patch.done;
				next.completedAt = patch.done ? prev.completedAt ?? at : null;
				if (!patch.done) next.lastRemindedAt = null;
			}
			const updated = [...list];
			updated[index] = next;
			await this.persist(updated);
			return cloneTodo(next);
		});
	}
	/**
	* Удалить один. 
	*
	* @returns Количество удаленных элементов; 0 означает, что нет (Идемпотент, Не считается ошибкой 2). 
	*/
	remove(id) {
		return this.run(async () => {
			await this.ensureLoaded();
			const list = this.cached ?? [];
			const next = list.filter((todo) => todo.id !== id);
			if (next.length === list.length) return 0;
			await this.persist(next);
			return 1;
		});
	}
	/** Запишите момент напоминания: Только двигаться `lastRemindedAt`, Не продвигаться вперед `updatedAt` (Это не пользовательская модификация).  */
	markReminded(id, at) {
		return this.run(async () => {
			await this.ensureLoaded();
			const list = this.cached ?? [];
			const index = list.findIndex((todo) => todo.id === id);
			if (index < 0) return;
			const next = [...list];
			next[index] = {
				...list[index],
				lastRemindedAt: at
			};
			await this.persist(next);
		});
	}
	/** Очередь: Выполнить следующую задачу после завершения предыдущей задачи; Сбой не влияет на последующие задачи..  */
	run(task) {
		const next = this.queue.then(task, task);
		this.queue = next.then(() => void 0, () => void 0);
		return next;
	}
	async ensureLoaded() {
		if (this.cached !== null) return;
		this.cached = await this.readDisk();
	}
	async readDisk() {
		let raw;
		try {
			raw = await readFile(this.file, "utf8");
		} catch (error) {
			if (error.code !== "ENOENT") this.log.warn?.(`[dsh-pet] Не удалось прочитать файл списка дел., Продолжить с пустым списком: ${messageOf$1(error)}`);
			return [];
		}
		try {
			return parseTodoFile(JSON.parse(raw));
		} catch (error) {
			this.log.warn?.(`[dsh-pet] Ошибка анализа файла Todo, Продолжить с пустым списком: ${messageOf$1(error)}`);
			return [];
		}
	}
	/** Атомное письмо: После записи временного файла rename, Процесс завершается на полпути, не оставив половину JSON.  */
	async persist(next) {
		const file = {
			version: TODO_FILE_VERSION,
			todos: [...next]
		};
		await mkdir(dirname(this.file), { recursive: true });
		const temp = this.file + ".tmp";
		await writeFile(temp, JSON.stringify(file, null, 2) + "\n", "utf8");
		await rename(temp, this.file);
		this.cached = [...next];
	}
};

//#endregion
//#region src/host/note/types.ts
const NOTE_FILE_VERSION = 1;
const NOTE_TITLE_MAX = 160;
const NOTE_BODY_MAX = 1e5;
const NOTE_CATEGORY_MAX = 40;
const NOTE_BODY_MAX_BYTES = 1024 * 1024;
const DEFAULT_NOTE_TITLE = "Безымянная заметка";
/** кодовые точки: Тот же метод подсчета, что и для дел, избегать emoji считается за два слова.  */
function codePoints(text) {
	return Array.from(text).length;
}
function normalizeNoteTitle(raw) {
	if (typeof raw !== "string") return null;
	const title = raw.trim();
	if (title === "") return DEFAULT_NOTE_TITLE;
	if (codePoints(title) > NOTE_TITLE_MAX) return null;
	return title;
}
function normalizeNoteBody(raw) {
	if (typeof raw !== "string") return null;
	if (codePoints(raw) > NOTE_BODY_MAX) return null;
	return raw;
}
function normalizeNoteCategory(raw) {
	if (raw === null || raw === void 0) return {
		ok: true,
		value: null
	};
	if (typeof raw !== "string") return { ok: false };
	const category = raw.trim();
	if (category === "") return {
		ok: true,
		value: null
	};
	if (codePoints(category) > NOTE_CATEGORY_MAX) return { ok: false };
	return {
		ok: true,
		value: category
	};
}
function normalizeNoteTodoId(raw) {
	if (raw === null || raw === void 0) return {
		ok: true,
		value: null
	};
	if (typeof raw !== "string") return { ok: false };
	const id = raw.trim();
	if (id === "") return {
		ok: true,
		value: null
	};
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return { ok: false };
	return {
		ok: true,
		value: id
	};
}
/** Прочитать конечное число, Отступить, если это незаконно.  */
function finiteOr(raw, fallback) {
	return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
}
function parseNoteRecord(raw) {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const record = raw;
	if (typeof record.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(record.id)) return null;
	const title = normalizeNoteTitle(record.title) ?? DEFAULT_NOTE_TITLE;
	const body = normalizeNoteBody(record.body) ?? "";
	const category = normalizeNoteCategory(record.category);
	const todoId = normalizeNoteTodoId(record.todoId);
	const createdAt = finiteOr(record.createdAt, 0);
	const updatedAt = finiteOr(record.updatedAt, createdAt);
	return {
		id: record.id,
		title,
		body,
		category: category.ok ? category.value : null,
		isPinned: record.isPinned === true,
		isArchived: record.isArchived === true,
		todoId: todoId.ok ? todoId.value : null,
		createdAt,
		updatedAt
	};
}
function parseNoteFile(raw) {
	const root = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
	const version = typeof root.version === "number" && Number.isFinite(root.version) ? root.version : NOTE_FILE_VERSION;
	if (version > NOTE_FILE_VERSION) throw new Error(`Версия файла примечания ${version} Выше, чем поддерживается этой версией ${NOTE_FILE_VERSION}`);
	const list = Array.isArray(root.notes) ? root.notes : [];
	const out = [];
	const seen = new Set();
	for (const item of list) {
		const note = parseNoteRecord(item);
		if (note === null || seen.has(note.id)) continue;
		seen.add(note.id);
		out.push(note);
	}
	return out;
}
function cloneNote(note) {
	return { ...note };
}
function sortNotes(list) {
	return [...list].sort((a, b) => {
		if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
		if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
		return b.createdAt - a.createdAt;
	});
}

//#endregion
//#region src/host/note/store.ts
const NOTE_FILE_NAME = "notes.json";
/** Исключение → Причина, читаемая в одну строку (Для ведения журнала, Не разглашается HTTP ответ).  */
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
var NoteStore = class {
	constructor(options) {
		this.file = options.file;
		this.log = options.log;
		this.now = options.now ?? (() => Date.now());
		this.queue = Promise.resolve();
		this.cached = null;
		this.seq = 0;
	}
	/** Все примечания (Отсортированная копия).  */
	list() {
		return this.run(async () => {
			await this.ensureLoaded();
			return sortNotes(this.cached ?? []).map(cloneNote);
		});
	}
	/**
	* Сколько заметок прикреплено к каждому элементу задачи-. 
	*
	* `/todos` Используйте его, чтобы дополнить список `noteCount`; Задачи, не связанные с какими-либо заметками, не отображаются в результатах.. 
	*
	* @returns Сделать id → Количество нот. 
	*/
	countsByTodo() {
		return this.run(async () => {
			await this.ensureLoaded();
			const counts = {};
			for (const note of this.cached ?? []) {
				if (note.todoId === null) continue;
				counts[note.todoId] = (counts[note.todoId] ?? 0) + 1;
			}
			return counts;
		});
	}
	/**
	* Создайте новый. 
	*
	* id по временной метке + Генерация серийного номера в процессе: После перезапуска временные метки меняются., старый id Не попадет. 
	*
	* @param input - Проверенные и нормализованные поля (Пустой заголовок был заменен копией по умолчанию на уровне маршрутизации.). 
	* @returns Запись копии после успешного размещения. 
	*/
	create(input) {
		return this.run(async () => {
			await this.ensureLoaded();
			const at = this.now();
			this.seq += 1;
			const note = {
				id: `note-${at.toString(36)}-${this.seq.toString(36)}`,
				title: input.title,
				body: input.body,
				category: input.category,
				isPinned: input.isPinned,
				isArchived: false,
				todoId: input.todoId,
				createdAt: at,
				updatedAt: at
			};
			await this.persist([...this.cached ?? [], note]);
			return cloneNote(note);
		});
	}
	/**
	* Обновление одно. 
	*
	* Будут изменены только те поля, которые действительно записаны.; `updatedAt` Всегда вперед (Отсортировано по, Также«Недавно переехал Единственный сигнал»Валера 27). 
	*
	* @returns Обновлена запись; id не существует, возврат null. 
	*/
	update(id, patch) {
		return this.run(async () => {
			await this.ensureLoaded();
			const list = this.cached ?? [];
			const index = list.findIndex((note) => note.id === id);
			if (index < 0) return null;
			const prev = list[index];
			const next = {
				...prev,
				updatedAt: this.now()
			};
			if (patch.title !== void 0) next.title = patch.title;
			if (patch.body !== void 0) next.body = patch.body;
			if (patch.category !== void 0) next.category = patch.category;
			if (patch.isPinned !== void 0) next.isPinned = patch.isPinned;
			if (patch.isArchived !== void 0) next.isArchived = patch.isArchived;
			if (patch.todoId !== void 0) next.todoId = patch.todoId;
			const updated = [...list];
			updated[index] = next;
			await this.persist(updated);
			return cloneNote(next);
		});
	}
	/**
	* Удалить один. 
	*
	* @returns Количество удаленных элементов; 0 означает, что нет (Идемпотент, Не считается ошибкой 2). 
	*/
	remove(id) {
		return this.run(async () => {
			await this.ensureLoaded();
			const list = this.cached ?? [];
			const next = list.filter((note) => note.id !== id);
			if (next.length === list.length) return 0;
			await this.persist(next);
			return 1;
		});
	}
	/**
	* Отсоединить задачу от всех заметок (Вызывается при удалении задачи). 
	*
	* Только очистить `todoId`, **Не продвигаться вперед `updatedAt`**: Содержание заметки не изменилось., Удаление задачи не является изменением этой заметки., 
	* При его продвижении порядок списка выскакивает из ниоткуда.. Не записывать на диск, если ни одна нота не попала. 
	*
	* @param todoId - Задача удалена id. 
	* @returns Количество затронутых заметок. 
	*/
	detachTodo(todoId) {
		return this.run(async () => {
			await this.ensureLoaded();
			const list = this.cached ?? [];
			const next = list.map((note) => note.todoId === todoId ? {
				...note,
				todoId: null
			} : note);
			const detached = next.reduce((acc, note, i) => acc + (note === list[i] ? 0 : 1), 0);
			if (detached === 0) return 0;
			await this.persist(next);
			return detached;
		});
	}
	/** Очередь: Выполнить следующую задачу после завершения предыдущей задачи; Сбой не влияет на последующие задачи..  */
	run(task) {
		const next = this.queue.then(task, task);
		this.queue = next.then(() => void 0, () => void 0);
		return next;
	}
	async ensureLoaded() {
		if (this.cached !== null) return;
		this.cached = await this.readDisk();
	}
	async readDisk() {
		let raw;
		try {
			raw = await readFile(this.file, "utf8");
		} catch (error) {
			if (error.code !== "ENOENT") this.log.warn?.(`[dsh-pet] Не удалось прочитать файл заметки., Продолжить с пустым списком: ${messageOf(error)}`);
			return [];
		}
		try {
			return parseNoteFile(JSON.parse(raw));
		} catch (error) {
			await this.quarantine(messageOf(error));
			return [];
		}
	}
	/**
	* Переместить нечитаемые файлы в сторону. 
	*
	* Ошибка резервного копирования больше не будет выдаваться.: Контракт для пути чтения-«Если не можете получить, дайте мне пустой список.», Усугубляют ошибки денормализации маршрутизации. 
	*
	* @param reason - Причина сбоя чтения (Войти в журнал, Не пропускать). 
	*/
	async quarantine(reason) {
		const backup = `${this.file}.corrupt-${Date.now()}`;
		try {
			await rename(this.file, backup);
			this.log.warn?.(`[dsh-pet] Файл заметки недоступен Резервная копия (${reason}), была сохранена на ${backup}, На этот раз нажмите пустой список, чтобы продолжить`);
		} catch (error) {
			this.log.warn?.(`[dsh-pet] Файл заметки недоступен Резервная копия (${reason}), Резервное копирование не выполнено.: ${messageOf(error)}`);
		}
	}
	/** Атомное письмо: После записи временного файла rename, Процесс завершается на полпути, не оставив половину JSON.  */
	async persist(next) {
		const file = {
			version: NOTE_FILE_VERSION,
			notes: [...next]
		};
		await mkdir(dirname(this.file), { recursive: true });
		const temp = this.file + ".tmp";
		await writeFile(temp, JSON.stringify(file, null, 2) + "\n", "utf8");
		await rename(temp, this.file);
		this.cached = [...next];
	}
};

//#endregion
//#region src/host/routes/config/save.ts
async function saveConfigRoute(deps, input) {
	if (input.method === "PUT") return saveUserLayer(deps, input);
	if (input.method === "POST") return syncFromDefault(deps);
	return methodNotAllowed();
}
/** Запись на диск после перестроения пользовательского слоя белого списка, Тело ответа – это сохраненный готовый агрегат..  */
async function saveUserLayer(deps, input) {
	const { configPaths, ctx, requestRestart, userConfigPath, userRoot } = deps;
	let parsed;
	try {
		parsed = JSON.parse(input.body ?? "");
	} catch {
		return invalidJson();
	}
	try {
		const existing = readUserConfig(configPaths);
		const clean = saveUserConfig(parsed, existing);
		if (!clean) return failResult("bad-request", "invalid pet config: expected { pets:[{name?,id,size,sizePercent?,balanceEnabled,display,position:{corner,marginX,marginY}}] } (id — непустая строка, уникальна после удаления начальных и конечных пробелов.; sizePercent Необязательно 2, Не менее 1 числа; display для Возвращается, когда web/desktop/both/none Валера 19; Необязательный верхний слой notificationsEnabled / notifyWhenFocused / whisperImageEnabled / chatImageEnabled / chatAnimationEnabled / nameTooltipEnabled / automationSilent / trayEnabled Логическое значение; необязательное логическое значение для домашних животных whisperEnabled / workStatusEnabled / fixedEnabled)");
		if (input.url.searchParams.get("force") !== "1" && userConfigUnparsable(configPaths)) return failResult("user-config-unparsable", "Не удалось прочитать пользовательские настройки — требуется подтвердить их пересоздание", {
			needConfirm: true,
			userFile: userConfigPath
		});
		await mkdir(userRoot, { recursive: true });
		await writeFile(userConfigPath, JSON.stringify(clean, null, 2), "utf8");
		resetUapiCache();
		requestRestart();
		return okResult(readAllConfig(configPaths));
	} catch (e) {
		ctx.logger?.warn?.(`[dsh-pet] config save failed: ${e instanceof Error ? e.message : String(e)}`);
		return failResult("generate-error", "Не удалось сохранить настройки");
	}
}
/**
* Изменение встроенной конфигурации по умолчанию (`assets/config.jsonc` Исходный текст, с комментариями)Запишите всю пользовательскую конфигурацию. 
*
* Вот это«Восстановить настройки по умолчанию» (Объединить результаты = Встроенная настройка по умолчанию), Предоставляет пользователям полную конфигурацию, которую можно редактировать напрямую., 
* Не нужно самостоятельно копировать копию из пакета (См. ../config Валера syncUserConfigFromDefault). 
*/
function syncFromDefault(deps) {
	const { configPaths, requestRestart } = deps;
	try {
		syncUserConfigFromDefault(configPaths);
	} catch (e) {
		return failResult("generate-error", e instanceof Error ? e.message : String(e));
	}
	requestRestart();
	return okResult(readAllConfig(configPaths));
}

//#endregion
//#region src/host/routes/config/layer.ts
function resolveConfigLayer(deps, entry) {
	if (entry === "main") return {
		ok: true,
		layer: {
			path: deps.userConfigPath,
			dir: deps.userRoot,
			existing: readUserConfig(deps.configPaths)
		}
	};
	const file = readPetConfigEntry(deps.configPaths, entry);
	if (!file) return { ok: false };
	return {
		ok: true,
		layer: {
			path: file.path,
			dir: deps.petConfigDir,
			existing: file.raw
		}
	};
}

//#endregion
//#region src/host/routes/config/display.ts
async function setPetDisplay(deps, input) {
	if (VALERA_ARCHIVE_DISABLED.display) return failResult("disabled", "Смена места показа отключена и перенесена в архив");
	if (input.method !== "POST") return methodNotAllowed();
	let payload;
	try {
		payload = JSON.parse(input.body ?? "");
	} catch {
		return invalidJson();
	}
	const petId = typeof payload.id === "string" ? payload.id.trim() : "";
	const nextDisplay = String(payload.display ?? "");
	if (!petId) return failResult("pet-required", "Не указан питомец: укажите, с каким питомцем выполнить действие");
	if (!PET_DISPLAY_SET.has(nextDisplay)) return failResult("bad-request", `display должно быть web / desktop / both / none: ${nextDisplay}`);
	let merged;
	try {
		merged = readAllConfig(deps.configPaths);
	} catch (e) {
		return failResult("generate-error", e instanceof Error ? e.message : String(e));
	}
	const hit = findPetInstance(merged, petId);
	if (!hit) return failResult("unknown-pet", `Такого настольного питомца не существует: ${petId}`);
	const resolved = resolveConfigLayer(deps, hit.entry);
	if (!resolved.ok) return failResult("generate-error", `Файл конфигурации записи о домашних животных не найден: ${hit.entry}`);
	const layer = resolved.layer;
	const layerPets = Array.isArray(hit.conf.pets) ? hit.conf.pets : [];
	const pets = layerPets.map((p) => String(p.id) === petId ? {
		...p,
		display: nextDisplay
	} : p);
	const clean = saveUserConfig({ pets }, layer.existing);
	if (!clean) return failResult("bad-request", "Недопустимые настройки питомца");
	try {
		await mkdir(layer.dir, { recursive: true });
		await writeFile(layer.path, JSON.stringify(clean, null, 2), "utf8");
	} catch (e) {
		return failResult("generate-error", e instanceof Error ? e.message : String(e));
	}
	deps.state.writeSection("config", {});
	if (nextDisplay === "none") deps.lock.release({
		petId,
		force: true
	});
	deps.requestRestart();
	return okResult(readAllConfig(deps.configPaths));
}

//#endregion
//#region src/host/routes/config/entry.ts
/** main Записи вместе с глобальными полями PUT /config, Эта конечная точка принимает только«Тип»слой.  */
const MAIN_ENTRY = "main";
/** Единая копия, если массив экземпляров недопустим: saveUserConfig Только ответ null, Подробности необходимо объяснить здесь..  */
const INVALID_PETS = "pets Незаконно: должны быть все экземпляры этого типа (По крайней мере только 1 Валера 28), каждый только id Валера 29, size / balanceEnabled / display / position Полная и легальная";
/**
* Найдите экземпляры, конфликтующие с другими записями. id. 
*
* После слияния id Глобально уникальны для всех записей, Повторяющиеся экземпляры автоматически пропускаются (Тревога только один раз); Не останавливайтесь, прежде чем писать, 
* Пользователь видит«Сохранено успешно., Питомец исчезает». 
*
* @param deps - Зависимости уровня маршрутизации (набор путей). 
* @param entry - Пункты, которые нужно написать на этот раз; свой старый id Не считается конфликтом. 
* @param pets - Массив экземпляров из белого списка. 
* @returns Список описаний конфликтов; Пустой массив указывает на отсутствие конфликтов. 
*/
function conflictingIds(deps, entry, pets) {
	const merged = readAllConfig(deps.configPaths);
	const taken = new Map();
	for (const [key, conf] of Object.entries(merged)) {
		if (key === entry) continue;
		const list = Array.isArray(conf?.pets) ? conf.pets : [];
		for (const pet of list) taken.set(String(pet.id), key);
	}
	const out = [];
	for (const pet of pets) {
		const id = String(pet.id);
		const owner = taken.get(id);
		if (owner !== void 0) out.push(`${id} (было«${owner}»Оккупировать)`);
	}
	return out;
}
async function savePetLayer(deps, input) {
	if (input.method !== "POST") return methodNotAllowed();
	let payload;
	try {
		payload = JSON.parse(input.body ?? "");
	} catch {
		return invalidJson();
	}
	const entry = typeof payload.entry === "string" ? payload.entry.trim() : "";
	if (!entry) return failResult("bad-request", "Не указан entry: укажите, какой тип записать (префикс имени файла pet/<имя>-config.json)");
	if (!isValidPetId(entry)) return failResult("bad-request", `entry нельзя использовать как фрагмент пути: ${entry}`);
	if (entry === MAIN_ENTRY) return failResult("bad-request", "Для записи main используйте PUT /config: она содержит и общие поля");
	const pets = payload.pets;
	if (!Array.isArray(pets) || pets.length === 0) return failResult("bad-request", INVALID_PETS);
	const resolved = resolveConfigLayer(deps, entry);
	if (!resolved.ok) return failResult("unknown-entry", `Такой категории не существует: ${entry}`);
	const layer = resolved.layer;
	const clean = saveUserConfig({ pets }, layer.existing);
	if (!clean) return failResult("bad-request", INVALID_PETS);
	const instances = clean.pets;
	let conflicts;
	try {
		conflicts = conflictingIds(deps, entry, instances);
	} catch (e) {
		return failResult("generate-error", e instanceof Error ? e.message : String(e));
	}
	if (conflicts.length > 0) return failResult("bad-request", "id питомца конфликтует с другим типом: " + conflicts.join(", "));
	try {
		await mkdir(layer.dir, { recursive: true });
		await writeFile(layer.path, JSON.stringify(clean, null, 2), "utf8");
	} catch (e) {
		return failResult("generate-error", e instanceof Error ? e.message : String(e));
	}
	deps.state.writeSection("config", {});
	for (const pet of instances) if (pet.display === "none") deps.lock.release({
		petId: String(pet.id),
		force: true
	});
	deps.requestRestart();
	return okResult(readAllConfig(deps.configPaths));
}

//#endregion
//#region src/host/routes/config/index.ts
async function handleConfigRoutes(deps, input) {
	if (input.rest === "config") return input.method === "GET" ? getConfig(deps) : saveConfigRoute(deps, input);
	if (input.rest === "pet-display") return setPetDisplay(deps, input);
	if (input.rest === "pet-config") return savePetLayer(deps, input);
	if (input.rest === "config/meta") return getMeta(deps);
	if (input.rest === "config/defaults") return input.method === "GET" ? getConfigDefaults(deps) : methodNotAllowed();
	return void 0;
}
/** Объединить готовый продукт: Единственная запись конфигурации, Браузер / Рабочий стол / Настройка прямого потребления страниц, Нет необходимости в какой-либо проверке или раскрытии информации.  */
function getConfig(deps) {
	try {
		return okResult(readAllConfig(deps.configPaths), { "cache-control": "no-cache, no-store" });
	} catch (e) {
		return failResult("generate-error", e instanceof Error ? e.message : String(e));
	}
}
/**
* Встроенный исходный текст по умолчанию: Прочитайте тот же неудавшийся объект, что и готовый продукт., Но читать можно только файлы в пакете, Не объединяйте пользовательские слои друг с другом. 
* Возвращает фигуру, намеренно связанную с GET /config последовательный (Верхний уровень — это имя записи.), Интерфейсная часть соответствующим образом повторно использует собственный анализ готового продукта.. 
*/
function getConfigDefaults(deps) {
	try {
		return okResult({ main: readDefaultConfig(deps.configPaths) }, { "cache-control": "no-cache, no-store" });
	} catch (e) {
		return failResult("generate-error", e instanceof Error ? e.message : String(e));
	}
}
/** Путь и список хранилищ: Среда и путь только для чтения, Не делать деловых суждений, Следовательно, неисправного объекта нет..  */
function getMeta(deps) {
	const { log, memesUserRoot, thumbUserRoot, userConfigPath, userRoot } = deps;
	return okResult({
		user: userConfigPath,
		default: join(PACKAGE_ROOT, "assets", "config.jsonc"),
		animations: thumbUserRoot,
		memes: memesUserRoot,
		todos: join(userRoot, TODO_FILE_NAME),
		notes: join(userRoot, NOTE_FILE_NAME),
		logs: log.file,
		storage: storageEntries({
			userDataRoot: userRoot,
			electronDir: electronLandingDir(),
			home: homedir(),
			packageRoot: PACKAGE_ROOT
		}),
		profile: profileNameFrom(PACKAGE_ROOT) ?? ""
	});
}

//#endregion
//#region src/host/routes/desktop.ts
async function handleDesktopRoutes(deps, input) {
	const { log, optionalService, requestRestart } = deps;
	const { method, rest } = input;
	if (rest === "reload") {
		if (method !== "POST") return methodNotAllowed();
		requestRestart();
		return okResult({ reloading: true });
	}
	if (rest === "quit") {
		const quit = optionalService("shutdownApp");
		const canQuit = typeof quit === "function";
		if (method === "GET") return okResult({ canQuit });
		if (method !== "POST") return methodNotAllowed();
		if (!canQuit) return failResult("unsupported", "DSH не предоставляет возможности выхода (внутри DSH отключите режим рабочего стола)");
		setImmediate(() => {
			try {
				quit("Выход из лотка");
			} catch (e) {
				log.warn(`[dsh-pet] Не удалось выйти из лотка: ${e instanceof Error ? e.message : String(e)}`);
			}
		});
		return okResult({ ok: true });
	}
	return void 0;
}

//#endregion
//#region src/host/routes/environment.ts
async function handleEnvironmentRoutes(deps, input) {
	const { configPaths, environment, lockBlocked, requirePet, state, surfaceBlocked } = deps;
	const { method, rest, url } = input;
	if (rest !== "environment") return void 0;
	if (method !== "POST") return methodNotAllowed();
	const requested = String(url.searchParams.get("pet") ?? "").trim();
	let petId;
	if (requested !== "") try {
		const cfg = readAllConfig(configPaths);
		const who = requirePet(url.searchParams, () => cfg, { surface: true });
		if (!who.ok) return who.res;
		petId = who.petId;
		const noSurface = surfaceBlocked(cfg, petId, url.searchParams);
		if (noSurface) return noSurface;
		const blocked = lockBlocked(petId, url.searchParams);
		if (blocked) return blocked;
	} catch (e) {
		return failResult("generate-error", e instanceof Error ? e.message : String(e));
	}
	const fresh = url.searchParams.get("fresh") === "1";
	const byIp = url.searchParams.get("ip") === "1";
	const facts = await environment({
		fresh,
		...byIp ? { city: "" } : {}
	});
	const body = { ok: true };
	if (facts.region !== void 0) body.region = facts.region;
	if (facts.city !== void 0) body.city = facts.city;
	if (facts.weather !== void 0) body.weather = facts.weather;
	if (petId === void 0) return okResult(body);
	state.writeSection("env", {
		...facts.region !== void 0 ? { region: facts.region } : {},
		...facts.city !== void 0 ? { city: facts.city } : {},
		...facts.weather !== void 0 ? { weather: facts.weather } : {},
		petId,
		ts: Date.now()
	});
	deps.log.info(`[dsh-pet] Запрос среды pet=${petId}${fresh ? " (Принудительное обновление)" : ""}`);
	return okResult({
		...body,
		petId
	});
}

//#endregion
//#region src/host/focus-browser.ts
const require = createRequire(import.meta.url);
function locateLinuxActivate(start) {
	let dir = start;
	for (let depth = 0; depth < 6; depth += 1) {
		const candidate = join(dir, "runtime", "electron-helper", "linux-activate.js");
		if (existsSync(candidate)) return candidate;
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return void 0;
}
async function focusBrowserWindow(platform = process.platform) {
	if (platform !== "linux") return {
		focused: false,
		reason: "unsupported"
	};
	const modulePath = locateLinuxActivate(dirname(fileURLToPath(import.meta.url)));
	if (!modulePath) return {
		focused: false,
		reason: "module-missing"
	};
	const runtime = require(modulePath);
	if (typeof runtime.activateLinuxBrowser !== "function") return {
		focused: false,
		reason: "module-missing"
	};
	const focused = await runtime.activateLinuxBrowser();
	return focused ? { focused: true } : {
		focused: false,
		reason: "not-focused"
	};
}

//#endregion
//#region src/host/routes/focus-browser.ts
async function handleFocusBrowserRoutes(_deps, input) {
	if (input.rest === "focus-browser") {
		if (input.method !== "POST") return methodNotAllowed();
		return okResult(await focusBrowserWindow());
	}
	return void 0;
}

//#endregion
//#region src/host/surface.ts
const SURFACES = [
	"web",
	"desktop",
	"both",
	"any"
];
const SURFACE_TEXT = "surface Обязательно: web / desktop / both / any";
function normalizeSurface(v) {
	return typeof v === "string" && SURFACES.includes(v) ? v : null;
}
function displayCovers(want, display) {
	switch (want) {
		case "any": return display === "web" || display === "desktop" || display === "both" || display === "none";
		case "web": return display === "web" || display === "both";
		case "desktop": return display === "desktop" || display === "both";
		case "both": return display === "both";
	}
}
function isDisplayed(display) {
	return displayCovers("web", display) || displayCovers("desktop", display);
}
function pickVoiceSurface(display) {
	if (displayCovers("desktop", display)) return "desktop";
	if (displayCovers("web", display)) return "web";
	return null;
}
function voiceTargetOfSurface(want) {
	return want === "web" || want === "desktop" ? want : void 0;
}

//#endregion
//#region src/host/memes.ts
function readMemePool(memes, dirs) {
	if (!memes || typeof memes !== "object" || Array.isArray(memes)) return [];
	if (dirs.length === 0) return [];
	const out = [];
	for (const [name$1, desc] of Object.entries(memes)) {
		const text = typeof desc === "string" ? desc.trim() : "";
		if (!name$1 || !text) continue;
		if (!dirs.some((dir) => existsSync(join(dir, name$1 + ".png")))) continue;
		out.push({
			name: name$1,
			desc: text
		});
	}
	return out;
}
function pickMeme(pool, random = Math.random) {
	if (pool.length === 0) return void 0;
	const idx = Math.floor(random() * pool.length) % pool.length;
	return pool[idx];
}
function matchMeme(pool, name$1) {
	const key = String(name$1 ?? "").trim();
	return key ? pool.find((m) => m.name === key) : void 0;
}
/** Метка выбора изображения: `[Рисунок:имя 2]` Прикреплен в конце ответа. (Допускать полноширинные двоеточия, а также начальные и конечные пробелы.).  */
const IMG_TAG = /\[Рисунок[:: ]\s*([^\]\n]+?)\s*\]\s*$/;
function extractChatImage(text, pool) {
	const m = IMG_TAG.exec(text);
	if (!m) return { text };
	const hit = matchMeme(pool, m[1] ?? "");
	const body = text.slice(0, m.index).trim();
	if (!hit || !body) return { text };
	return {
		text: body,
		image: hit.name
	};
}
function memeCatalog(pool) {
	return pool.map((m) => "- " + m.name + ": " + m.desc).join("\n");
}
function limitPool(pool, limit) {
	const n = Math.floor(Number(limit));
	if (!Number.isFinite(n) || n <= 0) return pool;
	return pool.slice(0, n);
}

//#endregion
//#region src/host/anim.ts
/** Пул в конфигурации сужен: не массив, Нестроковые элементы отбрасываются..  */
function strings$1(v) {
	return Array.isArray(v) ? v.filter((x) => typeof x === "string" && x !== "") : [];
}
/** в сторону сужения: Распознает только два литерала, Отдых (Дело, Пусто, нестроковое)Никогда не считался.  */
const petFacing = (v) => v === "left" || v === "right" ? v : null;
function animationNames(animations) {
	const a = animations && typeof animations === "object" ? animations : {};
	const out = [];
	const push = (names) => {
		for (const n of names) if (!out.includes(n)) out.push(n);
	};
	push(strings$1(a.idle));
	push(strings$1(a.turn));
	push(strings$1(a.drag));
	push(strings$1(a.clicks));
	const moves = a.moves && typeof a.moves === "object" ? a.moves : {};
	push(Array.isArray(moves.actions) ? moves.actions.map((m) => m && typeof m === "object" ? m.name : void 0).filter((x) => typeof x === "string" && x !== "") : []);
	if (Array.isArray(a.categories)) {
		for (const c of a.categories) if (c && typeof c === "object") push(strings$1(c.actions));
	}
	const events = a.events && typeof a.events === "object" ? a.events : {};
	for (const key of Object.keys(events)) {
		const pool = events[key];
		if (!Array.isArray(pool)) continue;
		const names = [];
		for (const slot of pool) if (typeof slot === "string") names.push(slot);
		else names.push(...strings$1(slot));
		push(names);
	}
	push(strings$1(a.baifan));
	return out;
}
function normalizeHttpUrl(v) {
	if (typeof v !== "string") return null;
	const raw = v.trim();
	if (!raw) return null;
	let parsed;
	try {
		parsed = new URL(raw);
	} catch {
		return null;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
	return raw;
}
function decideAnim(args) {
	const { cfg, requested } = args;
	const name$1 = typeof args.name === "string" ? args.name.trim() : "";
	const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
	if (name$1 && rawUrl) return {
		ok: false,
		reason: "bad-request",
		message: "name и url Могу дать только один"
	};
	if (!name$1 && !rawUrl) return {
		ok: false,
		reason: "bad-request",
		message: "name или url Должен дать один Полный адрес"
	};
	let facing;
	if (args.facing !== void 0 && args.facing !== null) {
		const f = petFacing(args.facing);
		if (f === null) return {
			ok: false,
			reason: "bad-request",
			message: "facing должно быть left / right"
		};
		facing = f;
	}
	const petId = String(requested ?? "").trim();
	if (!petId) return {
		ok: false,
		reason: "pet-required",
		message: "Не указан питомец: укажите, с каким питомцем выполнить действие"
	};
	const found = findPetInstance(cfg, petId);
	if (!found) return {
		ok: false,
		reason: "unknown-pet",
		message: "Питомец не найден: " + petId
	};
	if (rawUrl) {
		const url = normalizeHttpUrl(rawUrl);
		if (url === null) return {
			ok: false,
			reason: "bad-request",
			message: "url должно быть http/https Валера 30"
		};
		return {
			ok: true,
			petId,
			url,
			facing
		};
	}
	const allowed = animationNames(found.conf.animations);
	if (!allowed.includes(name$1)) return {
		ok: false,
		reason: "unknown-animation",
		message: "Анимация не найдена: " + name$1
	};
	return {
		ok: true,
		petId,
		name: name$1,
		facing
	};
}

//#endregion
//#region src/host/broadcast.ts
/** Продолжительность отображения пузырьков по умолчанию (ms)——То же значение, что и константы на стороне потребителя на обоих концах (host Не разрешено import src/shared, Вы можете записать только одну копию каждого). 
*  Он используется только для преобразования значений по умолчанию в явные значения и записи их в листья., Пусть /state Вы можете увидеть фактическое время действия.  */
const DEFAULT_BUBBLE_DURATION_MS = 10 * 1e3;
function normalizeBroadcastText(text) {
	return typeof text === "string" ? text.trim() : "";
}
function normalizeBroadcastDuration(duration) {
	if (duration === void 0 || duration === null) return DEFAULT_BUBBLE_DURATION_MS;
	if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) return null;
	return duration;
}
function normalizeBroadcastAnim(anim) {
	return anim !== false;
}
function normalizeBroadcastVoice(speak) {
	return speak === true;
}
/**
* `?pet=` → Фактическая точка приземления (и ./anim, ./motion-cue Тот же калибр 2): Обязательно и должно существовать. 
*
* Об этих двух типах сбоев сообщается отдельно. (Никогда не возвращаться к первому пункту в списке по умолчанию): Не дано → pet-required, задан, но отсутствует в конфигурации. → unknown-pet. 
*/
function resolvePetId(cfg, requested) {
	const petId = String(requested ?? "").trim();
	if (!petId) return {
		ok: false,
		reason: "pet-required",
		message: "Не указан питомец: укажите, с каким питомцем выполнить действие"
	};
	const found = findPetInstance(cfg, petId);
	if (!found) return {
		ok: false,
		reason: "unknown-pet",
		message: "Питомец не найден: " + petId
	};
	return {
		ok: true,
		petId,
		entry: found.entry,
		conf: found.conf
	};
}
function decideBroadcast(args) {
	const { cfg, requested, memeDirs } = args;
	const text = normalizeBroadcastText(args.text);
	if (!text) return {
		ok: false,
		reason: "bad-request",
		message: "Текст пустой"
	};
	const who = resolvePetId(cfg, requested);
	if (!who.ok) return {
		ok: false,
		reason: who.reason,
		message: who.message
	};
	const petId = who.petId;
	// Картинки-мемы отключены и перенесены в archive/: даже явные image/url в broadcast игнорируются.
	const rawImage = !VALERA_ARCHIVE_DISABLED.pictures && typeof args.image === "string" ? args.image.trim() : "";
	const rawUrl = !VALERA_ARCHIVE_DISABLED.pictures && typeof args.url === "string" ? args.url.trim() : "";
	if (rawImage && rawUrl) return {
		ok: false,
		reason: "bad-request",
		message: "image и url Могу дать только один"
	};
	if (!rawImage && !rawUrl) return {
		ok: true,
		petId,
		text,
		duration: args.duration,
		anim: args.anim
	};
	if (rawUrl) {
		const url = normalizeHttpUrl(rawUrl);
		if (url === null) return {
			ok: false,
			reason: "bad-request",
			message: "url должно быть http/https Валера 30"
		};
		return {
			ok: true,
			petId,
			text,
			url,
			duration: args.duration,
			anim: args.anim
		};
	}
	const hit = matchMeme(readMemePool(who.conf.memes, memeDirs(who.entry)), rawImage);
	if (!hit) return {
		ok: false,
		reason: "unknown-image",
		message: "Изображения нет в наборе мемов: " + rawImage
	};
	return {
		ok: true,
		petId,
		text,
		image: hit.name,
		duration: args.duration,
		anim: args.anim
	};
}
function decideBubbleClear(args) {
	const who = resolvePetId(args.cfg, args.requested);
	if (!who.ok) return {
		ok: false,
		reason: who.reason,
		message: who.message
	};
	return {
		ok: true,
		petId: who.petId
	};
}

//#endregion
//#region src/host/routes/interaction.ts
async function handleInteractionRoutes(deps, input) {
	const { configPaths, lock, lockBlocked, memeDirsFor, publishWhisper, requirePet, sleep, state, surfaceBlocked } = deps;
	const { body, method, rest, url } = input;
	if (rest === "lock" || rest === "lock/release") {
		const isRelease = rest === "lock/release";
		if (method !== "POST") return methodNotAllowed();
		let parsed;
		try {
			parsed = JSON.parse(body ?? "null");
		} catch {
			return invalidJson();
		}
		const o = parsed && typeof parsed === "object" ? parsed : {};
		try {
			const who = requirePet(url.searchParams, () => readAllConfig(configPaths), { surface: !isRelease });
			if (!who.ok) return who.res;
			const petId = who.petId;
			if (isRelease) {
				const d$1 = lock.release({
					petId,
					lockId: o.lockId,
					force: o.force
				});
				if (!d$1.ok) return failResult(d$1.reason, d$1.message, d$1.reason === "lock-lost" ? { cause: d$1.cause } : void 0);
				return okResult({ ok: true });
			}
			const d = lock.acquire({
				petId,
				lockId: o.lockId,
				ttl: o.ttl
			});
			if (!d.ok) {
				const extra = {};
				if (d.reason === "locked") extra.expiresAt = d.expiresAt;
				if (d.reason === "lock-lost") extra.cause = d.cause;
				return failResult(d.reason, d.message, extra);
			}
			sleep.wake(petId);
			return okResult({
				ok: true,
				lockId: d.lockId,
				petId: d.petId,
				expiresAt: d.expiresAt
			});
		} catch (e) {
			return failResult("generate-error", e instanceof Error ? e.message : String(e));
		}
	}
	if (rest === "whisper") {
		if (method !== "POST") return methodNotAllowed();
		try {
			const who = requirePet(url.searchParams, () => readAllConfig(configPaths), { surface: true });
			if (!who.ok) return who.res;
			const want = normalizeSurface(url.searchParams.get("surface"));
			const r = await publishWhisper(who.petId, url.searchParams.get("image") ?? void 0, want === null ? void 0 : voiceTargetOfSurface(want));
			if (r.ok) return okResult({
				ok: true,
				text: r.text,
				...r.image ? { image: r.image } : {}
			});
			return failResult(r.reason, r.message ?? "Ошибка генерации");
		} catch (e) {
			return failResult("generate-error", e instanceof Error ? e.message : String(e));
		}
	}
	if (rest === "broadcast") {
		if (method !== "POST") return methodNotAllowed();
		let parsed;
		try {
			parsed = JSON.parse(body ?? "null");
		} catch {
			return invalidJson();
		}
		const o = parsed && typeof parsed === "object" ? parsed : {};
		if (!normalizeBroadcastText(o.text)) return failResult("bad-request", "Текст пустой");
		const duration = normalizeBroadcastDuration(o.duration);
		if (duration === null) return failResult("bad-request", "duration должно быть конечным числом ≥0 (в миллисекундах)");
		const anim = normalizeBroadcastAnim(o.anim);
		const speak = normalizeBroadcastVoice(o.speak);
		try {
			const cfg = readAllConfig(configPaths);
			const d = decideBroadcast({
				cfg,
				requested: String(url.searchParams.get("pet") ?? ""),
				text: o.text,
				image: o.image,
				url: o.url,
				duration,
				anim,
				memeDirs: memeDirsFor
			});
			if (!d.ok) return failResult(d.reason, d.message);
			const noSurface = surfaceBlocked(cfg, d.petId, url.searchParams);
			if (noSurface) return noSurface;
			const blocked = lockBlocked(d.petId, url.searchParams);
			if (blocked) return blocked;
			const pic = d.url !== void 0 ? { url: d.url } : d.image !== void 0 ? { image: d.image } : {};
			const want = normalizeSurface(url.searchParams.get("surface"));
			const voiceTo = want === null ? void 0 : voiceTargetOfSurface(want);
			state.writePet(d.petId, "say", {
				text: d.text,
				...pic,
				duration: d.duration,
				anim: d.anim,
				...speak && voiceTo ? { voiceTo } : {}
			});
			return okResult({ ok: true });
		} catch (e) {
			return failResult("generate-error", e instanceof Error ? e.message : String(e));
		}
	}
	if (rest === "bubble/clear") {
		if (method !== "POST") return methodNotAllowed();
		try {
			const cfg = readAllConfig(configPaths);
			const d = decideBubbleClear({
				cfg,
				requested: String(url.searchParams.get("pet") ?? "")
			});
			if (!d.ok) return failResult(d.reason, d.message);
			const noSurface = surfaceBlocked(cfg, d.petId, url.searchParams);
			if (noSurface) return noSurface;
			const blocked = lockBlocked(d.petId, url.searchParams);
			if (blocked) return blocked;
			state.writePet(d.petId, "say", { clear: true });
			return okResult({ ok: true });
		} catch (e) {
			return failResult("generate-error", e instanceof Error ? e.message : String(e));
		}
	}
	return void 0;
}

//#endregion
//#region src/host/routes/menu.ts
async function handleMenuRoutes(deps, input) {
	const { menuRegistry, state } = deps;
	const { body, method, rest, url } = input;
	if (rest === "menu/item") {
		if (method === "DELETE") {
			const result$1 = menuRegistry.clear(url.searchParams.get("owner") ?? "");
			if (!result$1.ok) return failResult(result$1.reason, result$1.message);
			state.writeSection("menu", { items: menuRegistry.snapshot() });
			return okResult({
				ok: true,
				removed: result$1.removed
			});
		}
		if (method !== "POST") return methodNotAllowed();
		let parsed;
		try {
			parsed = JSON.parse(body ?? "");
		} catch {
			return invalidJson();
		}
		const result = menuRegistry.register(parsed);
		if (!result.ok) return failResult(result.reason, result.message);
		state.writeSection("menu", { items: menuRegistry.snapshot() });
		return okResult({ ok: true });
	}
	if (rest === "menu/events") {
		if (method !== "GET") return methodNotAllowed();
		const owner = url.searchParams.get("owner") ?? "";
		const rawWait = Number(url.searchParams.get("wait") ?? "0");
		const waitMs = Number.isFinite(rawWait) && rawWait > 0 ? Math.min(rawWait, MENU_WAIT_MAX_MS) : 0;
		const events = await menuRegistry.poll(owner, waitMs);
		if (events === null) return failResult("unknown-owner", "Этот owner не зарегистрирован — зарегистрируйтесь заново");
		return okResult({
			ok: true,
			events
		});
	}
	if (rest === "menu/click") {
		if (method !== "POST") return methodNotAllowed();
		let parsed;
		try {
			parsed = JSON.parse(body ?? "");
		} catch {
			return invalidJson();
		}
		return okResult(menuRegistry.click(parsed));
	}
	return void 0;
}

//#endregion
//#region src/host/routes/memory.ts
async function handleMemoryRoutes(deps, input) {
	const { method, rest } = input;
	if (rest === "memory/providers") {
		if (method !== "GET") return methodNotAllowed();
		return okResult({
			ok: true,
			...deps.memory.list()
		});
	}
	return void 0;
}

//#endregion
//#region src/host/motion-cue.ts
const POSITION_MODES = [
	"instant",
	"spring",
	"line"
];
/** пойман 0~1: Допустимый диапазон нормализованных координат, Трансграничное ограничение вместо отклонения (В ответе возвращается значение после фиксации).  */
const clamp01 = (v) => Math.min(1, Math.max(0, v));
/** Ограниченное количество сужений: строка 2, Логическое значение, NaN, Infinity Никогда не считался (Это также относится и к конфигурации.).  */
const finite = (v) => typeof v === "number" && Number.isFinite(v) ? v : null;
/** Сужение режима: Распознает только три литерала (Дело, Пусто, Нестрочные символы не учитываются.), Не знаю, возврат `null`.  */
const positionMode = (v) => typeof v === "string" && POSITION_MODES.includes(v) ? v : null;
/**
* Анализ целевого питомца (и ./anim, ./broadcast Тот же калибр 2): `?pet=` Обязательно и должно существовать. 
* Об этих двух типах сбоев сообщается отдельно.: Не дано → `pet-required`; задан, но отсутствует в конфигурации. → `unknown-pet`. 
*/
function resolvePet(cfg, requested) {
	const petId = String(requested ?? "").trim();
	if (!petId) return {
		ok: false,
		reason: "pet-required",
		message: "Не указан питомец: укажите, с каким питомцем выполнить действие"
	};
	if (!flattenPetList(cfg).some((p) => String(p.id) === petId)) return {
		ok: false,
		reason: "unknown-pet",
		message: "Питомец не найден: " + petId
	};
	return {
		ok: true,
		petId
	};
}
function decidePosition(args) {
	const x = finite(args.x);
	if (x === null) return {
		ok: false,
		reason: "bad-request",
		message: "x должно быть конечным числом"
	};
	const y = finite(args.y);
	if (y === null) return {
		ok: false,
		reason: "bad-request",
		message: "y должно быть конечным числом"
	};
	const mode = positionMode(args.mode);
	if (mode === null) return {
		ok: false,
		reason: "bad-request",
		message: "mode должно быть instant / spring / line"
	};
	let duration = null;
	if (mode === "line") {
		const d = finite(args.duration);
		if (d === null || d < 0) return {
			ok: false,
			reason: "bad-request",
			message: "line шаблон duration должно быть неотрицательным конечным числом (миллисекунды)"
		};
		duration = d;
	}
	const pet = resolvePet(args.cfg, args.requested);
	if (!pet.ok) return pet;
	return {
		ok: true,
		petId: pet.petId,
		x: clamp01(x),
		y: clamp01(y),
		mode,
		duration
	};
}
const positionLeafData = (d) => d.duration === null ? {
	x: d.x,
	y: d.y,
	mode: d.mode
} : {
	x: d.x,
	y: d.y,
	mode: d.mode,
	duration: d.duration
};
function decideThrow(args) {
	const angle = finite(args.angle);
	if (angle === null) return {
		ok: false,
		reason: "bad-request",
		message: "angle должно быть конечным числом"
	};
	const power = finite(args.power);
	if (power === null || power <= 0) return {
		ok: false,
		reason: "bad-request",
		message: "power должно быть больше, чем конечное число 0 Валера 31"
	};
	const pet = resolvePet(args.cfg, args.requested);
	if (!pet.ok) return pet;
	return {
		ok: true,
		petId: pet.petId,
		angle,
		power
	};
}

//#endregion
//#region src/host/pose.ts
function normalizePoseInput(raw) {
	const o = raw && typeof raw === "object" ? raw : null;
	if (!o) return {
		ok: false,
		reason: "bad-request",
		message: "Тело запроса должно быть объектом: { x, y, facing }"
	};
	if (typeof o.x !== "number" || !Number.isFinite(o.x)) return {
		ok: false,
		reason: "bad-request",
		message: "x должно быть конечным числом (Нормализованная абсцисса)"
	};
	if (typeof o.y !== "number" || !Number.isFinite(o.y)) return {
		ok: false,
		reason: "bad-request",
		message: "y должно быть конечным числом (Нормализованная ордината)"
	};
	if (o.facing !== "left" && o.facing !== "right") return {
		ok: false,
		reason: "bad-request",
		message: "facing должно быть left / right"
	};
	return {
		ok: true,
		pose: {
			x: o.x,
			y: o.y,
			facing: o.facing
		}
	};
}
var PoseStore = class {
	constructor(opts) {
		this.byPet = new Map();
		this.now = opts?.now ?? Date.now;
	}
	/** Наложение жизни домашнего животного, Возврат к исходному снимку.  */
	set(petId, pose) {
		const snap = {
			x: pose.x,
			y: pose.y,
			facing: pose.facing,
			updatedAt: this.now()
		};
		this.byPet.set(petId, snap);
		return snap;
	}
	/** Прочитайте последнюю прямую трансляцию; Никогда не сообщалось о возврате undefined (Обратный путь pose-unavailable).  */
	get(petId) {
		return this.byPet.get(petId);
	}
	/** Номер текущего снимка Режим отображения (Тест / Для наблюдения).  */
	count() {
		return this.byPet.size;
	}
};

//#endregion
//#region src/host/routes/motion.ts
async function handleMotionRoutes(deps, input) {
	const { configPaths, lockBlocked, playback, pose, requirePet, state, surfaceBlocked } = deps;
	const { body, method, rest, url } = input;
	if (rest === "anim") {
		if (method !== "POST") return methodNotAllowed();
		let parsed;
		try {
			parsed = JSON.parse(body ?? "null");
		} catch {
			return invalidJson();
		}
		const o = parsed && typeof parsed === "object" ? parsed : {};
		try {
			const cfg = readAllConfig(configPaths);
			const d = decideAnim({
				cfg,
				requested: String(url.searchParams.get("pet") ?? ""),
				name: o.name,
				url: o.url,
				facing: o.facing
			});
			if (!d.ok) return failResult(d.reason, d.message);
			const noSurface = surfaceBlocked(cfg, d.petId, url.searchParams);
			if (noSurface) return noSurface;
			const blocked = lockBlocked(d.petId, url.searchParams);
			if (blocked) return blocked;
			const record = playback.create(d.petId, d.url ?? d.name ?? "");
			state.writePet(d.petId, "anim", {
				...d.url !== void 0 ? { url: d.url } : { name: d.name },
				playbackId: record.playbackId,
				...d.facing === void 0 ? {} : { facing: d.facing }
			});
			return okResult({
				ok: true,
				playbackId: record.playbackId
			});
		} catch (e) {
			return failResult("generate-error", e instanceof Error ? e.message : String(e));
		}
	}
	if (rest === "position" || rest === "throw") {
		const isPosition = rest === "position";
		if (method !== "POST") return methodNotAllowed();
		let parsed;
		try {
			parsed = JSON.parse(body ?? "null");
		} catch {
			return invalidJson();
		}
		const o = parsed && typeof parsed === "object" ? parsed : {};
		try {
			const cfg = readAllConfig(configPaths);
			const requested = String(url.searchParams.get("pet") ?? "");
			if (isPosition) {
				const d$1 = decidePosition({
					cfg,
					requested,
					x: o.x,
					y: o.y,
					mode: o.mode,
					duration: o.duration
				});
				if (!d$1.ok) return failResult(d$1.reason, d$1.message);
				const noSurface$1 = surfaceBlocked(cfg, d$1.petId, url.searchParams);
				if (noSurface$1) return noSurface$1;
				const blocked$1 = lockBlocked(d$1.petId, url.searchParams);
				if (blocked$1) return blocked$1;
				state.writePet(d$1.petId, "position", positionLeafData(d$1));
				return okResult({
					ok: true,
					x: d$1.x,
					y: d$1.y
				});
			}
			const d = decideThrow({
				cfg,
				requested,
				angle: o.angle,
				power: o.power
			});
			if (!d.ok) return failResult(d.reason, d.message);
			const noSurface = surfaceBlocked(cfg, d.petId, url.searchParams);
			if (noSurface) return noSurface;
			const blocked = lockBlocked(d.petId, url.searchParams);
			if (blocked) return blocked;
			state.writePet(d.petId, "throw", {
				angle: d.angle,
				power: d.power
			});
			return okResult({ ok: true });
		} catch (e) {
			return failResult("generate-error", e instanceof Error ? e.message : String(e));
		}
	}
	if (rest === "pose" || rest === "pose/report") {
		const isReport = rest === "pose/report";
		if (isReport && method !== "POST") return methodNotAllowed();
		if (!isReport && method !== "GET") return methodNotAllowed();
		let parsedPose;
		if (isReport) try {
			parsedPose = JSON.parse(body ?? "null");
		} catch {
			return invalidJson();
		}
		try {
			const who = requirePet(url.searchParams, () => readAllConfig(configPaths));
			if (!who.ok) return who.res;
			if (isReport) {
				const p = normalizePoseInput(parsedPose);
				if (!p.ok) return failResult(p.reason, p.message);
				pose.set(who.petId, p.pose);
				return okResult({ ok: true });
			}
			const display = String(who.pet.display ?? "");
			if (!displayCovers("desktop", display)) return failResult("pet-not-displayed", who.petId + " - " + display + "; Только прямые трансляции с рабочего стола display В том числе desktop есть домашние животные", { display });
			const snap = pose.get(who.petId);
			if (snap === void 0) return failResult("pose-unavailable", "От настольного приложения этого питомца ещё не поступало данных (оно не запущено или не успело отправить их после перезапуска)");
			return okResult({
				ok: true,
				petId: who.petId,
				...snap
			});
		} catch (e) {
			return failResult("generate-error", e instanceof Error ? e.message : String(e));
		}
	}
	return void 0;
}

//#endregion
//#region src/host/routes/playback.ts
async function handlePlaybackRoutes(deps, input) {
	const { playback } = deps;
	const { body, method, rest, signal, url } = input;
	const playbackPath = rest === "playback" || rest.startsWith("playback/") ? parsePlaybackPath(rest) : void 0;
	if (playbackPath) {
		const playbackId = playbackPath.playbackId;
		if (playbackPath.isReport) {
			if (method !== "POST") return methodNotAllowed();
			let reported;
			try {
				reported = JSON.parse(body ?? "null");
			} catch {
				return invalidJson();
			}
			const o = reported && typeof reported === "object" ? reported : {};
			const outcome = playback.report(playbackId, o.status, o.reason);
			if (outcome === "unknown") return failResult("unknown-playback", "неизвестное воспроизведение");
			if (outcome === "invalid") return failResult("bad-request", "недопустимый статус");
			return okResult({ ok: true });
		}
		if (method !== "GET") return methodNotAllowed();
		const record = playback.get(playbackId);
		if (!record) return failResult("unknown-playback", "неизвестное воспроизведение");
		const parsed = parseWaitQuery(url.searchParams.get("wait"), url.searchParams.get("timeout"));
		if (parsed.kind === "error") return failResult("bad-request", parsed.error);
		if (parsed.kind === "none") return okResult({
			...record,
			matched: false
		});
		const { wait: waitList, timeoutMs } = parsed;
		if (waitList.includes(record.status)) return okResult({
			...record,
			matched: true
		});
		return await new Promise((resolveWait) => {
			let settled = false;
			/** Концовка: Распознать только в первый раз (просыпайся / тайм-аут / Отмена / Абонент отключен могут приходить последовательно) */
			const settle = (result) => {
				if (settled) return;
				settled = true;
				resolveWait(result);
			};
			const cancel = playback.wait({
				playbackId,
				wait: waitList,
				timeoutMs,
				onWake: (r, matched) => settle(okResult({
					...r,
					matched
				}))
			});
			if (cancel === void 0) {
				settle(failResult("unknown-playback", "неизвестное воспроизведение"));
				return;
			}
			const onAbort = () => {
				cancel();
				settle({ kind: "none" });
			};
			if (signal?.aborted) {
				onAbort();
				return;
			}
			signal?.addEventListener("abort", onAbort, { once: true });
		});
	}
	return void 0;
}

//#endregion
//#region src/host/host-shape.ts
function isDesktopHost() {
	return Boolean(process.versions.electron);
}

//#endregion
//#region src/host/reveal.ts
function revealUrl(scheme) {
	return `${scheme}://open`;
}
function revealCommand(platform, scheme, systemRoot = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows") {
	const url = revealUrl(scheme);
	if (platform === "win32") return {
		command: win32.join(systemRoot, "explorer.exe"),
		args: [url]
	};
	if (platform === "darwin") return {
		command: "open",
		args: [url]
	};
	return {
		command: "xdg-open",
		args: [url]
	};
}
function openerEnv(base) {
	const env = { ...base };
	delete env.ELECTRON_RUN_AS_NODE;
	return env;
}
function openerSpawnOptions(base) {
	return {
		stdio: "ignore",
		windowsHide: true,
		detached: true,
		env: openerEnv(base)
	};
}
function spawnOpener(spec, logger) {
	return new Promise((resolve$1) => {
		let child;
		try {
			child = spawn(spec.command, spec.args, openerSpawnOptions(process.env));
		} catch (e) {
			resolve$1({
				revealed: false,
				reason: "spawn-failed",
				message: e instanceof Error ? e.message : String(e)
			});
			return;
		}
		child.once("error", (err) => {
			logger?.warn?.(`[dsh-pet] Не удалось вызвать окно рабочего стола. (${spec.command}): ${err.message}`);
			resolve$1({
				revealed: false,
				reason: "spawn-failed",
				message: err.message
			});
		});
		child.once("spawn", () => {
			child.unref();
			resolve$1({
				revealed: true,
				command: spec.command
			});
		});
	});
}
async function revealDesktopWindow(scheme, logger) {
	if (!isDesktopHost()) return {
		revealed: false,
		reason: "not-desktop"
	};
	const outcome = await spawnOpener(revealCommand(process.platform, scheme || "dsh"), logger);
	if (outcome.revealed) logger?.info?.(`[dsh-pet] Откройте окно рабочего стола.: ok (${outcome.command})`);
	return outcome;
}

//#endregion
//#region src/host/routes/reveal.ts
/**
* Вспомнить имя протокола: Готовая конфигурация продукта `main.revealScheme` — единственный истинный источник. 
*
* @param deps - Зависимости маршрутизации (Использовать путь конфигурации). 
* @returns Имя протокола; указывается, когда конфигурация не может быть считана undefined, Обработка по умолчанию путем вызова бокового нажатия. 
*/
function revealSchemeOf(deps) {
	try {
		const scheme = readAllConfig(deps.configPaths).main?.revealScheme;
		return typeof scheme === "string" ? scheme : void 0;
	} catch {
		return void 0;
	}
}
async function handleRevealRoutes(deps, input) {
	if (input.rest === "reveal") {
		if (input.method !== "POST") return methodNotAllowed();
		const outcome = await revealDesktopWindow(revealSchemeOf(deps), deps.log);
		if (outcome.revealed) return okResult({ revealed: true });
		return okResult({
			revealed: false,
			reason: outcome.reason
		});
	}
	return void 0;
}

//#endregion
//#region src/host/routes/session.ts
/** сеанс id Верхний предел: DSH Валера id Форма подобная `session-<uuid>` (44 символ), 128 достаточно 2, Более длинные входные данные считаются поддельными..  */
const MAX_SESSION_ID_CHARS = 128;
/** Хост«Сеансов пока нет Контрольное значение, записанное в снимок, когда»Валера 32, нельзя использовать в качестве цели для прыжка..  */
const UNKNOWN_SESSION_ID = "unknown";
async function handleSessionRoutes(deps, input) {
	const isFocusSession = input.rest === "focus-session";
	if (!isFocusSession) return void 0;
	if (input.method !== "POST") return methodNotAllowed();
	let payload;
	try {
		payload = JSON.parse(input.body ?? "");
	} catch {
		return invalidJson();
	}
	const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId.trim() : "";
	if (sessionId === "" || sessionId === UNKNOWN_SESSION_ID) return failResult("bad-request", "Поле sessionId обязательно");
	if (sessionId.length > MAX_SESSION_ID_CHARS) return failResult("bad-request", `sessionId превышает ${MAX_SESSION_ID_CHARS} символ`);
	const ts = Date.now();
	deps.state.writeSection("focusSession", {
		sessionId,
		ts
	});
	return okResult({
		ok: true,
		sessionId,
		ts
	});
}

//#endregion
//#region src/host/routes/state.ts
async function handleStateRoutes(deps, input) {
	const { EXTERNAL_WORK_SESSION, ctx, nextExternalWorkSeq, publishWorkStatus, state, workStatus } = deps;
	const { body, method, rest, signal, url } = input;
	if (rest === "models") {
		if (method !== "GET") return methodNotAllowed();
		try {
			const llm = ctx.llm;
			const named = (id, name$1) => {
				const pid = String(id ?? "");
				return {
					id: pid,
					name: String(name$1 ?? "") || pid
				};
			};
			let providers$4 = (typeof llm?.listProviders === "function" ? llm.listProviders() : []).map((p) => named(p?.id, p?.name));
			if (providers$4.length === 0 && typeof llm?.listConfigurableProviders === "function") providers$4 = llm.listConfigurableProviders().map((p) => named(p?.provider, p?.displayName));
			providers$4 = providers$4.filter((p) => p.id);
			const catalog = await Promise.all(providers$4.map(async (p) => {
				let models = [];
				try {
					const list = await llm?.listModels?.(p.id);
					models = (Array.isArray(list) ? list : []).map((m) => named(m?.id, m?.name)).filter((m) => m.id);
				} catch {}
				return {
					...p,
					models
				};
			}));
			return okResult({ providers: catalog });
		} catch (e) {
			return failResult("generate-error", e instanceof Error ? e.message : String(e));
		}
	}
	if (rest === "state") {
		if (method !== "GET") return methodNotAllowed();
		const headers = { "cache-control": "no-cache, no-store" };
		const parsed = parseStateWaitQuery(url.searchParams.get("since"), url.searchParams.get("timeout"));
		if (parsed.kind === "error") return failResult("bad-request", parsed.error);
		const current = state.read();
		if (parsed.kind === "none" || current.counter !== parsed.since) return okResult(current, headers);
		const since = parsed.since;
		return await new Promise((resolveWait) => {
			let settled = false;
			/** Концовка: Распознать только в первый раз (просыпайся / тайм-аут / Отмена / Абонент отключен могут приходить последовательно) */
			const settle = (result) => {
				if (settled) return;
				settled = true;
				resolveWait(result);
			};
			const cancel = state.wait({
				since,
				timeoutMs: parsed.timeoutMs,
				onWake: () => settle(okResult(state.read(), headers))
			});
			const onAbort = () => {
				cancel();
				settle({ kind: "none" });
			};
			if (signal?.aborted) {
				onAbort();
				return;
			}
			signal?.addEventListener("abort", onAbort, { once: true });
		});
	}
	if (rest === "work-status") {
		if (method === "DELETE") {
			if (workStatus.clear(EXTERNAL_WORK_SESSION)) publishWorkStatus();
			return {
				kind: "text",
				status: 204,
				body: ""
			};
		}
		if (method !== "POST") return methodNotAllowed();
		if (Buffer.byteLength(body ?? "", "utf8") > 8 * 1024) return payloadTooLarge("body too large");
		let parsed;
		try {
			parsed = JSON.parse(body ?? "");
		} catch {
			return invalidJson();
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return invalidJson();
		const payload = parsed;
		const state$1 = payload.state;
		if (typeof state$1 !== "string" || !HOST_WORK_STATUS_STATES.includes(state$1)) return failResult("bad-request", `state должно быть ${HOST_WORK_STATUS_STATES.join(" / ")} Валера 19`);
		let task;
		if (Object.prototype.hasOwnProperty.call(payload, "task")) if (payload.task === null) task = null;
		else if (typeof payload.task === "string") {
			const trimmed = payload.task.trim();
			if (trimmed === "") task = null;
			else if (Array.from(trimmed).length > TASK_TEXT_MAX) return failResult("bad-request", `task too long (max ${TASK_TEXT_MAX} code points)`);
			else task = trimmed;
		} else return failResult("bad-request", "недопустимая задача");
		workStatus.setState(EXTERNAL_WORK_SESSION, state$1, nextExternalWorkSeq());
		if (task !== void 0) workStatus.setTask(EXTERNAL_WORK_SESSION, task);
		publishWorkStatus();
		return okResult({
			state: workStatus.stateOf(EXTERNAL_WORK_SESSION) ?? state$1,
			task: workStatus.taskOf(EXTERNAL_WORK_SESSION)
		});
	}
	return void 0;
}

//#endregion
//#region src/host/sleep.ts
/** Пул копирайтинга сузился: не массив, Нестроковые элементы отбрасываются. (Конфигурация проверена, Здесь защищены только файлы, измененные вручную).  */
function textPool(value) {
	return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item !== "") : [];
}
function pickSleepText(pool) {
	return pool.length > 0 ? pool[Math.floor(Math.random() * pool.length)] : void 0;
}
function sleepTextsOf(conf) {
	return {
		start: textPool(conf.sleepStartTexts),
		end: textPool(conf.sleepEndTexts),
		refuse: textPool(conf.sleepRefuseTexts)
	};
}
/** Пул сужается: не массив, Нестроковые элементы отбрасываются. (Конфигурация проверена, Здесь защищены только файлы, измененные вручную).  */
function strings(value) {
	return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item !== "") : [];
}
function pickSleepNames(animations, roll = Math.random) {
	const conf = animations && typeof animations === "object" ? animations : {};
	const sets = Array.isArray(conf.sleep) ? conf.sleep : [];
	const usable = [];
	for (const set of sets) {
		if (!set || typeof set !== "object") continue;
		const entry = set;
		const start = strings(entry.start);
		const loop = strings(entry.loop);
		const end = strings(entry.end);
		if (!start.length || !loop.length || !end.length) continue;
		usable.push({
			start: start[Math.floor(roll() * start.length)],
			loop: loop[Math.floor(roll() * loop.length)],
			end: end[Math.floor(roll() * end.length)]
		});
	}
	if (!usable.length) return null;
	return usable[Math.floor(roll() * usable.length)];
}
var SleepStore = class {
	constructor(opts) {
		this.sets = new Map();
		this.onChange = opts?.onChange ?? (() => {});
	}
	/** Этот питомец сейчас спит-.  */
	sleeping(petId) {
		return this.sets.has(petId);
	}
	/** Набор имен, выбранных для этого сеанса сна.; Когда не сплю null.  */
	setOf(petId) {
		return this.sets.get(petId) ?? null;
	}
	/**
	* Иди спать. Исходный набор уже сохранен во время сна, Не переписывать листья——Повторный звонок (Интерфейс подключен, Команда и меню активируются одновременно)
	* Не следует проигрывать анимацию с самого начала. 
	* @returns Ты действительно пошел спать на этот раз-. 
	*/
	enter(petId, set) {
		if (this.sets.has(petId)) return false;
		this.sets.set(petId, set);
		this.onChange(petId, {
			sleeping: true,
			...set
		});
		return true;
	}
	/**
	* просыпайся 2. 
	* @returns Действительно ли на этот раз он выйдет из состояния сна- (Не сплю = Идемпотентный режим без операции). 
	*/
	wake(petId) {
		if (!this.sets.delete(petId)) return false;
		this.onChange(petId, { sleeping: false });
		return true;
	}
	/** Разбудить всех (Удаление плагина / Рабочий стол Helper Путь перезапуска): В противном случае конец рендеринга всегда будет оставаться в спящем положении..  */
	wakeAll() {
		for (const petId of [...this.sets.keys()]) this.wake(petId);
	}
	/** Спят ли в данный момент домашние животные (Баланс подтягивается глобально, чтобы решить, следует ли пропустить весь кадр.).  */
	anySleeping() {
		return this.sets.size > 0;
	}
	/** Спящие питомцы id (Для тестирования и ведения журнала; Заказ не гарантирован).  */
	ids() {
		return [...this.sets.keys()];
	}
};

//#endregion
//#region src/host/routes/sleep.ts
async function handleSleepRoutes(deps, input) {
	const { configPaths, lock, requirePet, sleep, state } = deps;
	const { method, rest, url } = input;
	const isSleep = rest === "sleep";
	const isWake = rest === "wake";
	if (!isSleep && !isWake) return void 0;
	if (method !== "POST") return methodNotAllowed();
	try {
		const who = requirePet(url.searchParams, () => readAllConfig(configPaths));
		if (!who.ok) return who.res;
		const texts = sleepTextsOf(who.conf);
		if (rest === "wake") {
			const changed$1 = sleep.wake(who.petId);
			const text = pickSleepText(texts.end);
			if (text !== void 0) state.writePet(who.petId, "say", {
				text,
				anim: false
			});
			return okResult({
				ok: true,
				sleeping: false,
				changed: changed$1
			});
		}
		if (lock.locked(who.petId)) return failResult("locked", "Этот питомец сейчас занят и не может спать");
		const names = pickSleepNames(who.conf.animations);
		if (names === null) return failResult("no-sleep-animations", "Для этого питомца не настроена анимация сна (animations.sleep)");
		const changed = sleep.enter(who.petId, names);
		if (changed) {
			const text = pickSleepText(texts.start);
			if (text !== void 0) state.writePet(who.petId, "say", {
				text,
				anim: false
			});
		}
		const active = sleep.setOf(who.petId) ?? names;
		return okResult({
			ok: true,
			sleeping: true,
			changed,
			start: active.start,
			loop: active.loop,
			end: active.end
		});
	} catch (e) {
		return failResult("generate-error", e instanceof Error ? e.message : String(e));
	}
}

//#endregion
//#region src/host/routes/notes.ts
/** префикс пути: `notes` или `notes/<id>`.  */
const PREFIX$1 = "notes";
/** Примечания Размещение id форма: и ../note/types ограничивает то же правило Короткий псевдоним для.  */
const NOTE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** Object.prototype.hasOwnProperty Валера 33: PATCH Хочу«Не передается»и«Пройдено null»отдельный.  */
const has$1 = (source, key) => Object.prototype.hasOwnProperty.call(source, key);
/** Анализ тела запроса: Нет JSON объект → null.  */
function parseObjectBody$1(body) {
	if (body === void 0) return null;
	let parsed;
	try {
		parsed = JSON.parse(body);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
	return parsed;
}
/**
* Существует ли связанная задача. 
*
* Ассоциации — это семантика, видимая пользователю., Указание на несуществующую задачу — это ошибка запроса, а не грязные данные, которые можно проглотить молча——
* Беззвучная настройка null заставит пользователя думать, что ассоциация прошла успешно, На самом деле ничего не подключено.. 
*
* @returns Существование возвращается true; `null` (Не актуально)Всегда проходит Полевая проверка. 
*/
async function todoIdAccepted(deps, todoId) {
	if (todoId === null) return true;
	const list = await deps.todos.list();
	return list.some((todo) => todo.id === todoId);
}
/**
* PATCH Валера 34: Проверьте клавиши, которые появляются одна за другой, Любой незаконный пакет целиком отклонен. 
*
* @param raw - Разобранное тело запроса. 
* @returns Набор полей для записи; Возвращается при наличии недопустимых полей. null. 
*/
function readPatch$1(raw) {
	const patch = {};
	if (has$1(raw, "title")) {
		const title = normalizeNoteTitle(raw.title);
		if (title === null) return null;
		patch.title = title;
	}
	if (has$1(raw, "body")) {
		const body = normalizeNoteBody(raw.body);
		if (body === null) return null;
		patch.body = body;
	}
	if (has$1(raw, "category")) {
		const category = normalizeNoteCategory(raw.category);
		if (!category.ok) return null;
		patch.category = category.value;
	}
	if (has$1(raw, "isPinned")) {
		if (typeof raw.isPinned !== "boolean") return null;
		patch.isPinned = raw.isPinned;
	}
	if (has$1(raw, "isArchived")) {
		if (typeof raw.isArchived !== "boolean") return null;
		patch.isArchived = raw.isArchived;
	}
	if (has$1(raw, "todoId")) {
		const todoId = normalizeNoteTodoId(raw.todoId);
		if (!todoId.ok) return null;
		patch.todoId = todoId.value;
	}
	return patch;
}
async function handleNoteRoutes(deps, input) {
	const { body, method, rest } = input;
	if (rest !== PREFIX$1 && !rest.startsWith(PREFIX$1 + "/")) return void 0;
	const { log, notes } = deps;
	try {
		if (rest === "notes") {
			if (method === "GET") return okResult({
				ok: true,
				notes: await notes.list()
			});
			if (method !== "POST") return methodNotAllowed();
			if (Buffer.byteLength(body ?? "", "utf8") > NOTE_BODY_MAX_BYTES) return payloadTooLarge();
			const raw = parseObjectBody$1(body);
			if (raw === null) return invalidJson();
			const title = has$1(raw, "title") ? normalizeNoteTitle(raw.title) : DEFAULT_NOTE_TITLE;
			if (title === null) return failResult("bad-request", `title должно быть не более ${NOTE_TITLE_MAX} строка символов 2`);
			const noteBody = has$1(raw, "body") ? normalizeNoteBody(raw.body) : "";
			if (noteBody === null) return failResult("bad-request", `body должно быть не более ${NOTE_BODY_MAX} строка символов 2`);
			const category = normalizeNoteCategory(raw.category);
			if (!category.ok) return failResult("bad-request", `category должно быть не более ${NOTE_CATEGORY_MAX} строка символов или null`);
			const todoId = normalizeNoteTodoId(raw.todoId);
			if (!todoId.ok) return failResult("bad-request", "Поле todoId должно быть строкой или null");
			if (!await todoIdAccepted(deps, todoId.value)) return failResult("bad-request", "Дело, указанное в todoId, не найдено");
			if (has$1(raw, "isPinned") && typeof raw.isPinned !== "boolean") return failResult("bad-request", "Поле isPinned должно быть логическим значением");
			const note = await notes.create({
				title,
				body: noteBody,
				category: category.value,
				todoId: todoId.value,
				isPinned: raw.isPinned === true
			});
			return okResult({
				ok: true,
				note
			});
		}
		const id = rest.slice(PREFIX$1.length + 1);
		if (!NOTE_ID_PATTERN.test(id)) return failResult("bad-request", "Недопустимый id заметки");
		if (method === "PATCH") {
			if (Buffer.byteLength(body ?? "", "utf8") > NOTE_BODY_MAX_BYTES) return payloadTooLarge();
			const raw = parseObjectBody$1(body);
			if (raw === null) return invalidJson();
			const patch = readPatch$1(raw);
			if (patch === null) return failResult("bad-request", "Некорректно хотя бы одно из полей: title / body / category / isPinned / isArchived / todoId");
			if (Object.keys(patch).length === 0) return failResult("bad-request", "Нет полей для обновления");
			if (patch.todoId !== void 0 && !await todoIdAccepted(deps, patch.todoId)) return failResult("bad-request", "Дело, указанное в todoId, не найдено");
			const note = await notes.update(id, patch);
			if (note === null) return failResult("note-not-found", "Заметка не найдена");
			return okResult({
				ok: true,
				note
			});
		}
		if (method === "DELETE") return okResult({
			ok: true,
			removed: await notes.remove(id)
		});
		return methodNotAllowed();
	} catch (error) {
		log.warn(`[dsh-pet] Не удалось прочитать и написать заметки.: ${error instanceof Error ? error.message : String(error)}`);
		return failResult("internal-error", "dsh-pet: не удалось прочитать или сохранить заметки");
	}
}

//#endregion
//#region src/host/routes/todos.ts
/** префикс пути: `todos` или `todos/<id>`.  */
const PREFIX = "todos";
/** Object.prototype.hasOwnProperty Валера 33: PATCH Хочу«Не передается»и«Пройдено null»отдельный.  */
const has = (source, key) => Object.prototype.hasOwnProperty.call(source, key);
/** Анализ тела запроса: Нет JSON объект → null.  */
function parseObjectBody(body) {
	if (body === void 0) return null;
	let parsed;
	try {
		parsed = JSON.parse(body);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
	return parsed;
}
/**
* PATCH Валера 34: Проверьте клавиши, которые появляются одна за другой, Любой незаконный пакет целиком отклонен. 
*
* @param raw - Разобранное тело запроса. 
* @returns Набор полей для записи; Возвращает пустой объект, если нет полей, доступных для записи.. 
*/
function readPatch(raw) {
	const patch = {};
	if (has(raw, "text")) {
		const text = normalizeTodoText(raw.text);
		if (text === null) return null;
		patch.text = text;
	}
	if (has(raw, "dueAt")) {
		const due = normalizeTodoDueAt(raw.dueAt);
		if (!due.ok) return null;
		patch.dueAt = due.value;
	}
	if (has(raw, "done")) {
		if (typeof raw.done !== "boolean") return null;
		patch.done = raw.done;
	}
	return patch;
}
async function handleTodoRoutes(deps, input) {
	const { body, method, rest } = input;
	if (rest !== PREFIX && !rest.startsWith(PREFIX + "/")) return void 0;
	const { log, notes, todos } = deps;
	try {
		if (rest === "todos") {
			if (method === "GET") {
				const [list, counts] = await Promise.all([todos.list(), notes.countsByTodo()]);
				return okResult({
					ok: true,
					todos: list.map((todo) => ({
						...todo,
						noteCount: counts[todo.id] ?? 0
					}))
				});
			}
			if (method !== "POST") return methodNotAllowed();
			if (Buffer.byteLength(body ?? "", "utf8") > TODO_BODY_MAX_BYTES) return payloadTooLarge();
			const raw = parseObjectBody(body);
			if (raw === null) return invalidJson();
			const text = normalizeTodoText(raw.text);
			if (text === null) return failResult("bad-request", `text должна быть непустой строкой, большинство ${TODO_TEXT_MAX} символов`);
			const due = normalizeTodoDueAt(raw.dueAt);
			if (!due.ok) return failResult("bad-request", "Поле dueAt должно быть меткой времени в миллисекундах или null");
			return okResult({
				ok: true,
				todo: await todos.create({
					text,
					dueAt: due.value
				})
			});
		}
		const id = rest.slice(PREFIX.length + 1);
		if (id === "" || id.includes("/")) return failResult("bad-request", "Недопустимый id дела");
		if (method === "PATCH") {
			if (Buffer.byteLength(body ?? "", "utf8") > TODO_BODY_MAX_BYTES) return payloadTooLarge();
			const raw = parseObjectBody(body);
			if (raw === null) return invalidJson();
			const patch = readPatch(raw);
			if (patch === null) return failResult("bad-request", "Некорректно хотя бы одно из полей: text / dueAt / done");
			if (Object.keys(patch).length === 0) return failResult("bad-request", "Нет полей для обновления");
			const todo = await todos.update(id, patch);
			if (todo === null) return failResult("todo-not-found", "Дело не найдено");
			return okResult({
				ok: true,
				todo
			});
		}
		if (method === "DELETE") {
			const removed = await todos.remove(id);
			await notes.detachTodo(id);
			return okResult({
				ok: true,
				removed
			});
		}
		return methodNotAllowed();
	} catch (error) {
		log.warn(`[dsh-pet] Не удалось выполнить ожидающее чтение и запись.: ${error instanceof Error ? error.message : String(error)}`);
		return failResult("internal-error", "dsh-pet: не удалось прочитать или сохранить дела");
	}
}

//#endregion
//#region src/host/routes/visibility.ts
async function handleVisibilityRoutes(deps, input) {
	const { body, method, rest } = input;
	if (rest === "page-visible") {
		if (method !== "POST") return methodNotAllowed();
		let parsed;
		try {
			parsed = JSON.parse(body ?? "");
		} catch {
			return invalidJson();
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return invalidJson();
		const visible = parsed.visible;
		if (typeof visible !== "boolean") return failResult("bad-request", "Поле visible должно быть логическим значением");
		const before = deps.pageVisibility.read().visible;
		deps.pageVisibility.set(visible);
		if (before === visible) deps.log.debug("[dsh-pet] Контрольный сигнал видимости страницы: " + (visible ? "видимый" : "Невидимый"));
		else deps.log.info("[dsh-pet] Видимость страницы → " + (visible ? "видимый" : "Невидимый") + " (Отчет на веб-странице)");
		return okResult({
			ok: true,
			visible
		});
	}
	return void 0;
}

//#endregion
//#region src/host/routes/voice.ts
async function handleVoiceRoutes(deps, input) {
	const { body, method, rest, signal } = input;
	if (rest === "voice/voices") {
		if (method !== "GET") return methodNotAllowed();
		return okResult({
			ok: true,
			...deps.voice.list()
		});
	}
	if (rest === "voice/speak") {
		if (method !== "POST") return methodNotAllowed();
		let parsed;
		try {
			parsed = JSON.parse(body ?? "null");
		} catch {
			return invalidJson();
		}
		const result = await deps.voice.speak(parsed);
		if (!result.ok) return failResult(result.reason, result.message);
		return {
			kind: "file",
			file: result.file,
			contentType: result.contentType
		};
	}
	if (rest === "voice/hear-providers") {
		if (method !== "GET") return methodNotAllowed();
		return okResult({
			ok: true,
			...deps.speech.list()
		});
	}
	if (rest === "voice/hear") {
		if (method !== "POST") return methodNotAllowed();
		let parsed;
		try {
			parsed = JSON.parse(body ?? "null");
		} catch {
			return invalidJson();
		}
		const result = await deps.speech.hear(parsed, signal);
		if (!result.ok) return failResult(result.reason, result.message);
		return okResult({
			ok: true,
			text: result.text
		});
	}
	return void 0;
}

//#endregion
let valeraWakeStreamer = null;
let valeraWakeLoading = null;
let valeraWakeLastActivity = 0;
async function getValeraWakeStreamer() {
  if (valeraWakeStreamer) return valeraWakeStreamer;
  if (valeraWakeLoading) return await valeraWakeLoading;
  valeraWakeLoading = (async () => {
    try {
      const mod = await import("./wake-stream.js");
      const root = join(dirname(fileURLToPath(import.meta.url)), "..", "engine", "models");
      valeraWakeStreamer = new mod.WakeStreamer({ modelDir: join(root, "sherpa-streaming-ru"), vadModel: join(root, "vad", "silero_vad.onnx"), threads: 2 });
      return valeraWakeStreamer;
    } finally { valeraWakeLoading = null; }
  })();
  return await valeraWakeLoading;
}
function valeraWakeKey(value) { const k = String(value ?? "wake"); return /^[a-zA-Z0-9_-]{1,64}$/.test(k) ? k : "wake"; }
async function handleValeraWakeRoutes(deps, input) {
  const { url, rest, method, body } = input;
  if (rest !== "valera/wake/chunk" && rest !== "valera/wake/reset" && rest !== "valera/wake/status" && rest !== "valera/voice/status") return undefined;
  try {
    if (rest === "valera/voice/status") {
      if (method !== "GET") return methodNotAllowed();
      return okResult({ ok: true, local: true, voice: deps.valeraVoiceHost ? deps.valeraVoiceHost.status() : null });
    }
    if (rest === "valera/wake/status") {
      if (method !== "GET") return methodNotAllowed();
      return okResult({ ok: true, ready: Boolean(valeraWakeStreamer), lastActivity: valeraWakeLastActivity });
    }
    if (method !== "POST") return methodNotAllowed();
    let parsed;
    try { parsed = JSON.parse(body ?? "null"); } catch { return invalidJson(); }
    if (!parsed || typeof parsed !== "object") return failResult("bad-request", "Нужен JSON-объект");
    const key = valeraWakeKey(parsed.key ?? url.searchParams.get("key"));
    if (rest === "valera/wake/reset") {
      if (valeraWakeStreamer) valeraWakeStreamer.reset(key);
      return okResult({ ok: true });
    }
    const pcm = Buffer.from(String(parsed.pcm ?? ""), "base64");
    if (pcm.length === 0 || pcm.length % 2 !== 0 || pcm.length > 64000) return failResult("bad-request", "Нужны PCM16-данные размером до 64 КБ");
    const streamer = await getValeraWakeStreamer();
    if (!streamer.available) return failResult("no-model", "Модель распознавания имени не установлена");
    const result = streamer.push(key, pcm, { skipAsr: false });
    valeraWakeLastActivity = Date.now();
    return okResult({ ok: true, ...result });
  } catch (error) {
    deps.log?.warn?.("[valera] wake: " + (error instanceof Error ? error.message : String(error)));
    return failResult("wake-error", error instanceof Error ? error.message : String(error));
  }
}

/**
 * GET /valera/tasks — живой список задач, запущенных Валерой в новые сессии DSH.
 * Статусы и последние ответы агента обновляются событиями session/event.
 */
async function handleValeraTaskRoutes(deps, input) {
	const { rest, method } = input;
	if (rest !== "valera/tasks") return void 0;
	if (method !== "GET") return methodNotAllowed();
	if (!deps.valeraTasks || typeof deps.valeraTasks.list !== "function") return failResult("task-unavailable", "Менеджер задач Валеры ещё не готов");
	try {
		const tasks = deps.valeraTasks.list();
		return okResult({ ok: true, tasks, count: tasks.length });
	} catch (error) {
		return failResult("task-error", error instanceof Error ? error.message : String(error));
	}
}

//#region src/host/routes/skins.ts
const skinRouteServices = new WeakMap();
function handleSkinRoutes(deps, input) {
	const rest = input.rest;
	if (!(rest === "skins" || rest.startsWith("skins/") || rest === "skin-image")) return void 0;
	let service = skinRouteServices.get(deps);
	if (!service) {
		service = createSkinRouteService({
			userRoot: deps.userRoot,
			configPaths: deps.configPaths,
			readAllConfig,
			ctx: deps.ctx,
			log: deps.log,
			routePrefix: ROUTE_SEGMENT
		});
		skinRouteServices.set(deps, service);
	}
	return service.handle(input);
}

//#endregion
//#region src/host/routes/confirmations.ts
const confirmationRouteServices = new WeakMap();
function handleConfirmationRoutes(deps, input) {
	const rest = input.rest;
	if (!(rest === "confirmations" || rest.startsWith("confirmations/"))) return void 0;
	let service = confirmationRouteServices.get(deps);
	if (!service) {
		service = createConfirmationRouteService({ getManager: () => deps.confirmations, log: deps.log });
		confirmationRouteServices.set(deps, service);
	}
	return service.handle(input);
}

const adminRouteServices = new WeakMap();
function handleAdminRoutes(deps, input) {
	let service = adminRouteServices.get(deps);
	if (!service) {
		service = createValeraAdminRouteService(() => deps.valeraAdmin);
		adminRouteServices.set(deps, service);
	}
	return service.handle(input);
}

//#endregion
//#region src/host/routes/gif-library.ts
const gifRouteServices = new WeakMap();
function handleGifLibraryRoutes(deps, input) {
	const rest = input.rest;
	if (!(rest === "meme-gifs" || rest.startsWith("meme-gifs/") || rest === "meme-gif")) return void 0;
	let service = gifRouteServices.get(deps);
	if (!service) {
		service = createGifLibraryRouteService({
			userRoot: deps.userRoot,
			log: deps.log,
			routePrefix: ROUTE_SEGMENT
		});
		gifRouteServices.set(deps, service);
	}
	return service.handle(input);
}

//#endregion
//#region src/host/routes/index.ts
/** Порядок процессоров: Чем раньше, тем раньше оно соответствует.; Источник материала должен быть в конце.  */
const HANDLERS = [
	handleConfigRoutes,
	handleDesktopRoutes,
	handleRevealRoutes,
	handleFocusBrowserRoutes,
	handleMenuRoutes,
	handleStateRoutes,
	handleSessionRoutes,
	handleVisibilityRoutes,
	handleBalanceRoutes,
	handleEnvironmentRoutes,
	handleInteractionRoutes,
	handleMotionRoutes,
	handlePlaybackRoutes,
	handleSleepRoutes,
	handleChatRoutes,
	handleMemoryRoutes,
	handleAttachmentRoutes,
	handleTodoRoutes,
	handleNoteRoutes,
	handleVoiceRoutes,
	handleValeraWakeRoutes,
	handleValeraTaskRoutes,
	handleConfirmationRoutes,
	handleAdminRoutes,
	handleGifLibraryRoutes,
	handleSkinRoutes,
	handleAvatarRoutes,
	handleCharacterRoutes,
	handleAssetsRoutes
];
/**
* Конечные точки, которые следует отклонять во время сна: Только список«Класс помех». 
*
* Намеренно используйте белый список вместо черного списка——Добавленные конечные точки освобождаются по умолчанию., Действия по техническому обслуживанию не будут предприняты из-за того, что вы забыли исключить (Изменить положение отображения, 
* Обновить конфигурацию)или перетащите ссылку (/position, /throw)Соединитесь вместе; В свою очередь, Отсутствует конечная точка прерывания, но она все еще доступна, 
* не вызовет«Питомец не может проснуться, когда его зовут.». 
*/
function sleepGated(rest, method) {
	if (rest === "chat") return method === "POST";
	if (rest === "todos") return method === "POST" || method === "DELETE";
	if (rest === "notes") return method === "POST" || method === "DELETE";
	return rest === "anim" || rest === "whisper" || rest === "balance" || rest === "environment" || rest === "broadcast" || rest === "bubble/clear" || rest === "menu/click" || rest === "voice";
}
function createPetRouter(deps) {
	return async (url, rest, method, body, signal) => {
		if (sleepGated(rest, method)) {
			const petId = String(url.searchParams.get("pet") ?? "").trim();
			if (petId) {
				const blocked = deps.sleepBlocked(petId, url.searchParams);
				if (blocked) return blocked;
			}
		}
		for (const handle of HANDLERS) {
			const result = await handle(deps, {
				url,
				rest,
				method,
				body,
				signal
			});
			if (result !== void 0) return result;
		}
		return {
			kind: "text",
			status: 404,
			body: "dsh-pet: not found"
		};
	};
}

//#endregion
//#region src/host/plugin/http-route.ts
function createHttpRoute(deps) {
	let configQueue = Promise.resolve();
	/** Маршрутизация одной службы (HTTP Размещение и рабочий стол Helper Каналы имеют одинаковую реализацию): ввод rawUrl + method + body текст, 
	*  Возврат RouteResult, Потребители размещают заказы индивидуально——Существует только одна копия бизнес-логики, Оба конца естественно согласованы. 
	*  signal Необязательно 2: Прервать ожидание ожидания, когда вызывающий абонент отключается Будет использована ветка (Только /playback Валера wait Валера 35; Сторона трубы не проходит).  */
	const handlePetRoute = async (rawUrl, method, body, signal) => {
		const url = new URL(rawUrl, "http://localhost");
		const rest = decodeURIComponent(url.pathname.slice(ROUTE_SEGMENT.length + 1));
		const run = () => dispatchPetRoute(url, rest, method, body, signal);
		const isConfigQueue = rest === "config" || (rest === "pet-display" || rest === "pet-config") && method === "POST";
		if (isConfigQueue) {
			const pending = configQueue.then(run, run);
			configQueue = pending.then(() => void 0, () => void 0);
			return pending;
		}
		return run();
	};
	const dispatchPetRoute = createPetRouter(deps);
	return { handlePetRoute };
}
function registerHttpRoute(ctx, handlePetRoute) {
	ctx.effect(() => ctx.webServer.register({
		kind: "prefix",
		path: ROUTE_SEGMENT,
		handler: async (req, res) => {
			const abort = new AbortController();
			const onClose = () => abort.abort();
			res.on("close", onClose);
			try {
				const readsBody = req.method === "PUT" || req.method === "POST" || req.method === "PATCH";
				const body = readsBody ? await readBody(req) : void 0;
				const result = await handlePetRoute(req.url ?? "/", req.method ?? "GET", body, abort.signal);
				res.off("close", onClose);
				if (result.kind === "json") sendJson(res, result.status, result.obj, result.headers);
				else if (result.kind === "text") sendText(res, result.status, result.body);
				else if (result.kind === "none") {} else sendFile(req, res, result.file, result.contentType);
			} catch (e) {
				res.off("close", onClose);
				if (!res.destroyed && !res.writableEnded) {
					const code = e.code;
					if (code === "body-too-large") sendJson(res, 413, failureBody("payload-too-large", "request body too large"));
					else if (code !== "client-aborted") {
						ctx.logger?.warn?.(`[dsh-pet] route failed: ${e instanceof Error ? e.message : String(e)}`);
						sendJson(res, 500, failureBody("internal-error", "dsh-pet: internal error"));
					}
				}
			}
		}
	}), `dsh-pet: ${ROUTE_SEGMENT} asset route`);
}

//#endregion
//#region src/host/plugin/lifecycle.ts
function registerLifecycle(deps) {
	const { ctx, lock, markDisposed, playback, state, stopDownloadSlotTimer, stopHelperAndWait, stopWorkStatusFlush } = deps;
	ctx.effect(() => () => {
		markDisposed();
		stopWorkStatusFlush();
		stopDownloadSlotTimer();
		lock.releaseAll();
		playback.cancelAll();
		state.cancelAll();
		return stopHelperAndWait("dsh-host-stop");
	});
}

//#endregion
//#region src/host/plugin/command-chat.ts
function registerChatCommand(deps) {
	const { ctx, chatWithPet, log, publishWhisper, resolveActivePetId, sleep, sleepRefusalText } = deps;
	ctx.effect(() => ctx.commands.register({
		name: "chat",
		description: "Поговорить с Валерой: пусто — короткая мысль вслух, текст — обычный разговор",
		input: { hint: "[Сообщение] (Оставьте пустым = Мысли)" },
		handler: ({ rawInput }) => {
			const petId = resolveActivePetId();
			if (!petId) return {
				kind: "error",
				text: "Никаких интерактивных настольных питомцев."
			};
			if (sleep.sleeping(petId)) return {
				kind: "error",
				text: sleepRefusalText(petId)
			};
			const text = rawInput.trim();
			if (!text) {
				publishWhisper(petId).catch((e) => log.warn("[dsh-pet] Ненормальные мысли: " + (e instanceof Error ? e.message : String(e))));
				return {
					kind: "success",
					text: "попросил настольного питомца сказать несколько слов"
				};
			}
			if (text.length > CHAT_MESSAGE_LIMIT) return {
				kind: "error",
				text: `Сообщение слишком длинное (Ограниченный ${CHAT_MESSAGE_LIMIT} слова)`
			};
			chatWithPet(petId, text).then((r) => {
				if (!r.ok) log.warn("[dsh-pet] Диалог не удался reason=" + r.reason + (r.message ? " " + r.message : ""));
			}).catch((e) => log.warn("[dsh-pet] Нарушение диалога: " + (e instanceof Error ? e.message : String(e))));
			return {
				kind: "success",
				text: "Отправлено, Домашний питомец отвечает немедленно"
			};
		}
	}), "dsh-pet: /chat command");
}

//#endregion
//#region src/host/plugin/command-pet.ts
function registerPetCommand(deps) {
	const { ctx, effectivePetList, petDisplayName, resolveActivePetId, setActivePetId } = deps;
	ctx.effect(() => ctx.commands.register({
		name: "pet",
		description: "Выбрать питомца для /chat: можно из списка или ввести id/имя",
		input: { hint: "[Питомец id или имя] (Оставьте поле пустым, чтобы просмотреть текущий)" },
		handler: ({ rawInput }) => {
			const arg = rawInput.trim();
			let eff;
			try {
				eff = effectivePetList();
			} catch {
				eff = [];
			}
			if (!arg) {
				const cur = resolveActivePetId();
				const found = eff.find((p) => String(p.id) === cur);
				return {
					kind: "success",
					text: "Текущий фаворит стола: " + (found ? petDisplayName(found) : cur || " (Никаких интерактивных настольных питомцев. 2)")
				};
			}
			const byId = eff.find((p) => String(p.id) === arg);
			if (byId) {
				setActivePetId(String(byId.id));
				return {
					kind: "success",
					text: "Выбран настольный питомец: " + petDisplayName(byId)
				};
			}
			const byName = eff.filter((p) => petDisplayName(p) === arg);
			if (byName.length === 1) {
				setActivePetId(String(byName[0].id));
				return {
					kind: "success",
					text: "Выбран настольный питомец: " + petDisplayName(byName[0])
				};
			}
			if (byName.length > 1) return {
				kind: "error",
				text: "«" + arg + "»Да 2 " + byName.length + " Только настольный питомец (id: " + byName.map((p) => String(p.id)).join(", ") + "), Пожалуйста, используйте id Укажите"
			};
			return {
				kind: "error",
				text: "Настольный питомец не найден«" + arg + "» (id или имя подойдет; /pet Нажмите Enter, чтобы открыть окно выбора.)"
			};
		}
	}), "dsh-pet: /pet command");
}

//#endregion
//#region src/host/whisper-policy.ts
function automaticWhisperSchedule(policy, petEnabled, configuredPeriodSec) {
	if (!policy) return {
		enabled: petEnabled,
		periodSec: configuredPeriodSec
	};
	return {
		enabled: petEnabled && policy.isReady(),
		periodSec: configuredPeriodSec
	};
}
function shouldSkipForHiddenPage(petDisplay, pageVisible) {
	return petDisplay === "web" && !pageVisible;
}

//#endregion
//#region src/host/plugin/period.ts
/**
* Цикл событий Анализ (секунд)Валера 36: Ограничьте исходное значение в конфигурации до такого, которое можно безопасно передать секунд setTimeout Валера 37. 
*
* Не читать конфигурацию, Не планировать таймер: Значение по умолчанию определяется вызывающей стороной. (Баланс 1800, Мысли 300, Разговор во сне 60). 
* Верхний предел получается из setTimeout предел задержки 2^31-1 ms——Задержка, превышающая его, будет Node как 1 ms, 
* Итак 2«Установлен слишком большой период»Вместо этого он становится раз в секунду, Хуже, чем отсутствие настроек. 
* @module dsh-pet/src/host/plugin/period
*/
/** setTimeout Максимально допустимая задержка (ms).  */
const MAX_TIMEOUT_MS = 2147483647;
const MAX_PERIOD_SEC = Math.floor(MAX_TIMEOUT_MS / 1e3);
function clampPeriodSec(raw, fallbackSec) {
	const sec = Number(raw);
	if (!Number.isFinite(sec) || sec <= 0) return fallbackSec;
	return Math.min(sec, MAX_PERIOD_SEC);
}

//#endregion
//#region src/host/plugin/loops.ts
/** Наименьшее значение цикла разговоров во сне (секунд): конфигурация eventsRefreshSec.sleepTalk отсутствует/Используйте его, когда это незаконно.  */
const SLEEP_TALK_DEFAULT_SEC = 60;
/** Интервал между двумя соседними в шахматной очереди (ms): Домашние животные, сфотографированные одновременно, говорили один за другим., будет шататься, пузырится и голос.  */
const WHISPER_STAGGER_MS = 1e4;
/** Верхний предел пиковой колеблющейся очереди: 6 Валера 28 × 10s = 60s, Точно охватывает самый короткий период, Очередь не будет гоняться и стрелять.  */
const WHISPER_QUEUE_MAX = 6;
function registerLoops(deps) {
	const { ctx, balancePeriodSec, configPaths, lastWhisperAt, lock, log, pageVisibility, publishWhisper, publishSleepTalk, refreshBalance, sleep, standaloneAiPolicy, whisperPeriodSec } = deps;
	let observedPageVisible = pageVisibility.read().visible;
	/** Прочитайте видимость страницы этого кадра; Запишите журнал, когда происходит переворот с истекшим сроком действия.  */
	function pageVisibleNow() {
		const { visible, expired } = pageVisibility.read();
		if (observedPageVisible && !visible && expired) log.info(`[dsh-pet] Срок видимости страницы истек (${PAGE_VISIBLE_TTL_MS / 1e3}s Нет отчета), Автоматически приостанавливать мысли и разговаривать во сне`);
		observedPageVisible = visible;
		return visible;
	}
	ctx.effect(() => {
		if (VALERA_ARCHIVE_DISABLED.balance) return;
		let disposed = false;
		let timer = null;
		function arm(sec) {
			if (disposed) return;
			timer = setTimeout(() => void tick(), Math.max(1e3, sec * 1e3));
		}
		async function tick() {
			let sec;
			try {
				const cfg = readAllConfig(configPaths);
				sec = balancePeriodSec(cfg);
				const pets = flattenPetList(cfg);
				if (pets.some((p) => p.balanceEnabled === true && !sleep.sleeping(String(p.id ?? "")))) await refreshBalance();
				else log.info("[dsh-pet] Цикл балансировки пропущен: Нет бодрствующих домашних животных с включенным балансом.");
			} catch (e) {
				log.warn("[dsh-pet] Не удалось прочитать конфигурацию цикла балансировки., Периодическое обновление остановлено (Перезапустить DSH Восстановить после): " + (e instanceof Error ? e.message : String(e)));
				return;
			}
			arm(sec);
		}
		tick();
		return () => {
			disposed = true;
			if (timer !== null) clearTimeout(timer);
		};
	}, "dsh-pet: balance poll");
	ctx.effect(() => {
		let disposed = false;
		let timer = null;
		/** Домашние животные будут выпущены на свободу (FIFO); Отправляйте только по одному, Расстояние между двумя {@link WHISPER_STAGGER_MS}.  */
		const pending = [];
		/** Дескриптор ожидания между двумя соседними в очереди; Счет отдельно от тактового таймера, Оба параметра должны быть удалены во время удаления..  */
		let drainTimer = null;
		/** Уже есть такой-; Одновременно разрешено только одно, В противном случае оба все равно будут писать пузыри одновременно..  */
		let pumping = false;
		/**
		* Удаление релиза из очереди, Подождите, пока оно завершится, а затем через определенные промежутки времени отправляйте следующее.. 
		*
		* интервал от«Текст фактически записывается в состояние»Отсчет от, вместо того, чтобы начинать отсчет с: Одно поколение занимает 3–15 колеблется между секундами, 
		* Фиксированный интервал от начального подсчета будет съеден более медленным, Они снова столкнулись.. 
		*/
		async function pump() {
			if (disposed || pumping || drainTimer !== null) return;
			const petId = pending.shift();
			if (petId === void 0) return;
			pumping = true;
			try {
				await publishWhisper(petId, void 0, void 0, "whisper");
			} catch {} finally {
				pumping = false;
			}
			if (disposed || pending.length === 0) return;
			drainTimer = setTimeout(() => {
				drainTimer = null;
				pump();
			}, WHISPER_STAGGER_MS);
		}
		function arm(sec) {
			if (disposed) return;
			timer = setTimeout(() => void tick(), Math.max(1e3, sec * 1e3));
		}
		function tick() {
			let next = 300;
			try {
				const cfg = readAllConfig(configPaths);
				const now = Date.now();
				const pageVisible = pageVisibleNow();
				let min = Infinity;
				let checked = 0;
				let due = 0;
				let notDue = 0;
				const skipped = [];
				for (const pet of flattenPetList(cfg)) {
					const petId = String(pet.id ?? "");
					if (!petId) continue;
					const found = findPetInstance(cfg, petId);
					if (!found) continue;
					checked += 1;
					const schedule = automaticWhisperSchedule(standaloneAiPolicy(), pet.whisperEnabled === true, whisperPeriodSec(found.conf));
					if (!schedule.enabled) {
						skipped.push(petId + ": " + (pet.whisperEnabled === true ? "Автономный режим AI Не готово" : "whisperEnabled=false"));
						continue;
					}
					const display = String(pet.display ?? "");
					if (!isDisplayed(display)) {
						skipped.push(petId + ": display=none");
						continue;
					}
					const sec = schedule.periodSec;
					min = Math.min(min, sec);
					if (now - (lastWhisperAt.get(petId) ?? 0) < sec * 1e3) {
						notDue += 1;
						continue;
					}
					if (shouldSkipForHiddenPage(display, pageVisible)) {
						skipped.push(petId + ": Страница не видна");
						lastWhisperAt.set(petId, now);
						continue;
					}
					if (lock.locked(petId)) {
						skipped.push(petId + ": Пропуск блокировки захвата");
						continue;
					}
					if (sleep.sleeping(petId)) {
						skipped.push(petId + ": Спящий");
						continue;
					}
					if (pending.length >= WHISPER_QUEUE_MAX) {
						skipped.push(petId + ": Очередь в непиковое время заполнена.");
						continue;
					}
					due += 1;
					lastWhisperAt.set(petId, now);
					log.info(`[dsh-pet] Подумав об этом подробно pet=${petId} (цикл ${sec}s), Присоединяйтесь к команде и готовьтесь к работе`);
					pending.push(petId);
				}
				pump();
				if (Number.isFinite(min)) next = min;
				log.info(`[dsh-pet] Суй Суй Планирование мыслей: Проверьте 2 ${checked} Валера 28 → В точку ${due}, Еще не достигнуто ${notDue}, Пропустить ${skipped.length}` + (due > 1 ? `; ${due} Просто нажмите ${WHISPER_STAGGER_MS / 1e3}s Интервалы произносятся по очереди` : "") + (skipped.length > 0 ? ` (${skipped.join("; ")})` : "") + `; Следующий бит ${next}s`);
			} catch (e) {
				log.warn("[dsh-pet] Не удалось прочитать конфигурацию, запланированную Suinsuannian., Автоматические мысли прекратились. (Перезапустить DSH Восстановить после): " + (e instanceof Error ? e.message : String(e)));
				return;
			}
			arm(next);
		}
		tick();
		return () => {
			disposed = true;
			if (timer !== null) clearTimeout(timer);
			if (drainTimer !== null) clearTimeout(drainTimer);
		};
	}, "dsh-pet: whisper poll");
	ctx.effect(() => {
		let disposed = false;
		let timer = null;
		/** petId → Последний раз, когда я разговаривал во сне; Просыпаюсь неясно, В следующий раз, когда вы заснете, расчет продолжится естественным образом в соответствии с циклом..  */
		const lastTalkAt = new Map();
		function arm(sec) {
			if (disposed) return;
			timer = setTimeout(() => void tick(), Math.max(1e3, sec * 1e3));
		}
		function tick() {
			let next = SLEEP_TALK_DEFAULT_SEC;
			try {
				const cfg = readAllConfig(configPaths);
				const now = Date.now();
				const pageVisible = pageVisibleNow();
				let min = Infinity;
				for (const petId of sleep.ids()) {
					const found = findPetInstance(cfg, petId);
					if (!found) continue;
					if (!shouldSleepTalk(found.pet)) continue;
					const sec = sleepTalkPeriodSec(found.conf);
					min = Math.min(min, sec);
					if (now - (lastTalkAt.get(petId) ?? 0) < sec * 1e3) continue;
					lastTalkAt.set(petId, now);
					if (shouldSkipForHiddenPage(String(found.pet.display ?? ""), pageVisible)) continue;
					publishSleepTalk(petId).catch(() => {});
				}
				if (Number.isFinite(min)) next = min;
			} catch (e) {
				log.warn("[dsh-pet] Планировщику Dream talk не удалось прочитать конфигурацию, Разговоры во сне прекратились (Перезапустить DSH Восстановить после): " + (e instanceof Error ? e.message : String(e)));
				return;
			}
			arm(next);
		}
		tick();
		return () => {
			disposed = true;
			if (timer !== null) clearTimeout(timer);
		};
	}, "dsh-pet: sleep talk poll");
}
function shouldSleepTalk(pet) {
	if (pet.whisperEnabled !== true) return false;
	return isDisplayed(String(pet.display ?? ""));
}
/** Цикл разговоров во сне (секунд): Начальный уровень eventsRefreshSec.sleepTalk, Кнопка «Невозможно прочитать» 60 Скажи правду (Тот же уровень, что и аннотация конфигурации).  */
function sleepTalkPeriodSec(conf) {
	const table = conf.eventsRefreshSec;
	return clampPeriodSec(table?.sleepTalk, SLEEP_TALK_DEFAULT_SEC);
}

//#endregion
//#region src/host/plugin/command-balance.ts
function registerBalanceCommand(deps) {
	if (VALERA_ARCHIVE_DISABLED.balance) return;
	const { ctx, effectivePetList, refreshBalance, sleep, sleepRefusalText } = deps;
	ctx.effect(() => ctx.commands.register({
		name: "balance",
		description: "Показать баланс питомца (сразу всплывает пузырь с балансом)",
		handler: () => {
			const visible = effectivePetList().filter((pet) => String(pet.display ?? "") !== "none");
			if (visible.length > 0 && visible.every((pet) => sleep.sleeping(String(pet.id ?? "")))) return {
				kind: "error",
				text: sleepRefusalText(String(visible[0].id ?? ""))
			};
			refreshBalance(true);
			return {
				kind: "success",
				text: "Сработало отображение баланса питомцев в таблице."
			};
		}
	}), "dsh-pet: /balance command");
}

//#endregion
//#region src/host/tool-detail/target.ts
function str(value) {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}
function firstStr(args, keys) {
	for (const key of keys) {
		const value = str(args[key]);
		if (value !== null) return value;
	}
	return null;
}
function fileTarget(args) {
	return firstStr(args, [
		"file_path",
		"filePath",
		"path"
	]);
}
function urlHost(args) {
	const raw = str(args.url);
	if (raw === null) return null;
	try {
		const host = new URL(raw).host;
		return host === "" ? null : host;
	} catch {
		const rest = raw.replace(/^[a-zA-Z][a-zA-Z\d+.-]*:\/\//, "");
		const head = rest.split(/[/?#]/)[0] ?? "";
		return head === "" ? null : head;
	}
}
function queryTarget(args) {
	const queries = args.queries;
	if (Array.isArray(queries)) {
		for (const item of queries) {
			const value = str(item);
			if (value !== null) return value;
		}
		return null;
	}
	return firstStr(args, ["queries", "query"]);
}
function filesTarget(args) {
	const files = args.files;
	if (!Array.isArray(files)) return null;
	for (const item of files) {
		if (item === null || typeof item !== "object") continue;
		const picked = firstStr(item, ["path", "description"]);
		if (picked !== null) return picked;
	}
	return null;
}
const COMMAND_LIKE = /^[A-Za-z][A-Za-z\d_.-]+$/;
const SUBCOMMAND_LIKE = /^[A-Za-z][A-Za-z\d-]*$/;
const COMPOUND_COMMAND = /[;|]|&&|\|\||\r?\n/;
/**
* Угловые символы будут удалены при вводе имен команд. (оператор, скобки, Перенаправление, кавычки, Префикс переменной…). 
* Пример: `(Get-NetTCPConnection` → `Get-NetTCPConnection`; `$env:FOO` → `env:FOO` (Позже было установлено, что он потерпел поражение.). 
*/
const EDGE_CHARS = new Set("&.([{!@$^+:=,;|\"'`)]}>#");
/** Удалите угловые символы в начале и конце слов. Верхний предел синтаксического анализа.  */
function trimEdges(token) {
	let start = 0;
	let end = token.length;
	while (start < end && EDGE_CHARS.has(token.charAt(start))) start += 1;
	while (end > start && EDGE_CHARS.has(token.charAt(end - 1))) end -= 1;
	return token.slice(start, end);
}
function tokenizeCommand(command) {
	const tokens = [];
	let current = "";
	let quote = null;
	for (const ch of command) {
		if (quote !== null) {
			if (ch === quote) quote = null;
			else current += ch;
			continue;
		}
		if (ch === "\"" || ch === "'" || ch === "`") {
			quote = ch;
			continue;
		}
		if (/\s/.test(ch) || ch === ";" || ch === "|") {
			if (current !== "") tokens.push(current);
			current = "";
			continue;
		}
		current += ch;
	}
	if (current !== "") tokens.push(current);
	return tokens.map(trimEdges).filter((token) => token !== "");
}
/** arguments Валера 38 (UTF-16 Количество элементов кода): Если оно превышает, оно не будет анализироваться. (write / edit выведет все содержимое файла).  */
const MAX_ARGS_CHARS = 64 * 1024;
/** Отображать лимит целей в пузырьках (кодовая точка): Если оно превышает, просто оставьте имя файла..  */
const TARGET_MAX = 22;
const TARGET_DISPLAY_MAX = 20;
function parseArgs(raw) {
	if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) return raw;
	if (typeof raw !== "string" || raw === "" || raw.length > MAX_ARGS_CHARS) return null;
	try {
		const parsed = JSON.parse(raw);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		return parsed;
	} catch {
		return null;
	}
}
function clip(text) {
	const points = Array.from(text);
	return points.length > TASK_TEXT_MAX ? `${points.slice(0, TASK_TEXT_MAX).join("")}…` : text;
}
function pickLine(lines) {
	return lines[Math.floor(Math.random() * lines.length)] ?? lines[0] ?? "";
}
function fill(line, vars) {
	let out = line;
	for (const [key, value] of Object.entries(vars)) out = out.split(`{${key}}`).join(value);
	return out;
}
function compactTarget(raw, pathLike) {
	if (!pathLike) return raw;
	const text = raw.replace(/\\/g, "/").replace(/\/+$/, "");
	if (Array.from(text).length <= TARGET_MAX) return text;
	const parts = text.split("/").filter((part) => part !== "");
	return parts.length > 0 ? parts[parts.length - 1] : text;
}

//#endregion
//#region src/host/tool-detail/copy.ts
/** имя файла/Категория изображения: Каждое предложение содержит {target}.  */
/** Читаем файл или картинку: коротко, в стиле мемов о Стэтхеме. */
/** Читаем файл или картинку: коротко, в стиле мемов о Стэтхеме. */
/** Читаем файл или картинку: коротко, в стиле мемов о Стэтхеме. */
const FILE_COPY = [
	"Гляну {target}. Без паники.",
	"{target}. Гляну, что внутри.",
	"Открываю {target}. Спокойно."
];
/** Записать файл. */
const WRITE_COPY = [
	"Пишу {target}. Слова — дело.",
	"{target}. Запишу. Не забуду.",
	"Беру {target}. Без слов."
];
/** Изменить файл. */
const EDIT_COPY = [
	"{target}. Правим. Не ломаем.",
	"Меняю {target}. Спокойно.",
	"Правка {target}. Поехали."
];
/** Найти файлы. */
const GLOB_COPY = [
	"{target}. Где ты прячешься?",
	"Ищу {target}. Как в лесу.",
	"{target}. Найду. Не паникую."
];
/** Поиск по содержимому. */
const GREP_COPY = [
	"{target}. Где ты спрятано?",
	"Ищу {target} по сусекам.",
	"{target}. Найду — и порядок."
];
/** Показать файлы пользователю. */
const PRESENT_COPY = [
	"{target}. Смотри, что нарыл.",
	"Вот {target}. Оцени.",
	"{target}. Держи, это тебе."
];
/** Изучить навык. */
const SKILL_COPY = [
	"Учу {target}. Опыт — сила.",
	"{target}. Запомню. Сгодится.",
	"Новый приём: {target}. Норм."
];
/** Позвать субагента. */
const SUBAGENT_COPY = [
	"Зову подмогу: {target}.",
	"{target}. Помощник глянет.",
	"Поручить {target}? Легко."
];
/** Неизвестная, но безопасная команда. */
const COMMAND_FALLBACK = [
	"Запускаю {cmd}. Спокойно.",
	"{cmd}. Поехали, тихо.",
	"{cmd}. Выполняю. Коротко."
];

const COMMAND_NAME_TOO_LONG = "Команда длинновата. Выполняю.";
const TOOL_COPY = {
	read: { lines: FILE_COPY, short: "Гляну, что там" },
	read_image: { lines: FILE_COPY, short: "Гляну на картинку" },
	write: { lines: WRITE_COPY, short: "Напишу, что надо" },
	edit: { lines: EDIT_COPY, short: "Поправлю, что надо" },
	str_replace_editor: { lines: EDIT_COPY, short: "Поправлю, что надо" },
	glob: { lines: GLOB_COPY, short: "Найду, где лежит" },
	grep: { lines: GREP_COPY, short: "Поищу, где лежит" },
	present: { lines: PRESENT_COPY, short: "Покажу, что нарыл" },
	skill: { lines: SKILL_COPY, short: "Запомню новый приём" },
	subagent: { lines: SUBAGENT_COPY, short: "Зову подмогу" },
	subagent_fork: { lines: SUBAGENT_COPY, short: "Зову подмогу" },
	workflow: {
		lines: [
			"Собираю всё в кучу. Как в гараже.",
			"Порядок в работе. Без суеты.",
			"Соединяю. Двигаемся дальше.",
		],
		short: "Соберу всё в кучу"
	},
	web_search: {
		lines: [
			"Гляну в сеть: {target}.",
			"{target}. Поищу, что есть.",
			"Гляну {target} в сети.",
		],
		short: "Проверю в сети"
	},
	web_fetch: {
		lines: [
			"Открою {target}. Посмотрим.",
			"{target}. Гляну страницу.",
			"Что пишут на {target}?",
		],
		short: "Гляну страницу"
	}
};
const CD_COPY = [
	"Меняю дислокацию. Как в лесу.",
	"Иду в другой каталог. Домой.",
	"Перемещаюсь. Без паники."
];
const LS_COPY = [
	"Оглядываюсь. Кто тут?",
	"Смотрю, что здесь лежит.",
	"Осматриваюсь. Как в кино."
];
const CAT_COPY = [
	"Читаю. Слова — тоже оружие.",
	"Смотрю, что внутри написано.",
	"Читаю. Молчание — тоже ответ."
];
const MKDIR_COPY = [
	"Создаю папку. Пусть будет.",
	"Новое место для файлов.",
	"Открываю каталог. Как гараж."
];
const RM_COPY = [
	"Убираю лишнее. Ничего личного.",
	"Удаляю. Работа не волк.",
	"Чистка. Как после драки."
];
const MV_COPY = [
	"Переставляю. Как мебель.",
	"Двигаю в другое место.",
	"Меняю адрес. Без паники."
];
const CP_COPY = [
	"Копирую. Оригинал пусть живёт.",
	"Вторая копия. Опыт не пропьёшь.",
	"Дублирую. Запас — тоже сила."
];
const CURL_COPY = [
	"Стучусь в сеть. Отвечай давай.",
	"Проверяю доступ. Кто дома?",
	"Запрос ушёл. Жду ответа."
];
const CHECKOUT_COPY = [
	"Переключаю ветку. Поехали.",
	"Меняю ветку. Без суеты.",
	"Встаю на ветку. Как в стойку."
];
const GIT_COPY = [
	"Работаю с git. Спокойно.",
	"git. Как в гараже у Гая.",
	"git. Меньше слов — больше дела."
];
const GIT_STATUS_COPY = [
	"Смотрю, что натворили.",
	"Проверяю чистоту. Как совесть.",
	"Что изменилось? Покажите."
];
const GIT_DIFF_COPY = [
	"Смотрю, что изменилось.",
	"Сравниваю. Где подвох?",
	"Дифф на стол. Без паники."
];
const GIT_LOG_COPY = [
	"Листаю историю. Как книгу.",
	"Смотрю, что было раньше.",
	"История git. Кто что сказал."
];
const GIT_ADD_COPY = [
	"Добавляю в индекс. Поехали.",
	"Сохраняю изменения. Норм.",
	"git add. Меньше слов."
];
const GIT_COMMIT_COPY = [
	"Коммичу. Работа не волк.",
	"Фиксирую. Сказал — сделал.",
	"Коммит. Поступки важнее слов."
];
const GIT_PUSH_COPY = [
	"Отправляю наверх. Пусть знают.",
	"git push. Двигаемся дальше.",
	"Толкаю в облако. Без паники."
];
const GIT_PULL_COPY = [
	"Забираю свежее. Поехали.",
	"git pull. Синхронизируюсь.",
	"Тяну обновления. Норм."
];
const GIT_FETCH_COPY = [
	"Проверяю, что там наверху.",
	"git fetch. Смотрю новости.",
	"Загляну на удалёнку. Быстро."
];
const GIT_BRANCH_COPY = [
	"Смотрю ветки. Кто где?",
	"Ветки git. Как тропинки в лесу.",
	"Новая ветка. Дорога есть."
];
const GIT_MERGE_COPY = [
	"Соединяю ветки. Без драк.",
	"Мержу. Мирно, если выйдет.",
	"Собираю вместе. Как надо."
];
const GIT_REBASE_COPY = [
	"Переставляю историю. Аккуратно.",
	"Ребейз. Как перестановка мебели.",
	"Выравниваю. Спокойно."
];
const GIT_STASH_COPY = [
	"Прячу изменения. До поры.",
	"В stash. Ничего личного.",
	"Отложил. Не потерял."
];
const GIT_CLONE_COPY = [
	"Копирую репозиторий. Целиком.",
	"Клон. Забираю всё с собой.",
	"Клонирую. Без лишних слов."
];
const GIT_RESET_COPY = [
	"Откатываю. Как отменить драку.",
	"Сброс. Начинаем с чистого листа.",
	"Возвращаю как было. Мудро."
];
const GIT_TAG_COPY = [
	"Ставлю метку. Этот момент важен.",
	"Тег. Запомним эту дату.",
	"Отмечаю. Опыт — главное."
];
const COMMAND_COPY = {
	cd: CD_COPY,
	"set-location": CD_COPY,
	ls: LS_COPY,
	dir: LS_COPY,
	"get-childitem": LS_COPY,
	cat: CAT_COPY,
	"get-content": CAT_COPY,
	mkdir: MKDIR_COPY,
	"new-item": MKDIR_COPY,
	rm: RM_COPY,
	del: RM_COPY,
	"remove-item": RM_COPY,
	mv: MV_COPY,
	"move-item": MV_COPY,
	cp: CP_COPY,
	"copy-item": CP_COPY,
	curl: CURL_COPY,
	"invoke-webrequest": CURL_COPY,
	git: GIT_COPY,
	"git status": GIT_STATUS_COPY,
	"git diff": GIT_DIFF_COPY,
	"git log": GIT_LOG_COPY,
	"git add": GIT_ADD_COPY,
	"git commit": GIT_COMMIT_COPY,
	"git push": GIT_PUSH_COPY,
	"git pull": GIT_PULL_COPY,
	"git fetch": GIT_FETCH_COPY,
	"git checkout": CHECKOUT_COPY,
	"git switch": CHECKOUT_COPY,
	"git branch": GIT_BRANCH_COPY,
	"git merge": GIT_MERGE_COPY,
	"git rebase": GIT_REBASE_COPY,
	"git stash": GIT_STASH_COPY,
	"git clone": GIT_CLONE_COPY,
	"git reset": GIT_RESET_COPY,
	"git tag": GIT_TAG_COPY
};
const SILENT_TOOLS = new Set([
	"todo_write",
	"ask_user_question",
	"create_goal",
	"get_goal",
	"update_goal",
	"exit_plan_mode"
]);
const TOOL_RULES = {
	read: {
		pick: fileTarget,
		path: true
	},
	read_image: {
		pick: fileTarget,
		path: true
	},
	write: {
		pick: fileTarget,
		path: true
	},
	edit: {
		pick: fileTarget,
		path: true
	},
	str_replace_editor: {
		pick: fileTarget,
		path: true
	},
	glob: { pick: (args) => firstStr(args, ["pattern", "path"]) },
	grep: { pick: (args) => firstStr(args, ["pattern", "path"]) },
	web_fetch: { pick: urlHost },
	web_search: { pick: queryTarget },
	subagent: { pick: (args) => firstStr(args, ["description"]) },
	subagent_fork: { pick: (args) => firstStr(args, ["description"]) },
	workflow: { pick: (args) => firstStr(args, ["name", "description"]) },
	skill: { pick: (args) => firstStr(args, ["name"]) },
	present: {
		pick: filesTarget,
		path: true
	}
};

//#endregion
//#region src/host/tool-detail/detail.ts
/**
* Нажмите внешнюю клавишу, чтобы просмотреть таблицу., Распознает только свои атрибуты. 
*
* Таблицы — обычные объекты, Ключ состоит из имени инструмента и имени команды, заданных моделью.: `constructor` / `toString` / `__proto__`
* попадет в цепочку прототипов, Была найдена не копия, а функция. Такие имена не имеют особой семантики, Всегда нажимайте«Ничего ни внутри, ни снаружи Копирайтинг»Обработка. 
*/
function own(table, key) {
	return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : void 0;
}
/**
* `pwsh` Валера 41: По имени команды (При необходимости добавьте подкоманды)Таблица поиска, Не могу понять, что происходит. 
*
* Составная команда → null, Пусть внешний интерфейс вернется к копии конфигурации (Невозможно сказать, что на самом деле делается); `git log` Такие хиты«команда + Подкоманда»
* Использовать подкоманду копирайтинга, Только нажать команду (`git`, `cd`)Использовать общую копию, Ни одного попадания (`npm`, `python`, `node`…)Докопаться до сути——
* Название команды возврата к началу, По крайней мере, я знаю, к чему бегаю.. 
*/
function pwshDetail(args) {
	const command = args === null ? null : str(args.command);
	if (command === null) return null;
	if (COMPOUND_COMMAND.test(command)) return null;
	const tokens = tokenizeCommand(command);
	const nameAt = tokens.findIndex((token) => COMMAND_LIKE.test(token));
	if (nameAt < 0) return null;
	const rawCmd = tokens[nameAt];
	const lookup = rawCmd.toLowerCase();
	const subAt = tokens.findIndex((token, index) => index > nameAt && SUBCOMMAND_LIKE.test(token));
	const sub = subAt < 0 ? null : tokens[subAt].toLowerCase();
	const lines = (sub === null ? void 0 : own(COMMAND_COPY, `${lookup} ${sub}`)) ?? own(COMMAND_COPY, lookup);
	if (lines !== void 0) return clip(pickLine(lines));
	if (Array.from(rawCmd).length > TARGET_DISPLAY_MAX) return clip(COMMAND_NAME_TOO_LONG);
	return clip(fill(pickLine(COMMAND_FALLBACK), { cmd: rawCmd }));
}
function toolDetailFromEvent(event) {
	const name$1 = str(event?.data?.name);
	if (name$1 === null) return null;
	if (SILENT_TOOLS.has(name$1)) return null;
	const args = parseArgs(event?.data?.arguments);
	if (name$1 === "pwsh") return pwshDetail(args);
	const entry = own(TOOL_COPY, name$1);
	if (entry === void 0) return null;
	const rule = own(TOOL_RULES, name$1);
	const line = pickLine(entry.lines);
	if (!line.includes("{target}")) return clip(line);
	const target = args === null || rule === void 0 ? null : rule.pick(args);
	if (target === null) return null;
	const shown = compactTarget(target, rule?.path === true);
	if (Array.from(shown).length > TARGET_DISPLAY_MAX) return clip(entry.short);
	return clip(fill(line, { target: shown }));
}

//#endregion
//#region src/host/notify-events.ts
function shouldNotifySession(session) {
	const header = session?.header;
	if (!header || typeof header !== "object") return true;
	if (header.origin === "subagent") return false;
	const depth = header.delegationDepth;
	if (typeof depth === "number" && Number.isFinite(depth) && depth > 0) return false;
	return true;
}
function sessionIdOf(session) {
	const s = session;
	return String(s?.header?.id ?? s?.id ?? "unknown");
}
function withSessionId(frame, sessionId) {
	return sessionId === "unknown" ? frame : {
		...frame,
		sessionId
	};
}
function isCompletionTurnEnd(event) {
	const e = event;
	return e?.type === "turn/end" && e.data?.reason?.kind === "completed";
}
function hasBlockingActivity(activity) {
	if (!Array.isArray(activity)) return false;
	for (const item of activity) {
		const kind = item?.kind;
		if (kind === "job" || kind === "subagent") return true;
	}
	return false;
}
/** Ограничение кэша для заголовков ответов в состоянии сеанса: Чтобы покрыть Markdown Текст после блока кода, 200 После удаления ограждения в слове останутся только пробелы..  */
const MAX_REPLY_TEXT = 4e3;
function lastAssistantText(event) {
	if (event?.type !== "assistant/message") return null;
	const content = event.data?.message?.content;
	if (!Array.isArray(content)) return null;
	for (let i = content.length - 1; i >= 0; i -= 1) {
		const block = content[i];
		if (block?.type !== "text" || typeof block.text !== "string") continue;
		const text = block.text.trim();
		if (text === "") continue;
		return text.length > MAX_REPLY_TEXT ? text.slice(0, MAX_REPLY_TEXT) : text;
	}
	return null;
}
function turnEndNotifyKind(kind) {
	if (kind === "completed") return "completed";
	if (kind === "error" || kind === "max-tokens") return kind;
	return null;
}
/** ask_user_question название инструмента (и work-status.ts Гомология; Модель ожидает ответа от пользователя при запуске инструмента.).  */
const USER_QUESTION_TOOL = "ask_user_question";
function parseToolQuestions(args) {
	if (typeof args !== "string") return null;
	try {
		const parsed = JSON.parse(args);
		const questions = parsed?.questions;
		if (!Array.isArray(questions)) return null;
		return questions;
	} catch {
		return null;
	}
}
function reduceNotifyFrame(event, replyText) {
	if (!event?.type) return null;
	switch (event.type) {
		case "turn/end": {
			const reason = event.data?.reason;
			const kind = turnEndNotifyKind(reason?.kind);
			if (!kind) return null;
			return {
				type: "session/event",
				event: {
					type: "turn/end",
					data: kind === "completed" && replyText ? {
						reason,
						text: replyText
					} : { reason }
				}
			};
		}
		case "approval/asked": {
			const data = event.data ?? {};
			return {
				type: "approval/requested",
				...typeof data.toolName === "string" && data.toolName ? { toolName: data.toolName } : {},
				...typeof data.reason === "string" && data.reason ? { reason: data.reason } : {}
			};
		}
		case "tool/call": {
			if (String(event.data?.name ?? "") !== USER_QUESTION_TOOL) return null;
			const questions = parseToolQuestions(event.data?.arguments);
			if (!questions || questions.length === 0) return null;
			return {
				type: "question/requested",
				questions
			};
		}
		default: return null;
	}
}
function agentErrorFrame(error) {
	const message = typeof error === "string" ? error : error instanceof Error ? error.message : String(error ?? "");
	return {
		type: "host/agent-error",
		message
	};
}

//#endregion
//#region src/host/plugin/session-activity.ts
const ACTIVITY_GATE_DELAY_MS = 1500;
async function hasRunningWork(ctx, sessionId) {
	const waterfall = ctx.waterfall;
	if (typeof waterfall !== "function") return false;
	try {
		const activity = await waterfall.call(ctx, "workspace/session-activity", { sessionId }, () => Promise.resolve([]));
		return hasBlockingActivity(activity);
	} catch {
		return false;
	}
}

//#endregion
//#region src/host/plugin/completion-settle.ts
function createCompletionSettle(deps) {
	const delayMs = deps.delayMs ?? ACTIVITY_GATE_DELAY_MS;
	const timers = new Map();
	const generations = new Map();
	let disposed = false;
	const invalidate = (sessionId) => {
		generations.set(sessionId, (generations.get(sessionId) ?? 0) + 1);
		const timer = timers.get(sessionId);
		if (timer === void 0) return;
		clearTimeout(timer);
		timers.delete(sessionId);
	};
	/** Освободите ключ генерации сеанса после вынесения решения.: В данный момент таймера нет, В пути нет решения, Ключ остался, но протекает.  */
	const release = (sessionId, generation) => {
		if (generations.get(sessionId) === generation) generations.delete(sessionId);
	};
	const forget = (sessionId) => {
		const timer = timers.get(sessionId);
		if (timer !== void 0) {
			clearTimeout(timer);
			timers.delete(sessionId);
		}
		generations.delete(sessionId);
	};
	const schedule = (sessionId, commit) => {
		if (disposed) return;
		invalidate(sessionId);
		const generation = generations.get(sessionId) ?? 0;
		const timer = setTimeout(() => {
			timers.delete(sessionId);
			(async () => {
				try {
					if (await deps.hasRunningWork(sessionId)) {
						release(sessionId, generation);
						return;
					}
				} catch {}
				if (disposed || generations.get(sessionId) !== generation) return;
				commit();
				release(sessionId, generation);
			})();
		}, delayMs);
		timers.set(sessionId, timer);
	};
	const dispose = () => {
		disposed = true;
		for (const timer of timers.values()) clearTimeout(timer);
		timers.clear();
		generations.clear();
	};
	return {
		schedule,
		invalidate,
		forget,
		dispose
	};
}

//#endregion
//#region src/host/plugin/schedule-rounds.ts
function createScheduleRounds(isEnabled) {
	const sawUserMessage = new Set();
	const silent = new Set();
	return { observe(sessionId, event) {
		const type = event?.type;
		if (type === "turn/start") {
			sawUserMessage.delete(sessionId);
			silent.delete(sessionId);
			return false;
		}
		if (type === "user/message" && !sawUserMessage.has(sessionId)) {
			sawUserMessage.add(sessionId);
			const source = event?.data?.source;
			if (source?.kind === "schedule" && isEnabled()) silent.add(sessionId);
		}
		const active = silent.has(sessionId);
		if (type === "turn/end") {
			sawUserMessage.delete(sessionId);
			silent.delete(sessionId);
		}
		return active;
	} };
}

//#endregion
//#region src/host/plugin/session-watch.ts
/**
* Получите идентификатор вызова этого события инструмента. 
*
* `tool/call` отмечено в `data.callId`, `tool/result` в `data.message.source.callId`
*  (`ToolResultMessage.source` автор `ToolMessageSource` Гарантированно принесу). 
*
* @returns Непустой строковый идентификатор; отсутствует или имеет неверный тип `undefined`, Оставьте это на уровне учета на время. Symbol Заполнитель. 
*/
function toolCallIdOf(event) {
	const data = event?.data;
	const raw = data?.message?.source?.callId ?? data?.callId;
	return typeof raw === "string" && raw !== "" ? raw : void 0;
}
/**
* Обновление списка вызовов сеанса, Выясните, что должен показывать пузырек. 
*
* @param ledger - Таблица вызовов в ходе сеанса; Эта функция изменена на месте. 
* @param sessionId - Идентификатор сеанса. 
* @param phase - Это начало вызова или возврат результата-, и соответствующий идентификатор вызова. 
* @param lastTodo - возвращается к состоянию после очистки таблицы todo Копирайтинг. 
* @returns Пузырь копирайтинга и работаете ли вы еще. 
*/
function trackToolPhase(ledger, sessionId, phase, lastTodo) {
	if (phase.kind === "call") {
		let pending$1 = ledger.get(sessionId);
		if (!pending$1) ledger.set(sessionId, pending$1 = new Map());
		pending$1.set(phase.callId ?? Symbol(), phase.detail);
		return {
			task: phase.detail,
			keepWorking: true
		};
	}
	const pending = ledger.get(sessionId);
	const key = phase.callId ?? [...pending?.keys() ?? []].find((id) => typeof id === "symbol");
	if (key !== void 0) pending?.delete(key);
	const remaining = [...pending?.values() ?? []];
	if (pending?.size === 0) ledger.delete(sessionId);
	const active = remaining.pop();
	if (active !== void 0) return {
		task: active,
		keepWorking: true
	};
	return {
		task: lastTodo,
		keepWorking: false
	};
}
/**
* Перенесите событие инструмента в таблицу учета.. 
*
* @param ledger - Таблица вызовов в ходе сеанса; Эта функция изменена на месте. 
* @param sessionId - Идентификатор сеанса. 
* @param input - Тип события, Идентификация звонка и подробное копирование. 
* @returns Результаты учета; Возвращается, когда нет деталей для отображения и это не событие результата `undefined` (Из-за этого Bubbles не будет менять копию). 
*/
function trackToolEvent(ledger, sessionId, input) {
	if (input.detail !== null) return trackToolPhase(ledger, sessionId, {
		kind: "call",
		detail: input.detail,
		callId: input.callId
	}, input.lastTodo);
	if (input.type === "tool/result") return trackToolPhase(ledger, sessionId, {
		kind: "result",
		callId: input.callId
	}, input.lastTodo);
	return void 0;
}
function registerSessionWatch(deps) {
	const { ctx, cancelTerminalCleanup, lastTodoText, lastReplyText, notifyActivityTimers, publishWorkStatus, pushNotifyFrame, scheduleCompletionNotify, scheduleTerminalCleanup, terminalTimers, toolsInFlight, turnFlags, workStatus } = deps;
	const settle = createCompletionSettle({ hasRunningWork: (sessionId) => hasRunningWork(ctx, sessionId) });
	const workSilentRounds = createScheduleRounds(deps.isAutomationSilent);
	const notifySilentRounds = createScheduleRounds(deps.isAutomationSilent);
	/** Уже 2 turn/start, Но первое пользовательское сообщение в этом раунде еще не пришло: Я не знал, стоит ли мне писать, пока не узнал новости. thinking.  */
	const awaitingFirstUser = new Set();
	/** Сеанс завершается, но состояние завершения не должно генерироваться, Очистить записи и кэш каждого сеанса: Сохраните его, и он всегда будет занимать витрину, как старый ларек..  */
	const resetSession = (sessionId) => {
		awaitingFirstUser.delete(sessionId);
		turnFlags.delete(sessionId);
		settle.forget(sessionId);
		cancelTerminalCleanup(sessionId);
		lastTodoText.delete(sessionId);
		toolsInFlight.delete(sessionId);
		workStatus.clear(sessionId);
		publishWorkStatus();
	};
	ctx.effect(() => {
		const dispose = ctx.on("session/event", (session, event) => {
			const type = event?.type;
			if (!type) return;
			const sessionId = String(session?.header?.id ?? session?.id ?? "unknown");
			if (workSilentRounds.observe(sessionId, event)) {
				if (type === "user/message" || type === "turn/end") resetSession(sessionId);
				return;
			}
			settle.invalidate(sessionId);
			const seq = Number(event.seq ?? 0);
			if (type === "todo/write") {
				const text = currentTaskFromTodo(event);
				lastTodoText.set(sessionId, text);
				if ((toolsInFlight.get(sessionId)?.size ?? 0) > 0) return;
				if (workStatus.has(sessionId)) {
					workStatus.setTask(sessionId, text);
					publishWorkStatus();
				}
				return;
			}
			if (type === "user/message") {
				const source = event?.data?.source;
				if (source?.kind === "goal") {
					const flags = turnFlags.get(sessionId) ?? {
						goalRound: false,
						closing: null
					};
					flags.goalRound = true;
					turnFlags.set(sessionId, flags);
				}
				if (awaitingFirstUser.delete(sessionId) && workStatus.setState(sessionId, "thinking", seq)) publishWorkStatus();
				return;
			}
			if (type === "turn/start") {
				turnFlags.set(sessionId, {
					goalRound: false,
					closing: null
				});
				awaitingFirstUser.add(sessionId);
				workStatus.setTask(sessionId, null);
				lastTodoText.delete(sessionId);
				toolsInFlight.delete(sessionId);
				publishWorkStatus();
				return;
			}
			if (type === "tool/call" && String(event?.data?.name ?? "") === GOAL_UPDATE_TOOL) {
				const action = goalUpdateAction(String(event?.data?.arguments ?? ""));
				if (action) {
					const flags = turnFlags.get(sessionId) ?? {
						goalRound: false,
						closing: null
					};
					flags.closing = action;
					turnFlags.set(sessionId, flags);
				}
			}
			let next = reduceWorkStatus(event, turnFlags.get(sessionId));
			if (!next) {
				if (type === "turn/end") resetSession(sessionId);
				return;
			}
			if (type === "turn/end" && next === "success") {
				if (!shouldNotifySession(session)) {
					resetSession(sessionId);
					return;
				}
				settle.schedule(sessionId, () => {
					if (!workStatus.setState(sessionId, "success", seq)) return;
					publishWorkStatus();
					scheduleTerminalCleanup(sessionId);
				});
				return;
			}
			const detail = type === "tool/call" ? toolDetailFromEvent(event) : null;
			const outcome = trackToolEvent(toolsInFlight, sessionId, {
				type,
				callId: toolCallIdOf(event),
				detail,
				lastTodo: lastTodoText.get(sessionId) ?? null
			});
			if (outcome?.keepWorking) next = "working";
			const changed = workStatus.setState(sessionId, next, seq);
			if (outcome?.task !== void 0) workStatus.setTask(sessionId, outcome.task);
			publishWorkStatus();
			if (!changed) return;
			if (next === "success" || next === "error") scheduleTerminalCleanup(sessionId);
			else cancelTerminalCleanup(sessionId);
		});
		return () => {
			dispose();
			settle.dispose();
			for (const t of terminalTimers.values()) clearTimeout(t);
			terminalTimers.clear();
		};
	}, "dsh-pet: work-status session events");
	ctx.effect(() => {
		const sessionDispose = ctx.on(
			"session/event",
			// eslint-disable-next-line @typescript-eslint/no-explicit-any -- session/event Полезная нагрузка не имеет общедоступного типа, any Только для приема, Немедленно передано внутри функции shouldNotifySession / reduceNotifyFrame Вывод
			(session, event) => {
				if (!shouldNotifySession(session)) return;
				if (notifySilentRounds.observe(sessionIdOf(session), event)) return;
				if (event?.type === "assistant/message") {
					const text = lastAssistantText(event);
					if (text) lastReplyText.set(sessionIdOf(session), text);
				}
				if (isCompletionTurnEnd(event)) {
					scheduleCompletionNotify(sessionIdOf(session), event);
					return;
				}
				if (event?.type === "turn/end") lastReplyText.delete(sessionIdOf(session));
				const frame = reduceNotifyFrame(event);
				if (frame) pushNotifyFrame(withSessionId(frame, sessionIdOf(session)));
			}
);
		const errorDispose = ctx.on(
			"agent/error",
			// eslint-disable-next-line @typescript-eslint/no-explicit-any -- agent/error Полезная нагрузка не имеет общедоступного типа, и более ранняя версия DSH Возможно без error поле, Только 2 any , а затем нажмите дополнительную ссылку, чтобы перейти payload?.error
			(payload) => {
				pushNotifyFrame(agentErrorFrame(payload?.error));
			}
);
		return () => {
			for (const t of notifyActivityTimers.values()) clearTimeout(t);
			notifyActivityTimers.clear();
			sessionDispose();
			errorDispose();
		};
	}, "dsh-pet: notify frames");
}

//#endregion
//#region src/host/plugin/desktop/pets.ts
/** Участвует ли этот питомец в режиме рабочего стола (Electron Прозрачное окно).  */
const isDesktopVisible = (display) => display === "desktop" || display === "both";
/** Теперь прочитайте конфигурацию и рассчитайте оценку; Выбрасывается, когда его невозможно прочитать, Метод деградации определяется каждой функцией значения.  */
function readDecision(configPaths) {
	const merged = readAllConfig(configPaths);
	const pets = flattenPetList(merged);
	return {
		pets,
		desktopPets: pets.filter((pet) => isDesktopVisible(pet.display))
	};
}
function createDesktopPets(deps) {
	const { configPaths, effectivePetList, log } = deps;
	/** Есть ли сейчас настольные питомцы-; Не удалось прочитать конфигурацию.«Нет 4»Обработка——Я бы предпочел не позволить себе этого helper, Мы также не можем позволить себе пустой процесс без домашних животных..  */
	const getHasDesktopPet = () => {
		try {
			return readDecision(configPaths).desktopPets.length > 0;
		} catch {
			return false;
		}
	};
	/** Текущее значение паллетного переключателя; Чтение неудачного нажатия«Все еще хочу поддон»Обработка (Консервативно сохраняйте резидентные значки).  */
	const getTrayOn = () => {
		try {
			return readAllConfig(configPaths).main?.trayEnabled !== false;
		} catch {
			return true;
		}
	};
	/** Домашние животные, которые участвуют в окнах рабочего стола Параметры запуска (Дай helper Валера 42); Ошибка чтения возвращает пустой список.  */
	const desktopPetList = () => {
		try {
			return effectivePetList().filter((pet) => isDesktopVisible(pet.display)).map((pet) => ({
				id: String(pet.id),
				size: Number(pet.size)
			}));
		} catch {
			return [];
		}
	};
	/** Введите строку в журнал решений. (Для диагностических целей): Отображается страница настроек«Только рабочий стол»но не helper процесс, Эта строка может определить, читает ли хост web Тем не менее desktop.  */
	const logDesktopDecision = () => {
		try {
			const { pets, desktopPets } = readDecision(configPaths);
			const trayOn = readAllConfig(configPaths).main?.trayEnabled !== false;
			log.info(`[dsh-pet] Решение рабочего стола: pets=${pets.length}, Рабочий стол виден=${desktopPets.length} (${desktopPets.map((pet) => String(pet.id)).join(",") || "Нет 6"})→ hasDesktopPet=${desktopPets.length > 0} tray=${trayOn}`);
		} catch (e) {
			log.warn(`[dsh-pet] Недопустимая конфигурация питомца., Режим рабочего стола пропущен: ${e instanceof Error ? e.message : String(e)}`);
		}
	};
	logDesktopDecision();
	return {
		getHasDesktopPet,
		getTrayOn,
		desktopPetList,
		logDesktopDecision
	};
}

//#endregion
//#region src/host/plugin/desktop/bridge-response.ts
/** Введите строку для ответов в виде обычного текста.; `text` и `none` поделился.  */
const TEXT_UTF8 = "text/plain; charset=utf-8";
/** JSON Строка типа ответа.  */
const JSON_UTF8 = "application/json; charset=utf-8";
function toBridgeResponse(id, result) {
	if (result.kind === "file") return {
		id,
		status: 200,
		contentType: result.contentType,
		file: result.file
	};
	if (result.kind === "text") return {
		id,
		status: result.status,
		contentType: TEXT_UTF8,
		body: result.body
	};
	if (result.kind === "none") return {
		id,
		status: 204,
		contentType: TEXT_UTF8,
		body: ""
	};
	return {
		id,
		status: result.status,
		contentType: JSON_UTF8,
		body: JSON.stringify(result.obj)
	};
}

//#endregion
//#region src/host/plugin/desktop/site-url.ts
/** Имя события сбора записей хоста; Новая версия WebServer Принимая себя за subject Синхронное распространение.  */
const ENTRY_URL_EVENT = "webserver/entry-url";
function resolveDesktopSiteUrl(ctx, origin) {
	if (typeof ctx.connection?.authenticatedUrl === "function") return ctx.connection.authenticatedUrl(origin);
	const entries = [];
	ctx.emit(ctx.webServer, ENTRY_URL_EVENT, origin, entries);
	return entries.find((entry) => entry.open)?.url ?? origin;
}

//#endregion
//#region src/host/plugin/desktop/spawn.ts
function resolveOpenTarget(siteUrl, desktopHost) {
	if (desktopHost) return "desktop";
	return siteUrl.includes("/standalone-ai/") ? "standalone" : "web";
}
function createDesktopSpawn(deps) {
	const { ctx, getHandlePetRoute, log, reportDownload, thumbUserRoot, getHasDesktopPet, desktopPetList, getTrayOn } = deps;
	let desktopModeEverActive = false;
	let helper;
	let startRetryTimer;
	let electronEnsure;
	let disposed = false;
	let displayWarned = false;
	let noDesktopSkipped = false;
	let portWaitAttempts = 0;
	const inProcessHost = process.env.DSH_PET_IN_PROCESS === "1";
	const launchHelper = (electronPath) => {
		if (inProcessHost) return;
		if (helper || disposed) return;
		if (!getHasDesktopPet() && !(desktopModeEverActive && getTrayOn())) return;
		const port = typeof ctx.webServer?.port === "number" ? ctx.webServer.port : 0;
		if (!port || port <= 0) {
			portWaitAttempts += 1;
			if (portWaitAttempts === 1) log.info(`[dsh-pet] webServer Порт еще не готов (port=${String(port)}), Каждые 500ms Повторите попытку открытия рабочего стола. Helper`);
			else if (portWaitAttempts % 20 === 0) log.warn(`[dsh-pet] Ждал webServer порт ${portWaitAttempts * 500 / 1e3}s Еще не готово (port=${String(port)}), Рабочий стол Helper Еще не подъехал`);
			if (!startRetryTimer) {
				startRetryTimer = setTimeout(() => {
					startRetryTimer = void 0;
					launchHelper(electronPath);
				}, 500);
				startRetryTimer.unref?.();
			}
			return;
		}
		portWaitAttempts = 0;
		let origin = `http://127.0.0.1:${port}`;
		try {
			origin = ctx.webServer.getOrigin();
		} catch {}
		const siteUrl = resolveDesktopSiteUrl(ctx, origin);
		const configUrl = `${origin}${ROUTE_SEGMENT}/config`;
		helper = new HelperProcess({
			electronPath,
			env: {
				DSH_PET_CONFIG_URL: configUrl,
				DSH_PET_SITE_URL: siteUrl,
				DSH_PET_OPEN_TARGET: resolveOpenTarget(siteUrl, isDesktopHost()),
				DSH_PET_SCALE: "1",
				DSH_PET_BRIDGE: "1",
				DSH_PET_PETS: JSON.stringify(desktopPetList())
			},
			bridgeHandler: async (req) => {
				const result = await getHandlePetRoute()(req.url ?? "/", req.method ?? "GET", req.body);
				return toBridgeResponse(req.id, result);
			}
		}, log);
		try {
			helper.start();
			desktopModeEverActive = true;
			log.info(`dsh-pet desktop helper started (config: ${configUrl})`);
		} catch (e) {
			log.warn(`dsh-pet desktop helper start failed: ${e instanceof Error ? e.message : String(e)}`);
			helper = void 0;
		}
	};
	const startHelper = () => {
		if (inProcessHost) return;
		if (helper || electronEnsure || disposed) return;
		if (!getHasDesktopPet() && !(desktopModeEverActive && getTrayOn())) {
			if (!noDesktopSkipped) {
				noDesktopSkipped = true;
				log.info(`[dsh-pet] Никаких питомцев на рабочем столе (display Оба web/none)и нет необходимости держать поддоны (tray=${getTrayOn()}), Рабочий стол пропущен Helper Начало`);
			}
			return;
		}
		if (!hasGraphicalDisplay()) {
			if (!displayWarned) {
				displayWarned = true;
				log.warn("[dsh-pet] Не обнаружена среда графического отображения (DISPLAY/WAYLAND_DISPLAY все пусты), Домашние животные на рабочем столе пропущены. Домашние животные в браузере не затронуты; Чтобы включить режим рабочего стола на сервере, Пожалуйста, настройте Xvfb настройка поста DSH_PET_DESKTOP_FORCE=1. ");
			}
			return;
		}
		const found = resolveElectronPath();
		if (found) {
			launchHelper(found);
			return;
		}
		log.warn(`[dsh-pet] не найден Electron Исполняемый файл: DSH_HOME=${dshHomeDir()}, Найти путь=${defaultElectronExe()}, DSH_PET_ELECTRON_PATH=${process.env.DSH_PET_ELECTRON_PATH ?? "(не установлено)"}`);
		log.warn(`[dsh-pet] Начать загрузку Electron до ${defaultElectronExe()} ...`);
		electronEnsure = ensureElectronDownload({
			onLog: ({ text, level, done }) => reportDownload(text, level === "warn" ? "error" : done ? "success" : "working", done),
			logger: log
		}).then((path) => {
			if (path) launchHelper(path);
			else log.warn("[dsh-pet] Electron download failed; desktop pet unavailable. Set DSH_PET_ELECTRON_PATH and restart, or retry later.");
		}).finally(() => {
			electronEnsure = void 0;
		});
	};
	const stopHelper = (reason = "settings-change") => {
		if (startRetryTimer) {
			clearTimeout(startRetryTimer);
			startRetryTimer = void 0;
		}
		helper?.stop(reason);
		helper = void 0;
	};
	const stopHelperAndWait = async (reason) => {
		if (startRetryTimer) {
			clearTimeout(startRetryTimer);
			startRetryTimer = void 0;
		}
		const old = helper;
		helper = void 0;
		await old?.stopAndWait(reason);
	};
	const animSubdirFor = (ext) => ext === ".mov" ? "mov" : "webm";
	const assetRootFor = (ext) => join(PACKAGE_ROOT, "assets", animSubdirFor(ext));
	const userRootFor = (ext) => join(thumbUserRoot, animSubdirFor(ext));
	const markDisposed = () => {
		disposed = true;
	};
	return {
		startHelper,
		stopHelper,
		stopHelperAndWait,
		markDisposed,
		assetRootFor,
		userRootFor
	};
}

//#endregion
//#region src/host/plugin/desktop/sync.ts
function createDesktopSync(deps) {
	const { log, logDesktopDecision, desktopPetList, startHelper, stopHelperAndWait } = deps;
	/** Запуск в рамках одного процесса helper (Пакетные приложения): Нет дочернего процесса для перезапуска, может только позволить helper Восстановите окно самостоятельно.  */
	const inProcessHost = process.env.DSH_PET_IN_PROCESS === "1";
	let desktopSyncQueue = Promise.resolve();
	const restartDesktop = () => {
		desktopSyncQueue = desktopSyncQueue.then(async () => {
			logDesktopDecision();
			if (inProcessHost) {
				process.env.DSH_PET_PETS = JSON.stringify(desktopPetList());
				await globalThis.__dshPetRebuildUi?.();
				return;
			}
			await stopHelperAndWait("desktop-config-change");
			startHelper();
		}).catch((e) => {
			log.warn(`[dsh-pet] Перезагрузить рабочий стол Helper не удалось: ${e instanceof Error ? e.message : String(e)}`);
		});
		return desktopSyncQueue;
	};
	return { requestRestart: restartDesktop };
}

//#endregion
//#region src/host/plugin/desktop-helper.ts
function createDesktopHelper(deps) {
	const pets = createDesktopPets(deps);
	const spawn$1 = createDesktopSpawn({
		...deps,
		...pets
	});
	const sync = createDesktopSync({
		...deps,
		...pets,
		...spawn$1
	});
	return {
		startHelper: spawn$1.startHelper,
		stopHelper: spawn$1.stopHelper,
		stopHelperAndWait: spawn$1.stopHelperAndWait,
		requestRestart: sync.requestRestart,
		assetRootFor: spawn$1.assetRootFor,
		userRootFor: spawn$1.userRootFor,
		markDisposed: spawn$1.markDisposed
	};
}

//#endregion
//#region src/host/plugin/balance-poll.ts
function createBalancePoll(deps) {
	const { ctx, configPaths, getActivePetId, log, state, standaloneAiBalance } = deps;
	/** Активный в данный момент список питомцев: Готовая конфигурация продукта сведена к минимуму (Комбайнер гарантирован id Валера 29, Поле заполнено), Команды, доступные в режиме рабочего стола.  */
	const effectivePetList = () => flattenPetList(readAllConfig(configPaths));
	/** Цикл обновления баланса (секунд): Готовый продукт main запись 2 eventsRefreshSec.balance (Комбинатор заполнен по умолчанию; Незаконное сокрытие 1800) */
	const balancePeriodSec = (cfg) => {
		const ers = cfg.main?.eventsRefreshSec;
		return clampPeriodSec(ers?.balance, 1800);
	};
	/** Поставщик услуг баланса, указанный в конфигурации; пустая строка = Следовать за текущим провайдером бесед (также является значением, если это поле не настроено.). 
	*  Нажмите ту же кнопку, если конфигурация не может быть считана.«Следовать 2»Обработка: Сам баланс не должен сообщаться из-за невозможности прочитать конфигурацию fetch-error.  */
	const configuredBalanceProvider = () => {
		try {
			const value = readAllConfig(configPaths).main?.balanceProvider;
			return typeof value === "string" ? value.trim() : "";
		} catch {
			return "";
		}
	};
	/** Цикл мыслей (секунд): Запись, которой принадлежит этот питомец eventsRefreshSec.whisper (Комбинатор заполнен по умолчанию; Незаконное сокрытие 300). 
	*  Получение проанализированной конфигурации записи: Единственная причина — периодическое планирование., это petId из того же cfg Сплющенный.  */
	const whisperPeriodSec = (conf) => {
		const ers = conf.eventsRefreshSec;
		return clampPeriodSec(ers?.whisper, 300);
	};
	/**
	* Идентификация вызывающего абонента, требуемая службой учетных записей (`AccountClientMetadata`): Влияет только на идентификацию источника запроса и копию локализации на стороне сервера., 
	* Не участвует в балансовой стоимости и валюте. version прочитал сам package.json (Невозможно прочитать резервную версию '0.0.0'); locale Исправлено zh-CN. 
	*/
	const accountClientMetadata = () => {
		let version = "0.0.0";
		try {
			const raw = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"));
			if (typeof raw.version === "string" && raw.version.length > 0) version = raw.version;
		} catch {}
		return {
			version,
			locale: "zh-CN",
			timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60
		};
	};
	/**
	* Обновить баланс и записать статус опроса: host Единственный пункт запроса баланса на, Оба конца от /state Прочитал тот же результат. 
	* Неисправность также записывается в статус (reason Различать unsupported / credential-missing / fetch-error): Баланс недоступен, его необходимо извлечь.
	* Текстовое описание, Не могу молчать; Неожиданное исключение также завершено fetch-error. 
	*
	* @param manual - Запускает ли это обновление пользователь (/balance команда, Рабочий стол«Посмотреть баланс»Меню); Метки записываются с данными
	*   листья, На основании этого внешний интерфейс определяет, должно ли отображаться текстовое описание, когда баланс недоступен. (Периодическое обновление происходит только один раз при изменении причины.). 
	* @param petId - Это обновление«Кому показать» (Тот, по которому щелкнули в контекстном меню). По умолчанию 3 = Указание авторства не указано., 
	*   Все питомцы с балансами отображаются как обычно; Периодическое обновление и /balance Все заказы идут таким образом. 
	* @param providerOverride - На этот раз переключитесь на этого поставщика услуг (Щелкните правой кнопкой мыши«Список запросов»Тот, который я заказал): Только на этот раз, 
	*   Не писать конфигурацию, Не влияет на последующие периодические обновления.; По-прежнему настроена строка по умолчанию или пустая строка. → Следовать за текущим провайдером бесед. 
	*/
	const refreshBalance = async (manual = false, petId, providerOverride) => {
		if (VALERA_ARCHIVE_DISABLED.balance) return;
		log.info(`[dsh-pet] Начало обновления баланса (${manual ? "Руководство" : "цикл"}${petId === void 0 ? "" : " pet=" + petId})`);
		const mark = (v) => ({
			...v,
			...manual ? { manual: true } : {},
			...petId === void 0 ? {} : { petId }
		});
		try {
			const standalone = standaloneAiBalance();
			const follow = standalone?.provider || ctx.agentDefaultModel.currentSelection().provider;
			const picked = (providerOverride ?? "").trim();
			const provider = picked !== "" ? picked : configuredBalanceProvider() || follow;
			const auth = provider === follow ? standalone : standaloneAiBalance(provider);
			const result = await queryBalance(
				provider,
				async (ref) => {
					if (auth?.apiKey) return auth.apiKey;
					const rc = await ctx.credentials.resolve(credentialRef(ref));
					return rc?.value;
				},
				// `deepseek-account` (Бесплатная квота / Вход на платформу)Нет 4 API Key: Его полномочия DSH Службы учетных записей Записи об авторизации, хранящиеся
				// Валера 43, может быть только getBalance Запрос 2. Обслуживание учетной записи не является обязательным. (мягкая выборка, Не включено inject)
				// ——Его нет, если не установлен плагин учетной записи., На данный момент маршрут сообщает credential-missing вместо краха. 
				async () => {
					const account = ctx.get("deepseekAccount", false);
					if (!account) return void 0;
					return account.getBalance(accountClientMetadata());
				}
);
			state.writeSection("balance", mark(result));
			if (result.ok) log.info(`[dsh-pet] Баланс успешно обновлен provider=${result.provider} (${result.shape})`);
			else log.warn(`[dsh-pet] Не удалось обновить баланс provider=${result.provider} reason=${result.reason}` + (result.message ? " " + result.message : ""));
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			state.writeSection("balance", mark({
				ok: false,
				provider: "unknown",
				reason: "fetch-error",
				message
			}));
			log.warn("[dsh-pet] Исключение при обновлении баланса: " + message);
		}
	};
	/** Текущий фаворит интерактивного стола id: /pet выбран и все еще существует → Домашнее животное; Не выбрано/истек → Первый питомец в допустимом списке питомцев. (В процессе, Перезагрузитесь по умолчанию.) */
	const resolveActivePetId = () => {
		try {
			const eff = effectivePetList();
			if (eff.length === 0) return "";
			if (getActivePetId() && eff.some((p) => String(p.id) === getActivePetId())) return getActivePetId();
			return String(eff[0].id);
		} catch {
			return getActivePetId();
		}
	};
	/** Отображаемое имя питомца (name, Отсутствует резервный вариант id)——Для командного копирайтинга */
	const petDisplayName = (pet) => {
		const n = String(pet.name ?? "").trim();
		return n || String(pet.id ?? "");
	};
	return {
		effectivePetList,
		balancePeriodSec,
		whisperPeriodSec,
		refreshBalance,
		resolveActivePetId,
		petDisplayName
	};
}

//#endregion
//#region src/host/chat-action.ts
function chatActionNames(animations) {
	const a = animations && typeof animations === "object" ? animations : {};
	if (!Array.isArray(a.categories)) return [];
	const out = [];
	for (const category of a.categories) {
		if (!category || typeof category !== "object") continue;
		const actions = category.actions;
		if (!Array.isArray(actions)) continue;
		for (const name$1 of actions) {
			if (typeof name$1 !== "string" || name$1 === "") continue;
			if (!out.includes(name$1)) out.push(name$1);
		}
	}
	return out;
}
function actionInstruction(names) {
	return "\n\n[Действие] В конце ответа вы можете при желании выполнить действие, чтобы показать пользователю, Выберите из следующего списка тот, который лучше всего соответствует текущему контексту.: \n" + names.map((name$1) => "- " + name$1).join("\n") + "\nЕсли выбрано, напишите его на новой строке в конце ответа. [Действие:имя 2] (Имя скопировано точно); Вообще не пишите этот тег, если он не подходит.. ";
}
function extractChatAction(text, names) {
	const tag = /\[Действие[:: ]\s*([^\]\n]+?)\s*\]/g;
	let action;
	let tagged = false;
	const cleaned = text.replace(tag, (_tag, raw) => {
		tagged = true;
		const name$1 = raw.trim();
		if (action === void 0 && names.includes(name$1)) action = name$1;
		return "";
	});
	if (!tagged) return { text };
	const body = cleaned.replace(/[ \t]+$/gm, "").replace(/\n{2,}/g, "\n").trim();
	return action === void 0 ? { text: body } : {
		text: body,
		action
	};
}

//#endregion
//#region src/host/llm-call.ts
const PET_CALL_IDENTITY = "dsh-pet";
const PET_WHISPER_PURPOSE = "pet-whisper";
const PET_CHAT_PURPOSE = "pet-chat";
function noTextReason(finish) {
	const { kind, failure } = finish ?? {};
	if (kind === "aborted") return "Генерация отменена";
	if (kind === "max-tokens") return "Выход достигает верхнего предела, Текст не создан";
	if (kind !== "error") return "Модель не вернула текст";
	const { message, code } = failure ?? {};
	if (typeof message === "string" && message.trim() !== "") return message;
	if (typeof code === "string" && code.trim() !== "") return code;
	return "Причина ошибки не указана";
}

//#endregion
//#region src/host/llm-reasoning.ts
async function supportsReasoningOff(ctx, provider, model) {
	const llm = ctx.llm;
	if (!llm || typeof llm.resolveModelInfo !== "function") return false;
	try {
		const info = await llm.resolveModelInfo(provider, model);
		return info?.reasoning?.efforts?.some((e) => e.id === "off") ?? false;
	} catch {
		return false;
	}
}

//#endregion
//#region src/host/model-selection.ts
function configuredModel(conf, key) {
	const raw = conf?.[key];
	if (!raw || typeof raw !== "object") return void 0;
	const m = raw;
	if (typeof m.provider !== "string" || typeof m.model !== "string") return void 0;
	const provider = m.provider.trim();
	const model = m.model.trim();
	return provider && model ? {
		provider,
		model
	} : void 0;
}
function currentModel(ctx) {
	try {
		const sel = ctx.agentDefaultModel?.currentSelection();
		return sel?.provider && sel?.model ? {
			provider: sel.provider,
			model: sel.model
		} : void 0;
	} catch {
		return void 0;
	}
}
function modelCandidates(ctx, preferred) {
	const out = [];
	const push = (m) => {
		if (!m) return;
		if (out.some((x) => x.provider === m.provider && x.model === m.model)) return;
		out.push(m);
	};
	push(preferred);
	push(currentModel(ctx));
	return out;
}
function modelLabel(m) {
	return m.provider + "/" + m.model;
}

//#endregion
//#region src/host/time-context/constants.ts
/**
* Таблица разделения периодов: [Час начала, период], Сортировать по часу начала от позднего к раннему——При сопоставлении брать первый файл, время которого не превышает текущий час.. 
* Калибр, включая час начала (0–23 Полное покрытие, Никакого перекрытия): Раннее утро 0–4, Раннее утро 2 5–6, утро 7–8, утро 2 9–10, полдень 11–12, 
* День 13–16, Вечер 17–18, Вечер 2 19–22, Поздно вечером 23. 
*/
const SLOTS = [
	[23, "Поздно вечером"],
	[19, "Вечер 2"],
	[17, "Вечер"],
	[13, "День"],
	[11, "полдень"],
	[9, "утро 2"],
	[7, "утро"],
	[5, "Раннее утро 2"],
	[0, "Раннее утро"]
];
const WEEKDAYS = [
	"Воскресенье",
	"Понедельник",
	"Вторник",
	"Среда",
	"Четверг",
	"Пятница",
	"Суббота"
];
const DAY_MS$1 = 864e5;
const DEFAULT_AHEAD = 3;
const DEFAULT_SPAN = 1;
const DEFAULT_AFTER = 3;
const SEASON_AHEAD = 3;
const SEASON_ENDING_AHEAD = 3;
const SEASON_AFTER = 3;
function pad2(n) {
	return String(n).padStart(2, "0");
}
function timeSlotOf(hour) {
	for (const [start, slot] of SLOTS) if (hour >= start) return slot;
	return "Раннее утро";
}
function dayKindOf(day) {
	return day === 0 || day === 6 ? "выходные" : "рабочих дней";
}

//#endregion
//#region src/host/time-context/entries.ts
/**
* Заказ = Приоритет 2 (Первым говорит тот, кто впереди). Только одно предложение в день, Таким образом, в один и тот же день приходится несколько праздников/При освещении праздников, Кто в массиве
* Кто первый придет, тот скажет; Если вы хотите изменить приоритет, переместите эти строки, Не нужно использовать логику. Несколько жестких ограничений: Только те разделы, о которых стоит поговорить в этот день, ранжируются перед теми, которые находятся рядом с вами.
* и убери послевкусие; Канун Нового года, Фестиваль фонарей должен предшествовать Весеннему фестивалю.; Зимние и летние каникулы уступают традиционным фестивалям, Перед юбилеем——Праздники до сих пор отмечают
* Фестивальная беседа, 7/1 Этот тип дня, который сталкивается с юбилеями, остается до летних каникул.. `ahead / span / after` По умолчанию 3 3 / 1 / 3. 
*/
const PRIORITY = [
	{
		kind: "solar",
		key: "2-14",
		name: "День святого Валентина",
		after: 0
	},
	{
		kind: "solar",
		key: "12-31",
		name: "Канун Нового года 2",
		after: 0
	},
	{
		kind: "solar",
		key: "4-1",
		name: "Первоапрельский день",
		after: 0
	},
	{
		kind: "solar",
		key: "5-4",
		name: "День молодежи",
		ahead: 0,
		after: 0
	},
	{
		kind: "lunarEve",
		name: "Канун Нового года",
		ahead: 1,
		after: 0
	},
	{
		kind: "lunar",
		key: "1-15",
		name: "Фестиваль фонарей"
	},
	{
		kind: "lunar",
		key: "1-1",
		name: "Весенний фестиваль",
		spoken: "Новый год",
		span: 15
	},
	{
		kind: "lunar",
		key: "8-15",
		name: "Праздник середины осени",
		span: 3,
		after: 2
	},
	{
		kind: "solar",
		key: "10-1",
		name: "Национальный день",
		span: 7
	},
	{
		kind: "solar",
		key: "1-1",
		name: "Новый год 2",
		spoken: "Первый день нового года",
		span: 3
	},
	{
		kind: "lunar",
		key: "5-5",
		name: "Фестиваль лодок-драконов",
		span: 3
	},
	{
		kind: "solar",
		key: "4-4",
		name: "Фестиваль Цинмин",
		span: 3,
		ahead: 1
	},
	{
		kind: "solar",
		key: "5-1",
		name: "День труда",
		span: 3
	},
	{
		kind: "solar",
		key: "6-1",
		name: "День защиты детей"
	},
	{
		kind: "lunar",
		key: "7-7",
		name: "Китайский День святого Валентина"
	},
	{
		kind: "lunar",
		key: "7-15",
		name: "Фестиваль голодных призраков"
	},
	{
		kind: "lunar",
		key: "2-2",
		name: "Дракон поднимает голову"
	},
	{
		kind: "lunar",
		key: "9-9",
		name: "Фестиваль двойной девятки"
	},
	{
		kind: "lunar",
		key: "12-8",
		name: "Фестиваль Лаба"
	},
	{
		kind: "lunar",
		key: "12-23",
		name: "Сяонянь"
	},
	{
		kind: "season",
		from: "1-20",
		to: "2-18",
		name: "Зимние каникулы"
	},
	{
		kind: "season",
		from: "7-1",
		to: "8-29",
		name: "Летние каникулы"
	},
	{
		kind: "solar",
		key: "3-8",
		name: "Женский день"
	},
	{
		kind: "solar",
		key: "9-10",
		name: "День учителя"
	},
	{
		kind: "solar",
		key: "7-1",
		name: "День основания партии"
	},
	{
		kind: "solar",
		key: "8-1",
		name: "День Армии"
	},
	{
		kind: "solar",
		key: "10-31",
		name: "Хэллоуин"
	},
	{
		kind: "solar",
		key: "12-24",
		name: "Сочельник",
		after: 0
	},
	{
		kind: "solar",
		key: "12-25",
		name: "Рождество"
	}
];
const SOLAR_INDEX = new Map();
const LUNAR_INDEX = new Map();
const SEASON_ENTRIES = [];
let LUNAR_EVE;
PRIORITY.forEach((entry, priority) => {
	if (entry.kind === "solar") SOLAR_INDEX.set(entry.key, {
		entry,
		priority
	});
	else if (entry.kind === "lunar") LUNAR_INDEX.set(entry.key, {
		entry,
		priority
	});
	else if (entry.kind === "lunarEve") LUNAR_EVE = {
		entry,
		priority
	};
	else SEASON_ENTRIES.push({
		entry,
		priority,
		from: entry.from,
		to: entry.to
	});
});
/** Самые длинные разминочные дни и расстояние ретроспективного анализа в записи (Длинный отпуск 15 дней + Послевкусие 3 дней), Соответствующим образом определите окно сканирования.  */
const HOLIDAY_ENTRIES = PRIORITY.filter((e) => e.kind !== "season");
const MAX_AHEAD = Math.max(...HOLIDAY_ENTRIES.map((e) => e.ahead ?? DEFAULT_AHEAD));
const MAX_LOOKBACK = Math.max(...HOLIDAY_ENTRIES.map((e) => (e.span ?? DEFAULT_SPAN) - 1 + (e.after ?? DEFAULT_AFTER)));

//#endregion
//#region src/host/time-context/lunar.ts
/** ICU Программа форматирования китайского лунного календаря; null = Эта среда была определена как недоступная (Не повторять попытку, Ошибок не возникло).  */
let lunarFormatter;
/**
* возьми ICU Форматёр лунного календаря. Intl не будет выдавать ошибку при отсутствии календаря, Вместо этого он молча возвращается к григорианскому календарю.——Тогда каждый месяц будет рассматриваться как лунный календарь.
* Тот же месяц и тот же день, Так что используйте resolvedOptions().calendar Убедитесь, что он действительно анализирует 'chinese', В противном случае он будет считаться недоступным.. 
*/
function getLunarFormatter() {
	if (lunarFormatter === null) return void 0;
	if (!lunarFormatter) {
		const fmt = new Intl.DateTimeFormat("en-u-ca-chinese", {
			month: "numeric",
			day: "numeric",
			year: "numeric"
		});
		lunarFormatter = fmt.resolvedOptions().calendar === "chinese" ? fmt : null;
	}
	return lunarFormatter ?? void 0;
}
function dayOfYear(date) {
	return (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(date.getFullYear(), 0, 1)) / DAY_MS$1;
}
function dayOfYearOf(year, monthDay) {
	const [month, day] = monthDay.split("-").map(Number);
	return (Date.UTC(year, (month ?? 1) - 1, day ?? 1) - Date.UTC(year, 0, 1)) / DAY_MS$1;
}
/**
* Дата по григорианскому календарю → Лунный месяц и день. 
*
* Известные границы точности (оценено и принято): Шуо всегда рядом UTC+8 полночь ICU поставит первый день лунного календаря на неправильный день——2025–2060 Валера
* 445 Неверное начало месяца 2 Валера 7, Они все на первом месяце (2027-02-06 с полуночи 8 минут, 2030-02-03 с полуночи 5 минут), проявляется так
* За последние два года между Фестивалем Весны и Фестивалем фонарей разница в один день.; 2027 Один случай сверен с официальной сравнительной таблицей Гонконгской обсерватории.. Чтобы быть абсолютно точным, просто замените эту реализацию функции
*  (Изменить базу данных или добавить таблицу исправлений), Ни одну строку нисходящей логики трогать не нужно.. 
* @returns Лунный месяц/день (Високосный месяц month отрицательно); Среда не поддерживает лунный календарь, Невозможно узнать месяц и день., Или лунный год не совпадает с годом по григорианскому календарю
*    (Самосогласованная проверка: Лунный год может быть только текущим или предыдущим годом., блок ICU Вернуть григорианский календарь на лунный при вырождении)→ undefined. 
*/
function lunarPartsOf(date) {
	const fmt = getLunarFormatter();
	if (!fmt) return void 0;
	const parts = fmt.formatToParts(date);
	const pick = (type) => parts.find((p) => p.type === type)?.value;
	const rawMonth = pick("month");
	const rawDay = pick("day");
	const rawYear = pick("relatedYear") ?? pick("year");
	if (!rawMonth || !rawDay || !rawYear) return void 0;
	const month = Number.parseInt(rawMonth, 10);
	const day = Number.parseInt(rawDay, 10);
	const year = Number.parseInt(rawYear, 10);
	if (!Number.isFinite(month) || !Number.isFinite(day) || !Number.isFinite(year)) return void 0;
	const gregorianYear = date.getFullYear();
	if (year !== gregorianYear && year !== gregorianYear - 1) return void 0;
	return {
		month: /bis/i.test(rawMonth) ? -month : month,
		day
	};
}
/** Является ли этот день кануном Нового года- (Последний день двенадцатого лунного месяца: Следующий день — первый день первого лунного месяца., Двадцать девять/Любой, кому за тридцать, может это узнать).  */
function isLunarEve(date) {
	const today = lunarPartsOf(date);
	if (!today || today.month !== 12) return false;
	const next = lunarPartsOf(new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1));
	return Boolean(next && next.month === 1 && next.day === 1);
}
function entriesAt(date) {
	const out = [];
	const solar = SOLAR_INDEX.get(date.getMonth() + 1 + "-" + date.getDate());
	if (solar) out.push(solar);
	const lunar = lunarPartsOf(date);
	if (lunar && lunar.month > 0) {
		const hit = LUNAR_INDEX.get(lunar.month + "-" + lunar.day);
		if (hit) out.push(hit);
	}
	if (LUNAR_EVE && isLunarEve(date)) out.push(LUNAR_EVE);
	return out;
}

//#endregion
//#region src/host/time-context/context.ts
/**
* Фаза → Формулировка пункта. 
* @param entry - Праздничные записи; `name`/`spoken`/`span` Определите формулировку и окно по умолчанию. 
* @param delta - Количество дней относительно даты начала праздника: > 0 = Ещё так много дней; 0 = День начала; < 0 = Уже во время фестиваля или после него. 
*/
function phraseOf(entry, delta) {
	const span = entry.span ?? DEFAULT_SPAN;
	if (delta > 0) return delta === 1 ? "Завтра" + entry.name : "Почти закончилось" + entry.name + "Валера 44";
	if (delta === 0) return "Сегодня" + (entry.spoken ?? entry.name);
	const daysIn = -delta;
	if (daysIn < span) return span - daysIn === 1 ? entry.name + "Это последний день отпуска" : "Все еще там" + entry.name + "Во время праздников";
	const rest = daysIn - span;
	return rest <= 1 ? entry.name + "Только что закончил" : entry.name + "Всё закончилось так быстро";
}
/**
* запись → Предложение-кандидат (Возвращается, если он находится за пределами своего окна. undefined). 
* @param ranked - Отсортированные записи; `priority` Первым идет кандидат с наибольшим количеством баллов.. 
* @param delta - Количество дней относительно даты начала праздника. 
*/
function candidateOf(ranked, delta) {
	const { entry, priority } = ranked;
	const ahead = entry.ahead ?? DEFAULT_AHEAD;
	const span = entry.span ?? DEFAULT_SPAN;
	const after = entry.after ?? DEFAULT_AFTER;
	const daysIn = -delta;
	if (delta > 0) {
		if (delta > ahead) return void 0;
	} else if (delta < 0) {
		if (daysIn >= span + after) return void 0;
	}
	return {
		clause: phraseOf(entry, delta),
		priority
	};
}
/** Интервал праздников → Предложение-кандидат (Возврат без окна undefined).  */
function seasonCandidateOf(date) {
	const year = date.getFullYear();
	const today = dayOfYear(date);
	for (const ranked of SEASON_ENTRIES) {
		const { entry, priority, from: fromMd, to: toMd } = ranked;
		const name$1 = entry.name;
		const from = dayOfYearOf(year, fromMd);
		const to = dayOfYearOf(year, toMd);
		if (today < from) {
			const ahead = from - today;
			if (ahead > SEASON_AHEAD) continue;
			return {
				clause: ahead === 1 ? "Выпустите завтра" + name$1 + "Валера 44" : "Скоро будет выпущено" + name$1 + "Валера 44",
				priority
			};
		}
		if (today <= to) {
			if (today === from) return {
				clause: name$1 + "началось",
				priority
			};
			if (to - today < SEASON_ENDING_AHEAD) return {
				clause: name$1 + "Всё почти закончилось",
				priority
			};
			return {
				clause: "Играю" + name$1,
				priority
			};
		}
		const rest = today - to - 1;
		if (rest >= SEASON_AFTER) continue;
		return {
			clause: rest <= 1 ? name$1 + "Только что закончилось" : name$1 + "Всё закончилось так быстро",
			priority
		};
	}
	return void 0;
}
/**
* Статья о фестивале: Перечислите каждую запись попадания в окне сканирования., Рассчитайте соответствующие фазы и формулировки, Выберите наименьший приоритет (Самый передний в массиве Один из)Валера 45. 
* @returns Если«Сегодня первый день Лунного Нового года.»«Скоро наступит Национальный день»«Все еще во время праздника Весны.»«на летних каникулах»; Когда нет праздника ''. 
*/
function holidayClauseOf(date) {
	let best;
	const keep = (candidate) => {
		if (candidate && (!best || candidate.priority < best.priority)) best = candidate;
	};
	for (let delta = -MAX_LOOKBACK; delta <= MAX_AHEAD; delta++) {
		const day = new Date(date.getFullYear(), date.getMonth(), date.getDate() + delta);
		for (const ranked of entriesAt(day)) keep(candidateOf(ranked, delta));
	}
	keep(seasonCandidateOf(date));
	return best ? best.clause : "";
}
function festivalOf(date) {
	return Number.isNaN(date.getTime()) ? "" : holidayClauseOf(date);
}
/** Преобразование чисел в разговорный язык: Целое число без десятичной точки, Оставьте одну цифру для нецелых чисел.  */
function numText(value) {
	return Number.isInteger(value) ? String(value) : value.toFixed(1);
}
/**
* Место фразы: Провинция + Город 2. 
*
* Когда провинции и города включают друг друга, остается только один (“Пекин / Пекин 2”не следует записывать как“Пекин, Пекин”), Заполните пробелы между латинскими названиями мест.. 
* Сборка остается на уровне слова подсказки.: Хост 3 /environment Укажите только две части исходных данных. 
*
* @param region - Провинция / Состояние; Пустая строка или значение по умолчанию означает, что такого раздела нет.. 
* @param city - Город 2; Пустая строка или значение по умолчанию означает неизвестное местоположение.. 
* @returns Место для отображения; Когда город неизвестен undefined. 
*/
function placeTextOf(region, city) {
	if (city === void 0 || city === "") return void 0;
	if (region === void 0 || region === "" || region === city) return city;
	if (region.includes(city)) return region;
	if (city.includes(region)) return city;
	return /[\u4e00-\u9fa5]$/u.test(region) ? region + city : region + " " + city;
}
/** Положение о погоде: Произнесите произнесенное слово, когда у вас есть данные, указывается, когда нет“Не редактируйте это объяснение”Валера 46.  */
function weatherClauseOf(weather) {
	if (weather === void 0) return "Погода за окном в этот раз не найдена, Когда владелец спросил, он сказал, что не знает., Не редактируйте это объяснение";
	return "Снаружи" + weather.summary + ", Температура 2 " + numText(weather.temperatureC) + "°C, Соматосенсорная " + numText(weather.apparentC) + "°C, Влажность " + numText(weather.humidityPercent) + "%, Скорость ветра " + numText(weather.windKph) + " km/h";
}
function timeContextOf(date, env) {
	if (Number.isNaN(date.getTime())) return "";
	const day = date.getDay();
	const hour = date.getHours();
	const holiday = holidayClauseOf(date);
	const placeName = placeTextOf(env?.region, env?.city);
	const place = placeName === void 0 ? "" : "Вы здесь" + placeName + " (Грубая оценка на основе сети, Не обязательно точно), ";
	const weather = env === void 0 ? "" : ", " + weatherClauseOf(env.weather);
	return "[присутствует]" + place + "Сейчас" + date.getFullYear() + "лет" + (date.getMonth() + 1) + "месяц" + date.getDate() + "день" + (WEEKDAYS[day] ?? "неделя?") + " " + pad2(hour) + ":" + pad2(date.getMinutes()) + ", " + timeSlotOf(hour) + ", " + dayKindOf(day) + (holiday ? ", " + holiday : "") + weather + ". Это всего лишь фон, Не нужно специально указывать время, Не упоминайте фестивали в каждом предложении" + (env === void 0 ? "" : "или погода") + "——Большую часть времени просто говорите нормально., Просто скажите это мимоходом, когда это действительно уместно.. ";
}
function historyStampOf(ts, now) {
	const at = new Date(ts);
	if (Number.isNaN(at.getTime()) || Number.isNaN(now.getTime())) return "";
	const date = (at.getFullYear() === now.getFullYear() ? "" : at.getFullYear() + "лет") + (at.getMonth() + 1) + "месяц" + at.getDate() + "день";
	return date + " " + pad2(at.getHours()) + ":" + pad2(at.getMinutes());
}

//#endregion
//#region src/host/chat.ts
const CHAT_TIMEOUT_MS = 6e4;
/** Пороговое значение префикса времени исторических сообщений Непрерывные разговоры в течение (ms): 30 минут не добавляются, Не добавляйте больше слов в каждом предложении. token.  */
const HISTORY_STAMP_GAP_MS = 30 * 60 * 1e3;
/**
* user Текст исторического послания: При превышении порога, которому предшествует `[10месяц31день 22:53]`. 
*
* только дай user Бит: тот же раунд user / assistant разделяют то же самое ts, Достаточно одной отметки; отмечено в 2 assistant Последний раз, 
* Модель скопирует эту строку как собственный образец речи. (На самом деле были ответы на `[11:54]` Начало 2). 
* Непрерывные разговоры в пределах порога не имеют префикса——В противном случае обычный чат будет содержать временную метку для каждого предложения.. 
*
* @param message - Исторические новости (С ts). 
* @param nowMs - Время этого поколения (миллисекунды), Весь пакет истории имеет один общий, Не снимайте часы по одному и не допускайте несоответствия времени в одном пакете.. 
* @returns Возвращается, когда требуется префикс. `[время:баллов] Исходный текст`, В противном случае верните как есть `content`. 
*/
function userHistoryTextOf(message, nowMs) {
	if (!Number.isFinite(message.ts)) return message.content;
	if (!(nowMs - message.ts > HISTORY_STAMP_GAP_MS)) return message.content;
	const stamp = historyStampOf(message.ts, new Date(nowMs));
	return stamp === "" ? message.content : "[" + stamp + "] " + message.content;
}
/**
* Картинки добавлены в историю / Тег действия (`[Действие:имя 2]` и `[Рисунок:имя 2]`, Каждый на своей строке, Фиксированный порядок). 
*
* В памяти хранится только имя, Перед размещением маркировка в тексте была удалена.; Без обратного заполнения модель не может увидеть, какие изображения ей сопоставлены в предыдущих раундах., 
* Какие действия вы совершили-, Пользователь сказал“Изменить еще один”он даже не знал, что заменяет, Будет постоянно выбирать одну и ту же карту или неправильно отвечать на вопросы.. 
* Только обратная засыпка Ссылка на вложение assistant: user по-прежнему не включает (Старые изображения не будут повторно отправляться модели.). 
* имя может быть пустой строкой (Файлы памяти, измененные вручную)——Пустые значения не заполняются обратно, История в виде обычного текста остается неизменной дословно.. 
*
* @param message - Исторические новости. 
* @returns Возврат, когда требуется обратное заполнение `\n[Действие:…]\n[Рисунок:…]`, В противном случае пустая строка. 
*/
function historyMarkersOf(message) {
	if (message.role !== "assistant") return "";
	const lines = [];
	if (typeof message.action === "string" && message.action !== "") lines.push("[Действие:" + message.action + "]");
	if (typeof message.meme === "string" && message.meme !== "") lines.push("[Рисунок:" + message.meme + "]");
	return lines.length === 0 ? "" : "\n" + lines.join("\n");
}
/** Инструкции по сопоставлению изображений: прилагается user После текста (Рядом с позицией ответа, Модель легче придерживаться). 
*  Позвольте модели выбирать вместо случайного рисования: Диалог имеет реальный контекст (Пользовательский ввод + История), Выбирайте таланты в соответствии с контекстом.  */
function imageInstruction(pool) {
	return "\n\n[С картинками] В конце ответа вы можете прикрепить смайлик, чтобы пользователь мог его увидеть., Выберите из следующего списка тот, который лучше всего соответствует текущему контексту.: \n" + memeCatalog(pool) + "\nЕсли выбрано, напишите его на новой строке в конце ответа. [Рисунок:имя 2] (Имя скопировано точно); Вообще не пишите этот тег, если он не подходит.. ";
}
async function generateChat(input) {
	const { ctx, system, history, userText, preferred, image } = input;
	const pool = [...input.pool ?? []];
	const actions = [...input.actions ?? []];
	const candidates = modelCandidates(ctx, preferred);
	if (candidates.length === 0) return {
		ok: false,
		reason: "provider-missing",
		message: "Для текущего разговора не настроена модель"
	};
	const llm = ctx.llm;
	if (!llm || typeof llm.stream !== "function") return {
		ok: false,
		reason: "generate-error",
		message: "LLM Служба недоступна"
	};
	let last = {
		ok: false,
		reason: "generate-error",
		message: noTextReason(void 0)
	};
	for (const [i, sel] of candidates.entries()) {
		const result = await generateWith$1(ctx, {
			llm,
			sel,
			system,
			history,
			userText,
			pool,
			actions,
			image
		});
		if (result.ok) return result;
		last = result;
		if (i + 1 < candidates.length) defaultLog("warn", `dsh-pet: Для целей диалога ${modelLabel(sel)} Не удалось создать (${result.message ?? result.reason}), вернуться к ${modelLabel(candidates[i + 1])}`);
	}
	return last;
}
/** Используйте определенный provider/model Запустите генерацию диалога (Сбой возвращает структурированную причину как есть., Не глотайте).  */
async function generateWith$1(ctx, once) {
	const { llm, sel, system, history, userText, pool, actions, image } = once;
	const nowMs = Date.now();
	const historyMessages = history.map((m) => m.role === "user" ? createUserMessage({
		content: [{
			type: "text",
			text: userHistoryTextOf(m, nowMs)
		}],
		source: { kind: "user" }
	}) : createAssistantMessage({
		content: [{
			type: "text",
			text: m.content + historyMarkersOf(m)
		}],
		source: {
			provider: sel.provider,
			model: sel.model
		}
	}));
	const deadline = AbortSignal.timeout(CHAT_TIMEOUT_MS);
	const supportsOff = await supportsReasoningOff(ctx, sel.provider, sel.model);
	const wantImage = pool.length > 0;
	const wantAction = actions.length > 0;
	const instruction = (wantImage ? imageInstruction(pool) : "") + (wantAction ? actionInstruction(actions) : "");
	const content = [{
		type: "text",
		text: instruction === "" ? userText : userText + instruction
	}];
	if (image !== void 0) content.push({
		type: "image",
		attachment: image
	});
	const options = {
		provider: sel.provider,
		model: sel.model,
		sessionId: PET_CALL_IDENTITY,
		purpose: PET_CHAT_PURPOSE,
		messages: [...historyMessages, createUserMessage({
			content,
			source: { kind: "user" }
		})],
		system,
		temperature: 1,
		...supportsOff ? { reasoningEffort: ReasoningEffortId("off") } : {},
		signal: deadline
	};
	const assembler = new BlockAssembler();
	try {
		for await (const chunk of llm.stream(options)) assembler.push(chunk);
	} catch (e) {
		return {
			ok: false,
			reason: "generate-error",
			message: e instanceof Error ? e.message : String(e)
		};
	}
	const text = assembler.blocks().filter((b) => b.type === "text").map((b) => "text" in b ? b.text : "").join("").trim();
	if (!text) return {
		ok: false,
		reason: "generate-error",
		message: noTextReason(assembler.finish)
	};
	if (!wantImage && !wantAction) return {
		ok: true,
		text
	};
	const acted = wantAction ? extractChatAction(text, actions) : { text };
	const picked = wantImage ? extractChatImage(acted.text, pool) : { text: acted.text };
	return {
		ok: true,
		text: picked.text,
		...picked.image ? { image: picked.image } : {},
		...acted.action ? { action: acted.action } : {}
	};
}

//#endregion
//#region src/host/persona.ts
/**
* Описание исторического времени: В истории user Лента сообщений `[день месяца время:баллов]` добавляется при префиксе, Сообщите модели, какие моменты можно использовать для расчета пролетов Формулировка. 
*
* ограничивает префикс«Отметка времени в записях разговоров»вместо«Формат ответа»; Префикс отмечен только в user сообщение——
* отмечено в 2 assistant Верхняя модель скопирует его в свой собственный формат речи. (Были ответы на `[11:54]` Начало 2). 
*/
const HISTORY_TIMES_LINE = "[История]В записи разговора, Словам мастера предшествуют [день месяца время:баллов], Это был момент, когда произошло это предложение.; Это просто отметка времени в записи, Это не твоя манера говорить. Решение 2“Как давно-”“Несколько дней спустя”, нажмите, чтобы конвертировать, Не относитесь к словам, сказанным в течение длительного времени, как к только что сказанным.. Ваш ответ начинается прямо с текста, Не писать время, Не используйте в качестве префикса квадратные скобки. ";
function petPersona(conf, pet) {
	const own$1 = pet.whisperPrompt;
	if (typeof own$1 === "string" && own$1.trim() !== "") return own$1;
	const entry = conf.whisperPrompt;
	return typeof entry === "string" ? entry : "";
}
function composeSystemPrompt(parts) {
	const name$1 = String(parts.name || parts.id);
	const nameLine = name$1 ? "Ваше имя“" + name$1 + "”. " : "";
	const lines = [parts.prompt, nameLine].filter((line) => line !== "");
	const time = timeContextOf(parts.now, parts.env);
	if (time) {
		lines.push(time);
		if (parts.historyTimes === true) lines.push(HISTORY_TIMES_LINE);
	}
	return lines.join("\n");
}

//#endregion
//#region src/host/whisper.ts
/** Тайм-аут одного поколения (ms): Суй Суй Нянь не требует длинного вывода, 30s Достаточно.  */
const TIMEOUT_MS = 3e4;
/** Произвольное чтение команды: Простой текст (Просьба как есть без картинок).  */
const USER_TEXT = "Просто скажите несколько мыслей на каждый день, Достаточно одного предложения, 20 В словах. ";
/** Команда разговора во сне: Бормотать во время сна. То же, что и команда Sui Sui Thought.«Функциональная команда», Не вводить конфигурацию (В конфигурации только символы).  */
const SLEEP_TALK_TEXT = "Ты спишь, Пробормотать что-нибудь во сне, Достаточно одного предложения, 20 В словах; Неясно, Полусонный и полусонный, Никому не отвечайте трезво. ";
const SLEEP_TALK_INSTRUCTION = SLEEP_TALK_TEXT;
/**
* Произвольное чтение команды: При использовании смайлов попросите модель поучаствовать в рисовании и сказать что-нибудь.. 
*
* ясно«Текст по-прежнему состоит из одного предложения.»: Изображение сопровождается изображением, Вместо того, чтобы позволять модели описывать саму картинку. 
* График рисуется вызывающей стороной случайным образом, а не предоставляется модели на выбор.: Нет контекста, на который можно было бы положиться. (Фиксированный персонаж, Пользователь не вводит данные), 
* Выбор модели возможен только вслепую, Существует дополнительный риск галлюцинаций.. 
*/
function userTextWithMeme(meme) {
	return "Просто скажите несколько мыслей на каждый день, Достаточно одного предложения, 20 В словах. \nНа этот раз оно будет отображаться с набором смайлов., Содержание изображения: " + meme.name + " (" + meme.desc + "). \nПожалуйста, позвольте эмоциям этого предложения и этой картинки/Сцена выглядит естественно, Кажется, соответствует картинке.; Не описывайте саму сцену. ";
}
async function generateWhisper(ctx, request) {
	const candidates = modelCandidates(ctx, request.preferred);
	if (candidates.length === 0) return {
		ok: false,
		reason: "provider-missing",
		message: "Для текущего разговора не настроена модель"
	};
	const llm = ctx.llm;
	if (!llm || typeof llm.stream !== "function") return {
		ok: false,
		reason: "generate-error",
		message: "LLM Служба недоступна"
	};
	let last = {
		ok: false,
		reason: "generate-error",
		message: noTextReason(void 0)
	};
	for (const [i, sel] of candidates.entries()) {
		const result = await generateWith(ctx, llm, sel, request);
		if (result.ok) return result;
		last = result;
		if (i + 1 < candidates.length) defaultLog("warn", `dsh-pet: Используется для случайных мыслей. ${modelLabel(sel)} Не удалось создать (${result.message ?? result.reason}), вернуться к ${modelLabel(candidates[i + 1])}`);
	}
	return last;
}
/** Используйте определенный provider/model Запустите один раз, чтобы сгенерировать (Звено в цепочке кандидатов; Сбой возвращает структурированную причину как есть., Не глотайте).  */
async function generateWith(ctx, llm, sel, request) {
	const deadline = AbortSignal.timeout(TIMEOUT_MS);
	const supportsOff = await supportsReasoningOff(ctx, sel.provider, sel.model);
	const options = {
		provider: sel.provider,
		model: sel.model,
		sessionId: PET_CALL_IDENTITY,
		purpose: PET_WHISPER_PURPOSE,
		messages: [createUserMessage({
			content: [{
				type: "text",
				text: request.instruction ?? (request.meme ? userTextWithMeme(request.meme) : USER_TEXT)
			}],
			source: { kind: "user" }
		})],
		system: request.system,
		temperature: 1,
		...supportsOff ? { reasoningEffort: ReasoningEffortId("off") } : {},
		signal: deadline
	};
	const assembler = new BlockAssembler();
	try {
		for await (const chunk of llm.stream(options)) assembler.push(chunk);
	} catch (e) {
		return {
			ok: false,
			reason: "generate-error",
			message: e instanceof Error ? e.message : String(e)
		};
	}
	const text = assembler.blocks().filter((b) => b.type === "text").map((b) => "text" in b ? b.text : "").join("").trim();
	if (!text) return {
		ok: false,
		reason: "generate-error",
		message: noTextReason(assembler.finish)
	};
	return request.meme ? {
		ok: true,
		text,
		image: request.meme.name
	} : {
		ok: true,
		text
	};
}

//#endregion
//#region src/host/plugin/memory-orphans.ts
function createMemoryOrphans(deps) {
	const { configPaths, readMemory, writeMemory, withLock } = deps;
	/** Прочитайте корзину домашних животных, которой больше нет в конфигурации.; Просмотр только номера и последнего времени, без текста.  */
	const orphanHistory = async () => {
		const cfg = readAllConfig(configPaths);
		const mem = await readMemory();
		const out = [];
		for (const [entry, byPet] of Object.entries(mem)) {
			if (!byPet || typeof byPet !== "object") continue;
			for (const [petId, leaf] of Object.entries(byPet)) {
				if (findPetInstance(cfg, petId)) continue;
				const list = Array.isArray(leaf?.messages) ? leaf.messages : [];
				out.push({
					entry,
					petId,
					messages: list.length,
					lastTs: Number(list[list.length - 1]?.ts ?? 0)
				});
			}
		}
		return out;
	};
	/** Очистить все оставшиеся сегменты; Пустые записи удаляются вместе.  */
	const deleteOrphans = async () => withLock(async () => {
		const cfg = readAllConfig(configPaths);
		const mem = await readMemory();
		let pets = 0;
		let messages = 0;
		for (const [entry, byPet] of Object.entries(mem)) {
			if (!byPet || typeof byPet !== "object") continue;
			for (const [petId, leaf] of Object.entries(byPet)) {
				if (findPetInstance(cfg, petId)) continue;
				messages += Array.isArray(leaf?.messages) ? leaf.messages.length : 0;
				pets += 1;
				delete byPet[petId];
			}
			if (Object.keys(byPet).length === 0) delete mem[entry];
		}
		if (pets > 0) await writeMemory(mem);
		deps.log.info(`[dsh-pet] Очистить историю удаленных питомцев pets=${pets}, messages=${messages}`);
		return {
			ok: true,
			pets,
			messages
		};
	});
	return {
		orphanHistory,
		deleteOrphans
	};
}

//#endregion
//#region src/host/plugin/chat-memory.ts
/** Проверьте исторические элементы в патче отзыва: Весь сегмент неправильной формы отбрасывается., Избегайте сбоев в генерации плохих данных.  */
function isChatTurn(value) {
	const turn = value;
	return (turn?.role === "user" || turn?.role === "assistant") && typeof turn?.content === "string" && typeof turn?.ts === "number";
}
/** Проверьте тело запроса, возвращенное при отзыве: Все три поля должны быть в, Форма не удаляется полностью.  */
function isChatRequest(value) {
	if (!value || typeof value !== "object") return false;
	const body = value;
	return typeof body.system === "string" && typeof body.userText === "string" && Array.isArray(body.history) && body.history.every(isChatTurn);
}
/** Проверьте сгенерированные результаты: Для успеха требуется текст, Сбой должен распознаваться ядром reason; Форма не удаляется полностью.  */
function isChatGenerateResult(value) {
	const result = value;
	if (!result || typeof result !== "object") return false;
	if (result.ok === true) return typeof result.text === "string";
	return result.ok === false && (result.reason === "provider-missing" || result.reason === "generate-error");
}
/** С какой стороны мне следует произнести эту фразу-: Получите экземпляр питомца display Вывод (Сначала рабочий стол); Если оба конца не отображаются, это `undefined`.  */
function voiceTargetFor(pet) {
	return pickVoiceSurface(String(pet.display ?? "")) ?? void 0;
}
function createChatMemory(deps) {
	const { ctx, configPaths, log, memeDirsFor, playback, state, userRoot } = deps;
	let aphorismDeck = null;
	try { aphorismDeck = createAphorismDeck({ stateFile: join(userRoot, "valera-aphorisms-state.json") }); } catch (error) { log.warn("[dsh-pet] Не удалось загрузить базу афоризмов: " + (error instanceof Error ? error.message : String(error))); }
	let activePetId = "";
	const lastWhisperAt = new Map();
	const memoryPath = join(userRoot, "memory.json");
	let chatQueue = Promise.resolve();
	/** Удаление поколений для каждого питомца: Запишите, когда начинается разговор, Сравните, прежде чем писать ответ, Изменено указание на то, что история была удалена во время создания..  */
	const deletedEpoch = new Map();
	/** Чтение файла памяти.: не существует → пусто 2; Не удалось выполнить синтаксический анализ./корень не является объектом → Вести журнал + Пустая память (Нет резервной копии, Не перезаписывать исходные файлы) */
	const readMemory = async () => {
		let raw;
		try {
			raw = await readFile(memoryPath, "utf8");
		} catch {
			return {};
		}
		try {
			const parsed = JSON.parse(raw);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
			return parsed;
		} catch (e) {
			log.error(`dsh-pet: Файл памяти не может быть проанализирован (Разговор начнется с начала): ${memoryPath} (${e instanceof Error ? e.message : String(e)})`);
			return {};
		}
	};
	const writeMemory = async (mem) => {
		await mkdir(userRoot, { recursive: true });
		await writeFile(memoryPath, JSON.stringify(mem, null, 2), "utf8");
	};
	/** Инкапсулировать чтение и запись в последовательную очередь (Защита от чередования в одном процессе Результат), Возврат fn Валера 47 */
	const withMemoryLock = (fn) => {
		const run = chatQueue.then(fn, fn);
		chatQueue = run.then(() => void 0, () => void 0);
		return run;
	};
	/** Последний персонаж определенного питомца system: Уровень экземпляра `pets[].whisperPrompt` Приоритет, не записал копию, вернувшуюся к соответствующей записи.. 
	*  собран в ./persona (Чистая функция): Символьный текст + Объявление имени + Фон временной линии, Время рассчитывается каждый раз; 
	*  Передача диалогового пути `{ historyTimes: true }` добавить[История]Описание, У Суй Суй Нянь нет истории, Не прошло. 
	*  `env` — город и погода: Диалог, Мысли, Разговор во сне 2——Они говорят о текущей ситуации с одним и тем же питомцем.. 
	*  Получить Результат попадания `findPetInstance` вместо 2 (petId, cfg): Все звонившие разрешили, Дальнейшее расследование приведет лишь к еще одному
	*  «Если не можешь узнать, просто скажи правду Недоступные ветки main»Валера 48.  */
	const petSystemPrompt = (found, options = {}) => composeSystemPrompt({
		prompt: petPersona(found.conf, found.pet),
		name: String(found.pet.name ?? ""),
		id: String(found.pet.id ?? ""),
		now: new Date(),
		...options.historyTimes === true ? { historyTimes: true } : {},
		...options.env !== void 0 ? { env: options.env } : {}
	});
	/** Раунды памяти диалогов (1 колесо = 1 спросил 1 ответ 2): Запись, которой принадлежит этот питомец chatMemoryRounds (Комбинатор заполнен по умолчанию). 
	*  Получение проанализированной конфигурации записи: Вызывающий получил `findPetInstance` Валера 47.  */
	const memoryRounds = (conf) => {
		const v = Number(conf.chatMemoryRounds);
		return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 5;
	};
	/**
	* Отзыв третьей стороной: Нажмите provider Объявлен тайм-аут abort, Получить все тело запроса. 
	*
	* тайм-аут, Ошибка выдачи, Если возвращаемая форма недопустима, нажмите«Никакого вмешательства в этом раунде»Обработка: Просто войдите, Для использования вызывающим абонентом `prepared` Продолжить. 
	*
	* @param provider - Реализация, вступающая в силу в этом раунде. 
	* @param req - Информация о текущем раунде и оригинальные факты. 
	* @returns Доступные тела запросов; Когда нет результатов `undefined`. 
	*/
	const recallChat = async (provider, req) => {
		const recall = provider.recall;
		if (!recall) return void 0;
		const signal = AbortSignal.timeout(provider.timeoutMs ?? DEFAULT_MEMORY_TIMEOUT_MS);
		const deadline = new Promise((resolve$1) => {
			signal.addEventListener("abort", () => resolve$1(void 0), { once: true });
		});
		try {
			const result = await Promise.race([Promise.resolve(recall.call(provider, req, signal)), deadline]);
			if (result === void 0) return void 0;
			if (!isChatRequest(result)) {
				log.warn("[dsh-pet] При вызове памяти возвращается недопустимое тело запроса. id=" + provider.id);
				return void 0;
			}
			return result;
		} catch (error) {
			log.warn("[dsh-pet] Не удалось вызвать память id=" + provider.id + ": " + (error instanceof Error ? error.message : String(error)));
			return void 0;
		}
	};
	/**
	* Получите этот раунд вопросов и ответов после размещения заказа: Ядро не ждет, В случае сбоя записывается только реализация id и причины. 
	*
	* @param provider - Реализация, вступающая в силу в этом раунде; То же, что отзыв, Не пишите где-либо еще. 
	* @param turn - Этот раунд вопросов, ответов и метаинформации; action/image Просто имя, Не содержит материального тела. 
	*/
	const captureTurn = (provider, turn) => {
		const capture = provider.capture;
		if (!capture) return;
		Promise.resolve().then(() => capture.call(provider, turn)).catch((error) => {
			log.warn("[dsh-pet] Ошибка приема в память id=" + provider.id + ": " + (error instanceof Error ? error.message : String(error)));
		});
	};
	/** Генерировать и возвращать краткие мысли питомца (Периодическое планирование, Ручной запуск меню осуществляется через командную строку.): Персонаж берет свое whisperPrompt, 
	*  Если не написано, вернитесь к соответствующей записи.; Успешно написано S Валера pets.<id>.say——Мысли / Командный пузырь / Ответ на беседу в интерфейсе тот же
	*  Показать ссылку, Так поделитесь листиком. Произвольное рисование из пула смайлов при включенном переключателе сопоставления изображений. 1 Чжан. 
	*  Неудача возвращает истину reason (В том числе unknown-pet / unknown-image), Сгенерированный текст успешно возвращен.——Звонящему не нужно делать паузу /state. 
	*
	*  @param petId - целевой экземпляр питомца id. 
	*  @param image - Укажите название сопровождающего изображения: Если дано, просто используйте это (Не подлежит whisperImageEnabled Стробирование, Щелчок вручную является явным намерением), 
	*  не возвращается в пул unknown-image; По умолчанию 3 = Нажмите переключатель для случайного выбора или обычного текста.. 
	*  @param voiceTo - С какой стороны мне следует произнести эту фразу-; по умолчанию имеет собственное значение display Вывод (Сначала рабочий стол, См. {@link pickVoiceSurface}). 
	*  Полоса слоя маршрутизации `?surface=` явно передаст сторону запроса, Остальные точки вызова оставьте пустыми.. 
	*  @param kind - Источник этого поколения: `whisper` = Периодическое планирование, получить `voiceWhisperEnabled` трубка; `manual` = Меню, 
	*  Команда косой черты, Активный триггер маршрутизатора, Не смотри на этот переключатель (Это то, что пользователь активно нажимал). По умолчанию 3 `manual`. 
	*/
	const publishWhisper = async (petId, image, voiceTo, kind = "manual") => {
		const cfg = readAllConfig(configPaths);
		const found = findPetInstance(cfg, petId);
		if (!found) return {
			ok: false,
			reason: "unknown-pet",
			message: "Питомец не найден: " + petId
		};
		const whisperVoiceOn = cfg.main?.voiceWhisperEnabled === true;
		const manualVoiceOn = cfg.main?.voiceEnabled === true;
		const voiceOff = kind === "whisper" ? !whisperVoiceOn : !manualVoiceOn;
		const target = void 0;
		const system = petSystemPrompt(found, { env: await currentEnvironment() });
		// Картинки-мемы отключены и перенесены в архив: пул не читаем, image не валидируем, изображение не выбирается и не возвращается.
		const pool = VALERA_ARCHIVE_DISABLED.pictures ? [] : readMemePool(found.conf.memes, memeDirsFor(found.entry));
		const forced = VALERA_ARCHIVE_DISABLED.pictures || image === void 0 ? void 0 : matchMeme(pool, image);
		if (!VALERA_ARCHIVE_DISABLED.pictures && image !== void 0 && forced === void 0) return {
			ok: false,
			reason: "unknown-image",
			message: "Мем недоступен: " + image
		};
		const meme = VALERA_ARCHIVE_DISABLED.pictures ? void 0 : forced ?? (found.conf.whisperImageEnabled === true ? pickMeme(pool) : void 0);
		let result;
		let mode = "";
		if (kind === "whisper" && aphorismDeck) {
			try {
				mode = aphorismDeck.nextMode();
				if (mode === "aphorism") {
					const a = aphorismDeck.next();
					result = { ok: true, text: a.text };
				}
			} catch (error) {
				log.warn("[dsh-pet] Не удалось взять афоризм: " + (error instanceof Error ? error.message : String(error)));
			}
		}
		if (!result) {
			result = await generateWhisper(ctx, {
				system,
				meme,
				preferred: configuredModel(found.conf, "whisperModel")
			});
			if (!result.ok && kind === "whisper" && aphorismDeck) {
				log.warn("[dsh-pet] Не удалось создать сломанные мысли. pet=" + petId + " reason=" + result.reason + (result.message ? " " + result.message : "") + "; fallback: афоризм");
				try {
					const a = aphorismDeck.next();
					result = { ok: true, text: a.text, fallback: true };
				} catch {}
			}
		}
		if (!result.ok) {
			log.warn("[dsh-pet] Не удалось создать сломанные мысли. pet=" + petId + " reason=" + result.reason + (result.message ? " " + result.message : ""));
			return result;
		}
		const resultImage = VALERA_ARCHIVE_DISABLED.pictures ? void 0 : result.image;
		state.writePet(petId, "say", {
			text: result.text,
			...resultImage ? { image: resultImage } : {},
			...target ? { voiceTo: target } : {}
		});
		log.info(`[dsh-pet] Сломанные мысли были успешно сгенерированы pet=${petId}, ${result.text.length} слова` + (mode ? `, mode=${mode}` : "") + (result.fallback ? " (fallback)" : "") + (resultImage ? `, С картинками=${resultImage}` : ""));
		return {
			ok: true,
			text: result.text,
			...resultImage ? { image: resultImage } : {}
		};
	};
	/** Создайте и напишите беседу во сне: system Используйте только символы, Функциональная команда находится в whisper (принадлежит той же кодовой константе, что и Суй Суй Нянь.); Нет изображений, Не читать, Не менять анимацию. 
	*  Во время сна«Изменить анимацию»само по себе является нарушением, Так что пишите `say` явное `anim: false`, Ни писать `voiceTo`. 
	*  @returns Действительно ли он сгенерирован и записан в S; При сбое в журнале остается только одна строка., Запланируйте следующий такт и повторите попытку..  */
	const publishSleepTalk = async (petId) => {
		const cfg = readAllConfig(configPaths);
		const found = findPetInstance(cfg, petId);
		if (!found) return false;
		const system = petSystemPrompt(found, { env: await currentEnvironment() });
		const result = await generateWhisper(ctx, {
			system,
			preferred: configuredModel(found.conf, "whisperModel"),
			instruction: SLEEP_TALK_INSTRUCTION
		});
		if (!result.ok) {
			log.warn("[dsh-pet] Не удалось создать разговор о мечте pet=" + petId + " reason=" + result.reason + (result.message ? " " + result.message : ""));
			return false;
		}
		state.writePet(petId, "say", {
			text: result.text,
			anim: false
		});
		log.info(`[dsh-pet] Разговор во сне успешно сгенерирован pet=${petId}, ${result.text.length} слова`);
		return true;
	};
	/** Чтение контекста эпицикла: Конфигурация, Пул изображений, Название действия, Новейшая история и персонажи. Возвращается, когда домашнее животное не существует. `null`.  */
	const readContext = async (petId, env) => {
		const cfg = readAllConfig(configPaths);
		const found = findPetInstance(cfg, petId);
		if (!found) return null;
		const pool = !VALERA_ARCHIVE_DISABLED.pictures && found.conf.chatImageEnabled === true ? limitPool(readMemePool(found.conf.memes, memeDirsFor(found.entry)), Number(found.conf.chatImageLimit)) : [];
		const actions = found.conf.chatAnimationEnabled === true ? chatActionNames(found.conf.animations) : [];
		const mem = await readMemory();
		const bucket = mem[found.entry];
		const existing = bucket && typeof bucket === "object" && !Array.isArray(bucket) ? bucket[petId] : void 0;
		if (existing !== void 0 && (!existing || !Array.isArray(existing.messages))) log.error(`[dsh-pet] Аномальная структура памяти (messages не является массивом)pet=${petId}, Обработать как новый сеанс: ${memoryPath}`);
		const list = existing && Array.isArray(existing.messages) ? sliceMemoryRounds(existing.messages, memoryRounds(found.conf)) : [];
		const system = petSystemPrompt(found, {
			historyTimes: list.length > 0,
			env
		});
		return {
			cfg,
			found,
			pool,
			actions,
			list,
			system
		};
	};
	/**
	* Напишите этот раунд обратно memory.json; Если история будет удалена во время генерации, весь раунд будет удален.. 
	*
	* @param args - Этот раунд вопросов и ответов, Запись, которой она принадлежит, и алгебра удаления в начале. 
	* @returns Действительно ли это написано. 
	*/
	const writeTurn = (args) => withMemoryLock(async () => {
		if ((deletedEpoch.get(args.petId) ?? 0) !== args.epochAtStart) return false;
		const mem = await readMemory();
		const bucket = mem[args.entryKey] && typeof mem[args.entryKey] === "object" && !Array.isArray(mem[args.entryKey]) ? mem[args.entryKey] : mem[args.entryKey] = {};
		const existing = bucket[args.petId];
		if (existing !== void 0 && (!existing || !Array.isArray(existing.messages))) log.error(`[dsh-pet] Аномальная структура памяти (messages не является массивом)pet=${args.petId}, Обработать как новый сеанс: ${memoryPath}`);
		const entry = existing && Array.isArray(existing.messages) ? existing : bucket[args.petId] = { messages: [] };
		entry.messages.push({
			role: "user",
			content: args.text,
			ts: args.ts,
			...args.image ? { image: args.image } : {}
		});
		entry.messages.push({
			role: "assistant",
			content: args.reply.text,
			ts: args.ts,
			...args.reply.image ? { meme: args.reply.image } : {},
			...args.reply.action ? { action: args.reply.action } : {}
		});
		await writeMemory(mem);
		return true;
	});
	/**
	* Кто генерирует этот раунд ответов-: Реализация объявляет `generate` Просто используйте это, В противном случае используйте встроенный. 
	*
	* Если третья сторона терпит неудачу на этом этапе, весь раунд проваливается., Не возвращаться к встроенному——Используйте любую реализацию, которую вы выберете.. 
	*
	* @param provider - Реализация, вступающая в силу в этом раунде. 
	* @param input - Ввод той же формы, что и встроенная генерация.. 
	* @returns Текст ответа и необязательное имя изображения / Название действия; терпит неудачу по структурной причине. 
	*/
	const generateReply = async (provider, input) => {
		const generate = provider.generate;
		if (!generate) return generateChat(input);
		const signal = AbortSignal.timeout(CHAT_TIMEOUT_MS);
		const expired = {
			ok: false,
			reason: "generate-error",
			message: `Создать тайм-аут (${CHAT_TIMEOUT_MS}ms)`
		};
		const deadline = new Promise((resolve$1) => {
			signal.addEventListener("abort", () => resolve$1(expired), { once: true });
		});
		try {
			const result = await Promise.race([Promise.resolve(generate.call(provider, input, signal)), deadline]);
			if (isChatGenerateResult(result)) return result;
			log.warn("[dsh-pet] Реализация сборки возвращает недопустимый результат id=" + provider.id);
			return {
				ok: false,
				reason: "generate-error",
				message: "Сгенерированная реализация вернула недопустимый результат"
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			log.warn("[dsh-pet] Не удалось создать реализацию. id=" + provider.id + ": " + message);
			return {
				ok: false,
				reason: "generate-error",
				message
			};
		}
	};
	/** Поговорите с домашним животным: Чтение контекста → Напомним → генерировать → ответьте → Уведомление; Если история удалена во время генерации, этот раунд обратной записи будет отменен..  */
	const chatWithPet = async (petId, text, image, options = {}) => {
		const env = await currentEnvironment();
		const epochAtStart = deletedEpoch.get(petId) ?? 0;
		const context = await withMemoryLock(() => readContext(petId, env));
		if (context === null) return {
			ok: false,
			reason: "unknown-pet",
			message: "Питомец не найден: " + petId
		};
		const { cfg, found, pool: configuredPool, actions, list, system } = context;
		const pool = VALERA_ARCHIVE_DISABLED.pictures ? [] : configuredPool;
		const memoryConf = found.conf.memory;
		const configuredId = String(memoryConf && typeof memoryConf === "object" ? memoryConf.provider ?? "" : "").trim();
		const provider = resolveChatMemoryProvider(configuredId);
		if (configuredId !== "" && configuredId !== provider.id) log.warn("[dsh-pet] память provider Не зарегистрирован: " + configuredId + ", Используется в этом раунде. " + provider.id);
		if (image !== void 0) log.info(`[dsh-pet] Фотографии, сопровождающие разговор pet=${petId}, ${image.width}x${image.height}, ${image.bytes} Байт (Если модель не поддерживает чтение изображений, ядро будет использовать вместо этого текст-заполнитель.)`);
		const prepared = {
			system,
			history: list.map(({ role, content, ts }) => ({
				role,
				content,
				ts
			})),
			userText: text
		};
		const festival = festivalOf(new Date());
		const body = await recallChat(provider, {
			petId,
			userText: text,
			prepared,
			raw: {
				persona: petPersona(found.conf, found.pet),
				now: Date.now(),
				env,
				...festival === "" ? {} : { festival },
				memes: pool,
				actions,
				pet: {
					id: String(found.pet.id ?? petId),
					name: String(found.pet.name ?? ""),
					entry: found.entry,
					display: String(found.pet.display ?? "")
				}
			}
		}) ?? prepared;
		const confirmationContext = typeof deps.confirmationContext === "function" ? deps.confirmationContext() : "";
		if (confirmationContext && !confirmationContext.includes("сейчас нет")) log.info("[valera] контекст подтверждений передан модели: " + confirmationContext.length + " символов");
		const baseReplySystem = options?.truthfulActionGuard === true ? String(body.system ?? "") + "\n\n" + CHAT_ACTION_HONESTY_GUARD : body.system;
		const replySystem = String(baseReplySystem ?? "") + (confirmationContext ? "\n\n" + confirmationContext : "");
		const replyUserText = confirmationContext ? confirmationContext + "\n\n" + body.userText : body.userText;
		const generated = await generateReply(provider, {
			ctx,
			system: replySystem,
			history: body.history,
			userText: replyUserText,
			pool,
			actions,
			preferred: configuredModel(found.conf, "chatModel"),
			image
		});
		if (!generated.ok) return generated;
		const replyImage = VALERA_ARCHIVE_DISABLED.pictures ? void 0 : generated.image;
		const now = Date.now();
		const persisted = await writeTurn({
			petId,
			entryKey: found.entry,
			text,
			reply: {
				text: generated.text,
				...replyImage !== void 0 ? { image: replyImage } : {},
				...generated.action !== void 0 ? { action: generated.action } : {}
			},
			...image === void 0 ? {} : { image },
			ts: now,
			epochAtStart
		});
		if (persisted) captureTurn(provider, {
			petId,
			userText: text,
			replyText: generated.text,
			ts: now,
			...generated.action !== void 0 ? { action: generated.action } : {},
			...replyImage !== void 0 ? { image: replyImage } : {}
		});
		else log.info("[dsh-pet] История удалена во время сборки, Пропустить обратную запись и получить pet=" + petId);
		if (generated.action !== void 0) {
			const record = playback.create(petId, generated.action);
			state.writePet(petId, "anim", {
				name: generated.action,
				playbackId: record.playbackId
			});
		}
		// Голос Валеры теперь принадлежит локальному pipecat-процессу; браузерная озвучка не запускается.
		const replyVoiceTo = void 0;
		if (generated.text !== "") state.writePet(petId, "say", {
			text: generated.text,
			...replyImage ? { image: replyImage } : {},
			...generated.action !== void 0 ? { anim: false } : {},
			...replyVoiceTo ? { voiceTo: replyVoiceTo } : {}
		});
		return {
			ok: true,
			text: generated.text,
			...replyImage ? { image: replyImage } : {}
		};
	};
	/** Удалить память разговора домашнего животного: `ts` По умолчанию 3 = Очистить все, дал ts = Удалить только удачный раунд (Два обмена в одном раунде ts, Удалить парами). 
	*  Имеет ту же последовательную очередь, что и диалог.; Удаление приведет к ускорению генерации удаления домашнего животного., Таким образом, генерируемый раунд больше не записывается обратно.. 
	*  Удалите пустого питомца и удалите листья и пустые записи вместе.: Иначе memory.json всегда будет заполнен пустыми объектами., Я не вижу здесь никакой истории..  */
	const deleteHistory = async (petId, ts) => withMemoryLock(async () => {
		const cfg = readAllConfig(configPaths);
		const found = findPetInstance(cfg, petId);
		if (!found) return {
			ok: false,
			reason: "unknown-pet",
			message: "Питомец не найден: " + petId
		};
		deletedEpoch.set(petId, (deletedEpoch.get(petId) ?? 0) + 1);
		const mem = await readMemory();
		const byPet = mem[found.entry];
		const before = byPet?.[petId]?.messages;
		const list = Array.isArray(before) ? before : [];
		const kept = ts === void 0 ? [] : removeRoundsByTs(list, ts).messages;
		const removed = list.length - kept.length;
		if (removed > 0) {
			const leaf = byPet?.[petId];
			if (kept.length > 0 && leaf !== void 0) leaf.messages = kept;
			else if (byPet !== void 0) {
				delete byPet[petId];
				if (Object.keys(byPet).length === 0) delete mem[found.entry];
			}
			await writeMemory(mem);
		}
		log.info(`[dsh-pet] Удалить память разговоров pet=${petId}, removed=${removed}` + (ts === void 0 ? " (Очистить)" : ""));
		return {
			ok: true,
			removed
		};
	});
	/** Запрос и очистка остаточной истории удаленных домашних животных (Подробную информацию об определении, чтении и записи см. ./memory-orphans).  */
	const { orphanHistory, deleteOrphans } = createMemoryOrphans({
		configPaths,
		readMemory,
		writeMemory,
		withLock: withMemoryLock,
		log
	});
	/** Активный питомец в данный момент id (Запись событий сеанса, Баланс и чтение случайных мыслей).  */
	const getActivePetId = () => activePetId;
	/** Перезаписать текущего активного питомца. id.  */
	const setActivePetId = (id) => {
		activePetId = id;
	};
	return {
		lastWhisperAt,
		memoryPath,
		readMemory,
		memoryRounds,
		publishWhisper,
		publishSleepTalk,
		chatWithPet,
		deleteHistory,
		orphanHistory,
		deleteOrphans,
		getActivePetId,
		setActivePetId
	};
}

//#endregion
//#region src/shared/memory.ts
const POWERCONTEXT_MEMORY_ID = "powercontext";

//#endregion
//#region src/host/memory/powercontext.ts
/** scope заголовок: Один экземпляр питомца scope, Память не пересекает нити домашних животных.  */
const scopeTitleOf = (petId) => "dsh-pet:" + petId;
/** scope Резюме: Конструкция на стороне сервера scope Валера 49 (1–2000 слова).  */
const scopeSummaryOf = (petId) => "Домашние животные на рабочем столе " + petId + " память диалогов, Автоматически создается плагином Идемпотентные ключи для. ";
/** scope Валера 50: Одна порция на питомца, Повторное создание приведет только к тому же самому; При его замене будет создан дополнительный, который невозможно будет удалить. scope.  */
const scopeKeyOf = (petId) => "dsh-pet:" + petId + ":v1";
/** Этот аппарат CRUD Тайм-аут запроса 2 (ms): Тан scope, сборка scope, Не запускайте модель при написании доказательств, Медленность означает, что возникла проблема с сервером..  */
const CRUD_TIMEOUT_MS = 1e3;
/** Таймаут для запросов на получение данных (ms): hybrid Чтобы настроить удаленное местоположение на месте embedding модель, Чем CRUD На порядок медленнее.  */
const SEARCH_TIMEOUT_MS = 5e3;
/** Переписать бюджет запроса. (ms): Если произошел тайм-аут, используйте исходное предложение, чтобы проверить, Я предпочитаю провести грубое расследование, чем откладывать разговор..  */
const REWRITE_BUDGET_MS = 800;
/** Вспомнить общий бюджет (ms): Переписать бюджет + Тайм-аут получения + поле 2, core Сожмите весь раунд в соответствии с этим значением.  */
const RECALL_TIMEOUT_MS = 6e3;
/** Перезаписать историческое число раундов при запросе (1 колесо = 1 спросил 1 ответ 2): Используется только для восстановления«это 2»«Вот этот»Этот тип ссылки.  */
const REWRITE_HISTORY_ROUNDS = 2;
/** Количество элементов атомарного извлечения памяти: Трех достаточно, Больше — это просто вброс нерелевантного контента в контекст..  */
const RECALL_LIMIT = 3;
/** Количество элементов извлечения из памяти темы: Тема — это краткое изложение всей беседы., Гораздо длиннее, чем атомная память, Два предмета уже занимают половину блока улик..  */
const TOPIC_RECALL_LIMIT = 2;
/** Верхний предел байтов строки запроса: Сервер получает 8192, Оставьте половину поля для китайского языка..  */
const QUERY_BYTES = 4096;
/** Общий лимит байтов для блоков доказательств: Если превышено, опустить предложение с конца., Чем дальше находятся хиты, тем ниже балл..  */
const EVIDENCE_BYTES = 3072;
/** Заголовок блока доказательств: Явно сообщите модели, что это старая полученная информация, В случае конфликта текущий ввод пользователя имеет преимущественную силу..  */
const EVIDENCE_HEADER = "Ниже приводится соответствующая информация, полученная из долговременной памяти., Для справки; Когда это противоречит тому, что сказал пользователь на этот раз, Зависит от пользователя: ";
/** Иерархические заголовки для фрагментов доказательств: Сначала дайте обзор, а затем детали., Модель упрощает связывание атомарных записей с парами отношений..  */
const TOPIC_SECTION = "[Память тем]";
const ATOM_SECTION = "[Атомная память]";
function createPowerContextMemory(deps) {
	/** Обнаружено scope: Одна порция на питомца, Поместите адрес в ключ——После смены сервера мы не можем продолжить работу на старом. scope напиши.  */
	const scopes = new Map();
	/**
	* Получите определенного питомца scope id: Первый поиск по названию, Создать, если недоступно. 
	*
	* Нет необходимости«Идемпотент POST Создайте секрет»: Какая дорога подходит для существующей scope вернется 409, Неоднозначная семантика; 
	* Запрос 2 + Создает еще одно путешествие туда и обратно., Но«Обнаружение»и«Создать»Каждый результат определяется. 
	*/
	const ensureScope = async (petId) => {
		const endpoint = deps.endpoint().trim();
		if (endpoint === "") return void 0;
		const cacheKey$1 = endpoint + "\0" + petId;
		const cached$2 = scopes.get(cacheKey$1);
		if (cached$2 !== void 0) return cached$2;
		const title = scopeTitleOf(petId);
		const page = await callApi(deps, {
			method: "GET",
			path: "/v1/scopes?query=" + encodeURIComponent(title) + "&query_field=title&limit=50",
			timeoutMs: CRUD_TIMEOUT_MS
		});
		const items = page?.items;
		if (!Array.isArray(items)) return void 0;
		const found = items.find((item) => item.title === title);
		const known = found?.scope_id;
		if (typeof known === "string" && known !== "") {
			scopes.set(cacheKey$1, known);
			return known;
		}
		const created = await callApi(deps, {
			method: "POST",
			path: "/v1/scopes",
			body: {
				title,
				summary: scopeSummaryOf(petId),
				idempotency_key: scopeKeyOf(petId)
			},
			timeoutMs: CRUD_TIMEOUT_MS
		});
		const id = created?.scope_id;
		if (typeof id !== "string" || id === "") return void 0;
		scopes.set(cacheKey$1, id);
		return id;
	};
	/** строка запроса: Перезаписать приоритет (Восстановить ссылку на последние два раунда), Если нет, используйте оригинальные слова.; Усечь по байтам, Лимит сервера 8192.  */
	const buildQuery = async (req) => {
		const rewritten = await rewriteWithin(deps.rewrite, {
			userText: req.userText,
			history: req.prepared.history.slice(-REWRITE_HISTORY_ROUNDS * 2)
		});
		return truncateBytes(rewritten ?? req.userText, QUERY_BYTES);
	};
	const recall = async (req) => {
		const scopeId = await ensureScope(req.petId);
		if (scopeId === void 0) return void 0;
		const query = await buildQuery(req);
		if (query === "") return void 0;
		const [topics, atoms] = await Promise.all([searchTopics(deps, scopeId, query), search(deps, scopeId, query)]);
		const evidence = formatEvidence({
			topics,
			atoms
		});
		if (evidence === "") {
			logEmptyRecall(req.petId, topics, atoms);
			return void 0;
		}
		return {
			...req.prepared,
			userText: evidence + "\n\n" + req.prepared.userText
		};
	};
	const capture = async (turn) => {
		const scopeId = await ensureScope(turn.petId);
		if (scopeId === void 0) return;
		await callApi(deps, {
			method: "POST",
			path: "/v1/sources/content",
			body: {
				scope_id: scopeId,
				source_id: "dsh-pet:" + turn.ts,
				content: "Пользователь: " + turn.userText + "\nПитомец: " + turn.replyText
			},
			timeoutMs: CRUD_TIMEOUT_MS
		});
	};
	return {
		id: POWERCONTEXT_MEMORY_ID,
		name: "PowerContext",
		timeoutMs: RECALL_TIMEOUT_MS,
		recall,
		capture
	};
}
function ensurePowerContextMemory(deps) {
	if (resolveChatMemoryProvider(POWERCONTEXT_MEMORY_ID).id === POWERCONTEXT_MEMORY_ID) return;
	registerChatMemoryProvider(createPowerContextMemory(deps));
}
/**
* Отправить один раз JSON Запрос. 
*
* тайм-аут, Разрыв соединения, Нет 2 2xx, Ответ не JSON Всегда отвечать `undefined`——Звонящий нажимает только«Не удалось выполнить этот шаг»Обработка. 
* Ошибка записывает только конечную точку и код состояния.: Адрес может содержать имя хоста интрасети., Токен не должен появляться в журнале.. 
*
* @param deps - Получить адрес и токен. 
* @param call - Метод, путь, Тело запроса и тайм-аут. 
* @returns Разобрано JSON значение 2, Непроверенная фигура (Оценка вызывающего абонента по каждому полю). 
*/
async function callApi(deps, call) {
	const base = deps.endpoint().trim().replace(/\/+$/, "");
	if (base === "") return void 0;
	const token = deps.token().trim();
	try {
		const response = await fetch(base + call.path, {
			method: call.method,
			headers: {
				"content-type": "application/json",
				...token === "" ? {} : { authorization: "Bearer " + token }
			},
			...call.body === void 0 ? {} : { body: JSON.stringify(call.body) },
			signal: AbortSignal.timeout(call.timeoutMs)
		});
		if (!response.ok) {
			defaultLog("warn", "dsh-pet: PowerContext " + call.method + " " + call.path.split("?")[0] + " Возврат HTTP " + response.status);
			return void 0;
		}
		return await response.json();
	} catch {
		return void 0;
	}
}
/** Получить атомарную память (Предпочтения и факты по пунктам); Сбой при обработке формы ответа, неправильное нажатие.  */
async function search(deps, scopeId, query) {
	const result = await callApi(deps, {
		method: "POST",
		path: "/v1/atomic-memory/search",
		body: {
			scope_id: scopeId,
			query,
			mode: "hybrid",
			limit: RECALL_LIMIT
		},
		timeoutMs: SEARCH_TIMEOUT_MS
	});
	const hits = result?.hits;
	if (!Array.isArray(hits)) return void 0;
	return hits.map(toHit).filter((hit) => hit !== void 0);
}
/** Получить память темы (Краткое изложение нескольких раундов диалога); Если форма ответа неверна, это также будет рассматриваться как сбой..  */
async function searchTopics(deps, scopeId, query) {
	const result = await callApi(deps, {
		method: "POST",
		path: "/v1/topic-memory/search",
		body: {
			scope_id: scopeId,
			query,
			limit: TOPIC_RECALL_LIMIT
		},
		timeoutMs: SEARCH_TIMEOUT_MS
	});
	const hits = result?.hits;
	if (!Array.isArray(hits)) return void 0;
	return hits.map(toTopicHit).filter((hit) => hit !== void 0);
}
/** Одно попадание → `{ kind, text }`; Отсутствие полей или пустой текст означает, что такого элемента нет..  */
function toHit(value) {
	const memory = value?.memory;
	if (!memory || typeof memory !== "object") return void 0;
	const record = memory;
	if (typeof record.text !== "string" || record.text === "") return void 0;
	return {
		kind: typeof record.kind === "string" ? record.kind : "",
		text: record.text
	};
}
/** Попадание в тему → `{ title, summary }`; Записи, содержащие только заголовки и без текста, не информативны для модели., Отбросить.  */
function toTopicHit(value) {
	const hit = value;
	const summary = textField(hit?.summary) || textField(hit?.snippet);
	if (summary === "") return void 0;
	return {
		title: textField(hit?.title),
		summary
	};
}
/** Возьмите строковое поле и удалите начальные и конечные пробелы.; Нестроковые строки рассматриваются как пустые строки..  */
function textField(value) {
	return typeof value === "string" ? value.trim() : "";
}
/** Строка отображения обращения к теме: `- заголовок: Резюме`; Если заголовок пуст, будет предоставлена только аннотация..  */
function topicLine(hit) {
	return "- " + (hit.title === "" ? "" : hit.title + ": ") + hit.summary;
}
/**
* Наложите два слоя совпадений на блоки улик.. 
*
* Тематический сегмент предшествует атомарному сегменту: Тема обобщает все отношения, Атомарные записи — это детали, Сначала дайте общую модель, чтобы повесить ее в нужном месте. 
*
* @param layers - Два уровня попаданий; Определенный слой `undefined` нажмите пустую обработку, Если остался только один слой, он будет выводиться как обычно.. 
* @returns Блок доказательств, начинающийся с заголовка таблицы; Пустая строка означает, что доступных обращений нет.. 
*/
function formatEvidence(layers) {
	const lines = fitSections([[TOPIC_SECTION, (layers.topics ?? []).map(topicLine)], [ATOM_SECTION, (layers.atoms ?? []).map((hit) => evidenceLine(hit.kind, hit.text))]]);
	return lines.length === 0 ? "" : EVIDENCE_HEADER + "\n" + lines.join("\n");
}
/**
* Размещение сегментов в пределах байтового бюджета, Заголовки разделов и каждая строка подсчитываются. 
*
* Если длина слишком велика, бросьте весь кусок с хвоста.: Чем дальше находятся хиты, тем ниже балл., Потеряй их первыми с наименьшими потерями. 
* Если первый элемент не помещается, отрежьте его и вставьте.——Одно-единственное длинное воспоминание не должно сводить на нет весь раунд восстановления.. 
*
* @param sections - Сегменты в порядке представления. 
* @returns Отпусти; Пустой массив означает, что невозможно разместить даже заголовок первого абзаца.. 
*/
function fitSections(sections) {
	const out = [];
	let used = Buffer.byteLength(EVIDENCE_HEADER, "utf8");
	let hasContent = false;
	for (const [title, lines] of sections) {
		if (lines.length === 0) continue;
		const titleCost = Buffer.byteLength("\n" + title, "utf8");
		if (used + titleCost > EVIDENCE_BYTES) break;
		out.push(title);
		used += titleCost;
		for (const line of lines) {
			const size = Buffer.byteLength("\n" + line, "utf8");
			if (used + size <= EVIDENCE_BYTES) {
				out.push(line);
				used += size;
				hasContent = true;
				continue;
			}
			if (hasContent) return out;
			const room = EVIDENCE_BYTES - used - 1;
			const truncated = room > 0 ? truncateBytes(line, room) : "";
			if (truncated === "") return out;
			out.push(truncated);
			return out;
		}
	}
	return out;
}
/** Отображение строки попадания в атомарную память: `- [kind] Текст`.  */
function evidenceLine(kind, text) {
	return "- " + (kind === "" ? "" : "[" + kind + "] ") + text;
}
/**
* Запомните строчку«Этот раунд отзыва пуст». 
*
* Есть три способа вспомнить пустые: scope Не удалось обнаружить, Не удалось получить данные., попадание 0 Статья. Последние три записи вернулись молча., 
* При возникновении проблемы вы можете задать ее серверу только вручную.; Многоуровневый статус пишется в той же строке, Вы можете определить, в каком направлении это происходит, посмотрев логи. 
*
* @param petId - целевой питомец; Журнал позиционируется по нему. 
* @param topics - Результат пути к памяти темы. 
* @param atoms - Результат атомарной памяти. 
*/
function logEmptyRecall(petId, topics, atoms) {
	const describe = (list) => list === void 0 ? "Ошибка" : list.length + " Статья";
	const line = "dsh-pet: PowerContext Промахи при вызове памяти pet=" + petId + " (Тема " + describe(topics) + ", атом " + describe(atoms) + ")";
	if (topics === void 0 && atoms === void 0) defaultLog("warn", line);
	else defaultLog("info", line);
}
/** Переписать запрос в рамках бюджета; тайм-аут, Ошибка выдачи, Вернуть пустую строку, как если бы она не была переписана..  */
async function rewriteWithin(rewrite, input) {
	if (rewrite === void 0) return void 0;
	const budget = AbortSignal.timeout(REWRITE_BUDGET_MS);
	const deadline = new Promise((resolve$1) => {
		budget.addEventListener("abort", () => resolve$1(void 0), { once: true });
	});
	const attempt = Promise.resolve().then(() => rewrite(input)).catch(() => void 0);
	const text = await Promise.race([attempt, deadline]);
	if (typeof text !== "string") return void 0;
	const normalized = text.replace(/\s+/g, " ").trim();
	return normalized === "" ? void 0 : normalized;
}
/** Нажмите UTF-8 Усечение байта; Не разрезает многобайтовые символы пополам..  */
function truncateBytes(text, limit) {
	if (Buffer.byteLength(text, "utf8") <= limit) return text;
	let out = "";
	let used = 0;
	for (const char of text) {
		const size = Buffer.byteLength(char, "utf8");
		if (used + size > limit) break;
		out += char;
		used += size;
	}
	return out;
}

//#endregion
//#region src/host/plugin/session-notify.ts
function createSessionNotify(deps) {
	const { ctx, publishWorkStatus, state, workStatus } = deps;
	const pushNotifyFrame = (frame) => {
		state.writeSection("notify", frame);
	};
	const turnFlags = new Map();
	/** Окончательное состояние (success/error)Таймер окна дисплея: О нас 5s а затем очистите запись сеанса, Устаревшее состояние завершения больше не плавает..  */
	const terminalTimers = new Map();
	const TERMINAL_KEEP_MS = 5 * 1e3;
	/**
	* Последние за сеанс todo Копирайтинг: После запуска инструмента удалите пузырьки«Также 2»дай это. Такого кэша нет, `tool/result` напиши null
	* может вернуться только к общей копии файла, Прогресс в списке, который только что видел пользователь, будет удален.. 
	*/
	const lastTodoText = new Map();
	/**
	* Текст последнего ответа каждого разговора: От этого зависит текст уведомления о завершении. При постановке таймера люка в очередь удалите его из очереди.——Люк задержит это
	* 1.5s, Но в ожидании подтверждения текст не изменится.; Прежде чем удалять, оставьте его в таймере., обнаружен«Решив остаться в живых»Раннее возвращение становится долгосрочным остатком. 
	*/
	const lastReplyText = new Map();
	/**
	* Подробная информация о звонках во время сеанса Ключ: — это идентификатор вызывающего абонента. (Использовать временно, если идентификатор отсутствует `Symbol`), значение — всплывающая копия. 
	* В результате было удалено только мое собственное мероприятие., Параллельные вызовы, чтобы они не переопределяли друг друга, Только после удаления всех они будут освобождены. todo Копирайтинг. 
	*/
	const toolsInFlight = new Map();
	/** Отменить ожидающую окончательную очистку сеанса.: Сеанс вернулся в нетерминальное состояние, После очистки дошло до того, что ни чистилось, ни переставлялось., Сохранение этого значения только введет в заблуждение. */
	const cancelTerminalCleanup = (sessionId) => {
		const t = terminalTimers.get(sessionId);
		if (t === void 0) return;
		clearTimeout(t);
		terminalTimers.delete(sessionId);
	};
	/** Запланируйте таймер окончательной очистки состояния (Один за сеанс, Уже пропущено) */
	const scheduleTerminalCleanup = (sessionId) => {
		if (terminalTimers.has(sessionId)) return;
		const t = setTimeout(() => {
			terminalTimers.delete(sessionId);
			const sessionState = workStatus.stateOf(sessionId);
			if (sessionState === "success" || sessionState === "error") {
				workStatus.clear(sessionId);
				turnFlags.delete(sessionId);
				lastTodoText.delete(sessionId);
				toolsInFlight.delete(sessionId);
				publishWorkStatus();
			}
		}, TERMINAL_KEEP_MS);
		terminalTimers.set(sessionId, t);
	};
	/** Один ожидающий таймер на сеанс (Если один и тот же сеанс завершается непрерывно, будет сохранен только последний сеанс.: «Последний пришел» переопределяет «первым пришел», Та же семантика, что и для однослотового кадра) */
	const notifyActivityTimers = new Map();
	/** Запланируйте таймер люка: Нажимайте на этот кадр только тогда, когда будет подтверждено, что точка свободна. */
	const scheduleCompletionNotify = (sessionId, event) => {
		const replyText = lastReplyText.get(sessionId);
		lastReplyText.delete(sessionId);
		const prev = notifyActivityTimers.get(sessionId);
		if (prev !== void 0) clearTimeout(prev);
		notifyActivityTimers.set(sessionId, setTimeout(() => {
			notifyActivityTimers.delete(sessionId);
			(async () => {
				if (await hasRunningWork(ctx, sessionId)) return;
				const frame = reduceNotifyFrame(event, replyText);
				if (frame) pushNotifyFrame(withSessionId(frame, sessionId));
			})();
		}, ACTIVITY_GATE_DELAY_MS));
	};
	return {
		pushNotifyFrame,
		turnFlags,
		terminalTimers,
		lastTodoText,
		lastReplyText,
		toolsInFlight,
		cancelTerminalCleanup,
		scheduleTerminalCleanup,
		notifyActivityTimers,
		scheduleCompletionNotify
	};
}

//#endregion
//#region src/host/lock.ts
const LOCK_DEFAULT_TTL_MS = 2 * 60 * 1e3;
const LOCK_MIN_TTL_MS = 1 * 1e3;
const LOCK_MAX_TTL_MS = 30 * 60 * 1e3;
/** cause → Предложение, которое могут прочитать другие (в квитанции message; reason — тот, который читается машиной).  */
const CAUSE_TEXT = {
	expired: "Срок оккупации истек (Несвоевременное продление)",
	released: "Оккупация освобождена",
	preempted: "Профессия перешла к пользователю (Перетащите/Нажмите 2/Скрыть/Закрыть)",
	unknown: "lock не является действующим на данный момент номером профессии."
};
/** ttl Описание законности (На уровнях маршрутизации и принятия решений действуют одни и те же правила., Чтобы избежать искажений в двух местах Конечное число между).  */
const TTL_TEXT = `ttl должно быть ${LOCK_MIN_TTL_MS}~${LOCK_MAX_TTL_MS} Валера 51 (миллисекунды)`;
function normalizeLockTtl(ttl, fallback) {
	if (ttl === void 0 || ttl === null) return fallback;
	if (typeof ttl !== "number" || !Number.isFinite(ttl)) return null;
	if (ttl < LOCK_MIN_TTL_MS || ttl > LOCK_MAX_TTL_MS) return null;
	return ttl;
}
/** lockId Нормализация: По умолчанию 3 / null → пустая строка (= Не дано, Выберите новый путь); нестроковое → null (Незаконно). 
*  Кнопка пустой строки«Не дано»Обработка является преднамеренной (и image / url соответствует нестандартному калибру).  */
function normalizeLockId(v) {
	if (v === void 0 || v === null) return "";
	if (typeof v !== "string") return null;
	return v.trim();
}
var LockStore = class {
	constructor(opts) {
		this.locks = new Map();
		this.tombstones = new Map();
		this.seq = 0;
		this.now = opts?.now ?? Date.now;
		this.onChange = opts?.onChange ?? (() => {});
	}
	/**
	* В настоящее время занято (Срок действия ленивого решения истек). На этом этапе оно не будет считаться отсутствующим.: Очистить записи, Отметьте надгробие, Синхронизировать листья один раз. 
	*
	* Метод чтения намеренно имеет побочный эффект: Листья — единственный сигнал, видимый стороне рендеринга., На стороне хоста нет таймера——
	* Вызовите этот метод один раз из любой конечной точки действия или внутреннего источника., Блокировки с истекшим сроком действия будут сняты и записаны правдиво. S; Меня никто ни разу не настраивал, 
	* Сторона рендеринга также нажмет кнопку expiresAt Снимите стазис самостоятельно. 
	*/
	current(petId) {
		const rec = this.locks.get(petId);
		if (rec === void 0) return null;
		if (this.now() < rec.expiresAt) return rec;
		this.drop(petId, rec, "expired");
		return null;
	}
	/** Этот питомец в настоящее время занят- (Внутренние автоматические источники хоста используют это для принятия решения о пропуске; Тоже лень судить, срок действия истек).  */
	locked(petId) {
		return this.current(petId) !== null;
	}
	/**
	* Занят ли в данный момент какие-либо питомцы (Тест / Для наблюдения, То же, что и ./state Валера waiterCount). 
	*
	* Никто на производственном пути его не настраивал: Два глобальных сегмента будут заблокированы во время оккупации (sections.balance / sections.workStatus)Да 3
	* У всех питомцев одна копия., Если хост пропускает запись, он также отключит звук других питомцев., Таким образом, эти два места изменены, чтобы игнорироваться стороной рендеринга в соответствии с домашним животным.. 
	*/
	anyLocked() {
		for (const petId of [...this.locks.keys()]) if (this.current(petId) !== null) return true;
		return false;
	}
	/**
	* Контроль доступа для конечных точек действий (/anim, /broadcast, /position, /throw, /bubble/clear поделился). 
	*
	* Когда замка нет, он делится на две строки в зависимости от того, пронумерован он или нет.: Не принес → Релиз (В обычных условиях без занятий, Существующему абоненту не нужно менять слово); 
	* Я принёс номер, но не смог найти замок. → lock-lost. С номером это означает, что звонивший думает, что у него еще на руках, Выпуск в это время эквивалентен выпуску«Вы блокируете
	* Потерян»Тихо стереть, Он подумает, что шоу все еще продолжается.. cause Взято с надгробия., Никогда не строил замок unknown. 
	*/
	gate(petId, provided) {
		const rec = this.current(petId);
		if (rec !== null) {
			if (provided && provided === rec.lockId) return { ok: true };
			if (!provided) return {
				ok: false,
				reason: "lock-required",
				message: "Этот настольный питомец в настоящее время занят, Надо принести lock=<lockId>"
			};
			return {
				ok: false,
				reason: "lock-lost",
				cause: "unknown",
				message: CAUSE_TEXT.unknown
			};
		}
		if (!provided) return { ok: true };
		const cause = this.causeOf(petId, provided);
		return {
			ok: false,
			reason: "lock-lost",
			cause,
			message: CAUSE_TEXT[cause]
		};
	}
	/**
	* Получить блокировку / Продление (Два в одном: `lockId` Если вы дадите его, он будет продлен., Если не отдашь, то будет новый.; Истинное представление openapi.yaml). 
	*
	* «Да 2 id + На данный момент блокировки нет»Всегда сообщать об ошибке, Никакого воскрешения: Срок действия истек / был выпущен / После вытеснения используйте старый номер для продления, Не могу пойти по этой дороге
	* Восстановить замок——Иначе«Я потерял свой замок»Это дело будет тихо удалено, Держатель замка подумает, что шоу все еще продолжается.. 
	*/
	acquire(args) {
		const { petId } = args;
		const renewId = normalizeLockId(args.lockId);
		if (renewId === null) return {
			ok: false,
			reason: "bad-request",
			message: "lockId должно быть строкой"
		};
		const rec = this.current(petId);
		if (renewId) {
			if (rec === null || rec.lockId !== renewId) {
				const cause = rec === null ? this.causeOf(petId, renewId) : "unknown";
				return {
					ok: false,
					reason: "lock-lost",
					cause,
					message: CAUSE_TEXT[cause]
				};
			}
			const ttl$1 = normalizeLockTtl(args.ttl, rec.ttl);
			if (ttl$1 === null) return {
				ok: false,
				reason: "bad-request",
				message: TTL_TEXT
			};
			rec.ttl = ttl$1;
			rec.expiresAt = this.now() + ttl$1;
			this.onChange(petId, {
				locked: true,
				expiresAt: rec.expiresAt
			});
			return {
				ok: true,
				petId,
				lockId: rec.lockId,
				expiresAt: rec.expiresAt,
				renewed: true
			};
		}
		if (rec !== null) return {
			ok: false,
			reason: "locked",
			expiresAt: rec.expiresAt,
			message: "Этот настольный питомец уже занят"
		};
		const ttl = normalizeLockTtl(args.ttl, LOCK_DEFAULT_TTL_MS);
		if (ttl === null) return {
			ok: false,
			reason: "bad-request",
			message: TTL_TEXT
		};
		const record = {
			lockId: this.newId(),
			ttl,
			expiresAt: this.now() + ttl
		};
		this.locks.set(petId, record);
		this.tombstones.delete(petId);
		this.onChange(petId, {
			locked: true,
			expiresAt: record.expiresAt
		});
		return {
			ok: true,
			petId,
			lockId: record.lockId,
			expiresAt: record.expiresAt,
			renewed: false
		};
	}
	/**
	* Релиз 2. Выберите одну из двух форм: `lockId` = Держатель замка заканчивает (cause: released), 
	* `force: true` = Конец рендеринга перетаскивается пользователем / Нажмите 2 / Скрыть / Регулировка времени закрытия (cause: preempted). 
	*
	* Идемпотент: Возвращается, когда в данный момент нет блокировки. ok (released: false)——«Заставить замок исчезнуть»Это намерение было установлено в пустом состоянии; 
	* Но есть замок lockId При отсутствии совпадения необходимо сообщить об ошибке (Не теряйте чужой замок), Это единственный способ освободиться, и он не удастся.. 
	* force Только строгие true: Свободный калибр будет серьезно относиться к дезинформации, Цена — снятие чужих замков. 
	*/
	release(args) {
		const { petId } = args;
		const force = args.force === true;
		const releaseId = normalizeLockId(args.lockId);
		if (releaseId === null) return {
			ok: false,
			reason: "bad-request",
			message: "lockId должно быть строкой"
		};
		if (force && releaseId) return {
			ok: false,
			reason: "bad-request",
			message: "lockId и force Могу дать только один"
		};
		if (!force && !releaseId) return {
			ok: false,
			reason: "bad-request",
			message: "lockId или force Должен дать один Полный адрес"
		};
		const rec = this.current(petId);
		if (rec === null) return {
			ok: true,
			petId,
			released: false
		};
		if (!force && rec.lockId !== releaseId) return {
			ok: false,
			reason: "lock-lost",
			cause: "unknown",
			message: CAUSE_TEXT.unknown
		};
		this.drop(petId, rec, force ? "preempted" : "released");
		return {
			ok: true,
			petId,
			released: true
		};
	}
	/** Удалить все профессии (Путь удаления плагина): Иначе 2, Стороне рендеринга приходится ждать. TTL Стационарное состояние будет снято при достижении точки..  */
	releaseAll() {
		for (const petId of [...this.locks.keys()]) {
			const rec = this.locks.get(petId);
			if (rec !== void 0) this.drop(petId, rec, "released");
		}
	}
	/** Снимите замок и отметьте надгробие (Единственный выход для смены статуса: Релиз 2 / Преимущественное вытеснение / Уберите его, если срок его действия истек, Убедитесь, что листья и надгробия не пропущены.).  */
	drop(petId, rec, cause) {
		this.locks.delete(petId);
		this.tombstones.set(petId, {
			lockId: rec.lockId,
			cause
		});
		this.onChange(petId, { locked: false });
	}
	/** Запрос надгробия: Если число совпадает, верните ему исходное значение. cause, Иначе unknown (Неправильный номер / Никогда).  */
	causeOf(petId, lockId) {
		const stone = this.tombstones.get(petId);
		return stone !== void 0 && stone.lockId === lockId ? stone.cause : "unknown";
	}
	/** новый номер: `lk-<время 236>-<Приращение36>` (и ./playback Валера playbackId Тот же набор, Гарантируется уникальность только в пределах одного запуска.).  */
	newId() {
		return "lk-" + this.now().toString(36) + "-" + (++this.seq).toString(36);
	}
};

//#endregion
//#region src/host/plugin/pet-lookup.ts
function createPetLookup(deps) {
	const { configPaths, state } = deps;
	const lock = new LockStore({ onChange: (petId, data) => state.writePet(petId, "lock", data) });
	const pose = new PoseStore();
	const sleep = new SleepStore({ onChange: (petId, data) => state.writePet(petId, "sleep", data) });
	/** Строка отказа от сна в этой записи. Линии можно настроить только с одним источником (Значение по умолчанию находится в assets/config.jsonc, Уровень слияния отвечает за резервный вариант); 
	*  Пустой пул указывает на повреждение конфигурации., Вернуться в это время undefined, Я лучше промолчу, чем скопирую еще одну копию кода..  */
	const refuseText = (petId) => {
		try {
			const found = findPetInstance(readAllConfig(configPaths), petId);
			return pickSleepText(sleepTextsOf(found?.conf ?? {}).refuse);
		} catch {
			return void 0;
		}
	};
	/**
	* Врата сна (Ручное срабатывание доступно для сторонних вызовов): спит → Проиграйте строку отклонения и вернитесь. `sleeping`; В противном случае верните null. 
	*
	* Уступить дорогу, удерживая замок: При разблокировке питомцы будут будиться первыми., Не могу попасть сюда при обычных обстоятельствах.; Держи это«Блокировка выхода перед возвратом на сторону рендеринга»
	* Краткое содержание конкурса (Хост принял блокировку, Статус завершения рендеринга еще не достигнут). 
	* Отказ писать строки `say` и 2 `anim: false`——Не менять анимацию во время сна, Только лопающиеся пузыри. 
	*/
	const sleepBlocked = (petId) => {
		if (!sleep.sleeping(petId)) return null;
		if (lock.locked(petId)) return null;
		const text = refuseText(petId);
		if (text !== void 0) state.writePet(petId, "say", {
			text,
			anim: false
		});
		return failResult("sleeping", "Домашний питомец спит, Сначала разбуди его Проверка уровня параметра");
	};
	/**
	* `?surface=` Валера 52 (По умолчанию 3 / Незаконно → `bad-request`). перед чтением диска: Запросы, которые должны завершиться неудачно, не касаются диска; 
	* Если параметр принят, будет дано суженное значение.. 
	*/
	const surfaceParam = (params) => {
		const want = normalizeSurface(params.get("surface"));
		if (want !== null) return {
			ok: true,
			want
		};
		return {
			ok: false,
			res: failResult("bad-request", SURFACE_TEXT)
		};
	};
	/**
	* `?surface=` с этим питомцем Проверка выравнивания `display` Валера 53: Не удовлетворен → `pet-not-displayed`, и поместите фактическое display
	* Возврат к вызывающему абоненту без изменений; Отпущено обратно null. 
	* Это предварительная проверка, Не распространяется лично——Инструкции по-прежнему записываются на тот же лист, Содержимое на обоих концах полностью согласовано. 
	*/
	const surfaceMismatch = (pet, petId, want) => {
		const display = String(pet.display ?? "");
		if (displayCovers(want, display)) return null;
		return failResult("pet-not-displayed", petId + " - " + display + ", Не удовлетворен surface=" + want, { display });
	};
	/**
	* После решающей функции surface Проверка (/anim, /broadcast, /bubble/clear, /position, /throw поделился): 
	* Эти предметы pet Анализ находится в соответствующих модулях принятия решений., Итак, нажмите petId Проверьте экземпляр еще раз display. 
	* Позиция и lockBlocked последовательный——все после функции решения, до возникновения побочных эффектов, Порядок«body → pet → surface → блокировка». 
	*/
	const surfaceBlocked = (cfg, petId, params) => {
		const p = surfaceParam(params);
		if (!p.ok) return p.res;
		return surfaceMismatch(findPetInstance(cfg, petId)?.pet ?? {}, petId, p.want);
	};
	/**
	* Уровень маршрутизации pet Анализ параметров (/lock, /lock/release, /whisper, /chat Использовать; Тот же набор проверок для остальных конечных точек действия
	* Живите в соответствующих модулях принятия решений, Тот же калибр 3): Обязательно и должно существовать. 
	*
	* Об этих двух типах сбоев сообщается отдельно.: Не дано / пустая строка → `pet-required`; задан, но отсутствует в конфигурации. → `unknown-pet`. 
	* Никогда не возвращаться к первому пункту в списке по умолчанию——Точка сброса будет зависеть от пользователя /pet Смещение операции, Не сообщать о сбое, Третьи лица не могут предсказать. 
	*
	* `cfg` Пропустить ленивое чтение: pet Не нужно прикасаться к диску, если строка пуста (routes.test.ts Валера«Конфигурация недоступна»Утверждения закрепляются этим приказом). 
	* `opts.surface` Включайте только те конечные точки, которые создают эффекты, видимые на стороне рендеринга.; /lock/release и /chat Валера GET Не открыто——
	* Выпуск всегда должен быть успешным, Чтение памяти не имеет никакого отношения к тому, на каком конце оно отображается.. 
	*/
	const requirePet = (params, cfg, opts) => {
		const fail = (reason, message) => ({
			ok: false,
			res: failResult(reason, message)
		});
		const petId = String(params.get("pet") ?? "").trim();
		if (!petId) return fail("pet-required", "Не указан питомец: укажите, с каким питомцем выполнить действие");
		let want = null;
		if (opts?.surface === true) {
			const p = surfaceParam(params);
			if (!p.ok) return {
				ok: false,
				res: p.res
			};
			want = p.want;
		}
		const found = findPetInstance(cfg(), petId);
		if (!found) return fail("unknown-pet", "Питомец не найден: " + petId);
		if (want !== null) {
			const mismatch = surfaceMismatch(found.pet, petId, want);
			if (mismatch) return {
				ok: false,
				res: mismatch
			};
		}
		return {
			ok: true,
			petId,
			entry: found.entry,
			conf: found.conf,
			pet: found.pet
		};
	};
	/**
	* Контроль доступа по занятости для конечных точек действий (/anim, /broadcast, /position, /throw, /bubble/clear поделился): Отпущено обратно null. 
	* Нажмите при разблокировке«Ты принес- lock»Отвлечение: Не принес → Релиз (Никаких изменений для существующих абонентов); Принес, но не нашел → `lock-lost`. 
	* Позиция после функции принятия решения: petId Сначала вам нужно его проанализировать, чтобы знать, какой замок питомца спрашивать., И побочных эффектов на тот момент не было. 
	*/
	const lockBlocked = (petId, params) => {
		const g = lock.gate(petId, String(params.get("lock") ?? ""));
		if (g.ok) return null;
		return failResult(g.reason, g.message, g.reason === "lock-lost" ? { cause: g.cause } : void 0);
	};
	return {
		lock,
		pose,
		sleep,
		sleepBlocked,
		sleepRefusalText: refuseText,
		surfaceBlocked,
		requirePet,
		lockBlocked
	};
}

//#endregion
//#region src/host/plugin/download-report.ts
function createDownloadReport(deps) {
	const { EXTERNAL_WORK_SESSION, nextExternalWorkSeq, publishWorkStatus, workStatus } = deps;
	/** Electron Время хранения конечного слота журнала загрузок (ms): Достаточно, чтобы ясно видеть«Готово / не удалось», Не позволяйте этому журналу быть закрытым навсегда
	*  Последующий реальный рабочий статус (Окончательный файл состояния также будет 10s Автоматически сворачивать пузырьки).  */
	const DOWNLOAD_SLOT_CLEAR_MS = 12 * 1e3;
	let downloadSlotTimer = null;
	/**
	* Напишите сообщение Electron Загрузить лог в рабочее состояние: У пользователей настольных компьютеров нет консоли, Это единственный способ увидеть«Что происходит на заднем плане-»место. 
	* Заимствовать внешний слот записи `api` (Нет новых дополнений section); Сначала setState Опять setTask (Когда запись не существует setTask Вернуться напрямую false), 
	* seq необходимо увеличить (То же снаряжение и seq Когда не обновляется setState короткое замыкание), Кнопка копирайтинга TASK_TEXT_MAX Усечь. 
	*/
	const reportDownload = (text, state, terminal = false) => {
		const points = Array.from(text);
		const task = points.length > TASK_TEXT_MAX ? `${points.slice(0, TASK_TEXT_MAX).join("")}…` : text;
		workStatus.setState(EXTERNAL_WORK_SESSION, state, nextExternalWorkSeq());
		workStatus.setTask(EXTERNAL_WORK_SESSION, task);
		publishWorkStatus();
		if (!terminal) return;
		if (downloadSlotTimer !== null) clearTimeout(downloadSlotTimer);
		downloadSlotTimer = setTimeout(() => {
			downloadSlotTimer = null;
			if (workStatus.clear(EXTERNAL_WORK_SESSION)) publishWorkStatus();
		}, DOWNLOAD_SLOT_CLEAR_MS);
		downloadSlotTimer.unref?.();
	};
	/** Остановить ожидающий таймер очистки слота (Вызывается при удалении плагина).  */
	const stopDownloadSlotTimer = () => {
		if (downloadSlotTimer !== null) {
			clearTimeout(downloadSlotTimer);
			downloadSlotTimer = null;
		}
	};
	return {
		reportDownload,
		stopDownloadSlotTimer
	};
}

//#endregion
//#region src/host/plugin/work-status-bridge.ts
function createWorkStatusBridge(deps) {
	const { state, workStatus, EXTERNAL_WORK_SESSION } = deps;
	const WORK_STATE_GAP_MS = 5e3;
	let publishedWork = "\0";
	let publishedState = null;
	let publishedWorkAt = 0;
	let workFlushTimer = null;
	const publishWorkStatus = () => {
		const snap = workStatus.snapshot();
		const key = String(snap.state) + "\0" + String(snap.task) + "\0" + String(snap.sessionId ?? "");
		if (key === publishedWork) return;
		const busyFlip = publishedState === "working" && snap.state === "result";
		const wait = WORK_STATE_GAP_MS - (Date.now() - publishedWorkAt);
		if (busyFlip && wait > 0) {
			workFlushTimer ?? (workFlushTimer = setTimeout(() => {
				workFlushTimer = null;
				publishWorkStatus();
			}, wait));
			return;
		}
		if (workFlushTimer !== null) {
			clearTimeout(workFlushTimer);
			workFlushTimer = null;
		}
		publishedWork = key;
		publishedState = snap.state;
		publishedWorkAt = Date.now();
		const sessionId = snap.sessionId === null || snap.sessionId === EXTERNAL_WORK_SESSION ? null : snap.sessionId;
		let workVisual;
		try {
			const binding = WORK_STATUS_BINDINGS[snap.state];
			if (binding) workVisual = reactionPicker().choose(snap.task || snap.state, { bindingId: binding });
		} catch {}
		state.writeSection("workStatus", {
			state: snap.state,
			task: snap.task,
			sessionId,
			...workVisual ? { visual: workVisual } : {}
		});
	};
	/** Остановить таймер ожидания записи (Вызывается при удалении плагина).  */
	const stopWorkStatusFlush = () => {
		if (workFlushTimer !== null) {
			clearTimeout(workFlushTimer);
			workFlushTimer = null;
		}
	};
	return {
		publishWorkStatus,
		stopWorkStatusFlush
	};
}

//#endregion
//#region src/host/todo/policy.ts
const MINUTE_MS = 60 * 1e3;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Уровень напоминания до истечения срока действия: `[По крайней мере, сколько миллисекунд осталось, Интервал напоминания]`, Сопоставление от широкого к узкому.  */
const AHEAD_STEPS = [
	[3 * DAY_MS, DAY_MS],
	[DAY_MS, 12 * HOUR_MS],
	[6 * HOUR_MS, 4 * HOUR_MS],
	[HOUR_MS, HOUR_MS],
	[15 * MINUTE_MS, 20 * MINUTE_MS],
	[0, 5 * MINUTE_MS]
];
/** Интервал напоминания после истечения срока действия: 1 дней 2 30 каждую минуту, В течение недели 6 Раз в час, Я больше не буду тебя беспокоить, сколько бы времени это ни заняло..  */
const OVERDUE_FRESH_INTERVAL_MS = 30 * MINUTE_MS;
const OVERDUE_OLD_INTERVAL_MS = 6 * HOUR_MS;
/** Если срок просрочен на такой длительный срок, напоминаний больше не будет. (Дела остаются в списке, Подождите, пока пользователь справится с этим самостоятельно).  */
const OVERDUE_STOP_MS = 7 * DAY_MS;
/** Никаких напоминаний, пока не пройдет очень много времени до истечения срока действия.: Не стоит думать о вещах, которые появятся через месяц.  */
const AHEAD_START_MS = 7 * DAY_MS;
/** Напоминание о максимальной длине цитат в копирайтинге (кодовая точка): Пузырь не может поместиться в весь элемент списка дел..  */
const REMINDER_TEXT_MAX = 18;
function reminderIntervalMs(remainingMs) {
	if (remainingMs <= 0) {
		const overdueBy = -remainingMs;
		if (overdueBy >= OVERDUE_STOP_MS) return Number.POSITIVE_INFINITY;
		return overdueBy >= DAY_MS ? OVERDUE_OLD_INTERVAL_MS : OVERDUE_FRESH_INTERVAL_MS;
	}
	if (remainingMs > AHEAD_START_MS) return Number.POSITIVE_INFINITY;
	for (const [minRemaining, interval] of AHEAD_STEPS) if (remainingMs >= minRemaining) return interval;
	return 5 * MINUTE_MS;
}
function nextReminderAt(todo, now) {
	if (todo.done || todo.dueAt === null) return null;
	const intervalNow = reminderIntervalMs(todo.dueAt - now);
	if (!Number.isFinite(intervalNow)) return null;
	if (todo.lastRemindedAt !== null) return todo.lastRemindedAt + intervalNow;
	const remainingAtCreation = todo.dueAt - todo.createdAt;
	if (remainingAtCreation > AHEAD_START_MS) return todo.createdAt + intervalNow;
	const intervalAtCreation = reminderIntervalMs(remainingAtCreation);
	const step = Math.min(Number.isFinite(intervalAtCreation) ? intervalAtCreation : 0, Math.max(0, remainingAtCreation));
	return todo.createdAt + step;
}
function pickReminder(todos, now) {
	let best = null;
	for (const todo of todos) {
		const at = nextReminderAt(todo, now);
		if (at === null || at > now) continue;
		if (best === null || at < best.at) {
			best = {
				todo,
				at
			};
			continue;
		}
		if (at === best.at) {
			const todoDue = todo.dueAt ?? Number.POSITIVE_INFINITY;
			const bestDue = best.todo.dueAt ?? Number.POSITIVE_INFINITY;
			if (todoDue < bestDue) best = {
				todo,
				at
			};
		}
	}
	return best;
}
function spanText(ms) {
	const minutes = Math.max(1, Math.round(Math.abs(ms) / MINUTE_MS));
	if (minutes < 60) return `${minutes}минут`;
	const hours = Math.max(1, Math.round(minutes / 60));
	if (hours < 24) return `${hours}часов`;
	return `${Math.max(1, Math.round(hours / 24))}дней`;
}
function truncateTodoText(text, max) {
	const chars = Array.from(text);
	return chars.length <= max ? text : chars.slice(0, max).join("") + "…";
}
function reminderText(todo, now) {
	const label = truncateTodoText(todo.text, REMINDER_TEXT_MAX);
	const dueAt = todo.dueAt ?? now;
	if (dueAt <= now) {
		if (now - dueAt < MINUTE_MS) return `«${label}»Пришло время, Не забудьте обработать Срок действия`;
		return `«${label}»истек 2${spanText(now - dueAt)}Ла, Не забудьте обработать Срок действия`;
	}
	return `«${label}»Также 3${spanText(dueAt - now)}Самое время`;
}

//#endregion
//#region src/host/plugin/todo-reminders.ts
/** Интервал поиска патруля (ms): Чем кратчайший интервал напоминания (5 минут)Всего на одну передачу вниз, Не нужно быть более плотным.  */
const TICK_MS = 60 * 1e3;
/** Время пребывания всплывающего напоминания (ms): чем по умолчанию 10 Еще немного, То, что вы должны, стоит посмотреть дважды..  */
const BUBBLE_DURATION_MS = 15 * 1e3;
function pickReminderSpeaker(pets, isLocked, isSleeping = () => false) {
	let desktopOnly = null;
	for (const pet of pets) {
		const petId = String(pet.id ?? "");
		if (petId === "") continue;
		if (pet.display === "none") continue;
		if (isLocked(petId)) continue;
		if (isSleeping(petId)) continue;
		if (pet.display === "web" || pet.display === "both") return petId;
		desktopOnly ?? (desktopOnly = petId);
	}
	return desktopOnly;
}
async function tickTodoReminders(deps) {
	if (deps.hasListener !== void 0 && !deps.hasListener()) return;
	const now = deps.now?.() ?? Date.now();
	const due = pickReminder(await deps.todos.list(), now);
	if (due === null) return;
	const pets = deps.effectivePetList();
	const speaker = pickReminderSpeaker(pets, (petId) => deps.lock.locked(petId), (petId) => deps.isSleeping?.(petId) ?? false);
	if (speaker === null) return;
	const display = String(pets.find((pet) => String(pet.id ?? "") === speaker)?.display ?? "");
	const voiceTo = deps.isVoiceTodoEnabled() ? pickVoiceSurface(display) : null;
	deps.state.writePet(speaker, "say", {
		text: reminderText(due.todo, now),
		duration: BUBBLE_DURATION_MS,
		...voiceTo ? { voiceTo } : {}
	});
	await deps.todos.markReminded(due.todo.id, now);
	const remainingSec = due.todo.dueAt === null ? 0 : Math.round((due.todo.dueAt - now) / 1e3);
	deps.log.info(`[dsh-pet] Напоминание о делах todo=${due.todo.id} pet=${speaker} Осталось=${remainingSec}s`);
}
function registerTodoReminders(deps) {
	const { ctx, effectivePetList, isVoiceTodoEnabled, lock, log, sleep, state, todos, waiterCount } = deps;
	/** Один выстрел: Записываться только в случае неудачи, Не позволяйте циклу останавливаться.  */
	const tick = async () => {
		try {
			await tickTodoReminders({
				effectivePetList,
				hasListener: () => waiterCount() > 0,
				isSleeping: (petId) => sleep.sleeping(petId),
				isVoiceTodoEnabled,
				lock,
				log,
				state,
				todos
			});
		} catch (error) {
			log.warn("[dsh-pet] Напоминание о делах не удалось: " + (error instanceof Error ? error.message : String(error)));
		}
	};
	ctx.effect(() => {
		let disposed = false;
		let timer = null;
		/** Запланируйте съемку; После удаления он больше не будет стоять в очереди..  */
		function arm() {
			if (disposed) return;
			timer = setTimeout(() => void run(), TICK_MS);
		}
		/** Проведите один такт, а затем выстройте следующий такт.: Проверять один раз при запуске, не ждет первой точки.  */
		async function run() {
			timer = null;
			await tick();
			arm();
		}
		run();
		return () => {
			disposed = true;
			if (timer !== null) clearTimeout(timer);
		};
	}, "dsh-pet: todo reminders");
}

//#endregion
//#region src/host/balance/providers/deepseek-official.ts
const DEEPSEEK_OFFICIAL_PROVIDER_ID = "deepseek-official";
const deepseekOfficial = {
	id: DEEPSEEK_OFFICIAL_PROVIDER_ID,
	name: "DeepSeek Официальный",
	credential: {
		mode: "ref",
		ref: "DEEPSEEK_API_KEY"
	},
	timeoutMs: QUERY_BUDGET_MS,
	async fetch({ key, provider }) {
		const res = await fetchWithRetry("https://api.deepseek.com/user/balance", key);
		if (!res.ok) throw new Error("deepseek balance HTTP " + res.status);
		const body = await res.json();
		const infos = body?.balance_infos;
		if (!Array.isArray(infos) || infos.length === 0) throw new Error("dsh-pet: deepseek balance Ответ отсутствует balance_infos");
		const wallets = infos.map((raw) => {
			const w = obj(raw) ?? {};
			const currency = str$1(w.currency, "currency");
			const fullBalance = deepseekFullBalance(currency);
			return {
				currency,
				total: str$1(w.total_balance, "total_balance"),
				granted: str$1(w.granted_balance, "granted_balance"),
				toppedUp: str$1(w.topped_up_balance, "topped_up_balance"),
				...fullBalance === void 0 ? {} : { fullBalance }
			};
		});
		return {
			ok: true,
			provider,
			shape: "money",
			data: {
				wallets,
				tier: deepseekPricingTier()
			}
		};
	}
};
function ensureDeepseekOfficialProvider() {
	if (resolveBalanceProvider(DEEPSEEK_OFFICIAL_PROVIDER_ID)) return;
	registerBalanceProvider(deepseekOfficial);
}

//#endregion
//#region src/host/balance/providers/opencode-go.ts
const OPENCODE_GO_PROVIDER_ID = "opencode-go";
/** Каждое окно имеет полную квоту (USD): прокрутка 12, Чжоу 30, месяц 60; Интерфейс не возвращается, — бизнес-константа.  */
const QUOTA_USD = {
	rolling: 12,
	weekly: 30,
	monthly: 60
};
/** Отображаемое имя прокручивающегося окна.: Этот поставщик услуг 2 5 часов.  */
const ROLLING_LABEL = "5h";
const opencodeGo = {
	id: OPENCODE_GO_PROVIDER_ID,
	name: "opencode Go",
	credential: {
		mode: "ref",
		ref: "OPENCODE_GO_API_KEY"
	},
	timeoutMs: QUERY_BUDGET_MS,
	async fetch({ key, provider }) {
		const res = await fetchWithRetry("https://opencode.ai/zen/go/v1/usage", key);
		if (!res.ok) throw new Error("opencode usage HTTP " + res.status);
		const body = await res.json();
		const usage = body?.usage;
		if (!usage || typeof usage !== "object") throw new Error("dsh-pet: opencode usage Ответ отсутствует usage");
		const u = usage;
		const rolling = u.rolling, weekly = u.weekly, monthly = u.monthly;
		if (!rolling || !weekly || !monthly) throw new Error("dsh-pet: opencode usage Ответ на отсутствие окна");
		return {
			ok: true,
			provider,
			shape: "windows",
			data: {
				rolling: num(rolling.percent, "rolling.percent"),
				weekly: num(weekly.percent, "weekly.percent"),
				monthly: num(monthly.percent, "monthly.percent"),
				rollingCapUsd: QUOTA_USD.rolling,
				weeklyCapUsd: QUOTA_USD.weekly,
				monthlyCapUsd: QUOTA_USD.monthly,
				rollingLabel: ROLLING_LABEL,
				rollingResetsAt: str$1(rolling.resetsAt, "rolling.resetsAt"),
				weeklyResetsAt: str$1(weekly.resetsAt, "weekly.resetsAt"),
				monthlyResetsAt: str$1(monthly.resetsAt, "monthly.resetsAt")
			}
		};
	}
};
function ensureOpencodeGoProvider() {
	if (resolveBalanceProvider(OPENCODE_GO_PROVIDER_ID)) return;
	registerBalanceProvider(opencodeGo);
}

//#endregion
//#region src/host/voice/builtin-deepseek-asr.ts
const DEEPSEEK_ASR_PROVIDER_ID = "deepseek";
/** Официальный адрес интерфейса; Загрузите весь раздел, Вернуть весь абзац, Потоковая передача не поддерживается..  */
const ASR_ENDPOINT = "https://api.deepseek.com/v1/tools/asr";
function createDeepseekAsrProvider(deps) {
	return {
		id: DEEPSEEK_ASR_PROVIDER_ID,
		name: "DeepSeek",
		timeoutMs: 6e4,
		async transcribe({ audio, signal }) {
			const key = await deps.resolveKey();
			if (!key) throw new SpeechUnavailableError("DEEPSEEK_API_KEY is not configured");
			const form = new FormData();
			form.append("file", new Blob([audio], { type: "audio/wav" }), "speech.wav");
			const res = await fetch(ASR_ENDPOINT, {
				method: "POST",
				headers: { authorization: `Bearer ${key}` },
				body: form,
				signal
			});
			if (!res.ok) throw new Error(`deepseek asr HTTP ${res.status}`);
			const body = await res.json();
			if (typeof body?.text !== "string") throw new Error("deepseek asr returned invalid body");
			return body.text;
		}
	};
}
function ensureDeepseekAsrProvider(deps) {
	if (resolveSpeechProvider(DEEPSEEK_ASR_PROVIDER_ID)) return;
	registerSpeechProvider(createDeepseekAsrProvider(deps));
}
//#region Локальное распознавание Валеры (sherpa-onnx Whisper)
const VALERA_LOCAL_SPEECH_ID = "valera-local";
function ensureValeraLocalSpeechProvider(getEngine) {
	if (resolveSpeechProvider(VALERA_LOCAL_SPEECH_ID)) return;
	registerSpeechProvider({
		id: VALERA_LOCAL_SPEECH_ID,
		name: "Валера — локально (Whisper)",
		timeoutMs: 120000,
		async transcribe({ audio, signal }) {
			if (signal?.aborted) throw new Error("speech recognition cancelled");
			const engine = getEngine();
			if (!engine.status().asr) throw new SpeechUnavailableError("локальные модели распознавания не найдены");
			return await engine.transcribe(Buffer.from(audio), "ru");
		}
	});
}

//#endregion
//#region src/host/voice/builtin-dsh.ts
const DSH_SPEECH_PROVIDER_ID = "dsh";
/** Хост 4 `transcribe` Валера signal требуется 2, И необязательно в договоре: Используйте этот бесконечный сигнал, когда он недоступен.  */
const NEVER_ABORT = new AbortController().signal;
/**
* Доступные этапы готовности. 
*
* `standby` — ресурс готов, Подождите записи, чтобы разбудить движок——и 3 `ready` можно использовать немедленно; 
* Отдых (unprepared / downloading / failed / cancelled)действительно недоступен. 
*/
const USABLE_PHASES = new Set(["ready", "standby"]);
function createDshSpeechProvider(deps) {
	return {
		id: DSH_SPEECH_PROVIDER_ID,
		name: "DSH Голосовой плагин",
		async transcribe({ audio, signal }) {
			const speech = deps.speechToText();
			if (speech === void 0 || typeof speech.transcribe !== "function") throw new SpeechUnavailableError("host has no speech-to-text service");
			if (speech.listProviders().length === 0) throw new SpeechUnavailableError("host has no speech provider enabled");
			const providers$4 = speech.snapshot?.()?.providers ?? [];
			const isAnyUsable = providers$4.length === 0 || providers$4.some((item) => USABLE_PHASES.has(String(item.preparation?.phase)));
			if (!isAnyUsable) throw new SpeechUnavailableError("speech provider is not ready");
			const result = await speech.transcribe(speech.resolve({ audio }), signal ?? NEVER_ABORT);
			if (typeof result?.text !== "string") throw new Error("invalid transcript from host speech service");
			return result.text;
		}
	};
}
function ensureDshSpeechProvider(deps) {
	if (resolveSpeechProvider(DSH_SPEECH_PROVIDER_ID)) return;
	registerSpeechProvider(createDshSpeechProvider(deps));
}

//#endregion
//#region Valera: Silero-only TTS provider
function ensureSileroVoiceProvider() {
	if (resolveVoice(sileroVoiceId(SILERO_DEFAULT_SPEAKER))) return;
	registerVoiceProvider(createSileroVoiceProvider());
}

//#region src/host/voice/cache.ts
const CACHE_MAX_BYTES = 20 * 1024 * 1024;
const CACHE_MAX_FILES = 200;
const FORMAT_INFO = {
	mp3: {
		ext: ".mp3",
		mime: "audio/mpeg"
	},
	wav: {
		ext: ".wav",
		mime: "audio/wav"
	}
};
/** Расширения, которые будут учитываться при исключении; Один отсутствует, Такие файлы невозможно удалить..  */
const CACHED_EXTENSIONS = Object.values(FORMAT_INFO).map((info) => info.ext);
function cachePath(userRoot, key, format) {
	return join(userRoot, "voice-cache", key + FORMAT_INFO[format].ext);
}
function cacheKey(voiceId, rate, text) {
	return createHash("sha1").update(`${voiceId}\n${rate}\n${text}`).digest("hex");
}
async function ensureCacheDir(userRoot) {
	const dir = join(userRoot, "voice-cache");
	await mkdir(dir, { recursive: true });
	return dir;
}
async function pruneCache(dir, limits = {}) {
	const maxBytes = limits.maxBytes ?? CACHE_MAX_BYTES;
	const maxFiles = limits.maxFiles ?? CACHE_MAX_FILES;
	let names;
	try {
		names = await readdir(dir);
	} catch {
		return 0;
	}
	const entries = [];
	for (const name$1 of names) {
		if (!CACHED_EXTENSIONS.some((ext) => name$1.endsWith(ext))) continue;
		const file = join(dir, name$1);
		try {
			const info = await stat(file);
			entries.push({
				file,
				size: info.size,
				mtimeMs: info.mtimeMs
			});
		} catch {}
	}
	entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
	let totalBytes = entries.reduce((sum, entry) => sum + entry.size, 0);
	let totalFiles = entries.length;
	let removed = 0;
	for (const entry of entries) {
		if (totalBytes <= maxBytes && totalFiles <= maxFiles) break;
		try {
			await rm(entry.file, { force: true });
			removed += 1;
			totalBytes -= entry.size;
			totalFiles -= 1;
		} catch {}
	}
	return removed;
}

//#endregion
//#region src/host/voice/speak.ts
const MAX_TEXT_CHARS = 500;
const MAX_QUEUE = 3;
/** Выражение скорости речи: `+N%` или `-N%`.  */
const RATE_PATTERN = /^[+-]\d{1,3}%$/;
/** Нижний предел скорости речи (Процент).  */
const RATE_MIN_PERCENT = -50;
/** Верхняя граница скорости речи (Процент).  */
const RATE_MAX_PERCENT = 100;
/** Если очередь находится в очереди более указанного времени, она будет удалена до того, как наступит ваша очередь. (ms): Верхний предел результатов синтеза, чем у клиента (30s)Немного короче, Помимо этого, он уже сдался.  */
const STALE_WAIT_MS = 28e3;
/** Тело запроса на проверку; Только признавать `text` / `voice` / `rate` Три поля, Остальное игнорировать.  */
function parseSpeakInput(raw) {
	const body = raw && typeof raw === "object" ? raw : {};
	const text = typeof body.text === "string" ? body.text.trim() : "";
	if (!text) return {
		ok: false,
		message: "text is required"
	};
	if (text.length > MAX_TEXT_CHARS) return {
		ok: false,
		message: `text too long (max ${MAX_TEXT_CHARS} chars)`
	};
	const voice = body.voice;
	if (voice !== void 0 && typeof voice !== "string") return {
		ok: false,
		message: "voice must be a string"
	};
	const rate = body.rate === void 0 ? "+0%" : body.rate;
	if (typeof rate !== "string" || !RATE_PATTERN.test(rate)) return {
		ok: false,
		message: "rate must look like +0% or -10%"
	};
	const percent = Number(rate.slice(0, -1));
	if (!Number.isFinite(percent) || percent < RATE_MIN_PERCENT || percent > RATE_MAX_PERCENT) return {
		ok: false,
		message: `rate out of range (${RATE_MIN_PERCENT}%..+${RATE_MAX_PERCENT}%)`
	};
	const ratePercent = percent === 0 ? 0 : percent;
	return {
		ok: true,
		value: {
			text,
			rate: ratePercent,
			...voice === void 0 ? {} : { voice }
		}
	};
}
/** Для утверждения: Отбросить ветки и создавать их только здесь, Старайтесь не писать везде одно и то же предложение от руки..  */
function dropped() {
	return {
		ok: false,
		reason: "voice-busy",
		message: "queued too long, dropped"
	};
}
function isQueueStale(queuedMs, nowMs, waitMs = STALE_WAIT_MS) {
	return nowMs - queuedMs > waitMs;
}
/** дайте один Promise Установить тайм-аут; тайм-аут reject, Оригинал Promise не отменено (Поймите, что вам следует отказаться от обработки).  */
function withTimeout(task, timeoutMs) {
	return new Promise((resolve$1, reject) => {
		const timer = setTimeout(() => reject(new Error("voice provider timed out")), timeoutMs);
		timer.unref?.();
		task.then((value) => {
			clearTimeout(timer);
			resolve$1(value);
		}, (error) => {
			clearTimeout(timer);
			reject(error);
		});
	});
}
/**
* Сначала напишите `<target>.part` Еще раз измените имя: `target` — это полный файл после его появления.. 
*
* Иначе 2, При невозможности записи на диск останется непустая половина файла., Попадание в кэш определяет только«Файл существует и не пуст», 
* Эта половина аудио будет считаться действительным результатом и всегда будет обработана.. 
*/
async function writeAtomically(target, bytes) {
	const staging = `${target}.part`;
	try {
		await writeFile(staging, bytes);
		await rename(staging, target);
	} catch (error) {
		await rm(staging, { force: true }).catch(() => void 0);
		throw error;
	}
}
function createVoiceService(options) {
	const { userRoot, log, configuredVoice } = options;
	const staleWaitMs = options.staleWaitMs ?? STALE_WAIT_MS;
	/** Квота очереди занята (Тот, который работает).  */
	let queueUsed = 0;
	/** Серийная цепочка: Конец предыдущего (Успех или неудача)Затем наступает очередь следующего предмета..  */
	let chain = Promise.resolve();
	/** Поставить композицию в очередь в последовательную цепочку; Освобождение квоты независимо от успеха или неудачи.  */
	function enqueue(task) {
		queueUsed += 1;
		const run = chain.then(task, task);
		chain = run.then(() => void 0, () => void 0);
		return run.finally(() => {
			queueUsed -= 1;
		});
	}
	/** При попадании в кэш возвращается путь к файлу; Возвращен несуществующий или пустой файл. undefined.  */
	async function findCached(target) {
		try {
			const info = await stat(target);
			return info.isFile() && info.size > 0 ? target : void 0;
		} catch {
			return void 0;
		}
	}
	/** Запрос на подтверждение, Анализ тембра, Рассчитайте целевое размещение; Если какой-либо шаг не установлен, вывод будет выдан напрямую и может быть возвращен вызывающей стороне..  */
	function prepareCall(raw) {
		const parsed = parseSpeakInput(raw);
		if (!parsed.ok) return {
			ok: false,
			result: {
				ok: false,
				reason: "bad-request",
				message: parsed.message
			}
		};
		const { text, rate } = parsed.value;
		const limitedId = parsed.value.voice ?? configuredVoice?.();
		if (!limitedId) return {
			ok: false,
			result: {
				ok: false,
				reason: "bad-request",
				message: "voice is required"
			}
		};
		const resolved = resolveVoice(limitedId);
		if (!resolved) return {
			ok: false,
			result: {
				ok: false,
				reason: "bad-request",
				message: `voice not found: ${limitedId}`
			}
		};
		const format = resolved.provider.format ?? "mp3";
		return {
			ok: true,
			text,
			rate,
			resolved,
			format,
			target: cachePath(userRoot, cacheKey(limitedId, rate, text), format),
			contentType: FORMAT_INFO[format].mime
		};
	}
	/** Очередь 2, Синтез, Атомная капля; Неисправность сведена к завершению, Не выбрасывайте наружу.  */
	async function runSynthesis(call) {
		const { text, rate, resolved, target } = call;
		const { provider, voice } = resolved;
		const queue = { dropped: false };
		const queuedMs = Date.now();
		const startedMs = queuedMs;
		try {
			await enqueue(async () => {
				if (isQueueStale(queuedMs, Date.now(), staleWaitMs)) {
					queue.dropped = true;
					return;
				}
				const dir = await ensureCacheDir(userRoot);
				const timeoutMs = provider.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
				const bytes = await withTimeout(provider.synthesize({
					text,
					voice: voice.id,
					rate,
					signal: AbortSignal.timeout(timeoutMs)
				}), timeoutMs);
				if (bytes.length === 0) throw new Error("voice provider returned empty audio");
				await writeAtomically(target, bytes);
				await pruneCache(dir);
			});
		} catch (error) {
			log?.warn?.(`[dsh-pet] voice speak: failed chars=${text.length} voice=${resolved.limitedId} ms=${Date.now() - startedMs} reason=${error instanceof Error ? error.message : String(error)}`);
			return {
				ok: false,
				reason: "generate-error",
				message: "voice synthesis failed"
			};
		}
		if (queue.dropped) {
			log?.warn?.(`[dsh-pet] voice speak: dropped chars=${text.length} voice=${resolved.limitedId} queued=${Date.now() - queuedMs}ms`);
			return dropped();
		}
		log?.info?.(`[dsh-pet] voice speak: cache=miss chars=${text.length} voice=${resolved.limitedId} ms=${Date.now() - startedMs}`);
		return {
			ok: true,
			file: target,
			contentType: call.contentType
		};
	}
	async function speak(raw) {
		const call = prepareCall(raw);
		if (!call.ok) return call.result;
		const cached$2 = await findCached(call.target);
		if (cached$2) {
			log?.info?.(`[dsh-pet] voice speak: cache=hit chars=${call.text.length} voice=${call.resolved.limitedId}`);
			return {
				ok: true,
				file: cached$2,
				contentType: call.contentType
			};
		}
		if (queueUsed >= MAX_QUEUE) {
			log?.warn?.(`[dsh-pet] voice speak: queue full (max ${MAX_QUEUE}) chars=${call.text.length} voice=${call.resolved.limitedId}`);
			return {
				ok: false,
				reason: "voice-busy",
				message: "voice queue is full, retry later"
			};
		}
		return runSynthesis(call);
	}
	return {
		list: listCatalog,
		speak
	};
}

//#endregion
//#region src/host/voice/hear.ts
const MAX_AUDIO_BYTES = 7 * 1024 * 1024;
/** base64 буквальный: `Buffer.from` Декодирование очень свободное, Сначала заблокируйте грязные данные в соответствии с алфавитом и правилами завершения..  */
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
/**
* Тело запроса на проверку; Только признавать `audio` и `provider` Два поля, Остальное игнорировать. 
*
* @param raw - Разобранное тело запроса. 
* @returns Декодированные аудиобайты; Если какое-либо поле является недопустимым, описание может быть отправлено непосредственно вызывающему абоненту.. 
*/
function parseHearInput(raw) {
	const body = raw && typeof raw === "object" ? raw : {};
	const encoded = typeof body.audio === "string" ? body.audio.trim() : "";
	if (encoded === "") return {
		ok: false,
		message: "audio is required"
	};
	if (!BASE64_PATTERN.test(encoded) || encoded.replace(/=+$/, "").length % 4 === 1) return {
		ok: false,
		message: "audio must be base64"
	};
	const audio = new Uint8Array(Buffer.from(encoded, "base64"));
	if (audio.byteLength === 0) return {
		ok: false,
		message: "audio is empty"
	};
	if (audio.byteLength > MAX_AUDIO_BYTES) return {
		ok: false,
		message: `audio too large (max ${MAX_AUDIO_BYTES} bytes)`
	};
	const provider = body.provider;
	if (provider !== void 0 && (typeof provider !== "string" || provider.trim() === "")) return {
		ok: false,
		message: "provider must be a non-empty string"
	};
	return {
		ok: true,
		value: {
			audio,
			...provider === void 0 ? {} : { provider: provider.trim() }
		}
	};
}
/**
* Вложите распознавание с тайм-аутом и прерыванием вызывающего абонента., Схождение вывода к«значение или описание». 
*
* @param signal - Сигнал прерывания вызывающего абонента (Отключено). 
* @param timeoutMs - Ограничение времени ожидания. 
* @param task - Функция, которая фактически выполняет распознавание. 
* @returns Значение, присвоенное задаче, успешно; тайм-аут, Объяснение после классификации ошибок или отсутствия способностей. 
*/
async function withDeadline(signal, timeoutMs, task) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	timer.unref();
	const onAbort = () => controller.abort();
	signal?.addEventListener("abort", onAbort, { once: true });
	let onDeadline;
	const deadline = new Promise((_, reject) => {
		onDeadline = () => reject(new Error("speech transcription aborted"));
		controller.signal.addEventListener("abort", onDeadline, { once: true });
	});
	try {
		return {
			ok: true,
			value: await Promise.race([task(controller.signal), deadline])
		};
	} catch (error) {
		return {
			ok: false,
			unavailable: error instanceof SpeechUnavailableError,
			message: error instanceof Error ? error.message : String(error)
		};
	} finally {
		clearTimeout(timer);
		if (onDeadline !== void 0) controller.signal.removeEventListener("abort", onDeadline);
		signal?.removeEventListener("abort", onAbort);
	}
}
function createHearService(options) {
	return {
		list: listSpeechCatalog,
		async hear(raw, signal) {
			const parsed = parseHearInput(raw);
			if (!parsed.ok) return {
				ok: false,
				reason: "bad-request",
				message: parsed.message
			};
			const providerId = parsed.value.provider ?? options.configuredProvider?.();
			if (!providerId) return {
				ok: false,
				reason: "bad-request",
				message: "provider is required"
			};
			const provider = resolveSpeechProvider(providerId);
			if (!provider) return {
				ok: false,
				reason: "bad-request",
				message: `provider not found: ${providerId}`
			};
			const timeoutMs = provider.timeoutMs ?? options.timeoutMs ?? DEFAULT_SPEECH_TIMEOUT_MS;
			const run = await withDeadline(signal, timeoutMs, (inner) => provider.transcribe({
				audio: parsed.value.audio,
				signal: inner
			}));
			if (!run.ok) return {
				ok: false,
				reason: run.unavailable ? "unsupported" : "generate-error",
				message: run.message
			};
			if (typeof run.value !== "string") return {
				ok: false,
				reason: "generate-error",
				message: "invalid transcript from provider"
			};
			return {
				ok: true,
				text: run.value
			};
		}
	};
}

//#endregion
//#region src/host/index.ts
const name = "dsh-plugin-valera";
const inject = [
	"webServer",
	"agentDefaultModel",
	"credentials",
	"llm",
	"commands",
	"connection"
];
/** Подсказки о перефразировании поисковых запросов: В сочетании с недавними раундами восстановления ссылок, Пока есть один запрос, который можно получить, Не объясняй, Нет нескольких строк.  */
const REWRITE_QUERY_SYSTEM = "Перепишите предложение пользователя в запрос для извлечения долговременной памяти: Восстановление на основе последних раундов диалога«это 2»«Это 2»«Продолжить»Этот тип ссылки, Оставьте существительные и уточнения, необходимые для поиска., Убрать любезности, Модальные частицы и заголовки, Не объясняй, Без кавычек, Не переносить. Выводить только сам запрос. ";
function apply(ctx) {
	const setup = createHostSetup(ctx);
	const { userRoot, log, configPaths, thumbUserRoot, memeDirsFor, standaloneAiPolicy, standaloneAiBalance, state, playback, workStatus, EXTERNAL_WORK_SESSION, nextExternalWorkSeq } = setup;
	// Реакции и рабочие статусы берут стикеры из активного скин-пака (пользовательские — свои).
	valeraReactionPackSource = () => {
		const main = readAllConfig(configPaths)?.main || {};
		return resolveActiveSkin({ packId: main.skinPack, skinId: main.avatarPreset }, { userRoot });
	};
	try { state.writePet("main", "say", { clear: true }); } catch {}
	const workStatusBridge = createWorkStatusBridge({
		state,
		workStatus,
		EXTERNAL_WORK_SESSION
	});
	const { publishWorkStatus, stopWorkStatusFlush } = workStatusBridge;
	const downloadReport = createDownloadReport({
		EXTERNAL_WORK_SESSION,
		nextExternalWorkSeq,
		publishWorkStatus,
		workStatus
	});
	const { reportDownload, stopDownloadSlotTimer } = downloadReport;
	const petLookup = createPetLookup({
		state,
		configPaths
	});
	const { lock, sleep, sleepRefusalText } = petLookup;
	const sessionNotify = createSessionNotify({
		ctx,
		publishWorkStatus,
		state,
		workStatus
	});
	const { pushNotifyFrame, turnFlags, terminalTimers, lastTodoText, lastReplyText, toolsInFlight, cancelTerminalCleanup, scheduleTerminalCleanup, notifyActivityTimers, scheduleCompletionNotify } = sessionNotify;
	setCityProvider(() => {
		const city = readAllConfig(configPaths).main?.environmentCity;
		return typeof city === "string" && city.trim() !== "" ? city.trim() : void 0;
	});
	const confirmationContextRef = { get: () => "" };
	const chatMemory = createChatMemory({
		ctx,
		configPaths,
		log,
		memeDirsFor,
		playback,
		state,
		userRoot,
		confirmationContext: () => confirmationContextRef.get()
	});
	const { lastWhisperAt, publishWhisper, publishSleepTalk, chatWithPet, getActivePetId, setActivePetId } = chatMemory;
	const balancePoll = createBalancePoll({
		ctx,
		configPaths,
		getActivePetId,
		log,
		state,
		standaloneAiBalance
	});
	const { effectivePetList, balancePeriodSec, whisperPeriodSec, refreshBalance, resolveActivePetId, petDisplayName } = balancePoll;
	const todos = new TodoStore({
		file: join(userRoot, TODO_FILE_NAME),
		log
	});
	const notes = new NoteStore({
		file: join(userRoot, NOTE_FILE_NAME),
		log
	});
	const desktopHelper = createDesktopHelper({
		ctx,
		configPaths,
		effectivePetList,
		log,
		reportDownload,
		thumbUserRoot,
		getHandlePetRoute: () => httpRoute.handlePetRoute
	});
	const { startHelper, stopHelperAndWait, markDisposed } = desktopHelper;
	ensureOpencodeGoProvider();
	ensureCommandCodeProvider();
	ensureDeepseekOfficialProvider();
	ensureDeepseekAccountProvider();
	ensureSileroVoiceProvider();
	let valeraSpeechEngine = null;
	const getValeraSpeechEngine = () => {
		if (valeraSpeechEngine) return valeraSpeechEngine;
		const engineRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "engine");
		const sherpaBin = join(engineRoot, "sherpa-onnx-v2.0.3-win-x64-shared-MT-Release", "bin");
		const modelDir = join(engineRoot, "models", "sherpa-whisper-small");
		valeraSpeechEngine = new SpeechEngine({
			sherpaExe: join(sherpaBin, "sherpa-onnx-offline-websocket-server.exe"),
			sherpaCliExe: join(sherpaBin, "sherpa-onnx-offline.exe"),
			encoder: join(modelDir, "small-encoder.int8.onnx"),
			decoder: join(modelDir, "small-decoder.int8.onnx"),
			tokens: join(modelDir, "small-tokens.txt"),
			workDir: join(engineRoot, "tmp"),
			threads: 4
		});
		return valeraSpeechEngine;
	};
	ensureDshSpeechProvider({ speechToText: () => setup.optionalService("speechToText") });
	ensureValeraLocalSpeechProvider(getValeraSpeechEngine);
	ctx.effect(() => () => {
		const e = valeraSpeechEngine;
		valeraSpeechEngine = null;
		if (e) {
			try { void e.dispose().catch?.(() => {}); } catch {}
		}
	});
	ctx.effect(() => () => { valeraWakeStreamer = null; valeraWakeLoading = null; });
	const resolveDeepseekKey = async () => {
		const dedicated = setup.standaloneDeepseekKey();
		if (dedicated) return dedicated;
		const standalone = setup.standaloneAiBalance();
		if (standalone?.provider === DEEPSEEK_OFFICIAL_PROVIDER_ID && standalone.apiKey) return standalone.apiKey;
		const resolved = await ctx.credentials.resolve(credentialRef("DEEPSEEK_API_KEY"));
		return resolved?.value;
	};
	ensureDeepseekAsrProvider({ resolveKey: resolveDeepseekKey });
	/** Чтение сегмента долговременной памяти в конфигурации: Читать сейчас каждый раз, Не требуется перезагрузка после изменения конфигурации..  */
	const memoryBlock = () => {
		const block = readAllConfig(configPaths).main?.memory;
		return block && typeof block === "object" ? block : {};
	};
	/** Читать `memory.powercontext` Элемент в; Отсутствует сегмент или неправильный тип, вернуться к настройкам по умолчанию.  */
	const powerContextField = (key) => {
		const conf = memoryBlock().powercontext;
		if (!conf || typeof conf !== "object") return "";
		const value = conf[key];
		return typeof value === "string" ? value : "";
	};
	ensurePowerContextMemory({
		endpoint: () => powerContextField("endpoint"),
		token: () => powerContextField("token"),
		rewrite: async ({ userText, history }) => {
			const conf = memoryBlock().powercontext;
			const enabled = conf && typeof conf === "object" && conf.optimizeQuery === true;
			if (!enabled) return void 0;
			const result = await generateChat({
				ctx,
				system: REWRITE_QUERY_SYSTEM,
				history,
				userText,
				pool: [],
				actions: []
			});
			return result.ok ? result.text : void 0;
		}
	});
	const deps = {
		...setup,
		...petLookup,
		...workStatusBridge,
		...chatMemory,
		...balancePoll,
		...desktopHelper,
		...sessionNotify,
		ctx,
		todos,
		notes,
		environment: (opts) => currentEnvironment({
			force: opts?.fresh === true,
			...opts?.city === void 0 ? {} : { city: opts.city }
		}),
		voice: createVoiceService({
			userRoot,
			log,
			configuredVoice: () => {
				const name$1 = readAllConfig(configPaths).main?.voiceName;
				return typeof name$1 === "string" && name$1 ? name$1 : void 0;
			}
		}),
		speech: createHearService({ configuredProvider: () => {
			const provider = readAllConfig(configPaths).main?.speechProvider;
			return typeof provider === "string" && provider ? provider : void 0;
		} }),
		balance: { list: listBalanceProviders },
		memory: { list: listChatMemoryProviders }
	};
	// Valera: реальные задачи в новых сессиях DSH. Сервисы берём лениво из ctx,
	// поэтому плагин не становится обязательным для загрузки ядра, а при их
	// отсутствии маршрут честно отвечает ошибкой task-unavailable.
	const valeraSessionNumbers = createValeraSessionNumbers({
		filePath: join(userRoot, "valera-session-numbers.json"),
		getSessionController: () => ctx.get?.("sessionController"),
		getWorkspaceRegistry: () => ctx.get?.("workspaceRegistry"),
		getSessionTitle: () => ctx.get?.("sessionTitle"),
		log
	});
	const valeraClarifications = createValeraClarificationStore({ ttlMs: 10 * 60 * 1000 });
	const valeraTasks = createValeraTaskManager({
		getSessionController: () => ctx.get?.("sessionController"),
		getWorkspaceRegistry: () => ctx.get?.("workspaceRegistry"),
		getSessionNumbers: () => valeraSessionNumbers,
		log
	});
	deps.valeraTasks = valeraTasks;
	deps.valeraSessionNumbers = valeraSessionNumbers;
	ctx.effect(() => {
		let disposed = false;
		const offCreated = ctx.on("session/created", (session) => {
			if (disposed) return;
			void valeraSessionNumbers.handleSessionCreated(session).catch((error) => {
				log?.warn?.("[valera] Ошибка нумерации новой сессии: " + (error instanceof Error ? error.message : String(error)));
			});
		});
		const offTitle = ctx.on("session/event", (session, event) => {
			if (disposed || event?.type !== "session/title") return;
			void valeraSessionNumbers.handleSessionEvent(session, event).catch((error) => {
				log?.warn?.("[valera] Ошибка префикса заголовка сессии: " + (error instanceof Error ? error.message : String(error)));
			});
		});
		void valeraSessionNumbers.ready();
		return () => {
			disposed = true;
			try { if (typeof offCreated === "function") offCreated(); } catch {}
			try { if (typeof offTitle === "function") offTitle(); } catch {}
			valeraSessionNumbers.dispose();
			valeraClarifications.dispose();
		};
	}, "valera: session numbers");
	try {
		if (typeof ctx.inject === "function") {
			ctx.inject(["sessionController", "workspaceRegistry", "sessionTitle"], () => {
				void valeraSessionNumbers.ready();
			});
		}
	} catch (error) {
		log?.warn?.("[valera] Не удалось подписаться на готовность сервисов нумерации: " + (error instanceof Error ? error.message : String(error)));
	}
	const classifyValeraIntent = async (text) => classifyIntentWithModel(text, {
		askModel: async (query, meta) => {
			const conf = readAllConfig(configPaths).main ?? {};
			const preferred = configuredModel(conf, "chatModel");
			const generated = await Promise.race([
				generateChat({
					ctx,
					system: meta?.system ?? "",
					history: [],
					userText: query,
					pool: [],
					actions: [],
					preferred
				}),
				new Promise((resolve) => {
					const timer = setTimeout(() => resolve({ ok: false, reason: "timeout", message: "Классификатор намерения не ответил вовремя" }), 6000);
					if (timer && typeof timer.unref === "function") timer.unref();
				})
			]);
			if (!generated || generated.ok !== true) throw new Error(generated?.message || generated?.reason || "Классификатор недоступен");
			return generated.text;
		},
		log
	});
	const sayValera = (petId, text) => {
		try {
			const cfg = readAllConfig(configPaths);
			const found = findPetInstance(cfg, petId);
			if (!found) return;
			// Браузерная озвучка отключена: голосом владеет локальный процесс.
			const voiceTo = void 0;
			state.writePet(petId, "say", { text, ...(voiceTo ? { voiceTo } : {}) });
		} catch (error) {
			log?.warn?.("[valera] Не удалось показать сообщение Валеры: " + (error instanceof Error ? error.message : String(error)));
		}
	};
	const resolveConfirmationSessionMeta = async (sessionId, agent) => {
		let number = null;
		let title = "";
		try {
			const known = valeraSessionNumbers.getNumber(sessionId);
			if (Number.isFinite(known)) number = known;
		} catch {}
		try {
			const list = await valeraSessionNumbers.listAvailable();
			const hit = list.find((item) => item.sessionId === sessionId);
			if (hit) {
				if (Number.isFinite(hit.number)) number = hit.number;
				if (typeof hit.title === "string" && hit.title.trim()) title = hit.title;
			}
		} catch {}
		if (!title) {
			const raw = agent?.session?.header?.title;
			if (typeof raw === "string") title = raw;
		}
		return { number, title };
	};
	const speakValera = (text) => {
		if (deps.valeraAdmin && typeof deps.valeraAdmin.isPoweredOn === "function" && !deps.valeraAdmin.isPoweredOn()) return;
		let spoken = false;
		try {
			const host = deps.valeraVoiceHost;
			if (host && typeof host.speak === "function") spoken = host.speak(text) === true;
		} catch {}
		if (!spoken) {
			try { sayValera("main", text); } catch {}
		}
	};
	const confirmations = createConfirmationManager({
		announce: (text, items) => {
			const admin = deps.valeraAdmin;
			if (admin && admin.handleAnnouncement(text, items)) return;
			speakValera(text);
		},
		onChange: (snapshot) => {
			try { state.writeSection(CONFIRMATION_SECTION, snapshot); } catch {}
		},
		resolveSessionMeta: resolveConfirmationSessionMeta
	});
	deps.confirmations = confirmations;
	confirmationContextRef.get = () => confirmations.contextText();
	try { state.writeSection(CONFIRMATION_SECTION, confirmations.snapshot()); } catch {}
	ctx.effect(() => () => { try { confirmations.dispose(); } catch {} }, "valera: confirmations");
	ctx.effect(() => registerConfirmationAnswerers(ctx, {
		confirmations,
		resolveSessionMeta: resolveConfirmationSessionMeta,
		log,
		shouldAutoApprove: ({ sessionId }) => {
			const admin = deps.valeraAdmin;
			if (!admin || typeof admin.isPoweredOn !== "function") return false;
			return admin.isPoweredOn() && admin.isFullAccess() && Boolean(sessionId) && sessionId === admin.adminSessionId;
		}
	}), "valera: confirmation answerers");
	const valeraAdmin = createValeraAdminAgent({ ctx, userRoot, log, speak: speakValera, getManager: () => confirmations });
	deps.valeraAdmin = valeraAdmin;
	try {
		const registerAdminConsultTool = (scope) => {
			if (!scope?.tools || typeof scope.tools.register !== "function") return;
			const disposeTool = scope.tools.register(createValeraAdminTool(() => deps.valeraAdmin));
			if (typeof disposeTool === "function") {
				if (typeof scope.effect === "function") scope.effect(() => disposeTool, "valera: admin consult tool");
				else if (typeof ctx.effect === "function") ctx.effect(() => disposeTool, "valera: admin consult tool");
			}
		};
		if (typeof ctx.inject === "function") ctx.inject(["tools"], registerAdminConsultTool);
		else if (ctx.tools && typeof ctx.tools.register === "function") registerAdminConsultTool(ctx);
	} catch (error) {
		log?.warn?.("[valera-admin] consult tool registration failed: " + (error instanceof Error ? error.message : String(error)));
	}
	try {
		const registerAdminConsultPrompt = (scope) => {
			if (!scope?.systemPrompt || typeof scope.systemPrompt.section !== "function") return;
			const disposeSection = scope.systemPrompt.section({
				name: "valera-admin-consult",
				order: 118,
				text: "Режим «Админ»: если пользователь или система сообщает, что он включён, существенные решения по проекту (план, объём, приоритеты, компромиссы, выбор подхода) согласуй с Валерой через valera_admin_consult. Передай полный контекст, факты и рекомендацию; ответ Валеры — «РЕШЕНИЕ:» или «ВОПРОСЫ:». Если режим выключен, инструмент вернёт admin-off — тогда решение принимает пользователь. Не вызывай valera_admin_consult для тривиальных фактов.",
			});
			if (typeof disposeSection === "function") {
				if (typeof scope.effect === "function") scope.effect(() => disposeSection, "valera: admin consult prompt");
				else if (typeof ctx.effect === "function") ctx.effect(() => disposeSection, "valera: admin consult prompt");
			}
		};
		if (typeof ctx.inject === "function") ctx.inject(["systemPrompt"], registerAdminConsultPrompt);
		else if (ctx.systemPrompt && typeof ctx.systemPrompt.section === "function") registerAdminConsultPrompt(ctx);
	} catch (error) {
		log?.warn?.("[valera-admin] consult prompt registration failed: " + (error instanceof Error ? error.message : String(error)));
	}
	ctx.effect(() => () => { try { valeraAdmin.dispose(); } catch {} deps.valeraAdmin = null; }, "valera: admin agent");
	const startDraftTask = async (petId, draft) => {
		try {
			const task = await valeraTasks.startTask({ text: draft.text, ...(draft.workspaceId ? { workspaceId: draft.workspaceId } : {}), ...(draft.attachments?.length ? { attachments: draft.attachments } : {}) });
			const number = valeraSessionNumbers.getNumber(task.sessionId);
			const confirmation = number ? "Запускаю задачу в новой сессии " + formatSessionNumber(number) + "." : "Запускаю задачу в новой сессии DSH.";
			sayValera(petId, confirmation);
			return { ok: true, kind: "task", text: confirmation, sessionId: task.sessionId, task };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			log?.warn?.("[valera] Не удалось запустить задачу: " + message);
			return { ok: false, reason: error?.code || "task-error", message };
		}
	};
	const continueDraftTask = async (petId, target, draft) => {
		try {
			const task = await valeraTasks.continueTaskInSession({ sessionId: target.sessionId, text: draft.text, ...(draft.attachments?.length ? { attachments: draft.attachments } : {}) });
			const confirmation = "Продолжаю работу в сессии " + formatSessionNumber(target.number) + ".";
			sayValera(petId, confirmation);
			return { ok: true, kind: "task", text: confirmation, sessionId: target.sessionId, task, continued: true };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			log?.warn?.("[valera] Не удалось продолжить сессию " + formatSessionNumber(target.number) + ": " + message);
			return { ok: false, reason: error?.code || "task-error", message };
		}
	};
	const askClarification = async (petId, pending, message) => {
		let available = [];
		try { available = await valeraSessionNumbers.listAvailable(); } catch (error) { log?.warn?.("[valera] Не удалось перечислить сессии для уточнения: " + (error instanceof Error ? error.message : String(error))); }
		const options = [
			{ kind: "new", label: "Новая сессия", reply: "новая", recommended: true },
			...available.map((item) => ({ kind: "session", label: formatSessionNumber(item.number) + " · " + item.title, reply: String(item.number), number: item.number, sessionId: item.sessionId }))
		];
		const question = message || (available.length > 0
			? "Создать новую сессию или продолжить в существующей? Назовите номер сессии или скажите «новая»."
			: "Создать новую сессию? Скажите «новая».");
		confirmations.addItem({
			kind: "clarify",
			scopeType: "pet",
			petId,
			sessionId: "",
			sessionNumber: null,
			sessionTitle: "",
			title: "Требуется уточнение",
			prompt: question,
			detail: message ? "" : "Уточните, пожалуйста, выбор сессии для новой задачи.",
			options: [
				{ id: "new", label: "Новая сессия", description: "Запустить задачу в новой сессии", recommended: true, value: "new" },
				...available.map((item) => ({ id: "session-" + item.number, label: formatSessionNumber(item.number) + " · " + item.title, description: "Продолжить работу в этой сессии", recommended: false, value: "session:" + item.number })),
				{ id: "cancel", label: "Отмена", description: "Не запускать задачу", recommended: false, value: "cancel" }
			],
			recommendedPayload: "new",
			recommendedLabels: ["Новая сессия"],
			autoConfirmable: true,
			dedupeKey: "clarify:" + petId,
			announce: pending?.voice === true ? false : true,
			resolve: async (value) => {
				let answer = null;
				if (value === "new") answer = { kind: "new" };
				else if (value === "cancel") answer = { kind: "cancel" };
				else if (typeof value === "string" && value.startsWith("session:")) {
					const number = Number(value.slice("session:".length));
					if (Number.isFinite(number)) answer = { kind: "session", number };
				}
				if (!answer) return { ok: false, message: "Не понял выбор сессии" };
				return await resolveClarification(petId, pending, answer);
			}
		});
		return { ok: true, kind: "clarify", text: question, awaitReply: true, clarificationId: pending?.id ?? null, options };
	};
	const resolveClarification = async (petId, pending, answer) => {
		confirmations.removeClarify(petId);
		if (answer.kind === "cancel") {
			valeraClarifications.clear(petId, pending.id);
			const text = "Хорошо, отменяю.";
			sayValera(petId, text);
			return { ok: true, kind: "cancelled", text };
		}
		if (answer.kind === "new") {
			const result = await startDraftTask(petId, { text: pending.text, attachments: pending.attachments, workspaceId: pending.workspaceId });
			if (result.ok) valeraClarifications.clear(petId, pending.id);
			return result;
		}
		const available = await valeraSessionNumbers.listAvailable();
		const target = available.find((item) => item.number === answer.number);
		if (!target) return await askClarification(petId, pending, "Сессии №" + formatSessionNumber(answer.number) + " нет. Назовите другой номер или скажите «новая».");
		const result = await continueDraftTask(petId, target, { text: pending.text, attachments: pending.attachments, workspaceId: pending.workspaceId });
		if (result.ok) valeraClarifications.clear(petId, pending.id);
		return result;
	};
	deps.chatOrTask = async (petId, text, image, parsedBody) => {
		if (deps.valeraAdmin && typeof deps.valeraAdmin.isPoweredOn === "function" && !deps.valeraAdmin.isPoweredOn()) return { ok: false, reason: "valera-off", message: "Валера выключена. Включите тумблер «Валера включена» в левой панели." };
		const confirmationReply = await confirmations.handleVoiceInput(text);
		if (confirmationReply) return { ok: true, ...confirmationReply };
		if (deps.valeraAdmin) {
			try { const reply = await deps.valeraAdmin.chat(petId, text); return { ok: true, kind: "admin", text: reply }; }
			catch (error) { const message = error instanceof Error ? error.message : String(error); log?.warn?.("[valera-admin] chat failed: " + message); return { ok: false, reason: "admin-error", message: "Администратор временно недоступен: " + message }; }
		}
		const clarificationId = typeof parsedBody?.clarificationId === "string" ? parsedBody.clarificationId.trim() : "";
		const draft = {
			text,
			attachments: promptAttachmentsFromBody(parsedBody),
			workspaceId: typeof parsedBody?.workspaceId === "string" ? parsedBody.workspaceId.trim() : "",
			voice: parsedBody?.voice === true
		};
		const pending = valeraClarifications.get(petId);
		if (clarificationId && (!pending || pending.id !== clarificationId)) {
			return { ok: false, reason: "clarification-expired", message: "Уточнение устарело. Повторите запрос, пожалуйста." };
		}
		if (pending) {
			const answer = parseClarificationAnswer(text);
			const buttonForThis = clarificationId !== "" && clarificationId === pending.id;
			if (buttonForThis || answer) {
				if (!answer) return await askClarification(petId, pending, "Не понял выбор. Назовите номер сессии или скажите «новая».");
				return await resolveClarification(petId, pending, answer);
			}
			// «запускай, я же сказал» — это не отказ от задачи и не новая беседа. Не теряем исходный draft.
			if (isPendingResumeRequest(text)) return await askClarification(petId, pending, "Я ещё не запускала задачу: скажите «новая» или назовите номер сессии.");
		}
		const verdict = await classifyValeraIntent(text);
		if (verdict.kind !== "task") {
			const options = shouldGuardChatReply(verdict) ? { truthfulActionGuard: true } : undefined;
			return await deps.chatWithPet(petId, text, image, options);
		}
		if (pending) {
			valeraClarifications.clear(petId, pending.id);
			confirmations.removeClarify(petId);
		}
		if (isExplicitNewSessionRequest(text)) return await startDraftTask(petId, draft);
		const explicitNumber = findSessionNumberInText(text);
		if (explicitNumber !== null) {
			const available = await valeraSessionNumbers.listAvailable();
			const target = available.find((item) => item.number === explicitNumber);
			if (target) return await continueDraftTask(petId, target, draft);
			const pendingNew = valeraClarifications.put(petId, draft);
			return await askClarification(petId, pendingNew, "Сессии №" + formatSessionNumber(explicitNumber) + " нет. Назовите другой номер или скажите «новая».");
		}
		const pendingNew = valeraClarifications.put(petId, draft);
		return await askClarification(petId, pendingNew);
	};
	// Валера 1.5.0: единственный голосовой ввод/вывод — отдельный локальный pipecat-процесс.
	let valeraVoiceHost = null;
	try {
		valeraVoiceHost = createValeraVoiceHost({
			pluginRoot: join(dirname(fileURLToPath(import.meta.url)), ".."),
			userRoot,
			log,
			getConfig: () => {
				const main = readAllConfig(configPaths).main ?? {};
				const powered = !deps.valeraAdmin || typeof deps.valeraAdmin.isPoweredOn !== "function" || deps.valeraAdmin.isPoweredOn();
				return powered ? main : { ...main, voiceEnabled: false };
			},
			chat: async (text, meta) => await deps.chatOrTask("main", text, void 0, { voice: meta?.source === "voice" }),
		});
		deps.valeraVoiceHost = valeraVoiceHost;
		valeraVoiceHost.start();
		ctx.effect(() => () => {
			try { valeraVoiceHost?.dispose(); } catch {}
			deps.valeraVoiceHost = null;
			valeraVoiceHost = null;
		}, "valera: local voice host");
	} catch (error) {
		log.warn("[valera-voice] init failed: " + (error instanceof Error ? error.message : String(error)));
	}
	ctx.effect(() => {
		const offSession = ctx.on("session/event", (session, event) => {
			const sid = String(session?.header?.id ?? session?.id ?? "");
			if (sid) valeraTasks.handleSessionEvent(sid, event);
		});
		const offAgentError = ctx.on("agent/error", (payload) => {
			const sid = String(payload?.agent?.id ?? payload?.agent?.session?.header?.id ?? payload?.agent?.session?.id ?? payload?.sessionId ?? "");
			if (sid) valeraTasks.handleAgentError(sid, payload?.error);
		});
		return () => {
			try { if (typeof offSession === "function") offSession(); } catch {}
			try { if (typeof offAgentError === "function") offAgentError(); } catch {}
			valeraTasks.dispose();
		};
	}, "valera: real task routing");
	const baseChatWithPet = deps.chatWithPet;
	deps.chatWithPet = async (petId, text, image, options) => {
		if (deps.valeraAdmin && typeof deps.valeraAdmin.isPoweredOn === "function" && !deps.valeraAdmin.isPoweredOn()) return { ok: false, reason: "valera-off", message: "Валера выключена. Включите тумблер «Валера включена» в левой панели." };
		if (deps.valeraAdmin) {
			try { const reply = await deps.valeraAdmin.chat(petId, text); return { ok: true, kind: "admin", text: reply }; }
			catch (error) { return { ok: false, reason: "admin-error", message: "Администратор временно недоступен: " + (error instanceof Error ? error.message : String(error)) }; }
		}
		return await baseChatWithPet(petId, text, image, options);
	};
	const httpRoute = createHttpRoute(deps);
	registerHttpRoute(ctx, httpRoute.handlePetRoute);
	registerSessionWatch({
		ctx,
		isAutomationSilent: () => readAllConfig(configPaths).main?.automationSilent === true,
		cancelTerminalCleanup,
		lastTodoText,
		lastReplyText,
		notifyActivityTimers,
		publishWorkStatus,
		pushNotifyFrame,
		scheduleCompletionNotify,
		scheduleTerminalCleanup,
		terminalTimers,
		toolsInFlight,
		turnFlags,
		workStatus
	});
	registerBalanceCommand({
		ctx,
		effectivePetList,
		refreshBalance,
		sleep,
		sleepRefusalText
	});
	registerLoops({
		ctx,
		balancePeriodSec,
		configPaths,
		lastWhisperAt,
		lock,
		log,
		pageVisibility: setup.pageVisibility,
		publishWhisper,
		publishSleepTalk,
		refreshBalance,
		sleep,
		standaloneAiPolicy,
		whisperPeriodSec
	});
	registerPetCommand({
		ctx,
		effectivePetList,
		petDisplayName,
		resolveActivePetId,
		setActivePetId
	});
	registerChatCommand({
		ctx,
		chatWithPet,
		log,
		publishWhisper,
		resolveActivePetId,
		sleep,
		sleepRefusalText
	});
	registerTodoReminders({
		ctx,
		effectivePetList,
		isVoiceTodoEnabled: () => readAllConfig(configPaths).main?.voiceTodoEnabled === true,
		lock,
		log,
		sleep,
		state,
		todos,
		waiterCount: () => state.waiterCount()
	});
	registerLifecycle({
		ctx,
		lock,
		markDisposed,
		playback,
		state,
		stopDownloadSlotTimer,
		stopHelperAndWait,
		stopWorkStatusFlush
	});
	startHelper();
}

//#endregion
export { apply, inject, name };
