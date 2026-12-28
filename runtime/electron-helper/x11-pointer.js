'use strict';
/**
 * Linux Выделенный: X11 Запрос положения указателя (чистый Node, Нет встроенного модуля, Не полагается на внешние команды). 
 * Окно проникновения не может получать события мыши, И Linux/X11 вкл. screen.getCursorScreenPoint() возвращает 2 Chromium Последний кэшированный
 * Позиция события мыши——Зависание после создания окна, Опрос со старыми координатами, С домашними животными нельзя взаимодействовать.. Идите прямо сюда X11 Соглашение 2: 
 * Подтверждение соединения (Xauthority Валера MIT-MAGIC-COOKIE-1)и QueryPointer, При неудаче get() Возврат null Резервный вариант вызывающего абонента 2
 * родной API. QueryPointer Возвращает физические пиксели., Масштабирование отсутствует. 1 делится на вызывающего абонента scaleFactor. 
 * @module dsh-pet/runtime/electron-helper/x11-pointer
 */
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** X11 Ядро и SHAPE Расширенные константы запроса */
const QUERY_POINTER = 38;
const QUERY_EXTENSION = 98;
const SHAPE_RECTANGLES = 1;
const SHAPE_SET = 0;
const SHAPE_INPUT = 2;
/** X11 Исправлен ответ/Длина пакета ошибки (32 Байт) */
const REPLY_BYTES = 32;

/**
 * Максимальный таймаут для трех ожиданий (миллисекунды). X Сервер находится на этом компьютере, Обычно на уровне миллисекунд; Зависание может быть вызвано только X Сторона не работает или зависла розетка. 
 * Тайм-аут требует сброса всего соединения и повторной попытки.: осталось на полуживом соединении, inFlight всегда будет правдой, Питомец постоянно припаркован по старым координатам.. 
 */
const CONNECT_TIMEOUT_MS = 500;
const HANDSHAKE_TIMEOUT_MS = 1000;
const QUERY_TIMEOUT_MS = 500;

/** Строительство X11 QueryExtension Запрос сообщения (opcode 98, Нажмите 4 Выравнивание байтов).  */
function buildQueryExtensionReq(name) {
  const body = Buffer.from(name, 'latin1');
  const pad = (4 - (body.length % 4)) % 4;
  const req = Buffer.alloc(8 + body.length + pad);
  req[0] = QUERY_EXTENSION;
  req.writeUInt16LE(req.length / 4, 2);
  req.writeUInt16LE(body.length, 4);
  body.copy(req, 8);
  return req;
}

/** Строительство XShape ShapeRectangles Запрос сообщения (напиши ShapeInput=2, Координаты привязаны к 16 битовое целое число).  */
function buildShapeInputReq(shapeMajor, xid, rects) {
  const list = Array.isArray(rects) ? rects : [];
  const req = Buffer.alloc(16 + list.length * 8);
  req[0] = shapeMajor;
  req[1] = SHAPE_RECTANGLES;
  req.writeUInt16LE(4 + list.length * 2, 2);
  req[4] = SHAPE_SET;
  req[5] = SHAPE_INPUT;
  req.writeUInt32LE(xid >>> 0, 8);
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    const off = 16 + i * 8;
    req.writeInt16LE(Math.max(-32768, Math.min(32767, Math.trunc(r.x))), off);
    req.writeInt16LE(Math.max(-32768, Math.min(32767, Math.trunc(r.y))), off + 2);
    req.writeUInt16LE(Math.max(0, Math.min(65535, Math.trunc(r.width))), off + 4);
    req.writeUInt16LE(Math.max(0, Math.min(65535, Math.trunc(r.height))), off + 6);
  }
  return req;
}

/** Откуда Xauthority Получите копию display Валера MIT-MAGIC-COOKIE-1; Если нет, верните null (Анонимное соединение) */
function readCookie(display) {
  const file = process.env.XAUTHORITY || path.join(os.homedir(), '.Xauthority');
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return null;
  }
  const m = /^(?:[^:]*):(\d+)(?:\.\d+)?$/.exec(display || '');
  const wantNum = m ? m[1] : null;
  let off = 0;
  let fallback = null;
  while (off + 2 <= buf.length) {
    try {
      const family = buf.readUInt16BE(off);
      off += 2;
      const readField = () => {
        const len = buf.readUInt16BE(off);
        off += 2;
        const value = buf.subarray(off, off + len);
        off += len;
        return value;
      };
      const addr = readField();
      const num = readField().toString('latin1');
      const name = readField().toString('latin1');
      const data = readField();
      if (name !== 'MIT-MAGIC-COOKIE-1') continue;
      const entry = { family, addr, num, name, data };
      if (wantNum !== null && num === wantNum) return entry;
      if (fallback === null) fallback = entry;
    } catch {
      break;
    }
  }
  return fallback;
}

/** Подключиться X11 сокет: Приоритет пути к файловой системе, Во-вторых Linux Абстрактное пространство имен (/tmp все еще доступен после переназначения) */
function connect(display) {
  const num = (/^(?:[^:]*):(\d+)/.exec(display) || [])[1] || '0';
  const paths = [`/tmp/.X11-unix/X${num}`, `\u0000/tmp/.X11-unix/X${num}`];
  return new Promise((resolve, reject) => {
    let index = 0;
    const attempt = () => {
      if (index >= paths.length) {
        reject(new Error('cannot connect to display ' + display));
        return;
      }
      const socket = net.connect(paths[index++]);
      const fail = (error) => {
        socket.destroy();
        if (index < paths.length) attempt();
        else reject(error);
      };
      // Устанавливать тайм-аут только на этапе подключения: необходимо установить после подключения 0, В противном случае неактивные соединения опроса будут исключены из-за тайм-аута.
      socket.setTimeout(CONNECT_TIMEOUT_MS);
      socket.once('timeout', () => fail(new Error('X11 connect timeout')));
      socket.once('connect', () => {
        socket.setTimeout(0);
        socket.off('error', fail);
        resolve(socket);
      });
      socket.once('error', fail);
    };
    attempt();
  });
}

/** в setup Найдите корневое окно первого экрана в теле ответа.. смещение 0/16 Попробуйте оба: Множество отдельных серверов 16 префикс байта */
function parseRoot(body) {
  const pad = (n) => (4 - (n % 4)) % 4;
  for (const start of [0, 16]) {
    if (body.length < start + 16) continue;
    const vendorLen = body.readUInt16LE(start);
    if (vendorLen < 1 || vendorLen > 255) continue;
    const vendor = body.subarray(start + 16, start + 16 + vendorLen).toString('latin1');
    if (!/^[\x20-\x7e]+$/.test(vendor)) continue;
    const numScreens = body[start + 4];
    const numFormats = body[start + 5];
    if (numScreens < 1 || numFormats > 32) continue;
    const screenOff = start + 16 + vendorLen + pad(vendorLen) + numFormats * 8;
    if (screenOff + 4 > body.length) continue;
    const root = body.readUInt32LE(screenOff);
    if (root !== 0) return root;
  }
  throw new Error('cannot locate root window in X11 setup reply');
}

/** X11 Подтверждение соединения; Возвращение успешно. { socket, root } */
function handshake(display) {
  return connect(display).then(
    (socket) =>
      new Promise((resolve, reject) => {
        const cookie = readCookie(display);
        const name = cookie ? Buffer.from(cookie.name, 'latin1') : Buffer.alloc(0);
        const data = cookie ? cookie.data : Buffer.alloc(0);
        const pad = (n) => (4 - (n % 4)) % 4;
        const head = Buffer.alloc(12);
        head.write('l', 0, 'latin1');
        head.writeUInt16LE(11, 2);
        head.writeUInt16LE(0, 4);
        head.writeUInt16LE(name.length, 6);
        head.writeUInt16LE(data.length, 8);
        const setup = Buffer.concat([head, name, Buffer.alloc(pad(name.length)), data, Buffer.alloc(pad(data.length))]);

        let buffer = Buffer.alloc(0);
        const onData = (chunk) => {
          buffer = Buffer.concat([buffer, chunk]);
          if (buffer.length < 8) return;
          if (buffer[0] !== 1) {
            cleanup();
            socket.destroy();
            reject(new Error('X11 setup failed, status=' + buffer[0]));
            return;
          }
          const total = 8 + buffer.readUInt16LE(6) * 4;
          if (buffer.length < total) return;
          cleanup();
          try {
            resolve({ socket, root: parseRoot(buffer.subarray(8)) });
          } catch (error) {
            socket.destroy();
            reject(error);
          }
        };
        const onError = (error) => {
          cleanup();
          socket.destroy();
          reject(error);
        };
        // Также ожидается рукопожатие: X Не оглядывайся назад setup не может разрешить ensure() Висит навсегда
        const timeout = setTimeout(() => {
          cleanup();
          socket.destroy();
          reject(new Error('X11 handshake timeout'));
        }, HANDSHAKE_TIMEOUT_MS);
        timeout.unref?.();
        const cleanup = () => {
          clearTimeout(timeout);
          socket.off('data', onData);
          socket.off('error', onError);
        };
        socket.on('data', onData);
        socket.on('error', onError);
        socket.write(setup);
      }),
  );
}

/** Запрос один раз после рукопожатия SHAPE Расширенный основной код операции (0 указывает, что сервер не поддерживает).  */
function queryShapeMajor(s) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const done = (fn) => (clearTimeout(timeout), s.off('data', onData), s.off('error', onError), fn());
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < REPLY_BYTES) return;
      done(() => resolve({ major: buf[0] === 1 && buf[8] === 1 ? buf[9] : 0, rest: buf.subarray(REPLY_BYTES) }));
    };
    const onError = (err) => done(() => (s.destroy(), reject(err)));
    const timeout = setTimeout(() => onError(new Error('X11 SHAPE query timeout')), HANDSHAKE_TIMEOUT_MS);
    timeout.unref?.();
    s.on('data', onData);
    s.on('error', onError);
    s.write(buildQueryExtensionReq('SHAPE'));
  });
}

/**
 * Создание поставщика указателей опроса (Одновременно осуществляет одно и то же соединение XShape Обрезка входных данных). 
 *
 * @param options.intervalMs - Интервал запроса (По умолчанию 60ms). 
 * @param options.display - X display (По умолчанию- 2 DISPLAY). 
 * @returns get/start/stop/probe и setInputShape. 
 */
function createLinuxPointer(options = {}) {
  const intervalMs = options.intervalMs ?? 60;
  const display = options.display || process.env.DISPLAY || ':0';
  const desiredShapes = new Map();
  let socket = null;
  let root = 0;
  let shapeMajor = null;
  let ensuring = null;
  let pending = null; // Текущий Тело ответа QueryPointer ответил resolver
  let buffer = Buffer.alloc(0);
  let last = null;
  let timer = null;
  let inFlight = false;
  let stopped = false;

  function reset() {
    if (socket) {
      socket.removeAllListeners();
      socket.destroy();
    }
    socket = null;
    root = 0;
    shapeMajor = null;
    ensuring = null;
    buffer = Buffer.alloc(0);
    if (pending) {
      pending.reject(new Error('connection reset'));
      pending = null;
    }
  }

  function ensure() {
    if (socket) return Promise.resolve();
    if (ensuring) return ensuring;
    // Процесс выживает благодаря Electron Валера 143/Решение о поддоне: Рукопожатие выполнено немедленно. unref, Запретить соединениям опроса закреплять цикл тестовых событий
    const ready = handshake(display).then(
      ({ socket: s, root: r }) => (s.unref?.(), queryShapeMajor(s).then((e) => ({ s, r, ...e }))),
    );
    ensuring = ready
      .then(({ s, r, major, rest }) => {
        if (stopped) return (s.destroy(), Promise.reject(new Error('stopped')));
        socket = s;
        root = r;
        shapeMajor = major;
        buffer = rest;
        s.on('data', (chunk) => {
          buffer = Buffer.concat([buffer, chunk]);
          while (buffer.length >= REPLY_BYTES) {
            // В одну сторону ShapeRectangles Если окно уничтожено, выполнить асинхронный возврат Error пакет, Непосредственно отказаться от предотвращения смещения
            if (buffer[0] !== 1) {
              buffer = buffer.subarray(REPLY_BYTES);
              continue;
            }
            if (!pending) break;
            const reply = buffer.subarray(0, REPLY_BYTES);
            buffer = buffer.subarray(REPLY_BYTES);
            const resolve = pending.resolve;
            pending = null;
            resolve({ x: reply.readInt16LE(16), y: reply.readInt16LE(18) });
          }
        });
        s.on('error', reset);
        s.on('close', reset);
        if (shapeMajor > 0) {
          for (const [xid, rects] of desiredShapes) s.write(buildShapeInputReq(shapeMajor, xid, rects));
        }
      })
      .finally(() => {
        ensuring = null;
      });
    return ensuring;
  }

  function query() {
    return ensure().then(
      () =>
        new Promise((resolve, reject) => {
          // Ответ может так и не прийти (X Сторона застряла): Ошибка по истечении времени ожидания., Звонивший reset Отключите все соединение. 
          // Ответы с опозданием будут оставлены в buffer рассматривается как собственный результат в следующем запросе, Можно очистить только повторным подключением. 
          const timer = setTimeout(() => {
            pending = null;
            reject(new Error('X11 QueryPointer timeout'));
          }, QUERY_TIMEOUT_MS);
          timer.unref?.();
          pending = {
            resolve: (point) => {
              clearTimeout(timer);
              resolve(point);
            },
            reject: (error) => {
              clearTimeout(timer);
              reject(error);
            },
          };
          const req = Buffer.alloc(8);
          req[0] = QUERY_POINTER;
          req.writeUInt16LE(2, 2);
          req.writeUInt32LE(root, 4);
          socket.write(req);
        }),
    );
  }

  function tick() {
    if (inFlight || stopped) return;
    inFlight = true;
    query()
      .then((point) => {
        if (point) last = point;
      })
      .catch(() => {
        reset();
      })
      .finally(() => {
        inFlight = false;
      });
  }

  return {
    get: () => last,
    start() {
      if (timer !== null || stopped) return;
      tick();
      timer = setInterval(tick, intervalMs);
      timer.unref?.();
    },
    stop() {
      stopped = true;
      desiredShapes.clear();
      if (timer !== null) clearInterval(timer);
      timer = null;
      reset();
    },
    setInputShape(xid, rects) {
      if (stopped || !(xid > 0)) return Promise.resolve(false);
      desiredShapes.set(xid, rects);
      if (socket && shapeMajor !== null) {
        if (shapeMajor > 0) socket.write(buildShapeInputReq(shapeMajor, xid, rects));
        return Promise.resolve(shapeMajor > 0);
      }
      return ensure()
        .then(() => Boolean(socket && shapeMajor > 0))
        .catch(() => false);
    },
    /** Одиночный запрос (Самопроверка/Для тестирования) */
    probe: () =>
      handshake(display).then(
        ({ socket: s, root: r }) =>
          new Promise((resolve, reject) => {
            let buffer = Buffer.alloc(0);
            const timer = setTimeout(() => {
              s.destroy();
              reject(new Error('X11 QueryPointer timeout'));
            }, QUERY_TIMEOUT_MS);
            timer.unref?.();
            const onData = (chunk) => {
              buffer = Buffer.concat([buffer, chunk]);
              if (buffer.length < REPLY_BYTES) return;
              clearTimeout(timer);
              s.off('data', onData);
              s.destroy();
              resolve({ x: buffer.readInt16LE(16), y: buffer.readInt16LE(18) });
            };
            s.on('data', onData);
            s.on('error', (error) => {
              clearTimeout(timer);
              s.destroy();
              reject(error);
            });
            const req = Buffer.alloc(8);
            req[0] = QUERY_POINTER;
            req.writeUInt16LE(2, 2);
            req.writeUInt32LE(r, 4);
            s.write(req);
          }),
      ),
  };
}

// handshake Предоставить x11-taskbar.js Повторное использование одной и той же реализации соединения и аутентификации. (Не копируйте вторую копию)
module.exports = { createLinuxPointer, handshake, parseRoot, buildQueryExtensionReq, buildShapeInputReq };

if (require.main === module) {
  createLinuxPointer()
    .probe()
    .then(
      (point) => console.log(JSON.stringify(point)),
      () => process.exit(1),
    );
}
