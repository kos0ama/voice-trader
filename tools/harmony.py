# リード／ハモリ（バッキング）分離。
# Mel-Band RoFormer Duality + KARA2 student モデルで、44.1kHz ステレオ音声を
# 11 秒ずつ処理し、リードとハモリの WAV を書き出す。
#
#   python tools/harmony.py <input.wav> <lead.wav> <backing.wav>
#
# モデルは models/mel-band-roformer/ に置く（HARMONY_MODEL_DIR で変更可）。
import os
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
import yaml
from safetensors.torch import load_file

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'tools' / 'vendor'))

from musetric_toolkit.separate_audio.roformer.lead_backing_roformer import (  # noqa: E402
    LeadBackingRoformer,
)

SAMPLE_RATE = 44100
WINDOW = SAMPLE_RATE * 11
OVERLAP = SAMPLE_RATE * 2


def load_model() -> LeadBackingRoformer:
    release = Path(os.environ.get('HARMONY_MODEL_DIR', ROOT / 'models' / 'mel-band-roformer'))
    config = yaml.safe_load((release / 'config.yaml').read_text(encoding='utf-8'))['model']
    split_hidden = config.pop('split_hidden', 0)
    model = LeadBackingRoformer(**config, split_hidden=split_hidden)
    state = load_file(release / 'model.safetensors')
    missing, unexpected = model.load_state_dict(state, strict=False)
    if unexpected or any(not key.startswith('split_estimator.') for key in missing):
        raise SystemExit(f'unexpected={unexpected} missing={missing}')
    return model.eval()


def separate_into(model: LeadBackingRoformer, audio: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """[2, N] の音声からリードとハモリを返す。"""
    total = audio.shape[1]
    lead = np.zeros_like(audio)
    backing = np.zeros_like(audio)
    weight = np.zeros(total, dtype=np.float32)
    fade = np.maximum(np.hanning(WINDOW).astype(np.float32), 1e-3)

    hop = WINDOW - OVERLAP
    starts = list(range(0, max(1, total - WINDOW + hop), hop))
    for index, start in enumerate(starts):
        chunk = audio[:, start:start + WINDOW]
        if chunk.shape[1] < WINDOW:
            chunk = np.pad(chunk, ((0, 0), (0, WINDOW - chunk.shape[1])))
        tensor = torch.from_numpy(chunk).unsqueeze(0)
        with torch.no_grad():
            stems = model.separate(tensor)

        length = min(WINDOW, total - start)
        lead[:, start:start + length] += stems['lead'][0].numpy()[:, :length] * fade[:length]
        backing[:, start:start + length] += stems['backing'][0].numpy()[:, :length] * fade[:length]
        weight[start:start + length] += fade[:length]
        print(f'window {index + 1}/{len(starts)}', flush=True)

    weight = np.maximum(weight, 1e-3)
    return lead / weight, backing / weight


def main() -> None:
    if len(sys.argv) != 4:
        raise SystemExit('usage: harmony.py <input.wav> <lead.wav> <backing.wav>')
    input_path, lead_path, backing_path = map(Path, sys.argv[1:])
    lead_path.parent.mkdir(parents=True, exist_ok=True)
    backing_path.parent.mkdir(parents=True, exist_ok=True)

    audio, sample_rate = sf.read(input_path, always_2d=True, dtype='float32')
    if sample_rate != SAMPLE_RATE:
        import librosa
        audio = librosa.resample(audio.T, orig_sr=sample_rate, target_sr=SAMPLE_RATE).T
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)
    audio = audio[:, :2].T

    model = load_model()
    lead, backing = separate_into(model, audio)

    # 2段目: KARA2（カラオケモデル）でボーカルをリード／ハモリに分け直す。
    # モデルが無い場合や HARMONY_SPLIT=roformer のときは 1 段目の結果をそのまま使う。
    kara2_path = Path(os.environ.get('KARA2_MODEL_DIR', ROOT / 'models' / 'kara2')) / 'kara2.onnx'
    if os.environ.get('HARMONY_SPLIT', 'kara2') != 'roformer' and kara2_path.exists():
        sys.path.insert(0, str(ROOT / 'tools'))
        from kara2 import split_vocals

        vocals = (lead + backing).T
        backing2, lead2 = split_vocals(vocals)
        backing = backing2.T
        lead = lead2.T
        print('kara2 split applied', flush=True)

    sf.write(lead_path, lead.T, SAMPLE_RATE)
    sf.write(backing_path, backing.T, SAMPLE_RATE)
    print('done', flush=True)


if __name__ == '__main__':
    main()
