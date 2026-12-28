"""Smoke check: Silero v5_6_ru loads and all five presets synthesize WAV."""
import json, os, sys, time, wave
import numpy as np
from pipecat_ru.tts.silero import load_silero_tts

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'out')
os.makedirs(OUT, exist_ok=True)
t0 = time.time()
model = load_silero_tts('v5_6_ru', device='cpu')
print('LOADED', json.dumps({'model': 'v5_6_ru', 'seconds': round(time.time() - t0, 2)}), flush=True)
TEXT = 'Привет. Это Валера. Проверка последнего русского голоса Silero.'
results = []
for speaker in ('aidar', 'baya', 'kseniya', 'xenia', 'eugene'):
    started = time.time()
    audio = model.apply_tts(text=TEXT, speaker=speaker, sample_rate=48000, put_accent=True, put_yo=True)
    arr = audio.cpu().numpy() if hasattr(audio, 'cpu') else np.asarray(audio)
    pcm = np.clip(arr, -1.0, 1.0)
    pcm = (pcm * 32767.0).astype('<i2')
    path = os.path.join(OUT, 'silero-' + speaker + '.wav')
    with wave.open(path, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(48000); w.writeframes(pcm.tobytes())
    item = {'speaker': speaker, 'file': path, 'seconds': round(len(pcm) / 48000, 2), 'bytes': os.path.getsize(path), 'synthTime': round(time.time() - started, 2)}
    results.append(item)
    print('VOICE', json.dumps(item, ensure_ascii=False), flush=True)
print('SILERO_OK', json.dumps({'model': 'v5_6_ru', 'voices': len(results)}, ensure_ascii=False), flush=True)
