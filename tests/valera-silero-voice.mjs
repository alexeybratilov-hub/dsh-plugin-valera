// Valera 1.5.0: Silero-only TTS, settings migration and local voice bridge/host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import {
  SILERO_MODEL_ID, SILERO_SPEAKERS, SILERO_DEFAULT_SPEAKER,
  listSileroVoices, listSileroCatalog, resolveSileroSpeaker, migrateVoiceName,
} from '../lib/valera-silero.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Silero v5_6_ru: ровно пять тембров и ожидаемый каталог', () => {
  assert.equal(SILERO_MODEL_ID, 'v5_6_ru');
  assert.deepEqual(SILERO_SPEAKERS.map((s) => s.id), ['aidar', 'baya', 'kseniya', 'xenia', 'eugene']);
  assert.equal(SILERO_DEFAULT_SPEAKER, 'aidar');
  const voices = listSileroVoices();
  assert.deepEqual(voices.map((v) => v.id), ['silero/aidar', 'silero/baya', 'silero/kseniya', 'silero/xenia', 'silero/eugene']);
  for (const v of voices) { assert.ok(v.name && v.tag, 'у тембра есть имя и подпись'); }
  const catalog = listSileroCatalog();
  assert.equal(catalog.providers.length, 1);
  assert.equal(catalog.providers[0].id, 'silero');
  assert.equal(catalog.providers[0].name, 'Silero TTS');
  assert.equal(catalog.providers[0].voices.length, 5);
});

test('миграция voiceName: старые Edge/DeepSeek настройки → Silero-пресеты', () => {
  const cases = [
    ['deepseek/tide', 'silero/aidar'], ['deepseek/stella', 'silero/baya'],
    ['edge/ru-RU-DmitryNeural', 'silero/aidar'], ['edge/ru-RU-SvetlanaNeural', 'silero/baya'],
    ['edge/zh-CN-XiaoyiNeural', 'silero/baya'], ['edge/zh-CN-YunxiNeural', 'silero/aidar'],
    ['silero/xenia', 'silero/xenia'], ['silero/eugene', 'silero/eugene'],
    ['baya', 'silero/baya'], ['aidar', 'silero/aidar'],
    ['', 'silero/aidar'], ['unknown/voice', 'silero/aidar'], ['silero/nope', 'silero/aidar'],
    [undefined, 'silero/aidar'], [null, 'silero/aidar'],
  ];
  for (const [input, want] of cases) {
    const m = migrateVoiceName(input);
    assert.equal(m.to, want, String(input));
    assert.equal(m.changed, input !== want, String(input) + ' changed');
    assert.equal(resolveSileroSpeaker(m.to), want.slice('silero/'.length));
  }
  assert.equal(migrateVoiceName('silero/aidar').changed, false);
  assert.equal(migrateVoiceName(null).from, '');
});

test('активный плагин: Edge/DeepSeek TTS удалены, остался только Silero-каталог', () => {
  const idx = fs.readFileSync(path.join(repo, 'lib', 'index.js'), 'utf8');
  for (const banned of ['@andresaya/edge-tts', 'api.deepseek.com/v1/tools/tts', 'ensureEdgeProvider', 'ensureDeepseekTtsProvider', 'DEEPSEEK_TTS_PROVIDER_ID', 'EDGE_PROVIDER_ID', 'new EdgeTTS()']) {
    assert.equal(idx.includes(banned), false, 'index.js не должен содержать ' + banned);
  }
  assert.ok(idx.includes("from './valera-silero.js'") || idx.includes('valera-silero'), 'index.js импортирует Silero-каталог');
  assert.ok(idx.includes('valera-voice-host'), 'index.js подключает локальный голосовой хост');
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies && pkg.dependencies['@andresaya/edge-tts'], undefined, 'edge-tts удалён из зависимостей');
  assert.equal(pkg.version, '2.10.0');
});

test('локальный режим: клиент не запускает старый wake-захват, если сервер сообщил local', () => {
  const client = fs.readFileSync(path.join(repo, 'lib', 'client.js'), 'utf8');
  const idx = fs.readFileSync(path.join(repo, 'lib', 'index.js'), 'utf8');
  assert.ok(client.includes('/valera/voice/status'), 'wake-клиент проверяет статус локального голоса');
  assert.ok(client.includes('/valera/voice/wake'), 'wake-клиент переключает голосовое имя локального голоса');
  assert.ok(/localVoice|voiceLocal|local: true|localMode/.test(client), 'в wake-клиенте есть guard локального режима');
  assert.ok(idx.includes('valera/voice/wake'), 'index.js регистрирует маршрут переключения голосового имени');
  const hostSrc = fs.readFileSync(path.join(repo, 'lib', 'valera-voice-host.js'), 'utf8');
  assert.ok(hostSrc.includes('setWakeEnabled') && hostSrc.includes('VALERA_VOICE_WAKE_ENABLED'), 'голосовой хост передаёт и переключает wakeEnabled');
  const wakeGate = fs.readFileSync(path.join(repo, 'engine', 'voice', 'wake_gate.py'), 'utf8');
  const voicePy = fs.readFileSync(path.join(repo, 'engine', 'voice', 'valera_voice.py'), 'utf8');
  assert.ok(wakeGate.includes('set_wake_enabled') && voicePy.includes("'type') == 'wake'"), 'Python-пайплайн принимает команду wake');
});

test('окружение голоса: setup-скрипт, requirements и python-код лежат в engine/voice (без секретов)', () => {
  for (const rel of ['engine/voice/valera_voice.py', 'engine/voice/setup-voice.ps1', 'engine/voice/requirements.txt']) {
    assert.ok(fs.existsSync(path.join(repo, rel)), rel + ' существует');
  }
  const py = fs.readFileSync(path.join(repo, 'engine', 'voice', 'valera_voice.py'), 'utf8');
  for (const must of ['LocalAudioTransport', 'SileroVADAnalyzer', 'GigaAMSTTService', 'OpenAILLMService', 'SileroTTSService', 'RussianTextNormalizer', 'russian_user_turn_strategies', 'v5_6_ru']) {
    assert.ok(py.includes(must), 'valera_voice.py использует ' + must);
  }
  assert.equal(/sk-[A-Za-z0-9]{20,}/.test(py), false, 'в python-коде нет API-ключей');
});

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''; req.setEncoding('utf8');
    req.on('data', (c) => { raw += c; }); req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

test('OpenAI-совместимый мост: токен, /v1/chat/completions, streaming и non-streaming → chatOrTask', async () => {
  const { createValeraVoiceBridge } = await import('../lib/valera-voice-host.js');
  const calls = [];
  const bridge = createValeraVoiceBridge({ token: 'test-token', chat: async (text) => { calls.push(text); return { ok: true, kind: 'chat', text: 'Привет, ' + text }; } });
  await bridge.start();
  try {
    const url = bridge.baseUrl + '/chat/completions';
    let r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'мир' }] }) });
    assert.equal(r.status, 401, 'без токена — 401');
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'мир' }] }) });
    assert.equal(r.status, 401, 'неверный токен — 401');
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' }, body: JSON.stringify({ model: 'valera', stream: false, messages: [{ role: 'system', content: 'ignored' }, { role: 'user', content: 'мир' }] }) });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.choices[0].message.content, 'Привет, мир');
    assert.deepEqual(calls, ['мир']);
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' }, body: JSON.stringify({ model: 'valera', stream: true, messages: [{ role: 'user', content: [{ type: 'text', text: 'мир' }] }] }) });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') || '', /text\/event-stream/);
    const sse = await r.text();
    assert.ok(sse.includes('data: [DONE]'));
    const chunks = sse.split('\n').filter((l) => l.startsWith('data: ') && !l.includes('[DONE]')).map((l) => JSON.parse(l.slice(6)));
    const content = chunks.map((c) => c.choices?.[0]?.delta?.content || '').join('');
    assert.equal(content, 'Привет, мир');
    assert.equal(calls.length, 2);
  } finally { await bridge.close(); }
});

test('OpenAI-мост: ошибка/пустой ответ Валеры всё равно даёт озвучиваемый текст', async () => {
  const { createValeraVoiceBridge } = await import('../lib/valera-voice-host.js');
  const bridge = createValeraVoiceBridge({ token: 't', chat: async () => ({ ok: false, reason: 'generate-error', message: 'модель недоступна' }) });
  await bridge.start();
  try {
    const r = await fetch(bridge.baseUrl + '/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' }, body: JSON.stringify({ stream: false, messages: [{ role: 'user', content: 'проверка' }] }) });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.choices[0].message.content, 'модель недоступна');
  } finally { await bridge.close(); }
});

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  child.stdin = { write() {}, end() {} };
  child.pid = 43210; child.exitCode = null;
  child.kill = () => { child.killed = true; child.exitCode = 0; child.emit('exit', 0, null); return true; };
  return child;
}

test('менеджер голоса: spawn с Silero-пресетом, ready-маркер, статус, смена пресета = перезапуск, stop', async () => {
  const { createValeraVoiceHost } = await import('../lib/valera-voice-host.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-voice-host-'));
  const engine = path.join(tmp, 'engine', 'voice');
  fs.mkdirSync(engine, { recursive: true });
  fs.mkdirSync(path.join(engine, '.venv', 'Scripts'), { recursive: true });
  fs.writeFileSync(path.join(engine, '.venv', 'Scripts', 'python.exe'), '');
  fs.writeFileSync(path.join(engine, 'valera_voice.py'), '');
  const children = [];
  const spawnImpl = (cmd, args, opts) => { const c = fakeChild(); c.cmd = cmd; c.args = args; c.opts = opts; children.push(c); return c; };
  const host = createValeraVoiceHost({ pluginRoot: tmp, userRoot: tmp, chat: async (text) => ({ ok: true, text: 'ok:' + text }), spawnImpl, pollMs: 0 });
  try {
    host.sync({ core: { voiceEnabled: true, voiceName: 'deepseek/tide' } });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(children.length, 1, 'запущен один процесс');
    assert.equal(children[0].opts.env.VALERA_VOICE_SPEAKER, 'aidar');
    assert.equal(children[0].opts.env.VALERA_VOICE_MODEL, 'v5_6_ru');
    assert.match(children[0].opts.env.VALERA_VOICE_BRIDGE_URL, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    assert.ok(children[0].opts.env.VALERA_VOICE_BRIDGE_TOKEN.length >= 24);
    assert.equal(children[0].opts.env.VALERA_VOICE_WAKE_ENABLED, '1');
    assert.equal(host.status().phase, 'starting');
    assert.equal(host.status().activity, 'starting');
    assert.equal(host.speak('рано'), false, 'до READY проактивная речь не отправляется');
    children[0].stdout.emit('data', Buffer.from('VALERA_VOICE_READY {"preset":"aidar"}\n'));
    assert.equal(host.status().phase, 'ready');
    assert.equal(host.status().activity, 'listening');
    assert.equal(host.status().preset, 'aidar');
    const written = [];
    children[0].stdin.write = (chunk) => { written.push(String(chunk)); return true; };
    assert.equal(host.speak('Требуется подтверждение в сессии 12.'), true);
    assert.equal(written.length, 1);
    assert.equal(written[0].endsWith('\n'), true);
    assert.deepEqual(JSON.parse(written[0]), { type: 'speak', text: 'Требуется подтверждение в сессии 12.' });
    assert.equal(host.speak('   '), false, 'пустая строка не отправляется');
    assert.equal(host.speak('а'.repeat(3000)), true);
    const longLine = JSON.parse(written[written.length - 1]);
    assert.equal(longLine.text.length, 2000, 'текст объявления ограничен 2000 символов');
    assert.equal(host.setWakeEnabled(false), true);
    assert.deepEqual(JSON.parse(written.at(-1)), { type: 'wake', enabled: false });
    assert.equal(host.status().wakeEnabled, false);
    assert.equal(host.setWakeEnabled(true), true);
    assert.deepEqual(JSON.parse(written.at(-1)), { type: 'wake', enabled: true });
    assert.equal(host.status().wakeEnabled, true);
    children[0].stdout.emit('data', Buffer.from('VALERA_VOICE_STATE {"activity":"awake"}\n'));
    assert.equal(host.status().activity, 'awake');
    children[0].stdout.emit('data', Buffer.from('VALERA_VOICE_STATE {"activity":"bogus"}\n'));
    assert.equal(host.status().activity, 'awake', 'неизвестная активность игнорируется');
    children[0].stdout.emit('data', Buffer.from('VALERA_VOICE_STATE {"activity":"replying"}\n'));
    assert.equal(host.status().activity, 'replying');
    const bridgeResponse = await fetch(children[0].opts.env.VALERA_VOICE_BRIDGE_URL + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + children[0].opts.env.VALERA_VOICE_BRIDGE_TOKEN },
      body: JSON.stringify({ model: 'valera', messages: [{ role: 'user', content: 'привет' }] }),
    });
    assert.equal(bridgeResponse.status, 200);
    await bridgeResponse.json();
    assert.equal(host.status().activity, 'thinking', 'запрос к LLM показывает Думаю…');
    host.sync({ core: { voiceEnabled: true, voiceName: 'silero/eugene' } });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(children.length, 2, 'смена пресета перезапускает процесс');
    assert.equal(children[0].killed, true);
    assert.equal(children[1].opts.env.VALERA_VOICE_SPEAKER, 'eugene');
    host.sync({ core: { voiceEnabled: false, voiceName: 'silero/eugene' } });
    assert.equal(children[1].killed, true);
    assert.equal(host.status().phase, 'off');
    assert.equal(host.status().activity, 'off');
    assert.equal(host.speak('после выключения'), false, 'выключенный голос не получает объявления');
  } finally { host.dispose(); }
});

test('dispose: поздний stdout/stderr после выгрузки не пишет в закрытый лог (регрессия краша DSH)', async () => {
  const { createValeraVoiceHost } = await import('../lib/valera-voice-host.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-voice-dispose-'));
  const engine = path.join(tmp, 'engine', 'voice');
  fs.mkdirSync(engine, { recursive: true });
  fs.mkdirSync(path.join(engine, '.venv', 'Scripts'), { recursive: true });
  fs.writeFileSync(path.join(engine, '.venv', 'Scripts', 'python.exe'), '');
  fs.writeFileSync(path.join(engine, 'valera_voice.py'), '');
  const children = [];
  const host = createValeraVoiceHost({ pluginRoot: tmp, userRoot: tmp, chat: async () => ({ ok: true, text: 'ok' }), spawnImpl: () => { const c = fakeChild(); children.push(c); return c; }, pollMs: 0, restartDelayMs: 10000 });
  host.sync({ voiceEnabled: true, voiceName: 'silero/aidar' });
  await new Promise((r) => setTimeout(r, 25));
  const child = children[0];
  assert.ok(child, 'голосовой процесс запущен');
  child.stdout.emit('data', Buffer.from('VALERA_VOICE_READY {"preset":"aidar"}\n'));
  assert.equal(host.status().phase, 'ready');
  host.dispose();
  assert.equal(host.status().phase, 'off');
  // DSH падал именно здесь: stderr ребёнка приходил уже после logStream.end().
  child.stderr.emit('data', Buffer.from('late stderr after dispose\n'));
  child.stdout.emit('data', Buffer.from('late stdout after dispose\n'));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(logFsWritableEndedOrMissing(tmp), true);
});

function logFsWritableEndedOrMissing(dir) {
  const log = path.join(dir, 'valera-voice.log');
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').includes('stop python') : true;
}

test('bridge: close() во время ожидания listen не оставляет loopback-сервер', async () => {
  const { createValeraVoiceBridge } = await import('../lib/valera-voice-host.js');
  const bridge = createValeraVoiceBridge({ token: 't', chat: async () => ({ ok: true, text: 'ok' }) });
  const starting = bridge.start().catch(() => null);
  const closing = bridge.close();
  await Promise.all([starting, closing]);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(bridge.baseUrl, '', 'после close() сервер не должен оставаться слушающим');
});

test('менеджер: лимит maxRestarts не обходится повторным sync()', async () => {
  const { createValeraVoiceHost } = await import('../lib/valera-voice-host.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-voice-restart-'));
  const engine = path.join(tmp, 'engine', 'voice');
  fs.mkdirSync(engine, { recursive: true });
  fs.mkdirSync(path.join(engine, '.venv', 'Scripts'), { recursive: true });
  fs.writeFileSync(path.join(engine, '.venv', 'Scripts', 'python.exe'), '');
  fs.writeFileSync(path.join(engine, 'valera_voice.py'), '');
  const children = [];
  const host = createValeraVoiceHost({ pluginRoot: tmp, userRoot: tmp, chat: async () => ({ ok: true, text: 'ok' }), spawnImpl: () => { const c = fakeChild(); children.push(c); return c; }, pollMs: 0, restartDelayMs: 5, maxRestarts: 1 });
  try {
    host.sync({ voiceEnabled: true, voiceName: 'silero/aidar' });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(children.length, 1);
    children[0].exitCode = 1; children[0].emit('exit', 1, null);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(children.length, 2, 'первый перезапуск разрешён');
    children[1].exitCode = 1; children[1].emit('exit', 1, null);
    await new Promise((r) => setTimeout(r, 20));
    host.sync({ voiceEnabled: true, voiceName: 'silero/aidar' });
    host.sync({ voiceEnabled: true, voiceName: 'silero/aidar' });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(children.length, 2, 'после исчерпания лимита новые запуски не происходят');
    assert.equal(host.status().phase, 'error');
  } finally { host.dispose(); }
});

test('в lib не осталось старого TTS-бандла Edge/DeepSeek', () => {
  const libDir = path.join(repo, 'lib');
  assert.equal(fs.existsSync(path.join(libDir, 'dist-DpF6qLoG.js')), false, 'старый dist-бандл удалён');
  for (const name of fs.readdirSync(libDir)) {
    if (!name.endsWith('.js')) continue;
    const txt = fs.readFileSync(path.join(libDir, name), 'utf8');
    for (const banned of ['@andresaya/edge-tts', 'api.deepseek.com/v1/tools/tts']) {
      assert.equal(txt.includes(banned), false, name + ' не должен содержать ' + banned);
    }
  }
});

test('legacy «Память Валеры» отключена от активной проводки, файлы архива сохранены', () => {
  const idx = fs.readFileSync(path.join(repo, 'lib', 'index.js'), 'utf8');
  assert.equal(idx.includes('createValeraIntegration'), false, 'интеграция valera больше не импортируется и не регистрируется');
  assert.equal(idx.includes('valera-integration.js'), false, 'active host не подключает legacy-адаптер');
  assert.equal(idx.includes('memory provider registered'), false, 'лог регистрации провайдера valera исчез');
  const cfg = JSON.parse(fs.readFileSync(path.join(repo, 'assets', 'config.jsonc'), 'utf8'));
  assert.equal(cfg.memory.provider, 'native', 'штатная память вместо valera');
  assert.ok(fs.existsSync(path.join(repo, 'lib', 'valera-memory.js')), 'старый журнал/код оставлен как архив');
  assert.ok(fs.existsSync(path.join(repo, 'lib', 'valera-integration.js')), 'адаптер оставлен как архив');
});

test('режим диалога: в конфиге по умолчанию 0 (выключен), настройка есть в UI и хендлере', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(repo, 'assets', 'config.jsonc'), 'utf8'));
  assert.equal(cfg.dialogueModeSeconds, 0, 'по умолчанию окно без имени выключено');
  const idx = fs.readFileSync(path.join(repo, 'lib', 'index.js'), 'utf8');
  assert.ok(idx.includes('const DIALOGUE_MODE_MAX_SECONDS = 60;'), 'верхняя граница задана');
  assert.ok(idx.includes('case "dialogueModeSeconds": return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= DIALOGUE_MODE_MAX_SECONDS;'), 'валидация значения');
  assert.ok(idx.includes('outConfig.dialogueModeSeconds = dms;'), 'сохранение в пользовательский конфиг');
  assert.ok(idx.includes('bodyOwned.add("dialogueModeSeconds")'), 'поле принадлежит телу запроса');
  const client = fs.readFileSync(path.join(repo, 'lib', 'client.js'), 'utf8');
  assert.equal((client.match(/\bdialogueModeLabel:/g) || []).length, 8, 'подпись во всех 8 локалях');
  for (const must of ['dialogueModeSeconds,', 'onDialogueModeChange: setDialogueMode', 'voiceVolume: fields.voiceVolume,\n\t\tdialogueModeSeconds: fields.dialogueModeSeconds,']) {
    assert.ok(client.includes(must), 'client.js содержит ' + must);
  }
});

test('менеджер голоса: передаёт режим диалога в env и обновляет его на лету без перезапуска', async () => {
  const { createValeraVoiceHost } = await import('../lib/valera-voice-host.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'valera-voice-dialogue-'));
  const engine = path.join(tmp, 'engine', 'voice');
  fs.mkdirSync(engine, { recursive: true });
  fs.mkdirSync(path.join(engine, '.venv', 'Scripts'), { recursive: true });
  fs.writeFileSync(path.join(engine, '.venv', 'Scripts', 'python.exe'), '');
  fs.writeFileSync(path.join(engine, 'valera_voice.py'), '');
  const children = [];
  const spawnImpl = (cmd, args, opts) => { const c = fakeChild(); c.opts = opts; children.push(c); return c; };
  const host = createValeraVoiceHost({ pluginRoot: tmp, userRoot: tmp, chat: async () => ({ ok: true, text: 'ok' }), spawnImpl, pollMs: 0 });
  try {
    const withMode = (n) => ({ voiceEnabled: true, voiceName: 'silero/aidar', ...(n === undefined ? {} : { dialogueModeSeconds: n }) });
    host.sync(withMode(undefined));
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(children.length, 1);
    assert.equal(children[0].opts.env.VALERA_VOICE_DIALOGUE_MODE_SECS, '0', 'без настройки — 0 (выключен)');
    const written = [];
    children[0].stdin.write = (chunk) => { written.push(JSON.parse(String(chunk))); return true; };
    children[0].stdout.emit('data', Buffer.from('VALERA_VOICE_READY {"preset":"aidar"}\n'));
    assert.deepEqual(written.at(-1), { type: 'config', dialogueModeSeconds: 0 }, 'READY синхронизирует значение');
    host.sync(withMode(7));
    assert.equal(children.length, 1, 'смена режима не перезапускает процесс');
    assert.deepEqual(written.at(-1), { type: 'config', dialogueModeSeconds: 7 });
    host.sync(withMode(7));
    const count = written.length;
    host.sync(withMode(7));
    assert.equal(written.length, count, 'без изменений повторно не пишет');
    host.sync(withMode(120));
    assert.deepEqual(written.at(-1), { type: 'config', dialogueModeSeconds: 60 }, 'верхняя граница 60');
    host.sync(withMode(-5));
    assert.deepEqual(written.at(-1), { type: 'config', dialogueModeSeconds: 0 }, 'отрицательное значение сбрасывается в 0');
    host.sync(withMode(undefined));
    assert.deepEqual(written.at(-1), { type: 'config', dialogueModeSeconds: 0 });
  } finally { host.dispose(); }
});
