"""Unit checks for the voice process helpers (no models or audio devices are touched)."""
import io
import os
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

import valera_voice as vv


class VoiceHelpersTest(unittest.TestCase):
    def test_five_speakers_and_latest_model(self):
        self.assertEqual(vv.SILERO_MODEL_ID, 'v5_6_ru')
        self.assertEqual(vv.SILERO_SPEAKERS, ('aidar', 'baya', 'kseniya', 'xenia', 'eugene'))

    def test_emit_is_single_line_marker(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            vv.emit('VALERA_VOICE_READY', preset='aidar', model='v5_6_ru')
        self.assertEqual(buf.getvalue(), 'VALERA_VOICE_READY {"preset": "aidar", "model": "v5_6_ru"}\n')

    def test_device_env(self):
        with patch.dict(os.environ, {'VALERA_VOICE_INPUT_DEVICE': '3'}, clear=False):
            self.assertEqual(vv.env_device('VALERA_VOICE_INPUT_DEVICE'), 3)
        with patch.dict(os.environ, {'VALERA_VOICE_INPUT_DEVICE': ''}, clear=False):
            self.assertIsNone(vv.env_device('VALERA_VOICE_INPUT_DEVICE'))
        with patch.dict(os.environ, {'VALERA_VOICE_INPUT_DEVICE': 'nope'}, clear=False):
            self.assertIsNone(vv.env_device('VALERA_VOICE_INPUT_DEVICE'))

    def test_normalizer_speaks_russian_numbers(self):
        n = vv.build_normalizer()
        out = n('Встреча 15.03.2025 в 14:30.')
        self.assertIn('пятнадцатое', out.lower())
        self.assertIn('четырнадцать', out.lower())
        self.assertNotIn('15.03', out)

    def test_only_v5_6_ru_is_allowed(self):
        old = os.environ.get('VALERA_VOICE_MODEL')
        old_sp = os.environ.get('VALERA_VOICE_SPEAKER')
        try:
            os.environ['VALERA_VOICE_MODEL'] = 'v5_ru'
            with self.assertRaises(ValueError):
                vv.build_pipeline(stt_model=object(), tts_model=object(), bridge_url='http://127.0.0.1:1/v1', bridge_token='x')
            os.environ['VALERA_VOICE_MODEL'] = 'v5_6_ru'
            os.environ['VALERA_VOICE_SPEAKER'] = 'nobody'
            with self.assertRaises(ValueError):
                vv.build_pipeline(stt_model=object(), tts_model=object(), bridge_url='http://127.0.0.1:1/v1', bridge_token='x')
        finally:
            if old is None: os.environ.pop('VALERA_VOICE_MODEL', None)
            else: os.environ['VALERA_VOICE_MODEL'] = old
            if old_sp is None: os.environ.pop('VALERA_VOICE_SPEAKER', None)
            else: os.environ['VALERA_VOICE_SPEAKER'] = old_sp

    def test_user_is_muted_while_bot_speaks(self):
        from pipecat.turns.user_mute import AlwaysUserMuteStrategy
        params = vv.build_user_params()
        self.assertTrue(any(isinstance(s, AlwaysUserMuteStrategy) for s in params.user_mute_strategies))

    def test_proactive_speak_marks_gate_before_queueing(self):
        import inspect
        src = inspect.getsource(vv.run)
        self.assertIn('task, speaker, wake_gate = build_pipeline(', src)
        self.assertIn('wake_gate.expect_proactive_speech()', src)
        self.assertLess(src.index('wake_gate.expect_proactive_speech()'), src.index('await task.queue_frame(TTSSpeakFrame'))

    def test_dialogue_mode_env_defaults_off(self):
        old = os.environ.pop('VALERA_VOICE_DIALOGUE_MODE_SECS', None)
        try:
            self.assertEqual(vv.env_dialogue_mode_seconds(), 0.0)
            for raw, want in [('', 0.0), ('0', 0.0), ('5', 5.0), ('2.5', 2.5), ('120', 60.0), ('-3', 0.0), ('nope', 0.0), ('nan', 0.0)]:
                os.environ['VALERA_VOICE_DIALOGUE_MODE_SECS'] = raw
                self.assertEqual(vv.env_dialogue_mode_seconds(), want, raw)
        finally:
            if old is None:
                os.environ.pop('VALERA_VOICE_DIALOGUE_MODE_SECS', None)
            else:
                os.environ['VALERA_VOICE_DIALOGUE_MODE_SECS'] = old

    def test_pipeline_uses_dialogue_mode_and_live_config(self):
        import inspect
        source = inspect.getsource(vv.build_pipeline)
        for marker in ('dialogue_mode_seconds = env_dialogue_mode_seconds()', 'WakeSession(tts_text_state=tts_text_state, followup_timeout=dialogue_mode_seconds)', 'session=wake_session'):
            self.assertIn(marker, source)
        run_source = inspect.getsource(vv.run)
        self.assertIn("message.get('type') == 'config'", run_source)
        self.assertIn("message.get('dialogueModeSeconds')", run_source)
        self.assertIn('wake_gate.session.set_followup_timeout', run_source)

    def test_pipeline_source_has_wake_gate_and_echo_tap(self):
        import inspect
        source = inspect.getsource(vv.build_pipeline)
        for marker in ('ValeraWakeGate', 'EchoTextTap', 'build_user_params', 'user_aggregator = aggregators.user()', 'interruption_target=user_aggregator', 'VALERA_VOICE_STATE', 'on_activity=publish_activity', 'GigaAMTranscriber', 'stop_verifier=verify_stop_audio'):
            self.assertIn(marker, source)


if __name__ == '__main__':
    unittest.main(verbosity=2)
