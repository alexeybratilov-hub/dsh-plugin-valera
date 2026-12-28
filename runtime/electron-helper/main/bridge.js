'use strict';
/**
 * Единственный канал с хостом Режим: bridge записывает запросы на стороне рендеринга при обходе протокола stdout, Откройте другой локальный порт для получения ответа хоста; 
 * Нет 2 bridge (Руководство start-desktop / Автономное приложение)Возврат 3 HTTP Прямое соединение. 
 *
 * Адрес обратного вызова и таблица ожидающих ответов принадлежат исключительно этому модулю., Звонящий только спрашивает callbackUrl(), Только отправлять hostRequest(). 
 * @module dsh-pet/runtime/electron-helper/main/bridge
 */

const fsPromises = require('node:fs/promises');
const { timingSafeEqual } = require('node:crypto');
const { parseRange } = require('../range.js');

/** Сначала вернитесь 200 Выйдите еще раз: Дайте время, чтобы соединение завершилось, Запретить хосту«Процесс завершается первым»рассматривается как ECONNRESET.  */
const QUIT_FLUSH_DELAY_MS = 20;

/** Сравнение фиксированной длины: Избегайте утечки префиксов токенов при раннем возврате символов. (Сделайте то же самое для локальной обратной связи.).  */
function tokenMatches(header, expected) {
  if (!expected) return false;
  const got = Buffer.from(String(header ?? ''), 'utf8');
  const want = Buffer.from(expected, 'utf8');
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * Сделано bridge канал. 
 *
 * @param deps.isBridge - Использует ли хост bridge режим поднятия Хост в режиме. 
 * @param deps.prefix - Префикс строки протокола (с хостом helper-process Валера prefix последовательный). 
 * @param deps.origin - Нет 2 bridge Валера 129 HTTP источник. 
 * @param deps.token - Учетные данные для доступа к автономным приложениям (Вводятся только заголовки запроса). 
 * @param deps.callbackToken - Токен выхода, внедренный хостом: Запрашивать только заголовки с одинаковым значением /quit Только принимаются. 
 * @param deps.onQuit - Получено легально /quit После настройки (main.js Биография app.quit, Иди 2 before-quit Уничтожить поддон). 
 */
function createBridge({ isBridge, prefix, origin, token, callbackToken, onQuit }) {
  let bridgeSeq = 0;
  /** id -> {resolve, reject}: Запрос соответствует обратному ответу от хоста */
  const bridgePending = new Map();
  let bridgeCallbackUrl = '';

  /** Запрос средства рендеринга → Хост 4 (Строка запроса с обратным вызовом URL); Возврат ответа хоста ({status, contentType?, body?, file?}), Ошибка тайм-аута */
  function bridgeRequest(method, url, body) {
    return new Promise((resolve, reject) => {
      const id = ++bridgeSeq;
      bridgePending.set(id, { resolve, reject });
      process.stdout.write(prefix + JSON.stringify({ id, method, url, body, cb: bridgeCallbackUrl }) + '\n');
      // Если хост долго не отвечает (Процесс завершается/Ожидается действие со стороны хоста)Не зависать на неопределенный срок: 45s Скажи правду (LLM генерирует самый длинный 30-60s)
      setTimeout(() => {
        const p = bridgePending.get(id);
        if (!p) return;
        bridgePending.delete(id);
        p.reject(new Error('bridge request timeout'));
      }, 45000).unref?.();
    });
  }

  /** Ответ на обратный вызов хоста ({id, status, ...})отправляется на соответствующий запрос */
  function bridgeResolve(resp) {
    const p = resp && bridgePending.get(resp.id);
    if (!p) return;
    bridgePending.delete(resp.id);
    p.resolve(resp);
  }

  /** Локальный сервер обратного вызова: Хост отвечает POST Иди сюда 2 (127.0.0.1 Случайный порт, обход stdin/DSH Ворота) */
  function startBridgeCallback() {
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      // Хост, пожалуйста, выйдите: Иди 2 app.quit() вместо того, чтобы быть TerminateProcess Жесткое убийство, before-quit чтобы иметь возможность уничтожить значок в трее
      //  (Иначе Windows Область уведомлений останется«Он исчезает при наведении на него курсора мыши. Призрак»значок призрака, Перезапустите несколько раз, чтобы получить больше). 
      // Токены не совпадают 403: Любой процесс на этом компьютере может подключаться 127.0.0.1, Не позволяйте им случайно выключать настольных питомцев. 
      if (req.method === 'POST' && req.url === '/quit') {
        if (!tokenMatches(req.headers['x-dsh-pet-helper-token'], callbackToken)) {
          res.writeHead(403, { 'content-type': 'text/plain' });
          res.end('dsh-pet: forbidden');
          return;
        }
        // Сначала вернитесь 200 Назад снова: Хост ожидает этот код состояния, Сначала смерть процесса заставит его увидеть ECONNRESET
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('ok');
        // Звонок после принятия: Эта строка«Пожалуйста, отойдите- Единственное свидетельство»Валера 130; 403 Никакого боя, Избегайте неправильной настройки пролистывания экрана.
        console.error('[dsh-pet-desktop-helper] quit requested, exiting');
        if (typeof onQuit === 'function') setTimeout(() => onQuit(), QUIT_FLUSH_DELAY_MS);
        return;
      }
      if (req.method !== 'POST' || req.url !== '/respond') {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('dsh-pet: not found');
        return;
      }
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        try {
          bridgeResolve(JSON.parse(raw));
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end('ok');
        } catch {
          res.writeHead(400, { 'content-type': 'text/plain' });
          res.end('dsh-pet: bad payload');
        }
      });
      req.on('error', () => {
        res.writeHead(400, { 'content-type': 'text/plain' });
        res.end('dsh-pet: bad payload');
      });
    });
    server.on('error', (e) => {
      console.error('[dsh-pet-desktop-helper] bridge callback server error:', String(e && e.message ? e.message : e));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      bridgeCallbackUrl = 'http://127.0.0.1:' + (addr && typeof addr === 'object' ? addr.port : 0) + '/respond';
      console.error('[dsh-pet-desktop-helper] bridge callback: ' + bridgeCallbackUrl);
    });
    return server;
  }

  /** Обработка запроса на стороне рендеринга: Закрепить строку запроса хоста → Ожидание ответа 2 → Сборка 2 Response (Диск для чтения материалов) */
  async function handleBridgeRequest(request) {
    const url = new URL(request.url); // dsh-pet-bridge://dsh-pet/dsh-pet-7340/...
    const method = request.method || 'GET';
    let body;
    // PATCH Также возьмите тело (Ожидаются частичные обновления): Отсутствие чтения приведет к тому, что хост получит пустое тело, Считать нормальную модификацию плохой JSON. 
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      body = await request.text();
    }
    const resp = await bridgeRequest(method, url.pathname + url.search, body);
    const headers = { 'access-control-allow-origin': '*' }; // Страница рендеринга file:// источник, scheme Требования к перекрестному происхождению CORS
    if (resp.contentType) headers['content-type'] = resp.contentType;
    if (resp.file) {
      // Материал: Чтение диска напрямую и возврат (Хост разрешил абсолютный путь). Нажмите во время видеосеанса `Range: bytes=N-` Дополнительные данные, 
      // Возврат к полной копии приведет к тому, что игрок запишет всю копию как вторую половину., Заранее устраните перекос ended (Действие усечено). 
      try {
        const data = await fsPromises.readFile(resp.file);
        const decision = parseRange(request.headers.get('range'), data.length);
        if (decision === 'unsatisfiable') {
          return new Response(null, {
            status: 416,
            headers: { ...headers, 'content-range': `bytes */${data.length}`, 'accept-ranges': 'bytes' },
          });
        }
        if (decision !== null) {
          const slice = data.subarray(decision.start, decision.end + 1);
          return new Response(new Uint8Array(slice), {
            status: 206,
            headers: {
              ...headers,
              'content-length': String(slice.length),
              'content-range': `bytes ${decision.start}-${decision.end}/${data.length}`,
              'accept-ranges': 'bytes',
            },
          });
        }
        return new Response(new Uint8Array(data), {
          status: resp.status || 200,
          headers: { ...headers, 'content-length': String(data.length), 'accept-ranges': 'bytes' },
        });
      } catch (e) {
        console.error('[dsh-pet-desktop-helper] bridge file read failed:', resp.file, e);
        return new Response('dsh-pet: asset read failed', { status: 500, headers });
      }
    }
    return new Response(resp.body ?? '', { status: resp.status || 200, headers });
  }

  /** с хостом handlePetRoute Общение: bridge Режим проходит через конвейер, Руководство start-desktop Трансляция возвращена HTTP Прямое соединение */
  async function hostRequest(method, url, body) {
    if (isBridge) return bridgeRequest(method, url, body);
    const resp = await fetch(origin + url, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { 'X-DSH-Pet-Token': token } : {}),
      },
      body,
    });
    return { status: resp.status, body: await resp.text() };
  }

  return {
    hostRequest,
    handle: handleBridgeRequest,
    startCallback: startBridgeCallback,
    callbackUrl: () => bridgeCallbackUrl,
  };
}

module.exports = { createBridge };
