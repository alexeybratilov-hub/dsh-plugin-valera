'use strict';
/**
 * Linux/X11: Удалить окно шахматного питомца с панели задач оконного менеджера. (KWin Фактическое измерение распознает только сопоставленные EWMH Сообщение). 
 *
 * Electron Валера skipTaskbar Только в Windows/macOS вступает в силу, Linux Вы должны идти самостоятельно X11 Соглашение 2. Два шага обязательны.: 
 * Изменение перед сопоставлением `_NET_WM_STATE` Свойства (Исходное состояние), Отправка в корневое окно после сопоставления `_NET_WM_STATE` ClientMessage (ADD)——
 * Если вы измените только атрибуты KWin перезапишет его в соответствии с его внутренним состоянием. (Фактическое измерение), Значок на панели задач остался прежним. В случае сбоя версия будет автоматически понижена.: Не могу удалить значок
 * Не стоит препятствовать открытию окна настольного питомца.. Мультиплексирование соединений и аутентификации x11-pointer.js, Не вводите собственные модули и внешние команды. 
 * @module dsh-pet/runtime/electron-helper/x11-taskbar
 */
const { handshake } = require('./x11-pointer.js');

/** InternAtom Запрос opcode.  */
const INTERN_ATOM = 16;
/** ChangeProperty Запрос opcode.  */
const CHANGE_PROPERTY = 18;
/** GetProperty Запрос opcode.  */
const GET_PROPERTY = 20;
/** SendEvent Запрос opcode.  */
const SEND_EVENT = 25;
/** ATOM Номер типа свойства.  */
const ATOM_TYPE = 4;
/** ChangeProperty Валера PropModeReplace.  */
const PROPERTY_REPLACE = 0;
/** _NET_WM_STATE Валера ADD Действие (EWMH 0 = remove, 1 = add, 2 = toggle).  */
const STATE_ADD = 1;
/** ClientMessage Валера source indication: 1 = Общее приложение (0 legacy, 2 pager).  */
const SOURCE_NORMAL = 1;
/** ClientMessage Номер типа события.  */
const CLIENT_MESSAGE = 33;
/** Маска события отправлена в корневое окно: SubstructureRedirectMask | SubstructureNotifyMask.  */
const SUBSTRUCTURE_MASK = 0x00180000;
/** каждый X11 Исправлена длина заголовка ответа. (Байт).  */
const REPLY_HEADER_BYTES = 32;
/** Верхний предел ожидания ответа на одиночный запрос; X Сервер находится на этом компьютере, Нормальный уровень миллисекунд.  */
const REQUEST_TIMEOUT_MS = 1000;

/** Имя атрибута состояния окна (EWMH).  */
const STATE_ATOM_NAME = '_NET_WM_STATE';
/** «Не заходить на панель задач»Атомное имя состояния.  */
const SKIP_TASKBAR_ATOM_NAME = '_NET_WM_STATE_SKIP_TASKBAR';

/** 4 Длина после выравнивания байтов.  */
function paddedLength(bytes) {
  return (bytes + 3) & ~3;
}

/** кодировка InternAtom: Создавать только атомы, Не проверять существующие (only_if_exists = 0).  */
function encodeInternAtomRequest(name) {
  const nameBytes = Buffer.from(name, 'latin1');
  const request = Buffer.alloc(8 + paddedLength(nameBytes.length));
  request[0] = INTERN_ATOM;
  request[1] = 0;
  request.writeUInt16LE(request.length / 4, 2);
  request.writeUInt16LE(nameBytes.length, 4);
  nameBytes.copy(request, 8);
  return request;
}

/** кодировка GetProperty: Читать 32 список битов, Длина передается серверу для заполнения в соответствии с оставшимся пространством..  */
function encodeGetPropertyRequest(windowId, propertyAtom, type = ATOM_TYPE) {
  const request = Buffer.alloc(24);
  request[0] = GET_PROPERTY;
  request[1] = 0;
  request.writeUInt16LE(6, 2);
  request.writeUInt32LE(windowId, 4);
  request.writeUInt32LE(propertyAtom, 8);
  request.writeUInt32LE(type, 12);
  request.writeUInt32LE(0, 16);
  request.writeUInt32LE(0xffff, 20);
  return request;
}

/** кодировка ChangeProperty: Заменить всю таблицу списком атомов. (Вызывающая сторона несет ответственность за слияние старого значения в первую очередь.).  */
function encodeChangePropertyRequest(windowId, propertyAtom, atoms) {
  const dataBytes = atoms.length * 4;
  const request = Buffer.alloc(24 + paddedLength(dataBytes));
  request[0] = CHANGE_PROPERTY;
  request[1] = PROPERTY_REPLACE;
  request.writeUInt16LE(6 + paddedLength(dataBytes) / 4, 2);
  request.writeUInt32LE(windowId, 4);
  request.writeUInt32LE(propertyAtom, 8);
  request.writeUInt32LE(ATOM_TYPE, 12);
  request.writeUInt32LE(32, 16);
  request.writeUInt32LE(atoms.length, 20);
  atoms.forEach((atom, index) => request.writeUInt32LE(atom, 24 + index * 4));
  return request;
}

/** кодировка _NET_WM_STATE ClientMessage (ADD SKIP_TASKBAR), Отправлено в корневое окно пользователем WM Обработка.  */
function encodeSkipTaskbarClientMessage(rootId, windowId, stateAtom, skipAtom) {
  const request = Buffer.alloc(44);
  request[0] = SEND_EVENT;
  request[1] = 0;
  request.writeUInt16LE(11, 2);
  request.writeUInt32LE(rootId, 4);
  request.writeUInt32LE(SUBSTRUCTURE_MASK, 8);
  const event = request.subarray(12);
  event[0] = CLIENT_MESSAGE;
  event[1] = 32;
  event.writeUInt32LE(windowId, 4);
  event.writeUInt32LE(stateAtom, 8);
  event.writeUInt32LE(STATE_ADD, 12);
  event.writeUInt32LE(skipAtom, 16);
  event.writeUInt32LE(0, 20);
  event.writeUInt32LE(SOURCE_NORMAL, 24);
  event.writeUInt32LE(0, 28);
  return request;
}

/**
 * Валера 39 SKIP_TASKBAR Слияние с существующим списком статусов. 
 *
 * @param atoms - Существующий 3 _NET_WM_STATE атом id список. 
 * @param skipAtom - SKIP_TASKBAR Валера 127 id. 
 * @returns Сохранить первоначальный порядок, Добавить новый список после дедупликации; Не добавлять повторно, если оно уже существует. 
 */
function mergeSkipAtom(atoms, skipAtom) {
  return atoms.includes(skipAtom) ? atoms.slice() : [...atoms, skipAtom];
}

/** Открыть канал для последовательной отправки и получения ответов. X11 Подключиться.  */
function openClient(display) {
  return handshake(display).then(({ socket, root }) => {
    let buffered = Buffer.alloc(0);
    const waiters = [];
    let closed = false;

    /** Соединение недействительно: Все официанты провалились вместе, Никогда не оставляйте абонента постоянно висящим.  */
    const fail = (error) => {
      if (closed) return;
      closed = true;
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      socket.destroy();
    };

    /** Обрезать ответ в соответствии с длиной, заявленной первым официантом; Если длина зависит от заголовка ответа, need() Второе решение.  */
    const pump = () => {
      while (waiters.length > 0) {
        const waiter = waiters[0];
        const need = waiter.need(buffered);
        if (need === null || buffered.length < need) return;
        const reply = buffered.subarray(0, need);
        buffered = buffered.subarray(need);
        waiters.shift();
        clearTimeout(waiter.timer);
        waiter.resolve(reply);
      }
    };

    socket.on('data', (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      pump();
    });
    socket.on('error', fail);

    return {
      root,
      /** Отправьте запрос с ответом; need() задается вызывающей стороной для каждого протокола.  */
      request(requestBytes, need) {
        return new Promise((resolve, reject) => {
          if (closed) {
            reject(new Error('X11 connection closed'));
            return;
          }
          const waiter = { need, resolve, reject, timer: null };
          waiter.timer = setTimeout(() => {
            fail(new Error('X11 request timeout'));
          }, REQUEST_TIMEOUT_MS);
          waiter.timer.unref?.();
          waiters.push(waiter);
          socket.write(requestBytes);
        });
      },
      /** Отправить запрос без ответа; Готово 3 (Введите буфер ядра)возвращает.  */
      write(requestBytes) {
        return new Promise((resolve, reject) => {
          if (closed) {
            reject(new Error('X11 connection closed'));
            return;
          }
          socket.write(requestBytes, (error) => (error ? reject(error) : resolve()));
        });
      },
      close() {
        if (closed) return;
        closed = true;
        socket.destroy();
      },
    };
  });
}

/** InternAtom ответ 4: атом id по смещению 8.  */
function internAtom(client, name) {
  return client
    .request(encodeInternAtomRequest(name), () => REPLY_HEADER_BYTES)
    .then((reply) => {
      if (reply[0] !== 1) throw new Error('X11 InternAtom rejected');
      return reply.readUInt32LE(8);
    });
}

/**
 * Анализ GetProperty Список атомов в ответе. 
 *
 * Макет ответа: reply(1) / format(1) / sequence(2) / length(4) → Универсальный заголовок; за которым следует
 * type(4), bytes_after(4), value_len(4), Данные из 32 Старт 3. Валера 39 type как смещение 4 всегда будет читаться как пустой список.. 
 * @param reply - Полный буфер ответа. 
 * @returns ATOM список; Это пустой массив, если атрибут не существует или его тип не соответствует.. 
 */
function decodePropertyAtoms(reply) {
  if (reply[0] !== 1) throw new Error('X11 GetProperty rejected');
  if (reply[1] !== 32 || reply.readUInt32LE(8) !== ATOM_TYPE) return [];
  const count = reply.readUInt32LE(16);
  const atoms = [];
  for (let index = 0; index < count; index += 1) atoms.push(reply.readUInt32LE(REPLY_HEADER_BYTES + index * 4));
  return atoms;
}

/** GetProperty ответ 4: Сначала подожди 32 Байт заголовка, Затем нажмите в общем заголовке length и другие данные.  */
function getPropertyAtoms(client, windowId, propertyAtom) {
  return client
    .request(encodeGetPropertyRequest(windowId, propertyAtom), (buffered) => {
      if (buffered.length < 8) return REPLY_HEADER_BYTES;
      return REPLY_HEADER_BYTES + buffered.readUInt32LE(4) * 4;
    })
    .then(decodePropertyAtoms);
}

/**
 * Пусть один X11 Окно не выходит на панель задач. 
 *
 * @param options.xid - в собственном дескрипторе окна X11 XID. 
 * @param options.display - X display; По умолчанию- `DISPLAY`, Если нет, ничего не делайте. 
 * @returns Когда выполняются оба шага, true; Нет 6 DISPLAY, XID Недопустимо или если какой-либо шаг не выполнен false (Ошибок не возникло). 
 */
async function applySkipTaskbar(options = {}) {
  const windowId = Number(options.xid);
  if (!Number.isInteger(windowId) || windowId <= 0) return false;
  const display = options.display !== undefined ? options.display : process.env.DISPLAY || ':0';
  if (!display) return false;

  let client = null;
  try {
    client = await openClient(display);
    const stateAtom = await internAtom(client, STATE_ATOM_NAME);
    const skipAtom = await internAtom(client, SKIP_TASKBAR_ATOM_NAME);
    const existing = await getPropertyAtoms(client, windowId, stateAtom);
    await client.write(encodeChangePropertyRequest(windowId, stateAtom, mergeSkipAtom(existing, skipAtom)));
    await client.write(encodeSkipTaskbarClientMessage(client.root, windowId, stateAtom, skipAtom));
    return true;
  } catch {
    return false;
  } finally {
    client?.close();
  }
}

module.exports = {
  applySkipTaskbar,
  decodePropertyAtoms,
  encodeChangePropertyRequest,
  encodeGetPropertyRequest,
  encodeInternAtomRequest,
  encodeSkipTaskbarClientMessage,
  internAtom,
  mergeSkipAtom,
  openClient,
};
