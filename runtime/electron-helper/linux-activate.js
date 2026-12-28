'use strict';
/**
 * Linux: Вывести уже работающее окно браузера на передний план, «Открыть сайт 2»Вызывается после открытия новой вкладки. 
 *
 * openExternal в Windows/macOS выведет браузер на передний план, Linux Нет 7: Wayland Намеренно не предоставляется активация между приложениями.
 * Соглашение 2, X11 Вы должны отправить это сами EWMH `_NET_ACTIVE_WINDOW`. Вот два бэкэнда в зависимости от типа сеанса——Wayland Иди 2 KDE
 * Частное KWin Scripting, Отдых Wayland Рабочий стол сразу отказывается; X11 Иди 2 EWMH, Все 4 WM Общие сведения. 
 * Всегда возвращается в случае неудачи. false: Неоткрытие окна не влияет на то, что вкладка уже открыта, Вызывающему объекту не должно быть разрешено обрабатывать исключения. 
 * @module dsh-pet/runtime/electron-helper/linux-activate
 */
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { encodeGetPropertyRequest, internAtom, openClient } = require('./x11-taskbar.js');

/** KWin Ограничение ожидания сценария: Это в KWin Прочтите скрипт в основной теме., Оставляйте поля при медленной работе.  */
const KWIN_TIMEOUT_MS = 3000;
/** Задержка очистки временных скриптов (ms): KWin в start() Прочитать файл после возврата, Если удалить его на месте, скрипт не загрузится. (Фактическое измерение).  */
const KWIN_CLEANUP_DELAY_MS = 5000;
/** SendEvent Запрос opcode.  */
const SEND_EVENT = 25;
/** ClientMessage Номер типа события.  */
const CLIENT_MESSAGE = 33;
/** Маска события отправлена в корневое окно: SubstructureRedirectMask | SubstructureNotifyMask.  */
const SUBSTRUCTURE_MASK = 0x00180000;
/** `_NET_ACTIVE_WINDOW` Валера source indication: 2 = pager, WM Никакого перехвата фокуса.  */
const SOURCE_PAGER = 2;
/** каждый X11 Исправлена длина заголовка ответа. (Байт).  */
const REPLY_HEADER_BYTES = 32;
/** GetProperty Валера ANY тип: Не ограничивайте атомарный тип возвращаемых данных..  */
const ANY_PROPERTY_TYPE = 0;
/** Свойство списка клиентов в корневом окне (EWMH).  */
const CLIENT_LIST_ATOM = '_NET_CLIENT_LIST';
/** Запрос на активацию окна EWMH Название сообщения.  */
const ACTIVE_WINDOW_ATOM = '_NET_ACTIVE_WINDOW';
/** Процесс, которому принадлежит окно pid имя атрибута (EWMH).  */
const WM_PID_ATOM = '_NET_WM_PID';
/** Исправлено имя скрипта.: Каждый раз выгружать, а затем загружать, KWin Всегда остается только одна копия.  */
const KWIN_PLUGIN_NAME = 'dsh-pet-activate';

/**
 * Основной процесс браузера comm Валера 123. 
 * `/proc/<pid>/comm` большинство 15 Байт, Длинные имена будут сокращены (chromium-browser → chromium-browse), 
 * Поэтому используйте сопоставление префиксов вместо точного набора. 
 */
const BROWSER_COMM_PATTERN = /^(?:firefox|chrome|chromium|brave|microsoft-edge|vivaldi|opera)/;

/**
 * KWin скрипт: Сделать первое окно браузера активным.. 
 * Переменные и функции сохранены ES5 Метод записи: KWin скриптовый движок, чем Node Консерватор, Поддержка функций стрелок и let. 
 */
const KWIN_SCRIPT = `(function () {
  var wins = [];
  try { wins = workspace.windowList(); } catch (error) { wins = []; }
  for (var index = 0; index < wins.length; index += 1) {
    var win = wins[index];
    var name = ((win.resourceClass || '') + ' ' + (win.resourceName || '') + ' ' + (win.desktopFileName || '')).toLowerCase();
    if (/firefox|chrome|chromium|brave|microsoft-edge|vivaldi|opera/.test(name)) {
      workspace.activeWindow = win;
      return;
    }
  }
})();
`;

/** процесс 2 comm Это похоже на основной процесс браузера-.  */
function isBrowserComm(comm) {
  return BROWSER_COMM_PATTERN.test(comm);
}

/** X11 Определение сеанса: Синтезатор установит одну из переменных.  */
function isWaylandSession(env) {
  return env.XDG_SESSION_TYPE === 'wayland' || Boolean(env.WAYLAND_DISPLAY);
}

/** KDE Решение 3: `XDG_CURRENT_DESKTOP` в Plasma Вышеупомянутое `KDE`, Удаленные сеансы полагаются на `KDE_FULL_SESSION`.  */
function isKdeSession(env) {
  return /kde|plasma/i.test(env.XDG_CURRENT_DESKTOP || '') || Boolean(env.KDE_FULL_SESSION);
}

/**
 * Анализ GetProperty в ответе 32 список битов. 
 *
 * Макет: reply(1) / format(1) / sequence(2) / length(4) → Универсальный заголовок; type(4), bytes_after(4), 
 * value_len(4) После этого данные меняются с 32 Старт 3. Список окон WINDOW, pid Да 3 CARDINAL, Тип здесь не проверяется. 
 * @param reply - Полный буфер ответа. 
 * @returns Список значений; Формат не 32 — пустой массив. 
 */
function decodeU32List(reply) {
  if (reply[0] !== 1) throw new Error('X11 GetProperty rejected');
  if (reply[1] !== 32) return [];
  const count = reply.readUInt32LE(16);
  const values = [];
  for (let index = 0; index < count; index += 1) values.push(reply.readUInt32LE(REPLY_HEADER_BYTES + index * 4));
  return values;
}

/** Прочтите один 32 битовый атрибут; Длина ответа зависит от общего заголовка length, Сначала подожди 32 Данные дополнения байтов.  */
function getU32List(client, windowId, propertyAtom) {
  return client
    .request(encodeGetPropertyRequest(windowId, propertyAtom, ANY_PROPERTY_TYPE), (buffered) => {
      if (buffered.length < 8) return REPLY_HEADER_BYTES;
      return REPLY_HEADER_BYTES + buffered.readUInt32LE(4) * 4;
    })
    .then(decodeU32List);
}

/**
 * кодировка `_NET_ACTIVE_WINDOW` ClientMessage. 
 *
 * @param rootId - корневое окно id (Адресат сообщения). 
 * @param windowId - Окно активации Атомы id. 
 * @param activeAtom - `_NET_ACTIVE_WINDOW` Валера 127 id. 
 * @returns 44 Байт SendEvent Запрос. 
 */
function encodeActiveWindowMessage(rootId, windowId, activeAtom) {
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
  event.writeUInt32LE(activeAtom, 8);
  event.writeUInt32LE(SOURCE_PAGER, 12);
  event.writeUInt32LE(0, 16); // timestamp: None, автор WM Обработка в соответствии с текущим временем
  event.writeUInt32LE(0, 20); // Текущее активное окно: Неизвестно, Отдайте это WM Судите сами
  return request;
}

/** Процесс чтения comm; Возвращает пустую строку, когда процесс завершился или у него недостаточно разрешений., Звонивший рассматривается как несоответствующий.  */
async function readProcessComm(pid) {
  try {
    return (await fs.promises.readFile(`/proc/${pid}/comm`, 'utf8')).trim();
  } catch {
    return '';
  }
}

/**
 * X11 Серверная часть: Нажмите `_NET_CLIENT_LIST` Найдите окно браузера и запросите активацию.. 
 *
 * @param display - Форма подобная `:0` Валера X display. 
 * @returns Когда браузер найден и выдается сообщение об активации true. 
 */
async function activateX11(display) {
  const client = await openClient(display);
  try {
    const [clientListAtom, activeAtom, pidAtom] = await Promise.all([
      internAtom(client, CLIENT_LIST_ATOM),
      internAtom(client, ACTIVE_WINDOW_ATOM),
      internAtom(client, WM_PID_ATOM),
    ]);
    const windows = await getU32List(client, client.root, clientListAtom);
    for (const windowId of windows) {
      const pids = await getU32List(client, windowId, pidAtom);
      if (!pids.length) continue;
      const comm = await readProcessComm(pids[0]);
      if (!isBrowserComm(comm)) continue;
      await client.write(encodeActiveWindowMessage(client.root, windowId, activeAtom));
      return true;
    }
    return false;
  } finally {
    client.close();
  }
}

/** Запуск внешней команды; Таймаут или ненулевой выход reject. Параметры передаются в массивах, Нет опыта shell.  */
function execFileAsync(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: timeoutMs, windowsHide: true }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

/**
 * Каждый D-Bus Звонок клиента Scripting Форма параметра метода. 
 * Приоритет gdbus (glib2 Обычно поставляется с), Во-вторых busctl (systemd Система), Наконец-то dbus-send. 
 */
function dbusAttempts(method, args) {
  const signature = method === 'start' ? '' : method === 'unloadScript' ? 's' : 'ss';
  return [
    [
      'gdbus',
      [
        'call',
        '--session',
        '--dest',
        'org.kde.KWin',
        '--object-path',
        '/Scripting',
        '--method',
        `org.kde.kwin.Scripting.${method}`,
        ...args,
      ],
    ],
    [
      'busctl',
      [
        '--user',
        'call',
        'org.kde.KWin',
        '/Scripting',
        'org.kde.kwin.Scripting',
        method,
        ...(signature ? [signature, ...args] : []),
      ],
    ],
    [
      'dbus-send',
      [
        '--session',
        '--dest=org.kde.KWin',
        '--type=method_call',
        '/Scripting',
        `org.kde.kwin.Scripting.${method}`,
        ...args.map((arg) => `string:${arg}`),
      ],
    ],
  ];
}

/** Попробуйте по очереди доступные на этом компьютере D-Bus Клиент; Любой успешный вызов true.  */
async function callKwin(method, args) {
  for (const [command, argv] of dbusAttempts(method, args)) {
    try {
      await execFileAsync(command, argv, KWIN_TIMEOUT_MS);
      return true;
    } catch {
      /* Этот клиент недоступен, или этот вызов не удался: Заменить на следующий */
    }
  }
  return false;
}

/**
 * Wayland/KDE Серверная часть: Напишите одноразовое сообщение KWin скрипт, Отдайте это KWin Активация окна выполнения. 
 *
 * Сначала выгрузите скрипт с таким же именем, а затем загрузите его: KWin сохранит загруженные скрипты, Если вы не удалите его, вы будете получать все больше и больше очков.. 
 * @returns Когда скрипт загружен и успешно запущен, он true. 
 */
async function activateKwin() {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-pet-activate-'));
  const scriptPath = path.join(dir, `${KWIN_PLUGIN_NAME}.js`);
  await fs.promises.writeFile(scriptPath, KWIN_SCRIPT, 'utf8');
  try {
    await callKwin('unloadScript', [KWIN_PLUGIN_NAME]);
    if (!(await callKwin('loadScript', [scriptPath, KWIN_PLUGIN_NAME]))) return false;
    return await callKwin('start', []);
  } finally {
    // KWin в start() Файл сценария фактически читается после возврата.: Если удалить его на месте, он станет нечитаемым. (Фактическое измерение). Оставьте на несколько секунд, прежде чем очистить. 
    const cleanup = setTimeout(() => {
      void fs.promises.rm(dir, { recursive: true, force: true });
    }, KWIN_CLEANUP_DELAY_MS);
    cleanup.unref?.();
  }
}

/**
 * Linux Переместить существующее окно браузера на передний план.. 
 *
 * @param options.platform - Только тестовое внедрение; По умолчанию- `process.platform`. 
 * @param options.env - Только тестовое внедрение; По умолчанию- `process.env`. 
 * @param options.display - X display; По умолчанию- `DISPLAY`. 
 * @returns Когда действие активации успешно выполнено, оно true; Нет 2 Linux, Нет 2 KDE Валера Wayland, X11 Браузер не найден или произошел какой-либо сбой. false. 
 */
async function activateLinuxBrowser(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'linux') return false;
  const env = options.env || process.env;
  const display = options.display !== undefined ? options.display : env.DISPLAY || '';
  try {
    if (isWaylandSession(env)) {
      // Wayland Нет протокола активации между приложениями: Только KDE Валера KWin может сделать это за нас, Остальные рабочие столы будут удалены напрямую.
      return isKdeSession(env) ? await activateKwin() : false;
    }
    if (!display) return false;
    return await activateX11(display);
  } catch {
    // Невозможно подключиться X/KWin, Невозможно записать временный файл.: Духе«Тег открыт»Не актуально 2, Тихий переход на более раннюю версию
    return false;
  }
}

module.exports = {
  activateLinuxBrowser,
  decodeU32List,
  encodeActiveWindowMessage,
  isBrowserComm,
  isKdeSession,
  isWaylandSession,
};
