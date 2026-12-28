#!/usr/bin/env node
import { appendFileSync, chmodSync, closeSync, constants, createReadStream, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, resolve, sep, win32 } from "node:path";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { z } from "zod";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";

import { SILERO_DEFAULT_SPEAKER, createSileroVoiceProvider, migrateVoiceName, sileroVoiceId, listSileroVoices } from './valera-silero.js';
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
const DEFAULT_FONT = {
	family: "candy",
	size: 21,
	followPet: true
};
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
	const ensureDir = () => dirReady ??= mkdir(dirname(file), { recursive: true }).then(() => void 0).catch(() => void 0);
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
const GLOBAL_DEFAULT_KEYS = [
	"physics",
	"animationWeights",
	"font",
	"confineToScreen",
	"voiceEnabled",
	"voiceName",
	"voiceVolume",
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
//#region src/host/voice/types.ts
const VOICE_ID_SEPARATOR = "/";
/** provider id форма: kebab-case, Избегайте пробелов в конфигурации, Косые черты и другие формы, которые необходимо экранировать.  */
const PROVIDER_ID_PATTERN$3 = /^[a-z0-9][a-z0-9-]*$/;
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
function isFilledString$2(value) {
	return typeof value === "string" && value.trim().length > 0;
}
function validateVoiceProvider(def) {
	if (!def || typeof def !== "object") throw new TypeError("Голос provider Определение должно быть объектом");
	const provider = def;
	if (typeof provider.id !== "string" || !PROVIDER_ID_PATTERN$3.test(provider.id)) throw new TypeError(`provider id должно быть в нижнем регистре kebab-case, Получено ${JSON.stringify(provider.id)}`);
	if (!isFilledString$2(provider.name)) throw new TypeError(`provider ${provider.id} Валера name должна быть непустой строкой`);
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
		if (!isFilledString$2(voice.id) || voice.id.includes(VOICE_ID_SEPARATOR)) throw new TypeError(`provider ${provider.id} тембр id не должно быть пустым и не содержать '/' строка, Получено ${JSON.stringify(voice.id)}`);
		if (!isFilledString$2(voice.name)) throw new TypeError(`provider ${provider.id} тембр ${voice.id} Отсутствует name`);
		if (seen.has(voice.id)) throw new TypeError(`provider ${provider.id} тембр id Повторить: ${voice.id}`);
		seen.add(voice.id);
	}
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
	return Array.isArray(value) && value.every((name) => typeof name === "string" && name.length > 0);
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
			for (const name of slot) if (typeof name !== "string" || name.length === 0) return false;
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
			for (const name of pool) if (typeof name !== "string" || name.length === 0) return false;
		}
	}
	return true;
}
/** baifan Проверка сегмента: Точно {@link ACTIVITY_SLOTS} непустые имена анимаций. 
*  Писать меньше или больше запрещено.——Доступ к слоту по индексу, Единственное, чего не хватает, так это отсутствия анимации, которую можно было бы воспроизвести в этот момент..  */
function activitySlotsValid(value) {
	if (!Array.isArray(value) || value.length !== ACTIVITY_SLOTS) return false;
	return value.every((name) => typeof name === "string" && name.length > 0);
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
		out ??= { ...base };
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
	const name = rawName || id;
	if (!rawName) warnOnce(`${label}:name:${id}`, `Питомец«${id}»Отсутствует name, нажата Слияние id Обработка`);
	const basePos = base.position && typeof base.position === "object" ? base.position : {};
	const ownPos = p.position && typeof p.position === "object" ? p.position : {};
	return {
		id,
		name,
		size: petNumber(p.size, base.size, 1, label, "size", id),
		...petSizePercentField(p.sizePercent, base.sizePercent, label, id),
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
	return entries.filter((e) => e.isFile()).map((e) => e.name).filter((name) => /^.+?-config\.(json|jsonc)$/.test(name)).sort().map((name) => ({
		prefix: name.replace(/-config\.(json|jsonc)$/, ""),
		path: join(petDir, name)
	}));
}
function readPetConfigEntry(paths, entry) {
	const hit = scanPetFiles(paths.petDir).find((f) => f.prefix === entry);
	return hit ? {
		path: hit.path,
		raw: readJsonc(hit.path)
	} : void 0;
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
		let name = typeof pp.name === "string" ? pp.name.trim() : "";
		if (!name) {
			defaultLog("warn", `dsh-pet: pet«${id}»Отсутствует name, Нажата по умолчанию ${id} (Питомец id)Обработка`);
			name = id;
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
			name,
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
//#region src/host/dsh-home.ts
/** Плагин DSH Исправлено имя подкаталога в основном каталоге..  */
const PET_DATA_DIR_NAME = "dsh-pet";
/** Имя каталога локальных данных автономного режима (находится в корне программы).  */
const LOCAL_DATA_DIR_NAME = "data";
function dshHomeDir() {
	const userProfile = process.env.USERPROFILE || process.env.HOME || "";
	return process.env.DSH_HOME || join(userProfile, ".dsh");
}
function localDataDir(programRoot) {
	return join(programRoot, LOCAL_DATA_DIR_NAME);
}
function petDataDir(home, localDir) {
	return localDir ?? join(home, PET_DATA_DIR_NAME);
}

//#endregion
//#region src/host/paths.ts
const PACKAGE_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PACKAGE_ROOT_ASSETS = join(PACKAGE_ROOT, "assets");
const PACKAGE_MEMES_DIR = join(PACKAGE_ROOT_ASSETS, "memes");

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
	const fail$1 = (consoleText, text) => {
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
		fail$1(`ensure failed: ${reason}`, `Electron Не удалось загрузить: ${reason}`);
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
//#region src/host/pet-data-location.ts
/** Включить тэги для локальных каталогов данных; Включено, если присутствует.  */
const LOCAL_MARKER_NAME = ".enabled";
const DATA_DIR_ENV = "DSH_PET_DATA_DIR";
const LOCAL_DATA_DIR_ENV = "DSH_PET_LOCAL_DATA_DIR";
function localMarkerPath(localDir) {
	return join(localDir, LOCAL_MARKER_NAME);
}
function isLocalDataEnabled(localDir) {
	return existsSync(localMarkerPath(localDir));
}
function setLocalDataEnabled(localDir, enabled) {
	const marker = localMarkerPath(localDir);
	if (!enabled) {
		try {
			rmSync(marker, { force: true });
		} catch (error) {
			throw new Error(`Невозможно закрыть локальный каталог данных.: ${marker} Не удалось удалить`, { cause: error });
		}
		return;
	}
	try {
		mkdirSync(localDir, { recursive: true });
		writeFileSync(marker, "", "utf8");
	} catch (error) {
		throw new Error(`Каталог данных недоступен.: ${localDir} Недоступно для записи (Устанавливать ли в каталог, требующий прав администратора?)`, { cause: error });
	}
}
function resolveStartupDataDir(home, localDir) {
	return isLocalDataEnabled(localDir) ? localDir : petDataDir(home);
}
function currentPetDataDir(home) {
	return process.env[DATA_DIR_ENV] || petDataDir(home);
}

//#endregion
//#region src/host/balance/types.ts
const DEFAULT_BALANCE_TIMEOUT_MS = 2e4;
/** provider id форма: kebab-case, Избегайте пробелов в конфигурации, Косые черты и другие формы, которые необходимо экранировать.  */
const PROVIDER_ID_PATTERN$2 = /^[a-z0-9][a-z0-9-]*$/;
/** Непустая строка После: `trim` еще есть контент.  */
function isFilledString$1(value) {
	return typeof value === "string" && value.trim().length > 0;
}
function validateBalanceProvider(def) {
	if (!def || typeof def !== "object") throw new TypeError("Баланс provider Определение должно быть объектом");
	const provider = def;
	if (typeof provider.id !== "string" || !PROVIDER_ID_PATTERN$2.test(provider.id)) throw new TypeError(`provider id должно быть в нижнем регистре kebab-case, Получено ${JSON.stringify(provider.id)}`);
	if (!isFilledString$1(provider.name)) throw new TypeError(`provider ${provider.id} Валера name должна быть непустой строкой`);
	if (typeof provider.fetch !== "function") throw new TypeError(`provider ${provider.id} Валера fetch должна быть функцией`);
	const credential = provider.credential;
	if (credential !== void 0) {
		if (!credential || typeof credential !== "object") throw new TypeError(`provider ${provider.id} Валера credential должен быть объектом`);
		const spec = credential;
		if (spec.mode === "ref") {
			if (!isFilledString$1(spec.ref)) throw new TypeError(`provider ${provider.id} Валера credential.ref должна быть непустой строкой`);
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
	create(petId, name) {
		this.sweep();
		const prev = this.activeByPet.get(petId);
		if (prev !== void 0) this.finish(prev, "cancelled", "superseded");
		const now = Date.now();
		const record = {
			playbackId: "pb-" + now.toString(36) + "-" + (++this.seq).toString(36),
			petId,
			name,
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
function sendJson$1(res, status, obj$1, headers = {}) {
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
	writeSection(name, data) {
		this.sections[name] = {
			counter: this.next(),
			data
		};
		this.wakeWaiters();
	}
	/** Напишите домашний листочек (Если запись о домашнем животном не существует, она будет создана автоматически., Все слоты объединены в единое целое, Постоянная форма).  */
	writePet(petId, leaf, data) {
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
	has(sessionId$1) {
		return this.sessions.has(sessionId$1);
	}
	/** Текущая передача этой сессии (Нет записей / Очищено и возвращено undefined).  */
	stateOf(sessionId$1) {
		return this.sessions.get(sessionId$1)?.state;
	}
	/** Подробности текущей задачи этого сеанса (Записи не возвращены null).  */
	taskOf(sessionId$1) {
		return this.sessions.get(sessionId$1)?.task ?? null;
	}
	/** Запись состояния сеанса (Сохранить существующий task); Тот же статус и seq Если не обновляется, не писать и вернуть false (Защита от смахивания).  */
	setState(sessionId$1, state, seq = 0) {
		const prev = this.sessions.get(sessionId$1);
		if (prev?.state === state && prev.seq >= seq) return false;
		this.sessions.set(sessionId$1, {
			state,
			seq,
			task: prev?.task ?? null,
			sessionId: sessionId$1
		});
		this.refresh();
		return true;
	}
	/** Запишите сведения о задаче для этого сеанса (null = Очистить); В сеансе нет активных записей → Не двигаюсь (Не будет отображаться).  */
	setTask(sessionId$1, task) {
		const prev = this.sessions.get(sessionId$1);
		if (!prev || prev.task === task) return false;
		this.sessions.set(sessionId$1, {
			...prev,
			task
		});
		this.refresh();
		return true;
	}
	/** Очистить сеанс (Конец раунда / Срок действия конечного состояния истекает): это task исчезните вместе, не останется в последующих действиях.  */
	clear(sessionId$1) {
		if (!this.sessions.delete(sessionId$1)) return false;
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
	const dshHome = dshHomeDir();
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
	const optionalService = (name) => {
		const get = ctx.get;
		if (typeof get === "function") return get.call(ctx, name, false);
		return ctx[name];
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
let cached$3 = null;
/** Запрос выполняется; Одновременные вызовы разделяют его, Избегайте одновременного подключения к двум конечным точкам.  */
let inFlight$1 = null;
async function locateCity(deps = {}) {
	const now = deps.now ?? Date.now;
	if (deps.force !== true && cached$3 !== null && now() - cached$3.at < CACHE_TTL_MS$1) return cached$3.value;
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
	if (value !== null) cached$3 = {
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
let cached$2 = null;
/** Запрос выполняется; Одновременные вызовы разделяют его, Избегайте одновременного обращения к восходящему потоку дважды..  */
let inFlight = null;
function resetUapiCache() {
	cached$2 = null;
	inFlight = null;
}
async function fetchUapiWeather(deps = {}) {
	const now = deps.now ?? Date.now;
	if (deps.force !== true && cached$2 !== null && now() - cached$2.at < CACHE_TTL_MS) return cached$2.value;
	if (inFlight !== null) return inFlight;
	const pending = requestUapi(deps).then((value) => {
		if (value !== null) cached$2 = {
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
	return TEXT_BY_CODE[code] ?? "Неизвестная погода";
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
	const name = city.trim();
	if (name === "") return null;
	const place = await geocode(name, deps);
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
async function searchPlace(name, deps) {
	let body;
	try {
		body = recordOf(await fetchJson(GEOCODE_URL + encodeURIComponent(name), {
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
		name: textOf(first?.name) ?? name,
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
	const { assetRootFor, memeDirsFor, petConfigDir, userRoot, userRootFor } = deps;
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
		const name = fileName.replace(/\.(webm|mov)$/i, "") + e;
		return extraAnimDir !== void 0 && existsSync(extraAnimDir) ? resolveExisting(extraAnimDir, name) : resolveExisting(userRootFor(e), name) ?? resolveExisting(assetRootFor(e), name);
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
	if (assetRoot === "") return failResult("bad-request", "Отсутствует root Параметры (Материальный корень)");
	if (!isValidPetId(assetRoot)) return failResult("bad-request", "Корень материала недопустим");
	if (assetRoot === "main") return failResult("bad-request", "Невозможно изменить аватар для встроенных записей: main Не писать pet/ Оглавление");
	let raw;
	try {
		raw = JSON.parse(input.body ?? "");
	} catch {
		return invalidJson();
	}
	const base64 = typeof raw === "object" && raw !== null ? raw.base64 : void 0;
	if (typeof base64 !== "string" || base64 === "") return failResult("bad-request", "base64 должна быть непустой строкой");
	const bytes = Buffer.from(base64, "base64");
	if (bytes.length === 0 || bytes.toString("base64") !== base64) return failResult("bad-request", "base64 Незаконно 2");
	if (bytes.length > MAX_AVATAR_BYTES) return payloadTooLarge("Аватар превышает 768 KiB");
	const saved = savePetAvatar(deps.petConfigDir, assetRoot, bytes);
	if (!saved.ok) return saved.reason === "not-image" ? failResult("unsupported", "поддерживает только PNG / JPEG / WebP / GIF") : failResult("internal-error", "Не удалось записать аватар");
	return okResult({ ok: true });
}

//#endregion
//#region src/host/routes/balance.ts
async function handleBalanceRoutes(deps, input) {
	const { configPaths, lockBlocked, refreshBalance, requirePet, surfaceBlocked } = deps;
	const { method, rest, url } = input;
	if (rest === "balance/providers") {
		if (method !== "GET") return methodNotAllowed();
		return okResult({
			ok: true,
			...deps.balance.list()
		});
	}
	if (rest !== "balance") return void 0;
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
	const name = assetRoot + "-character";
	for (const dir of [petDir, PACKAGE_ASSETS_DIR]) for (const ext of CHARACTER_EXTS) {
		const hit = resolveExisting(dir, name + ext);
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
				if (!Number.isInteger(n) || n < 0 || n > 200) return failResult("bad-request", "rounds должно быть 0–200 целое число (Если не передано, используйте конфигурацию)");
				roundsOverride = n;
			}
			let tsList;
			if (method === "DELETE") {
				const parsed = parseTsList(url.searchParams.getAll("ts"));
				if (parsed === null) return failResult("bad-request", "ts должно быть неотрицательным целым числом. (Метка времени в миллисекундах)");
				tsList = parsed.length > 0 ? parsed : void 0;
			}
			let cfgCache;
			const cfg = () => cfgCache ??= readAllConfig(configPaths);
			const who = requirePet(url.searchParams, cfg, { surface: method === "POST" });
			if (!who.ok) return who.res;
			const petId = who.petId;
			if (method === "GET") {
				const mem = await readMemory();
				const rawMessages = mem[who.entry]?.[petId]?.messages;
				const list = Array.isArray(rawMessages) ? rawMessages.filter((m) => m && typeof m.content === "string") : [];
				if (rawMessages !== void 0 && !Array.isArray(rawMessages)) log.error(`[dsh-pet] Аномальная структура памяти (messages не является массивом)pet=${petId}, Обработка как пустая история: ${memoryPath}`);
				const rounds = roundsOverride ?? memoryRounds(who.conf);
				const messages = sliceMemoryRounds(list, rounds);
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
	if (!text) return failResult("bad-request", "Сообщение пустое.");
	if (text.length > CHAT_MESSAGE_LIMIT) return failResult("bad-request", `Сообщение слишком длинное (Ограниченный ${CHAT_MESSAGE_LIMIT} слова)`);
	const admitted = await admitImage(deps, parsed.attachment);
	if (!admitted.ok) return admitted.res;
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
		res: failResult("bad-request", "Текущий режим не поддерживает изображения (Отсутствует служба вложений)")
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
		if (input.url.searchParams.get("force") !== "1" && userConfigUnparsable(configPaths)) return failResult("user-config-unparsable", "Конфигурацию пользователя невозможно проанализировать, Необходимо подтвердить и пересобрать", {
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
		return failResult("generate-error", "failed to save config");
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
	if (input.method !== "POST") return methodNotAllowed();
	let payload;
	try {
		payload = JSON.parse(input.body ?? "");
	} catch {
		return invalidJson();
	}
	const petId = typeof payload.id === "string" ? payload.id.trim() : "";
	const nextDisplay = String(payload.display ?? "");
	if (!petId) return failResult("pet-required", "pet Обязательно: Чтобы указать, каким настольным питомцем управлять");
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
	if (!clean) return failResult("bad-request", "Недопустимая конфигурация питомца.");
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
	if (!entry) return failResult("bad-request", "entry Обязательно: В какую категорию писать- Префикс имени файла (pet/<имя>-config.json Валера 177)");
	if (!isValidPetId(entry)) return failResult("bad-request", `entry нельзя использовать как фрагмент пути: ${entry}`);
	if (entry === MAIN_ENTRY) return failResult("bad-request", "main Пожалуйста, используйте 2 PUT /config: Также есть глобальные поля");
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
	if (conflicts.length > 0) return failResult("bad-request", "Питомец id Конфликты с другими категориями: " + conflicts.join(", "));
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
		if (!canQuit) return failResult("unsupported", "Хост не предоставляет возможность выхода (DSH Пожалуйста, выключите режим рабочего стола.)");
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
	for (const [name, desc] of Object.entries(memes)) {
		const text = typeof desc === "string" ? desc.trim() : "";
		if (!name || !text) continue;
		if (!dirs.some((dir) => existsSync(join(dir, name + ".png")))) continue;
		out.push({
			name,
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
function matchMeme(pool, name) {
	const key = String(name ?? "").trim();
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
	const name = typeof args.name === "string" ? args.name.trim() : "";
	const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
	if (name && rawUrl) return {
		ok: false,
		reason: "bad-request",
		message: "name и url Могу дать только один"
	};
	if (!name && !rawUrl) return {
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
		message: "pet Обязательно: Чтобы указать, каким настольным питомцем управлять"
	};
	const found = findPetInstance(cfg, petId);
	if (!found) return {
		ok: false,
		reason: "unknown-pet",
		message: "Такого настольного питомца не существует: " + petId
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
	if (!allowed.includes(name)) return {
		ok: false,
		reason: "unknown-animation",
		message: "Такой анимации нет: " + name
	};
	return {
		ok: true,
		petId,
		name,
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
		message: "pet Обязательно: Чтобы указать, каким настольным питомцем управлять"
	};
	const found = findPetInstance(cfg, petId);
	if (!found) return {
		ok: false,
		reason: "unknown-pet",
		message: "Такого настольного питомца не существует: " + petId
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
		message: "text пусто"
	};
	const who = resolvePetId(cfg, requested);
	if (!who.ok) return {
		ok: false,
		reason: who.reason,
		message: who.message
	};
	const petId = who.petId;
	const rawImage = typeof args.image === "string" ? args.image.trim() : "";
	const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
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
		message: "Сопровождающего изображения нет в пуле смайлов.: " + rawImage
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
			return failResult(r.reason, r.message ?? "Не удалось создать");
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
		if (!normalizeBroadcastText(o.text)) return failResult("bad-request", "text пусто");
		const duration = normalizeBroadcastDuration(o.duration);
		if (duration === null) return failResult("bad-request", "duration должно быть ≥0 Валера 31 (миллисекунды)");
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
		if (events === null) return failResult("unknown-owner", "Это 4 owner Не зарегистрирован 2, Просто перерегистрируйтесь");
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
		message: "pet Обязательно: Чтобы указать, каким настольным питомцем управлять"
	};
	if (!flattenPetList(cfg).some((p) => String(p.id) === petId)) return {
		ok: false,
		reason: "unknown-pet",
		message: "Такого настольного питомца не существует: " + petId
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
			if (snap === void 0) return failResult("pose-unavailable", "Пока не получена прямая трансляция этого питомца на компьютер (Рабочий стол не включен, Или он просто перезапустился, и вы еще не успели сообщить об этом.)");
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
			if (outcome === "unknown") return failResult("unknown-playback", "unknown playback");
			if (outcome === "invalid") return failResult("bad-request", "invalid status");
			return okResult({ ok: true });
		}
		if (method !== "GET") return methodNotAllowed();
		const record = playback.get(playbackId);
		if (!record) return failResult("unknown-playback", "unknown playback");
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
				settle(failResult("unknown-playback", "unknown playback"));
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
	const sessionId$1 = typeof payload?.sessionId === "string" ? payload.sessionId.trim() : "";
	if (sessionId$1 === "" || sessionId$1 === UNKNOWN_SESSION_ID) return failResult("bad-request", "sessionId Обязательно");
	if (sessionId$1.length > MAX_SESSION_ID_CHARS) return failResult("bad-request", `sessionId превышает ${MAX_SESSION_ID_CHARS} символ`);
	const ts = Date.now();
	deps.state.writeSection("focusSession", {
		sessionId: sessionId$1,
		ts
	});
	return okResult({
		ok: true,
		sessionId: sessionId$1,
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
			const named = (id, name) => {
				const pid = String(id ?? "");
				return {
					id: pid,
					name: String(name ?? "") || pid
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
		} else return failResult("bad-request", "invalid task");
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
		if (lock.locked(who.petId)) return failResult("locked", "Этот настольный питомец в настоящее время занят, Не могу заснуть");
		const names = pickSleepNames(who.conf.animations);
		if (names === null) return failResult("no-sleep-animations", "Для этого питомца не настроена анимация сна. (animations.sleep)");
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
			if (!todoId.ok) return failResult("bad-request", "todoId должно быть строкой или null");
			if (!await todoIdAccepted(deps, todoId.value)) return failResult("bad-request", "todoId Указанная задача не существует");
			if (has$1(raw, "isPinned") && typeof raw.isPinned !== "boolean") return failResult("bad-request", "isPinned должно быть логическим значением.");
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
		if (!NOTE_ID_PATTERN.test(id)) return failResult("bad-request", "note id Незаконно 2");
		if (method === "PATCH") {
			if (Buffer.byteLength(body ?? "", "utf8") > NOTE_BODY_MAX_BYTES) return payloadTooLarge();
			const raw = parseObjectBody$1(body);
			if (raw === null) return invalidJson();
			const patch = readPatch$1(raw);
			if (patch === null) return failResult("bad-request", "title / body / category / isPinned / isArchived / todoId По крайней мере одно поле неверно");
			if (Object.keys(patch).length === 0) return failResult("bad-request", "Нет полей для обновления.");
			if (patch.todoId !== void 0 && !await todoIdAccepted(deps, patch.todoId)) return failResult("bad-request", "todoId Указанная задача не существует");
			const note = await notes.update(id, patch);
			if (note === null) return failResult("note-not-found", "Такой заметки нет");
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
		return failResult("internal-error", "dsh-pet: Не удалось прочитать и написать заметки.");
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
			if (!due.ok) return failResult("bad-request", "dueAt должно быть меткой времени в миллисекундах или null");
			return okResult({
				ok: true,
				todo: await todos.create({
					text,
					dueAt: due.value
				})
			});
		}
		const id = rest.slice(PREFIX.length + 1);
		if (id === "" || id.includes("/")) return failResult("bad-request", "todo id Незаконно 2");
		if (method === "PATCH") {
			if (Buffer.byteLength(body ?? "", "utf8") > TODO_BODY_MAX_BYTES) return payloadTooLarge();
			const raw = parseObjectBody(body);
			if (raw === null) return invalidJson();
			const patch = readPatch(raw);
			if (patch === null) return failResult("bad-request", "text / dueAt / done По крайней мере одно поле неверно");
			if (Object.keys(patch).length === 0) return failResult("bad-request", "Нет полей для обновления.");
			const todo = await todos.update(id, patch);
			if (todo === null) return failResult("todo-not-found", "Такого дела нет");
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
		return failResult("internal-error", "dsh-pet: Не удалось выполнить ожидающее чтение и запись.");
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
		if (typeof visible !== "boolean") return failResult("bad-request", "visible должно быть логическим");
		const before = deps.pageVisibility.read().visible;
		deps.pageVisibility.set(visible);
		if (before === visible) deps.log.debug("[dsh-pet] Контрольный сигнал видимости страницы: " + (visible ? "Видимый" : "Невидимый"));
		else deps.log.info("[dsh-pet] Видимость страницы → " + (visible ? "Видимый" : "Невидимый") + " (Отчет на веб-странице)");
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
		const run$1 = () => dispatchPetRoute(url, rest, method, body, signal);
		const isConfigQueue = rest === "config" || (rest === "pet-display" || rest === "pet-config") && method === "POST";
		if (isConfigQueue) {
			const pending = configQueue.then(run$1, run$1);
			configQueue = pending.then(() => void 0, () => void 0);
			return pending;
		}
		return run$1();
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
				if (result.kind === "json") sendJson$1(res, result.status, result.obj, result.headers);
				else if (result.kind === "text") sendText(res, result.status, result.body);
				else if (result.kind === "none") {} else sendFile(req, res, result.file, result.contentType);
			} catch (e) {
				res.off("close", onClose);
				if (!res.destroyed && !res.writableEnded) {
					const code = e.code;
					if (code === "body-too-large") sendJson$1(res, 413, failureBody("payload-too-large", "request body too large"));
					else if (code !== "client-aborted") {
						ctx.logger?.warn?.(`[dsh-pet] route failed: ${e instanceof Error ? e.message : String(e)}`);
						sendJson$1(res, 500, failureBody("internal-error", "dsh-pet: internal error"));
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
		description: "Поговорите со настольным питомцем.: Оставьте пустым = Скажи что-нибудь небрежно; Введите сообщение = Обычный разговор",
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
		description: "Выбор домашнего питомца (/chat Цель разговора; Поддержка поля выбора или ручного ввода id/Имя 2)",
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
	const { ctx, effectivePetList, refreshBalance, sleep, sleepRefusalText } = deps;
	ctx.effect(() => ctx.commands.register({
		name: "balance",
		description: "Вручную активировать отображение баланса домашних животных в таблице (Немедленно открыть всплывающее окно баланса)",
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
function parseArgs$1(raw) {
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
	const name = str(event?.data?.name);
	if (name === null) return null;
	if (SILENT_TOOLS.has(name)) return null;
	const args = parseArgs$1(event?.data?.arguments);
	if (name === "pwsh") return pwshDetail(args);
	const entry = own(TOOL_COPY, name);
	if (entry === void 0) return null;
	const rule = own(TOOL_RULES, name);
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
function withSessionId(frame, sessionId$1) {
	return sessionId$1 === "unknown" ? frame : {
		...frame,
		sessionId: sessionId$1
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
async function hasRunningWork(ctx, sessionId$1) {
	const waterfall = ctx.waterfall;
	if (typeof waterfall !== "function") return false;
	try {
		const activity = await waterfall.call(ctx, "workspace/session-activity", { sessionId: sessionId$1 }, () => Promise.resolve([]));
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
	const invalidate = (sessionId$1) => {
		generations.set(sessionId$1, (generations.get(sessionId$1) ?? 0) + 1);
		const timer = timers.get(sessionId$1);
		if (timer === void 0) return;
		clearTimeout(timer);
		timers.delete(sessionId$1);
	};
	/** Освободите ключ генерации сеанса после вынесения решения.: В данный момент таймера нет, В пути нет решения, Ключ остался, но протекает.  */
	const release = (sessionId$1, generation) => {
		if (generations.get(sessionId$1) === generation) generations.delete(sessionId$1);
	};
	const forget = (sessionId$1) => {
		const timer = timers.get(sessionId$1);
		if (timer !== void 0) {
			clearTimeout(timer);
			timers.delete(sessionId$1);
		}
		generations.delete(sessionId$1);
	};
	const schedule = (sessionId$1, commit) => {
		if (disposed) return;
		invalidate(sessionId$1);
		const generation = generations.get(sessionId$1) ?? 0;
		const timer = setTimeout(() => {
			timers.delete(sessionId$1);
			(async () => {
				try {
					if (await deps.hasRunningWork(sessionId$1)) {
						release(sessionId$1, generation);
						return;
					}
				} catch {}
				if (disposed || generations.get(sessionId$1) !== generation) return;
				commit();
				release(sessionId$1, generation);
			})();
		}, delayMs);
		timers.set(sessionId$1, timer);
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
	return { observe(sessionId$1, event) {
		const type = event?.type;
		if (type === "turn/start") {
			sawUserMessage.delete(sessionId$1);
			silent.delete(sessionId$1);
			return false;
		}
		if (type === "user/message" && !sawUserMessage.has(sessionId$1)) {
			sawUserMessage.add(sessionId$1);
			const source = event?.data?.source;
			if (source?.kind === "schedule" && isEnabled()) silent.add(sessionId$1);
		}
		const active = silent.has(sessionId$1);
		if (type === "turn/end") {
			sawUserMessage.delete(sessionId$1);
			silent.delete(sessionId$1);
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
function trackToolPhase(ledger, sessionId$1, phase, lastTodo) {
	if (phase.kind === "call") {
		let pending$1 = ledger.get(sessionId$1);
		if (!pending$1) ledger.set(sessionId$1, pending$1 = new Map());
		pending$1.set(phase.callId ?? Symbol(), phase.detail);
		return {
			task: phase.detail,
			keepWorking: true
		};
	}
	const pending = ledger.get(sessionId$1);
	const key = phase.callId ?? [...pending?.keys() ?? []].find((id) => typeof id === "symbol");
	if (key !== void 0) pending?.delete(key);
	const remaining = [...pending?.values() ?? []];
	if (pending?.size === 0) ledger.delete(sessionId$1);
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
function trackToolEvent(ledger, sessionId$1, input) {
	if (input.detail !== null) return trackToolPhase(ledger, sessionId$1, {
		kind: "call",
		detail: input.detail,
		callId: input.callId
	}, input.lastTodo);
	if (input.type === "tool/result") return trackToolPhase(ledger, sessionId$1, {
		kind: "result",
		callId: input.callId
	}, input.lastTodo);
	return void 0;
}
function registerSessionWatch(deps) {
	const { ctx, cancelTerminalCleanup, lastTodoText, lastReplyText, notifyActivityTimers, publishWorkStatus, pushNotifyFrame, scheduleCompletionNotify, scheduleTerminalCleanup, terminalTimers, toolsInFlight, turnFlags, workStatus } = deps;
	const settle = createCompletionSettle({ hasRunningWork: (sessionId$1) => hasRunningWork(ctx, sessionId$1) });
	const workSilentRounds = createScheduleRounds(deps.isAutomationSilent);
	const notifySilentRounds = createScheduleRounds(deps.isAutomationSilent);
	/** Уже 2 turn/start, Но первое пользовательское сообщение в этом раунде еще не пришло: Я не знал, стоит ли мне писать, пока не узнал новости. thinking.  */
	const awaitingFirstUser = new Set();
	/** Сеанс завершается, но состояние завершения не должно генерироваться, Очистить записи и кэш каждого сеанса: Сохраните его, и он всегда будет занимать витрину, как старый ларек..  */
	const resetSession = (sessionId$1) => {
		awaitingFirstUser.delete(sessionId$1);
		turnFlags.delete(sessionId$1);
		settle.forget(sessionId$1);
		cancelTerminalCleanup(sessionId$1);
		lastTodoText.delete(sessionId$1);
		toolsInFlight.delete(sessionId$1);
		workStatus.clear(sessionId$1);
		publishWorkStatus();
	};
	ctx.effect(() => {
		const dispose = ctx.on("session/event", (session, event) => {
			const type = event?.type;
			if (!type) return;
			const sessionId$1 = String(session?.header?.id ?? session?.id ?? "unknown");
			if (workSilentRounds.observe(sessionId$1, event)) {
				if (type === "user/message" || type === "turn/end") resetSession(sessionId$1);
				return;
			}
			settle.invalidate(sessionId$1);
			const seq = Number(event.seq ?? 0);
			if (type === "todo/write") {
				const text = currentTaskFromTodo(event);
				lastTodoText.set(sessionId$1, text);
				if ((toolsInFlight.get(sessionId$1)?.size ?? 0) > 0) return;
				if (workStatus.has(sessionId$1)) {
					workStatus.setTask(sessionId$1, text);
					publishWorkStatus();
				}
				return;
			}
			if (type === "user/message") {
				const source = event?.data?.source;
				if (source?.kind === "goal") {
					const flags = turnFlags.get(sessionId$1) ?? {
						goalRound: false,
						closing: null
					};
					flags.goalRound = true;
					turnFlags.set(sessionId$1, flags);
				}
				if (awaitingFirstUser.delete(sessionId$1) && workStatus.setState(sessionId$1, "thinking", seq)) publishWorkStatus();
				return;
			}
			if (type === "turn/start") {
				turnFlags.set(sessionId$1, {
					goalRound: false,
					closing: null
				});
				awaitingFirstUser.add(sessionId$1);
				workStatus.setTask(sessionId$1, null);
				lastTodoText.delete(sessionId$1);
				toolsInFlight.delete(sessionId$1);
				publishWorkStatus();
				return;
			}
			if (type === "tool/call" && String(event?.data?.name ?? "") === GOAL_UPDATE_TOOL) {
				const action = goalUpdateAction(String(event?.data?.arguments ?? ""));
				if (action) {
					const flags = turnFlags.get(sessionId$1) ?? {
						goalRound: false,
						closing: null
					};
					flags.closing = action;
					turnFlags.set(sessionId$1, flags);
				}
			}
			let next = reduceWorkStatus(event, turnFlags.get(sessionId$1));
			if (!next) {
				if (type === "turn/end") resetSession(sessionId$1);
				return;
			}
			if (type === "turn/end" && next === "success") {
				if (!shouldNotifySession(session)) {
					resetSession(sessionId$1);
					return;
				}
				settle.schedule(sessionId$1, () => {
					if (!workStatus.setState(sessionId$1, "success", seq)) return;
					publishWorkStatus();
					scheduleTerminalCleanup(sessionId$1);
				});
				return;
			}
			const detail = type === "tool/call" ? toolDetailFromEvent(event) : null;
			const outcome = trackToolEvent(toolsInFlight, sessionId$1, {
				type,
				callId: toolCallIdOf(event),
				detail,
				lastTodo: lastTodoText.get(sessionId$1) ?? null
			});
			if (outcome?.keepWorking) next = "working";
			const changed = workStatus.setState(sessionId$1, next, seq);
			if (outcome?.task !== void 0) workStatus.setTask(sessionId$1, outcome.task);
			publishWorkStatus();
			if (!changed) return;
			if (next === "success" || next === "error") scheduleTerminalCleanup(sessionId$1);
			else cancelTerminalCleanup(sessionId$1);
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
const isDesktopVisible$1 = (display) => display === "desktop" || display === "both";
/** Теперь прочитайте конфигурацию и рассчитайте оценку; Выбрасывается, когда его невозможно прочитать, Метод деградации определяется каждой функцией значения.  */
function readDecision(configPaths) {
	const merged = readAllConfig(configPaths);
	const pets = flattenPetList(merged);
	return {
		pets,
		desktopPets: pets.filter((pet) => isDesktopVisible$1(pet.display))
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
			return effectivePetList().filter((pet) => isDesktopVisible$1(pet.display)).map((pet) => ({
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
//#region src/standalone/shims/dsh-credentials.ts
function credentialRef(ref) {
	return ref;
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
//#region src/standalone/shims/dsh-llm.ts
function createUserMessage(input) {
	return {
		role: "user",
		content: input.content,
		source: input.source
	};
}
function createAssistantMessage(input) {
	return {
		role: "assistant",
		content: input.content,
		source: input.source
	};
}
var BlockAssembler = class {
	/** Собраны фрагменты текста.  */
	chunks = [];
	/** Собрать текстовый блок; Остальные типы игнорируются.  */
	push(chunk) {
		if (chunk !== null && typeof chunk === "object" && chunk.type === "text") {
			const text = chunk.text;
			if (typeof text === "string") this.chunks.push(text);
		}
	}
	/** Возвращает текущий результат сборки..  */
	blocks() {
		const text = this.chunks.join("");
		return text === "" ? [] : [{
			type: "text",
			text
		}];
	}
};
function ReasoningEffortId(id) {
	return id;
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
		for (const name of actions) {
			if (typeof name !== "string" || name === "") continue;
			if (!out.includes(name)) out.push(name);
		}
	}
	return out;
}
function actionInstruction(names) {
	return "\n\n[Действие] В конце ответа вы можете при желании выполнить действие, чтобы показать пользователю, Выберите из следующего списка тот, который лучше всего соответствует текущему контексту.: \n" + names.map((name) => "- " + name).join("\n") + "\nЕсли выбрано, напишите его на новой строке в конце ответа. [Действие:имя 2] (Имя скопировано точно); Вообще не пишите этот тег, если он не подходит.. ";
}
function extractChatAction(text, names) {
	const tag = /\[Действие[:: ]\s*([^\]\n]+?)\s*\]/g;
	let action;
	let tagged = false;
	const cleaned = text.replace(tag, (_tag, raw) => {
		tagged = true;
		const name = raw.trim();
		if (action === void 0 && names.includes(name)) action = name;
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
	const { kind, failure: failure$1 } = finish ?? {};
	if (kind === "aborted") return "Генерация отменена";
	if (kind === "max-tokens") return "Выход достигает верхнего предела, Текст не создан";
	if (kind !== "error") return "Модель не вернула текст";
	const { message, code } = failure$1 ?? {};
	if (typeof message === "string" && message.trim() !== "") return message;
	if (typeof code === "string" && code.trim() !== "") return code;
	return "Причина сбоя не указана";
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
		const name = entry.name;
		const from = dayOfYearOf(year, fromMd);
		const to = dayOfYearOf(year, toMd);
		if (today < from) {
			const ahead = from - today;
			if (ahead > SEASON_AHEAD) continue;
			return {
				clause: ahead === 1 ? "Выпустите завтра" + name + "Валера 44" : "Скоро будет выпущено" + name + "Валера 44",
				priority
			};
		}
		if (today <= to) {
			if (today === from) return {
				clause: name + "началось",
				priority
			};
			if (to - today < SEASON_ENDING_AHEAD) return {
				clause: name + "Всё почти закончилось",
				priority
			};
			return {
				clause: "Играю" + name,
				priority
			};
		}
		const rest = today - to - 1;
		if (rest >= SEASON_AFTER) continue;
		return {
			clause: rest <= 1 ? name + "Только что закончилось" : name + "Всё закончилось так быстро",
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
	const name = String(parts.name || parts.id);
	const nameLine = name ? "Ваше имя“" + name + "”. " : "";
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
		const run$1 = chatQueue.then(fn, fn);
		chatQueue = run$1.then(() => void 0, () => void 0);
		return run$1;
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
			message: "Такого настольного питомца не существует: " + petId
		};
		const whisperVoiceOn = cfg.main?.voiceWhisperEnabled === true;
		const manualVoiceOn = cfg.main?.voiceEnabled === true;
		const voiceOff = kind === "whisper" ? !whisperVoiceOn : !manualVoiceOn;
		const target = voiceOff ? void 0 : voiceTo ?? voiceTargetFor(found.pet);
		const system = petSystemPrompt(found, { env: await currentEnvironment() });
		const pool = readMemePool(found.conf.memes, memeDirsFor(found.entry));
		const forced = image === void 0 ? void 0 : matchMeme(pool, image);
		if (image !== void 0 && forced === void 0) return {
			ok: false,
			reason: "unknown-image",
			message: "Пакета смайлов нет в пуле: " + image
		};
		const meme = forced ?? (found.conf.whisperImageEnabled === true ? pickMeme(pool) : void 0);
		const result = await generateWhisper(ctx, {
			system,
			meme,
			preferred: configuredModel(found.conf, "whisperModel")
		});
		if (!result.ok) {
			log.warn("[dsh-pet] Не удалось создать сломанные мысли. pet=" + petId + " reason=" + result.reason + (result.message ? " " + result.message : ""));
			return result;
		}
		state.writePet(petId, "say", {
			text: result.text,
			...result.image ? { image: result.image } : {},
			...target ? { voiceTo: target } : {}
		});
		log.info(`[dsh-pet] Сломанные мысли были успешно сгенерированы pet=${petId}, ${result.text.length} слова` + (result.image ? `, С картинками=${result.image}` : ""));
		return {
			ok: true,
			text: result.text,
			...result.image ? { image: result.image } : {}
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
		const pool = found.conf.chatImageEnabled === true ? limitPool(readMemePool(found.conf.memes, memeDirsFor(found.entry)), Number(found.conf.chatImageLimit)) : [];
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
	const chatWithPet = async (petId, text, image) => {
		const env = await currentEnvironment();
		const epochAtStart = deletedEpoch.get(petId) ?? 0;
		const context = await withMemoryLock(() => readContext(petId, env));
		if (context === null) return {
			ok: false,
			reason: "unknown-pet",
			message: "Такого настольного питомца не существует: " + petId
		};
		const { cfg, found, pool, actions, list, system } = context;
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
		const generated = await generateReply(provider, {
			ctx,
			system: body.system,
			history: body.history,
			userText: body.userText,
			pool,
			actions,
			preferred: configuredModel(found.conf, "chatModel"),
			image
		});
		if (!generated.ok) return generated;
		const now = Date.now();
		const persisted = await writeTurn({
			petId,
			entryKey: found.entry,
			text,
			reply: {
				text: generated.text,
				...generated.image !== void 0 ? { image: generated.image } : {},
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
			...generated.image !== void 0 ? { image: generated.image } : {}
		});
		else log.info("[dsh-pet] История удалена во время сборки, Пропустить обратную запись и получить pet=" + petId);
		if (generated.action !== void 0) {
			const record = playback.create(petId, generated.action);
			state.writePet(petId, "anim", {
				name: generated.action,
				playbackId: record.playbackId
			});
		}
		const replyVoiceTo = cfg.main?.voiceEnabled === true ? voiceTargetFor(found.pet) : void 0;
		if (generated.text !== "") state.writePet(petId, "say", {
			text: generated.text,
			...generated.image ? { image: generated.image } : {},
			...generated.action !== void 0 ? { anim: false } : {},
			...replyVoiceTo ? { voiceTo: replyVoiceTo } : {}
		});
		return {
			ok: true,
			text: generated.text,
			...generated.image ? { image: generated.image } : {}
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
			message: "Такого настольного питомца не существует: " + petId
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
		const endpoint$1 = deps.endpoint().trim();
		if (endpoint$1 === "") return void 0;
		const cacheKey$1 = endpoint$1 + "\0" + petId;
		const cached$4 = scopes.get(cacheKey$1);
		if (cached$4 !== void 0) return cached$4;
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
	const describe = (list) => list === void 0 ? "не удалось" : list.length + " Статья";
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
	const cancelTerminalCleanup = (sessionId$1) => {
		const t = terminalTimers.get(sessionId$1);
		if (t === void 0) return;
		clearTimeout(t);
		terminalTimers.delete(sessionId$1);
	};
	/** Запланируйте таймер окончательной очистки состояния (Один за сеанс, Уже пропущено) */
	const scheduleTerminalCleanup = (sessionId$1) => {
		if (terminalTimers.has(sessionId$1)) return;
		const t = setTimeout(() => {
			terminalTimers.delete(sessionId$1);
			const sessionState = workStatus.stateOf(sessionId$1);
			if (sessionState === "success" || sessionState === "error") {
				workStatus.clear(sessionId$1);
				turnFlags.delete(sessionId$1);
				lastTodoText.delete(sessionId$1);
				toolsInFlight.delete(sessionId$1);
				publishWorkStatus();
			}
		}, TERMINAL_KEEP_MS);
		terminalTimers.set(sessionId$1, t);
	};
	/** Один ожидающий таймер на сеанс (Если один и тот же сеанс завершается непрерывно, будет сохранен только последний сеанс.: «Последний пришел» переопределяет «первым пришел», Та же семантика, что и для однослотового кадра) */
	const notifyActivityTimers = new Map();
	/** Запланируйте таймер люка: Нажимайте на этот кадр только тогда, когда будет подтверждено, что точка свободна. */
	const scheduleCompletionNotify = (sessionId$1, event) => {
		const replyText = lastReplyText.get(sessionId$1);
		lastReplyText.delete(sessionId$1);
		const prev = notifyActivityTimers.get(sessionId$1);
		if (prev !== void 0) clearTimeout(prev);
		notifyActivityTimers.set(sessionId$1, setTimeout(() => {
			notifyActivityTimers.delete(sessionId$1);
			(async () => {
				if (await hasRunningWork(ctx, sessionId$1)) return;
				const frame = reduceNotifyFrame(event, replyText);
				if (frame) pushNotifyFrame(withSessionId(frame, sessionId$1));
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
		const fail$1 = (reason, message) => ({
			ok: false,
			res: failResult(reason, message)
		});
		const petId = String(params.get("pet") ?? "").trim();
		if (!petId) return fail$1("pet-required", "pet Обязательно: Чтобы указать, каким настольным питомцем управлять");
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
		if (!found) return fail$1("unknown-pet", "Такого настольного питомца не существует: " + petId);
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
			workFlushTimer ??= setTimeout(() => {
				workFlushTimer = null;
				publishWorkStatus();
			}, wait);
			return;
		}
		if (workFlushTimer !== null) {
			clearTimeout(workFlushTimer);
			workFlushTimer = null;
		}
		publishedWork = key;
		publishedState = snap.state;
		publishedWorkAt = Date.now();
		const sessionId$1 = snap.sessionId === null || snap.sessionId === EXTERNAL_WORK_SESSION ? null : snap.sessionId;
		state.writeSection("workStatus", {
			state: snap.state,
			task: snap.task,
			sessionId: sessionId$1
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
		desktopOnly ??= petId;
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
			timer = setTimeout(() => void run$1(), TICK_MS);
		}
		/** Проведите один такт, а затем выстройте следующий такт.: Проверять один раз при запуске, не ждет первой точки.  */
		async function run$1() {
			timer = null;
			await tick();
			arm();
		}
		run$1();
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
	for (const name of names) {
		if (!CACHED_EXTENSIONS.some((ext) => name.endsWith(ext))) continue;
		const file = join(dir, name);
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
		const run$1 = chain.then(task, task);
		chain = run$1.then(() => void 0, () => void 0);
		return run$1.finally(() => {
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
		const cached$4 = await findCached(call.target);
		if (cached$4) {
			log?.info?.(`[dsh-pet] voice speak: cache=hit chars=${call.text.length} voice=${call.resolved.limitedId}`);
			return {
				ok: true,
				file: cached$4,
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
			const run$1 = await withDeadline(signal, timeoutMs, (inner) => provider.transcribe({
				audio: parsed.value.audio,
				signal: inner
			}));
			if (!run$1.ok) return {
				ok: false,
				reason: run$1.unavailable ? "unsupported" : "generate-error",
				message: run$1.message
			};
			if (typeof run$1.value !== "string") return {
				ok: false,
				reason: "generate-error",
				message: "invalid transcript from provider"
			};
			return {
				ok: true,
				text: run$1.value
			};
		}
	};
}

//#endregion
//#region src/host/index.ts
/** Подсказки о перефразировании поисковых запросов: В сочетании с недавними раундами восстановления ссылок, Пока есть один запрос, который можно получить, Не объясняй, Нет нескольких строк.  */
const REWRITE_QUERY_SYSTEM = "Перепишите предложение пользователя в запрос для извлечения долговременной памяти: Восстановление на основе последних раундов диалога«это 2»«Это 2»«Продолжить»Этот тип ссылки, Оставьте существительные и уточнения, необходимые для поиска., Убрать любезности, Модальные частицы и заголовки, Не объясняй, Без кавычек, Не переносить. Выводить только сам запрос. ";
function apply(ctx) {
	const setup = createHostSetup(ctx);
	const { userRoot, log, configPaths, thumbUserRoot, memeDirsFor, standaloneAiPolicy, standaloneAiBalance, state, playback, workStatus, EXTERNAL_WORK_SESSION, nextExternalWorkSeq } = setup;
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
	const chatMemory = createChatMemory({
		ctx,
		configPaths,
		log,
		memeDirsFor,
		playback,
		state,
		userRoot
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
	ensureDshSpeechProvider({ speechToText: () => setup.optionalService("speechToText") });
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
				const name = readAllConfig(configPaths).main?.voiceName;
				return typeof name === "string" && name ? name : void 0;
			}
		}),
		speech: createHearService({ configuredProvider: () => {
			const provider = readAllConfig(configPaths).main?.speechProvider;
			return typeof provider === "string" && provider ? provider : void 0;
		} }),
		balance: { list: listBalanceProviders },
		memory: { list: listChatMemoryProviders }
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
//#region src/standalone/server/options.ts
const DEFAULT_STANDALONE_PORT = 3080;
const PORT_SCAN_LIMIT = 25;

//#endregion
//#region src/standalone/settings.ts
/** Проверка адреса интерфейса: Разрешены только чистые HTTP или HTTPS Адрес, Учетные данные не введены URL.  */
const endpoint = z.string().max(2048).refine((value) => {
	if (value === "") return true;
	try {
		const url = new URL(value);
		return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
	} catch {
		return false;
	}
}, "Адрес интерфейса должен быть HTTP(S) Адрес, и не может содержать номер счета, Параметры или фрагменты запроса");
/** Контракт на установку патча: Неизвестные поля всегда отклоняются..  */
const settingsSchema = z.object({
	protocol: z.enum(["openai-compatible", "anthropic"]).optional(),
	baseUrl: endpoint.optional(),
	service: z.string().max(40).optional(),
	keys: z.record(z.string(), z.string().max(8192)).optional(),
	profiles: z.record(z.string(), z.object({
		protocol: z.string().max(40),
		baseUrl: endpoint,
		model: z.string().max(200)
	}).strict()).optional(),
	clearKey: z.boolean().optional(),
	deepseekApiKey: z.string().max(4096).optional(),
	clearDeepseekKey: z.boolean().optional(),
	automaticWhispers: z.boolean().optional(),
	whisperIntervalSec: z.number().int().min(60).max(86400).optional(),
	maxTokens: z.number().int().min(128).max(4096).optional(),
	timeoutMs: z.number().int().min(1e3).max(6e4).optional()
}).strict();
function validateSettings$1(input) {
	const result = settingsSchema.safeParse(input);
	if (!result.success) throw new Error("Неверная настройка.: Пожалуйста, проверьте соглашение, адрес интерфейса, интервал 2 (По крайней мере только 60 секунд)и верхний предел вывода (128–4096)");
	return result.data;
}
/** Белый список полей, которые могут появляться в ответах.  */
const publicNames = [
	"protocol",
	"baseUrl",
	"service",
	"model",
	"profiles",
	"services",
	"savedKeys",
	"automaticWhispers",
	"whisperIntervalSec",
	"maxTokens",
	"timeoutMs",
	"hasKey",
	"hasDeepseekKey"
];
function publicSettings(input) {
	if (input === null || typeof input !== "object") return {};
	const record = input;
	return Object.fromEntries(publicNames.filter((name) => Object.prototype.hasOwnProperty.call(record, name)).map((name) => [name, record[name]]));
}

//#endregion
//#region src/standalone/request-security.ts
function rejectRequest(res, status, error) {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	res.end(JSON.stringify({ error }));
	return false;
}
/** Путь только для чтения без токена; Операции записи и конфиденциальные пути должны содержать токены.  */
function publicRead(req) {
	const path = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
	if (req.method !== "GET" && req.method !== "HEAD") return false;
	if (["/standalone-ai/settings", "/shutdown"].includes(path)) return false;
	if (/^\/dsh-pet-\d+\/(?:whisper|chat)(?:\/|$)/.test(path)) return false;
	return [
		"/",
		"/health",
		"/standalone-ai/",
		"/standalone-ai/settings.js",
		"/standalone-ai/settings.css",
		"/standalone-ai/chat-panel.js",
		"/standalone-ai/icon.png"
	].includes(path) || /^\/dsh-pet-\d+\//.test(path);
}
/** Установить учетные данные страницы cookie: Выдается после первого доступа по токену, Замените токен, который был удален из адресной строки при обновлении..  */
const TOKEN_COOKIE = "dsh_pet_token";
/** Фиксированная форма токена: 32 Байт base64url. Сначала выполняется проверка формы, Только сравнение безопасности по времени предполагает одинаковую длину.  */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
/** Откуда Cookie Удалите учетные данные этой службы из своей головы; Если нет, возвращается пустая строка..  */
function readTokenCookie(req) {
	const raw = req.headers.cookie;
	if (typeof raw !== "string") return "";
	for (const part of raw.split(";")) {
		const separator = part.indexOf("=");
		if (separator < 0) continue;
		if (part.slice(0, separator).trim() !== TOKEN_COOKIE) continue;
		return part.slice(separator + 1).trim();
	}
	return "";
}
function createRequestSecurity() {
	const token = randomBytes(32).toString("base64url");
	return {
		token,
		authenticatedUrl(baseUrl) {
			const base = new URL(baseUrl);
			if (base.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(base.hostname) || base.username || base.password) throw new Error("Адрес настройки должен быть локальным компьютером. HTTP Адрес");
			return `${base.origin}/standalone-ai/#token=${token}`;
		},
		authorize(req, res, allowFileOrigin = false) {
			const host = req.headers.host;
			const port = req.socket.localPort;
			if (!port || host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return rejectRequest(res, 403, "Разрешен только текущий локальный адрес");
			const fileOrigin = allowFileOrigin && (req.headers.origin === "null" || req.headers.origin === void 0 || req.headers.origin === "file://");
			if (!fileOrigin && (req.headers.origin !== void 0 && req.headers.origin !== `http://${host}` || req.headers["sec-fetch-site"] === "cross-site")) return rejectRequest(res, 403, "Межсайтовые запросы не разрешены.");
			try {
				if (publicRead(req) && !fileOrigin) return true;
			} catch {
				return rejectRequest(res, 400, "Адрес запроса недействителен.");
			}
			const header = req.headers["x-dsh-pet-token"];
			const fromHeader = typeof header === "string" && TOKEN_SHAPE.test(header);
			const supplied = fromHeader ? header : readTokenCookie(req);
			if (!TOKEN_SHAPE.test(supplied) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) return rejectRequest(res, 403, "Пожалуйста, заново откройте настройки из меню настольных питомцев.");
			if (fromHeader && readTokenCookie(req) !== token) res.setHeader("set-cookie", `${TOKEN_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`);
			return true;
		}
	};
}
function secureResponse(res, pathname) {
	const writeHead = res.writeHead.bind(res);
	const isPublicOp = pathname === "/" || pathname === "/health";
	res.writeHead = (status, ...args) => {
		const filtered = isPublicOp ? args : args.map((value) => {
			if (Array.isArray(value)) return value.reduce((result, item, index) => {
				if (index % 2 === 0 && !String(item).toLowerCase().startsWith("access-control-")) return [
					...result,
					String(item),
					String(value[index + 1])
				];
				return result;
			}, []);
			if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([name]) => !name.toLowerCase().startsWith("access-control-")));
			return value;
		});
		if (!isPublicOp) {
			for (const name of res.getHeaderNames()) if (name.toLowerCase().startsWith("access-control-")) res.removeHeader(name);
		}
		res.setHeader("x-content-type-options", "nosniff");
		res.setHeader("referrer-policy", "no-referrer");
		res.setHeader("cache-control", "no-store");
		return Reflect.apply(writeHead, res, [status, ...filtered]);
	};
}

//#endregion
//#region src/standalone/server/respond.ts
function matches(route, pathname) {
	if (route.kind === "exact") return pathname === route.path;
	return pathname === route.path || pathname.startsWith(`${route.path}/`);
}
function sendJson(res, status, body, cors = false) {
	const payload = JSON.stringify(body);
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"content-length": Buffer.byteLength(payload),
		...cors ? { "access-control-allow-origin": "*" } : {}
	});
	res.end(payload);
}
function sendAsset(res, body, type) {
	res.writeHead(200, {
		"content-type": `${type}; charset=utf-8`,
		"content-length": Buffer.byteLength(body),
		"content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'",
		"x-frame-options": "DENY"
	});
	res.end(body);
}
function sendIcon(res, icon) {
	res.writeHead(200, {
		"content-type": "image/png",
		"content-length": icon.length,
		"cache-control": "no-store",
		"x-content-type-options": "nosniff"
	});
	res.end(icon);
}
function fail(res, _error, logger) {
	logger.error("Не удалось обработать маршрут в автономном режиме. (Подробности опущены в целях защиты учетных данных.)");
	if (res.headersSent) res.destroy();
	else sendJson(res, 500, { error: "Локальная служба временно не может обработать запрос." });
}

//#endregion
//#region src/standalone/server/handlers.ts
/** Прочитайте тело запроса и разберите его на JSON; Считать пустое тело пустым объектом.  */
async function readJsonBody(req) {
	const chunks = [];
	await new Promise((resolve$1, reject) => {
		req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
		req.once("end", resolve$1);
		req.once("error", reject);
	});
	const text = Buffer.concat(chunks).toString("utf8");
	return text ? JSON.parse(text) : {};
}
/** Принимаются только черновики в объектной форме.; массив, Скаляр и null Всегда считать незаполненным.  */
function asDraft(body) {
	return body !== null && typeof body === "object" && !Array.isArray(body) ? body : {};
}
function settingsHandler(ai) {
	let windowStart = Date.now();
	let count = 0;
	return async (req, res) => {
		if (!ai) {
			rejectRequest(res, 503, "Этот аппарат AI Настройки еще не готовы");
			return;
		}
		if (req.method === "GET") {
			sendJson(res, 200, publicSettings(ai.getSettings()));
			return;
		}
		if (req.method !== "POST") {
			rejectRequest(res, 405, "поддерживает только 2 GET или POST");
			return;
		}
		if (Date.now() - windowStart >= 6e4) {
			windowStart = Date.now();
			count = 0;
		}
		count += 1;
		if (count > 20) {
			rejectRequest(res, 429, "Сохраняйтесь слишком часто, Повторите попытку позже.");
			return;
		}
		if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
			rejectRequest(res, 415, "Пожалуйста, используйте 3 JSON Сохранить настройки");
			return;
		}
		try {
			const input = validateSettings$1(await readJsonBody(req));
			sendJson(res, 200, publicSettings(await ai.saveSettings(input)));
		} catch {
			rejectRequest(res, 400, "Настройки не сохранены: Пожалуйста, проверьте адрес интерфейса, Название модели, Диапазон ключей и значений");
		}
	};
}
function testHandler(ai) {
	return async (req, res) => {
		if (req.method !== "POST") {
			rejectRequest(res, 405, "поддерживает только 2 POST");
			return;
		}
		try {
			const input = asDraft(await readJsonBody(req));
			if (ai?.testConnection) sendJson(res, 200, await ai.testConnection(input));
			else sendJson(res, 200, {
				ok: false,
				message: "В текущей среде не предусмотрены возможности тестирования."
			});
		} catch {
			sendJson(res, 400, {
				ok: false,
				message: "Неверный формат запроса."
			});
		}
	};
}
function modelsHandler(ai) {
	return async (req, res) => {
		if (req.method !== "POST") {
			rejectRequest(res, 405, "поддерживает только 2 POST");
			return;
		}
		if (!ai?.discoverModels) {
			sendJson(res, 200, {
				ok: false,
				code: "input",
				message: "Возможность инвентаризации моделей не настроена в текущей среде."
			});
			return;
		}
		try {
			sendJson(res, 200, await ai.discoverModels(asDraft(await readJsonBody(req))));
		} catch {
			sendJson(res, 400, {
				ok: false,
				code: "input",
				message: "Неверный формат запроса."
			});
		}
	};
}
function balanceHandler(ai) {
	return async (req, res) => {
		if (req.method !== "POST") {
			rejectRequest(res, 405, "поддерживает только 2 POST");
			return;
		}
		if (!ai?.queryBalance) {
			sendJson(res, 200, {
				ok: false,
				provider: "",
				reason: "unsupported"
			});
			return;
		}
		try {
			sendJson(res, 200, await ai.queryBalance());
		} catch {
			sendJson(res, 200, {
				ok: false,
				provider: "",
				reason: "fetch-error",
				message: "Не удалось выполнить запрос баланса"
			});
		}
	};
}

//#endregion
//#region src/shared/avatar.ts
const LOGO_URL = ROUTE_PATH + "/logo";

//#endregion
//#region src/shared/physics/constants.ts
const GRAVITY = 1400;
const RESTITUTION = .78;
const GROUND_FRICTION = 2.5;
const DEFAULT_PHYSICS = {
	gravity: GRAVITY,
	restitution: RESTITUTION,
	groundFriction: GROUND_FRICTION,
	ceilingBounce: true,
	throwPower: 1,
	petCollision: true,
	hapticEnabled: true,
	tiltGravity: true,
	shakeThrow: true,
	dragSpring: true,
	flightTilt: true
};

//#endregion
//#region src/shared/weights.ts
const DEFAULT_WEIGHTS = {
	idle: 10,
	turn: 5,
	move: 5
};

//#endregion
//#region src/standalone/settings-page/script/ai.ts
function aiScript() {
	return `
const AI_SETTINGS_URL = '/standalone-ai/settings';
const AI_TEST_URL = '/standalone-ai/test';
const AI_BALANCE_URL = '/standalone-ai/balance';

/** Исправление поставщика специальных услуг. id: Нет интерфейса баланса.  */
const CUSTOM_SERVICE_ID = 'custom';

/** Каталог поставщика услуг: Настройте только первый кадр, После прочтения настроек замените всю копию на каталог, выданный бэкендом..  */
let serviceCatalog = [{ id: CUSTOM_SERVICE_ID, label: 'Пользовательский', keyName: 'CUSTOM_API_KEY', protocol: 'openai-compatible' }];
/** Текущий поставщик услуг, и раскрывающийся список, Название поля для ключей, Синхронизация кнопки баланса.  */
let currentService = CUSTOM_SERVICE_ID;
/** Имя сохраненного ключа, для отображения службой«сохранено».  */
let savedKeys = [];
/** Запоминается каждым поставщиком услуг индивидуально profile: Соглашение 2, Адрес, модель.  */
let profilesByService = {};

async function aiRequest(method, body) {
  const response = await fetch(AI_SETTINGS_URL, {
    method: method,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: body
      ? { 'X-DSH-Pet-Token': TOKEN, 'Content-Type': 'application/json' }
      : { 'X-DSH-Pet-Token': TOKEN },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    if (response.status === 403) throw new Error('Срок действия открытых учетных данных истек. Пожалуйста, заново откройте настройки из меню настольных питомцев.. ');
    if (response.status === 429) throw new Error('Сохраняйтесь слишком часто, Подождите минуту и повторите попытку.. ');
    throw new Error('Настройки не сохранены. Пожалуйста, проверьте адрес интерфейса, Название модели и ключ, Попробуйте еще раз 5. ');
  }
  return response.json();
}

/** Нажмите id Получить запись поставщика услуг; Неизвестно id Возврат к первому элементу каталога.  */
function serviceInfo(id) {
  for (let i = 0; i < serviceCatalog.length; i++) {
    if (serviceCatalog[i].id === id) return serviceCatalog[i];
  }
  return serviceCatalog[0];
}

/** Получите информацию от поставщика услуг profile; По умолчанию пустое значение., Не читайте первый кадр undefined.  */
function profileOf(id) {
  const profile = profilesByService[id];
  if (profile && typeof profile === 'object') return profile;
  return { protocol: 'openai-compatible', baseUrl: '', model: '' };
}

/** Сохранил ли поставщик услуг ключ.  */
function hasSavedKey(id) {
  return savedKeys.indexOf(serviceInfo(id).keyName) >= 0;
}

/** Изменить соглашение с поставщиком услуг, Адрес, Модель заполните форму.  */
function applyProfile(id) {
  const profile = profileOf(id);
  if (protocolSelect) protocolSelect.setValue(String(profile.protocol || 'openai-compatible'));
  byId('baseUrl').value = typeof profile.baseUrl === 'string' ? profile.baseUrl : '';
  byId('model').value = typeof profile.model === 'string' ? profile.model : '';
}

/** Нарисуйте статус текущего поставщика услуг в поле ключа и кнопке баланса..  */
function paintServiceState() {
  byId('key-label').textContent = serviceInfo(currentService).label + ' API Ключ 2';
  const saved = hasSavedKey(currentService);
  byId('key-state').textContent = saved ? 'сохранено · Не повторять' : 'Еще не установлено';
  byId('key-actions').hidden = !saved;
  // Ящик для ключей окончательно очищен: Оставьте пустым, чтобы сохранить тот, который сохранен службой.. 
  byId('apiKey').value = '';
  byId('apiKey').disabled = false;
  // Для поставщиков индивидуальных услуг отсутствует интерфейс баланса.; Встроенный сервис использует собственный ключ. 
  const balance = byId('balance-btn');
  if (balance) balance.disabled = currentService === CUSTOM_SERVICE_ID;
}

/** Обновить всю панель со прочитанными настройками.  */
function populateAi(data) {
  if (Array.isArray(data.services) && data.services.length) {
    serviceCatalog = data.services;
    if (serviceSelect) {
      serviceSelect.setOptions(
        data.services.map(function (entry) {
          return { value: entry.id, label: entry.label };
        }),
      );
    }
  }
  savedKeys = Array.isArray(data.savedKeys) ? data.savedKeys : [];
  profilesByService = data.profiles && typeof data.profiles === 'object' ? data.profiles : {};
  currentService = typeof data.service === 'string' ? data.service : CUSTOM_SERVICE_ID;
  // В старом бэкэнде нет profiles время, Создайте одну копию с мозаичным полем, Поведение панели не изменилось.. 
  if (!profilesByService[currentService]) {
    profilesByService[currentService] = {
      protocol: data.protocol === 'anthropic' ? 'anthropic' : 'openai-compatible',
      baseUrl: typeof data.baseUrl === 'string' ? data.baseUrl : '',
      model: typeof data.model === 'string' ? data.model : '',
    };
  }
  if (serviceSelect) serviceSelect.setValue(currentService);
  applyProfile(currentService);
  paintServiceState();
  byId('deepseek-key-state').textContent = data.hasDeepseekKey ? 'сохранено · Не повторять' : 'Еще не установлено';
  byId('deepseek-key-actions').hidden = data.hasDeepseekKey !== true;
  byId('deepseekApiKey').value = '';
  byId('deepseekApiKey').disabled = false;
}

/** Пользователь сменил поставщика услуг: Заполнить семейное соглашение/Адрес/модель, Следите за остальным статусом.  */
function onServicePicked(id) {
  currentService = id;
  applyProfile(id);
  // Кандидаты, привлеченные предыдущей компанией, не могут быть использованы для сопоставления с этой компанией. 
  forgetModelOptions();
  paintServiceState();
  const result = byId('balance-result');
  if (result) {
    result.className = 'status';
    result.textContent = '';
    result.dataset.ok = '';
    result.dataset.error = '';
  }
  markDirty(true);
}

/** Преобразуйте результат баланса в одну строку читаемого текста; Всегда объясняйте причину неудачи., Не отображать поддельные номера.  */
function describeBalance(data) {
  if (!data || data.ok !== true) {
    if (data && data.reason === 'credential-missing') return 'Отсутствует ключ: Пожалуйста, сохраните данные выбранного поставщика услуг. API Ключ 2. ';
    if (data && data.reason === 'unsupported') return 'Этот поставщик услуг не предоставляет запрос баланса. ';
    return data && data.message ? 'Не удалось выполнить запрос: ' + data.message : 'Не удалось выполнить запрос, Пожалуйста, повторите попытку позже.. ';
  }
  const payload = data.data || {};
  if (data.shape === 'money' && payload.wallets) {
    return payload.wallets
      .map(function (wallet) {
        return wallet.currency + ' ' + wallet.total;
      })
      .join(' / ');
  }
  if (data.shape === 'points') return payload.total + ' ' + payload.unit;
  if (data.shape === 'windows') return 'Использовано ежемесячно ' + payload.monthly + '%';
  return 'Данные о балансе получены. ';
}

function wireBalanceQuery() {
  const button = byId('balance-btn');
  const result = byId('balance-result');
  button.addEventListener('click', async () => {
    button.disabled = true;
    result.className = 'status';
    result.dataset.ok = '';
    result.dataset.error = '';
    result.textContent = 'Проверка баланса…';
    try {
      const response = await fetch(AI_BALANCE_URL, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-DSH-Pet-Token': TOKEN },
      });
      if (!response.ok) throw new Error('Запрос отклонен 2 (HTTP ' + response.status + ')');
      const data = await response.json();
      const ok = data && data.ok === true;
      if (ok) result.dataset.ok = 'true';
      else result.dataset.error = 'true';
      result.textContent = (ok ? '✓ ' : '✗ ') + describeBalance(data);
    } catch (error) {
      result.dataset.error = 'true';
      result.textContent = '✗ ' + (error && error.message ? error.message : String(error));
    } finally {
      button.disabled = currentService === CUSTOM_SERVICE_ID;
    }
  });
}

function wireKeyDelete(status) {
  byId('key-delete').addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: 'Удалить сохраненный ключ',
      text: 'Удалить только ключ текущего поставщика услуг; Ключи, сохраненные другими, не будут затронуты.. После удаления настольный питомец больше не сможет использовать эту модель вызова.. ',
      confirmLabel: 'Удалить 6',
      danger: true,
    });
    if (!confirmed) return;
    setStatus(status, 'Удаление ключа…');
    try {
      // Приведите поставщика услуг: Возможно, пользователь просто переключил его и не сохранил., Тот, который сервер хочет удалить, должен быть тем, который он видит.. 
      populateAi(await aiRequest('POST', { service: currentService, clearKey: true }));
      setStatus(status, 'Ключ поставщика услуг удален. ', 'ok');
    } catch (error) {
      setStatus(status, error && error.message ? error.message : String(error), 'error');
    }
  });
}

function wireDeepseekKeyDelete(status) {
  byId('deepseek-key-delete').addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: 'Удалить сохраненную голосовую клавишу',
      text: 'После удаления 2 DeepSeek Голос будет недоступен, пока ключ не будет пополнен. ',
      confirmLabel: 'Удалить 6',
      danger: true,
    });
    if (!confirmed) return;
    setStatus(status, 'Удаление голосовой клавиши…');
    try {
      populateAi(await aiRequest('POST', { clearDeepseekKey: true }));
      setStatus(status, 'Сохраненная голосовая клавиша удалена.. ', 'ok');
    } catch (error) {
      setStatus(status, error && error.message ? error.message : String(error), 'error');
    }
  });
}

function wireTest(testBtn, testResult) {
  testBtn.addEventListener('click', async () => {
    testBtn.disabled = true;
    testResult.className = 'status';
    testResult.textContent = 'Проверка соединения, Пожалуйста, подождите…';
    const input = {
      protocol: protocolSelect ? protocolSelect.getValue() : 'openai-compatible',
      baseUrl: byId('baseUrl').value.trim(),
      model: byId('model').value.trim(),
      apiKey: byId('apiKey').value.trim(),
    };
    try {
      const response = await fetch(AI_TEST_URL, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-DSH-Pet-Token': TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = await response.json();
      if (data.ok) {
        testResult.className = 'status';
        testResult.dataset.ok = 'true';
        testResult.textContent = '✓ ' + data.message;
        if (data.reply) testResult.textContent += '; ответ 5: ' + data.reply;
      } else {
        testResult.className = 'status';
        testResult.dataset.error = 'true';
        testResult.textContent = '✗ ' + (data.message || data.error || 'Тест не пройден');
      }
    } catch (error) {
      testResult.className = 'status';
      testResult.dataset.error = 'true';
      testResult.textContent = '✗ Исключение запроса: ' + (error && error.message ? error.message : String(error));
    } finally {
      testBtn.disabled = false;
    }
  });
}

function wireSave(form, save, status) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    save.disabled = true;
    setStatus(status, 'Сохранение на локальном компьютере.…');
    // Отправьте только столбец текущего поставщика услуг.: Ключ другой семьи и profile Оставьте в конфигурации как есть. 
    const keys = {};
    const typed = byId('apiKey').value;
    if (typed) keys[serviceInfo(currentService).keyName] = typed;
    const profiles = {};
    profiles[currentService] = {
      protocol: protocolSelect ? protocolSelect.getValue() : 'openai-compatible',
      baseUrl: byId('baseUrl').value.trim(),
      model: byId('model').value.trim(),
    };
    const input = {
      service: currentService,
      keys: keys,
      profiles: profiles,
      deepseekApiKey: byId('deepseekApiKey').value,
    };
    byId('apiKey').value = '';
    byId('deepseekApiKey').value = '';
    try {
      populateAi(await aiRequest('POST', input));
      setStatus(status, 'сохранено на этом компьютере. ', 'ok');
    } catch (error) {
      setStatus(status, error && error.message ? error.message : String(error), 'error');
    } finally {
      save.disabled = false;
    }
  });
}

function wireAiPanel() {
  wireModelPicker();
  const status = byId('status');
  wireKeyDelete(status);
  wireDeepseekKeyDelete(status);
  wireTest(byId('test-btn'), byId('test-result'));
  wireBalanceQuery();
  wireSave(byId('settings'), byId('save'), status);
}
`;
}

//#endregion
//#region src/standalone/settings-page/script/avatar.ts
function avatarScript(consts) {
	return `
const AVATAR_LOGO_URL = ${JSON.stringify(consts.logoUrl)};
const AVATAR_MAX_SIDE = ${consts.maxSide};
let avatarVersion = Date.now();

function avatarSrc(assetRoot) {
  const root = String(assetRoot || '').trim();
  const query = root === '' ? '' : 'root=' + encodeURIComponent(root) + '&';
  return AVATAR_LOGO_URL + '?' + query + 'v=' + avatarVersion;
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || '');
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(new Error('Не удалось прочитать изображение. 2'));
    reader.readAsDataURL(file);
  });
}

async function encodeAvatar(file) {
  const bitmap = await createImageBitmap(file);
  const longest = Math.max(bitmap.width, bitmap.height);
  if (longest <= AVATAR_MAX_SIDE) return fileToBase64(file);
  const scale = AVATAR_MAX_SIDE / longest;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Браузер не поддерживает масштабирование этого изображения');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/png');
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}

/**
 * Получите аватар и отрендерите его. 
 *
 * не может поместить адрес непосредственно в img src: Запрос изображения того же происхождения не включает Origin, Упакованная версия будет считать его источником файла и потребует токен., Результат- 403 Разделить график. 
 * Так что принеси жетон fetch в 3 blob Повесьте трубку еще раз; Оставьте поле пустым, если оно недоступно., Ошибка предварительного просмотра не должна блокировать другие поля.. 
 */
async function loadAvatar(image, assetRoot) {
  try {
    const response = await fetch(avatarSrc(assetRoot), {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-DSH-Pet-Token': TOKEN },
    });
    if (!response.ok) return;
    const blob = await response.blob();
    const previous = image.dataset.blobUrl;
    if (previous) URL.revokeObjectURL(previous);
    const url = URL.createObjectURL(blob);
    image.dataset.blobUrl = url;
    image.src = url;
  } catch {
    // Предварительный просмотр не удался и остается пустым. 
  }
}

async function uploadAvatar(assetRoot, file, result, image) {
  setStatus(result, 'Загрузка 5…');
  try {
    const base64 = await encodeAvatar(file);
    const response = await fetch(API + '/pet-avatar?root=' + encodeURIComponent(assetRoot), {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-DSH-Pet-Token': TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64: base64 }),
    });
    if (response.status === 403) throw new Error('Срок действия открытых учетных данных истек. Пожалуйста, заново откройте настройки из меню настольных питомцев.. ');
    const data = await response.json().catch(() => null);
    if (!data) throw new Error('Собственный интерфейс не вернул результат, Пожалуйста, попробуйте еще раз. ');
    if (data.ok !== true) throw new Error(data.message || 'Не удалось загрузить 2');
    // Используйте автоинкремент вместо Date.now(): Когда две последовательные передачи отправляются в течение одной миллисекунды, Номер версии все равно должен измениться. 
    avatarVersion += 1;
    await loadAvatar(image, assetRoot);
    setStatus(result, 'Аватар обновлен.. ', 'ok');
  } catch (error) {
    setStatus(result, error && error.message ? error.message : String(error), 'error');
  }
}

function avatarRow(pet) {
  // Имя записи является корнем материала Нет на (/config Валера pets Валера 178 assetRoot, Вот что клиент красит во время съёмки.). 
  const assetRoot = pet.assetRoot || state.entry;
  // pet/ Только возврат pet pack: Встроенные записи в пакетах logo, Только предварительный просмотр, но не загрузка, Соответствует отклонению на стороне сервера. 
  const editable = assetRoot !== 'main';
  const image = make('img', { class: 'avatarImg', alt: 'Аватар' });
  void loadAvatar(image, editable ? assetRoot : '');
  const result = make('p', { class: 'status' });
  const children = [
    make('p', {
      class: 'fieldHint',
      text: editable
        ? 'Аватар сохраняется согласно корню материала, Домашние животные с одинаковым материальным корнем имеют один общий; Поддержка PNG / JPEG / WebP / GIF, за длинной стороной ' + AVATAR_MAX_SIDE + ' автоматически уменьшится.. '
        : 'Встроенные записи исправлены с использованием тех, что есть в пакете logo, нельзя заменить отдельно; Хотите изменить аватар файла pet, Пожалуйста, переключитесь на запись, в которой он находится. ',
    }),
  ];
  if (editable) {
    const input = make('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true });
    const upload = make('button', { class: 'btn', type: 'button', text: 'Загрузить аватар' });
    upload.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      input.value = '';
      if (file) void uploadAvatar(assetRoot, file, result, image);
    });
    children.push(upload, input);
  }
  children.push(result);
  return make('div', { class: 'avatarRow' }, [image, make('div', { class: 'avatarBox' }, children)]);
}
`;
}

//#endregion
//#region src/standalone/settings-page/script/boot.ts
function bootScript() {
	return `
let protocolSelect = null;
let serviceSelect = null;

function mountProtocolSelect() {
  const host = byId('protocol-host');
  if (!host) return;
  protocolSelect = createSelect(
    [
      { value: 'openai-compatible', label: 'OpenAI Совместимость' },
      { value: 'anthropic', label: 'Anthropic' },
    ],
    'openai-compatible',
    () => forgetModelOptions(),
  );
  protocolSelect.root.firstElementChild.setAttribute('aria-labelledby', 'protocol-label');
  host.append(protocolSelect.root);
}

function mountServiceSelect() {
  const host = byId('service-host');
  if (!host) return;
  // Опции задаются следующим образом- populateAi Перезаполните прочитанный каталог поставщика услуг.; Сначала один элемент, Избегайте пустого первого кадра. 
  serviceSelect = createSelect([{ value: 'custom', label: 'Пользовательский' }], 'custom', (picked) => {
    onServicePicked(picked);
  });
  serviceSelect.root.firstElementChild.setAttribute('aria-labelledby', 'service-label');
  host.append(serviceSelect.root);
}

function selectTab(name) {
  for (const cell of document.querySelectorAll('[data-tab]')) {
    const active = cell.dataset.tab === name;
    cell.setAttribute('aria-selected', active ? 'true' : 'false');
    const panel = byId('panel-' + cell.dataset.tab);
    if (panel) panel.hidden = !active;
    if (active && cell.dataset.title) {
      const title = byId('page-title');
      if (title) title.textContent = cell.dataset.title;
    }
  }
}

function wireTabs() {
  const cells = Array.prototype.slice.call(document.querySelectorAll('.navCell'));
  cells.forEach((cell, index) => {
    cell.addEventListener('click', () => selectTab(cell.dataset.tab));
    cell.addEventListener('keydown', (event) => {
      const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight';
      const backward = event.key === 'ArrowUp' || event.key === 'ArrowLeft';
      if (!forward && !backward) return;
      event.preventDefault();
      const step = forward ? 1 : -1;
      const next = cells[(index + step + cells.length) % cells.length];
      next.focus();
      selectTab(next.dataset.tab);
    });
  });
}

async function loadVoiceCatalog() {
  // Реализации тембра и распознавания находятся в каталоге хоста.: Какие реализации зарегистрированы, Что указано на странице-. 
  // Вернитесь к встроенному списку, введенному во время сборки, если его невозможно извлечь., Можно выбрать как минимум встроенную реализацию. 
  try {
    const body = await callApi('GET', '/voice/voices');
    if (body && Array.isArray(body.providers)) {
      state.voiceOptions = body.providers.flatMap((group) =>
        (group.voices || []).map((voice) => ({
          id: voice.id,
          name: voice.name,
          tag: voice.tag || '',
          provider: group.name,
        })),
      );
    }
  } catch {
    /* Резервный встроенный список */
  }
  try {
    const body = await callApi('GET', '/voice/hear-providers');
    if (body && Array.isArray(body.providers)) state.speechProviders = body.providers;
  } catch {
    /* Вернуться к пустому списку: В раскрывающемся списке отображается только текущее значение. */
  }
  try {
    const body = await callApi('GET', '/memory/providers');
    if (body && Array.isArray(body.providers)) state.memoryProviders = body.providers;
  } catch {
    /* Вернуться к пустому списку: В раскрывающемся списке отображается только текущее значение. */
  }
  try {
    const body = await callApi('GET', '/balance/providers');
    if (body && Array.isArray(body.providers)) state.balanceProviders = body.providers;
  } catch {
    /* Вернуться к пустому списку: Только раскрывающийся список«Следовать за текущим провайдером бесед» */
  }
}

async function loadPets() {
  const status = byId('pet-status');
  setStatus(status, 'Чтение локальной конфигурации…');
  try {
    const config = await callApi('GET', '/config');
    const meta = await callApi('GET', '/config/meta').catch(() => null);
    if (!config || config.ok === false || !config.main) throw new Error('Не удалось прочитать конфигурацию. 2: Хост не вернул доступную конфигурацию. ');
    state.meta = meta;
    initDrafts(config);
    renderPetsPanel();
    byId('pet-save').disabled = false;
    setStatus(status, '');
  } catch (error) {
    setStatus(status, (error && error.message) || String(error), 'error');
  }
}

async function loadAi() {
  const status = byId('status');
  try {
    populateAi(await aiRequest('GET'));
    byId('save').disabled = false;
    setStatus(status, 'Настройки сохраняются только локально. ');
  } catch (error) {
    setStatus(status, (error && error.message) || String(error), 'error');
  }
}

function boot() {
  wireTabs();
  selectTab('chat');
  // Токен в адресной строке был очищен после обновления., В обмен на первый визит в это время HttpOnly cookie Продолжить; 
  // cookie Когда и оно исчезнет, Собственный запрос каждой панели не будет выполнен, и отобразится запрос на повторное открытие настроек.. 
  mountServiceSelect();
  mountProtocolSelect();
  wireAiPanel();
  byId('pet-save').addEventListener('click', savePets);
  window.addEventListener('beforeunload', (event) => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });
  // Каталог отображается до настройки: voiceCard Используйте его, чтобы определить, какие тембры и реализации распознавания доступны в загрузке.
  loadVoiceCatalog().then(loadPets);
  loadAi();
}
`;
}

//#endregion
//#region src/standalone/settings-page/script/core.ts
function coreScript(routePath, consts) {
	return `
const TOKEN = new URLSearchParams(location.hash.slice(1)).get('token') || '';
history.replaceState(null, '', location.pathname);
const API = ${JSON.stringify(routePath)};
const VOICES = ${JSON.stringify(consts.voices)};
const DEFAULT_VOICE_ID = ${JSON.stringify(consts.defaultVoice)};
const FONT_IDS = ${JSON.stringify(consts.fonts)};
const DISPLAYS = ${JSON.stringify(consts.displays)};
const CORNERS = ${JSON.stringify(consts.corners)};
const FALLBACK_PHYSICS = ${JSON.stringify(consts.physics)};
const FALLBACK_FONT = ${JSON.stringify(consts.font)};
const FALLBACK_WEIGHTS = ${JSON.stringify(consts.weights)};
const POWERCONTEXT_ID = ${JSON.stringify(consts.powerContextProviderId)};
const FALLBACK_INTERVAL_SEC = 300;
const state = { config: null, meta: null, globals: null, pets: {}, prompts: {}, entry: 'main', petIndex: 0, dirty: false, voiceOptions: null, speechProviders: null, memoryProviders: null, balanceProviders: null };

function byId(id) {
  return document.getElementById(id);
}

function make(tag, props, kids) {
  const node = document.createElement(tag);
  if (props) {
    for (const key of Object.keys(props)) {
      const value = props[key];
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'value') node.value = value;
      else if (key === 'checked' || key === 'disabled' || key === 'hidden') node[key] = value === true;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
      else node.setAttribute(key, String(value));
    }
  }
  if (kids) {
    for (const kid of kids) {
      if (kid === null || kid === undefined || kid === false) continue;
      node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
  }
  return node;
}

function setStatus(node, text, kind) {
  if (!node) return;
  node.textContent = text;
  node.dataset.error = kind === 'error' ? 'true' : 'false';
  node.dataset.ok = kind === 'ok' ? 'true' : 'false';
}

function markDirty(value) {
  state.dirty = value;
  const badge = byId('dirty');
  if (badge) badge.hidden = !value;
}

async function callApi(method, path, body) {
  const response = await fetch(API + path, {
    method: method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body
      ? { 'X-DSH-Pet-Token': TOKEN, 'Content-Type': 'application/json' }
      : { 'X-DSH-Pet-Token': TOKEN },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 403) throw new Error('Срок действия открытых учетных данных истек, Пожалуйста, заново откройте настройки из меню настольных питомцев.. ');
    if (response.status === 429) throw new Error('Сохраняйтесь слишком часто, Подождите минуту и повторите попытку.. ');
    throw new Error((data && (data.message || data.error)) || 'Локальный интерфейс временно не может обработать запрос');
  }
  return data;
}
`;
}

//#endregion
//#region src/standalone/settings-page/script/globals.ts
function globalsScript() {
	return `
function globalCards() {
  return [globalFlagsCard, voiceCard, balanceCard, fontCard, physicsCard, motionCard, modelCard, memoryCard, environmentCard, advancedCard];
}

function setGlobal(key, value) {
  state.globals[key] = value;
}

function globalFlagsCard() {
  const g = state.globals;
  return card('Глобальный переключатель', 'Действует на всех домашних животных.; Запись на диск сразу после сохранения. ', [
    toggleRow('g-notify', 'Системное уведомление', 'Разговор завершен, Не удалось создать, Системное уведомление появляется при таких событиях, как заявка на получение разрешения.. ', g.notificationsEnabled, (value) => setGlobal('notificationsEnabled', value)),
    toggleRow('g-notify-focused', 'Также напоминайте, когда в фокусе находится передний план.', 'Открыть эту страницу, Уведомления по-прежнему появляются, когда окно находится на переднем плане, По-прежнему транслируется голосовой статус рабочего состояния.. По умолчанию выключено. ', g.notifyWhenFocused, (value) => setGlobal('notifyWhenFocused', value)),
    toggleRow('g-click', 'Звуковой эффект щелчка', 'Воспроизведение встроенных звуковых эффектов при нажатии на питомца. ', g.clickSoundEnabled, (value) => setGlobal('clickSoundEnabled', value)),
    toggleRow('g-name-tip', 'Отображаемое имя при наведении', 'При наведении указателя мыши на питомца появляется запрос имени.; После выключения останется только тело питомца.. ', g.nameTooltipEnabled, (value) => setGlobal('nameTooltipEnabled', value)),
    toggleRow('g-auto-silent', 'Задачи автоматизации отключены', 'Раунды, запускаемые запланированными задачами, полностью бесшумны.: Не отображать рабочий статус, Нет трансляции, Не воспроизводить уведомления; Сообщения, отправленные вручную, не затрагиваются.. ', g.automationSilent, (value) => setGlobal('automationSilent', value)),
    toggleRow('g-whisper-image', 'Фотографии Суй Суй Ниан', 'Разрешить модели выбирать смайлик во время мышления.. ', g.whisperImageEnabled, (value) => setGlobal('whisperImageEnabled', value)),
    toggleRow('g-chat-image', 'Картинки диалогов', 'Во время разговора дайте модели список смайлов и выберите изображения в зависимости от контекста.. ', g.chatImageEnabled, (value) => setGlobal('chatImageEnabled', value)),
    toggleRow('g-chat-anim', 'Связь действий в диалоге', 'Во время разговора позвольте модели выбрать действие и выполнить его на месте.. ', g.chatAnimationEnabled, (value) => setGlobal('chatAnimationEnabled', value)),
    toggleRow('g-confine', 'Блокировка на текущем экране', 'Бросок и автономный роуминг активны только на текущем экране.. ', g.confineToScreen, (value) => setGlobal('confineToScreen', value)),
    toggleRow('g-tray', 'Значок на панели задач', 'Резидентный лоток режима рабочего стола; После закрытия его можно получить только из панели задач.. ', g.trayEnabled, (value) => setGlobal('trayEnabled', value)),
  ]);
}

function environmentCard() {
  const g = state.globals;
  const feedback = make('p', { class: 'fieldHint', text: '', hidden: true });
  const show = (text) => {
    feedback.textContent = text;
    feedback.hidden = false;
  };
  const input = make('input', { type: 'text', id: 'g-env-city', value: g.environmentCity || '' });
  input.placeholder = 'Оставьте пустым = Автоматическое позиционирование';
  input.addEventListener('input', () => {
    setGlobal('environmentCity', input.value);
    markDirty(true);
    feedback.hidden = true;
  });
  // Обнаружение существующего запроса среды хоста (Без pet = Чистый запрос, Не зажигайте пузырьки), Валера 39 IP Заполнение результатов позиционирования. 
  // Необходимо принести fresh=1: будет прочитано без Местоположение кэша через 10 минут 2, Пользователь нажал на тест, но получил старый город. 
  // Необходимо принести ip=1: Если не указано иное, города, указанные в конфигурации, будут отображаться как есть., Кнопка обнаружения бесполезна. 
  // Не сохранять автоматически после заполнения——Пользователи также могут захотеть изменить, Сохраните внизу страницы.. 
  const detect = button('Обнаружение', () => {
    detect.textContent = 'Обнаружение 2…';
    detect.disabled = true;
    callApi('POST', '/environment?fresh=1&ip=1')
      .then((facts) => {
        if (!facts || typeof facts.city !== 'string' || !facts.city) {
          show('Хозяин не вернулся в город (IP Не удалось позиционировать), Пожалуйста, заполните вручную. ');
          return;
        }
        input.value = facts.city;
        setGlobal('environmentCity', facts.city);
        markDirty(true);
        show('Заполнено: ' + facts.city + ' (Нажмите «Сохранить», чтобы изменения вступили в силу.)');
      })
      .catch((error) => show('Не удалось обнаружить 2: ' + (error && error.message ? error.message : String(error))))
      .finally(() => {
        detect.textContent = 'Обнаружение';
        detect.disabled = false;
      });
  });
  return card('Окружающая среда и позиционирование', 'В каком городе проверить погоду-. Оставьте пустым = Нажмите Выход. IP Автоматическое позиционирование; Введите название города и нажмите на него для поиска.. ', [
    fieldRow('g-env-city', 'Город', make('div', { class: 'row' }, [input, detect]), 'Просто введите название города, «Янчжоу»и 3«Город Янчжоу»В любом случае. '),
    feedback,
  ]);
}

function voiceCard() {
  const g = state.globals;
  // Каталог времени выполнения имеет приоритет.: Хост зарегистрирован Edge / DeepSeek Просто перечислите их все; Невозможно вернуть встроенный список во время периода сборки.
  const voices = state.voiceOptions && state.voiceOptions.length > 0
    ? state.voiceOptions
    : VOICES.map((voice) => ({ id: voice.id, name: voice.name, tag: voice.tag, provider: voice.provider }));
  const speechProviders = state.speechProviders || [];
  return card('Голос', 'По одному переключателю для каждого из четырех типов голоса, Не подчиняются друг другу; тембр 2, Реализация идентификации и совместное использование тома. ', [
    toggleRow('g-voice', 'Рассылка вручную', 'Случайные мысли, вызванные щелчком правой кнопкой мыши по меню и командой косой черты, Прочитать ответ в диалоге. ', g.voiceEnabled, (value) => setGlobal('voiceEnabled', value)),
    selectField('g-voice-name', 'тембр 2', g.voiceName, voices.map((voice) => ({ value: voice.id, label: voice.name + (voice.tag ? ' · ' + voice.tag : ''), group: voice.provider })), (value) => setGlobal('voiceName', value)),
    numberField('g-voice-volume', 'Громкость (0–1)', g.voiceVolume, (value) => setGlobal('voiceVolume', clampNumber(value, 0, 1, 1)), { min: 0, max: 1, step: 0.05 }),
    toggleRow('g-voice-whisper', 'Еще я зачитал цикл разбитых мыслей.', 'Прочитайте предложение, сгенерированное через равные промежутки времени.. ', g.voiceWhisperEnabled, (value) => setGlobal('voiceWhisperEnabled', value)),
    toggleRow('g-voice-todo', 'Напоминания о делах также зачитываются', 'Прочитайте напоминание о делах, когда придет время. ', g.voiceTodoEnabled, (value) => setGlobal('voiceTodoEnabled', value)),
    toggleRow('g-voice-notify', 'Трансляция уведомлений', 'Миссия завершена, Ошибка, Прочитайте настроенную копию рабочего состояния при подтверждении.; Даже если страница скрыта, она все равно читается. ', g.voiceNotifyEnabled, (value) => setGlobal('voiceNotifyEnabled', value)),
    selectField('g-speech-provider', 'Распознавание речи', g.speechProvider, speechProviders.map((item) => ({ value: item.id, label: item.name })), (value) => setGlobal('speechProvider', value), 'Нажмите и удерживайте, чтобы записать, а затем укажите, кому выполнить транскрипцию.. Несколько опций появятся только в том случае, если установлен соответствующий плагин.; Если выбранная реализация недоступна, при ее идентификации будет четко сообщено об ошибке., не будет автоматически менять один. '),
  ]);
}

function balanceCard() {
  const g = state.globals;
  const providers = state.balanceProviders || [];
  // «Следовать 2»— нулевой параметр.: Это значение по умолчанию., Значит у этой карты нет отдельного«Восстановить настройки по умолчанию»
  const options = [{ value: '', label: 'Следовать за текущим провайдером бесед' }].concat(
    providers.map((item) => ({ value: item.id, label: item.name })),
  );
  return card('Баланс', 'Какого поставщика услуг мне следует использовать для проверки баланса-. Следовать за текущим провайдером бесед по умолчанию, Используйте тот же ключ. ', [
    selectField('g-balance-provider', 'Поставщик услуг баланса', g.balanceProvider, options, (value) => setGlobal('balanceProvider', value), 'Укажите определенное домохозяйство, которое будет использовать сохраненный ключ в этом столбце.; Опции предоставляются зарегистрированными поставщиками услуг., Больше появится только после установки стороннего плагина баланса. '),
  ]);
}

function fontCard() {
  const g = state.globals;
  return card('Внешний вид и шрифт', 'Пузыри, Шрифт, общий для плавающих подсказок и диалоговых окон.. ', [
    selectField('g-font-family', 'Шрифт', g.font.family, FONT_IDS.map((id) => ({ value: id, label: id })), (value) => { g.font = Object.assign({}, g.font, { family: value }); }),
    numberField('g-font-size', 'Размер шрифта (px)', g.font.size, (value) => { g.font = Object.assign({}, g.font, { size: clampNumber(value, 4, 200, 21) }); }, { min: 4, max: 200, step: 1, hint: 'Влияет только на пузырьки и плавающие подсказки., Размер шрифта диалогового окна остается неизменным. ' }),
    toggleRow('g-font-follow', 'Размер шрифта масштабируется в зависимости от размера домашнего животного', 'После отключения всегда будет указанный выше размер шрифта., Не меняется в зависимости от размера окна.. ', g.font.followPet, (value) => { g.font = Object.assign({}, g.font, { followPet: value }); }),
    // Размер панели примечаний: Трехуровневая предустановка, Изменяйте только ширину и высоту панели (Читать больше строк на одном экране), Не менять размер текста——
    // Текст по-прежнему написан вышеперечисленным«Размер шрифта»Решение. Ширина привязана к размеру пузырькового шрифта., Чтобы компактный файл не был уже панели дел. 
    selectField('g-note-scale', 'Размер панели примечаний', String(state.globals.notePanelScale), [
      { value: '0.85', label: 'Компактный' },
      { value: '1', label: 'Стандартный 2' },
      { value: '1.25', label: 'Свободный' },
    ], (value) => setGlobal('notePanelScale', Number(value)), 'Изменяйте только ширину и высоту панели (Читать больше строк на одном экране), Размер текста по-прежнему определяется размером шрифта, указанным выше.; Не влияет на всплывающие сообщения и панели задач.. '),
  ]);
}

function physicsCard() {
  const g = state.globals;
  return card('Ощущение перетаскивания 2', 'Доступно всем домашним животным; Изменения значений вступят в силу после сохранения.. ', [
    make('div', { class: 'grid2' }, [
      numberField('g-gravity', 'Гравитационное ускорение (px/s²)', g.physics.gravity, (value) => { g.physics = Object.assign({}, g.physics, { gravity: clampNumber(value, 0, 10000, 1400) }); }, { min: 0, max: 10000, step: 10 }),
      numberField('g-restitution', 'Устойчивость к препятствиям (0–1)', g.physics.restitution, (value) => { g.physics = Object.assign({}, g.physics, { restitution: clampNumber(value, 0, 1, 0.78) }); }, { min: 0, max: 1, step: 0.01 }),
    ]),
    make('div', { class: 'grid2' }, [
      numberField('g-friction', 'Трение контактной поверхности (/s)', g.physics.groundFriction, (value) => { g.physics = Object.assign({}, g.physics, { groundFriction: clampNumber(value, 0, 30, 2.5) }); }, { min: 0, max: 30, step: 0.1 }),
      numberField('g-power', 'Общая интенсивность', g.physics.throwPower, (value) => { g.physics = Object.assign({}, g.physics, { throwPower: clampNumber(value, 0.1, 5, 1) }); }, { min: 0.1, max: 5, step: 0.1 }),
    ]),
    toggleRow('g-ceiling', 'Максимальный отскок', 'После выключения границы вверху нет., Броски могут вылетать за пределы верхней части экрана.. ', g.physics.ceilingBounce !== false, (value) => { g.physics = Object.assign({}, g.physics, { ceilingBounce: value }); }),
    toggleRow('g-collide', 'Домашние животные сталкиваются друг с другом', 'Летающие питомцы отскакивают в зависимости от инерции при столкновении с другими питомцами.. ', g.physics.petCollision !== false, (value) => { g.physics = Object.assign({}, g.physics, { petCollision: value }); }),
    toggleRow('g-spring', 'Пружинный последователь', 'Открыть 2 (По умолчанию)= Используйте пружину, чтобы преследовать указатель при перетаскивании, Имеется небольшая задержка., Мягкое ощущение; Выкл. = Жесткое отслеживание в режиме реального времени, Питомец прямо прилипает к мыши. Не влияет на силу броска.. ', g.physics.dragSpring !== false, (value) => { g.physics = Object.assign({}, g.physics, { dragSpring: value }); }),
    toggleRow('g-tilt', 'наклон полета', 'Открыть 2 (По умолчанию)= После выбрасывания тело наклоняется в сторону скорости., Возвращение в нормальное состояние после приземления или стояния на месте.; Выкл. = Тело всегда находится в вертикальном положении.. Меняйте только позу, Не менять траекторию полета. ', g.physics.flightTilt !== false, (value) => { g.physics = Object.assign({}, g.physics, { flightTilt: value }); }),
  ]);
}

function motionCard() {
  const g = state.globals;
  const weights = g.animationWeights;
  const actionId = 'g-motion-action';
  const actionValue = () => String(Math.max(0, 100 - weights.idle - weights.turn - weights.move));
  const syncAction = () => {
    const node = byId(actionId);
    if (node) node.value = actionValue();
  };
  const weightField = (key, label) =>
    numberField('g-motion-' + key, label, weights[key], (value) => {
      const others = weights.idle + weights.turn + weights.move - weights[key];
      const max = Math.max(0, 100 - others);
      weights[key] = Math.round(Math.min(Math.max(value, 0), max));
      syncAction();
    }, { min: 0, max: 100, step: 1 });
  return card('Частота действий', 'Четыре коробки: Режим ожидания 2 / ход / Двигайтесь и меняйтесь, Автоматический расчет случайных действий (= 100 − Остальные три пункта). Доступно всем домашним животным; pet pack можно перезаписать в файле вашего собственного типа.. ', [
    make('div', { class: 'grid2' }, [
      weightField('idle', 'Режим ожидания 2 (%)'),
      weightField('turn', 'ход (%)'),
      weightField('move', 'Переместить 2 (%)'),
      numberField(actionId, 'Случайное действие (%, Автоматически 3)', actionValue(), () => {}, { min: 0, max: 100, step: 1, readOnly: true }),
    ]),
  ]);
}

function modelCard() {
  const g = state.globals;
  return card('Контекст диалога', 'Модель и метод доступа указаны в«AI Поставщик услуг Максимальная длина»конфигурация страницы; Это контролирует, сколько контекста сохраняет разговор.. ', [
    make('div', { class: 'grid2' }, [
      numberField('g-memory', 'Раунды памяти диалогов', g.chatMemoryRounds, (value) => setGlobal('chatMemoryRounds', Math.round(clampNumber(value, 0, 100, 0))), { min: 0, max: 100, step: 1, hint: '0 означает отсутствие истории. ' }),
      numberField('g-image-limit', 'Максимальное количество изображений', g.chatImageLimit, (value) => setGlobal('chatImageLimit', Math.round(clampNumber(value, 0, 50, 0))), { min: 0, max: 50, step: 1, hint: '0 означает отсутствие ограничений Параметры. ' }),
    ]),
  ]);
}

function memoryCard() {
  const g = state.globals;
  const memoryProviders = state.memoryProviders || [];
  const isPowerContext = g.memory.provider === POWERCONTEXT_ID;
  // PowerContext принадлежат только ему 2: Скрыть весь блок при выборе другого дома. Использовать hidden Переключение вместо повторного рендеринга всей карточки——
  // Повторный рендеринг отменит введенную позицию курсора.. 
  const details = make('div', { class: 'grid2', hidden: !isPowerContext }, [
    textField('g-pc-endpoint', 'PowerContext Адрес', g.memory.powercontext.endpoint, (value) => {
      g.memory.powercontext = Object.assign({}, g.memory.powercontext, { endpoint: value });
    }, { hint: 'Этот аппарат PowerContext Корневой адрес сервиса, Например http://127.0.0.1:8000. ' }),
    textField('g-pc-token', 'Токен доступа', g.memory.powercontext.token, (value) => {
      g.memory.powercontext = Object.assign({}, g.memory.powercontext, { token: value });
    }, { secret: true, hint: 'Оставьте пустым, если аутентификация на сервере не включена.. Токен существует только в локальной конфигурации, Не заходить в лог. ' }),
  ]);
  const optimize = make('div', { hidden: !isPowerContext }, [
    toggleRow('g-pc-optimize', 'Оптимизация запросов', 'После открытия используйте модель, чтобы переписать это предложение в поисковый запрос., и принесите последние два раунда ссылки на сокращение. По умолчанию выключено: Ссылка обычно относится к тому, что только что было сказано., Эти ходы уже есть в истории разговоров. ', g.memory.powercontext.optimizeQuery, (value) => {
      g.memory.powercontext = Object.assign({}, g.memory.powercontext, { optimizeQuery: value });
    }),
  ]);
  return card('Долговременная память 2', 'Какая память используется для реализации диалога- Адрес и токен; Следующий адрес, Токены и переключатели принадлежат только PowerContext. ', [
    selectField('g-memory-provider', 'Реализация памяти', g.memory.provider, memoryProviders.map((item) => ({ value: item.id, label: item.name })), (value) => {
      g.memory.provider = value;
      const show = value === POWERCONTEXT_ID;
      details.hidden = !show;
      optimize.hidden = !show;
    }, 'Какая память используется для реализации диалога- Адрес и токен. Встроенная функция отображает только последние витки истории.; Дополнительные параметры появятся только после установки стороннего плагина памяти., Возврат к встроенному, если соответствующая реализация не может быть найдена. '),
    details,
    optimize,
  ]);
}

function pathRows() {
  const meta = state.meta || {};
  const rows = [];
  const pairs = [['Конфигурация пользователя', meta.user], ['Встроенная настройка по умолчанию', meta.default], ['Конфигурация анимации', meta.animations], ['Пакет смайлов', meta.memes], ['Данные о делах', meta.todos], ['Журнал', meta.logs]];
  for (const pair of pairs) {
    if (!pair[1]) continue;
    rows.push(make('div', { class: 'pathRow' }, [
      make('span', { class: 'pathKey', text: pair[0] }),
      make('span', { class: 'pathValue', text: String(pair[1]), title: String(pair[1]) }),
    ]));
  }
  if (Array.isArray(meta.storage)) {
    for (const item of meta.storage) {
      if (!item || !item.path) continue;
      rows.push(make('div', { class: 'pathRow' }, [
        make('span', { class: 'pathKey', text: item.exists === false ? 'не создано' : 'уже существует' }),
        make('span', { class: 'pathValue', text: String(item.path), title: String(item.path) }),
      ]));
    }
  }
  return rows.length ? rows : [make('p', { class: 'empty', text: 'Невозможно прочитать информацию о местонахождении диска.. ' })];
}

function advancedCard() {
  return card('Расширенный', 'Местоположение можно найти здесь при ручном изменении файла конфигурации.; «Синхронизация»перезапишет пользовательскую конфигурацию встроенными настройками по умолчанию.. ', [
    make('div', {}, pathRows()),
    make('div', { class: 'testRow' }, [button('Переопределить конфигурацию пользователя встроенными настройками по умолчанию.', syncFromDefault)]),
  ]);
}

async function syncFromDefault() {
  const confirmed = await confirmDialog({
    title: 'Переопределить конфигурацию пользователя встроенными настройками по умолчанию.',
    text: 'Существующая конфигурация пользователя будет полностью заменена, Эту операцию невозможно отменить.. ',
    confirmLabel: 'переопределить 2',
    danger: true,
  });
  if (!confirmed) return;
  const status = byId('pet-status');
  setStatus(status, 'Синхронизация 2…');
  try {
    const merged = await callApi('POST', '/config');
    initDrafts(merged);
    markDirty(false);
    renderPetsPanel();
    setStatus(status, 'Конфигурация пользователя переопределена встроенными настройками по умолчанию.. ', 'ok');
  } catch (error) {
    setStatus(status, error && error.message ? error.message : String(error), 'error');
  }
}
`;
}

//#endregion
//#region src/standalone/settings-page/script/model-picker.ts
function modelPickerScript() {
	return `
const AI_MODELS_URL = '/standalone-ai/models';

/** Кандидаты были отобраны в последний раз; null означает, что это еще не сделано, Сначала нужно запросить.  */
let modelOptions = null;

function modelLabel(model) {
  return model.name && model.name !== model.id ? model.name + ' (' + model.id + ')' : model.id;
}

function openModelMenu(trigger) {
  if (!modelOptions) return;
  openSelectMenu(
    trigger,
    modelOptions,
    byId('model').value.trim(),
    (picked) => {
      byId('model').value = picked;
      markDirty(true);
      setStatus(byId('model-result'), 'Название модели введено, Не забудьте сохранить. ', 'ok');
    },
    byId('model-combo'),
    // Перевозка нереальна, когда моделей сотни.: Добавьте фильтр вверху, Фильтровать по мере ввода. 
    'Модель поиска ID или имя 2',
  );
}

function forgetModelOptions() {
  modelOptions = null;
  setStatus(byId('model-result'), '');
}

async function fetchModelOptions(trigger) {
  const result = byId('model-result');
  trigger.disabled = true;
  setStatus(result, 'Запрос списка моделей из конечной точки…');
  try {
    const response = await fetch(AI_MODELS_URL, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-DSH-Pet-Token': TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocol: protocolSelect ? protocolSelect.getValue() : 'openai-compatible',
        baseUrl: byId('baseUrl').value.trim(),
        apiKey: byId('apiKey').value,
      }),
    });
    if (response.status === 403) throw new Error('Срок действия открытых учетных данных истек. Пожалуйста, заново откройте настройки из меню настольных питомцев.. ');
    const data = await response.json().catch(() => null);
    if (!data) throw new Error('Собственный интерфейс не вернул результат, Пожалуйста, попробуйте еще раз. ');
    if (!data.ok) throw new Error(data.message || 'Ошибка извлечения');
    const models = data.models || [];
    if (!models.length) {
      setStatus(result, 'Конечная точка не вернула модель., Пожалуйста, заполните вручную. ', 'error');
      return;
    }
    modelOptions = models.map((model) => ({ value: model.id, label: modelLabel(model) }));
    setStatus(result, 'Вытащено ' + models.length + ' модели, Выберите для заполнения. ', 'ok');
    openModelMenu(trigger);
  } catch (error) {
    setStatus(result, error && error.message ? error.message : String(error), 'error');
  } finally {
    trigger.disabled = false;
  }
}

function wireModelPicker() {
  const toggle = byId('model-toggle');
  if (!toggle) return;
  toggle.append(chevron());
  toggle.addEventListener('click', () => {
    if (modelOptions) openModelMenu(toggle);
    else void fetchModelOptions(toggle);
  });
  byId('baseUrl').addEventListener('input', forgetModelOptions);
}
`;
}

//#endregion
//#region src/standalone/settings-page/script/overlay.ts
function overlayScript() {
	return `
let openMenu = null;

function closeMenu() {
  if (!openMenu) return;
  const dispose = openMenu;
  openMenu = null;
  dispose();
}

function chevron() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'selectChevron');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M4 6.5 8 10.5 12 6.5');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.4');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function placeMenu(menu, trigger, widthOf) {
  const rect = trigger.getBoundingClientRect();
  const span = widthOf ? widthOf.getBoundingClientRect() : rect;
  const below = window.innerHeight - rect.bottom;
  const height = Math.min(260, Math.max(120, below > 200 ? below - 16 : rect.top - 16));
  menu.style.left = Math.round(span.left) + 'px';
  menu.style.width = Math.round(span.width) + 'px';
  menu.style.maxHeight = Math.round(height) + 'px';
  if (below > 200 || rect.top < 220) menu.style.top = Math.round(rect.bottom + 4) + 'px';
  else menu.style.top = Math.round(rect.top - height - 4) + 'px';
}

/**
 * Открывает раскрывающееся меню.. 
 * @param trigger - Кнопка триггера, используется для поиска, Решение 2«Щелкните снаружи»и отметьте статус расширения. 
 * @param options - Кандидаты, Каждый элемент { value, label }. 
 * @param current - текущее значение. 
 * @param onPick - Выбор обратного вызова. 
 * @param widthOf - Ссылочный элемент для ширины выравнивания меню; По умолчанию и trigger Одинаковая ширина, Используется для вызова поля со списком с помощью кнопки, которая уже меню.. 
 * @param search - Копия заполнителя окна поиска; Исправлено поле ввода фильтра в верхней части меню, когда оно задано.. 
 */
function openSelectMenu(trigger, options, current, onPick, widthOf, search) {
  closeMenu();
  const menu = make('ul', { class: 'selectMenu' });
  menu.setAttribute('role', 'listbox');
  const items = [];
  // Заголовки групп просто разделяют строки: Не вхожу items, Индексация и подсветка клавиатуры вообще не затронуты
  let prevGroup = null;
  // Сначала в меню необходимо вставить поле поиска, Вставьте кандидатов еще раз, Убедитесь, что он остается сверху.
  let searchInput = null;
  if (search) {
    const row = make('li', { class: 'selectSearchRow' });
    row.setAttribute('role', 'presentation');
    searchInput = make('input', { type: 'search', class: 'selectSearch', placeholder: search });
    searchInput.setAttribute('aria-label', search);
    row.append(searchInput);
    menu.append(row);
  }
  for (const option of options) {
    if (option.group && option.group !== prevGroup) {
      const title = make('li', { class: 'selectGroup', text: option.group });
      title.setAttribute('role', 'presentation');
      menu.append(title);
      prevGroup = option.group;
    }
    const item = make('li', { class: 'selectItem', text: option.label });
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', option.value === current ? 'true' : 'false');
    item.addEventListener('click', () => pick(option.value));
    menu.append(item);
    items.push({ node: item, value: option.value });
  }
  // Строка описания, когда после фильтрации никого не осталось; Скрыть навсегда, если нет окна поиска
  const emptyRow = make('li', { class: 'selectEmpty', text: 'Нет подходящей модели' });
  emptyRow.setAttribute('role', 'presentation');
  emptyRow.hidden = true;
  menu.append(emptyRow);
  document.body.append(menu);
  placeMenu(menu, trigger, widthOf);
  trigger.setAttribute('aria-expanded', 'true');
  // Видимые элементы: Все без поля поиска; Фильтр, чтобы сохранить только эти обращения.
  let visible = items.slice();
  let active = 0;
  const start = visible.findIndex((entry) => entry.value === current);
  highlight(start < 0 ? 0 : start);

  function highlight(index) {
    if (visible.length === 0) {
      active = 0;
      return;
    }
    active = (index + visible.length) % visible.length;
    visible.forEach((entry, position) => {
      const on = position === active;
      entry.node.classList.toggle('active', on);
      if (on) entry.node.scrollIntoView({ block: 'nearest' });
    });
  }

  function applyFilter() {
    const query = searchInput.value.trim().toLowerCase();
    visible = [];
    for (const entry of items) {
      // Отображаемый текст для определения попадания: id и отображаемое имя находятся в нем., Любой поиск подойдет
      const hit = query === '' || entry.node.textContent.toLowerCase().indexOf(query) >= 0;
      entry.node.hidden = !hit;
      if (hit) visible.push(entry);
    }
    // Заголовки групп только мешают при поиске, Скрыть все слова запроса, если они включены
    for (const title of menu.querySelectorAll('.selectGroup')) title.hidden = query !== '';
    emptyRow.hidden = visible.length > 0;
    highlight(0);
  }

  function pick(value) {
    dispose();
    onPick(value);
  }

  function onKey(event) {
    // Пробелы в поле поиска вводятся, нельзя рассматривать как«Выбор текущего элемента»
    const inSearch = searchInput !== null && event.target === searchInput;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dispose();
      trigger.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      highlight(active + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === ' ' && inSearch) {
      // в поле ввода
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (visible.length === 0) return;
      event.preventDefault();
      pick(visible[active].value);
      trigger.focus();
    } else if (event.key === 'Tab') {
      dispose();
    }
  }

  function onPointer(event) {
    if (menu.contains(event.target) || trigger.contains(event.target)) return;
    dispose();
  }

  function onReflow() {
    placeMenu(menu, trigger, widthOf);
  }

  function dispose() {
    if (!menu.isConnected) return;
    menu.remove();
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onPointer, true);
    window.removeEventListener('scroll', onReflow, true);
    window.removeEventListener('resize', onReflow);
    if (openMenu === dispose) openMenu = null;
  }

  document.addEventListener('keydown', onKey, true);
  document.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('scroll', onReflow, true);
  window.addEventListener('resize', onReflow);
  openMenu = dispose;
  if (searchInput) {
    searchInput.addEventListener('input', applyFilter);
    searchInput.focus();
  }
}

/**
 * Создайте раскрывающийся список. 
 * @param options - Кандидаты, Каждый элемент { value, label }. 
 * @param value - начальное значение. 
 * @param onChange - Обратный вызов после выбора пользователя. 
 * @returns Корневой узел, чтение и запись текущего значения, Способ замены опций. 
 */
function createSelect(options, value, onChange) {
  const root = make('div', { class: 'select' });
  const trigger = make('button', { type: 'button', class: 'selectTrigger' });
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  const label = make('span', { class: 'selectValue' });
  trigger.append(label, chevron());
  root.append(trigger);
  let current = value;

  function paint() {
    const hit = options.find((option) => option.value === current);
    label.textContent = hit ? hit.label : current;
    trigger.disabled = options.length <= 1;
  }

  trigger.addEventListener('click', () => {
    if (openMenu) {
      closeMenu();
      return;
    }
    openSelectMenu(trigger, options, current, (picked) => {
      current = picked;
      paint();
      onChange(picked);
    });
  });

  paint();
  return {
    root: root,
    getValue: () => current,
    setValue: (next) => {
      current = next;
      paint();
    },
    setOptions: (next) => {
      options = next;
      paint();
    },
    redraw: paint,
  };
}

/**
 * Всплывающее окно подтверждения. 
 * @param options - заголовок, Текст, Копирайтинг кнопок и опасна ли это операция. 
 * @returns Когда пользователь подтвердит true. 
 */
function confirmDialog(options) {
  const config = options || {};
  return new Promise((resolve) => {
    const mask = make('div', { class: 'dialogMask' });
    const panel = make('div', { class: 'dialog' });
    panel.setAttribute('role', 'alertdialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', config.title || 'Подтвердить');
    const text = make('p', { class: 'dialogText', text: config.text || '' });
    // cancelLabel Биография null означает только подсказку, Без отмены: используется для«Невозможно удалить последнее»Это тип чистого объяснения. 
    const cancel =
      config.cancelLabel === null
        ? null
        : make('button', { type: 'button', class: 'btn', text: config.cancelLabel || 'Отмена' });
    const confirm = make('button', {
      type: 'button',
      class: 'btn ' + (config.danger ? 'danger' : 'primary'),
      text: config.confirmLabel || 'ОК 4',
    });
    const actions = make('div', { class: 'dialogActions' }, cancel ? [cancel, confirm] : [confirm]);
    panel.append(make('h2', { class: 'dialogTitle', text: config.title || 'Подтвердить' }), text, actions);
    mask.append(panel);
    document.body.append(mask);

    function close(result) {
      document.removeEventListener('keydown', onKey, true);
      mask.remove();
      resolve(result);
    }

    function onKey(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close(false);
        return;
      }
      if (event.key !== 'Tab' || !cancel) return;
      event.preventDefault();
      (document.activeElement === confirm ? cancel : confirm).focus();
    }

    if (cancel) cancel.addEventListener('click', () => close(false));
    confirm.addEventListener('click', () => close(true));
    mask.addEventListener('pointerdown', (event) => {
      if (event.target === mask) close(false);
    });
    document.addEventListener('keydown', onKey, true);
    confirm.focus();
  });
}
`;
}

//#endregion
//#region src/standalone/settings-page/script/pet-card.ts
function petCardScript() {
	return `
function petBar() {
  const list = currentPets();
  const options = list.map((pet, index) => ({ value: String(index), label: (pet.name || pet.id) + ' (' + pet.id + ')' }));
  const picker = createSelect(options, String(state.petIndex), (value) => {
    state.petIndex = Number(value);
    renderPetsPanel();
  });
  picker.root.id = 'pet-picker';
  picker.root.firstElementChild.setAttribute('aria-label', 'Выберите питомца');
  return make('div', { class: 'petBar' }, [
    picker.root,
    button('Новое', addPet),
    button('Удалить 6', removePet, { danger: true }),
  ]);
}

function addPet() {
  const list = currentPets();
  let index = list.length + 1;
  let id = (state.entry === 'main' ? 'pet-' : '') + index;
  while (list.some((pet) => pet.id === id)) {
    index += 1;
    id = (state.entry === 'main' ? 'pet-' : '') + index;
  }
  list.push({
    id: id,
    name: 'Новые питомцы',
    size: 462,
    display: 'none',
    balanceEnabled: true,
    whisperEnabled: true,
    workStatusEnabled: true,
    fixedEnabled: false,
    position: { corner: 'bottom-right', marginX: 40, marginY: 40 },
  });
  state.petIndex = list.length - 1;
  markDirty(true);
  renderPetsPanel();
}

async function removePet() {
  const list = currentPets();
  const pet = list[state.petIndex];
  if (!pet) return;
  if (list.length <= 1) {
    await confirmDialog({
      title: 'Невозможно удалить последнее',
      text:
        state.entry === 'main'
          ? 'В записи по умолчанию должно быть указано хотя бы одно домашнее животное.: Удалить 8 0 будет незаконно отклонено хостом, Также при повторном открытии произойдет возврат к встроенному списку по умолчанию.. '
          : 'Для каждой записи необходимо оставить хотя бы одно домашнее животное: Удалить 8 0 будет незаконно отклонено хостом. ',
      confirmLabel: 'Понятно',
      cancelLabel: null,
    });
    return;
  }
  const confirmed = await confirmDialog({
    title: 'Удалить питомца',
    text: 'Удалить 6«' + (pet.name || pet.id) + '»?Нажмите «Сохранить» перед записью на диск.. ',
    confirmLabel: 'Удалить 6',
    danger: true,
  });
  if (!confirmed) return;
  list.splice(state.petIndex, 1);
  state.petIndex = Math.max(0, Math.min(state.petIndex, list.length - 1));
  markDirty(true);
  renderPetsPanel();
}

function petCard() {
  const list = currentPets();
  const pet = list[state.petIndex];
  if (!pet) {
    return card('Питомец', null, [
      make('p', { class: 'empty', text: 'Для этой записи пока нет экземпляров, точка«Новое»Добавить один. ' }),
      make('div', { class: 'testRow' }, [button('Новое', addPet)]),
    ]);
  }
  if (!pet.position) pet.position = { corner: 'bottom-right', marginX: 40, marginY: 40 };
  const sizePercent = typeof pet.sizePercent === 'number' ? String(pet.sizePercent) : '';
  const children = [
    petBar(),
    avatarRow(pet),
    textField('pet-name', 'Отображаемое имя', pet.name || '', (value) => { pet.name = value; }),
    textField('pet-id', 'логотип (id)', pet.id, (value) => { pet.id = value.trim(); }, { disabled: true, hint: 'Логотип определяет каталог материала и файл памяти., Вы не можете изменить его здесь после того, как он будет построен.. ' }),
    make('div', { class: 'grid2' }, [
      numberField('pet-size', 'Размер кадра (px)', pet.size, (value) => { pet.size = value; }, { min: 1, step: 1 }),
      textField('pet-size-percent', 'Ширина экрана (%)', sizePercent, (value) => {
        if (value.trim() === '') delete pet.sizePercent;
        else pet.sizePercent = Number(value);
      }, { hint: 'Оставьте поле пустым, чтобы нажать px показать. ' }),
    ]),
    selectField('pet-display', 'Показать местоположение', pet.display, DISPLAYS.map((value) => ({ value: value, label: displayLabel(value) })), (value) => { pet.display = value; }, 'web=Только браузер / desktop=Только рабочий стол / both=Показать оба / none=не отображаются'),
    make('div', { class: 'grid2' }, [
      selectField('pet-corner', 'Остановочный угол', pet.position.corner, CORNERS.map((value) => ({ value: value, label: cornerLabel(value) })), (value) => { pet.position.corner = value; }),
      numberField('pet-margin-x', 'горизонтальное поле (px)', pet.position.marginX, (value) => { pet.position.marginX = value; }, { step: 1 }),
    ]),
    numberField('pet-margin-y', 'вертикальное поле (px)', pet.position.marginY, (value) => { pet.position.marginY = value; }, { step: 1 }),
    toggleRow('pet-balance', 'Функция баланса', 'Если этот параметр включен, этот питомец будет воспроизводить анимацию и отображать пузыри при изменении баланса.. ', pet.balanceEnabled !== false, (value) => { pet.balanceEnabled = value; }),
    toggleRow('pet-whisper', 'Мысли', 'Пусть модель генерирует предложение и периодически воспроизводит его.; Отключите его, если он не нужен, Сумма звонка в провинции. ', pet.whisperEnabled !== false, (value) => { pet.whisperEnabled = value; }),
    toggleRow('pet-work', 'Связь с рабочим статусом', 'Следите за анимацией и пузырьками переключения статуса сеанса., Не звоните модели. ', pet.workStatusEnabled !== false, (value) => { pet.workStatusEnabled = value; }),
    toggleRow('pet-fixed', 'Исправлено 3', 'После включения случайной цепочки направление и движение больше не будут прорисовываться.; Ручное управление по требованию и перетаскивание, как обычно. ', pet.fixedEnabled === true, (value) => { pet.fixedEnabled = value; }),
    make('div', { class: 'field' }, [
      make('label', { for: 'pet-persona', text: 'Характер этого (Необязательно 2)' }),
      personaWrap(pet),
      make('p', { class: 'fieldHint', text: personaHint() }),
      make('p', { class: 'fieldHint', text: 'Отправлено модели. system = Этот абзац + Автоматически добавляется имя и время., Не повторяйте это здесь. ' }),
    ]),
  ];
  return card('Питомец', 'Здесь редактируется ' + (state.entry === 'main' ? 'Запись по умолчанию Пример' : state.entry) + ' Валера 179; Изменения будут записаны на диск после нажатия кнопки «Сохранить».. ', children);
}

/** Подсказки по вводу символов: Заполнитель содержит текст символа входа., Здесь мы говорим только о правилах.  */
function personaHint() {
  if (state.prompts[state.entry]) return 'Оставьте пустым = Следуйте персоне записи, которой она принадлежит, Серый текст в поле ввода — это содержимое.. ';
  return 'В этой записи еще не написан символ; Оставьте поле пустым, чтобы указать, что у этого питомца нет системного слова-подсказки.. ';
}

/** Поле ввода символов со счетчиком слов в правом нижнем углу.; Полный текст входного символа для заполнителя.  */
function personaWrap(pet) {
  const wrap = make('div', { class: 'personaWrap' });
  const area = make('textarea', { id: 'pet-persona' });
  area.value = typeof pet.whisperPrompt === 'string' ? pet.whisperPrompt : '';
  area.maxLength = 4000;
  area.rows = 4;
  const entryPrompt = state.prompts[state.entry] || '';
  area.placeholder = entryPrompt || 'Если оставить пустым, слово системной подсказки не будет.';
  const count = make('span', { class: 'personaCount', text: area.value.length + ' слова' });
  area.addEventListener('input', () => {
    const text = area.value.trim();
    if (text) pet.whisperPrompt = area.value;
    else delete pet.whisperPrompt;
    count.textContent = area.value.length + ' слова';
    markDirty(true);
  });
  wrap.append(area, count);
  return wrap;
}
`;
}

//#endregion
//#region src/standalone/settings-page/script/pets.ts
function petsScript() {
	return `
function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/** в исходной конфигурации physics раздел, используется для определения того, какие дополнительные ключи«Изначально было».  */
let physicsSource = null;

/** Вес частоты действий: Отсутствующие поля или недопустимые элементы возвращаются к встроенным значениям по умолчанию., Три независимых решения.  */
function pickWeights(raw) {
  const base = Object.assign({}, FALLBACK_WEIGHTS);
  if (!raw || typeof raw !== 'object') return base;
  for (const key of ['idle', 'turn', 'move']) {
    const value = Number(raw[key]);
    if (Number.isFinite(value) && value >= 0) base[key] = value;
  }
  return base;
}

/** Сегмент долговременной памяти: provider и powercontext Принимайте его, только если все выполнено, В противном случае укажите пустое provider (= Не отправлять, Сохранить старое значение).  */
function pickMemory(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const conf = source.powercontext && typeof source.powercontext === 'object' ? source.powercontext : {};
  return {
    provider: typeof source.provider === 'string' ? source.provider : '',
    powercontext: {
      endpoint: typeof conf.endpoint === 'string' ? conf.endpoint : '',
      token: typeof conf.token === 'string' ? conf.token : '',
      optimizeQuery: conf.optimizeQuery === true,
    },
  };
}

function pickGlobals(main) {
  const source = main || {};
  const physics = source.physics && typeof source.physics === 'object' ? source.physics : null;
  physicsSource = physics;
  return {
    notificationsEnabled: source.notificationsEnabled !== false,
    // и voiceNotifyEnabled Аналогично: Этот элемент по умолчанию отключен, Невозможно отобразить как отмеченное, если поле отсутствует., 
    // В противном случае отобразится страница настроек.«Открыть 2»И потребитель получает undefined как«Выкл.», Боевые действия с обеих сторон. 
    notifyWhenFocused: source.notifyWhenFocused === true,
    clickSoundEnabled: source.clickSoundEnabled !== false,
    nameTooltipEnabled: source.nameTooltipEnabled !== false,
    automationSilent: source.automationSilent === true,
    whisperImageEnabled: source.whisperImageEnabled === true,
    chatImageEnabled: source.chatImageEnabled === true,
    chatAnimationEnabled: source.chatAnimationEnabled === true,
    confineToScreen: source.confineToScreen === true,
    trayEnabled: source.trayEnabled !== false,
    voiceEnabled: source.voiceEnabled === true,
    voiceName: typeof source.voiceName === 'string' && source.voiceName ? source.voiceName : DEFAULT_VOICE_ID,
    // Реализация идентификации: Всего несколько встроенных независимых режимов., Оставьте поле пустым, если значение отсутствует.——Пустые значения не отправляются, Сервер сохраняет исходное значение
    speechProvider: typeof source.speechProvider === 'string' ? source.speechProvider : '',
    // Поставщик услуг баланса: Пустая строка является допустимым значением (= Следовать за текущим провайдером бесед), и выше speechProvider имеет другую семантику нулевых значений., Отправьте как обычно
    balanceProvider: typeof source.balanceProvider === 'string' ? source.balanceProvider : '',
    // Долговременная память 2: Прочитать весь абзац, Отсутствующие сегменты или пустые реализации указывают«Пока не достоин»
    memory: pickMemory(source.memory),
    // Погода в городе: Пустая строка является допустимым значением (= Следовать 2 IP Автоматическое позиционирование), и выше speechProvider имеет другую семантику нулевых значений., Отправьте как обычно
    environmentCity: typeof source.environmentCity === 'string' ? source.environmentCity : '',
    voiceVolume: typeof source.voiceVolume === 'number' ? source.voiceVolume : 1,
    voiceWhisperEnabled: source.voiceWhisperEnabled !== false,
    voiceTodoEnabled: source.voiceTodoEnabled !== false,
    // и voiceTodo/voiceWhisper Валера !== false написано по-другому: Этот элемент по умолчанию отключен, Невозможно отобразить как отмеченное, если поле отсутствует., 
    // В противном случае отобразится страница настроек.«Открыть 2»И игрок получает undefined как«Выкл.», Боевые действия с обеих сторон. 
    voiceNotifyEnabled: source.voiceNotifyEnabled === true,
    physics: Object.assign({}, FALLBACK_PHYSICS, source.physics || {}),
    font: Object.assign({}, FALLBACK_FONT, source.font || {}),
    chatMemoryRounds: Number.isFinite(Number(source.chatMemoryRounds)) ? Number(source.chatMemoryRounds) : 0,
    chatImageLimit: Number.isFinite(Number(source.chatImageLimit)) ? Number(source.chatImageLimit) : 0,
    // Масштаб панели заметок: 0/недоступен, если он отсутствует (будет ограничено нижним пределом), Таким образом, распознаются только положительные числа., Остальные возвращаются к 1. 
    notePanelScale:
      Number.isFinite(Number(source.notePanelScale)) && Number(source.notePanelScale) > 0
        ? Number(source.notePanelScale)
        : 1,
    animationWeights: pickWeights(source.animationWeights),
  };
}

function initDrafts(config) {
  state.config = config;
  state.globals = pickGlobals(config.main);
  state.pets = {};
  state.prompts = {};
  for (const key of Object.keys(config)) {
    const conf = config[key];
    if (!conf || !Array.isArray(conf.pets)) continue;
    state.pets[key] = cloneJson(conf.pets);
    if (typeof conf.whisperPrompt === 'string') state.prompts[key] = conf.whisperPrompt;
  }
  if (!state.pets.main) state.pets.main = [];
  if (!state.pets[state.entry]) state.entry = 'main';
}

function currentPets() {
  return state.pets[state.entry] || [];
}

function currentPet() {
  return currentPets()[state.petIndex];
}

function entryTabs(keys) {
  const tabs = keys.map((key) => tabButton(key === 'main' ? 'Запись по умолчанию Пример' : key, key === state.entry, () => {
    state.entry = key;
    state.petIndex = 0;
    renderPetsPanel();
  }));
  return make('div', { class: 'tabs' }, tabs);
}

function packNote() {
  return card('Описание записи', null, [
    make('p', { class: 'cardHint', text: 'Эта запись взята из FilePet, сохраняет только свой экземпляр; Глобальное переключение и появление голоса в«Запись по умолчанию Пример»Лигай. ' }),
  ]);
}

function renderPetsPanel() {
  const host = byId('pet-cards');
  if (!host) return;
  host.textContent = '';
  const keys = Object.keys(state.pets);
  if (keys.length > 1) host.append(entryTabs(keys));
  host.append(petCard());
  if (state.entry === 'main') {
    for (const builder of globalCards()) host.append(builder());
  } else {
    host.append(packNote());
  }
}

/** Для отправки physics раздел: Дополнительные ключи, которые не были записаны в исходной конфигурации, не удаляются., Не заполняйте ключи из воздуха при сохранении..  */
function physicsBody() {
  const out = Object.assign({}, state.globals.physics);
  for (const key of ['tiltGravity', 'shakeThrow', 'hapticEnabled']) {
    if (!physicsSource || !(key in physicsSource)) delete out[key];
  }
  return out;
}

function petsBody() {
  return Object.assign({ pets: state.pets.main }, {
    notificationsEnabled: state.globals.notificationsEnabled,
    notifyWhenFocused: state.globals.notifyWhenFocused,
    clickSoundEnabled: state.globals.clickSoundEnabled,
    nameTooltipEnabled: state.globals.nameTooltipEnabled,
    automationSilent: state.globals.automationSilent,
    whisperImageEnabled: state.globals.whisperImageEnabled,
    chatImageEnabled: state.globals.chatImageEnabled,
    chatAnimationEnabled: state.globals.chatAnimationEnabled,
    confineToScreen: state.globals.confineToScreen,
    trayEnabled: state.globals.trayEnabled,
    voiceEnabled: state.globals.voiceEnabled,
    voiceName: state.globals.voiceName,
    voiceVolume: state.globals.voiceVolume,
    voiceWhisperEnabled: state.globals.voiceWhisperEnabled,
    voiceTodoEnabled: state.globals.voiceTodoEnabled,
    voiceNotifyEnabled: state.globals.voiceNotifyEnabled,
    // пустая строка = Еще не прочитал стоимость готового продукта: Не отправлять, Избегайте перезаписи конфигурации с помощью локальной реализации угадывания.
    ...(state.globals.speechProvider ? { speechProvider: state.globals.speechProvider } : {}),
    // Поставщик услуг баланса отличается от системы распознавания речи: Пустая строка является допустимым значением (= Следовать за текущим провайдером бесед), необходимо отправить как обычно
    balanceProvider: state.globals.balanceProvider || '',
    // Зафиксировать весь сегмент памяти; provider или адрес пуст = Еще не прочитал стоимость готового продукта, Не отправлять, Не допускайте перезаписи конфигурации.
    ...(state.globals.memory.provider && state.globals.memory.powercontext.endpoint ? { memory: state.globals.memory } : {}),
    // Покрытие городов отличается от приведенного выше.: Пустая строка является допустимым значением (= Восстановление автоматического позиционирования), необходимо отправить как обычно
    environmentCity: state.globals.environmentCity || '',
    physics: physicsBody(),
    font: state.globals.font,
    chatMemoryRounds: state.globals.chatMemoryRounds,
    chatImageLimit: state.globals.chatImageLimit,
    notePanelScale: state.globals.notePanelScale,
    animationWeights: state.globals.animationWeights,
  });
}

async function savePets() {
  const status = byId('pet-status');
  const saveBtn = byId('pet-save');
  if (state.entry === 'main' && currentPets().length === 0) {
    setStatus(status, 'В записи по умолчанию должно быть хотя бы одно домашнее животное., В противном случае хост откажется сохранять. ', 'error');
    return;
  }
  saveBtn.disabled = true;
  setStatus(status, 'Сохранение 2…');
  try {
    let merged;
    if (state.entry === 'main') {
      merged = await callApi('PUT', '/config', petsBody());
      if (merged && merged.ok === false && merged.reason === 'user-config-unparsable') {
        const file = merged.userFile ? String(merged.userFile) : 'Конфигурация пользователя';
        const confirmed = await confirmDialog({
          title: 'Файл конфигурации не может быть проанализирован',
          text: file + '\\nПродолжение сохранения приведет к перестройке файла в соответствии с белым списком., Остальное содержимое будет потеряно.. ',
          confirmLabel: 'Перезаписать и сохранить',
          danger: true,
        });
        if (!confirmed) {
          setStatus(status, 'Сохранение отменено. ', 'error');
          return;
        }
        merged = await callApi('PUT', '/config?force=1', petsBody());
      }
    } else {
      merged = await callApi('POST', '/pet-config', { entry: state.entry, pets: currentPets() });
    }
    if (!merged || merged.ok === false) {
      setStatus(status, (merged && (merged.message || merged.reason)) || 'Хост отклонил это сохранение. ', 'error');
      return;
    }
    initDrafts(merged);
    markDirty(false);
    renderPetsPanel();
    setStatus(status, 'сохранено на этом компьютере. ', 'ok');
  } catch (error) {
    setStatus(status, error && error.message ? error.message : String(error), 'error');
  } finally {
    saveBtn.disabled = false;
  }
}
`;
}

//#endregion
//#region src/standalone/settings-page/script/widgets.ts
function widgetsScript() {
	return `
function fieldRow(id, label, control, hint) {
  return make('div', { class: 'field' }, [
    make('label', { for: id, text: label }),
    control,
    hint ? make('p', { class: 'fieldHint', text: hint }) : null,
  ]);
}

function textField(id, label, value, onChange, opts) {
  const input = make('input', { type: 'text', id: id, value: value });
  if (opts && opts.maxLength) input.maxLength = opts.maxLength;
  if (opts && opts.disabled) input.disabled = true;
  if (opts && opts.placeholder) input.placeholder = opts.placeholder;
  if (opts && opts.secret) {
    input.type = 'password';
    input.autocomplete = 'new-password';
  }
  input.addEventListener('input', () => {
    onChange(input.value);
    markDirty(true);
  });
  return fieldRow(id, label, input, opts && opts.hint);
}

function numberField(id, label, value, onChange, opts) {
  const input = make('input', { type: 'number', id: id, value: String(value) });
  if (opts) {
    if (opts.min !== undefined) input.min = String(opts.min);
    if (opts.max !== undefined) input.max = String(opts.max);
    if (opts.step !== undefined) input.step = String(opts.step);
    if (opts.disabled) input.disabled = true;
    if (opts.readOnly) {
      input.readOnly = true;
      input.tabIndex = -1;
    }
  }
  input.addEventListener('input', () => {
    const parsed = Number(input.value);
    if (input.value === '' || !Number.isFinite(parsed)) return;
    onChange(parsed);
    markDirty(true);
  });
  return fieldRow(id, label, input, opts && opts.hint);
}

function selectField(id, label, value, options, onChange, hint) {
  const select = createSelect(options, value, (picked) => {
    onChange(picked);
    markDirty(true);
  });
  select.root.id = id;
  const labelId = id + '-label';
  select.root.firstElementChild.setAttribute('aria-labelledby', labelId);
  return make('div', { class: 'field' }, [
    make('span', { class: 'fieldLabel', id: labelId, text: label }),
    select.root,
    hint ? make('p', { class: 'fieldHint', text: hint }) : null,
  ]);
}

function toggleRow(id, title, hint, checked, onChange) {
  const box = make('input', { type: 'checkbox', id: id, checked: checked });
  box.addEventListener('change', () => {
    onChange(box.checked);
    markDirty(true);
  });
  return make('label', { class: 'rowCheck' }, [
    box,
    make('span', { class: 'rowCheckText' }, [
      make('span', { class: 'rowCheckTitle', text: title }),
      hint ? make('span', { class: 'rowCheckHint', text: hint }) : null,
    ]),
  ]);
}

function card(title, hint, kids) {
  return make('div', { class: 'card' }, [
    make('div', { class: 'cardHead' }, [make('h2', { class: 'cardTitle', text: title })]),
    hint ? make('p', { class: 'cardHint', text: hint }) : null,
  ].concat(kids || []));
}

function button(text, onClick, opts) {
  const node = make('button', { type: 'button', class: opts && opts.danger ? 'btn ghost' : 'btn', text: text });
  node.addEventListener('click', onClick);
  return node;
}

function tabButton(text, selected, onClick) {
  const node = make('button', { type: 'button', class: 'tab', text: text });
  node.setAttribute('role', 'tab');
  node.setAttribute('aria-selected', selected ? 'true' : 'false');
  node.addEventListener('click', onClick);
  return node;
}

function cornerLabel(corner) {
  if (corner === 'top-left') return 'Верхний левый угол';
  if (corner === 'top-right') return 'Верхний правый угол';
  if (corner === 'bottom-left') return 'Нижний левый угол';
  return 'Правый нижний угол';
}

function displayLabel(display) {
  if (display === 'web') return 'Только браузер';
  if (display === 'desktop') return 'Только рабочий стол';
  if (display === 'both') return 'Показать оба';
  return 'не отображаются';
}

function clampNumber(value, min, max, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
`;
}

//#endregion
//#region src/standalone/settings-page/chrome.ts
const settingsPage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><base href="/"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Настройки домашнего питомца</title><link rel="icon" type="image/png" href="/standalone-ai/icon.png"><link rel="stylesheet" href="/standalone-ai/settings.css">
<script src="/standalone-ai/settings.js" defer></script><script src="/standalone-ai/chat-panel.js" defer></script></head><body>
<main class="shell">
<aside class="side">
<div class="brand"><img class="brandLogo" src="/standalone-ai/icon.png" alt=""><span>Домашнее животное 2</span></div>
<nav class="nav" aria-label="Установить раздел"><div class="navList" role="tablist">
<button type="button" class="navCell" role="tab" id="tab-chat" data-tab="chat" data-title="Диалог" aria-controls="panel-chat" aria-selected="true"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3.4h10a1.1 1.1 0 0 1 1.1 1.1v5.6A1.1 1.1 0 0 1 13 11.2H8.2L5 13.6v-2.4H3a1.1 1.1 0 0 1-1.1-1.1V4.5A1.1 1.1 0 0 1 3 3.4Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg><span class="navLabel">Диалог</span></button>
<button type="button" class="navCell" role="tab" id="tab-config" data-tab="config" data-title="Конфигурация" aria-controls="panel-config" aria-selected="false"><svg class="navGlyph" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><path d="M2.6 4.6h10.8M2.6 11.4h10.8"/><circle cx="6.2" cy="4.6" r="1.6" fill="currentColor" stroke="none"/><circle cx="9.8" cy="11.4" r="1.6" fill="currentColor" stroke="none"/></g></svg><span class="navLabel">Конфигурация</span></button>
</div></nav>
<div class="sideFoot">Автономный режим</div>
</aside>
<div class="main">
<div class="topbar"><h1 class="pageTitle" id="page-title">Диалог</h1><span class="dirty" id="dirty" hidden>Есть несохраненные изменения</span></div>
<div class="options">
<section class="panel" id="panel-config" role="tabpanel" aria-labelledby="tab-config" hidden>
<div class="scroll">
<div id="pet-cards"><p class="empty">Чтение локальной конфигурации…</p></div>
<div class="footer"><p class="status" id="pet-status" role="status" aria-live="polite"></p><button class="btn primary" id="pet-save" type="button" disabled>Сохранить</button></div>
<form id="settings" aria-describedby="privacy">
<div class="card"><div class="cardHead"><h2 class="cardTitle">Соединение модели</h2></div>
<p class="cardHint">Независимый режим для самостоятельного подключения к провайдеру, Не проходить DSH; Все конфигурации сохраняются только на текущем компьютере.. </p>
<div class="field"><span class="fieldLabel" id="service-label">Поставщик услуг Максимальная длина</span><div id="service-host"></div><p class="fieldHint" id="service-note">Автоматически заполнять договор и адрес после выбора, Ключи и модели хранятся отдельно сервисом, Изменение услуг не распространяется друг на друга.. Для поставщиков индивидуальных услуг отсутствует интерфейс баланса.. </p></div>
<div class="field"><span class="fieldLabel" id="protocol-label">Протокол интерфейса</span><div id="protocol-host"></div></div>
<div class="field"><label for="baseUrl">адрес интерфейса (Base URL)</label><input id="baseUrl" name="baseUrl" type="url" placeholder="https://example.com/v1" maxlength="2048" spellcheck="false" aria-describedby="endpoint-note"><p class="fieldHint" id="endpoint-note">Базовый адрес интерфейса, предоставленный поставщиком услуг., Поддержка HTTP и HTTPS, обычно заканчивается на /v1 Конец 2. Не вводите ключ в адрес. </p></div>
<div class="field"><label for="model">Название модели</label><div class="combo" id="model-combo"><input id="model" name="model" type="text" maxlength="200" placeholder="Заполните или извлеките модель поставщика услуг. ID, Например deepseek-chat" spellcheck="false" aria-describedby="model-note"><button id="model-toggle" class="comboToggle" type="button" aria-label="Потяните и выберите модель" aria-haspopup="listbox" aria-expanded="false"></button></div><p class="fieldHint" id="model-note">можно заполнить вручную.; Нажмите стрелку справа, чтобы перетащить доступный список в конечную точку, и выберите. Извлеките только тот адрес и ключ, которые были указаны в этот раз., не сохранится. </p><p class="status" id="model-result" role="status" aria-live="polite"></p></div>
<div class="field"><label for="apiKey"><span id="key-label">API Ключ 2</span> <span class="hintInline" id="key-state">еще не читал</span></label><input id="apiKey" name="apiKey" type="password" autocomplete="new-password" maxlength="8192" placeholder="Оставьте поле пустым, чтобы сохранить сохраненный ключ." aria-describedby="key-note"><div class="keyActions" id="key-actions" hidden><button id="key-delete" class="btn ghost" type="button">Удалить сохраненный ключ</button></div><p id="key-note" class="fieldHint">Ключ записывается только в локальную конфигурацию, не будет отображаться. Оставьте пустым, чтобы сохранить тот, который сохранен этим поставщиком услуг.; Чтобы полностью удалить, нажмите кнопку выше.. </p></div>
<div class="field"><label for="deepseekApiKey">DeepSeek Голосовая клавиша <span class="hintInline" id="deepseek-key-state">еще не читал</span></label><input id="deepseekApiKey" name="deepseekApiKey" type="password" autocomplete="new-password" maxlength="4096" placeholder="Оставьте поле пустым, чтобы сохранить сохраненный ключ." aria-describedby="deepseek-key-note"><div class="keyActions" id="deepseek-key-actions" hidden><button id="deepseek-key-delete" class="btn ghost" type="button">Удалить сохраненную голосовую клавишу</button></div><p id="deepseek-key-note" class="fieldHint">только дай DeepSeek Для синтеза и распознавания речи, Хранится отдельно от сеансового ключа, указанного выше.——Его также можно использовать отдельно при общении с другими поставщиками услуг. DeepSeek Голос. Оставьте поле пустым, чтобы продолжить использование«Выбор поставщика услуг DeepSeek Официальный ключ», Наконец отступил DSH Учетные данные. </p></div>
<div class="field"><p class="fieldHint" id="balance-note">Запрос баланса по умолчанию следует указанному выше поставщику услуг., использует ключ, сохраненный этой компанией. 2; Хочу отдельно указать другой дом, в«Баланс»Выбор карты (т.е. конфигурация <code>main.balanceProvider</code>). Для поставщиков индивидуальных услуг отсутствует интерфейс баланса.. </p><div class="testRow"><button id="balance-btn" class="btn ghost" type="button" disabled>Проверить баланс</button><span id="balance-result" class="status" role="status" aria-live="polite"></span></div></div>
<div class="testRow"><button id="test-btn" class="btn" type="button">Проверка соединения 2</button><span id="test-result" class="status" role="status" aria-live="polite"></span></div>
</div>
<p id="privacy" class="fineprint">Все конфигурации и ключи сохраняются только на текущем компьютере.. </p>
<div class="footer"><p class="status" id="status" role="status" aria-live="polite">Чтение локальных настроек…</p><button id="save" class="btn primary" type="submit" disabled>Сохранить</button></div>
</form>
</div>
</section>
<section class="panel" id="panel-chat" role="tabpanel" aria-labelledby="tab-chat">
<div class="pet-chat-host" id="pet-chat-root"></div>
</section>
</div>
</div>
</main>
<noscript>необходимо включить JavaScript для сохранения настроек. Откройте эту страницу из контекстного меню рабочего стола.. </noscript>
</body></html>`;

//#endregion
//#region src/client/chat/metrics.ts
const SIZE = {
	pad: 12,
	padBottom: 10,
	gap: 8,
	gapTight: 6,
	gapWide: 10,
	listGap: 20,
	avatar: 28,
	imgMaxW: 220,
	imgMaxH: 180,
	preview: 48,
	hairline: 2,
	spinner: 12,
	tabPadY: 3,
	tabPadX: 12,
	toolPadY: 2,
	toolPadX: 10,
	bubblePadY: 8,
	bubblePadX: 12,
	composerPad: 10,
	composerPadBottom: 6,
	inputMinH: 44,
	inputMaxH: 140,
	send: 34,
	pillPadY: 4,
	pill: 999,
	tipPadY: 6,
	tipPadX: 10,
	tipMaxW: 260,
	personaMaxH: 200
};
const INPUT_MAX_HEIGHT = SIZE.inputMaxH;
const px = (value) => value + "px";

//#endregion
//#region src/client/chat/panel-css.ts
const PANEL_CSS = `
.pet-chat {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  gap: ${px(SIZE.gapWide)};
  padding: ${px(SIZE.pad)} ${px(SIZE.pad)} ${px(SIZE.padBottom)};
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-s-14);
}

.pet-chat-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: ${px(SIZE.gapTight)};
  flex: 0 0 auto;
}

.pet-chat-tab {
  border: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  border-radius: var(--dsw-radius-md);
  padding: ${px(SIZE.tabPadY)} ${px(SIZE.tabPadX)};
  font: var(--dsw-font-xxs-12);
  cursor: pointer;
  transition: background var(--ds-transition-duration-fast) var(--ds-ease-in-out),
    color var(--ds-transition-duration-fast) var(--ds-ease-in-out);
}

.pet-chat-tab:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.pet-chat-tab[aria-pressed="true"] {
  background: var(--dsw-alias-bg-multi-select);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.pet-chat-tools {
  display: flex;
  justify-content: flex-end;
  gap: ${px(SIZE.gapTight)};
  flex: 0 0 auto;
}

/* Рулонные шторы в виде человека: Нажимайте вниз список сообщений при раскрытии, вместо того, чтобы плавать в разговоре——Символы могут быть очень длинными., Плавающий слой блокирует содержимое. 
   0fr → 1fr — единственный переход расширения, не требующий измерения высоты.; Мезонин отвечает за резку, Добавляйте отступы и границы только к текстовому слою, 
   В противном случае в сложенном виде padding и border Все еще, Оставьте пробел.  */
.pet-chat-persona {
  display: grid;
  grid-template-rows: 0fr;
  flex: 0 0 auto;
  transition: grid-template-rows var(--ds-transition-duration-fast) var(--ds-ease-in-out);
}

.pet-chat-persona.is-open {
  grid-template-rows: 1fr;
}

.pet-chat-persona-clip {
  min-height: 0;
  overflow: hidden;
}

.pet-chat-persona-body {
  max-height: ${px(SIZE.personaMaxH)};
  overflow-y: auto;
  padding: ${px(SIZE.bubblePadY)} ${px(SIZE.bubblePadX)};
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-s-14);
  line-height: 1.6;
  /* Текст символов имеет собственные разрывы строк и отступы.: Сохранить набор текста, Длинные слова с URL также должна иметь возможность отключаться */
  white-space: pre-wrap;
  word-break: break-word;
}

.pet-chat-orphans {
  display: flex;
  align-items: center;
  gap: ${px(SIZE.gap)};
  flex: 0 0 auto;
  padding: ${px(SIZE.gapTight)} ${px(SIZE.tabPadX)};
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-multi-select);
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-12);
}

.pet-chat-confirm {
  display: flex;
  align-items: center;
  gap: ${px(SIZE.gap)};
  flex: 0 0 auto;
  padding: ${px(SIZE.gapTight)} ${px(SIZE.tabPadX)};
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xxs-12);
}

.pet-chat-danger {
  flex: 0 0 auto;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-label-primary-foreground);
  padding: ${px(SIZE.toolPadY)} ${px(SIZE.tabPadX)};
  font: var(--dsw-font-xxs-12);
  cursor: pointer;
  transition: background var(--ds-transition-duration-fast) var(--ds-ease-in-out);
}

.pet-chat-danger:hover {
  background: var(--dsw-alias-state-error-secondary);
}

.pet-chat-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: ${px(SIZE.gap)};
}

/* Значок карточки на странице руководства: Слоты, предоставляемые платформой, типизируются только в соответствии с размером значка., Так пусть logo Прикрой это 2 */
.pet-chat-guide-icon {
  width: 100%;
  height: 100%;
  object-fit: contain;
  border-radius: var(--dsw-radius-xs);
  display: block;
}

.pet-chat-tool {
  border: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  border-radius: var(--dsw-radius-sm);
  padding: ${px(SIZE.toolPadY)} ${px(SIZE.toolPadX)};
  font: var(--dsw-font-xxs-12);
  cursor: pointer;
}

.pet-chat-tool:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.pet-chat-tool[aria-pressed="true"] {
  background: var(--dsw-alias-bg-multi-select);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
}

.pet-chat-tool:disabled {
  opacity: 0.5;
  cursor: default;
}

.pet-chat-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: ${px(SIZE.listGap)};
  padding-right: ${px(SIZE.hairline)};
}

.pet-chat-older {
  display: flex;
  justify-content: center;
  flex: 0 0 auto;
}

.pet-chat-older-btn {
  border: none;
  border-radius: ${px(SIZE.pill)};
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
  padding: ${px(SIZE.pillPadY)} ${px(SIZE.tabPadX)};
  font: var(--dsw-font-xxs-12);
  cursor: pointer;
  transition: background var(--ds-transition-duration-fast) var(--ds-ease-in-out);
}

.pet-chat-older-btn:hover {
  background: var(--dsw-alias-interactive-bg-active);
}

.pet-chat-older-note {
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xxs-12);
  padding: ${px(SIZE.pillPadY)} 0;
}

.pet-chat-memory {
  display: flex;
  align-items: center;
  gap: ${px(SIZE.gap)};
  flex: 0 0 auto;
  color: var(--dsw-alias-label-caption);
  font: var(--dsw-font-xxxs-11);
}

/* Сама линия рисуется с помощью псевдоэлементов, Центральный текст: Визуально«Разделительная линия с описанием» */
.pet-chat-memory::before,
.pet-chat-memory::after {
  content: '';
  flex: 1 1 auto;
  border-top: 1px dashed var(--dsw-alias-border-l3);
}

.pet-chat-memory-note {
  flex: 0 0 auto;
}

.pet-chat-round {
  display: flex;
  align-items: flex-start;
  gap: ${px(SIZE.gap)};
}

/* Режим множественного выбора: Весь раунд представляет собой кликабельную карточку.; Выберите для мелкого дна, Прозрачный флажок снят. (Соответствует стилю выбора мешков с фасолью.) */
.pet-chat-round.is-selecting {
  padding: ${px(SIZE.gapTight)} ${px(SIZE.gapWide)};
  border-radius: var(--dsw-radius-md);
  cursor: pointer;
  transition: background var(--ds-transition-duration-fast) var(--ds-ease-in-out);
}

.pet-chat-round.is-selecting:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.pet-chat-round.is-selected {
  background: var(--dsw-alias-bg-multi-select);
}

.pet-chat-pick {
  flex: 0 0 auto;
  padding-top: ${px(SIZE.gapTight)};
  opacity: 0.55;
  cursor: pointer;
}

.pet-chat-pick:hover {
  opacity: 1;
}

.pet-chat-round-body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: ${px(SIZE.gap)};
}

.pet-chat-msg {
  display: flex;
  flex-direction: row;
  align-items: flex-start;
  gap: ${px(SIZE.gap)};
  max-width: 92%;
}

.pet-chat-msg.is-me {
  align-self: flex-end;
  flex-direction: row-reverse;
}

.pet-chat-msg.is-pet {
  align-self: flex-start;
}

.pet-chat-avatar {
  flex: 0 0 auto;
  width: ${px(SIZE.avatar)};
  height: ${px(SIZE.avatar)};
  border-radius: 50%;
  object-fit: cover;
}

.pet-chat-msg.is-pet .pet-chat-avatar {
  border: 1px solid var(--dsw-alias-border-l2);
}

.pet-chat-bubble {
  padding: ${px(SIZE.bubblePadY)} ${px(SIZE.bubblePadX)};
  border-radius: var(--dsw-radius-md);
  word-break: break-word;
  line-height: 1.6;
}

.pet-chat-text {
  white-space: pre-wrap;
}

.pet-chat-msg.is-me .pet-chat-bubble {
  background: var(--dsw-specific-bubble);
  color: var(--dsw-alias-label-primary);
}

.pet-chat-msg.is-pet .pet-chat-bubble {
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
}

.pet-chat-img-btn {
  display: block;
  margin-top: ${px(SIZE.gapTight)};
  padding: 0;
  border: none;
  background: none;
  cursor: zoom-in;
}

.pet-chat-img {
  display: block;
  max-width: ${px(SIZE.imgMaxW)};
  max-height: ${px(SIZE.imgMaxH)};
  border-radius: var(--dsw-radius-sm);
  object-fit: contain;
}

.pet-chat-time {
  display: inline-flex;
  align-items: center;
  gap: ${px(SIZE.gap)};
  margin-top: ${px(SIZE.hairline)};
  font: var(--dsw-font-xxxs-11);
  color: var(--dsw-alias-label-caption);
}

/* Объявление на правой стороне времени / Кнопка действия: Тот же размер шрифта, что и время, Полагайтесь на прозрачность и цвет, чтобы передать смысл, Не занимает дополнительную высоту строки */
.pet-chat-speak,
.pet-chat-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: ${px(SIZE.hairline * 12)};
  height: ${px(SIZE.hairline * 12)};
  border: 0;
  padding: 0;
  background: transparent;
  font: inherit;
  line-height: 1;
  color: inherit;
  cursor: pointer;
  opacity: 0.55;
  transition:
    opacity 0.15s,
    color 0.15s;
}

.pet-chat-speak:hover,
.pet-chat-action:hover {
  opacity: 1;
}

/* Значок клавиши действия: встроенный SVG Монохромный треугольник, Цвет следует за строковым текстом. 
   Заменить на emoji (▶️)будет отображаться как цветной квадрат., Вместе с динамиком есть два стиля.  */
.pet-chat-action-icon {
  display: block;
  width: ${px(SIZE.hairline * 5)};
  height: ${px(SIZE.hairline * 5)};
}

/* Генерация: Только верхняя половина тонкого цветного кольца., Выражено вращением«Генерация 2». 
   Размер соответствует высоте текста времени.; border-box + flex:none требуется 3: По умолчанию content-box будет считать штрих за пределами размера, 
   И в flex При сжатии строк кольца станут эллипсами., Похоже на«Странные закругленные квадраты».  */
.pet-chat-speak.is-loading {
  opacity: 0.9;
  cursor: default;
}

.pet-chat-speak.is-loading::before {
  content: '';
  box-sizing: border-box;
  flex: none;
  width: ${px(SIZE.spinner)};
  height: ${px(SIZE.spinner)};
  border: 1.5px solid var(--dsw-alias-border-l2);
  border-top-color: var(--dsw-alias-label-secondary);
  border-radius: 50%;
  animation: pet-chat-spin 0.8s linear infinite;
}

/* Играю 2: Основной цвет + Полностью непрозрачный, и 3«Играбельно»Очевидное различие */
.pet-chat-speak.is-playing {
  opacity: 1;
  color: var(--dsw-alias-state-business-primary);
  cursor: default;
}

/* не удалось: Потемнение означает неудачу, Но вы все равно можете нажать (Попробуйте еще раз 4), Таким образом, указатель остается в форме руки */
.pet-chat-speak.is-failed {
  opacity: 0.5;
}

@keyframes pet-chat-spin {
  to {
    transform: rotate(360deg);
  }
}

.pet-chat-time.is-pet {
  align-self: flex-start;
  /* Выровняйте по левому краю кружка с домашним животным.: Ответ, из которого становится очевидным, что время принадлежит этому раунду, вместо начала следующего раунда вопросов */
  margin-left: ${px(SIZE.avatar + SIZE.gap)};
}

.pet-chat-time.is-me {
  align-self: flex-end;
}

.pet-chat-hint {
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xxs-12);
}

.pet-chat-error {
  color: var(--dsw-alias-state-error-primary);
  font: var(--dsw-font-xxs-12);
}

.pet-chat-composer {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: ${px(SIZE.gapTight)};
  padding: ${px(SIZE.composerPad)} ${px(SIZE.pad)} ${px(SIZE.composerPadBottom)};
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-specific-input-major);
  transition: border-color var(--ds-transition-duration-fast) var(--ds-ease-in-out);
}

.pet-chat-composer:focus-within {
  border-color: var(--dsw-alias-state-business-primary);
}

.pet-chat-composer.is-drop-target {
  border-color: var(--dsw-alias-state-business-primary);
}

.pet-chat-preview {
  display: flex;
  align-items: center;
  gap: ${px(SIZE.gap)};
}

.pet-chat-preview-img {
  width: ${px(SIZE.preview)};
  height: ${px(SIZE.preview)};
  object-fit: cover;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-border-l2);
}

.pet-chat-preview-meta {
  font: var(--dsw-font-xxxs-11);
  color: var(--dsw-alias-label-tertiary);
}

.pet-chat-input {
  width: 100%;
  resize: none;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  padding: 0;
  min-height: ${px(SIZE.inputMinH)};
  max-height: ${px(SIZE.inputMaxH)};
  overflow-y: auto;
  font: var(--dsw-font-s-14);
  outline: none;
}

.pet-chat-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.pet-chat-composer-bar {
  display: flex;
  align-items: center;
  gap: ${px(SIZE.gap)};
}

.pet-chat-attach {
  display: inline-flex;
  align-items: center;
  gap: ${px(SIZE.hairline)};
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: ${px(SIZE.pill)};
  padding: ${px(SIZE.pillPadY)} ${px(SIZE.tabPadX)};
  font: var(--dsw-font-xxs-12);
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  user-select: none;
  transition: background var(--ds-transition-duration-fast) var(--ds-ease-in-out);
}

.pet-chat-attach:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.pet-chat-file {
  display: none;
}

.pet-chat-composer-spacer {
  flex: 1 1 auto;
}

.pet-chat-send {
  flex: 0 0 auto;
  width: ${px(SIZE.send)};
  height: ${px(SIZE.send)};
  display: grid;
  place-items: center;
  border: none;
  border-radius: 50%;
  background: var(--dsw-alias-button-info-fill);
  color: var(--dsw-alias-label-primary-foreground);
  cursor: pointer;
  transition: background var(--ds-transition-duration-fast) var(--ds-ease-in-out),
    opacity var(--ds-transition-duration-fast) var(--ds-ease-in-out);
}

.pet-chat-send:hover:not(:disabled) {
  background: var(--dsw-alias-button-info-hover);
}

.pet-chat-send:disabled {
  opacity: 0.45;
  cursor: default;
}

/* Генерация: Вводимый текст выделяется тремя уровнями цвета., Объясняется вместе с кружком«Это предложение было отправлено, Ожидание ответа». 
   Само поле ввода по-прежнему доступно для редактирования. (Сначала вы можете ввести следующее предложение), Так что меняйте только цвет, Нет 3 pointer-events: none.  */
.pet-chat-composer.is-busy .pet-chat-input {
  color: var(--dsw-alias-label-tertiary);
}

/* Обведите клавишу отправки: Доступно с помощью кнопки объявления pet-chat-spin, Нарисуйте только половину дуги. 
   box-sizing Обязательно 3 border-box, Иначе 1.5px Инсульт будет 12px растянуть Круглая кнопка, в 34px выглядит слишком большой..  */
.pet-chat-send-spinner {
  box-sizing: border-box;
  width: ${px(SIZE.spinner)};
  height: ${px(SIZE.spinner)};
  border: 1.5px solid transparent;
  border-top-color: currentColor;
  border-right-color: currentColor;
  border-radius: 50%;
  animation: pet-chat-spin 0.8s linear infinite;
}

/* Плавающая всплывающая подсказка: висит body Нажмите курсор, чтобы позиционировать (См. ./tooltip), здесь нет .pet-chat внутри, 
   Итак, все шрифты и цвета включены.——Пузыри имеют темный фон., Обе темы основаны на контрасте между белым текстом и фоном для чтения..  */
.pet-chat-tip {
  position: fixed;
  z-index: 2147483000;
  max-width: ${px(SIZE.tipMaxW)};
  padding: ${px(SIZE.tipPadY)} ${px(SIZE.tipPadX)};
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-tooltip-bg);
  color: var(--dsw-static-neutral-00);
  font: var(--dsw-font-xxs-12);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
  opacity: 0;
  transition: opacity var(--ds-transition-duration-fast) var(--ds-ease-in-out);
}

.pet-chat-tip.is-on {
  opacity: 1;
}
`;

//#endregion
//#region src/standalone/settings-page/style.ts
const settingsStyle = `:root{
  color-scheme:light;
  --dsw-static-neutral-bluish-00:#fff;--dsw-static-neutral-bluish-50:#f9fafb;--dsw-static-neutral-bluish-75:#f1f3f5;
  --dsw-static-neutral-bluish-100:#ebeef2;--dsw-static-neutral-bluish-200:#e1e5ee;--dsw-static-neutral-bluish-300:#cfd3d6;
  --dsw-static-neutral-bluish-600:#81858c;--dsw-static-neutral-bluish-700:#61666b;--dsw-static-neutral-bluish-1000:#0f1115;
  --dsw-static-blue-500:#3b82f6;--dsw-static-red-500:#ef4444;--dsw-static-green-600:#15803d;
  --dsw-alias-bg-base:var(--dsw-static-neutral-bluish-50);--dsw-alias-bg-layer-2:var(--dsw-static-neutral-bluish-00);
  --dsw-alias-label-primary:var(--dsw-static-neutral-bluish-1000);--dsw-alias-label-secondary:var(--dsw-static-neutral-bluish-700);
  --dsw-alias-label-tertiary:var(--dsw-static-neutral-bluish-600);
  --dsw-alias-border-l1:#0000000a;--dsw-alias-border-l2:#0000001a;--dsw-alias-border-l3:#0000001f;--dsw-alias-border-l4:#00000029;
  --dsw-alias-interactive-bg-hover:#2631480f;--dsw-alias-interactive-bg-active:#2631481a;
  --dsw-alias-settings-card-fill:var(--dsw-alias-bg-layer-2);--dsw-alias-settings-card-stroke:var(--dsw-alias-border-l4);
  --dsw-specific-sidebar-nav-item-active:var(--dsw-static-neutral-bluish-100);
  --dsw-elevation-prominent:0 0 0 .5px var(--dsw-alias-border-l4),0 3px 8px 0 #0000000a,0 0 20px 0 #0000000d;
  --dsw-alias-bg-mask-1:#0000003d;
  --dsw-radius-xs:4px;--dsw-radius-sm:8px;--dsw-radius-md:12px;--dsw-radius-lg:16px;--dsw-radius-panel:28px;
  --dsw-font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei UI",sans-serif;
  --dsh-scrollbar-thumb:var(--dsw-alias-border-l4);--dsh-scrollbar-thumb-hover:var(--dsw-alias-border-l3);
  --dsh-sidebar-width:208px;--dsh-content-width:880px;
  --dsw-static-neutral-00:#fff;--dsw-alias-bg-layer-1:var(--dsw-static-neutral-bluish-00);
  --dsw-font-s-14:14px/1.55 var(--dsw-font-family);--dsw-font-xxs-12:12px/1.55 var(--dsw-font-family);
  --dsw-font-xxxs-11:11px/1.45 var(--dsw-font-family);
  --dsw-radius-xl:20px;
  --dsw-specific-bubble:#e8f0fe;--dsw-specific-input-major:var(--dsw-alias-bg-layer-2);
  --dsw-alias-bg-module-platform:var(--dsw-static-neutral-bluish-75);--dsw-alias-bg-multi-select:#3b82f61a;
  --dsw-alias-button-info-fill:var(--dsw-static-blue-500);--dsw-alias-button-info-hover:#2f6fe0;
  --dsw-alias-interactive-bg-hover-danger:#ef44441a;
  --dsw-alias-label-caption:var(--dsw-static-neutral-bluish-600);
  --dsw-alias-label-primary-foreground:var(--dsw-static-neutral-bluish-00);
  --dsw-alias-state-business-primary:var(--dsw-static-blue-500);
  --dsw-alias-state-error-primary:var(--dsw-static-red-500);--dsw-alias-state-error-secondary:var(--dsw-static-red-500);
  --dsw-alias-tooltip-bg:#1f2329;
  --ds-ease-in-out:cubic-bezier(.4,0,.2,1);--ds-transition-duration-fast:.12s;
}
*{box-sizing:border-box}
[hidden]{display:none!important}
html,body{height:100%}
body{margin:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:14px/1.55 var(--dsw-font-family);-webkit-font-smoothing:antialiased}
a{color:var(--dsw-static-blue-500)}
::-webkit-scrollbar{width:10px;height:10px}::-webkit-scrollbar-thumb{background:var(--dsh-scrollbar-thumb);border-radius:99px;border:3px solid transparent;background-clip:content-box}::-webkit-scrollbar-thumb:hover{background:var(--dsh-scrollbar-thumb-hover);background-clip:content-box}
.shell{display:grid;grid-template-columns:var(--dsh-sidebar-width) minmax(0,1fr);width:100vw;height:100vh;overflow:hidden;background:var(--dsw-alias-bg-base)}
.side{display:flex;flex-direction:column;min-width:0;min-height:0;padding:14px 10px 10px;background:var(--dsw-alias-bg-layer-2);border-right:1px solid var(--dsw-alias-border-l2)}
.brand{display:flex;align-items:center;gap:9px;padding:2px 8px 14px;font-size:14px;font-weight:600;line-height:22px;color:var(--dsw-alias-label-primary)}
.brandLogo{flex:none;width:24px;height:24px;border-radius:var(--dsw-radius-sm);object-fit:cover;background:var(--dsw-alias-bg-layer-1)}
.nav{display:flex;flex:1;flex-direction:column;min-width:0;min-height:0}
.navList{display:flex;flex-direction:column;gap:2px;min-height:0;overflow-y:auto}
.navCell{display:flex;align-items:center;gap:9px;height:36px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
.navCell:hover{background:var(--dsw-alias-interactive-bg-hover)}
.navCell[aria-selected=true]{background:var(--dsw-specific-sidebar-nav-item-active);color:var(--dsw-alias-label-primary);font-weight:500}
.navGlyph{flex:none;width:16px;height:16px;display:block}
.navLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sideFoot{flex:none;margin-top:10px;padding:9px 10px 2px;border-top:1px solid var(--dsw-alias-border-l1);font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.main{display:flex;flex-direction:column;min-width:0;min-height:0}
.topbar{flex:none;display:flex;align-items:center;justify-content:space-between;gap:16px;height:56px;padding:0 30px;background:var(--dsw-alias-bg-layer-2);border-bottom:1px solid var(--dsw-alias-border-l1)}
.pageTitle{margin:0;font-size:15px;font-weight:600;line-height:24px;color:var(--dsw-alias-label-primary)}
.dirty{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.options{display:flex;flex:1;flex-direction:column;min-width:0;min-height:0}
.panel{display:flex;flex:1;flex-direction:column;min-height:0;overflow:hidden}
.scroll{flex:1;min-height:0;overflow-y:auto;padding:22px 30px 4px}
.scroll>*{width:100%;max-width:var(--dsh-content-width);margin-left:auto;margin-right:auto}
/* Диалоговая панель управляет собственным заполнением и прокруткой., Это отвечает только за предоставление контейнера с определенной высотой.; Ширина соответствует странице конфигурации.  */
.pet-chat-host{display:flex;flex:1;flex-direction:column;min-height:0;overflow:hidden;width:100%;max-width:var(--dsh-content-width);margin-left:auto;margin-right:auto}
.card{background:var(--dsw-alias-settings-card-fill);border:1px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-lg);padding:18px 20px;margin-bottom:14px}
.card:first-child{margin-top:2px}
.cardHead{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:0 0 4px}
.cardTitle{margin:0;font-size:15px;font-weight:600;line-height:22px}
.cardHint{margin:0 0 12px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.field{margin:12px 0 0}
.field>label,.fieldLabel{display:block;margin:0 0 6px;font-size:13px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.fieldHint{margin:6px 0 0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.row{display:flex;gap:8px;align-items:center}
.row>input{flex:1;min-width:0}
input[type=text],input[type=url],input[type=password],input[type=number],select,textarea{display:block;width:100%;min-height:36px;padding:7px 10px;border:1px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px}
textarea{min-height:72px;resize:vertical;line-height:1.6}
input:hover,select:hover,textarea:hover{border-color:var(--dsw-static-neutral-bluish-300)}
/* :where() Уменьшите вес селектора элементов до 0: Для диалоговой панели«Внешний контейнер focus-within изменение цвета»Заменяет кольцо фокусировки «управление за управлением»., 
   держи input:focus-visible Валера (0,1,1) перегрузит панель .pet-chat-input{outline:none}, Нарисуйте кольцо фокусировки в поле ввода..  */
:where(input,select,textarea,button):focus-visible,.navCell:focus-visible{outline:2px solid var(--dsw-static-blue-500);outline-offset:1px}
input:disabled,select:disabled,textarea:disabled{background:var(--dsw-static-neutral-bluish-50);color:var(--dsw-alias-label-tertiary);cursor:not-allowed}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
.rowCheck{display:flex;align-items:flex-start;gap:10px;padding:9px 0;border-top:1px solid var(--dsw-alias-border-l1);cursor:pointer}
.rowCheck:first-of-type{border-top:0}
.rowCheck input{width:16px;height:16px;margin:3px 0 0;accent-color:var(--dsw-static-blue-500);flex:none}
.rowCheckText{min-width:0}
.rowCheckTitle{display:block;font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary);line-height:1.5}
.rowCheckHint{display:block;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-tertiary)}
.btn{height:32px;padding:0 14px;border:1px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:500 13px/1 var(--dsw-font-family);cursor:pointer;white-space:nowrap}
.btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.btn:active{background:var(--dsw-alias-interactive-bg-active)}
.btn.primary{background:var(--dsw-alias-label-primary);border-color:transparent;color:#fff}
.btn.primary:hover{opacity:.88}
.btn.ghost{border-color:transparent;color:var(--dsw-alias-label-secondary)}
.btn:disabled{opacity:.5;cursor:not-allowed}
.tabs{display:flex;gap:4px;flex-wrap:wrap;margin:0 0 12px}
.tab{height:30px;padding:0 12px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:500 13px/1 var(--dsw-font-family);cursor:pointer}
.tab:hover{background:var(--dsw-alias-interactive-bg-hover)}
.tab[aria-selected=true]{background:var(--dsw-specific-sidebar-nav-item-active);color:var(--dsw-alias-label-primary)}
.footer{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 0;border-top:1px solid var(--dsw-alias-border-l1)}
.status{margin:0;min-height:20px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.status[data-error=true]{color:var(--dsw-static-red-500)}
.status[data-ok=true]{color:var(--dsw-static-green-600)}
.pathRow{display:flex;align-items:center;gap:8px;padding:6px 0;font-size:12px;color:var(--dsw-alias-label-secondary);border-top:1px solid var(--dsw-alias-border-l1)}
.pathRow:first-child{border-top:0}
.pathKey{flex:none;width:80px;color:var(--dsw-alias-label-tertiary)}
.pathValue{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,"SF Mono",Consolas,monospace;font-size:11.5px}
.hintInline{font-weight:400;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.testRow{display:flex;align-items:center;gap:12px;margin-top:14px;flex-wrap:wrap}
.combo{position:relative;display:flex;align-items:center}
.combo input{padding-right:40px}
.comboToggle{position:absolute;right:4px;display:flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:var(--dsw-radius-xs);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.comboToggle:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.comboToggle:disabled{opacity:.45;cursor:not-allowed}
.keyActions{display:flex;justify-content:flex-end;margin-top:8px}
.keyActions .btn{height:26px;padding:0 10px;font-size:12px}
.avatarRow{display:flex;align-items:center;gap:12px;margin:0 0 14px}
.avatarImg{flex:none;width:56px;height:56px;border-radius:var(--dsw-radius-md);border:1px solid var(--dsw-alias-border-l2);object-fit:cover;background:var(--dsw-alias-bg-layer-1)}
.avatarBox{display:flex;flex-direction:column;gap:6px;min-width:0;align-items:flex-start}
.avatarBox .fieldHint{margin:0}
.avatarBox .status{margin:0;min-height:0}
.gridTight{margin-top:14px}
.fieldTight{margin:0}
.fineprint{margin:8px 0 0;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.petBar{display:flex;align-items:center;gap:8px;margin:0 0 10px}
.select{position:relative}
.selectTrigger{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-height:36px;padding:7px 10px;border:1px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;text-align:left;cursor:pointer}
.selectTrigger:hover:not(:disabled){border-color:var(--dsw-static-neutral-bluish-300)}
.selectTrigger:disabled{background:var(--dsw-static-neutral-bluish-50);color:var(--dsw-alias-label-tertiary);cursor:not-allowed}
.selectValue{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.selectChevron{flex:none;width:16px;height:16px;color:var(--dsw-alias-label-tertiary);transition:transform .1s ease}
.selectTrigger[aria-expanded=true] .selectChevron{transform:rotate(180deg)}
.selectMenu{position:fixed;z-index:60;margin:0;padding:4px;list-style:none;overflow-y:auto;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);box-shadow:var(--dsw-elevation-prominent)}
.selectGroup{padding:6px 10px 2px;font-size:12px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.selectItem{padding:7px 10px;border-radius:var(--dsw-radius-sm);font-size:14px;line-height:20px;color:var(--dsw-alias-label-primary);cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.selectItem:hover,.selectItem.active{background:var(--dsw-alias-interactive-bg-hover)}
.selectItem[aria-selected=true]{background:var(--dsw-specific-sidebar-nav-item-active);font-weight:500}
.selectSearchRow{position:sticky;top:0;z-index:1;margin:-4px -4px 4px;padding:6px;background:var(--dsw-alias-bg-layer-2);border-bottom:1px solid var(--dsw-alias-border-l3)}
.selectSearch{width:100%;box-sizing:border-box;padding:6px 8px;font-size:14px;line-height:20px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);outline:none}
.selectEmpty{padding:8px 10px;font-size:13px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dialogMask{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--dsw-alias-bg-mask-1)}
.dialog{width:min(420px,100%);padding:20px 22px 16px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent)}
.dialogTitle{margin:0 0 8px;font-size:15px;font-weight:600;line-height:22px}
.dialogText{margin:0;font-size:13px;line-height:1.65;color:var(--dsw-alias-label-secondary);white-space:pre-line;word-break:break-word}
.dialogActions{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}
.personaWrap{position:relative}
.personaCount{position:absolute;right:10px;bottom:8px;padding:2px 5px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-layer-2);font-size:11px;line-height:1.2;color:var(--dsw-alias-label-tertiary);pointer-events:none}
.btn.danger{background:var(--dsw-static-red-500);border-color:transparent;color:#fff}
.btn.danger:hover{opacity:.9}
.petBar .select{flex:1;min-width:0}
.empty{padding:16px 0;font-size:13px;color:var(--dsw-alias-label-tertiary)}
@media(max-width:767px){
  .shell{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}
  .side{padding:10px 8px 8px;border-right:0;border-bottom:1px solid var(--dsw-alias-border-l2)}
  .brand{padding:0 6px 10px}
  .nav{flex:none}
  .navList{flex-direction:row;gap:4px;padding-bottom:2px;overflow-x:auto;overflow-y:hidden}
  .navCell{flex:0 0 auto;padding:0 12px}
  .navLabel{flex:none}
  .sideFoot{display:none}
  .topbar{height:48px;padding:0 16px}
  .scroll{padding:16px 16px 4px}
  .grid2,.grid3{grid-template-columns:1fr}
}
@media(prefers-reduced-motion:no-preference){.navCell,.btn,.tab{transition:background-color .1s ease}}
${PANEL_CSS}
`;

//#endregion
//#region src/standalone/settings-page.ts
const AVATAR_MAX_SIDE_PX = 512;
const settingsScript = [
	"(function () {",
	coreScript(ROUTE_SEGMENT, {
		voices: listSileroVoices().map((voice) => ({
			id: voice.id,
			name: voice.name,
			tag: voice.tag,
			provider: 'Silero TTS'
		})),
		defaultVoice: sileroVoiceId(SILERO_DEFAULT_SPEAKER),
		fonts: FONT_PRESETS.map((preset) => preset.id),
		displays: PET_DISPLAYS,
		corners: [...CORNER_SET],
		physics: DEFAULT_PHYSICS,
		font: DEFAULT_FONT,
		weights: DEFAULT_WEIGHTS,
		powerContextProviderId: POWERCONTEXT_MEMORY_ID
	}),
	widgetsScript(),
	overlayScript(),
	avatarScript({
		logoUrl: LOGO_URL,
		maxSide: AVATAR_MAX_SIDE_PX
	}),
	petCardScript(),
	petsScript(),
	globalsScript(),
	modelPickerScript(),
	aiScript(),
	bootScript(),
	"boot();",
	"})();"
].join("\n");

//#endregion
//#region src/standalone/chat-panel-asset.ts
let cached$1;
function readChatPanelScript() {
	if (cached$1 !== void 0) return cached$1;
	try {
		cached$1 = readFileSync(join(PACKAGE_ROOT, "lib", "chat-panel.js"), "utf8");
		return cached$1;
	} catch {
		return void 0;
	}
}

//#endregion
//#region src/standalone/icon.ts
let cached;
function readSettingsIcon() {
	if (cached) return cached;
	try {
		cached = readFileSync(join(PACKAGE_ROOT, "assets", "logo.png"));
		return cached;
	} catch {
		return void 0;
	}
}

//#endregion
//#region src/standalone/request-body.ts
const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_SETTINGS_BYTES = 16 * 1024;
const BODY_TIMEOUT_MS = 5e3;
async function boundedRequest(req, res, limit, timeoutMs = BODY_TIMEOUT_MS) {
	const length = req.headers["content-length"];
	if (length !== void 0 && (!/^\d+$/.test(length) || Number(length) > limit)) {
		rejectRequest(res, 413, "Тело запроса слишком велико");
		return void 0;
	}
	const chunks = [];
	const body = await new Promise((resolve$1) => {
		let size = 0;
		const finish = (status) => {
			clearTimeout(timer);
			req.off("data", onData);
			req.off("end", onEnd);
			req.off("error", onError);
			req.off("aborted", onError);
			if (status !== void 0) {
				req.pause();
				if (!res.writableEnded && !res.destroyed) rejectRequest(res, status, status === 408 ? "Время ожидания запроса на чтение истекло" : "Тело запроса недействительно или слишком велико.");
				resolve$1(void 0);
			} else resolve$1(Buffer.concat(chunks));
		};
		const onData = (chunk) => {
			size += chunk.length;
			if (size > limit) finish(413);
			else chunks.push(Buffer.from(chunk));
		};
		const onEnd = () => finish();
		const onError = () => finish(400);
		const timer = setTimeout(() => finish(408), timeoutMs);
		timer.unref();
		req.on("data", onData);
		req.once("end", onEnd);
		req.once("error", onError);
		req.once("aborted", onError);
	});
	if (body === void 0) return void 0;
	return Object.assign(Readable.from([body]), {
		method: req.method,
		url: req.url,
		headers: req.headers,
		rawHeaders: req.rawHeaders,
		socket: req.socket,
		httpVersion: req.httpVersion
	});
}

//#endregion
//#region src/standalone/server/listener.ts
/** Сборка диспетчера запросов: Сначала обработайте зонд, Страница настроек и выключение, Потом передаем его в маршрутизацию плагина.  */
function dispatch(options, shutdownSecurity) {
	const settings = settingsHandler(options.ai);
	const tester = testHandler(options.ai);
	const models = modelsHandler(options.ai);
	const balance = balanceHandler(options.ai);
	return (req, res, pathname) => {
		const method = req.method ?? "GET";
		if (method === "OPTIONS") {
			res.writeHead(204);
			res.end();
			return;
		}
		if (pathname === "/" || pathname === "/health") {
			if (method !== "GET" && method !== "HEAD") {
				rejectRequest(res, 405, "поддерживает только 2 GET");
				return;
			}
			sendJson(res, 200, options.status?.() ?? { name: "dsh-pet-standalone" }, true);
			return;
		}
		if (pathname === "/shutdown") {
			if (method !== "POST") {
				rejectRequest(res, 405, "Используйте при выключении POST");
				return;
			}
			if (shutdownSecurity) {
				const supplied = req.headers["x-dsh-pet-token"];
				if (typeof supplied !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(supplied) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(shutdownSecurity.token))) {
					rejectRequest(res, 403, "Для завершения работы необходим токен");
					return;
				}
			}
			sendJson(res, 200, {
				ok: true,
				stopping: true
			});
			queueMicrotask(() => options.onShutdown?.());
			return;
		}
		const assets = {
			"/standalone-ai/": [settingsPage, "text/html"],
			"/standalone-ai/settings.js": [settingsScript, "text/javascript"],
			"/standalone-ai/settings.css": [settingsStyle, "text/css"]
		};
		if (pathname === "/standalone-ai/icon.png") {
			if (method !== "GET" && method !== "HEAD") {
				rejectRequest(res, 405, "поддерживает только 2 GET");
				return;
			}
			const icon = readSettingsIcon();
			if (!icon) {
				rejectRequest(res, 404, "Значок отсутствует");
				return;
			}
			sendIcon(res, icon);
			return;
		}
		if (pathname === "/standalone-ai/chat-panel.js") {
			if (method !== "GET" && method !== "HEAD") {
				rejectRequest(res, 405, "поддерживает только 2 GET");
				return;
			}
			const chatPanel = readChatPanelScript();
			if (chatPanel === void 0) {
				rejectRequest(res, 404, "Отсутствует скрипт диалоговой панели, Пожалуйста, перестройте (npm run bundle)");
				return;
			}
			sendAsset(res, chatPanel, "text/javascript");
			return;
		}
		const asset = assets[pathname];
		if (asset) {
			if (method !== "GET" && method !== "HEAD") {
				rejectRequest(res, 405, "поддерживает только 2 GET");
				return;
			}
			sendAsset(res, asset[0], asset[1]);
			return;
		}
		if (pathname === "/standalone-ai/settings") {
			settings(req, res).catch((error) => fail(res, error, options.logger));
			return;
		}
		if (pathname === "/standalone-ai/test") {
			tester(req, res).catch((error) => fail(res, error, options.logger));
			return;
		}
		if (pathname === "/standalone-ai/models") {
			models(req, res).catch((error) => fail(res, error, options.logger));
			return;
		}
		if (pathname === "/standalone-ai/balance") {
			balance(req, res).catch((error) => fail(res, error, options.logger));
			return;
		}
		const route = options.routes.find((candidate) => matches(candidate, pathname));
		if (!route) {
			res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
			res.end(`dsh-pet-standalone: Нет подходящего маршрута (Зарегистрировано 2: ${options.routes.map((item) => item.path).join(", ") || "Нет 6"})`);
			return;
		}
		try {
			Promise.resolve(route.handler(req, res)).catch((error) => fail(res, error, options.logger));
		} catch (error) {
			fail(res, error, options.logger);
		}
	};
}
function createRequestListener(options, injectedSecurity) {
	const security = options.security ?? injectedSecurity;
	const route = dispatch(options, security);
	return (req, res) => {
		let pathname;
		try {
			pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
		} catch {
			rejectRequest(res, 400, "Адрес запроса недействителен.");
			return;
		}
		secureResponse(res, pathname);
		if (security && !security.authorize(req, res)) return;
		options.logger.debug("Получил эту машину HTTP Запрос");
		const hasBody = req.headers["transfer-encoding"] !== void 0 || Number(req.headers["content-length"] ?? 0) > 0;
		const bodyMethod = [
			"POST",
			"PUT",
			"PATCH",
			"DELETE"
		].includes(req.method ?? "");
		if ((hasBody || bodyMethod) && typeof req.on === "function") {
			const limit = pathname === "/standalone-ai/settings" ? MAX_SETTINGS_BYTES : MAX_REQUEST_BYTES;
			boundedRequest(req, res, limit, options.bodyTimeoutMs).then((bounded) => {
				if (bounded) route(bounded, res, pathname);
			}).catch((error) => fail(res, error, options.logger));
		} else route(req, res, pathname);
	};
}
/** Попробуйте один за другим, начиная с предпочтительного порта. Продолжить после, только принять EADDRINUSE Валера 180.  */
async function bindFirstFree(server, preferred, logger) {
	for (let port = preferred; port < preferred + PORT_SCAN_LIMIT; port += 1) try {
		await new Promise((accept, reject) => {
			const onError = (error) => {
				server.off("listening", onListening);
				reject(error);
			};
			const onListening = () => {
				server.off("error", onError);
				accept();
			};
			server.once("error", onError);
			server.once("listening", onListening);
			server.listen(port, "127.0.0.1");
		});
		const address = server.address();
		const bound = typeof address === "object" && address !== null ? address.port : port;
		if (preferred > 0 && bound !== preferred) logger.warn(`порт ${preferred} занято, Вместо этого используйте ${bound}`);
		return bound;
	} catch (error) {
		if (error.code !== "EADDRINUSE") throw error;
	}
	throw new Error(`Откуда ${preferred} последовательно ${PORT_SCAN_LIMIT} порты заняты`);
}
async function listenStandaloneServer(options) {
	const security = options.security;
	const server = createServer(createRequestListener(options, security));
	server.requestTimeout = 1e4;
	server.headersTimeout = 1e4;
	server.on("clientError", (_error, socket) => socket.destroy());
	const port = await bindFirstFree(server, options.port ?? DEFAULT_STANDALONE_PORT, options.logger);
	options.logger.info(`Служба автономного режима прослушивает http://127.0.0.1:${port}/`);
	return {
		port,
		security: security ?? createRequestSecurity(),
		async close() {
			server.closeAllConnections();
			await new Promise((accept) => server.close(() => accept()));
		}
	};
}

//#endregion
//#region src/standalone/options.ts
const USAGE = `dsh-pet Автономный режим (Не требуется DSH)

Использование: dsh-pet-standalone [опции]

опции: 
  --port <порт>   Порт прослушивания (По умолчанию ${DEFAULT_STANDALONE_PORT}; Автоматически откладывать назад, когда занято)
  --check         Только медицинский осмотр: Источник конфигурации печати, Список домашних животных и Electron Статус 2, Не запускать окно
  --local         Корень программы изменения конфигурации data/ (Проверьте в том же лотке, Оно вступит в силу при следующем запуске.)
  --dsh           Измените конфигурацию на значения по умолчанию. DSH Оглавление (Снимите флажок с того же лотка)
  -h, --help      Показать эту справку

Описание: 
  Домашнее животное в автономном режиме как«Прозрачное верхнее окно»Беги; Плавающий слой в браузере должен иметь DSH веб-страница, Недоступно в автономном режиме.. 
  Разговоры и мысли можно найти на этом компьютере AI Конфигурация страницы настроек Явно включен после API Валера 181; Не отправлять запросы моделей, если они не настроены.. 
  Баланс / DSH Статус работы сеанса / Системное уведомление по-прежнему требуется Целочисленный порт DSH Хост 4. 
`;
function parseArgs(argv) {
	const options = {
		port: DEFAULT_STANDALONE_PORT,
		check: false,
		help: false
	};
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index] ?? "";
		if (arg === "--check") options.check = true;
		else if (arg === "--local") options.dataLocation = "local";
		else if (arg === "--dsh") options.dataLocation = "dsh";
		else if (arg === "-h" || arg === "--help") options.help = true;
		else if (arg === "--port" || arg.startsWith("--port=")) {
			const raw = arg === "--port" ? String(argv[index + 1] ?? "") : arg.slice(7);
			if (arg === "--port") index += 1;
			const value = Number(raw);
			if (!Number.isInteger(value) || value < 1 || value > 65535) return { error: `--port Обязательно 2 1..65535 Валера 182, Получено ${JSON.stringify(raw)}` };
			options.port = value;
		} else return { error: `Неизвестный параметр: ${arg}` };
	}
	return { options };
}
function configPathsFor(root, home, dataDir) {
	const userRoot = petDataDir(home, dataDir);
	return {
		defaultFile: join(root, "assets", "config.jsonc"),
		userFile: join(userRoot, "main-config.jsonc"),
		legacyUserFile: join(userRoot, "main-config.json"),
		petDir: join(userRoot, "pet")
	};
}
function describePets(pets) {
	if (pets.length === 0) return " (Никаких домашних животных: конфигурация pets пусто)";
	return pets.map((pet) => `${String(pet.id ?? "?")}(size=${String(pet.size ?? "?")}, display=${String(pet.display ?? "?")})`).join("  ");
}
function isDesktopVisible(pet) {
	const display = pet.display;
	return display === "desktop" || display === "both";
}

//#endregion
//#region src/standalone/check.ts
function packageVersion(root) {
	try {
		const parsed = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
		return typeof parsed.version === "string" ? parsed.version : "unknown";
	} catch {
		return "unknown";
	}
}
function runCheck(logger, dataDir) {
	const home = dshHomeDir();
	const paths = configPathsFor(packageRoot, home, dataDir);
	const electron = resolveElectronPath();
	const lines = [
		`Node            ${process.version} (${process.platform}-${process.arch})`,
		`плагин            dsh-pet@${packageVersion(packageRoot)}  ${packageRoot}`,
		`DSH_HOME        ${home}`,
		`Каталог данных        ${dataDir}`,
		`Конфигурация пользователя        ${paths.userFile}${existsSync(paths.userFile) ? "" : " (не существует → Использовать в пакете значение по умолчанию)"}`,
		`Каталог файлов домашних животных    ${paths.petDir}${existsSync(paths.petDir) ? "" : " (не существует)"}`,
		`Встроенная конфигурация по умолчанию    ${paths.defaultFile}${existsSync(paths.defaultFile) ? "" : "  ✗ отсутствует"}`,
		`Electron        ${electron ?? `Не найдено (Первый запуск будет загружен в ${electronLandingDir()})`}`,
		`Среда графического отображения    ${hasGraphicalDisplay() ? "Да 2" : "Нет 6 (Маленькое окно рабочего стола будет пропущено; Удаленный рабочий стол/Xvfb можно установить DSH_PET_DESKTOP_FORCE=1)"}`
	];
	const fail$1 = (message) => {
		for (const line of lines) logger.info(line);
		logger.error(message);
		return 1;
	};
	if (!existsSync(paths.defaultFile)) return fail$1("Конфигурацию по умолчанию в пакете невозможно прочитать: Скорее всего в**Запустите исходный код напрямую** (Корень пакета анализируется в src/). Для независимого режима используйте продукт сборки: npm run bundle После 2 node lib/standalone.js, или npm run standalone. ");
	try {
		const merged = readAllConfig(paths);
		const entries = Object.keys(merged);
		lines.push(`Запись конфигурации        ${entries.length} Валера 7: ${entries.join(", ") || " (пусто 2)"}`);
		for (const entry of entries) {
			const conf = merged[entry] ?? {};
			const pets = Array.isArray(conf.pets) ? conf.pets : [];
			const animations = conf.animations;
			const idle = Array.isArray(animations?.idle) ? animations.idle.length : 0;
			lines.push(`  запись ${entry}: Питомец ${pets.length} Валера 28  ${describePets(pets)}|idle анимация ${idle} Валера 7`);
		}
		const desktopVisible = flattenPetList(merged).filter(isDesktopVisible);
		lines.push(`Окно рабочего стола 2        ${desktopVisible.length} Валера 28${desktopVisible.length === 0 ? " (display Обязательно 2 desktop или both, В противном случае в автономном режиме нет домашних животных.)" : ""}`);
		for (const line of lines) logger.info(line);
		logger.info("Заключение: Конфигурация и Electron Готово, можно запустить напрямую (npm run standalone). ");
		return 0;
	} catch (error) {
		return fail$1(`Не удалось прочитать конфигурацию. 3: ${error instanceof Error ? error.message : String(error)}`);
	}
}

//#endregion
//#region src/standalone/ai-storage.ts
/** Максимальное количество байтов файла конфигурации.  */
const MAX_CONFIG_BYTES = 32768;
/** Предоставлять разрешения только текущему пользователю; Никогда 5 shell команда, Имя учетной записи или не проверено SID Отдайте это icacls.  */
function restrictFile(path) {
	if (process.platform !== "win32") {
		chmodSync(path, 384);
		return;
	}
	const identity = execFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe"), [
		"/user",
		"/fo",
		"csv",
		"/nh"
	], {
		encoding: "utf8",
		windowsHide: true
	});
	const sid = identity.match(/\bS-1-\d+(?:-\d+)+\b/)?.[0];
	if (!sid) throw new Error("Cannot identify file owner");
	execFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe"), [
		path,
		"/inheritance:r",
		"/grant:r",
		`*${sid}:F`
	], {
		stdio: "pipe",
		windowsHide: true
	});
}
/** Анализ и подготовка каталога конфигурации, Отклонить символические ссылки.  */
function configPath(home) {
	const directory = currentPetDataDir(home);
	if (!existsSync(directory)) mkdirSync(directory, {
		recursive: true,
		mode: 448
	});
	const info = lstatSync(directory);
	if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Unsafe settings directory");
	return join(directory, "standalone-ai.json");
}
function readAiSettings(home) {
	const path = configPath(home);
	if (!existsSync(path)) return void 0;
	const stat$1 = lstatSync(path);
	if (!stat$1.isFile() || stat$1.isSymbolicLink() || stat$1.size > MAX_CONFIG_BYTES) throw new Error("Unsafe settings file");
	if (process.platform === "win32") {
		const acl = execFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe"), [path], {
			encoding: "utf8",
			windowsHide: true
		});
		if (/\b(?:Everyone|BUILTIN\\Users|Authenticated Users)\s*:/i.test(acl)) throw new Error("Unsafe settings permissions");
	}
	restrictFile(path);
	const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
	try {
		if (fstatSync(fd).size > MAX_CONFIG_BYTES) throw new Error("Settings file too large");
		return JSON.parse(readFileSync(fd, "utf8"));
	} finally {
		closeSync(fd);
	}
}
function writeAiSettings(home, settings) {
	writePrivateJson(configPath(home), settings);
}
function writePrivateJson(path, settings) {
	const directory = lstatSync(dirname(path));
	if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error("Unsafe private file directory");
	if (existsSync(path) && (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink())) throw new Error("Unsafe settings file");
	const temporary = `${path}.${randomUUID()}.tmp`;
	const fd = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 384);
	try {
		restrictFile(temporary);
		writeFileSync(fd, JSON.stringify(settings), { encoding: "utf8" });
		fsyncSync(fd);
		closeSync(fd);
	} catch (error) {
		closeSync(fd);
		unlinkSync(temporary);
		throw error;
	}
	try {
		renameSync(temporary, path);
	} catch (error) {
		unlinkSync(temporary);
		throw error;
	}
}

//#endregion
//#region src/standalone/services.ts
const CUSTOM_SERVICE = "custom";
const KEY_NAMES = [
	"DEEPSEEK_API_KEY",
	"OPENCODE_GO_API_KEY",
	"COMMANDCODE_API_KEY",
	"CUSTOM_API_KEY"
];
const BUILTIN_SERVICES = [
	{
		id: "deepseek-official",
		label: "DeepSeek Официальный",
		keyName: "DEEPSEEK_API_KEY",
		protocol: "openai-compatible",
		baseUrl: "https://api.deepseek.com"
	},
	{
		id: "opencode-go",
		label: "opencode Go",
		keyName: "OPENCODE_GO_API_KEY",
		protocol: "openai-compatible",
		baseUrl: "https://opencode.ai/inference/go/openai/v1",
		modelsUrl: "https://opencode.ai/inference/go/v1/models",
		sessionHeader: "x-opencode-session"
	},
	{
		id: "commandcode",
		label: "commandcode",
		keyName: "COMMANDCODE_API_KEY",
		protocol: "openai-compatible",
		baseUrl: "https://api.commandcode.ai/provider/v1"
	}
];
const SERVICE_IDS = [CUSTOM_SERVICE, ...BUILTIN_SERVICES.map((def) => def.id)];
function builtinService(id) {
	return BUILTIN_SERVICES.find((def) => def.id === id);
}
function serviceKeyName(service) {
	return builtinService(service)?.keyName ?? "CUSTOM_API_KEY";
}
function serviceLabel(service) {
	return builtinService(service)?.label ?? "Пользовательский";
}
/** Нормализация адреса: Удалить начальные и конечные пробелы, а также косые черты в конце., Затем сотрите раздел версии в конце, Предоставить«Это одна и та же компания-»Сравнить.  */
function normalizeEndpoint(value) {
	return value.trim().replace(/\/+$/, "").replace(/\/v\d+$/i, "").toLowerCase();
}
function sameEndpoint(left, right) {
	if (left.trim() === "" || right.trim() === "") return false;
	return normalizeEndpoint(left) === normalizeEndpoint(right);
}

//#endregion
//#region src/standalone/ai-config.ts
/** Пустая вкладка с клавиатурой.  */
const EMPTY_KEYS = Object.freeze({
	DEEPSEEK_API_KEY: "",
	OPENCODE_GO_API_KEY: "",
	COMMANDCODE_API_KEY: "",
	CUSTOM_API_KEY: ""
});
/** Инициализация встроенного поставщика услуг profile: Протокол и адрес взяты из справочника, Модель оставлена пустой для выбора пользователем..  */
function builtinProfiles() {
	const profiles = { [CUSTOM_SERVICE]: {
		protocol: "openai-compatible",
		baseUrl: "",
		model: ""
	} };
	for (const def of BUILTIN_SERVICES) profiles[def.id] = {
		protocol: def.protocol,
		baseUrl: def.baseUrl,
		model: ""
	};
	return profiles;
}
/** Значение места размещения по умолчанию; Если не настроено AI остаются закрытыми (Адрес и ключ недоступны, если они пусты.).  */
const DEFAULT_STORED = Object.freeze({
	service: CUSTOM_SERVICE,
	keys: { ...EMPTY_KEYS },
	profiles: builtinProfiles(),
	maxTokens: 1024,
	timeoutMs: 3e4,
	deepseekApiKey: "",
	automaticWhispers: false,
	whisperIntervalSec: 300,
	enabled: true
});
/** Получите ключ текущего поставщика услуг из поля размещения., Соглашение 2, Адрес и модель.  */
function derive(stored) {
	return {
		...stored,
		apiKey: stored.keys[serviceKeyName(stored.service)],
		...stored.profiles[stored.service]
	};
}
const DEFAULT_AI_SETTINGS = Object.freeze(derive({
	...DEFAULT_STORED,
	keys: { ...EMPTY_KEYS },
	profiles: builtinProfiles()
}));
/** Принимаются только нулевые или чистые значения. HTTP или HTTPS Адрес; Аккаунт, Параметры и фрагменты запроса не допускаются..  */
function safeEndpoint(value) {
	if (!value) return true;
	if (value !== value.trim() || /[\s\\]/.test(value)) return false;
	try {
		const url = new URL(value);
		if (url.username || url.password || url.search || url.hash || value.includes("?") || value.includes("#")) return false;
		return ["http:", "https:"].includes(url.protocol);
	} catch {
		return false;
	}
}
/** Проверьте управляющие символы, Избегайте записи невидимых символов в конфигурацию.  */
function containsControlChar(s) {
	for (let i = 0; i < s.length; i++) {
		const code = s.charCodeAt(i);
		if (code >= 0 && code <= 31 || code === 127) return true;
	}
	return false;
}
/** Ключ 2: Пробелы и управляющие символы не допускаются..  */
const secret = z.string().max(4096).refine((s) => !containsControlChar(s) && !/\s/.test(s));
/** Поставщик услуг Полевой контракт на profile Валера 183.  */
const profileSchema = z.object({
	protocol: z.enum(["openai-compatible", "anthropic"]),
	baseUrl: z.string().max(2048).refine(safeEndpoint),
	model: z.string().max(200).refine((s) => !containsControlChar(s) && s === s.trim())
}).strict();
/** Вкладка «Клавиши»: По одному столбцу для каждой из четырех компаний, Неизвестные имена ключей всегда отклоняются..  */
const keysSchema = z.object({
	DEEPSEEK_API_KEY: secret,
	OPENCODE_GO_API_KEY: secret,
	COMMANDCODE_API_KEY: secret,
	CUSTOM_API_KEY: secret
}).strict();
/** profile таблица: По одной копии для каждого из четырех семейств., Неизвестные имена ключей всегда отклоняются..  */
const profilesSchema = z.object({
	custom: profileSchema,
	"deepseek-official": profileSchema,
	"opencode-go": profileSchema,
	commandcode: profileSchema
}).strict();
/** Полная проверка содержания места размещения..  */
const persistedSchema = z.object({
	service: z.enum([
		"custom",
		"deepseek-official",
		"opencode-go",
		"commandcode"
	]),
	keys: keysSchema,
	profiles: profilesSchema,
	maxTokens: z.number().int().min(128).max(4096),
	timeoutMs: z.number().int().min(1e3).max(6e4),
	deepseekApiKey: secret,
	automaticWhispers: z.boolean(),
	whisperIntervalSec: z.number().int().min(60).max(86400),
	enabled: z.boolean()
}).strict();
/** На странице настройки отправлена проверка исправления: Все поля являются необязательными., Ключ и profile Вы можете отправить только один столбец.  */
const patchSchema = z.object({
	service: z.enum([
		"custom",
		"deepseek-official",
		"opencode-go",
		"commandcode"
	]).optional(),
	keys: keysSchema.partial().optional(),
	profiles: profilesSchema.partial().optional(),
	maxTokens: z.number().int().min(128).max(4096).optional(),
	timeoutMs: z.number().int().min(1e3).max(6e4).optional(),
	deepseekApiKey: secret.optional(),
	automaticWhispers: z.boolean().optional(),
	whisperIntervalSec: z.number().int().min(60).max(86400).optional(),
	clearKey: z.boolean().optional(),
	clearDeepseekKey: z.boolean().optional(),
	enabled: z.boolean().optional()
}).strict();
/** Определить, является ли неизвестное значение обычным объектом.  */
function isRecord$1(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
function migrateLegacySettings(input) {
	if (!isRecord$1(input)) return input;
	if (isRecord$1(input.keys) || isRecord$1(input.profiles)) return input;
	if (![
		"apiKey",
		"model",
		"baseUrl",
		"balanceProvider"
	].some((key) => key in input)) return input;
	const baseUrl = typeof input.baseUrl === "string" ? input.baseUrl : "";
	const protocol = input.protocol === "anthropic" ? "anthropic" : "openai-compatible";
	const apiKey = typeof input.apiKey === "string" ? input.apiKey : "";
	const model = typeof input.model === "string" ? input.model : "";
	const matched = BUILTIN_SERVICES.find((def) => sameEndpoint(baseUrl, def.baseUrl));
	const service = matched ? matched.id : CUSTOM_SERVICE;
	const profiles = builtinProfiles();
	profiles[service] = {
		protocol,
		baseUrl,
		model
	};
	const next = { ...input };
	delete next.balanceProvider;
	delete next.apiKey;
	delete next.model;
	delete next.protocol;
	delete next.baseUrl;
	next.service = service;
	next.keys = {
		...EMPTY_KEYS,
		[serviceKeyName(service)]: apiKey
	};
	next.profiles = profiles;
	return next;
}
function validateSettings(input, previous) {
	try {
		const patch = patchSchema.parse(input);
		const keyPatch = patch.keys;
		const written = KEY_NAMES.filter((name) => (keyPatch?.[name] ?? "") !== "");
		if (patch.clearKey && written.length > 0) throw new Error("Conflicting key changes");
		if (patch.clearDeepseekKey && patch.deepseekApiKey) throw new Error("Conflicting key changes");
		const { clearKey, clearDeepseekKey, keys: _keys, profiles: _profiles,...values } = patch;
		const service = values.service ?? previous.service;
		const keys = { ...previous.keys };
		for (const name of written) keys[name] = keyPatch[name];
		if (clearKey) keys[serviceKeyName(service)] = "";
		const profiles = {
			...previous.profiles,
			...patch.profiles ?? {}
		};
		const deepseekApiKey = clearDeepseekKey ? "" : values.deepseekApiKey || previous.deepseekApiKey;
		const stored = persistedSchema.parse({
			service,
			keys,
			profiles,
			maxTokens: values.maxTokens ?? previous.maxTokens,
			timeoutMs: values.timeoutMs ?? previous.timeoutMs,
			deepseekApiKey,
			automaticWhispers: values.automaticWhispers ?? previous.automaticWhispers,
			whisperIntervalSec: values.whisperIntervalSec ?? previous.whisperIntervalSec,
			enabled: true
		});
		return derive(stored);
	} catch {
		throw new Error("Invalid standalone AI settings.");
	}
}
function persistedSettings(settings) {
	const { apiKey, protocol, baseUrl, model,...stored } = settings;
	return stored;
}
/** Удалить ключ и включить бит, Сохранять только то, был ли сохранен ключ.  */
function redact(settings) {
	const { apiKey, deepseekApiKey, enabled, keys,...rest } = settings;
	return {
		...rest,
		hasKey: apiKey.length > 0,
		hasDeepseekKey: deepseekApiKey.length > 0,
		savedKeys: KEY_NAMES.filter((name) => keys[name].length > 0)
	};
}
function createAiConfig(home) {
	let settings = DEFAULT_AI_SETTINGS;
	try {
		const loaded = readAiSettings(home);
		if (loaded !== void 0) {
			const migrated = migrateLegacySettings(loaded);
			settings = Object.freeze(validateSettings(persistedSchema.parse({
				...DEFAULT_STORED,
				keys: { ...EMPTY_KEYS },
				profiles: builtinProfiles(),
				...isRecord$1(migrated) ? migrated : {}
			}), DEFAULT_AI_SETTINGS));
		}
	} catch {
		throw new Error("Cannot securely load standalone AI settings.");
	}
	return {
		current: () => settings,
		publicSettings: () => redact(settings),
		async save(input) {
			const next = validateSettings(input, settings);
			try {
				writeAiSettings(home, persistedSettings(next));
			} catch {
				throw new Error("Cannot securely save standalone AI settings.");
			}
			settings = Object.freeze(next);
			return redact(settings);
		}
	};
}

//#endregion
//#region src/standalone/ai-provider/limits.ts
const PROVIDER = "standalone";
const MAX_INPUT_CHARS = 32768;
const MAX_OUTPUT_CHARS = 16384;
const MAX_EVENTS = 4096;
const textBlock = z.object({
	type: z.literal("text"),
	text: z.string().max(MAX_INPUT_CHARS)
});
/** Контракт сообщения: Оставлять только символы и ограниченный контент Тишина.  */
const messageSchema = z.object({
	role: z.enum(["user", "assistant"]),
	content: z.union([z.string().max(MAX_INPUT_CHARS), z.array(z.unknown()).max(128)])
});
const inputSchema = z.object({
	provider: z.literal(PROVIDER),
	model: z.string().max(200),
	system: z.string().max(MAX_INPUT_CHARS).optional(),
	messages: z.array(messageSchema).min(1).max(64),
	signal: z.custom((value) => value instanceof AbortSignal).optional()
});

//#endregion
//#region src/standalone/ai-transport.ts
/** SDK Валера 184 logger, Избегайте регистрации сведений о запросе.  */
const quiet = {
	debug() {},
	info() {},
	warn() {},
	error() {}
};
/** сеанс ID: Генерируется только один раз в процессе, Убедитесь, что каждый запрос от одного и того же поставщика услуг несет одно и то же значение..  */
let sessionId;
function serviceHeaders(baseUrl) {
	const def = BUILTIN_SERVICES.find((entry) => {
		if (!entry.sessionHeader) return false;
		if (sameEndpoint(baseUrl, entry.baseUrl)) return true;
		try {
			return new URL(baseUrl).origin === new URL(entry.baseUrl).origin;
		} catch {
			return false;
		}
	});
	if (!def?.sessionHeader) return {};
	sessionId ??= randomUUID();
	return { [def.sessionHeader]: sessionId };
}
function isolatedFetch(settings, fetcher) {
	const base = settings.baseUrl.replace(/\/+$/, "");
	const expected = base + (settings.protocol === "anthropic" ? "/v1/messages" : "/chat/completions");
	return async (url, init) => {
		const beta = settings.protocol === "anthropic" && new URL(base).origin === "https://api.anthropic.com" && settings.model === "claude-opus-5-5";
		const urlStr = String(url);
		const validOpenAi = settings.protocol === "openai-compatible" && (urlStr === expected || urlStr === base + "/chat/completions" || urlStr === base + "/v1/chat/completions");
		const validAnthropic = settings.protocol === "anthropic" && (urlStr === expected + (beta ? "?beta=true" : "") || urlStr === base + "/messages" || urlStr === base + "/v1/messages" + (beta ? "?beta=true" : ""));
		if (!validOpenAi && !validAnthropic) throw new Error("Unexpected standalone AI endpoint.");
		const headers = new Headers({
			"content-type": "application/json",
			accept: "application/json",
			...serviceHeaders(base)
		});
		if (settings.protocol === "anthropic") {
			headers.set("x-api-key", settings.apiKey);
			headers.set("anthropic-version", "2023-06-01");
			if (new URL(base).origin === "https://api.anthropic.com" && settings.model === "claude-opus-5-5") headers.set("anthropic-beta", "server-side-fallback-2026-07-01");
		} else headers.set("authorization", `Bearer ${settings.apiKey}`);
		return fetcher(url, {
			method: "POST",
			body: init?.body,
			headers,
			signal: init?.signal,
			redirect: "error"
		});
	};
}
async function* sdkTextStream(settings, request, signal, fetcher) {
	const shared = {
		apiKey: settings.apiKey,
		baseURL: settings.baseUrl.replace(/\/+$/, ""),
		maxRetries: 0,
		timeout: settings.timeoutMs,
		fetch: isolatedFetch(settings, fetcher),
		logger: quiet,
		logLevel: "off"
	};
	if (settings.protocol === "openai-compatible") {
		const client$1 = new OpenAI({
			...shared,
			organization: null,
			project: null,
			webhookSecret: null
		});
		const messages = [...request.system ? [{
			role: "system",
			content: request.system
		}] : [], ...request.messages];
		const stream$1 = await client$1.chat.completions.create({
			model: settings.model,
			messages,
			stream: true,
			max_tokens: settings.maxTokens,
			n: 1
		}, { signal });
		for await (const event of stream$1) {
			const delta = event.choices.find((choice) => choice.index === 0)?.delta;
			if (delta?.refusal) yield { refusal: true };
			if (delta?.content) yield { text: delta.content };
		}
		return;
	}
	const client = new Anthropic({
		...shared,
		authToken: null,
		webhookKey: null
	});
	const opus = settings.model === "claude-opus-5-5";
	const firstParty = new URL(settings.baseUrl).origin === "https://api.anthropic.com";
	const parameters = {
		model: settings.model,
		max_tokens: settings.maxTokens,
		system: request.system,
		messages: request.messages,
		stream: true,
		...opus ? {
			thinking: { type: "adaptive" },
			output_config: { effort: "low" }
		} : {}
	};
	const stream = opus && firstParty ? await client.beta.messages.create({
		...parameters,
		betas: ["server-side-fallback-2026-07-01"],
		fallbacks: "default"
	}, { signal }) : await client.messages.create(parameters, { signal });
	for await (const event of stream) {
		if (event.type === "message_delta" && event.delta.stop_reason === "refusal") yield { refusal: true };
		if (event.type === "content_block_delta" && event.delta.type === "text_delta") yield { text: event.delta.text };
	}
}
function isAuthenticationFailure(error) {
	return error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError || error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError;
}
function isRateLimitFailure(error) {
	return error instanceof OpenAI.RateLimitError || error instanceof Anthropic.RateLimitError;
}

//#endregion
//#region src/standalone/ai-provider/list-models.ts
/** Узнайте ограниченную продолжительность запроса: Короче официального канала, Пользователь ждет результатов на странице настроек..  */
const DISCOVERY_TIMEOUT_MS = 1e4;
/** Верхний предел тела ответа Полный инвентарь: OpenRouter составляет ок. 300KB, Оставьте запас, не отвлекаясь на большой ответ.  */
const MAX_DISCOVERY_BYTES = 1e6;
/** Максимальное количество записей на одной странице; Anthropic Валера limit Верхний предел параметров- 1000.  */
const PAGE_LIMIT = 1e3;
/** Инструкции по эксплуатации, соответствующие классификации отказов; Тело ответа и ключ не будут включены в текст..  */
const FAILURE_TEXT = {
	input: "Введите адрес интерфейса и API Ключ 2",
	auth: "Аутентификация не удалась (HTTP 401/403): Пожалуйста, проверьте API Ключ правильный-",
	"rate-limit": "Запрос ограничен или превышена квота (HTTP 429): Проверьте баланс счета или частоту звонков",
	"not-found": "По этому адресу нет списка моделей (HTTP 404): Пожалуйста, проверьте, заканчивается ли адрес на /v1 Конец 2",
	contract: "Конечная точка возвращает не список моделей: Подтвердите, что выбор протокола соответствует поставщику услуг.",
	timeout: "Тайм-аут соединения Нет ответа в течение (10 секунд.): Проверьте сетевое подключение или состояние сервера.",
	network: "Невозможно подключиться к целевому серверу: Проверьте правильность адреса и порта.",
	http: "Интерфейс вернул статус ошибки.: Пожалуйста, проверьте адрес и учетные данные."
};
/** Определить, является ли значение обычным объектом.  */
function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
/** Сгруппируйте копию результатов сбоя; Копия берется только из таблицы классификации или фиксированного описания, заданного вызывающей стороной..  */
function failure(code, message) {
	return {
		ok: false,
		code,
		message: message ?? FAILURE_TEXT[code] ?? FAILURE_TEXT.http ?? ""
	};
}
/** Разбор и проверка конечной точки: Принимать только без аккаунта, Запрос и фрагмент HTTP(S) Адрес, Возвращает префикс без косой черты в конце..  */
function parseEndpoint(value) {
	if (/[\s\\]/.test(value)) return void 0;
	try {
		const url = new URL(value);
		if (url.username || url.password || url.search || url.hash) return void 0;
		if (!["http:", "https:"].includes(url.protocol)) return void 0;
		return (url.origin + url.pathname).replace(/\/+$/, "");
	} catch {
		return void 0;
	}
}
/**
* Адрес списка кандидатов: Сначала следуйте протоколу, Нажмите еще раз«Есть ли в адресе номер версии-»Отказоустойчивость один раз. 
* @param protocol - Нормализованный протокол. 
* @param base - Подтвержденный префикс конечной точки, без косой черты. 
* @returns Адреса в порядке попыток. 
*/
function candidateUrls(protocol, base) {
	const versioned = /\/v\d+$/.test(base);
	if (protocol === "anthropic") return [`${versioned ? base : `${base}/v1`}/models?limit=${PAGE_LIMIT}`];
	return versioned ? [`${base}/models`] : [`${base}/models`, `${base}/v1/models`];
}
/** Соответствующие заголовки аутентификации двух протоколов; Ключи открытого текста отображаются только на этом слое., Копия с ошибкой не будет содержать ее..  */
function authHeaders(protocol, apiKey, base) {
	const session = serviceHeaders(base);
	if (protocol === "anthropic") return {
		"x-api-key": apiKey,
		"anthropic-version": "2023-06-01",
		accept: "application/json",
		...session
	};
	return {
		authorization: `Bearer ${apiKey}`,
		accept: "application/json",
		...session
	};
}
/** Поместите массив или«Валера 117 → запись»Объединение сопоставления в массив, Оба являются распространенными способами написания совместимых шлюзов..  */
function asList(value) {
	if (Array.isArray(value)) return value;
	if (isRecord(value)) {
		const values = Object.values(value);
		return values.length > 0 ? values : void 0;
	}
	return void 0;
}
/** Найти массив записей из ответа страницы, Распознать `data`, `data.models` и `models` Три позиции.  */
function findListing(payload) {
	if (!isRecord(payload)) return void 0;
	const direct = asList(payload.data);
	if (direct) return direct;
	if (isRecord(payload.data)) {
		const nested = asList(payload.data.models);
		if (nested) return nested;
	}
	return asList(payload.models);
}
/** Гуй Ичэн«id + отображаемое имя», Выбросить- id и нажмите id Удалить дубликаты, Сохраняйте порядок, заданный конечными точками.  */
function normalize$1(entries) {
	const seen = new Set();
	const models = [];
	for (const entry of entries) {
		if (!isRecord(entry) || typeof entry.id !== "string") continue;
		const id = entry.id.trim();
		if (id === "" || seen.has(id)) continue;
		seen.add(id);
		const label = [entry.name, entry.display_name].find((value) => typeof value === "string" && value.trim() !== "");
		models.push({
			id,
			name: typeof label === "string" ? label.trim() : id
		});
	}
	return models;
}
/** Запросить адрес и список Неисправность; Нет 2 404 напрямую завершается., 404 Дайте его звонящему, чтобы он переключился на следующего кандидата.  */
async function requestList(fetcher, url, headers, controller) {
	let response;
	try {
		response = await fetcher(url, {
			method: "GET",
			headers,
			signal: controller.signal,
			redirect: "error"
		});
	} catch {
		return failure(controller.signal.aborted ? "timeout" : "network");
	}
	if (!response.ok) {
		const code = response.status === 401 || response.status === 403 ? "auth" : "http";
		return failure(response.status === 404 ? "not-found" : code);
	}
	let text;
	try {
		text = await response.text();
	} catch {
		return failure("contract");
	}
	if (text.length > MAX_DISCOVERY_BYTES) return failure("contract", "Список моделей, возвращаемый конечной точкой, слишком велик, Вместо этого используйте адрес, поддерживающий пейджинг.");
	let payload;
	try {
		payload = JSON.parse(text);
	} catch {
		return failure("contract");
	}
	const entries = findListing(payload);
	return entries ? {
		ok: true,
		models: normalize$1(entries)
	} : failure("contract");
}
async function discoverModels(fetcher, current, input) {
	const protocol = input.protocol === "anthropic" || input.protocol === "openai-compatible" ? input.protocol : current.protocol;
	const rawBase = (input.baseUrl !== void 0 ? input.baseUrl : current.baseUrl).trim();
	const apiKey = (input.apiKey !== void 0 && input.apiKey !== "" ? input.apiKey : current.apiKey).trim();
	if (rawBase === "") return failure("input", "Сначала укажите адрес интерфейса (Base URL)");
	if (apiKey === "") return failure("input", "Пожалуйста, сначала заполните API Ключ 2");
	const base = parseEndpoint(rawBase);
	if (base === void 0) return failure("input", "Адрес интерфейса должен быть HTTP(S) Адрес, и не может содержать номер счета, Параметры или фрагменты запроса");
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
	try {
		const explicit = input.modelsUrl === void 0 ? void 0 : parseEndpoint(input.modelsUrl);
		const urls = explicit === void 0 ? candidateUrls(protocol, base) : [explicit, ...candidateUrls(protocol, base)];
		let last = failure("http");
		for (const url of urls) {
			const attempt = await requestList(fetcher, url, authHeaders(protocol, apiKey, base), controller);
			if (attempt.ok || attempt.code !== "not-found") return attempt;
			last = attempt;
		}
		return last;
	} finally {
		clearTimeout(timer);
	}
}

//#endregion
//#region src/standalone/ai-provider/balance.ts
async function queryStandaloneBalance(provider, apiKey) {
	if (!provider) return {
		ok: false,
		provider: "",
		reason: "unsupported"
	};
	return queryBalance(provider, async () => apiKey ? apiKey : void 0);
}

//#endregion
//#region src/standalone/ai-provider/request.ts
function parseRequest(options, model) {
	const parsed = inputSchema.safeParse(options);
	if (!parsed.success || parsed.data.model !== model) throw new Error("Invalid standalone AI model selection or input.");
	const { data } = parsed;
	const messages = data.messages.map((message) => ({
		role: message.role,
		content: typeof message.content === "string" ? message.content : message.content.map((block) => {
			if (typeof block !== "object" || block === null || !("type" in block) || block.type !== "text") return "";
			const result = textBlock.safeParse(block);
			if (!result.success) throw new Error("Invalid standalone AI text input.");
			return result.data.text;
		}).join("")
	})).filter((message) => message.content.trim().length > 0);
	const system = data.system ?? "";
	const size = system.length + messages.reduce((sum, message) => sum + message.content.length, 0);
	if (size > MAX_INPUT_CHARS || messages.length === 0 || messages[0].role !== "user" || messages[messages.length - 1]?.role !== "user") throw new Error("Standalone AI input is empty or exceeds limits.");
	return {
		request: {
			system,
			messages
		},
		signal: data.signal
	};
}
function abortable(promise, signal) {
	if (signal.aborted) return Promise.reject(new Error("Standalone AI request cancelled."));
	return new Promise((resolve$1, reject) => {
		const abort = () => reject(new Error("Standalone AI request cancelled."));
		signal.addEventListener("abort", abort, { once: true });
		promise.then(resolve$1, reject).finally(() => signal.removeEventListener("abort", abort));
	});
}

//#endregion
//#region src/standalone/ai-provider/stream.ts
/** Исправлена копия, написанная этим слоем.: Только они могут быть доступны вызывающему абоненту в том виде, в котором они есть..  */
const OWN_MESSAGES = [
	"Standalone AI could not answer this request.",
	"Standalone AI returned no text.",
	"Standalone AI response exceeds limits."
];
/** Преобразование исключений транспортного уровня в видимые ошибки; Аутентификация не удалась, и был установлен бит паузы., Подождите, пока пользователь повторно сохранит настройки..  */
function normalizeFailure(runtime, controller, error) {
	if (isAuthenticationFailure(error)) {
		runtime.paused = true;
		runtime.logger.warn("Standalone AI authentication failed; save settings again to resume.");
		return new Error("Standalone AI authentication failed. Check credentials and save settings again.", { cause: error });
	}
	if (controller.signal.aborted) return new Error("Standalone AI request cancelled or timed out.", { cause: error });
	if (isRateLimitFailure(error)) return new Error("Standalone AI provider rate limit reached. Please wait.", { cause: error });
	if (error instanceof Error && OWN_MESSAGES.includes(error.message)) return error;
	runtime.logger.warn("Standalone AI request failed.");
	return new Error("Standalone AI request failed. Check the endpoint and model settings.", { cause: error });
}
function createTextStream(runtime) {
	return async function* stream(options) {
		if (!runtime.ready()) throw new Error("Standalone AI is not ready. Configure and enable the model first.");
		const settings = runtime.store.current();
		const { request, signal: callerSignal } = parseRequest(options, settings.model);
		if (callerSignal?.aborted) throw new Error("Standalone AI request cancelled.");
		if (runtime.active) throw new Error("Standalone AI is busy. Please wait.");
		const controller = new AbortController();
		runtime.active = controller;
		const abort = () => controller.abort();
		callerSignal?.addEventListener("abort", abort, { once: true });
		const timer = setTimeout(abort, settings.timeoutMs);
		const iterator = sdkTextStream(settings, request, controller.signal, runtime.fetcher)[Symbol.asyncIterator]();
		let emitted = 0;
		let events = 0;
		try {
			while (true) {
				const part = await abortable(iterator.next(), controller.signal);
				if (controller.signal.aborted || !runtime.ready()) throw new Error("Standalone AI request cancelled.");
				if (part.done) break;
				if (++events > MAX_EVENTS) throw new Error("Standalone AI response exceeds limits.");
				if (part.value.refusal) throw new Error("Standalone AI could not answer this request.");
				const text = part.value.text;
				if (!text) continue;
				emitted += text.length;
				if (emitted > MAX_OUTPUT_CHARS) throw new Error("Standalone AI response exceeds limits.");
				yield {
					type: "text",
					text
				};
			}
			if (emitted === 0) throw new Error("Standalone AI returned no text.");
		} catch (error) {
			throw normalizeFailure(runtime, controller, error);
		} finally {
			clearTimeout(timer);
			callerSignal?.removeEventListener("abort", abort);
			controller.abort();
			if (runtime.active === controller) runtime.active = void 0;
			iterator.return?.().catch(() => runtime.logger.debug("Standalone AI transport closed."));
		}
	};
}

//#endregion
//#region src/standalone/ai-provider/test-connection.ts
/** Ограниченная продолжительность запроса на обнаружение: Не имеет никакого отношения к настройке таймаута формального канала., Исправлено 15 секунд.  */
const PROBE_TIMEOUT_MS = 15e3;
/** Он считается подключенным после получения такого количества символов., Больше не нужно ждать, пока модель закончит говорить..  */
const PROBE_MAX_CHARS = 40;
/** Три обязательных запроса; Заполните все и верните null.  */
function missingField(baseUrl, model, apiKey) {
	if (!baseUrl) return "Сначала укажите адрес интерфейса (Base URL)";
	if (!model) return "Сначала введите название модели";
	if (!apiKey) return "Пожалуйста, сначала заполните API Ключ 2";
	return null;
}
/** Переведите неудачу обнаружения в действенный приговор; оригинал message Открыты только ветки внизу кармана..  */
function describeFailure(error, controller) {
	if (controller.signal.aborted) return "Тайм-аут соединения Нет ответа в течение (15 секунд.): Проверьте сетевое подключение или состояние сервера.";
	if (isAuthenticationFailure(error)) return "Аутентификация не удалась (HTTP 401/403): Пожалуйста, проверьте API Ключ правильный-";
	if (isRateLimitFailure(error)) return "Запрос ограничен или превышена квота (HTTP 429): Пожалуйста, проверьте API Баланс счета или частота звонков";
	const raw = error instanceof Error ? error.message : String(error);
	if (raw.includes("404")) return "Путь или модель интерфейса не существует (HTTP 404): Пожалуйста, проверьте адрес интерфейса (обычно заканчивается на /v1 Конец 2)с названием модели";
	if (raw.includes("ECONNREFUSED") || raw.includes("fetch failed")) return "Невозможно подключиться к целевому серверу: Проверьте правильность адреса и порта., Сервер работает-";
	return `Не удалось подключиться: ${raw}`;
}
async function testAiConnection(fetcher, current, input) {
	const protocol = input.protocol === "anthropic" ? "anthropic" : input.protocol ?? current.protocol;
	const baseUrl = (input.baseUrl !== void 0 ? input.baseUrl : current.baseUrl).trim();
	const model = (input.model !== void 0 ? input.model : current.model).trim();
	const apiKey = (input.apiKey !== void 0 && input.apiKey !== "" ? input.apiKey : current.apiKey).trim();
	const missing = missingField(baseUrl, model, apiKey);
	if (missing !== null) return {
		ok: false,
		message: missing
	};
	const settings = {
		...DEFAULT_AI_SETTINGS,
		protocol,
		baseUrl,
		model,
		apiKey,
		maxTokens: 32,
		timeoutMs: PROBE_TIMEOUT_MS
	};
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
	try {
		const probe = sdkTextStream(settings, {
			system: "",
			messages: [{
				role: "user",
				content: "hi"
			}]
		}, controller.signal, fetcher);
		let reply = "";
		for await (const chunk of probe) {
			if (chunk.refusal) return {
				ok: false,
				message: "Модель отказалась отвечать на тестовый запрос"
			};
			if (!chunk.text) continue;
			reply += chunk.text;
			if (reply.length >= PROBE_MAX_CHARS) break;
		}
		return reply.trim() ? {
			ok: true,
			message: "Соединение выполнено успешно!Реакция модели нормальная. ",
			reply: reply.trim()
		} : {
			ok: true,
			message: "Соединение выполнено успешно!Интерфейс успешно ответил. ",
			reply: "(Модель вернула пустой контент)"
		};
	} catch (error) {
		return {
			ok: false,
			message: describeFailure(error, controller)
		};
	} finally {
		clearTimeout(timer);
	}
}

//#endregion
//#region src/standalone/ai-provider/create.ts
/**
* Для страницы настроек требуется каталог поставщика услуг: Тот же источник, что и у внутреннего каталога, Интерфейс больше не копирует адрес. 
* Сначала настраивается, без адреса——это profile Всегда тот, который заполняется самим пользователем.. 
*/
const SERVICE_CATALOG = [{
	id: CUSTOM_SERVICE,
	label: "Пользовательский",
	keyName: "CUSTOM_API_KEY",
	protocol: "openai-compatible"
}, ...BUILTIN_SERVICES];
/**
* Прикрепите каталог поставщика услуг к представлению настроек. 
* @param settings - Настройки десенсибилизации. 
* @returns Настройки 2 + Оглавление; Каталог представляет собой статические данные, не содержит ключей. 
*/
function withCatalog(settings) {
	return {
		...settings,
		services: SERVICE_CATALOG
	};
}
/**
* Сохранить настройки: Одиночный полет, Сначала прервать текущие запросы, Пауза при сбое, Перед восстановлением подождите, пока следующее сохранение не будет успешным.. 
* @throws Сервис выпущен, Идет еще одно сохранение, или проверка уровня хранения/При неудачном размещении. 
*/
async function saveSettings(runtime, store, input) {
	if (runtime.disposed) throw new Error("Standalone AI is disposed.");
	if (runtime.saving) throw new Error("Standalone AI settings are being saved.");
	runtime.saving = true;
	runtime.active?.abort();
	try {
		const result = await store.save(input);
		if (!runtime.disposed) runtime.paused = false;
		return result;
	} catch (error) {
		runtime.paused = true;
		throw error;
	} finally {
		runtime.saving = false;
	}
}
/**
* Адрес манифеста модели встроенной службы не находится на том же уровне, что и адрес диалога. (opencode Вот и все 2), Используйте его только в том случае, если черновой адрес попадает на домашний адрес.. 
* @param settings - Текущая конфигурация готового продукта. 
* @param input - Адрес, указанный пользователем в этом запросе. 
* @returns Явный адрес манифеста; Возвращается, если настроено или адрес не совпадает. undefined, Кнопка возврата baseUrl Вывод. 
*/
function discoveryUrl(settings, input) {
	const def = builtinService(settings.service);
	if (!def?.modelsUrl) return void 0;
	const base = (input.baseUrl !== void 0 ? input.baseUrl : settings.baseUrl).trim();
	return sameEndpoint(base, def.baseUrl) ? def.modelsUrl : void 0;
}
function createStandaloneAi(home, logger, dependencies = {}) {
	let store;
	try {
		store = createAiConfig(home);
	} catch {
		logger.error("Cannot securely load standalone AI settings.");
		throw new Error("Cannot securely load standalone AI settings.");
	}
	const runtime = {
		store,
		logger,
		fetcher: dependencies.fetch ?? globalThis.fetch.bind(globalThis),
		disposed: false,
		paused: false,
		saving: false,
		active: void 0,
		ready() {
			return !runtime.disposed && !runtime.paused && !runtime.saving && !!store.current().model && !!store.current().baseUrl && !!store.current().apiKey;
		}
	};
	const modelOf = () => store.current().model;
	return {
		currentSelection: () => ({
			provider: PROVIDER,
			model: runtime.ready() ? modelOf() : ""
		}),
		listProviders: () => runtime.ready() ? [{
			id: PROVIDER,
			name: "Standalone AI"
		}] : [],
		listModels: async (provider) => runtime.ready() && provider === PROVIDER ? [{
			id: modelOf(),
			name: modelOf()
		}] : [],
		resolveModelInfo: async (provider = PROVIDER, model = modelOf(), signal) => runtime.ready() && !signal?.aborted && provider === PROVIDER && model === modelOf() ? {
			id: model,
			name: model
		} : void 0,
		stream: createTextStream(runtime),
		getSettings: () => withCatalog(store.publicSettings()),
		saveSettings: async (input) => withCatalog(await saveSettings(runtime, store, input)),
		isReady: () => runtime.ready(),
		balanceAuth: (provider) => {
			const service = provider ?? store.current().service;
			return {
				provider: service,
				apiKey: store.current().keys[serviceKeyName(service)]
			};
		},
		deepseekKey: () => store.current().deepseekApiKey,
		testConnection: (input) => runtime.disposed ? Promise.resolve({
			ok: false,
			message: "Служба отключена"
		}) : testAiConnection(runtime.fetcher, store.current(), input),
		discoverModels: (input) => runtime.disposed ? Promise.resolve({
			ok: false,
			code: "input",
			message: "Служба отключена"
		}) : discoverModels(runtime.fetcher, store.current(), {
			...input,
			modelsUrl: discoveryUrl(store.current(), input)
		}),
		queryBalance: async () => runtime.disposed ? {
			ok: false,
			provider: "",
			reason: "unsupported"
		} : queryStandaloneBalance(store.current().service, store.current().apiKey),
		dispose() {
			runtime.disposed = true;
			runtime.active?.abort();
		}
	};
}

//#endregion
//#region src/standalone/runtime-state.ts
function writeStandaloneRuntime(home, details) {
	const directory = currentPetDataDir(home);
	mkdirSync(directory, { recursive: true });
	const file = join(directory, "standalone-runtime.json");
	try {
		writePrivateJson(file, {
			name: "dsh-pet-standalone",
			pid: process.pid,
			startedAt: new Date().toISOString(),
			...details
		});
	} catch (error) {
		throw new Error("Невозможно безопасно записать статус бега домашнего животного на рабочем столе., Пожалуйста, проверьте права доступа к каталогу данных.. ", { cause: error });
	}
	let released = false;
	return () => {
		if (released) return;
		released = true;
		try {
			const current = JSON.parse(readFileSync(file, "utf8"));
			if (current.pid === process.pid && current.token === details.token) unlinkSync(file);
		} catch (error) {
			if (error.code === "ENOENT") return;
			throw new Error("Не удалось очистить статус работы питомца стола.; Пожалуйста, проверьте каталог данных, Статус других процессов не удаляется. ", { cause: error });
		}
	};
}

//#endregion
//#region src/standalone/llm-facade.ts
function createLlmFacade(ai) {
	return {
		listProviders: () => ai.listProviders(),
		listModels: (provider) => ai.listModels(provider),
		resolveModelInfo: (provider, model, signal) => ai.resolveModelInfo(provider, model, signal),
		stream: (request) => ai.stream(request)
	};
}
function createOfflineLlm() {
	return {
		listProviders: () => [],
		listModels: async () => [],
		resolveModelInfo: async () => void 0,
		stream: () => ({ [Symbol.asyncIterator]() {
			return { next: async () => {
				throw new Error("dsh-pet standalone: Независимый режим не подключен к модели (Мысли/Разговор недоступен)");
			} };
		} })
	};
}

//#endregion
//#region src/standalone/context.ts
const STANDALONE_PROVIDER = "standalone";
/**
* webServer Дублер: Плагин регистрирует маршруты по префиксу, Автономный режим 2 server Снова сопоставьте тот же массив. 
*
* Для порта getter читать: Служба прослушивает сначала, После определения порта apply, Значение во время построения будет зафиксировано на 0. 
*/
function createWebServer(routes, portOf) {
	return {
		get port() {
			return portOf();
		},
		register(spec) {
			routes.push({
				kind: spec.kind,
				path: spec.path,
				handler: spec.handler
			});
			return () => {
				const index = routes.findIndex((route) => route.handler === spec.handler);
				if (index >= 0) routes.splice(index, 1);
			};
		}
	};
}
/**
* Cordis Валера effect Семантика: Запустите функцию регистрации один раз и получите возвращаемую ею функцию выпуска.. 
* Одиночный сбой записывается и протоколируется только, Запретить вставать всему плагину. 
*/
function createEffectRunner(disposers, failures, logger) {
	return (fn) => {
		try {
			const dispose = fn();
			if (typeof dispose === "function") disposers.push(dispose);
			return dispose;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			failures.push(message);
			logger.error(`Не удалось что-то инициализировать (пропущено): ${message}`);
			return void 0;
		}
	};
}
/**
* Cordis Валера provide / get Семантика: Сначала проверьте реестр, а затем вернуться к псевдо ctx собственные объекты. 
* Независимый режим напрямую навешивает дополнительные возможности на псевдо ctx вкл., Если ты не отступишь, ты потеряешь свои способности.. 
*/
function createServiceRegistry(services, attrs) {
	return {
		provide(name, value) {
			services.set(name, value);
			return () => {
				if (services.get(name) === value) services.delete(name);
			};
		},
		get(name) {
			const registered = services.get(name);
			if (registered !== void 0) return registered;
			return attrs()[name];
		}
	};
}
function createStandaloneContext(options) {
	const { logger, ai } = options;
	const routes = options.routes ?? [];
	const failures = [];
	/** effect Функция освобождения, Зарегистрируйтесь позже и выпустите первым.  */
	const disposers = [];
	/** Пройдено 2 provide Сервис Hangouts.  */
	const services = new Map();
	let disposed = false;
	const portOf = () => typeof options.port === "function" ? options.port() : options.port;
	const webServer = createWebServer(routes, portOf);
	const context = {
		effect: createEffectRunner(disposers, failures, logger),
		...createServiceRegistry(services, () => context),
		on() {
			return () => {};
		},
		logger,
		webServer,
		connection: { authenticatedUrl: options.authenticatedUrl ?? ((baseUrl) => baseUrl) },
		...ai ? { standaloneAi: {
			isReady: () => ai.isReady(),
			balanceAuth: (provider) => ai.balanceAuth(provider),
			deepseekKey: () => ai.deepseekKey()
		} } : {},
		...options.shutdown ? { shutdownApp: options.shutdown } : {},
		commands: { register: () => () => {} },
		agentDefaultModel: { currentSelection: () => ai?.currentSelection() ?? {
			provider: STANDALONE_PROVIDER,
			model: ""
		} },
		credentials: { resolve: async () => void 0 },
		llm: ai ? createLlmFacade(ai) : createOfflineLlm()
	};
	return {
		ctx: context,
		routes,
		failures,
		async dispose() {
			if (disposed) return;
			disposed = true;
			ai?.dispose();
			for (const dispose of disposers.splice(0).reverse()) try {
				await dispose();
			} catch (error) {
				logger.warn(`Не удалось освободить элемент.: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	};
}

//#endregion
//#region src/standalone/logger.ts
function createStandaloneLogger(options = {}) {
	if (options.file) return createFileLogger({
		file: options.file,
		base: console,
		debugEnabled: process.env.DSH_PET_LOG_DEBUG === "1"
	});
	const stamp = () => new Date().toISOString().replace("T", " ").slice(0, 19);
	const write = (level, message) => {
		console.log(`[dsh-pet-standalone ${stamp()}] ${level} ${message}`);
	};
	return {
		info: (message) => write("INFO ", message),
		warn: (message) => write("WARN ", message),
		error: (message) => write("ERROR", message),
		debug: (message) => {
			if (process.env.DSH_PET_STANDALONE_DEBUG === "1") write("DEBUG", message);
		}
	};
}

//#endregion
//#region src/standalone/cli.ts
/** Запустить автономный режим: Первый сервис получает порт, Опять apply.  */
async function run(logger, options, dataRoot) {
	const home = dshHomeDir();
	const paths = configPathsFor(packageRoot, home, dataRoot);
	if (!existsSync(paths.defaultFile)) {
		logger.error(`Конфигурация по умолчанию в пакете отсутствует: ${paths.defaultFile}. Если вы запускаете исходный код напрямую (Корень пакета анализируется в src/), Вместо этого используйте продукт сборки: npm run bundle После 2 node lib/standalone.js (или npm run standalone). `);
		process.exitCode = 1;
		return;
	}
	const routes = [];
	let forwardShutdown = () => {};
	const portRef = { value: options.port };
	const ai = createStandaloneAi(home, logger);
	const security = createRequestSecurity();
	const context = createStandaloneContext({
		port: () => portRef.value,
		logger,
		routes,
		ai,
		authenticatedUrl: security.authenticatedUrl,
		shutdown: (reason) => forwardShutdown(reason)
	});
	const server = await listenStandaloneServer({
		routes,
		logger,
		port: options.port,
		security,
		ai,
		status: () => ({
			name: "dsh-pet-standalone",
			pid: process.pid,
			pluginRoot: packageRoot,
			plugin: {
				root: packageRoot,
				version: packageVersion(packageRoot)
			},
			port: portRef.value,
			uptimeSec: Math.round(process.uptime())
		}),
		onShutdown: () => forwardShutdown("POST /shutdown")
	});
	portRef.value = server.port;
	let releaseRuntime;
	try {
		releaseRuntime = writeStandaloneRuntime(home, {
			port: server.port,
			token: security.token,
			settingsUrl: security.authenticatedUrl(`http://127.0.0.1:${server.port}`),
			pluginRoot: packageRoot
		});
	} catch (error) {
		await context.dispose();
		await server.close();
		throw error;
	}
	let shuttingDown = false;
	const shutdown = async (reason) => {
		if (shuttingDown) return;
		shuttingDown = true;
		logger.info(`Концовка (${reason})…`);
		try {
			await context.dispose();
		} finally {
			await server.close();
			releaseRuntime();
		}
		logger.info("Выход 2. ");
	};
	const requestShutdown = (reason) => {
		shutdown(reason).then(() => process.exit(0)).catch((error) => {
			logger.error(`Не удалось завершить работу: ${error instanceof Error ? error.message : String(error)}`);
			process.exit(1);
		});
	};
	forwardShutdown = (reason) => requestShutdown(reason);
	process.on("SIGINT", () => requestShutdown("SIGINT"));
	process.on("SIGTERM", () => requestShutdown("SIGTERM"));
	apply(context.ctx);
	let pets = [];
	let merged = {};
	let configSource = paths.userFile;
	try {
		merged = readAllConfig(paths);
		pets = flattenPetList(merged);
		if (!existsSync(paths.userFile)) configSource = `${paths.userFile} (не существует → Использовать в пакете значение по умолчанию)`;
	} catch (error) {
		logger.warn(`Не удалось прочитать конфигурацию. 3 (Служба работает в обычном режиме, Соответствующая конечная точка явно сообщит об ошибке): ${error instanceof Error ? error.message : String(error)}`);
	}
	/** Линия баланса 2: Явно указанные поставщики услуг имеют приоритет., В противном случае укажите, за кем следить.  */
	const describeBalance = (configured, chat) => {
		if (configured) return `Используйте назначенного поставщика услуг. ${serviceLabel(configured)}, Установить точку страницы«Проверить баланс»Получить номер`;
		if (chat === "custom") return "Для поставщиков индивидуальных услуг отсутствует интерфейс баланса.; Если вы хотите проверить баланс, измените поставщика услуг на DeepSeek Официальный / opencode Go / commandcode";
		return `Следуйте за поставщиком услуг ${serviceLabel(chat)}, Установить точку страницы«Проверить баланс»Получить номер`;
	};
	const configuredBalance = typeof merged.main?.balanceProvider === "string" ? merged.main.balanceProvider.trim() : "";
	const desktopVisible = pets.filter(isDesktopVisible);
	for (const line of [
		"",
		"===== dsh-pet Автономный режим (Не требуется DSH)=====",
		`  плагин        dsh-pet@${packageVersion(packageRoot)}  ${packageRoot}`,
		`  маршрутизация        http://127.0.0.1:${server.port}${ROUTE_SEGMENT}/`,
		`  Каталог данных    ${dataRoot}${dataRoot === localDataDir(packageRoot) ? " (Каталог программы)" : " (По умолчанию DSH Оглавление)"}`,
		`  Конфигурация        ${configSource}`,
		`  Питомец        ${describePets(pets)}`,
		desktopVisible.length === 0 ? "  Окно рабочего стола 2    0 Валера 28: display Обязательно 2 desktop или both Появится небольшое прозрачное окно. (Служба все еще работает)" : `  Окно рабочего стола 2    ${desktopVisible.length} Валера 28`,
		ai.isReady() ? "  AI          Этот аппарат API включено; Автоматически следовать переключению страниц настроек" : "  AI          Не настроено и не включено, Не отправлять запрос модели; Щелкните правой кнопкой мыши“Открыть 3 AI Настройки 2”и затем заполните его на этом компьютере",
		"  Баланс        " + describeBalance(configuredBalance, ai.getSettings().service),
		"  Недоступно      Статус работы сеанса / DSH Системное уведомление",
		"  Выход        Ctrl+C, POST /shutdown, или меню на панели задач рабочего стола«Выход»",
		""
	]) logger.info(line);
	if (context.failures.length > 0) logger.warn(`Во время инициализации произошло ${context.failures.length} элемент не выполнен (См. журнал выше.); Маршрут все еще доступен, Соответствующая конечная точка явно сообщит об ошибке`);
}
/** CLI Вход, Возвращает код завершения процесса..  */
async function main() {
	const parsed = parseArgs(process.argv.slice(2));
	if ("error" in parsed) {
		console.error(`dsh-pet-standalone: ${parsed.error}\n`);
		console.error(USAGE);
		return 2;
	}
	const { options } = parsed;
	if (options.help) {
		console.log(USAGE);
		return 0;
	}
	const home = dshHomeDir();
	const localDataRoot = localDataDir(packageRoot);
	if (options.dataLocation) setLocalDataEnabled(localDataRoot, options.dataLocation === "local");
	const dataRoot = resolveStartupDataDir(home, localDataRoot);
	process.env[DATA_DIR_ENV] = dataRoot;
	process.env[LOCAL_DATA_DIR_ENV] = localDataRoot;
	const logger = createStandaloneLogger({ file: join(dataRoot, "logs.txt") });
	setDefaultLogger(logger);
	if (options.check) return runCheck(logger, dataRoot);
	await run(logger, options, dataRoot);
	return 0;
}
main().then((code) => {
	if (code !== 0) process.exit(code);
}).catch((error) => {
	defaultLog("error", `dsh-pet-standalone: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
	process.exit(1);
});

//#endregion