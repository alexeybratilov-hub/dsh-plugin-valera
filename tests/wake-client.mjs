// Тест клиентской логики голосового имени Валеры на реальном коде из lib/client.js.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(repo, 'lib', 'client.js'), 'utf8');
const start = source.indexOf('// Валера: распознавание имени');
if (start < 0) throw new Error('wake client block not found in lib/client.js');
const wakeCode = source.slice(start);

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
async function waitFor(predicate, ms = 1000, what = 'condition') {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (predicate()) return; await tick(); }
  throw new Error('timeout waiting for ' + what);
}

async function makeHarness(options = {}) {
  const clock = { now: 1700000000000 };
  const h = { resets: 0, chunks: 0, chats: [], nextChunk: null, processor: null, audioContexts: 0, badge: null, audio: null, gesture: !options.startSuspended, windowListeners: {}, chatDelayMs: 0, getUserMediaError: options.getUserMediaError ?? null, failChunkOnce: false, hangChunks: false, getUserMediaCalls: 0, localVoice: options.localVoice === true, voiceStatus: options.voiceStatus ?? null, statusChecks: 0, wakePosts: [] };
  const badge = { style: {}, dataset: {}, textContent: '', title: '', attrs: {}, listeners: {}, offsetWidth: 170, offsetHeight: 26, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }, removeEventListener() {}, remove() {} };
  h.badge = badge;
  h.avatarRect = options.noAvatar ? null : (options.avatarRect ?? { left: 500, top: 200, width: 200, height: 300 });
  const document = { hidden: options.documentHidden === true, getElementById() { return null; }, createElement() { return badge; }, querySelector(selector) { if (!selector.startsWith('.dsh-pet-hit') || !h.avatarRect) return null; const r = h.avatarRect; return { getBoundingClientRect: () => ({ ...r, right: r.left + r.width, bottom: r.top + r.height }) }; }, body: { appendChild() {} }, documentElement: { appendChild() {} }, addEventListener() {}, removeEventListener() {} };
  const store = new Map(Object.entries(options.initialStorage ?? {}));
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  class HTMLMediaElement { play() { return Promise.resolve(); } addEventListener() {} }
  class AudioContext {
    constructor() { h.audioContexts += 1; this.sampleRate = 48000; this.state = options.startSuspended ? 'suspended' : 'running'; this.destination = {}; this.onstatechange = null; h.audio = this; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { const p = { onaudioprocess: null, connect() {}, disconnect() {} }; h.processor = p; return p; }
    resume() {
      if (this.state === 'running') return Promise.resolve();
      if (!h.gesture) return new Promise(() => {});
      this.state = 'running';
      try { this.onstatechange?.(); } catch {}
      return Promise.resolve();
    }
    close() { this.state = 'closed'; return Promise.resolve(); }
  }
  const navigator = { mediaDevices: { getUserMedia: async () => { h.getUserMediaCalls += 1; if (h.getUserMediaError) throw h.getUserMediaError; return { getTracks: () => [{ stop() {} }] }; } } };
  const windowObj = { innerWidth: 1280, innerHeight: 800, addEventListener(type, fn) { (h.windowListeners[type] ||= []).push(fn); }, removeEventListener(type, fn) { const arr = h.windowListeners[type]; if (arr) { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); } }, dispatchEvent(event) { for (const fn of [...(h.windowListeners[event.type] || [])]) fn(event); return true; } };
  const responseOf = (obj) => ({ ok: true, status: 200, json: async () => obj });
  async function fetchStub(url, init = {}) {
    const u = String(url);
    if (u.endsWith('/valera/voice/wake')) { let body = {}; try { body = JSON.parse(init.body || '{}'); } catch {} h.wakePosts.push(body); const enabled = body.enabled !== false; h.voiceStatus = h.voiceStatus ? { ...h.voiceStatus, wakeEnabled: enabled } : { phase: 'ready', activity: 'listening', wakeEnabled: enabled }; return responseOf({ ok: true, wakeEnabled: enabled, voice: h.voiceStatus }); }
    if (u.endsWith('/valera/voice/status')) { h.statusChecks += 1; return responseOf({ ok: true, local: h.localVoice, voice: h.voiceStatus }); }
    if (u.endsWith('/valera/wake/reset')) { h.resets += 1; return responseOf({ ok: true }); }
    if (u.endsWith('/valera/wake/chunk')) {
      h.chunks += 1;
      if (h.hangChunks) return new Promise(() => {});
      if (h.failChunkOnce) { h.failChunkOnce = false; h.nextChunk = null; throw new Error('chunk socket down'); }
      const reply = h.nextChunk ?? { ok: true, text: '', speech: false, silenceMs: 0, spoken: false };
      h.nextChunk = null;
      return responseOf(reply);
    }
    if (u.includes('/chat?pet=main&surface=web')) { h.chats.push(JSON.parse(init.body)); if (h.chatError) return responseOf({ ok: false, reason: 'generate-error', message: 'boom' }); if (h.chatDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, h.chatDelayMs)); const reply = Array.isArray(h.chatReplies) && h.chatReplies.length > 0 ? h.chatReplies.shift() : (h.chatReply ?? { ok: true, text: 'Привет!' }); return responseOf(reply); }
    throw new Error('unexpected fetch ' + u);
  }
  h.windowObj = windowObj; h.store = store; h.control = () => windowObj.__valeraControl; h.document = document; h.Event = class Event { constructor(type) { this.type = type; } };
  class FakeDate extends Date { constructor(...args) { if (args.length === 0) super(clock.now); else super(...args); } static now() { return clock.now; } }
  const sandbox = { window: windowObj, document, localStorage, HTMLMediaElement, AudioContext, navigator, fetch: fetchStub, Event: h.Event, console, setTimeout, clearTimeout, setInterval, clearInterval, btoa, AbortSignal, Date: FakeDate, Math, JSON, Promise, Uint8Array, Int16Array, Float32Array, ArrayBuffer, DataView, String, Number, Boolean, Object, Error, Set, Map, URL };
  vm.createContext(sandbox);
  vm.runInNewContext(wakeCode, sandbox, { filename: 'client-wake-block.js' });
  h.client = () => windowObj.__valeraWakeClient;
  if (!options.expectDisabled) await waitFor(() => h.client && h.client().state().running && !h.client().state().paused, 1500, 'listener running');
  else await tick();
  h.feed = async (reply) => {
    const before = h.chunks;
    h.nextChunk = reply;
    h.processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(0.05) } });
    await waitFor(() => h.chunks > before, 1000, 'chunk request');
    await tick(); await tick();
  };
  /** Сдвинуть управляемые часы клиента: ожидания по Date.now() становятся детерминированными. */
  h.advance = (ms) => { clock.now += ms; };
  h.now = () => clock.now;
  /** Отправить аудио-чанк, не падая, если клиент сейчас перезапускает слушание и чанк проглочен. */
  h.offer = async (reply, ms = 120) => {
    const before = h.chunks;
    h.nextChunk = reply;
    h.processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(0.05) } });
    try { await waitFor(() => h.chunks > before, ms, 'optional chunk request'); } catch {}
    await tick(); await tick();
    return h.chunks > before;
  };
  return h;
}

const results = [];
function check(name, ok, detail = '') { results.push({ name, ok, detail }); console.log((ok ? 'PASS' : 'FAIL') + ' — ' + name + (detail ? ' | ' + detail : '')); }

// 1. Фраза одним потоком: «Валера, скажи привет»
{
  const h = await makeHarness();
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  const awake = h.client().state().awake && h.client().state().phase === 'awake';
  await h.feed({ ok: true, text: 'валера скажи привет', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.chats.length === 1, 500, 'chat request'); } catch {}
  check('одним потоком: «валера скажи привет» → команда в чат', awake && h.chats.length === 1 && h.chats[0]?.text === 'скажи привет', JSON.stringify(h.chats));
}

// 2. С паузой после имени: «Валера» → тишина → «скажи привет»
{
  const h = await makeHarness();
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'валера', speech: false, silenceMs: 900, spoken: true });
  let restarted = false;
  try { await waitFor(() => h.resets >= 2 && !h.client().state().paused, 800, 'restart after name'); restarted = true; } catch (e) { console.log('  debug restart:', JSON.stringify(h.client().state()), 'resets', h.resets); }
  const s1 = h.client().state();
  check('после имени и паузы слушание перезапущено с ожиданием команды (14с)', restarted && s1.awaitingCommand === true && s1.awake === false && s1.commandWindowMs === 14000, JSON.stringify({ restarted, awaitingCommand: s1.awaitingCommand, awake: s1.awake, phase: s1.phase, paused: s1.paused, commandWindowMs: s1.commandWindowMs, resets: h.resets }));
  await h.feed({ ok: true, text: 'скажи', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'скажи привет', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.chats.length === 1, 600, 'chat request after pause'); } catch {}
  check('с паузой: «Валера» → пауза → «скажи привет» → команда в чат', h.chats.length === 1 && h.chats[0]?.text === 'скажи привет', JSON.stringify(h.chats));
}

// 3. Свежий запуск без жеста пользователя: AudioContext suspended, resume() висит.
// Граф всё равно должен собраться, /reset пройти, а плашка — позвать нажать.
{
  const h = await makeHarness({ startSuspended: true });
  let ready = false;
  try { await waitFor(() => h.client && h.client().state().running && !h.client().state().paused, 500, 'listener on suspended context'); ready = true; } catch (e) { console.log('  debug suspended:', JSON.stringify(h.client?.().state())); }
  const s0 = h.client().state();
  check('suspended: граф собран и слушание запущено без ожидания resume()', ready && s0.phase === 'suspended' && s0.audioState === 'suspended' && h.resets === 1, JSON.stringify(s0) + ' resets=' + h.resets);
  check('suspended: плашка показывает подсказку «Нажми, чтобы я услышал»', h.badge.textContent === 'Нажми, чтобы я услышал' && h.badge.dataset.phase === 'suspended', JSON.stringify({ text: h.badge.textContent, phase: h.badge.dataset.phase }));
  h.gesture = true;
  for (const fn of (h.windowListeners.pointerdown || [])) fn({ type: 'pointerdown' });
  let unlocked = false;
  try { await waitFor(() => h.client().state().audioState === 'running' && h.client().state().phase === 'listening', 500, 'unlock on gesture'); unlocked = true; } catch (e) { console.log('  debug gesture:', JSON.stringify(h.client().state())); }
  check('suspended: первый pointerdown возобновляет AudioContext и слух', unlocked && h.client().state().running === true, JSON.stringify(h.client().state()));
  if (unlocked) {
    await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
    await h.feed({ ok: true, text: 'валера скажи привет', speech: false, silenceMs: 900, spoken: true });
    try { await waitFor(() => h.chats.length === 1, 600, 'chat after unlocking audio'); } catch {}
    check('suspended: после жеста звук доходит и «Валера, скажи привет» срабатывает', h.chats.length === 1 && h.chats[0]?.text === 'скажи привет', JSON.stringify(h.chats));
  }
}

// 4. Клик по плашке при заблокированном звуке должен разблокировать слух, а не выключать его.
{
  const h = await makeHarness({ startSuspended: true });
  let ready = false;
  try { await waitFor(() => h.client && h.client().state().running && !h.client().state().paused, 500, 'suspended before badge click'); ready = true; } catch {}
  h.gesture = true;
  const click = h.badge.listeners.click?.[0];
  if (click) click({ preventDefault() {}, stopPropagation() {} });
  let unlocked = false;
  try { await waitFor(() => h.client().state().audioState === 'running' && h.client().state().phase === 'listening', 500, 'unlock on badge click'); unlocked = true; } catch {}
  check('suspended: клик по плашке включает звук и не отключает голосовое имя', ready && unlocked && h.client().state().enabled === true, JSON.stringify(h.client().state()));
}

// 5. Регрессия после перезапуска: старый ошибочный клик по плашке записал «0» в прежний ключ.
// После обновления эта устаревшая настройка не должна навсегда выключать голосовое имя.
{
  let h = null;
  try { h = await makeHarness({ initialStorage: { 'valera.wake.enabled': '0' } }); } catch {}
  let state = h?.client().state();
  check('старый ключ выключения не блокирует слух после обновления', Boolean(state && state.enabled === true && state.running === true && state.phase === 'listening'), JSON.stringify(state));
  if (state) {
    try {
      await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
      await h.feed({ ok: true, text: 'валера скажи привет', speech: false, silenceMs: 900, spoken: true });
      await waitFor(() => h.chats.length === 1, 500, 'chat after legacy state migration');
    } catch {}
    check('после миграции фраза «Валера, скажи привет» снова работает', h.chats.length === 1 && h.chats[0]?.text === 'скажи привет', JSON.stringify(h.chats));
  }
  const off = await makeHarness({ initialStorage: { 'valera.wake.enabled.v2': '0' }, expectDisabled: true });
  const os = off.client().state();
  check('новый явный выбор пользователя «выключено» сохраняется', os.enabled === false && os.phase === 'off' && os.running === false, JSON.stringify(os));
}


// 6. Долгая фраза одним потоком: после имени пользователь говорит больше 14 секунд.
// Раньше onWakeState сбрасывал слушание по «возрасту» имени прямо во время речи.
{
  const h = await makeHarness();
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  const resetsBefore = h.resets;
  let text = 'валера';
  for (let second = 1; second <= 20; second += 1) {
    h.advance(1000);
    text += ' слово' + second;
    await h.offer({ ok: true, text, speech: true, silenceMs: 0, spoken: true }, 60);
  }
  const resetDuringSpeech = h.resets > resetsBefore;
  await h.feed({ ok: true, text: text + ' конец', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.chats.length === 1, 600, 'chat after long one-shot speech'); } catch {}
  check('долгая фраза одним потоком (20 с): слушание не сбрасывается, команда доходит целиком',
    !resetDuringSpeech && h.chats.length === 1 && h.chats[0]?.text === text.replace(/^валера\s+/, '') + ' конец',
    JSON.stringify({ resetDuringSpeech, resets: h.resets, chats: h.chats }));
}

// 7. Долгая команда после паузы: «Валера» → пауза → больше 14 секунд речи.
{
  const h = await makeHarness();
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'валера', speech: false, silenceMs: 900, spoken: true });
  await waitFor(() => h.client().state().awaitingCommand && !h.client().state().paused, 800, 'awaiting command');
  const resetsBefore = h.resets;
  h.advance(15000);
  await h.offer({ ok: true, text: 'длинная команда', speech: true, silenceMs: 0, spoken: true }, 60);
  const resetDuringSpeech = h.resets > resetsBefore;
  const stateAfterSpeech = h.client().state();
  await h.feed({ ok: true, text: 'длинная команда до конца', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.chats.length === 1, 600, 'chat after long paused command'); } catch {}
  check('долгая команда после паузы (15+ с): ожидание команды сохраняется, текст доходит целиком',
    !resetDuringSpeech && stateAfterSpeech.awaitingCommand === true && h.chats.length === 1 && h.chats[0]?.text === 'длинная команда до конца',
    JSON.stringify({ resetDuringSpeech, awaitingAfter: stateAfterSpeech.awaitingCommand, resets: h.resets, chats: h.chats }));
}

// 8. Если после имени команды так и нет, ожидание всё ещё должно истекать по тишине.
{
  const h = await makeHarness();
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'валера', speech: false, silenceMs: 900, spoken: true });
  await waitFor(() => h.client().state().awaitingCommand && !h.client().state().paused, 800, 'awaiting command before idle timeout');
  const resetsBefore = h.resets;
  h.advance(15000);
  // В новом потоке после /reset ещё не было речи: VAD сообщает spoken=false.
  await h.feed({ ok: true, text: '', speech: false, silenceMs: 0, spoken: false });
  let timedOut = false;
  try { await waitFor(() => h.resets > resetsBefore && h.client().state().awaitingCommand === false, 800, 'idle timeout'); timedOut = true; } catch {}
  check('тишина без команды после имени (15 с): ожидание истекает и слушание возвращается к имени', timedOut,
    JSON.stringify({ resets: h.resets, state: h.client().state() }));
}


// 9. Мастер-выключатель «Валера включена»: выключение останавливает микрофон и скрывает плашку,
// включение возвращает слух; отдельная настройка «Голосовое имя» не теряется.
{
  const h = await makeHarness();
  const control = h.control();
  let notifications = 0;
  const off = control.subscribe(() => { notifications += 1; });
  const initially = control.isEnabled() === true && control.status().text === 'Слышу';
  control.setEnabled(false);
  const offState = h.client().state();
  const hiddenAndStored = h.badge.style.display === 'none' && h.store.get('valera.enabled.v1') === '0';
  let refusedToggle = false;
  try { h.windowObj.dispatchEvent(new h.Event('valera-wake-toggle')); await tick(); await tick(); refusedToggle = control.isEnabled() === false && control.isWakeEnabled() === true && h.client().state().running === false; } catch {}
  control.setEnabled(true);
  let resumed = false;
  try { await waitFor(() => h.client().state().running && h.client().state().phase === 'listening', 800, 'resume after master on'); resumed = true; } catch {}
  check('мастер-тумблер: выключение останавливает слух и скрывает плашку, включение возвращает',
    initially && offState.enabled === false && offState.running === false && offState.status === 'Я выключена' && hiddenAndStored && refusedToggle && resumed && notifications > 0,
    JSON.stringify({ initially, offState, hiddenAndStored, refusedToggle, resumed, notifications }));
  off();
  h.client().dispose();
}

// 10. Статус «слышит ли» привязан к аватару: плашка стоит у его прямоугольника, не в углу,
// следует за ним при перемещении и скрывается, если аватара нет; статус для настроек остаётся.
{
  const h = await makeHarness();
  const style = h.badge.style;
  const atAvatar = style.left === '515px' && style.top === '506px' && style.right === 'auto' && style.bottom === 'auto' && h.badge.textContent === 'Слышу' && h.badge.dataset.position === 'below';
  h.avatarRect = { left: 10, top: 20, width: 100, height: 200 };
  h.windowObj.dispatchEvent(new h.Event('resize'));
  const followed = style.left === '4px' && style.top === '226px' && style.right === 'auto' && style.bottom === 'auto';
  h.avatarRect = null;
  h.windowObj.dispatchEvent(new h.Event('resize'));
  const hidden = style.display === 'none' && h.control().status().text === 'Слышу';
  check('статус слуха под аватаром: плашка следует за аватаром, а не висит в углу; без аватара скрыта, но статус доступен',
    atAvatar && followed && hidden,
    JSON.stringify({ atAvatar, followed, hidden, style: { left: style.left, top: style.top, right: style.right, bottom: style.bottom, display: style.display } }));
  h.client().dispose();
}


// 11. Сохранённое «выключено» переживает перезагрузку: после старта Валера не слушает и не показывает плашку,
// а явное включение возвращает прослушивание.
{
  const h = await makeHarness({ initialStorage: { 'valera.enabled.v1': '0' }, expectDisabled: true });
  await tick(); await tick();
  const s = h.client().state();
  const bootOff = s.masterEnabled === false && s.enabled === false && s.running === false && s.status === 'Я выключена' && h.badge.style.display === 'none';
  h.control().setEnabled(true);
  let resumed = false;
  try { await waitFor(() => h.client().state().running && h.client().state().phase === 'listening', 800, 'resume after persisted off'); resumed = true; } catch {}
  check('сохранённое выключение Валеры переживает перезагрузку; включение возвращает слух',
    bootOff && resumed && h.store.get('valera.enabled.v1') === '1',
    JSON.stringify({ bootOff, resumed, state: s }));
  h.client().dispose();
}


// 12. Статусы от первого лица по фазам: Слышу → Слушаю… → Думаю… → Формулирую ответ… → Отвечаю…
{
  const h = await makeHarness();
  const initial = h.client().state().status === 'Слышу';
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  const awake = h.client().state().status === 'Слушаю…';
  h.chatDelayMs = 1400;
  await h.feed({ ok: true, text: 'валера скажи привет', speech: false, silenceMs: 900, spoken: true });
  const thinking = h.client().state().status === 'Думаю…';
  let formulating = false;
  try { await waitFor(() => h.client().state().status === 'Формулирую ответ…', 1600, 'formulating status'); formulating = true; } catch {}
  let replying = false;
  try { await waitFor(() => h.client().state().status === 'Отвечаю…', 2500, 'replying status'); replying = true; } catch {}
  check('статусы от первого лица: Слышу → Слушаю… → Думаю… → Формулирую ответ… → Отвечаю…',
    initial && awake && thinking && formulating && replying,
    JSON.stringify({ initial, awake, thinking, formulating, replying, status: h.client().state().status }));
  h.client().dispose();
}

// 13. Если под аватаром не хватает места, индикатор переносится над ним.
{
  const h = await makeHarness({ avatarRect: { left: 500, top: 620, width: 200, height: 160 } });
  const style = h.badge.style;
  check('если под аватаром нет места, плашка переносится над ним',
    style.left === '515px' && style.top === '588px' && h.badge.dataset.position === 'above' && h.badge.textContent === 'Слышу',
    JSON.stringify({ left: style.left, top: style.top, position: h.badge.dataset.position, text: h.badge.textContent }));
  h.client().dispose();
}


// 14. Ошибка запроса чата сразу показывает статус ошибки, а не зависает в «Думаю…».
{
  const h = await makeHarness();
  h.chatError = true;
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'валера скажи привет', speech: false, silenceMs: 900, spoken: true });
  let errored = false;
  try { await waitFor(() => h.client().state().status === 'Не получилось ответить', 800, 'chat error status'); errored = true; } catch {}
  check('ошибка запроса чата показывает статус ошибки', errored && h.client().state().phase === 'error', JSON.stringify({ errored, state: h.client().state() }));
  h.client().dispose();
}


// 15. Реальный отказ микрофона: занят другим приложением — точный статус, а не общий «недоступен».
{
  const err = new Error('Could not start audio source');
  err.name = 'NotReadableError';
  const h = await makeHarness({ getUserMediaError: err, expectDisabled: true });
  let errored = false;
  try { await waitFor(() => h.client()?.state().phase === 'error', 1000, 'mic error state'); errored = true; } catch {}
  const s = h.client().state();
  check('занятый микрофон: статус «Микрофон занят другим приложением»', errored && s.status === 'Микрофон занят другим приложением' && s.errorStatus === 'Микрофон занят другим приложением', JSON.stringify(s));
  h.client().dispose();
}

// 16. Сетевой сбой потока распознавания: «Нет связи с распознаванием», затем статус сам возвращается к «Слышу».
{
  const h = await makeHarness();
  h.failChunkOnce = true;
  await h.feed({ ok: true, text: '', speech: false, silenceMs: 0, spoken: false });
  let errored = false;
  try { await waitFor(() => h.client().state().phase === 'error' && h.client().state().status === 'Нет связи с распознаванием', 800, 'network recognition error'); errored = true; } catch {}
  await h.feed({ ok: true, text: '', speech: false, silenceMs: 0, spoken: false });
  let recovered = false;
  try { await waitFor(() => h.client().state().phase === 'listening' && h.client().state().status === 'Слышу', 800, 'recover listening status'); recovered = true; } catch {}
  check('сбой потока распознавания не маскируется под микрофон и статус восстанавливается', errored && recovered && h.client().state().errorStatus === '', JSON.stringify(h.client().state()));
  h.client().dispose();
}

// 17. Тумблеры из новой панели: голосовое имя и авто-уход переключаются через общий мост и сохраняются.
{
  const h = await makeHarness();
  const control = h.control();
  let notified = 0;
  const off = control.subscribe(() => { notified += 1; });
  const initial = control.isWakeEnabled() === true && control.isAutoAvoidEnabled() === true;
  control.setWakeEnabled(false);
  const wakeOff = control.isWakeEnabled() === false && h.store.get('valera.wake.enabled.v2') === '0' && h.client().state().running === false && control.status().wakeEnabled === false;
  control.setWakeEnabled(true);
  let wakeOn = false;
  try { await waitFor(() => h.client().state().running && h.client().state().phase === 'listening', 800, 'wake enabled via control'); wakeOn = true; } catch {}
  control.setAutoAvoidEnabled(false);
  const autoOff = control.isAutoAvoidEnabled() === false && control.status().autoAvoidEnabled === false && h.store.get('valera.auto-avoid.enabled.v1') === '0';
  control.setAutoAvoidEnabled(true);
  const autoOn = control.isAutoAvoidEnabled() === true && h.store.get('valera.auto-avoid.enabled.v1') === '1';
  off();
  check('тумблеры голосового имени и авто-ухода работают через мост, сохраняются и уведомляют', initial && wakeOff && wakeOn && autoOff && autoOn && notified > 0, JSON.stringify({ initial, wakeOff, wakeOn, autoOff, autoOn, notified, state: h.client().state() }));
  h.client().dispose();
}

// 18. Выключенный авто-уход сохраняется после перезагрузки.
{
  const h = await makeHarness({ initialStorage: { 'valera.auto-avoid.enabled.v1': '0' } });
  const off = h.control().isAutoAvoidEnabled() === false && h.control().status().autoAvoidEnabled === false;
  check('сохранённый выключенный авто-уход читается при старте', off, JSON.stringify(h.control().status()));
  h.client().dispose();
}

// 19. Голосовая фраза-действие: хост вернул kind=task и sessionId — клиент открывает новую сессию DSH,
// передаёт активную рабочую область и после подтверждения возвращает прослушивание.
{
  const h = await makeHarness();
  const opened = [];
  h.windowObj.__valeraWorkspaceId = () => 'ws-voice-42';
  h.windowObj.__valeraOpenSession = (sid) => opened.push(sid);
  h.chatReply = { ok: true, kind: 'task', text: 'Запускаю задачу в новой сессии DSH. Открываю её.', sessionId: 'session-task-42' };
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'валера создай файл', speech: false, silenceMs: 900, spoken: true });
  let openedTask = false;
  try { await waitFor(() => h.chats.length === 1 && opened.length === 1, 1000, 'task reply and auto-open'); openedTask = true; } catch {}
  const payload = h.chats[0] ?? {};
  check('голосовая задача: kind=task открывает sessionId и передаёт рабочую область', openedTask && opened[0] === 'session-task-42' && payload.text === 'создай файл' && payload.workspaceId === 'ws-voice-42', JSON.stringify({ payload, opened }));
  let followUp = false;
  // После окончания ответа открывается 5-секундное окно ответа без имени.
  for (let i = 0; i < 40; i += 1) {
    h.advance(500);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const s = h.client().state();
    if (s.phase === 'awake' && s.awaitingCommand === true && s.commandWindowMs === 5000 && !s.paused && s.running) { followUp = true; break; }
  }
  const afterTask = h.client().state();
  check('после подтверждения голосовой задачи открывается 5с окно ответа («Слушаю…»)', followUp && afterTask.status === 'Слушаю…' && afterTask.awaitingCommand === true && afterTask.commandWindowMs === 5000, JSON.stringify(afterTask));
  h.client().dispose();
}

// 20. Если голосовая задача создана, но авто-открытие сессии не сработало (нет моста или хук вернул false),
// после подтверждения показываем ошибку и возвращаем прослушивание, а не молчим.
for (const hookMode of ['absent', 'false']) {
  const h = await makeHarness();
  if (hookMode === 'false') h.windowObj.__valeraOpenSession = () => false;
  h.chatReply = { ok: true, kind: 'task', text: 'Запускаю задачу в новой сессии DSH.', sessionId: 'session-task-43' };
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'валера создай файл', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.chats.length === 1, 800, 'task reply without successful open hook'); } catch {}
  let sawError = false; let resumed = false;
  for (let i = 0; i < 70; i += 1) {
    h.advance(500);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const s = h.client().state();
    if (s.phase === 'error' && s.status === 'Не удалось открыть сессию задачи') sawError = true;
    if (sawError && s.phase === 'listening' && s.status === 'Слышу') { resumed = true; break; }
  }
  const modeLabel = hookMode === 'absent' ? 'нет моста открытия' : 'хук вернул false';
  check('голосовая задача (' + modeLabel + '): показана ошибка, затем слух вернулся', sawError && resumed, JSON.stringify(h.client().state()));
  h.client().dispose();
}

// 21. Общий helper окна «Диалог» (кнопка карточки и автооткрытие после текста) тоже уважает false от моста.
{
  const start = source.indexOf('function openValeraSession(sessionId) {');
  const end = source.indexOf('\n}\n', start) + 3;
  const helperCode = source.slice(start, end) + '\nthis.openValeraSession = openValeraSession;';
  let called = '';
  const sb = { console: { warn() {} }, window: { __valeraOpenSession: (id) => { called = id; return false; } } };
  vm.createContext(sb);
  vm.runInNewContext(helperCode, sb, { filename: 'client-open-session-helper.js' });
  const falseResult = sb.openValeraSession('s1');
  sb.window.__valeraOpenSession = () => undefined;
  const undefinedResult = sb.openValeraSession('s2');
  check('openValeraSession: false от моста → false, иначе true', falseResult === false && undefinedResult === true && called === 's1', JSON.stringify({ falseResult, undefinedResult, called }));
}

// 22. Уточнение выбора сессии: после вопроса wake слушает короткий ответ без имени; «3» отправляется в /chat,
// после ответа kind=task сессия открывается, а прослушивание возвращается к обычному режиму по имени.
{
  const h = await makeHarness();
  const opened = [];
  h.windowObj.__valeraWorkspaceId = () => 'ws-clarify';
  h.windowObj.__valeraOpenSession = (sid) => opened.push(sid);
  h.chatReplies = [
    { ok: true, kind: 'clarify', text: 'Создать новую сессию или продолжить в существующей? Назовите номер сессии или скажите «новая».', awaitReply: true, clarificationId: 'cl-1', options: [{ kind: 'new', label: 'Новая сессия', reply: 'новая' }, { kind: 'session', label: '03 · Тест', reply: '3', number: 3, sessionId: 'session-3' }] },
    { ok: true, kind: 'task', text: 'Продолжаю работу в сессии 03.', sessionId: 'session-3', continued: true },
  ];
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'валера создай файл', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.chats.length === 1, 800, 'clarification reply'); } catch {}
  let asked = false;
  for (let i = 0; i < 50; i += 1) {
    h.advance(500);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const s = h.client().state();
    if (s.awaitingCommand === true && s.phase === 'awake' && s.paused === false) { asked = true; break; }
  }
  const askedState = h.client().state();
  check('уточнение: после вопроса wake ждёт ответ без имени 5с и не открывает сессию', asked && askedState.commandWindowMs === 5000 && opened.length === 0 && h.chats.length === 1, JSON.stringify(askedState));
  await h.feed({ ok: true, text: '3', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.chats.length === 2, 1200, 'clarification answer sent without wake name'); } catch {}
  check('ответ «3» без имени отправлен в /chat вместе с рабочей областью', h.chats[1]?.text === '3' && h.chats[1]?.workspaceId === 'ws-clarify', JSON.stringify(h.chats));
  try { await waitFor(() => opened.length === 1, 1200, 'task session auto-open after clarification'); } catch {}
  check('ответ на уточнение открыл выбранную сессию', opened[0] === 'session-3', JSON.stringify(opened));
  let followUp = false;
  for (let i = 0; i < 40; i += 1) {
    h.advance(500);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const s = h.client().state();
    if (s.phase === 'awake' && s.awaitingCommand === true && s.commandWindowMs === 5000 && !s.paused) { followUp = true; break; }
  }
  check('после задачи тоже открыто 5с окно ответа без имени', followUp && h.client().state().commandWindowMs === 5000, JSON.stringify(h.client().state()));
  h.advance(5001);
  const resetsBeforeIdle = h.resets;
  await h.feed({ ok: true, text: '', speech: false, silenceMs: 0, spoken: false });
  let normal = false;
  try { await waitFor(() => h.resets > resetsBeforeIdle && h.client().state().phase === 'listening' && h.client().state().awaitingCommand === false && !h.client().state().paused, 1200, '5s follow-up idle closes to name'); normal = true; } catch {}
  check('после 5с тишины окно закрылось, прослушивание вернулось к имени', normal, JSON.stringify(h.client().state()));
  h.client().dispose();
}


// 22. Watchdog: нет аудио-кадров 15 с в обычном listening → мягкий перезапуск AudioContext и reset.
{
  const h = await makeHarness();
  const beforeCtx = h.audioContexts; const beforeResets = h.resets;
  h.advance(16000);
  h.client().watchdogTick();
  let restarted = false;
  try { await waitFor(() => h.audioContexts > beforeCtx && h.client().state().phase === 'listening' && !h.client().state().paused, 900, 'watchdog audio restart'); restarted = true; } catch {}
  const s = h.client().state();
  check('watchdog: 15 с без аудио-кадров → пересоздан AudioContext, reset, снова Слышу', restarted && h.resets > beforeResets && s.watchdogRestarts >= 1 && s.status === 'Слышу', JSON.stringify({ restarted, beforeCtx, ctx: h.audioContexts, resets: h.resets, state: s }));
  h.client().dispose();
}

// 23. Watchdog: аудио-кадры идут, но chunk-ответы зависли >25 с → перезапуск.
{
  const h = await makeHarness();
  h.hangChunks = true;
  h.processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(0.05) } });
  try { await waitFor(() => h.chunks === 1, 500, 'hanging chunk'); } catch {}
  h.advance(26000);
  h.processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(0.05) } });
  const beforeCtx = h.audioContexts;
  h.client().watchdogTick();
  let restarted = false;
  try { await waitFor(() => h.audioContexts > beforeCtx && h.client().state().watchdogRestarts >= 1, 900, 'watchdog chunk restart'); restarted = true; } catch {}
  check('watchdog: аудио идёт, но успешных chunk-ответов нет 25 с → перезапуск', restarted, JSON.stringify(h.client().state()));
  h.client().dispose();
}

// 24. Watchdog: периодический мягкий reset в тишине после 10 минут; busy не трогает.
{
  const h = await makeHarness();
  const beforeCtx = h.audioContexts;
  h.advance(600001);
  h.client().watchdogTick();
  let restarted = false;
  try { await waitFor(() => h.audioContexts > beforeCtx && h.client().state().watchdogRestarts >= 1, 900, 'idle watchdog reset'); restarted = true; } catch {}
  check('watchdog: после 10 мин тишины в listening — периодический мягкий reset', restarted, JSON.stringify(h.client().state()));
  h.client().dispose();
}
{
  const h = await makeHarness();
  h.chatDelayMs = 300;
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'валера скажи привет', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.client().state().phase === 'busy' && !h.client().state().paused, 800, 'busy barge-in ready'); } catch {}
  const beforeCtx = h.audioContexts; const beforeResets = h.resets; const beforeRestarts = h.client().state().watchdogRestarts;
  h.advance(30000);
  h.client().watchdogTick();
  await tick();
  const s = h.client().state();
  check('watchdog: во время busy не перезапускает захват/поток', s.phase === 'busy' && h.audioContexts === beforeCtx && h.resets === beforeResets && s.watchdogRestarts === beforeRestarts, JSON.stringify(s));
  h.client().dispose();
}

// 25. Явное окончание TTS снимает busy, даже если activeAudios «застрял».
{
  const h = await makeHarness();
  h.chatReply = { ok: true, text: 'Очень длинный голосовой ответ, который проверяет завершение статуса. '.repeat(5) };
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'валера расскажи', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.client().state().status === 'Отвечаю…', 800, 'replying'); } catch {}
  const fakeAudio = { pause() {} };
  h.windowObj.__valeraWakeAudios.add(fakeAudio);
  h.windowObj.dispatchEvent(new h.Event('valera-voice-start'));
  h.advance(1000);
  h.windowObj.dispatchEvent(new h.Event('valera-voice-end'));
  h.advance(900);
  let finished = false;
  try { await waitFor(() => { const q = h.client().state(); return q.phase === 'awake' && q.awaitingCommand === true && q.commandWindowMs === 5000 && !q.paused; }, 1200, 'voice end opens 5s follow-up'); finished = true; } catch {}
  const s = h.client().state();
  check('afterReply: valera-voice-end завершает ответ за ~0.8 с и открывает 5с окно даже при застрявшем activeAudios', finished && s.status === 'Слушаю…' && s.awaitingCommand === true && s.commandWindowMs === 5000 && s.activeAudios === 1, JSON.stringify(s));
  h.windowObj.__valeraWakeAudios.delete(fakeAudio);
  h.client().dispose();
}



// 25b. После обычного ответа: 5с окно, фраза без имени; речь на 4.9с не обрывается таймером.
{
  const h = await makeHarness();
  h.chatReply = { ok: true, text: 'Готово. Что дальше?' };
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'валера скажи готово', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.chats.length === 1, 800, 'first reply'); } catch {}
  h.windowObj.dispatchEvent(new h.Event('valera-voice-start'));
  h.advance(1000);
  h.windowObj.dispatchEvent(new h.Event('valera-voice-end'));
  h.advance(900);
  let opened = false;
  try { await waitFor(() => { const s = h.client().state(); return s.phase === 'awake' && s.awaitingCommand === true && s.commandWindowMs === 5000 && !s.paused; }, 1400, '5s follow-up opens after reply'); opened = true; } catch {}
  const windowState = h.client().state();
  h.advance(4900);
  await h.feed({ ok: true, text: 'спасибо', speech: true, silenceMs: 0, spoken: true });
  h.advance(1500); // already past 5s from the start, but speech began in time
  const midSpeech = h.client().state();
  await h.feed({ ok: true, text: 'спасибо', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.chats.length === 2, 800, 'follow-up chat without name'); } catch {}
  check('после ответа: окно 5000мс; речь на 4.9с не обрезается и без имени уходит в чат',
    opened && windowState.commandWindowMs === 5000 && midSpeech.awaitingCommand === true && h.chats[1]?.text === 'спасибо',
    JSON.stringify({ opened, commandWindowMs: windowState.commandWindowMs, midSpeech: midSpeech.awaitingCommand, chats: h.chats }));
  h.client().dispose();
}

// 25c. После 5с тишины окно ответа закрывается — снова нужно имя «Валера».
{
  const h = await makeHarness();
  h.chatReply = { ok: true, text: 'Готово.' };
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'валера скажи готово', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.chats.length === 1, 800, 'reply before idle followup'); } catch {}
  h.windowObj.dispatchEvent(new h.Event('valera-voice-start'));
  h.advance(700);
  h.windowObj.dispatchEvent(new h.Event('valera-voice-end'));
  h.advance(900);
  try { await waitFor(() => { const s = h.client().state(); return s.phase === 'awake' && s.awaitingCommand === true && s.commandWindowMs === 5000 && !s.paused; }, 1400, '5s window open before idle'); } catch {}
  h.advance(5001);
  const resetsBeforeTimeout = h.resets;
  await h.feed({ ok: true, text: '', speech: false, silenceMs: 0, spoken: false });
  let timedOut = false;
  try { await waitFor(() => h.resets > resetsBeforeTimeout && h.client().state().phase === 'listening' && h.client().state().awaitingCommand === false && !h.client().state().paused, 1200, '5s follow-up timeout to wake name'); timedOut = true; } catch {}
  check('после 5с тишины окно ответа закрылось — обычное ожидание имени', timedOut, JSON.stringify(h.client().state()));
  h.client().dispose();
}

// 26. Клик по busy-плашке прерывает запрос, статус возвращается в слух; поздний ответ игнорируется.
{
  const h = await makeHarness();
  h.chatDelayMs = 400;
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'валера длинный ответ', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.chats.length === 1 && h.client().state().phase === 'busy', 500, 'busy for interrupt'); } catch {}
  const click = (h.badge.listeners.click || [])[0];
  if (click) click({ preventDefault() {}, stopPropagation() {} });
  let listening = false;
  try { await waitFor(() => h.client().state().phase === 'listening' && !h.client().state().paused, 900, 'badge interrupt'); listening = true; } catch {}
  await new Promise((resolve) => setTimeout(resolve, 480));
  const s = h.client().state();
  check('клик по «Думаю…/Отвечаю…» прерывает запрос и возвращает «Слышу»; поздний ответ не возвращает busy', listening && s.phase === 'listening' && s.status === 'Слышу' && s.paused === false, JSON.stringify(s));
  h.client().dispose();
}

// 27. Голосовое «Валера» во время thinking (без TTS) прерывает и переводит в «Слушаю…».
{
  const h = await makeHarness();
  h.chatDelayMs = 400;
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  await h.feed({ ok: true, text: 'валера длинный ответ', speech: false, silenceMs: 900, spoken: true });
  try { await waitFor(() => h.chats.length === 1 && h.client().state().phase === 'busy' && !h.client().state().paused, 800, 'barge-in listening ready'); } catch {}
  await h.feed({ ok: true, text: 'валера', speech: true, silenceMs: 0, spoken: true });
  let awake = false;
  try { await waitFor(() => h.client().state().phase === 'awake' && h.client().state().status === 'Слушаю…' && !h.client().state().paused, 900, 'voice barge-in awake'); awake = true; } catch {}
  await new Promise((resolve) => setTimeout(resolve, 480));
  const s = h.client().state();
  check('голосовое «Валера» во время thinking прерывает ответ, переводит в «Слушаю…», поздний ответ игнорируется', awake && s.phase === 'awake' && s.status === 'Слушаю…' && s.paused === false, JSON.stringify(s));
  h.client().dispose();
}

// 28. Локальный голос: скрытая при загрузке страница всё равно узнаёт local:true; показ не запускает старый wake.
{
  const h = await makeHarness({ documentHidden: true, localVoice: true, expectDisabled: true });
  await new Promise((resolve) => setTimeout(resolve, 40));
  h.document.hidden = false;
  for (const fn of [...(h.windowListeners.visibilitychange || [])]) fn({ type: 'visibilitychange' });
  await new Promise((resolve) => setTimeout(resolve, 90));
  const st = h.client().state();
  check('local voice: hidden-at-load + показ не запускает старый wake', h.statusChecks > 0 && h.getUserMediaCalls === 0 && h.audioContexts === 0 && st.phase === 'local' && st.running === false, JSON.stringify({ statusChecks: h.statusChecks, calls: h.getUserMediaCalls, phase: st.phase, running: st.running }));
  h.client().dispose();
}

// 29. Локальный голос: wake был выключен при загрузке, затем включён — старый захват не стартует.
{
  const h = await makeHarness({ initialStorage: { 'valera.enabled.v1': '0' }, localVoice: true, expectDisabled: true });
  await new Promise((resolve) => setTimeout(resolve, 40));
  h.control().setEnabled(true);
  await new Promise((resolve) => setTimeout(resolve, 90));
  const st = h.client().state();
  check('local voice: включение тумблера не запускает старый wake', h.statusChecks > 0 && h.getUserMediaCalls === 0 && h.audioContexts === 0 && st.phase === 'local' && st.running === false, JSON.stringify({ statusChecks: h.statusChecks, calls: h.getUserMediaCalls, phase: st.phase, running: st.running }));
  h.client().dispose();
}

// 30. Локальный голос: плашка готовности под аватаром показывает реальные состояния.
{
  const h = await makeHarness({ localVoice: true, expectDisabled: true, voiceStatus: { phase: 'ready', activity: 'listening' } });
  try {
    await waitFor(() => h.client() && h.client().state().phase === 'local' && h.badge.textContent === 'Слышу' && h.badge.style.display === 'inline-flex', 900, 'local badge listening');
    const st0 = h.client().state();
    const ctl0 = h.control().status();
    check('local voice: плашка под аватаром видима и показывает «Слышу»', st0.phase === 'local' && h.badge.textContent === 'Слышу' && h.badge.style.display === 'inline-flex' && ctl0.text === 'Слышу' && h.badge.dataset.phase === 'listening', JSON.stringify({ text: h.badge.textContent, display: h.badge.style.display, status: ctl0, phase: st0.phase }));
    const sequence = [h.badge.textContent];
    h.voiceStatus = { phase: 'ready', activity: 'awake' };
    await waitFor(() => h.badge.textContent === 'Слушаю…', 1500, 'local badge awake');
    sequence.push(h.badge.textContent);
    h.voiceStatus = { phase: 'ready', activity: 'thinking' };
    await waitFor(() => h.badge.textContent === 'Думаю…', 1500, 'local badge thinking');
    sequence.push(h.badge.textContent);
    const thinking = h.client().state();
    h.voiceStatus = { phase: 'ready', activity: 'replying' };
    await waitFor(() => h.badge.textContent === 'Отвечаю…', 1500, 'local badge replying');
    sequence.push(h.badge.textContent);
    const replying = h.client().state();
    h.voiceStatus = { phase: 'ready', activity: 'listening' };
    await waitFor(() => h.badge.textContent === 'Слышу', 1500, 'local badge back to listening');
    sequence.push(h.badge.textContent);
    check('local voice: плашка проходит Слушаю… → Думаю… → Отвечаю… → снова Слышу', sequence.join(' → ') === 'Слышу → Слушаю… → Думаю… → Отвечаю… → Слышу' && thinking.localPhase === 'busy' && thinking.localBusyStage === 'thinking' && replying.localBusyStage === 'replying', sequence.join(' → '));
    h.voiceStatus = { phase: 'error', activity: 'error', lastError: 'Voice process exited' };
    await waitFor(() => h.badge.textContent === 'Голос недоступен', 1500, 'local badge error');
    const errorStatus = h.control().status();
    check('local voice: ошибка процесса показывается как «Голос недоступен»', errorStatus.phase === 'error' && errorStatus.text === 'Голос недоступен' && errorStatus.detail.includes('Voice process exited'), JSON.stringify(errorStatus));
    const wakeBefore = h.client().state().wakeEnabled;
    for (const fn of (h.badge.listeners.click || [])) fn({ preventDefault() {}, stopPropagation() {} });
    await waitFor(() => h.client().state().wakeEnabled === !wakeBefore && h.badge.dataset.phase === 'wake-off' && h.badge.textContent === 'Голосовое имя выключено', 700, 'local badge wake-off');
    const offState = { wake: h.client().state().wakeEnabled, text: h.badge.textContent, phase: h.badge.dataset.phase, status: h.control().status() };
    check('local voice: клик по плашке выключает голосовое имя, меняет текст и индикатор, не запускает микрофон', offState.wake === false && offState.text === 'Голосовое имя выключено' && offState.phase === 'wake-off' && offState.status.wakeEnabled === false && offState.status.phase === 'wake-off' && offState.status.hearing === false && h.wakePosts.some((p) => p.enabled === false) && h.getUserMediaCalls === 0 && h.audioContexts === 0, JSON.stringify({ wakeBefore, offState, posts: h.wakePosts, calls: h.getUserMediaCalls, audioContexts: h.audioContexts }));
    for (const fn of (h.badge.listeners.click || [])) fn({ preventDefault() {}, stopPropagation() {} });
    await waitFor(() => h.client().state().wakeEnabled === true && h.badge.dataset.phase !== 'wake-off', 700, 'local badge wake-on');
    const onState = { wake: h.client().state().wakeEnabled, text: h.badge.textContent, phase: h.badge.dataset.phase, status: h.control().status() };
    check('local voice: повторный клик включает голосовое имя обратно', onState.wake === true && onState.status.wakeEnabled === true && onState.phase === 'error' && onState.text === 'Голос недоступен' && h.wakePosts.at(-1)?.enabled === true && h.getUserMediaCalls === 0 && h.audioContexts === 0, JSON.stringify({ onState, posts: h.wakePosts }));
  } finally { h.client().dispose(); }
}

// 31. Локальный голос + старый выключенный тумблер wake: плашка «Слышу» не зависит от него, статус не залипает ON.
{
  const h = await makeHarness({ localVoice: true, expectDisabled: true, initialStorage: { 'valera.wake.enabled.v2': '0' }, voiceStatus: { phase: 'ready', activity: 'listening' } });
  try {
    await waitFor(() => h.client() && h.badge.textContent === 'Голосовое имя выключено' && h.badge.style.display === 'inline-flex' && h.wakePosts.some((p) => p.enabled === false), 900, 'local badge wake off persisted');
    const st = h.client().state();
    const ctl = h.control().status();
    check('local voice: сохранённое выключение голосового имени применяется к локальному голосу и показывает «выключено»', st.wakeEnabled === false && ctl.wakeEnabled === false && ctl.phase === 'wake-off' && ctl.hearing === false && ctl.text === 'Голосовое имя выключено' && h.badge.textContent === 'Голосовое имя выключено' && h.badge.dataset.phase === 'wake-off' && h.wakePosts.some((p) => p.enabled === false), JSON.stringify({ wakeState: st.wakeEnabled, wakeStatus: ctl.wakeEnabled, text: ctl.text, phase: h.badge.dataset.phase, posts: h.wakePosts }));
  } finally { h.client().dispose(); }
}

const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
process.exit(failed.length ? 1 : 0);