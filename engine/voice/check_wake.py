"""Check wake-word detection on synthetic Silero v5_6_ru speech.

Uses the real models in engine/models/sherpa-streaming-ru and the same
OnlineRecognizer configuration as the local voice process."""
import json
import os
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'out')
CACHE = os.path.join(HERE, '.cache')
os.makedirs(OUT, exist_ok=True)
os.makedirs(CACHE, exist_ok=True)
os.environ.setdefault('HF_HOME', os.path.join(CACHE, 'huggingface'))

from pipecat_ru.tts.silero import load_silero_tts  # noqa: E402
from wake_gate import create_wake_recognizer, wake_match  # noqa: E402

SPEAKERS = ('aidar', 'baya', 'kseniya', 'xenia', 'eugene')
PHRASE = 'Валера, скажи привет.'
NEGATIVES = (
    'Сегодня хорошая погода, но я не знаю, что будет завтра.',
    'Позвони маме и узнай, как у неё дела.',
)


def resample_16k(audio, sr=48000):
    if sr == 16000:
        return audio.astype('float32')
    n = int(round(len(audio) * 16000 / sr))
    return np.interp(np.linspace(0, len(audio) - 1, n), np.arange(len(audio)), audio).astype('float32')


def write_wav(path, samples):
    import wave
    pcm = np.clip(samples, -1.0, 1.0)
    pcm = (pcm * 32767.0).astype('<i2')
    with wave.open(path, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(pcm.tobytes())


def recognize(recognizer, samples):
    stream = recognizer.create_stream()
    chunk = 3200  # 200 ms
    for start in range(0, len(samples), chunk):
        stream.accept_waveform(16000, samples[start:start + chunk])
        while recognizer.is_ready(stream):
            recognizer.decode_stream(stream)
    stream.accept_waveform(16000, np.zeros(4800, dtype='float32'))
    stream.input_finished()
    while recognizer.is_ready(stream):
        recognizer.decode_stream(stream)
    result = recognizer.get_result(stream)
    return str(getattr(result, 'text', result) or '')


def main():
    t0 = time.time()
    model = load_silero_tts('v5_6_ru', device='cpu')
    print('LOADED', json.dumps({'seconds': round(time.time() - t0, 2)}), flush=True)
    recognizer = create_wake_recognizer()
    results = []
    for speaker in SPEAKERS:
        audio = model.apply_tts(text=PHRASE, speaker=speaker, sample_rate=48000, put_accent=True, put_yo=True)
        arr = audio.cpu().numpy() if hasattr(audio, 'cpu') else np.asarray(audio)
        samples = resample_16k(np.asarray(arr, dtype='float32'))
        write_wav(os.path.join(OUT, 'wake-' + speaker + '.wav'), samples)
        text = recognize(recognizer, samples)
        hit = wake_match(text)['hit']
        results.append({'kind': 'positive', 'speaker': speaker, 'hit': hit, 'text': text})
        print('WAKE', json.dumps(results[-1], ensure_ascii=True), flush=True)
    for i, phrase in enumerate(NEGATIVES):
        audio = model.apply_tts(text=phrase, speaker='aidar', sample_rate=48000, put_accent=True, put_yo=True)
        arr = audio.cpu().numpy() if hasattr(audio, 'cpu') else np.asarray(audio)
        samples = resample_16k(np.asarray(arr, dtype='float32'))
        write_wav(os.path.join(OUT, 'wake-negative-' + str(i) + '.wav'), samples)
        text = recognize(recognizer, samples)
        hit = wake_match(text)['hit']
        results.append({'kind': 'negative', 'speaker': 'aidar', 'hit': hit, 'text': text})
        print('WAKE', json.dumps(results[-1], ensure_ascii=True), flush=True)
    positive_hits = sum(1 for r in results if r['kind'] == 'positive' and r['hit'])
    false_hits = sum(1 for r in results if r['kind'] == 'negative' and r['hit'])
    summary = {'positive': positive_hits, 'positive_total': len(SPEAKERS), 'false_hits': false_hits, 'negative_total': len(NEGATIVES)}
    print('WAKE_SUMMARY', json.dumps(summary), flush=True)
    return 0 if positive_hits >= 4 and false_hits == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
