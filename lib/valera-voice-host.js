/**
 * Valera local voice host.
 *
 * Starts the separate Python pipecat process that owns microphone and speakers,
 * and exposes a loopback-only OpenAI-compatible chat endpoint for its
 * OpenAILLMService. Requests from that endpoint go to the existing Valera in
 * DSH (chatOrTask), so the voice loop uses her persona, memory and tools.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { SILERO_MODEL_ID, resolveSileroSpeaker } from './valera-silero.js';

const MAX_BODY_BYTES = 1_000_000;

function sendJson(res, status, value) {
  if (res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length });
  res.end(body);
}

function openAiError(status, message) {
  return { error: { message, type: 'invalid_request_error', code: null, param: null } };
}

/** Last user message text from an OpenAI chat-completions request. */
export function extractLastUserText(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content.trim();
    if (Array.isArray(m.content)) {
      const text = m.content
        .filter((p) => p && typeof p === 'object' && p.type === 'text' && typeof p.text === 'string')
        .map((p) => p.text)
        .join(' ')
        .trim();
      if (text) return text;
    }
  }
  return '';
}

function replyText(result) {
  const text = typeof result?.text === 'string' ? result.text.trim() : '';
  if (text) return text;
  const message = typeof result?.message === 'string' ? result.message.trim() : '';
  if (message) return message;
  return 'Не получилось ответить, попробуй ещё раз.';
}

/**
 * Creates the loopback OpenAI-compatible bridge. `chat(text)` must return the
 * `chatOrTask`-like object ({ ok, text, message, kind, reason }).
 */
export function createValeraVoiceBridge({ chat, token, log } = {}) {
  if (typeof chat !== 'function') throw new TypeError('createValeraVoiceBridge: нужна функция chat(text)');
  const secret = typeof token === 'string' && token.length > 0 ? token : randomBytes(24).toString('hex');
  let server = null;
  let baseUrl = '';
  let startPromise = null;
  let closed = false;
  let queue = Promise.resolve();

  function authorized(req) {
    const h = String(req.headers.authorization || '');
    return h === 'Bearer ' + secret;
  }

  async function handle(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method !== 'POST' || !(url.pathname === '/v1/chat/completions' || url.pathname === '/chat/completions')) {
        sendJson(res, 404, openAiError(404, 'not found')); return;
      }
      if (!authorized(req)) { sendJson(res, 401, openAiError(401, 'invalid bridge token')); return; }
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) { sendJson(res, 413, openAiError(413, 'request too large')); return; }
      }
      let body;
      try { body = raw ? JSON.parse(raw) : {}; } catch { sendJson(res, 400, openAiError(400, 'invalid JSON')); return; }
      const text = extractLastUserText(body);
      if (!text) { sendJson(res, 400, openAiError(400, 'no user message')); return; }
      const run = queue.then(() => chat(text, { source: 'voice' }));
      queue = run.then(() => undefined, () => undefined);
      let result;
      try { result = await run; } catch (error) {
        log?.warn?.('[valera-voice] bridge chat failed: ' + (error instanceof Error ? error.message : String(error)));
        result = { ok: false, message: 'Не получилось ответить, попробуй ещё раз.' };
      }
      const answer = replyText(result);
      const model = typeof body.model === 'string' && body.model ? body.model : 'valera';
      const id = 'chatcmpl-valera-' + randomBytes(6).toString('hex');
      const created = Math.floor(Date.now() / 1000);
      if (body.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
        const send = (obj) => { if (!res.writableEnded) res.write('data: ' + JSON.stringify(obj) + '\n\n'); };
        send({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
        // Small sentence-aware chunks let the TTS aggregator start speaking earlier.
        const parts = answer.split(/(?<=[.!?…;:])\s+/).filter(Boolean);
        for (let i = 0; i < parts.length; i += 1) {
          const piece = (i < parts.length - 1 ? parts[i] + ' ' : parts[i]);
          send({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] });
        }
        send({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        sendJson(res, 200, {
          id, object: 'chat.completion', created, model,
          choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        });
      }
    } catch (error) {
      log?.warn?.('[valera-voice] bridge request failed: ' + (error instanceof Error ? error.message : String(error)));
      if (!res.writableEnded) sendJson(res, 500, openAiError(500, 'internal bridge error'));
    }
  }

  async function start() {
    if (closed) throw new Error('bridge is closed');
    if (server) return baseUrl;
    if (startPromise) return await startPromise;
    startPromise = new Promise((resolve, reject) => {
      const s = http.createServer((req, res) => { void handle(req, res); });
      s.on('error', reject);
      s.listen(0, '127.0.0.1', () => {
        if (closed) { try { s.close(); } catch {} reject(new Error('bridge closed before listen')); return; }
        const addr = s.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        if (!port) { reject(new Error('bridge did not bind a port')); return; }
        server = s; baseUrl = 'http://127.0.0.1:' + port + '/v1';
        log?.info?.('[valera-voice] OpenAI-compatible bridge listening on ' + baseUrl);
        resolve(baseUrl);
      });
    }).finally(() => { startPromise = null; });
    return await startPromise;
  }

  async function close() {
    closed = true;
    if (startPromise) { try { await startPromise; } catch {} }
    const s = server; server = null; baseUrl = '';
    if (!s) return;
    await new Promise((resolve) => s.close(() => resolve()));
  }

  return {
    get token() { return secret; },
    get baseUrl() { return baseUrl; },
    start, close, handle,
  };
}

/**
 * Owns the Python voice process and the bridge. `sync(mainConfigOrFullConfig)`
 * is idempotent: it starts, restarts on preset change, or stops the child.
 */
export function createValeraVoiceHost(options = {}) {
  const {
    pluginRoot, userRoot, log, chat,
    spawnImpl = spawn, existsSync = fs.existsSync, pollMs = 2000,
    getConfig, restartDelayMs = 3000, maxRestarts = 5,
  } = options;
  if (!pluginRoot) throw new TypeError('createValeraVoiceHost: нужен pluginRoot');
  const engineDir = path.join(pluginRoot, 'engine', 'voice');
  const scriptPath = path.join(engineDir, 'valera_voice.py');
  const pythonPath = path.join(engineDir, '.venv', 'Scripts', 'python.exe');
  const logFile = path.join(userRoot || pluginRoot, 'valera-voice.log');
  const userChat = typeof chat === 'function' ? chat : (async () => ({ ok: false, message: 'Голосовой мост Валеры ещё не подключён.' }));
  // The bridge call starts only after the command was recognized and the LLM
  // is invoked: exactly the interval shown as 'Думаю…' in the UI.
  const bridge = createValeraVoiceBridge({ chat: async (text, meta) => { activity = 'thinking'; return await userChat(text, meta); }, log });
  let child = null;
  let phase = 'off';
  let activity = 'off';
  let preset = null;
  let desired = null;
  let desiredEnabled = false;
  let dialogueModeSeconds = 0;
  let wakeEnabled = true;
  let lastError = '';
  let restarts = 0;
  let restartAttempt = 0;
  let restartExhausted = false;
  let restartTimer = null;
  let pollTimer = null;
  let disposed = false;
  let logStream = null;
  let logClosed = false;

  function writeLog(line) {
    // DSH must never crash because a late child-process chunk arrived after dispose.
    if (logClosed) return;
    try {
      if (!logStream) {
        fs.mkdirSync(path.dirname(logFile), { recursive: true });
        const stream = fs.createWriteStream(logFile, { flags: 'a' });
        stream.on('error', () => { if (logStream === stream) logStream = null; });
        logStream = stream;
      }
      if (logStream.writableEnded || logStream.destroyed) return;
      logStream.write('[' + new Date().toISOString() + '] ' + line + '\n');
    } catch {}
  }

  function fail(message) {
    phase = 'error'; activity = 'error'; lastError = message; writeLog('ERROR ' + message);
    log?.warn?.('[valera-voice] ' + message);
  }

  function clearRestartTimer() {
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  }

  function stopChild(reason = 'stop') {
    clearRestartTimer();
    const c = child; child = null;
    if (!c) return;
    writeLog('stop python pid=' + c.pid + ' reason=' + reason);
    try { if (c.killed !== true) c.kill(); } catch {}
  }

  function scheduleRestart(sp) {
    if (disposed || !desiredEnabled || desired !== sp) return;
    restartAttempt += 1;
    if (restartAttempt > maxRestarts) { restartExhausted = true; fail('Голосовой процесс падал ' + maxRestarts + ' раз подряд — перезапуск остановлен. См. ' + logFile); return; }
    clearRestartTimer();
    const delay = Math.min(30000, restartDelayMs * Math.max(1, restartAttempt));
    restartTimer = setTimeout(() => { restartTimer = null; if (!disposed && desiredEnabled && desired === sp && !child) startChild(sp); }, delay);
    restartTimer.unref?.();
  }

  function startChild(sp) {
    if (disposed) return;
    if (!existsSync(pythonPath) || !existsSync(scriptPath)) {
      fail('Не найдено голосовое окружение: ' + path.join(engineDir, '.venv') + ' или valera_voice.py');
      return;
    }
    phase = 'starting'; activity = 'starting'; lastError = ''; preset = sp;
    bridge.start().then((url) => {
      if (disposed || !desiredEnabled || desired !== sp || child) return;
      const env = {
        ...process.env,
        PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', PYTHONUTF8: '1',
        VALERA_VOICE_MODEL: SILERO_MODEL_ID,
        VALERA_VOICE_SPEAKER: sp,
        VALERA_VOICE_BRIDGE_URL: url,
        VALERA_VOICE_BRIDGE_TOKEN: bridge.token,
        VALERA_VOICE_BRIDGE_MODEL: 'valera',
        VALERA_VOICE_DIALOGUE_MODE_SECS: String(dialogueModeSeconds),
        VALERA_VOICE_WAKE_ENABLED: wakeEnabled ? '1' : '0',
      };
      writeLog('start python preset=' + sp + ' model=' + SILERO_MODEL_ID + ' bridge=' + url + ' dialogueMode=' + dialogueModeSeconds);
      let c;
      try { c = spawnImpl(pythonPath, [scriptPath], { cwd: engineDir, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
      catch (error) { fail('Не удалось запустить Python: ' + (error instanceof Error ? error.message : String(error))); return; }
      child = c; phase = 'starting';
      let outBuf = '';
      let errBuf = '';
      c.stdout?.setEncoding?.('utf8');
      c.stderr?.setEncoding?.('utf8');
      c.stdout?.on('data', (chunk) => {
        if (disposed || logClosed) return;
        outBuf += String(chunk);
        let nl = outBuf.indexOf('\n');
        while (nl >= 0) {
          const line = outBuf.slice(0, nl).trim(); outBuf = outBuf.slice(nl + 1);
          if (line.startsWith('VALERA_VOICE_READY')) {
            phase = 'ready'; activity = 'listening'; lastError = ''; restartAttempt = 0; restartExhausted = false;
            writeLog(line); log?.info?.('[valera-voice] ready ' + line);
            sendDialogueMode();
          } else if (line.startsWith('VALERA_VOICE_STATE')) {
            let payload = null;
            try { payload = JSON.parse(line.slice('VALERA_VOICE_STATE'.length).trim() || '{}'); } catch {}
            const next = payload && typeof payload.activity === 'string' ? payload.activity : '';
            if (['listening', 'awake', 'thinking', 'replying'].includes(next)) {
              activity = next;
              writeLog(line);
            } else if (line) writeLog('py-out ' + line);
          } else if (line) writeLog('py-out ' + line);
          nl = outBuf.indexOf('\n');
        }
      });
      c.stderr?.on('data', (chunk) => {
        if (disposed || logClosed) return;
        errBuf += String(chunk);
        let nl = errBuf.indexOf('\n');
        while (nl >= 0) {
          const line = errBuf.slice(0, nl).trim(); errBuf = errBuf.slice(nl + 1);
          if (line) { writeLog('py-err ' + line); if (phase !== 'ready' && /(ERROR|Traceback|Exception|Error)/.test(line)) lastError = line.slice(0, 300); }
          nl = errBuf.indexOf('\n');
        }
      });
      c.on('error', (error) => { if (!disposed) writeLog('python error ' + (error instanceof Error ? error.message : String(error))); });
      c.on('exit', (code, signal) => {
        if (child !== c) return; // intentional stop
        child = null;
        if (disposed || !desiredEnabled) return;
        restarts += 1;
        fail('Голосовой процесс завершился (code=' + code + (signal ? ', signal=' + signal : '') + ').');
        scheduleRestart(sp);
      });
    }).catch((error) => fail('Не удалось поднять голосовой мост: ' + (error instanceof Error ? error.message : String(error))));
  }

  /** Push the live dialogue-mode setting over the child's stdin control channel. */
  function sendDialogueMode() {
    const c = child;
    if (disposed || phase !== 'ready' || !c || !c.stdin || c.stdin.destroyed || c.stdin.writableEnded) return false;
    try { c.stdin.write(JSON.stringify({ type: 'config', dialogueModeSeconds }) + '\n'); return true; } catch { return false; }
  }

  function sync(rawConfig) {
    if (disposed) return;
    const main = rawConfig && typeof rawConfig === 'object'
      ? (rawConfig.main && typeof rawConfig.main === 'object' ? rawConfig.main : (rawConfig.core && typeof rawConfig.core === 'object' ? rawConfig.core : rawConfig))
      : {};
    const enabled = main.voiceEnabled === true;
    const rawDialogueMode = Number(main.dialogueModeSeconds);
    const nextDialogueMode = Number.isFinite(rawDialogueMode) ? Math.min(60, Math.max(0, rawDialogueMode)) : 0;
    const dialogueModeChanged = nextDialogueMode !== dialogueModeSeconds;
    dialogueModeSeconds = nextDialogueMode;
    if (!enabled) {
      desiredEnabled = false; desired = null; stopChild('voice-disabled'); phase = 'off'; activity = 'off'; preset = null; lastError = ''; restartAttempt = 0; restartExhausted = false; return;
    }
    if (dialogueModeChanged) sendDialogueMode();
    const sp = resolveSileroSpeaker(main.voiceName);
    if (desired !== sp) { restartAttempt = 0; restartExhausted = false; }
    desiredEnabled = true;
    if (desired === sp && child) return;
    if (desired === sp && restartTimer) return;
    if (desired === sp && restartExhausted) return;
    if (desired !== sp && child) { stopChild('preset-change'); }
    desired = sp;
    if (!child) startChild(sp);
  }

  function restart(reason = 'manual') {
    if (disposed) return;
    const sp = desired || preset;
    if (!sp) return;
    writeLog('restart requested reason=' + reason);
    stopChild(reason);
    desired = sp;
    restartAttempt = 0; restartExhausted = false;
    startChild(sp);
  }

  function status() {
    return {
      local: true,
      enabled: desiredEnabled,
      wakeEnabled,
      phase, activity, preset: preset || resolveSileroSpeaker(undefined),
      pid: child ? child.pid : null,
      restarts, lastError,
      installed: existsSync(pythonPath) && existsSync(scriptPath),
      bridgeUp: Boolean(bridge.baseUrl),
      logFile,
    };
  }

  /** Проактивная озвучка: строка JSON в stdin python-процесса → TTSSpeakFrame. */
  function speak(text) {
    if (disposed) return false;
    const c = child;
    if (!c || phase !== 'ready' || !c.stdin || c.stdin.destroyed || c.stdin.writableEnded) return false;
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 2000);
    if (!clean) return false;
    try {
      c.stdin.write(JSON.stringify({ type: 'speak', text: clean }) + '\n');
      return true;
    } catch {
      return false;
    }
  }

  function setWakeEnabled(next) {
    wakeEnabled = next === true;
    const c = child;
    if (disposed || phase !== 'ready' || !c || !c.stdin || c.stdin.destroyed || c.stdin.writableEnded) return false;
    try {
      c.stdin.write(JSON.stringify({ type: 'wake', enabled: wakeEnabled }) + '\n');
      return true;
    } catch {
      return false;
    }
  }

  function start() {
    if (disposed) return;
    if (getConfig && !pollTimer && pollMs > 0) {
      pollTimer = setInterval(() => { try { sync(getConfig()); } catch (error) { writeLog('config poll failed ' + (error instanceof Error ? error.message : String(error))); } }, pollMs);
      pollTimer.unref?.();
    }
    if (getConfig) sync(getConfig());
  }

  function dispose() {
    disposed = true; desiredEnabled = false;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    stopChild('dispose');
    phase = 'off';
    activity = 'off';
    logClosed = true;
    const stream = logStream; logStream = null;
    try { if (stream && !stream.writableEnded && !stream.destroyed) stream.end(); } catch {}
    void bridge.close().catch(() => undefined);
  }

  return { start, sync, restart, dispose, status, logFile, speak, get bridge() { return bridge; }, setWakeEnabled };
}
