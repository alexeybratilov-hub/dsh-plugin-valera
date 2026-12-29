"""Unit checks for wake-word matching and the wake/command/speaking state machine."""
import asyncio
import time
import unittest

from wake_gate import normalize_speech, edit_distance, wake_match, WakeSession, stop_match, wake_stop_match
from pipecat.audio.vad.vad_analyzer import VADState


class WakeMatchTest(unittest.TestCase):
    def test_normalization(self):
        self.assertEqual(normalize_speech('  ВалЕра,  ёж!  '), 'валера еж')
        self.assertEqual(normalize_speech('Валеру!'), 'валеру')

    def test_positive(self):
        for text, rest in [('Валера', ''), ('валера,', ''), ('Валеру!', ''), ('Валера...', ''), ('Валера, скажи привет', 'скажи привет'), ('Ну Валера, включи музыку.', 'включи музыку'), ('Валера,скажи привет', 'скажи привет'), ('Валера-скажи привет', 'скажи привет')]:
            m = wake_match(text)
            self.assertTrue(m['hit'], text)
            self.assertEqual(m['rest'], rest, text)

    def test_negative(self):
        for text in ['', 'Варево', 'Вера', 'Валерий', 'Сегодня хорошая погода', 'Позвони маме', 'Валериана']:
            self.assertFalse(wake_match(text)['hit'], text)

    def test_edit_distance(self):
        self.assertEqual(edit_distance('валера', 'валера'), 0)
        self.assertEqual(edit_distance('валеру', 'валера'), 1)
        self.assertEqual(edit_distance('варево', 'валера'), 3)


class ActivityCallbackTest(unittest.TestCase):
    def test_activity_callback_is_deduplicated(self):
        from wake_gate import ValeraWakeGate

        gate = object.__new__(ValeraWakeGate)
        gate._activity = ''
        gate._on_activity = None
        seen = []
        gate._on_activity = seen.append
        gate._set_activity('listening')
        gate._set_activity('listening')
        gate._set_activity('awake')
        self.assertEqual(seen, ['listening', 'awake'])


class WakeSessionTest(unittest.TestCase):
    def make(self):
        state = {'text': ''}
        return WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4), state

    def test_sleeping_ignores_background(self):
        s, _ = self.make()
        self.assertEqual(s.on_utterance('Сегодня хорошая погода', 100.0), 'ignore')
        self.assertEqual(s.mode, 'sleeping')
        self.assertFalse(s.should_forward_audio())

    def test_wake_only_arms_and_forward_next_utterance(self):
        s, _ = self.make()
        self.assertEqual(s.on_utterance('Валера', 100.0), 'arm')
        self.assertEqual(s.mode, 'armed')
        self.assertTrue(s.should_forward_audio())
        self.assertEqual(s.on_bot_started(101.0), 'speaking')
        self.assertFalse(s.should_forward_audio())
        self.assertEqual(s.on_bot_stopped(102.0), 'followup')
        self.assertEqual(s.mode, 'followup')
        self.assertTrue(s.should_forward_audio(), 'после ответа окно 5с слушает без имени')
        self.assertFalse(s.followup_ready(102.1), 'cooldown хвоста эха после остановки речи')
        self.assertFalse(s.on_followup_audio(102.1, True), 'эхо в cooldown не продлевает окно')
        self.assertTrue(s.followup_ready(102.5))
        self.assertTrue(s.on_followup_audio(102.5, False))
        self.assertFalse(s.tick(106.99), 'окно ещё открыто до 5с')
        self.assertTrue(s.tick(107.0), 'тишина 5с закрывает окно')
        self.assertEqual(s.mode, 'sleeping')
        self.assertFalse(s.should_forward_audio())

    def test_followup_voice_extends_window_and_expires_after_silence(self):
        s, _ = self.make()
        s.on_utterance('Валера, скажи привет', 100.0)
        s.on_bot_started(101.0)
        s.on_bot_stopped(102.0)
        self.assertEqual(s.mode, 'followup')
        self.assertTrue(s.on_followup_audio(104.0, True), 'голос в окне принимается как продолжение')
        self.assertFalse(s.tick(108.99), 'фраза продлила окно до 104+5')
        self.assertTrue(s.on_followup_audio(108.5, True), 'ещё одна порция голоса снова продлевает')
        self.assertFalse(s.tick(113.49))
        self.assertTrue(s.tick(113.5), 'после 5с тишины снова ждём имя')
        self.assertEqual(s.mode, 'sleeping')
        self.assertFalse(s.on_followup_audio(114.0, True))

    def test_followup_silence_does_not_extend(self):
        s, _ = self.make()
        s.on_utterance('Валера', 100.0)
        s.on_bot_started(101.0)
        s.on_bot_stopped(102.0)
        self.assertTrue(s.on_followup_audio(104.5, False))
        self.assertFalse(s.tick(106.9))
        self.assertTrue(s.tick(107.0))

    def test_name_stop_keeps_armed_after_bot_stopped(self):
        s, _ = self.make()
        s.on_utterance('Валера, скажи привет', 100.0)
        s.on_bot_started(101.0)
        self.assertEqual(s.on_utterance('Валера', 102.0), 'stop_and_arm')
        self.assertEqual(s.mode, 'armed')
        self.assertEqual(s.on_bot_stopped(102.1), 'armed')
        self.assertEqual(s.mode, 'armed')
        self.assertTrue(s.should_forward_audio())

    def test_proactive_announcement_ends_sleeping_without_followup(self):
        s, _ = self.make()
        s.on_bot_started(101.0)
        self.assertEqual(s.on_bot_stopped(102.0, followup=False), 'sleeping')
        self.assertEqual(s.mode, 'sleeping')
        self.assertFalse(s.should_forward_audio())
        self.assertEqual(s.on_utterance('да', 103.0), 'ignore',
                         'шум без имени после проактивного объявления не активирует Валеру')
        self.assertEqual(s.on_utterance('Валера, да', 103.5), 'forward_and_active')
        self.assertEqual(s.mode, 'active')


    def test_wake_with_command_same_utterance(self):
        s, _ = self.make()
        self.assertEqual(s.on_utterance('Валера, скажи привет', 100.0), 'forward_and_active')
        self.assertEqual(s.mode, 'active')
        self.assertEqual(s.on_bot_started(101.0), 'speaking')
        self.assertFalse(s.should_forward_audio())

    def test_command_audio_extends_armed_window(self):
        s, _ = self.make()
        self.assertEqual(s.on_utterance('Валера', 100.0), 'arm')
        self.assertTrue(s.mark_command_audio(105.0))
        self.assertEqual(s.mode, 'armed', 'речь команды ещё не распознана: режим ждёт конца реплики')
        self.assertFalse(s.tick(112.1), 'старый 12-секундный armed-таймаут больше не срабатывает')
        self.assertFalse(s.tick(164.99))
        self.assertTrue(s.tick(165.0))
        self.assertEqual(s.mode, 'sleeping')

    def test_armed_timeout_and_active_timeout(self):
        s, _ = self.make()
        s.on_utterance('Валера', 100.0)
        self.assertTrue(s.tick(112.1))
        self.assertEqual(s.mode, 'sleeping')
        s.on_utterance('Валера, команда', 200.0)
        self.assertTrue(s.tick(260.1))
        self.assertEqual(s.mode, 'sleeping')

    def test_speaking_non_wake_never_interrupts(self):
        s, state = self.make()
        s.on_utterance('Валера', 100.0)
        s.on_bot_started(101.0)
        state['text'] = 'Здравствуйте, Иван. Чем могу помочь.'
        self.assertEqual(s.on_utterance('Чем могу помочь', 102.0), 'ignore')
        self.assertEqual(s.mode, 'speaking')

    def test_speaking_wake_stops_unless_tts_echo(self):
        s, state = self.make()
        s.on_utterance('Валера', 100.0)
        s.on_bot_started(101.0)
        state['text'] = 'Сейчас расскажу, что там с погодой.'
        self.assertEqual(s.on_utterance('Валера', 102.0), 'stop_and_arm')
        self.assertEqual(s.mode, 'armed')
        self.assertEqual(s.on_bot_stopped(102.1), 'armed')
        state['text'] = ''
        s.on_bot_started(103.0)
        state['text'] = 'Я Валера, ваш помощник.'
        self.assertEqual(s.on_utterance('Валера', 104.0), 'echo_ignore')
        self.assertEqual(s.mode, 'speaking')

    def test_cooldown_after_bot_stopped(self):
        s, _ = self.make()
        s.on_utterance('Валера', 100.0)
        s.on_bot_started(101.0)
        self.assertEqual(s.on_bot_stopped(102.0), 'followup')
        self.assertEqual(s.on_utterance('Валера', 102.1), 'ignore')
        self.assertEqual(s.on_utterance('Валера', 102.5), 'arm')
        self.assertEqual(s.mode, 'armed')

    def test_followup_uses_vad_state(self):
        import asyncio
        from wake_gate import ValeraWakeGate
        from pipecat.audio.vad.vad_analyzer import VADState

        class FakeVad:
            def __init__(self, state): self.state = state
            async def analyze_audio(self, audio): return self.state

        class Frame:
            audio = b'\x00\x00'

        gate = object.__new__(ValeraWakeGate)
        for state, expected in ((VADState.STARTING, True), (VADState.SPEAKING, True), (VADState.QUIET, False)):
            gate._vad = FakeVad(state)
            self.assertEqual(asyncio.run(gate._followup_has_voice(Frame())), expected, state)

    def test_interruption_is_requested_from_downstream_target(self):
        import asyncio
        from wake_gate import ValeraWakeGate

        class Target:
            def __init__(self): self.calls = 0
            async def broadcast_interruption(self): self.calls += 1

        gate = object.__new__(ValeraWakeGate)
        gate._interruption_target = Target()
        asyncio.run(gate._request_interruption())
        self.assertEqual(gate._interruption_target.calls, 1)


class StopMatchTest(unittest.TestCase):
    def test_stop_phrases(self):
        positives = [
            'стоп', 'Стоп!', 'хватит', 'Хватит уже', 'достаточно', 'замолчи',
            'помолчи', 'тихо', 'перестань', 'прекрати', 'отбой', 'всё', 'все',
            'на этом всё', 'Всё на этом.', 'на этом хватит', 'хватит на этом',
            'не слушай', 'хватит слушать', 'перестань слушать', 'прекрати слушать',
            'стоп-стоп', 'стоп, стоп, стоп!', 'хватит, пожалуйста', 'пожалуйста, хватит',
            'ну всё', 'замолчи уже', 'ладно, всё', 'стоп, пожалуйста, стоп',
            'Всё, хватит', 'тихо-тихо', 'хватит, хватит',
            # streaming ASR clips the last sound of a short utterance
            'сто', 'хвати', 'замолч', 'тих', 'достаточн',
            # «ну» is often heard as «но»
            'но всё', 'но хватит',
        ]
        for text in positives:
            with self.subTest(text=text):
                self.assertTrue(stop_match(text), text)

    def test_stop_word_inside_a_request_is_not_a_stop(self):
        negatives = [
            '', '   ', 'пожалуйста', 'ну', 'ладно', 'уже', 'стоп-кран', 'стоп кран',
            'расскажи про стоп-кран', 'хватит ли денег', 'мне хватит', 'не хватит',
            'стоп, но не сейчас', 'не слушай его', 'хватит слушать музыку',
            'тихо и спокойно', 'достаточно сильно', 'отбойный молоток', 'всё готово',
            'стоп пожалуйста расскажи', 'хватит? да', 'Валера, стоп',
            'стол', 'сто рублей', 'всё это', 'на этом', 'хвати нет',
        ]
        for text in negatives:
            with self.subTest(text=text):
                self.assertFalse(stop_match(text), text)

    def test_wake_word_plus_stop_phrase(self):
        positives = [
            'Валера, стоп', 'валера хватит', 'Валеру, пожалуйста, замолчи!',
            'Валера, всё', 'Валера, на этом всё', 'Всё, Валера!', 'Стоп, Валера',
            'Хватит, Валера, пожалуйста', 'Валера-стоп', 'Валера, стоп-стоп',
            'Валера, не слушай', 'Валера, хватит слушать', 'Ну всё, Валера',
            'Валера, достаточно', 'Валера, отбой', 'Валера, тихо', 'Валера, перестань',
            'Валера, прекрати', 'Валера, помолчи', 'Ну Валера, хватит',
            # real streaming-ASR transcripts observed on synthesized speech
            'валера сто', 'валера пожалуйста сто', 'валера хвати',
            'валера но все', 'валера замолч',
        ]
        for text in positives:
            with self.subTest(text=text):
                self.assertTrue(wake_stop_match(text)['hit'], text)

    def test_wake_word_plus_ordinary_request_is_not_a_stop(self):
        negatives = [
            '', 'Валера', 'стоп', 'хватит', 'Валера, расскажи про стоп-кран',
            'Валера, хватит ли денег', 'Валера, стоп, но подожди', 'Валера, всё готово?',
            'Валера, не слушай его', 'Валера, тихо и мирно', 'Валера, стоп-кран',
            'Валера, достаточно ли?', 'Валера, перестань шуметь',
            'валера стол', 'валера сто рублей', 'валера на этом', 'валера все это',
        ]
        for text in negatives:
            with self.subTest(text=text):
                self.assertFalse(wake_stop_match(text)['hit'], text)


class StopCommandSessionTest(unittest.TestCase):
    def make(self):
        state = {'text': ''}
        return WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4), state

    def enter_followup(self, s):
        self.assertEqual(s.on_utterance('Валера, скажи привет', 100.0), 'forward_and_active')
        self.assertEqual(s.on_bot_started(101.0), 'speaking')
        self.assertEqual(s.on_bot_stopped(102.0), 'followup')
        return s

    def test_stop_with_name_while_sleeping_stays_asleep(self):
        for phrase in (
            'Валера, стоп', 'Валера, хватит', 'Стоп, Валера', 'Валера, пожалуйста, замолчи',
            'Валера, всё', 'Валера, на этом всё', 'Валера, достаточно', 'Валеру, тихо!',
        ):
            with self.subTest(phrase=phrase):
                s, _ = self.make()
                self.assertEqual(s.on_utterance(phrase, 100.0), 'stop_silent')
                self.assertEqual(s.mode, 'sleeping')
                self.assertFalse(s.should_forward_audio())
                self.assertEqual(s.on_utterance('Валера, привет', 101.0), 'forward_and_active',
                                 'после стоп-фразы новое имя снова активирует Валеру')

    def test_stop_without_name_in_sleeping_is_ignored(self):
        for phrase in ('стоп', 'хватит', 'достаточно', 'замолчи', 'тихо', 'всё'):
            with self.subTest(phrase=phrase):
                s, _ = self.make()
                self.assertEqual(s.on_utterance(phrase, 100.0), 'ignore')
                self.assertEqual(s.mode, 'sleeping')
                self.assertFalse(s.should_forward_audio())

    def test_whole_request_with_a_stop_word_is_not_a_stop(self):
        for phrase in ('Валера, расскажи про стоп-кран', 'Валера, хватит ли денег на билет'):
            with self.subTest(phrase=phrase):
                s, _ = self.make()
                self.assertEqual(s.on_utterance(phrase, 100.0), 'forward_and_active')
                self.assertEqual(s.mode, 'active')

    def test_speaking_stop_ends_dialog_without_followup(self):
        for phrase in (
            'Валера, стоп', 'Валера, хватит', 'Стоп, Валера', 'Валера, достаточно',
            'Валера, замолчи', 'Валера, всё', 'Валера, на этом всё', 'Валера, не слушай',
            'Валера, хватит слушать', 'Валера, пожалуйста, тихо', 'Валера, прекрати',
        ):
            with self.subTest(phrase=phrase):
                s, state = self.make()
                s.on_utterance('Валера, скажи привет', 100.0)
                s.on_bot_started(101.0)
                state['text'] = 'Сейчас расскажу, что там с погодой.'
                self.assertEqual(s.on_utterance(phrase, 102.0), 'stop_and_sleep')
                self.assertEqual(s.mode, 'sleeping')
                self.assertFalse(s.should_forward_audio())
                self.assertEqual(s.on_bot_stopped(102.1), 'sleeping')
                self.assertEqual(s.mode, 'sleeping')
                self.assertFalse(s.tick(102.2))
                self.assertFalse(s.tick(110.0))
                self.assertEqual(s.on_utterance('а ещё', 103.0), 'ignore',
                                 'без имени после стоп-команды не слушает')
                self.assertFalse(s.should_forward_audio())
                self.assertEqual(s.on_utterance('Валера, привет', 104.0), 'forward_and_active',
                                 'следующий диалог — только по имени')

    def test_speaking_stop_ignored_when_tts_text_has_wake_word(self):
        s, state = self.make()
        s.on_utterance('Валера, скажи привет', 100.0)
        s.on_bot_started(101.0)
        state['text'] = 'Я Валера, ваш помощник.'
        self.assertEqual(s.on_utterance('Валера, стоп', 102.0), 'echo_ignore')
        self.assertEqual(s.mode, 'speaking')

    def test_speaking_bare_stop_stops_immediately(self):
        s, state = self.make()
        s.on_utterance('Валера, скажи привет', 100.0)
        s.on_bot_started(101.0)
        state['text'] = 'Сейчас расскажу.'
        for phrase in ('стоп', 'хватит', 'замолчи', 'тихо'):
            with self.subTest(phrase=phrase):
                s, state = self.make()
                s.on_utterance('Валера, скажи привет', 100.0)
                s.on_bot_started(101.0)
                state['text'] = 'Сейчас расскажу.'
                self.assertEqual(s.on_utterance(phrase, 102.0), 'stop_and_sleep')
                self.assertEqual(s.mode, 'sleeping')

    def test_speaking_name_only_and_ordinary_request_keep_existing_behavior(self):
        s, state = self.make()
        s.on_utterance('Валера, скажи привет', 100.0)
        s.on_bot_started(101.0)
        state['text'] = 'Сейчас расскажу.'
        self.assertEqual(s.on_utterance('Валера', 102.0), 'stop_and_arm')
        self.assertEqual(s.mode, 'armed')
        self.assertEqual(s.on_bot_stopped(102.1), 'armed')
        self.assertEqual(s.on_utterance('включи свет', 103.0), 'forward_command')
        self.assertEqual(s.mode, 'active')

        s2, state2 = self.make()
        s2.on_utterance('Валера, скажи привет', 100.0)
        s2.on_bot_started(101.0)
        state2['text'] = 'Сейчас расскажу про стоп-кран.'
        self.assertEqual(s2.on_utterance('Валера, расскажи про стоп-кран', 102.0), 'stop_and_arm',
                         'длинная фраза со словом «стоп» — не стоп-команда, а прерывание по имени')
        self.assertEqual(s2.mode, 'armed')

    def test_armed_stop_after_name_ends_dialog(self):
        for phrase in (
            'стоп', 'Хватит', 'достаточно, уже', 'замолчи', 'помолчи', 'тихо',
            'перестань', 'прекрати', 'отбой', 'всё', 'на этом всё', 'не слушай',
            'хватит слушать', 'стоп-стоп', 'пожалуйста, стоп', 'Валера, стоп', 'Стоп, Валера',
        ):
            with self.subTest(phrase=phrase):
                s, _ = self.make()
                self.assertEqual(s.on_utterance('Валера', 100.0), 'arm')
                self.assertEqual(s.on_utterance(phrase, 101.5), 'stop_silent')
                self.assertEqual(s.mode, 'sleeping')
                self.assertFalse(s.should_forward_audio())

    def test_armed_command_is_forwarded_not_stopped(self):
        for phrase in (
            'включи свет', 'расскажи про стоп-кран', 'хватит ли денег',
            'Валера, включи свет', 'Валера, хватит ли денег', 'стоп-кран',
        ):
            with self.subTest(phrase=phrase):
                s, _ = self.make()
                self.assertEqual(s.on_utterance('Валера', 100.0), 'arm')
                self.assertTrue(s.mark_command_audio(101.0))
                self.assertEqual(s.mode, 'armed')
                self.assertFalse(s.tick(112.5), 'начавшаяся команда не теряется по 12-секундному таймауту')
                self.assertEqual(s.on_utterance(phrase, 120.0), 'forward_command')
                self.assertEqual(s.mode, 'active')

    def test_active_dialog_stop_requires_the_name(self):
        s, _ = self.make()
        self.assertEqual(s.on_utterance('Валера, скажи привет', 100.0), 'forward_and_active')
        for phrase in (
            'стоп', 'хватит', 'замолчи', 'пожалуйста, стоп',
            'Валера, расскажи про стоп-кран', 'Валера, хватит ли денег',
        ):
            with self.subTest(phrase=phrase):
                self.assertEqual(s.on_utterance(phrase, 101.0), 'forward_active')
                self.assertEqual(s.mode, 'active')
        self.assertEqual(s.on_utterance('Валера, стоп', 102.0), 'stop_silent')
        self.assertEqual(s.mode, 'sleeping')
        self.assertFalse(s.should_forward_audio())

    def test_followup_window_stays_for_normal_phrases_and_closes_on_stop(self):
        s, _ = self.make()
        self.enter_followup(s)
        self.assertEqual(s.on_utterance('и ещё вопрос', 103.0), 'forward_followup')
        self.assertEqual(s.mode, 'followup')
        self.assertEqual(s.on_utterance('хватит', 103.5), 'forward_followup',
                         'без имени «хватит» в окне follow-up — обычная реплика, не стоп')
        self.assertEqual(s.mode, 'followup')
        self.assertEqual(s.on_utterance('Валера, стоп', 104.0), 'stop_silent')
        self.assertEqual(s.mode, 'sleeping')
        self.assertFalse(s.should_forward_audio())
        self.assertEqual(s.on_utterance('продолжай', 104.5), 'ignore')
        self.assertFalse(s.tick(120.0))
        self.assertEqual(s.mode, 'sleeping')

        s2, _ = self.make()
        self.enter_followup(s2)
        self.assertTrue(s2.should_forward_audio())
        self.assertFalse(s2.tick(106.99), 'после обычного ответа 5-секундное окно осталось')
        self.assertTrue(s2.tick(107.0))
        self.assertEqual(s2.mode, 'sleeping')

    def test_followup_wake_plus_command_still_forwards(self):
        s, _ = self.make()
        self.enter_followup(s)
        self.assertEqual(s.on_utterance('Валера, включи свет', 103.0), 'forward_and_active')
        self.assertEqual(s.mode, 'active')

    def test_followup_stop_without_name_is_not_a_stop(self):
        s, _ = self.make()
        self.enter_followup(s)
        self.assertEqual(s.on_utterance('Валера, всё', 103.0), 'stop_silent')
        self.assertEqual(s.mode, 'sleeping')


class _FakeVad:
    def __init__(self, states=()):
        self.states = list(states)
        self.calls = 0

    async def analyze_audio(self, audio):
        from pipecat.audio.vad.vad_analyzer import VADState
        self.calls += 1
        return self.states.pop(0) if self.states else VADState.QUIET


class _FakeStream:
    def __init__(self):
        self.waveforms = 0
        self.finished = False

    def accept_waveform(self, sample_rate, samples):
        self.waveforms += 1

    def input_finished(self):
        self.finished = True


class _FakeRecognizer:
    def __init__(self, texts=()):
        self.texts = list(texts)
        self.streams = []

    def create_stream(self):
        stream = _FakeStream()
        self.streams.append(stream)
        return stream

    def is_ready(self, stream):
        return False

    def decode_stream(self, stream):
        pass

    def get_result(self, stream):
        text = self.texts.pop(0) if self.texts else ''
        return type('_Result', (), {'text': text})()


class _InterruptionTarget:
    def __init__(self):
        self.calls = 0

    async def broadcast_interruption(self):
        self.calls += 1


class _Verifier:
    """Sync stand-in for the GigaAM second opinion (records the PCM it got)."""

    def __init__(self, texts=(), target=None):
        self.texts = list(texts)
        self.calls = 0
        self.audio = []
        self.target = target
        self.calls_at_call = []

    def __call__(self, pcm16):
        self.calls += 1
        self.audio.append(pcm16)
        if self.target is not None:
            self.calls_at_call.append(self.target.calls)
        return self.texts.pop(0) if self.texts else ''


class _AsyncVerifier:
    def __init__(self, text):
        self.text = text
        self.calls = 0

    async def __call__(self, pcm16):
        self.calls += 1
        await asyncio.sleep(0)
        return self.text


def _audio_frame():
    from pipecat.frames.frames import InputAudioRawFrame
    return InputAudioRawFrame(audio=(b'\x10\x00' * 320), sample_rate=16000, num_channels=1)


class WakeGateStagingTest(unittest.TestCase):
    """The wake gate stages open-dialog audio itself: stop phrases never reach STT."""

    def _make_gate(self, texts, session=None, state=None, stop_verifier=None):
        from wake_gate import ValeraWakeGate
        state = state if state is not None else {'text': ''}
        session = session or WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
        target = _InterruptionTarget()
        activities = []
        gate = ValeraWakeGate(
            vad=_FakeVad(),
            recognizer=_FakeRecognizer(texts),
            tts_text_state=state,
            session=session,
            interruption_target=target,
            on_activity=activities.append,
            stop_verifier=stop_verifier,
        )
        pushed = []

        async def fake_push(frame, direction=None):
            pushed.append(frame)

        gate.push_frame = fake_push
        return gate, session, pushed, target, activities

    async def _feed(self, gate, states):
        from pipecat.processors.frame_processor import FrameDirection
        gate._vad.states = list(states)
        frames = [_audio_frame() for _ in states]
        for frame in frames:
            await gate._on_audio(frame, FrameDirection.DOWNSTREAM)
        return frames

    async def _enter_speaking(self, session, state, text='Сейчас расскажу, что там с погодой.'):
        state['text'] = text
        now = time.monotonic()
        session.on_utterance('Валера, скажи привет', now)
        session.on_bot_started(now)

    def test_wake_toggle_pauses_and_resumes_listening(self):
        async def scenario():
            gate, session, pushed, target, activities = self._make_gate(['Валера, привет'])
            gate.set_wake_enabled(False)
            self.assertFalse(gate.wake_enabled)
            await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(pushed, [], 'при выключенном голосовом имени аудио не уходит в STT')
            self.assertEqual(session.mode, 'sleeping')
            gate._recognizer.texts.append('Валера, привет')
            gate.set_wake_enabled(True)
            self.assertTrue(gate.wake_enabled)
            await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertGreater(len(pushed), 0, 'после включения голосовое имя снова слышно')
        asyncio.run(scenario())

    def test_sleeping_hears_stop_and_forwards_nothing(self):
        async def scenario():
            gate, session, pushed, target, activities = self._make_gate(['Валера, стоп'])
            await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(pushed, [])
            self.assertEqual(session.mode, 'sleeping')
            self.assertEqual(target.calls, 0)
            self.assertFalse(session.should_forward_audio())
        asyncio.run(scenario())

    def test_gate_armed_drops_stop_and_hears_next_name(self):
        async def scenario():
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            self.assertEqual(session.on_utterance('Валера', time.monotonic()), 'arm')
            gate, session, pushed, target, activities = self._make_gate(['стоп'], session=session, state=state)
            await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(pushed, [], '«стоп» после имени не уходит в STT/LLM')
            self.assertEqual(session.mode, 'sleeping')
            self.assertEqual(target.calls, 0)
            self.assertFalse(session.should_forward_audio())
            self.assertEqual(activities[-1], 'listening')
            gate._recognizer.texts.append('Валера')
            await self._feed(gate, [VADState.STARTING, VADState.QUIET])
            self.assertEqual(session.mode, 'armed', 'после стоп-команды снова активирует только имя')
            self.assertEqual(pushed, [])
        asyncio.run(scenario())

    def test_gate_armed_forwards_command_after_utterance(self):
        async def scenario():
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            session.on_utterance('Валера', time.monotonic())
            gate, session, pushed, target, activities = self._make_gate(['включи свет'], session=session, state=state)
            frames = await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(pushed, frames, 'обычная команда после имени уходит в STT целиком')
            self.assertEqual(session.mode, 'active')
            self.assertEqual(target.calls, 0)
        asyncio.run(scenario())

    def test_gate_active_stop_cancels_pending_reply(self):
        async def scenario():
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            session.on_utterance('Валера, скажи привет', time.monotonic())  # Валера ещё думает
            gate, session, pushed, target, activities = self._make_gate(['Валера, хватит'], session=session, state=state)
            await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(pushed, [])
            self.assertEqual(session.mode, 'sleeping')
            self.assertEqual(target.calls, 1, 'готовящийся ответ отменён')
            self.assertEqual(activities[-1], 'listening')
            self.assertTrue(gate._wait_for_bot_stop)
            self.assertEqual(session.on_utterance('просто продолжим', time.monotonic()), 'ignore')
        asyncio.run(scenario())

    def test_gate_active_ignores_wake_less_speech_while_thinking(self):
        async def scenario():
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            session.on_utterance('Валера, скажи привет', time.monotonic())
            gate, session, pushed, target, activities = self._make_gate(
                ['не надо', 'стоп', 'хватит'], session=session, state=state)
            for _ in range(3):
                await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(pushed, [], 'речь без имени, пока Валера думает, не перебивает и не озвучивается')
            self.assertEqual(session.mode, 'active')
            self.assertEqual(target.calls, 0, 'готовящийся ответ не отменён — Валера договорит')
        asyncio.run(scenario())

    def test_gate_active_wake_word_can_barge_in_while_thinking(self):
        async def scenario():
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            session.on_utterance('Валера, скажи привет', time.monotonic())
            gate, session, pushed, target, activities = self._make_gate(
                ['Валера, добавь подробностей'], session=session, state=state)
            frames = await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(pushed, frames, 'с именем «Валера» можно перебить и пока она думает')
            self.assertEqual(session.mode, 'active')
            self.assertEqual(target.calls, 0)
        asyncio.run(scenario())

    def test_gate_proactive_announcement_never_opens_followup(self):
        async def scenario():
            from pipecat.frames.frames import BotStartedSpeakingFrame, BotStoppedSpeakingFrame
            from pipecat.processors.frame_processor import FrameDirection
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            gate, session, pushed, target, activities = self._make_gate(['да', 'Валера, да'], session=session, state=state)
            gate.expect_proactive_speech()
            await gate.process_frame(BotStartedSpeakingFrame(), FrameDirection.UPSTREAM)
            self.assertEqual(session.mode, 'speaking')
            await gate.process_frame(BotStoppedSpeakingFrame(), FrameDirection.UPSTREAM)
            self.assertEqual(session.mode, 'sleeping', 'после объявления «Требуется решение по сессии…» follow-up не открывается')
            self.assertFalse(session.should_forward_audio())
            pushed.clear()
            await asyncio.sleep(0.45)
            await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(pushed, [], '«да» без имени после объявления — шум, в STT/LLM не уходит')
            self.assertEqual(session.mode, 'sleeping')
            self.assertEqual(activities[-1], 'listening')
            await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(session.mode, 'active', '«Валера, да» с именем снова активирует Валеру')
            self.assertTrue(pushed, 'фраза с именем уходит в STT')
            await gate.process_frame(BotStartedSpeakingFrame(), FrameDirection.UPSTREAM)
            await gate.process_frame(BotStoppedSpeakingFrame(), FrameDirection.UPSTREAM)
            self.assertEqual(session.mode, 'followup', 'обычный ответ снова открывает 5-секундное окно')
        asyncio.run(scenario())

    def test_gate_speaking_stop_interrupts_and_never_opens_followup(self):
        async def scenario():
            from pipecat.frames.frames import BotStartedSpeakingFrame, BotStoppedSpeakingFrame
            from pipecat.processors.frame_processor import FrameDirection
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            await self._enter_speaking(session, state)
            gate, session, pushed, target, activities = self._make_gate(['Валера, стоп'], session=session, state=state)
            await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(pushed, [])
            self.assertEqual(session.mode, 'sleeping')
            self.assertEqual(target.calls, 1, 'текущая озвучка оборвана')
            self.assertEqual(activities[-1], 'listening')
            self.assertTrue(gate._wait_for_bot_stop)
            self.assertLessEqual(gate._suppress_bot_started_until, time.monotonic() + 1.01)
            # A reply that was being cancelled still announces its start; it must not reopen the dialog.
            await gate.process_frame(BotStartedSpeakingFrame(), FrameDirection.UPSTREAM)
            self.assertEqual(session.mode, 'sleeping', 'поздний BotStarted не возвращает режим speaking')
            await gate.process_frame(BotStoppedSpeakingFrame(), FrameDirection.UPSTREAM)
            self.assertEqual(session.mode, 'sleeping', 'после стоп-команды follow-up окно не открывается')
            self.assertFalse(session.should_forward_audio())
            self.assertFalse(session.followup_ready(time.monotonic()))
            self.assertFalse(session.tick(time.monotonic() + 10.0))
            self.assertEqual(session.mode, 'sleeping')
            # After the echo cooldown a fresh "Валера" wakes her again.
            await asyncio.sleep(0.45)
            gate._resume_after = 0.0
            gate._recognizer.texts.append('Валера')
            pushed.clear()
            await self._feed(gate, [VADState.STARTING, VADState.QUIET])
            self.assertEqual(session.mode, 'armed', 'новый диалог начинается только с имени')
            self.assertEqual(pushed, [])
        asyncio.run(scenario())

    def test_gate_speaking_name_only_still_waits_for_command(self):
        async def scenario():
            from pipecat.frames.frames import BotStoppedSpeakingFrame
            from pipecat.processors.frame_processor import FrameDirection
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            await self._enter_speaking(session, state, text='Сейчас расскажу.')
            gate, session, pushed, target, activities = self._make_gate(['Валера'], session=session, state=state)
            await self._feed(gate, [VADState.STARTING, VADState.QUIET])
            self.assertEqual(pushed, [])
            self.assertEqual(session.mode, 'armed')
            self.assertEqual(target.calls, 1)
            await gate.process_frame(BotStoppedSpeakingFrame(), FrameDirection.UPSTREAM)
            self.assertEqual(session.mode, 'armed', 'после имени без стоп-слова ждёт команду, а не 5с follow-up')
        asyncio.run(scenario())

    def test_gate_speaking_stop_ignored_when_tts_text_has_wake_word(self):
        async def scenario():
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            await self._enter_speaking(session, state, text='Я Валера, ваш помощник.')
            gate, session, pushed, target, activities = self._make_gate(['Валера, стоп'], session=session, state=state)
            await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(pushed, [])
            self.assertEqual(session.mode, 'speaking')
            self.assertEqual(target.calls, 0)
        asyncio.run(scenario())

    def test_gate_followup_stages_and_stop_closes_window(self):
        async def scenario():
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            now = time.monotonic()
            session.on_utterance('Валера, скажи привет', now)
            session.on_bot_started(now)
            self.assertEqual(session.on_bot_stopped(time.monotonic()), 'followup')
            gate, session, pushed, target, activities = self._make_gate(
                ['и ещё вопрос', 'хватит', 'Валера, стоп', 'просто шум'], session=session, state=state)
            await asyncio.sleep(0.45)
            frames = await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(pushed, frames, 'обычная фраза без имени в 5-секундном окне уходит в STT')
            self.assertEqual(session.mode, 'followup')
            self.assertEqual(gate._vad.calls, 3, 'VAD в follow-up опрашивается один раз на кадр')
            pushed.clear()
            await self._feed(gate, [VADState.STARTING, VADState.QUIET])
            self.assertEqual(len(pushed), 2, 'простое «хватит» без имени — не стоп-команда')
            self.assertEqual(session.mode, 'followup')
            pushed.clear()
            await self._feed(gate, [VADState.STARTING, VADState.QUIET])
            self.assertEqual(pushed, [], '«Валера, стоп» в окне follow-up не уходит в STT')
            self.assertEqual(session.mode, 'sleeping')
            self.assertFalse(session.should_forward_audio())
            await self._feed(gate, [VADState.STARTING, VADState.QUIET])
            self.assertEqual(pushed, [], 'после стоп-команды посторонняя фраза не принимается')
            self.assertEqual(session.mode, 'sleeping')
            self.assertEqual(target.calls, 0)
        asyncio.run(scenario())

    def test_verifier_rescues_dropped_stop_word_in_sleeping(self):
        async def scenario():
            verifier = _Verifier(['Валера, всё'])
            gate, session, pushed, target, activities = self._make_gate(['валера'], stop_verifier=verifier)
            await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(verifier.calls, 1)
            self.assertEqual(len(verifier.audio[0]), 3 * 640, 'на проверку уходит PCM всей реплики')
            self.assertEqual(pushed, [])
            self.assertEqual(session.mode, 'sleeping',
                             '«валера» от быстрого распознавателя + «Валера, всё» от GigaAM = стоп')
            self.assertFalse(session.should_forward_audio())
            self.assertEqual(target.calls, 0)
        asyncio.run(scenario())

    def test_verifier_rescues_stop_while_speaking(self):
        async def scenario():
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            await self._enter_speaking(session, state)
            verifier = _Verifier(['Валера, стоп'])
            gate, session, pushed, target, activities = self._make_gate(
                ['валера'], session=session, state=state, stop_verifier=verifier)
            verifier.target = target
            await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(verifier.calls, 1)
            self.assertEqual(verifier.calls_at_call, [1], 'озвучка прерывается до ожидания второй проверки')
            self.assertEqual(pushed, [])
            self.assertEqual(session.mode, 'sleeping')
            self.assertEqual(target.calls, 1, 'повторного прерывания нет')
            self.assertTrue(gate._wait_for_bot_stop)
            self.assertEqual(activities[-1], 'listening')
        asyncio.run(scenario())

    def test_verifier_keeps_name_only_and_waits_for_command(self):
        async def scenario():
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            await self._enter_speaking(session, state)
            verifier = _Verifier(['Валера'])
            gate, session, pushed, target, activities = self._make_gate(
                ['валера'], session=session, state=state, stop_verifier=verifier)
            verifier.target = target
            await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(verifier.calls, 1)
            self.assertEqual(verifier.calls_at_call, [1], 'имя по-прежнему сразу прерывает озвучку')
            self.assertEqual(target.calls, 1)
            self.assertEqual(pushed, [])
            self.assertEqual(session.mode, 'armed', 'после подтверждённого «Валера» без стоп-слова ждёт команду')
        asyncio.run(scenario())

    def test_verifier_not_called_when_fast_recognizer_hears_the_stop_word(self):
        async def scenario():
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            await self._enter_speaking(session, state)
            verifier = _Verifier(['Валера, стоп'])
            gate, session, pushed, target, activities = self._make_gate(
                ['валера сто'], session=session, state=state, stop_verifier=verifier)
            await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(verifier.calls, 0, 'уверенное «стоп» (обрезанное до «сто») не требует второй проверки')
            self.assertEqual(session.mode, 'sleeping')
            self.assertEqual(target.calls, 1)
        asyncio.run(scenario())

    def test_verifier_not_called_for_long_or_clear_commands(self):
        async def scenario():
            verifier = _Verifier(['что-то'])
            gate, session, pushed, target, activities = self._make_gate(
                ['валера расскажи про стоп кран'], stop_verifier=verifier)
            frames = await self._feed(gate, [VADState.STARTING, VADState.SPEAKING, VADState.QUIET])
            self.assertEqual(verifier.calls, 0)
            self.assertEqual(pushed, frames)
            self.assertEqual(session.mode, 'active')
        asyncio.run(scenario())

    def test_verifier_rescues_empty_armed_utterance(self):
        async def scenario():
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            session.on_utterance('Валера', time.monotonic())
            verifier = _Verifier(['всё'])
            gate, session, pushed, target, activities = self._make_gate(
                [''], session=session, state=state, stop_verifier=verifier)
            await self._feed(gate, [VADState.STARTING, VADState.QUIET])
            self.assertEqual(verifier.calls, 1)
            self.assertEqual(pushed, [])
            self.assertEqual(session.mode, 'sleeping')
        asyncio.run(scenario())

    def test_async_verifier_is_awaited(self):
        async def scenario():
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            await self._enter_speaking(session, state)
            verifier = _AsyncVerifier('Валера, хватит')
            gate, session, pushed, target, activities = self._make_gate(
                ['валера'], session=session, state=state, stop_verifier=verifier)
            await self._feed(gate, [VADState.STARTING, VADState.QUIET])
            self.assertEqual(verifier.calls, 1)
            self.assertEqual(session.mode, 'sleeping')
            self.assertEqual(pushed, [])
        asyncio.run(scenario())

    def test_verifier_failure_falls_back_to_quick_result(self):
        async def scenario():
            state = {'text': ''}
            session = WakeSession(tts_text_state=state, armed_timeout=12.0, active_timeout=60.0, cooldown=0.4)
            await self._enter_speaking(session, state)

            def broken(pcm16):
                raise RuntimeError('gigaam unavailable')

            gate, session, pushed, target, activities = self._make_gate(
                ['валера'], session=session, state=state, stop_verifier=broken)
            await self._feed(gate, [VADState.STARTING, VADState.QUIET])
            self.assertEqual(session.mode, 'armed', 'при сбое проверки имя всё равно прерывает озвучку')
            self.assertEqual(target.calls, 1)
            self.assertEqual(pushed, [])
        asyncio.run(scenario())


class DialogueModeTest(unittest.TestCase):
    """«Режим диалога»: 0 = после реплики ждём только имя; смена на лету."""

    def test_zero_followup_disables_window_after_reply(self):
        session = WakeSession(tts_text_state={'text': ''}, followup_timeout=0.0)
        self.assertEqual(session.on_utterance('Валера, привет', 100.0), 'forward_and_active')
        self.assertEqual(session.on_bot_started(101.0), 'speaking')
        self.assertEqual(session.on_bot_stopped(102.0), 'sleeping')
        self.assertFalse(session.should_forward_audio())
        self.assertEqual(session.on_utterance('спасибо', 102.5), 'ignore')
        self.assertEqual(session.mode, 'sleeping')
        self.assertEqual(session.on_utterance('Валера, да', 103.0), 'forward_and_active')

    def test_live_setting_change(self):
        session = WakeSession(tts_text_state={'text': ''}, followup_timeout=5.0)
        session.on_utterance('Валера, привет', 100.0)
        session.on_bot_started(101.0)
        self.assertEqual(session.on_bot_stopped(102.0), 'followup')
        session.set_followup_timeout(0.0, 102.5)
        self.assertEqual(session.mode, 'sleeping')
        self.assertEqual(session.on_utterance('спасибо', 102.8), 'ignore')
        session.set_followup_timeout(2.0, 103.0)
        self.assertEqual(session.on_utterance('Валера, привет', 104.0), 'forward_and_active')
        session.on_bot_started(105.0)
        self.assertEqual(session.on_bot_stopped(106.0), 'followup')
        self.assertFalse(session.tick(107.99))
        self.assertTrue(session.tick(108.0))
        self.assertEqual(session.mode, 'sleeping')

    def test_shorten_active_followup_window(self):
        session = WakeSession(tts_text_state={'text': ''}, followup_timeout=5.0)
        session.on_utterance('Валера, привет', 100.0)
        session.on_bot_started(101.0)
        session.on_bot_stopped(102.0)
        session.set_followup_timeout(1.0, 102.5)
        self.assertEqual(session.mode, 'followup')
        self.assertFalse(session.tick(103.49))
        self.assertTrue(session.tick(103.5))
        self.assertEqual(session.mode, 'sleeping')


if __name__ == '__main__':
    unittest.main(verbosity=2)
