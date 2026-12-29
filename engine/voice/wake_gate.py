"""Wake-word activation for Valera's local pipecat pipeline.

Valera only reacts after hearing her name. The acoustic detector is the same
approach that worked in dsh-plugin-valera 1.4.0: Silero VAD segments speech and
a streaming sherpa-onnx Russian zipformer transcribes just the utterance; the
transcript is matched against 'валера' with the same tolerant normalization.

The gate sits in front of the GigaAM STT service and decides whether audio is
forwarded downstream. While Valera speaks it keeps listening only for her name
(to stop the reply) and ignores her own TTS echo.

A whole-utterance stop phrase with the wake word ("Валера, стоп", "Валера,
хватит", ...), or a bare stop phrase right after the wake word, ends the dialog
silently: TTS and the pending reply are cancelled, no transcript is forwarded to
the LLM and no 5-second follow-up window opens. Only "Валера" brings her back.
"""
from __future__ import annotations

import inspect
import os
import re
import time
from collections import deque
from typing import Any

from loguru import logger

WAKE_WORD = 'валера'
WAKE_SAMPLE_RATE = 16000
PREROLL_SECS = 0.45
COOLDOWN_SECS = 0.4
# После окончания речи Валеры ещё 5 секунд принимаем фразу без имени.
FOLLOW_UP_SECS = 5.0
# Stop commands end the dialog; the name alone only interrupts speech and waits
# for a command. Only a whole utterance made of these words counts, so
# "расскажи про стоп-кран" or "хватит ли денег" are never stop commands.
STOP_WORDS = (
    'стоп', 'хватит', 'достаточно', 'замолчи', 'помолчи', 'тихо',
    'перестань', 'прекрати', 'отбой', 'всё',
)
STOP_PHRASES = (
    'на этом всё', 'всё на этом', 'на этом хватит', 'хватит на этом',
    'не слушай', 'хватит слушать', 'перестань слушать', 'прекрати слушать',
)
# Polite/filler words that may surround a stop phrase without changing it.
# They are recognised by raw spelling before normalization: ASR hears "ну" as
# "но", while the preposition "на" in "на этом всё" must not be dropped.
STOP_FILLERS = (
    'пожалуйста', 'пожалуста', 'пажалуйста', 'пажалуста', 'пожалуйсто',
    'ну', 'но', 'уже', 'ужи', 'же', 'ладно',
)
WAKE_MODEL_FILES = ('encoder.int8.onnx', 'decoder.onnx', 'joiner.int8.onnx', 'tokens.txt')


def normalize_speech(text: str) -> str:
    """Normalize Russian ASR tokens the same way the 1.4.0 wake client did."""
    value = str(text or '').lower().replace('ё', 'е')
    value = re.sub(r'[^\w\s]', ' ', value, flags=re.UNICODE)
    # Normalize о→а and ы→и (the tolerant matching used in 1.4.0).
    value = re.sub('[оа]', 'а', value)
    value = re.sub('[ыи]', 'и', value)
    return ' '.join(value.split())


def edit_distance(a: str, b: str) -> int:
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[-1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def _clean_rest(value: str) -> str:
    return re.sub(r'^[\s,.:;!?—-]+|[\s,.:;!?—-]+$', '', str(value or '')).strip()


def wake_match(text: str) -> dict[str, Any]:
    """Return {'hit': bool, 'rest': text-after-name} using the old tolerant matcher."""
    raw = str(text or '').strip()
    if not raw:
        return {'hit': False, 'rest': ''}
    # Match word runs in the original text, not whitespace-split raw tokens:
    # 'Валера,скажи привет' must keep 'скажи привет' as the command rest.
    for match in re.finditer(r'[^\W_]+', raw, flags=re.UNICODE):
        token = normalize_speech(match.group())
        if edit_distance(token, WAKE_WORD) <= 1:
            return {'hit': True, 'rest': _clean_rest(raw[match.end():])}
    return {'hit': False, 'rest': ''}


def _raw_words(text: str) -> list[str]:
    return re.findall(r'[^\W_]+', str(text or ''), flags=re.UNICODE)


def _speech_tokens(text: str) -> list[str]:
    """Normalized word tokens of an utterance (same normalization as wake_match)."""
    return [normalize_speech(word) for word in _raw_words(text)]


_STOP_UNITS = frozenset(tuple(normalize_speech(phrase).split()) for phrase in (*STOP_WORDS, *STOP_PHRASES))
_STOP_UNITS_BY_LEN: dict[int, frozenset[tuple[str, ...]]] = {}
for _unit in _STOP_UNITS:
    _STOP_UNITS_BY_LEN[len(_unit)] = _STOP_UNITS_BY_LEN.get(len(_unit), frozenset()) | {_unit}
_STOP_FILLER_WORDS = frozenset(word.lower().replace('ё', 'е') for word in STOP_FILLERS)


def _stop_core_tokens(words: list[str]) -> list[str]:
    """Normalized words of a candidate stop phrase without politeness fillers."""
    tokens: list[str] = []
    for word in words:
        if word.lower().replace('ё', 'е') in _STOP_FILLER_WORDS:
            continue
        tokens.extend(normalize_speech(word).split())
    return tokens


def _unit_matches(unit: tuple[str, ...], tokens: list[str]) -> bool:
    if len(unit) != len(tokens):
        return False
    if unit == tuple(tokens):
        return True
    # The streaming recognizer clips the last sound of an utterance: "стоп"
    # comes back as "сто", "хватит" as "хвати". Only the last letter of the
    # last word of a stop unit may be missing; nothing else is forgiven.
    if unit[:-1] != tuple(tokens[:-1]):
        return False
    last_unit, last_token = unit[-1], tokens[-1]
    return len(last_unit) == len(last_token) + 1 and last_unit.startswith(last_token)


def _is_stop_tokens(tokens: list[str]) -> bool:
    """True when the tokens consist only of stop words/phrases (plus fillers)."""
    if not tokens:
        return False
    reachable = [False] * (len(tokens) + 1)
    reachable[0] = True
    for start in range(len(tokens)):
        if not reachable[start]:
            continue
        for size, units in _STOP_UNITS_BY_LEN.items():
            if start + size > len(tokens):
                continue
            piece = tokens[start:start + size]
            if any(_unit_matches(unit, piece) for unit in units):
                reachable[start + size] = True
    return reachable[-1]


def stop_match(text: str) -> bool:
    """True when the whole utterance is a stop phrase, e.g. 'хватит, пожалуйста'."""
    return _is_stop_tokens(_stop_core_tokens(_raw_words(text)))


def wake_stop_match(text: str) -> dict[str, Any]:
    """Match the wake word plus a stop phrase in any order: 'Валера, стоп'.

    Returns {'hit': bool, 'rest': normalized words other than the wake word}.
    The wake word is required: a bare 'стоп'/'хватит' is never a stop command.
    A clipped last sound of the stop word is tolerated ("валера сто").
    """
    words = _raw_words(text)
    wake_index = None
    for index, word in enumerate(words):
        if edit_distance(normalize_speech(word), WAKE_WORD) <= 1:
            wake_index = index
            break
    if wake_index is None:
        return {'hit': False, 'rest': ''}
    rest_words = words[:wake_index] + words[wake_index + 1:]
    rest = ' '.join(normalize_speech(word) for word in rest_words)
    return {'hit': _is_stop_tokens(_stop_core_tokens(rest_words)), 'rest': rest}


class WakeSession:
    """Pure mode machine: sleeping / armed / active / followup / speaking.

    sleeping: only the wake detector listens; audio never reaches STT/LLM.
    armed:    name was heard alone; the next utterance is the command.
    active:   the dialog is open: a command went to STT / LLM.
    followup: reply ended; 5s window accepts a phrase without the wake word.
    speaking: Valera is talking; only the name may interrupt her.

    The gate stages the open dialog's audio (armed / active / followup) through
    its own recognizer before forwarding it to STT. A stop phrase therefore
    puts the machine straight to 'sleeping' and its audio is not forwarded to
    STT/LLM: no reply is generated, no 5-second follow-up window is opened.
    """

    def __init__(self, *, tts_text_state: dict[str, str] | None = None,
                 armed_timeout: float = 12.0, active_timeout: float = 60.0,
                 cooldown: float = COOLDOWN_SECS, followup_timeout: float = FOLLOW_UP_SECS):
        self.tts_text_state = tts_text_state if tts_text_state is not None else {'text': ''}
        self.armed_timeout = armed_timeout
        self.active_timeout = active_timeout
        self.cooldown = cooldown
        self.followup_timeout = max(0.0, float(followup_timeout))
        self.mode = 'sleeping'
        self._armed_until = 0.0
        self._active_until = 0.0
        self._followup_until = 0.0
        self._ignore_until = 0.0

    def _sleep(self, now: float, *, guard: float = 0.0) -> None:
        """End the dialog: only a new wake word may activate Valera again."""
        self.mode = 'sleeping'
        self._armed_until = 0.0
        self._active_until = 0.0
        self._followup_until = 0.0
        if guard > 0:
            # Short echo cooldown: the tail of the cancelled reply must not be
            # taken for a fresh wake word.
            self._ignore_until = max(self._ignore_until, now + guard)

    def should_forward_audio(self) -> bool:
        return self.mode in ('armed', 'active', 'followup')

    def followup_ready(self, now: float) -> bool:
        """True once the short echo cooldown after BotStoppedSpeakingFrame passed."""
        return self.mode == 'followup' and now >= self._ignore_until

    def on_followup_audio(self, now: float, voiced: bool) -> bool:
        """Allow a follow-up frame; voice in the window keeps the window open."""
        if self.mode != 'followup' or now < self._ignore_until:
            return False
        if voiced:
            self._followup_until = now + self.followup_timeout
        return True

    def mark_command_audio(self, now: float) -> bool:
        """In armed mode, first real speech extends the wait for the command.

        The mode stays 'armed' until the utterance has been recognized: a bare
        stop phrase right after the name ('Валера' ... 'стоп') must put the
        machine to sleep, not open a dialog. The longer active window rules out
        losing a slowly spoken command to the short 12s wait-for-the-name gap.
        """
        if self.mode != 'armed':
            return False
        self._armed_until = now + self.active_timeout
        return True

    def on_utterance(self, text: str, now: float) -> str:
        if self.mode == 'sleeping':
            if now < self._ignore_until:
                return 'ignore'
            match = wake_match(text)
            if not match['hit']:
                return 'ignore'
            if wake_stop_match(text)['hit']:
                self._sleep(now)
                return 'stop_silent'
            if match['rest']:
                self.mode = 'active'
                self._active_until = now + self.active_timeout
                return 'forward_and_active'
            self.mode = 'armed'
            self._armed_until = now + self.armed_timeout
            return 'arm'
        if self.mode == 'followup':
            if now < self._ignore_until:
                return 'ignore'
            match = wake_match(text)
            if not match['hit']:
                # The ordinary 5-second window: any phrase without the name is
                # a follow-up request, not a stop command.
                return 'forward_followup'
            if wake_stop_match(text)['hit']:
                self._sleep(now)
                return 'stop_silent'
            if match['rest']:
                self.mode = 'active'
                self._active_until = now + self.active_timeout
                return 'forward_and_active'
            self.mode = 'armed'
            self._armed_until = now + self.armed_timeout
            return 'arm'
        if self.mode == 'armed':
            # The name was already said: a bare stop phrase ends the dialog
            # silently, everything else is the awaited command.
            if stop_match(text) or wake_stop_match(text)['hit']:
                self._sleep(now)
                return 'stop_silent'
            self.mode = 'active'
            self._active_until = now + self.active_timeout
            return 'forward_command'
        if self.mode == 'active':
            # A stop command inside an open dialog still needs the name; a bare
            # "стоп"/"хватит" here is an ordinary follow-up request.
            if wake_stop_match(text)['hit']:
                self._sleep(now)
                return 'stop_silent'
            return 'forward_active'
        if self.mode == 'speaking':
            tts_text = str(self.tts_text_state.get('text', ''))
            # Bare stop words during speech stop immediately (no wake word and no
            # slow second-opinion); ignore only an echo that is literally her own TTS.
            is_stop = stop_match(text) or wake_stop_match(text)['hit']
            if not is_stop and not wake_match(text)['hit']:
                return 'ignore'
            if (stop_match(text) and stop_match(tts_text)) or wake_match(tts_text)['hit']:
                return 'echo_ignore'
            if is_stop:
                self._sleep(now, guard=self.cooldown)
                return 'stop_and_sleep'
            self.mode = 'armed'
            self._armed_until = now + self.armed_timeout
            return 'stop_and_arm'
        return 'ignore'

    def on_bot_started(self, now: float) -> str:
        self.mode = 'speaking'
        return self.mode

    def force_stop(self, now: float) -> str:
        """Apply a stop command confirmed by the accurate STT second opinion.

        The fast streaming recognizer may clip or drop the stop word ("Валера,
        всё" -> "валера", "Валера, стоп" -> "валера сто"). When GigaAM hears a
        stop phrase in the same utterance, this closes the dialog exactly as a
        directly recognized stop command would.
        """
        was_speaking = self.mode == 'speaking'
        self._sleep(now, guard=self.cooldown if was_speaking else 0.0)
        return 'stop_and_sleep' if was_speaking else 'stop_silent'

    def on_bot_stopped(self, now: float, *, followup: bool = True) -> str:
        """Finish TTS. ``followup=False`` is used for proactive announcements:
        they end in ``sleeping``, so only a new wake word «Валера» restarts the dialog."""
        if self.mode == 'speaking':
            if followup and self.followup_timeout > 0:
                self.mode = 'followup'
                self._followup_until = now + self.followup_timeout
            else:
                self.mode = 'sleeping'
            self._ignore_until = now + self.cooldown
        return self.mode

    def set_followup_timeout(self, seconds: float, now: float | None = None) -> None:
        """Apply the dialogue-mode setting live. 0 disables the after-reply window."""
        try:
            value = max(0.0, float(seconds))
        except (TypeError, ValueError):
            return
        if value != value or value in (float('inf'), float('-inf')):
            return
        self.followup_timeout = value
        if self.mode != 'followup':
            return
        if value <= 0:
            self._sleep(now if now is not None else 0.0)
        elif now is not None:
            self._followup_until = now + value

    def tick(self, now: float) -> bool:
        if self.mode == 'armed' and now >= self._armed_until:
            self.mode = 'sleeping'
            return True
        if self.mode == 'active' and now >= self._active_until:
            self.mode = 'sleeping'
            return True
        if self.mode == 'followup' and now >= self._followup_until:
            self.mode = 'sleeping'
            return True
        return False


def default_wake_model_dir() -> str:
    return os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'models', 'sherpa-streaming-ru'))


def create_wake_recognizer(model_dir: str | None = None, num_threads: int = 2) -> Any:
    """Load the streaming zipformer ru recognizer from the existing models."""
    import sherpa_onnx

    root = os.path.abspath(model_dir or default_wake_model_dir())
    missing = [name for name in WAKE_MODEL_FILES if not os.path.isfile(os.path.join(root, name))]
    if missing:
        raise FileNotFoundError(f'wake model files missing in {root}: {missing}')
    return sherpa_onnx.OnlineRecognizer.from_transducer(
        tokens=os.path.join(root, 'tokens.txt'),
        encoder=os.path.join(root, 'encoder.int8.onnx'),
        decoder=os.path.join(root, 'decoder.onnx'),
        joiner=os.path.join(root, 'joiner.int8.onnx'),
        num_threads=num_threads,
        sample_rate=WAKE_SAMPLE_RATE,
        feature_dim=80,
        decoding_method='greedy_search',
        enable_endpoint_detection=False,
    )


def create_wake_vad() -> Any:
    from pipecat.audio.vad.silero import SileroVADAnalyzer
    from pipecat.audio.vad.vad_analyzer import VADParams

    vad = SileroVADAnalyzer(
        sample_rate=WAKE_SAMPLE_RATE,
        params=VADParams(confidence=0.6, start_secs=0.15, stop_secs=0.35, min_volume=0.5),
    )
    vad.set_sample_rate(WAKE_SAMPLE_RATE)
    return vad


# Pipecat frames/processors are imported lazily-safe at module import; they are
# installed in engine/voice/.venv together with pipecat-ai.
from pipecat.frames.frames import (  # noqa: E402
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    Frame,
    InputAudioRawFrame,
    LLMFullResponseStartFrame,
    TextFrame,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor  # noqa: E402
from pipecat.audio.vad.vad_analyzer import VADState  # noqa: E402
import numpy as np  # noqa: E402


class EchoTextTap(FrameProcessor):
    """Pass-through processor that remembers the text of the current LLM reply.

    WakeGate uses it only to avoid stopping Valera on the echo of her own
    sentence containing the word 'Валера'. No text leaves the process."""

    def __init__(self, tts_text_state: dict[str, str]):
        super().__init__()
        self._state = tts_text_state

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMFullResponseStartFrame):
            self._state['text'] = ''
        elif isinstance(frame, TextFrame):
            text = str(getattr(frame, 'text', '') or '')
            if text:
                self._state['text'] = (self._state.get('text', '') + ' ' + text).strip()
        elif isinstance(frame, BotStoppedSpeakingFrame):
            # No stale reply text may guard the next turn (e.g. after a name-stop).
            self._state['text'] = ''
        await self.push_frame(frame, direction)


class ValeraWakeGate(FrameProcessor):
    """Audio gate: sleeping listens only for the name; command audio goes to STT."""

    def __init__(self, *, vad: Any, recognizer: Any, tts_text_state: dict[str, str] | None = None,
                 sample_rate: int = WAKE_SAMPLE_RATE, session: WakeSession | None = None,
                 interruption_target: Any | None = None, on_activity: Any | None = None,
                 stop_verifier: Any | None = None, wake_enabled: bool = True):
        super().__init__()
        self._vad = vad
        self._recognizer = recognizer
        self._sample_rate = sample_rate
        self._tts_text_state = tts_text_state if tts_text_state is not None else {'text': ''}
        self._session = session or WakeSession(tts_text_state=self._tts_text_state)
        # broadcast_interruption() from a processor upstream of the user
        # aggregator gets swallowed while AlwaysUserMuteStrategy is muted.
        # Calling it on the aggregator itself delivers InterruptionFrame past
        # its own mute gate (to LLM/EchoTextTap/TTS/transport).
        self._interruption_target = interruption_target
        self._on_activity = on_activity
        # Optional accurate second opinion (GigaAM) for ambiguous short
        # utterances: PCM16 16 kHz mono bytes -> transcript (sync or awaitable).
        # Only ambiguous non-stop results are verified, so ordinary commands
        # keep the low latency of the streaming recognizer.
        self._stop_verifier = stop_verifier
        self._activity = ''
        self._wait_for_bot_stop = False
        self._stop_guard_until = 0.0
        self._resume_after = 0.0
        # A response that was being cancelled when a stop phrase arrived may
        # still announce its start (BotStartedSpeakingFrame). It must not turn
        # the machine back to 'speaking' and arm a follow-up window.
        self._suppress_bot_started_until = 0.0
        # Proactive TTS (stdin speak: «Требуется решение по сессии…» и т.п.)
        # must not open the 5-second follow-up window after it ends. The
        # control loop calls expect_proactive_speech() before queueing the frame;
        # a counter handles several queued announcements in a row.
        self._proactive_pending = 0
        self._proactive_speech = False
        self._wake_enabled = bool(wake_enabled)
        self._idle_frames = deque()
        self._idle_bytes = 0
        self._utt_frames: list[InputAudioRawFrame] = []
        self._utt_bytes = bytearray()
        self._stream = None
        self._in_utterance = False
        self._preroll_bytes = int(PREROLL_SECS * sample_rate * 2)

    @property
    def session(self) -> WakeSession:
        return self._session

    def expect_proactive_speech(self) -> None:
        """The next TTS start is a proactive announcement, not a reply to the user."""
        self._proactive_pending += 1

    @property
    def wake_enabled(self) -> bool:
        return self._wake_enabled

    def set_wake_enabled(self, enabled: bool) -> None:
        """Pause or resume wake-word listening without stopping the voice process."""
        enabled = bool(enabled)
        if enabled == self._wake_enabled:
            return
        self._wake_enabled = enabled
        now = time.monotonic()
        self._reset_utterance()
        self._session._sleep(now)
        self._wait_for_bot_stop = False
        self._resume_after = 0.0
        self._stop_guard_until = 0.0
        self._suppress_bot_started_until = 0.0
        if enabled:
            self._set_activity('listening')

    def _reset_vad(self) -> None:
        try:
            self._vad.set_params(self._vad.params)
            buffer = getattr(self._vad, '_vad_buffer', b'')
            if buffer:
                self._vad._vad_buffer = b''
            model = getattr(self._vad, '_model', None)
            if model is not None and hasattr(model, 'reset_states'):
                model.reset_states()
                self._vad._windows_since_reset = 0
                self._vad._low_confidence_windows = 0
        except Exception:
            pass

    def _reset_utterance(self) -> None:
        self._idle_frames.clear()
        self._idle_bytes = 0
        self._utt_frames = []
        self._utt_bytes = bytearray()
        self._stream = None
        self._in_utterance = False
        self._reset_vad()

    def _set_activity(self, activity: str) -> None:
        """Publish a content-free UI state transition (listening/awake/thinking/replying)."""
        if activity == self._activity:
            return
        self._activity = activity
        logger.debug(f'[wake] activity {activity}')
        if self._on_activity is not None:
            try:
                self._on_activity(activity)
            except Exception:
                logger.warning('[wake] activity callback failed')

    def _frame_has_voice(self, audio: bytes) -> bool:
        try:
            samples = np.frombuffer(audio, dtype='<i2')
            return samples.size > 0 and int(np.max(np.abs(samples.astype(np.int32)))) >= 400
        except Exception:
            return False

    async def _followup_has_voice(self, frame: InputAudioRawFrame) -> bool:
        """Use the Silero VAD state for follow-up extension, not raw mic amplitude."""
        try:
            state = await self._vad.analyze_audio(frame.audio)
            return state in (VADState.STARTING, VADState.SPEAKING)
        except Exception:
            return False

    def _feed_stream(self, audio: bytes) -> None:
        if not audio or self._stream is None:
            return
        samples = np.frombuffer(audio, dtype='<i2').astype(np.float32) / 32768.0
        if samples.size == 0:
            return
        self._stream.accept_waveform(int(self._sample_rate), samples)
        while self._recognizer.is_ready(self._stream):
            self._recognizer.decode_stream(self._stream)

    def _finish_stream(self) -> str:
        if self._stream is None:
            return ''
        tail = np.zeros(int(0.25 * self._sample_rate), dtype=np.float32)
        self._stream.accept_waveform(int(self._sample_rate), tail)
        self._stream.input_finished()
        while self._recognizer.is_ready(self._stream):
            self._recognizer.decode_stream(self._stream)
        result = self._recognizer.get_result(self._stream)
        text = getattr(result, 'text', result)
        return str(text or '')

    async def _next_utterance(self, frame: InputAudioRawFrame, state: Any | None = None):
        """Feed the VAD and return (text, frames) once an utterance ended."""
        if state is None:
            state = await self._vad.analyze_audio(frame.audio)
        if not self._in_utterance:
            self._idle_frames.append(frame)
            self._idle_bytes += len(frame.audio)
            while self._idle_bytes > self._preroll_bytes and len(self._idle_frames) > 1:
                self._idle_bytes -= len(self._idle_frames.popleft().audio)
            if state in (VADState.STARTING, VADState.SPEAKING):
                self._in_utterance = True
                self._utt_frames = list(self._idle_frames)
                self._utt_bytes = bytearray(b''.join(f.audio for f in self._utt_frames))
                self._idle_frames.clear()
                self._idle_bytes = 0
                self._stream = self._recognizer.create_stream()
                self._feed_stream(bytes(self._utt_bytes))
            return None
        self._utt_frames.append(frame)
        self._utt_bytes.extend(frame.audio)
        if len(self._utt_bytes) > self._sample_rate * 2 * 30:
            # A monologue without any pause: keep memory bounded. When this
            # audio belongs to the open dialog, flush what was said so far to
            # STT instead of losing the user's command.
            frames = self._utt_frames if self._session.should_forward_audio() else []
            self._reset_utterance()
            if frames:
                return '', frames
            return None
        self._feed_stream(frame.audio)
        if state == VADState.QUIET:
            text = self._finish_stream()
            frames = self._utt_frames
            self._reset_utterance()
            return text, frames
        return None

    async def _request_interruption(self) -> None:
        target = self._interruption_target
        if target is not None and target is not self:
            await target.broadcast_interruption()
        else:
            await self.broadcast_interruption()

    @staticmethod
    def _core_words(text: str) -> list[str]:
        """Words of an utterance without fillers and without the wake word."""
        result = []
        for word in _raw_words(text):
            if word.lower().replace('ё', 'е') in _STOP_FILLER_WORDS:
                continue
            if edit_distance(normalize_speech(word), WAKE_WORD) <= 1:
                continue
            result.append(word)
        return result

    def _needs_stop_verification(self, text: str, mode: str) -> bool:
        """Whether the quick transcript is too ambiguous to trust as 'not a stop'."""
        if self._stop_verifier is None:
            return False
        if mode == 'speaking':
            if wake_stop_match(text)['hit'] or not wake_match(text)['hit']:
                return False
            if wake_match(str(self._tts_text_state.get('text', '')))['hit']:
                return False  # her own reply is echoing through the speakers
            # A wake hit whose remainder is tiny can be a clipped or dropped
            # stop phrase ("валера сто", "валера" for "Валера, всё").
            return len(self._core_words(text)) <= 1
        if mode == 'armed':
            if stop_match(text) or wake_stop_match(text)['hit']:
                return False
            # Bare stop words here are short; if the streaming recognizer gave
            # nothing usable, let GigaAM check the same audio.
            return len(self._core_words(text)) == 0
        if mode in ('sleeping', 'followup', 'active'):
            if wake_stop_match(text)['hit'] or not wake_match(text)['hit']:
                return False
            return len(self._core_words(text)) <= 1
        return False

    async def _verify_stop_text(self, frames: list[InputAudioRawFrame]) -> str:
        verifier = self._stop_verifier
        if verifier is None or not frames:
            return ''
        audio = b''.join(f.audio for f in frames)
        if not audio:
            return ''
        try:
            result = verifier(audio)
            if inspect.isawaitable(result):
                result = await result
            return str(result or '')
        except Exception as exc:
            logger.warning(f'[wake] stop-phrase verification failed: {type(exc).__name__}')
            return ''

    async def _on_audio(self, frame: InputAudioRawFrame, direction: FrameDirection) -> None:
        if not self._wake_enabled:
            return
        now = time.monotonic()
        previous_mode = self._session.mode
        if self._session.tick(now):
            self._reset_utterance()
            self._wait_for_bot_stop = False
            self._resume_after = 0.0
            # Armed timeout without a command means Valera sleeps again. Active
            # timeout can coincide with a long LLM request: never overwrite the
            # host's 'thinking' with 'listening' mid-request (TTS events will
            # publish replying/listening).
            if previous_mode in ('armed', 'followup'):
                self._set_activity('listening')
        # After a name-stop swallow the tail of TTS (plus a short guard) in
        # every mode, so reverb and stale frames cannot leak into the next
        # command or be taken for a fresh wake word.
        if self._wait_for_bot_stop:
            if now < self._stop_guard_until:
                return
            self._wait_for_bot_stop = False
            self._resume_after = now
        if now < self._resume_after:
            return
        if frame.sample_rate != self._sample_rate:
            # Pipeline input is pinned to 16 kHz; a stray rate must not poison VAD.
            return
        mode = self._session.mode
        vad_state = None
        if mode == 'followup':
            # В окне follow-up аудио идёт в STT без имени; голос пользователя
            # (по Silero VAD) продлевает окно, пока фраза не закончится.
            # Первые 0.4с после BotStoppedSpeakingFrame — защита от хвоста эха.
            if not self._session.followup_ready(now):
                return
            vad_state = await self._vad.analyze_audio(frame.audio)
            voiced = vad_state in (VADState.STARTING, VADState.SPEAKING)
            if not self._session.on_followup_audio(now, voiced):
                return
        # The open dialog (armed / active / followup) is staged by the gate's
        # own VAD + streaming recognizer first. Once the utterance ends, the
        # gate either forwards the buffered audio to STT (GigaAM -> LLM) or —
        # for a stop phrase with the name, or a bare stop right after the name —
        # withholds it from STT/LLM (at most a short ambiguous phrase is
        # checked by the stop verifier). Then no reply and no 5-second window.
        if mode == 'armed' and not self._in_utterance and self._frame_has_voice(frame.audio):
            # The user started the awaited command: keep the longer window
            # (60s) instead of the 12s wait-for-the-name timeout.
            self._session.mark_command_audio(now)
        utterance = await self._next_utterance(frame, vad_state)
        if utterance is None:
            return
        text, frames = utterance
        mode_before = self._session.mode
        early_interrupt = False
        if (mode_before == 'speaking' and self._stop_verifier is not None
                and wake_match(text)['hit']
                and not wake_match(str(self._tts_text_state.get('text', '')))['hit']):
            # The streaming recognizer already heard the name: silence the
            # reply right now. Whether this is a stop command (sleep) or only
            # the name (wait for a command) is decided below, possibly after
            # GigaAM gives a second opinion on the same utterance.
            await self._request_interruption()
            early_interrupt = True
        confirmed_stop = False
        if self._needs_stop_verification(text, mode_before):
            verified = await self._verify_stop_text(frames)
            now = time.monotonic()
            if verified:
                if mode_before == 'armed':
                    confirmed_stop = stop_match(verified) or wake_stop_match(verified)['hit']
                else:
                    confirmed_stop = wake_stop_match(verified)['hit']
        if confirmed_stop:
            action = self._session.force_stop(now)
        else:
            action = self._session.on_utterance(text, now)
        if action in ('forward_and_active', 'forward_followup', 'forward_command', 'forward_active'):
            # While Valera is thinking (mode 'active', TTS has not started yet)
            # a phrase without her name must not interrupt the pending answer:
            # the user's quick remark would cancel it before it is ever voiced.
            # "Валера, ..." and "Валера, стоп" still interrupt; after the reply
            # the ordinary 5-second follow-up window accepts phrases without
            # the name again.
            ignore_for_pending_reply = (
                mode_before == 'active' and action in ('forward_active', 'forward_command')
                and not wake_match(text)['hit']
            )
            if ignore_for_pending_reply:
                logger.debug('[wake] Phrase without the wake word ignored while Valera is thinking')
            else:
                if action == 'forward_and_active':
                    logger.info('[wake] Wake word detected with a command in the same utterance')
                    self._set_activity('awake')
                elif action == 'forward_followup':
                    logger.debug('[wake] Follow-up phrase accepted without the wake word')
                elif action == 'forward_command':
                    logger.debug('[wake] Command heard after the wake word')
                else:
                    logger.debug('[wake] Phrase in the active dialog forwarded')
                for buffered in frames:
                    await self.push_frame(buffered, FrameDirection.DOWNSTREAM)
        elif action == 'arm':
            logger.info('[wake] Wake word detected; waiting for the command')
            self._set_activity('awake')
        elif action in ('stop_and_sleep', 'stop_silent'):
            logger.info('[wake] Stop phrase heard; ending the dialog silently')
            self._set_activity('listening')
            if mode_before in ('speaking', 'active'):
                # A reply may be in flight (TTS or the LLM request): cancel it,
                # swallow the tail/echo until TTS has really stopped and ignore
                # a late BotStartedSpeakingFrame from the cancelled response.
                self._wait_for_bot_stop = True
                self._stop_guard_until = now + 0.8
                self._suppress_bot_started_until = now + 1.0
                if not early_interrupt:
                    await self._request_interruption()
        elif action == 'stop_and_arm':
            logger.info('[wake] Wake word heard while speaking; stopping TTS and waiting for the command')
            self._set_activity('awake')
            self._wait_for_bot_stop = True
            self._stop_guard_until = now + 0.8
            self._suppress_bot_started_until = now + 1.0
            if not early_interrupt:
                await self._request_interruption()
        elif action == 'echo_ignore':
            logger.debug('[wake] Wake word ignored: it is part of the current TTS reply (echo guard)')

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, InputAudioRawFrame):
            await self._on_audio(frame, direction)
            return
        now = time.monotonic()
        if isinstance(frame, BotStartedSpeakingFrame):
            if now < self._suppress_bot_started_until:
                # Late start of a reply that was cancelled by a stop command:
                # do not reopen the dialog / follow-up window because of it.
                logger.debug('[wake] BotStartedSpeakingFrame ignored after stop')
                await self.push_frame(frame, direction)
                return
            self._session.on_bot_started(now)
            if self._proactive_pending > 0:
                self._proactive_pending -= 1
                self._proactive_speech = True
            else:
                self._proactive_speech = False
            self._set_activity('replying')
            self._wait_for_bot_stop = False
            self._resume_after = 0.0
            if not self._in_utterance:
                # If the user is already mid-utterance (e.g. "Валера, стоп"
                # started while Valera was still thinking), keep capturing it:
                # resetting here would cut the wake word off the stop phrase.
                self._reset_utterance()
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self._session.on_bot_stopped(now, followup=not self._proactive_speech)
            self._proactive_speech = False
            self._set_activity('awake' if self._session.mode in ('armed', 'followup') else 'listening')
            if self._wait_for_bot_stop:
                self._wait_for_bot_stop = False
                self._resume_after = now + 0.2
            self._reset_utterance()
        await self.push_frame(frame, direction)
