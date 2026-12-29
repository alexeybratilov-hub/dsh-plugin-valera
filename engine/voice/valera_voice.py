"""Valera local voice loop: microphone -> GigaAM v3 -> DSH Valera -> Silero v5_6_ru -> speakers.

The process is started and stopped by lib/valera-voice-host.js. All speech stays on the
laptop; the only network step after models are downloaded is the call to Valera's
existing cloud LLM through DSH. The bridge at VALERA_VOICE_BRIDGE_URL is loopback-only.
"""
from __future__ import annotations

import asyncio
import json
import math
import os
import sys
import threading
import time

from loguru import logger

# Keep spoken text out of normal logs: DEBUG must be requested explicitly for diagnostics.
logger.remove()
logger.add(sys.stderr, level=os.environ.get('VALERA_VOICE_LOG_LEVEL', 'INFO').upper())

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, '.cache')
for _cache_dir in (os.path.join(CACHE, 'gigaam'), os.path.join(CACHE, 'huggingface')):
    os.makedirs(_cache_dir, exist_ok=True)
os.environ.setdefault('HF_HOME', os.path.join(CACHE, 'huggingface'))

SILERO_MODEL_ID = 'v5_6_ru'
SILERO_SPEAKERS = ('aidar', 'baya', 'kseniya', 'xenia', 'eugene')
VAD_STOP_SECS = 0.2
# «Режим диалога»: сколько секунд после реплики Валеры принимать продолжение без имени.
# 0 (по умолчанию) — выключен: следующий диалог начинается только с «Валера».
DIALOGUE_MODE_MAX_SECS = 60.0


def emit(marker: str, **payload) -> None:
    """Single-line protocol message read by the Node host (ASCII marker + JSON)."""
    print(marker, json.dumps(payload, ensure_ascii=False), flush=True)


def env_device(name: str):
    raw = os.environ.get(name, '').strip()
    if raw == '':
        return None
    try:
        return int(raw)
    except ValueError:
        logger.warning(f'{name}={raw!r} is not an integer; using the system default')
        return None


def env_dialogue_mode_seconds() -> float:
    """Dialogue-mode window in seconds from the host env; 0 means name-only."""
    raw = os.environ.get('VALERA_VOICE_DIALOGUE_MODE_SECS', '').strip()
    if raw == '':
        return 0.0
    try:
        value = float(raw)
    except ValueError:
        logger.warning(f'VALERA_VOICE_DIALOGUE_MODE_SECS={raw!r} is not a number; dialogue mode disabled')
        return 0.0
    if not math.isfinite(value):
        return 0.0
    return max(0.0, min(DIALOGUE_MODE_MAX_SECS, value))


def build_normalizer():
    """Russian numbers/dates/abbreviations; stress marks are optional via env."""
    from pipecat_ru.text import RussianTextNormalizer, StressMarker

    if os.environ.get('VALERA_VOICE_STRESS', '0') == '1':
        try:
            return RussianTextNormalizer(stress=StressMarker('plus'))
        except Exception as exc:  # ruaccent is optional; keep the base normalizer
            logger.warning(f'stress marker unavailable: {exc}')
    return RussianTextNormalizer()


def preload_models():
    """Load both local models before the microphone is opened, so READY is truthful."""
    from pipecat_ru.stt.gigaam import load_gigaam_model
    from pipecat_ru.tts.silero import load_silero_tts

    source = os.environ.get('VALERA_VOICE_GIGAAM_SOURCE', 'auto')
    logger.info('loading GigaAM v3 on CPU...')
    stt_model = load_gigaam_model('v3_e2e_rnnt', source=source, device='cpu', download_root=os.path.join(CACHE, 'gigaam'))
    logger.info('loading Silero ' + SILERO_MODEL_ID + ' on CPU...')
    tts_model = load_silero_tts(SILERO_MODEL_ID, device='cpu')
    return stt_model, tts_model


def build_user_params():
    """User-turn settings: Russian backchannel/smart-turn plus half-duplex while Valera speaks."""
    from pipecat.audio.vad.silero import SileroVADAnalyzer
    from pipecat.audio.vad.vad_analyzer import VADParams
    from pipecat.processors.aggregators.llm_response_universal import LLMUserAggregatorParams
    from pipecat.turns.user_mute import AlwaysUserMuteStrategy
    from pipecat_ru.turns import russian_user_turn_strategies

    return LLMUserAggregatorParams(
        vad_analyzer=SileroVADAnalyzer(params=VADParams(stop_secs=VAD_STOP_SECS)),
        user_turn_strategies=russian_user_turn_strategies(vad_stop_secs=VAD_STOP_SECS),
        # While Valera speaks, VAD/transcripts/input are muted: her own speaker echo
        # must never interrupt TTS. The wake gate separately listens for her name.
        user_mute_strategies=[AlwaysUserMuteStrategy()],
    )


def build_pipeline(*, stt_model, tts_model, bridge_url: str, bridge_token: str, wake_recognizer=None):
    from pipecat.pipeline.pipeline import Pipeline
    from pipecat.pipeline.task import PipelineParams, PipelineTask
    from pipecat.processors.aggregators.llm_context import LLMContext
    from pipecat.processors.aggregators.llm_response_universal import LLMContextAggregatorPair
    from pipecat.services.openai.llm import OpenAILLMService
    from pipecat.transports.local.audio import LocalAudioTransport, LocalAudioTransportParams
    from pipecat_ru.stt.gigaam import GigaAMSTTService, GigaAMTranscriber
    from pipecat_ru._audio import pcm16_to_float
    from pipecat_ru.tts.silero import SileroTTSService
    from wake_gate import EchoTextTap, WakeSession, ValeraWakeGate, create_wake_recognizer, create_wake_vad

    speaker = os.environ.get('VALERA_VOICE_SPEAKER', 'aidar').strip().lower()
    if speaker not in SILERO_SPEAKERS:
        raise ValueError(f'unknown Silero speaker: {speaker!r}')
    model_id = os.environ.get('VALERA_VOICE_MODEL', SILERO_MODEL_ID).strip() or SILERO_MODEL_ID
    if model_id != SILERO_MODEL_ID:
        raise ValueError(f'only Silero {SILERO_MODEL_ID} is allowed, got {model_id!r}')
    if wake_recognizer is None:
        wake_recognizer = create_wake_recognizer()

    transport = LocalAudioTransport(LocalAudioTransportParams(
        audio_in_enabled=True,
        audio_out_enabled=True,
        input_device_index=env_device('VALERA_VOICE_INPUT_DEVICE'),
        output_device_index=env_device('VALERA_VOICE_OUTPUT_DEVICE'),
    ))

    stt = GigaAMSTTService(model=stt_model, source=os.environ.get('VALERA_VOICE_GIGAAM_SOURCE', 'auto'), device='cpu')

    # Accurate second opinion for ambiguous short wake utterances: the
    # streaming wake recognizer clips or drops stop words ("Валера, стоп" ->
    # "валера сто", "Валера, всё" -> "валера"). GigaAM checks the same PCM only
    # when the quick result is ambiguous, so ordinary commands stay on the fast
    # path. It reuses the already loaded STT model in a worker thread.
    stop_transcriber = GigaAMTranscriber(stt_model)

    async def verify_stop_audio(pcm16: bytes) -> str:
        return await asyncio.to_thread(stop_transcriber.transcribe, pcm16_to_float(pcm16))

    llm = OpenAILLMService(
        api_key=bridge_token,
        base_url=bridge_url,
        settings=OpenAILLMService.Settings(model=os.environ.get('VALERA_VOICE_BRIDGE_MODEL', 'valera')),
    )

    # RussianTextNormalizer turns 15.03.2025 в 14:30 into spoken words. SileroTTSService
    # installs RussianTextAggregator and the Russian normalizer on its text transforms.
    normalizer = build_normalizer()
    tts = SileroTTSService(
        speaker=speaker,
        model_id=model_id,
        silero_sample_rate=48000,
        device='cpu',
        model=tts_model,
        normalizer=normalizer,
    )

    context = LLMContext([
        {'role': 'system', 'content': 'Голосовой интерфейс Валеры. Отвечай по-русски кратко и разговорно; личность, память и инструменты Валеры находятся в DSH.'},
    ])
    user_params = build_user_params()
    aggregators = LLMContextAggregatorPair(context, user_params=user_params)
    user_aggregator = aggregators.user()
    tts_text_state = {'text': ''}
    last_activity = {'value': ''}

    def publish_activity(activity: str) -> None:
        if activity == last_activity['value']:
            return
        last_activity['value'] = activity
        emit('VALERA_VOICE_STATE', activity=activity)

    dialogue_mode_seconds = env_dialogue_mode_seconds()
    wake_session = WakeSession(tts_text_state=tts_text_state, followup_timeout=dialogue_mode_seconds)
    wake_enabled = os.environ.get('VALERA_VOICE_WAKE_ENABLED', '1').strip().lower() not in ('0', 'false', 'off', 'no')
    wake_gate = ValeraWakeGate(
        vad=create_wake_vad(),
        recognizer=wake_recognizer,
        tts_text_state=tts_text_state,
        session=wake_session,
        # Interruption must originate from the user aggregator: while it is
        # muted by AlwaysUserMuteStrategy it swallows InterruptionFrame from
        # an upstream processor, so a wake-gate broadcast would not stop TTS.
        interruption_target=user_aggregator,
        on_activity=publish_activity,
        stop_verifier=verify_stop_audio,
        wake_enabled=wake_enabled,
    )
    echo_tap = EchoTextTap(tts_text_state)

    pipeline = Pipeline([
        transport.input(),
        wake_gate,
        stt,
        user_aggregator,
        llm,
        echo_tap,
        tts,
        transport.output(),
        aggregators.assistant(),
    ])
    task = PipelineTask(
        pipeline,
        params=PipelineParams(enable_metrics=True, audio_in_sample_rate=16000, audio_out_sample_rate=24000),
        idle_timeout_secs=None,
    )

    @task.event_handler('on_pipeline_started')
    async def on_started(*args, **kwargs):
        emit('VALERA_VOICE_READY', preset=speaker, model=model_id)
        publish_activity('listening')

    @task.event_handler('on_pipeline_error')
    async def on_error(*args, **kwargs):
        detail = ''
        try:
            detail = str(args[1] if len(args) > 1 else kwargs)[:600]
        except Exception:
            detail = 'unknown pipeline error'
        emit('VALERA_VOICE_ERROR', error=detail)

    @task.event_handler('on_pipeline_finished')
    async def on_finished(*args, **kwargs):
        emit('VALERA_VOICE_STOPPED')

    return task, speaker, wake_gate


async def run() -> int:
    bridge_url = os.environ.get('VALERA_VOICE_BRIDGE_URL', '').strip()
    bridge_token = os.environ.get('VALERA_VOICE_BRIDGE_TOKEN', '').strip()
    if not bridge_url or not bridge_token:
        emit('VALERA_VOICE_ERROR', error='VALERA_VOICE_BRIDGE_URL/TOKEN not set')
        return 2
    speaker = os.environ.get('VALERA_VOICE_SPEAKER', 'aidar').strip().lower()
    if speaker not in SILERO_SPEAKERS:
        emit('VALERA_VOICE_ERROR', error=f'unknown speaker {speaker!r}')
        return 2

    from pipecat.pipeline.runner import PipelineRunner

    stt_model, tts_model = await asyncio.to_thread(preload_models)
    from wake_gate import create_wake_recognizer
    wake_recognizer = await asyncio.to_thread(create_wake_recognizer)
    task, speaker, wake_gate = build_pipeline(stt_model=stt_model, tts_model=tts_model, bridge_url=bridge_url, bridge_token=bridge_token, wake_recognizer=wake_recognizer)
    logger.info(f'voice pipeline starting: speaker={speaker}, model={SILERO_MODEL_ID}, bridge={bridge_url}')

    # Проактивные объявления (подтверждения/уточнения) приходят JSON-строками
    # из Node-хоста через stdin и ставятся в тот же TTS-пайплайн как отдельная
    # реплика, не попадая в контекст диалога.
    loop = asyncio.get_running_loop()
    control_queue: asyncio.Queue = asyncio.Queue()

    def read_control_stdin() -> None:
        try:
            for line in sys.stdin:
                loop.call_soon_threadsafe(control_queue.put_nowait, line)
        except Exception:
            pass
        finally:
            try:
                loop.call_soon_threadsafe(control_queue.put_nowait, None)
            except Exception:
                pass

    threading.Thread(target=read_control_stdin, name='valera-voice-control', daemon=True).start()

    async def control_loop() -> None:
        from pipecat.frames.frames import TTSSpeakFrame

        while True:
            line = await control_queue.get()
            if line is None:
                return
            line = line.strip()
            if not line:
                continue
            try:
                message = json.loads(line)
            except Exception:
                continue
            if not isinstance(message, dict):
                continue
            if message.get('type') == 'wake':
                enabled = message.get('enabled')
                if isinstance(enabled, bool):
                    wake_gate.set_wake_enabled(enabled)
                continue
            if message.get('type') == 'config':
                raw_seconds = message.get('dialogueModeSeconds')
                if isinstance(raw_seconds, (int, float)) and not isinstance(raw_seconds, bool) and math.isfinite(raw_seconds):
                    wake_gate.session.set_followup_timeout(max(0.0, min(DIALOGUE_MODE_MAX_SECS, float(raw_seconds))), time.monotonic())
                continue
            if message.get('type') != 'speak':
                continue
            text = message.get('text')
            if not isinstance(text, str):
                continue
            text = ' '.join(text.split()).strip()[:2000]
            if not text:
                continue
            try:
                # Проактивное объявление не открывает 5-секундное окно без имени:
                # после него следующий диалог начинается только с «Валера».
                wake_gate.expect_proactive_speech()
                await task.queue_frame(TTSSpeakFrame(text=text, append_to_context=False))
            except Exception as exc:
                logger.warning(f'proactive speak failed: {exc}')

    control_task = asyncio.create_task(control_loop())
    try:
        runner = PipelineRunner(handle_sigint=True)
        await runner.run(task)
    finally:
        control_task.cancel()
        try:
            await control_task
        except asyncio.CancelledError:
            pass
    return 0


def main() -> int:
    try:
        return asyncio.run(run())
    except KeyboardInterrupt:
        return 0
    except Exception as exc:
        emit('VALERA_VOICE_ERROR', error=(type(exc).__name__ + ': ' + str(exc))[:800])
        logger.exception('voice pipeline failed')
        return 1


if __name__ == '__main__':
    sys.exit(main())
