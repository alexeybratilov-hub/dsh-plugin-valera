/**
 * Silero-only TTS catalog for Valera.
 *
 * There is exactly one voice provider: Silero TTS (v5_6_ru). The old Edge and
 * DeepSeek providers are intentionally not part of this module.
 */
export const SILERO_PROVIDER_ID = 'silero';
export const SILERO_MODEL_ID = 'v5_6_ru';
export const SILERO_DEFAULT_SPEAKER = 'aidar';
export const SILERO_SPEAKERS = Object.freeze([
  Object.freeze({ id: 'aidar', name: 'Айдар', tag: 'низкий мужской' }),
  Object.freeze({ id: 'baya', name: 'Бая', tag: 'тёплый женский' }),
  Object.freeze({ id: 'kseniya', name: 'Ксения', tag: 'спокойный женский' }),
  Object.freeze({ id: 'xenia', name: 'Ксения (alt)', tag: 'мягкий женский' }),
  Object.freeze({ id: 'eugene', name: 'Евгений', tag: 'ровный мужской' }),
]);
const SPEAKER_IDS = new Set(SILERO_SPEAKERS.map((s) => s.id));

/** Old settings → closest Silero timbre. Unknown values land on the male default. */
const LEGACY_VOICES = new Map([
  ['deepseek/tide', 'aidar'],
  ['deepseek/stella', 'baya'],
  ['edge/ru-RU-DmitryNeural', 'aidar'],
  ['edge/ru-RU-SvetlanaNeural', 'baya'],
  ['edge/zh-CN-XiaoyiNeural', 'baya'],
  ['edge/zh-CN-XiaoxiaoNeural', 'baya'],
  ['edge/zh-CN-YunxiNeural', 'aidar'],
  ['edge/zh-CN-YunjianNeural', 'aidar'],
]);

export function sileroVoiceId(speaker) {
  return SILERO_PROVIDER_ID + '/' + (SPEAKER_IDS.has(speaker) ? speaker : SILERO_DEFAULT_SPEAKER);
}

/** Accepts any old or new setting and returns one of the five Silero speaker ids. */
export function resolveSileroSpeaker(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw === '') return SILERO_DEFAULT_SPEAKER;
  const bare = raw.includes('/') ? raw.slice(raw.indexOf('/') + 1) : raw;
  if (SPEAKER_IDS.has(bare) && (!raw.includes('/') || raw.startsWith(SILERO_PROVIDER_ID + '/'))) return bare;
  return LEGACY_VOICES.get(raw) || (SPEAKER_IDS.has(raw) ? raw : SILERO_DEFAULT_SPEAKER);
}

export function migrateVoiceName(value) {
  const from = typeof value === 'string' ? value.trim() : '';
  const to = sileroVoiceId(resolveSileroSpeaker(from));
  return { from, to, changed: from !== to };
}

export function listSileroVoices() {
  return SILERO_SPEAKERS.map((s) => ({ id: sileroVoiceId(s.id), name: s.name, tag: s.tag }));
}

export function listSileroCatalog() {
  return { providers: [{ id: SILERO_PROVIDER_ID, name: 'Silero TTS', voices: listSileroVoices() }] };
}

/**
 * Descriptor for the legacy voice-provider registry. It keeps /voice/voices and
 * the settings UI on Silero-only, while synthesis itself is owned by the local
 * pipecat voice process.
 */
export function createSileroVoiceProvider() {
  return {
    id: SILERO_PROVIDER_ID,
    name: 'Silero TTS',
    voices: SILERO_SPEAKERS.map((s) => ({ id: s.id, name: s.name, tag: s.tag })),
    format: 'wav',
    timeoutMs: 180000,
    async synthesize() {
      throw new Error('Silero TTS озвучивает через локальный голосовой процесс Валеры');
    },
  };
}
