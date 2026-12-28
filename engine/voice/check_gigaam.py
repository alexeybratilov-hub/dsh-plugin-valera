"""Smoke check: GigaAM v3 loads on CPU and transcribes the Silero test WAV."""
import json, os, time
import numpy as np
import soundfile as sf

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'out')
CACHE = os.path.join(HERE, '.cache')
os.makedirs(os.path.join(CACHE, 'gigaam'), exist_ok=True)
os.makedirs(os.path.join(CACHE, 'huggingface'), exist_ok=True)
os.environ.setdefault('HF_HOME', os.path.join(CACHE, 'huggingface'))
from pipecat_ru.stt.gigaam import load_gigaam_model, GigaAMTranscriber
t0 = time.time()
model = load_gigaam_model('v3_e2e_rnnt', source='auto', device='cpu', download_root=os.path.join(CACHE, 'gigaam'))
print('GIGAAM_LOADED', json.dumps({'seconds': round(time.time() - t0, 2)}), flush=True)
results = []
for speaker in ('aidar', 'baya', 'kseniya', 'xenia', 'eugene'):
    path = os.path.join(OUT, 'silero-' + speaker + '.wav')
    audio, sr = sf.read(path, dtype='float32')
    if audio.ndim > 1: audio = audio[:, 0]
    if sr != 16000:
        n = int(round(len(audio) * 16000 / sr))
        audio = np.interp(np.linspace(0, len(audio) - 1, n), np.arange(len(audio)), audio).astype(np.float32)
    started = time.time()
    text = GigaAMTranscriber(model).transcribe(audio)
    item = {'speaker': speaker, 'seconds': round(time.time() - started, 2), 'text': text}
    results.append(item)
    print('ASR', json.dumps(item, ensure_ascii=False), flush=True)
print('GIGAAM_OK', json.dumps({'voices': len(results)}, ensure_ascii=False), flush=True)
