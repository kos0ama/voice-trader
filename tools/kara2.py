# KARA2（UVR MDX-Net カラオケ）でボーカルをリード／ハモリに分ける。
#   入力は分離済みのボーカル（44.1kHz ステレオ）。
#   python tools/kara2.py <vocals.wav> <backing.wav> <lead.wav>
#
# モデルは models/kara2/kara2.onnx に置く（KARA2_MODEL_DIR で変更可）。
# ホスト側の契約（STFT・チャンク・分割式）はモデルカードの仕様に従う:
#   https://huggingface.co/musetric/uvr-mdxnet-kara2-onnx
import os
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
SAMPLE_RATE = 44100
N_FFT = 5120
HOP = 1024
DIM_F = 2048
DIM_T = 256
COMPENSATION = 1.065


def _window():
    return 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(N_FFT) / N_FFT)


def stft(x: np.ndarray) -> np.ndarray:
    """[channels, N] → 複素スペクトル [channels, bins, frames]（中央寄せ・reflect）。"""
    pad = N_FFT // 2
    x = np.pad(x, ((0, 0), (pad, pad)), mode='reflect')
    frames = 1 + (x.shape[1] - N_FFT) // HOP
    window = _window()
    out = np.zeros((x.shape[0], N_FFT // 2 + 1, frames), dtype=np.complex64)
    for i in range(frames):
        out[:, :, i] = np.fft.rfft(x[:, i * HOP:i * HOP + N_FFT] * window, axis=-1)
    return out


def istft(spec: np.ndarray, length: int) -> np.ndarray:
    window = _window()
    frames = spec.shape[2]
    total = (frames - 1) * HOP + N_FFT
    acc = np.zeros((spec.shape[0], total), dtype=np.float64)
    weight = np.zeros(total, dtype=np.float64)
    for i in range(frames):
        segment = np.fft.irfft(spec[:, :, i], n=N_FFT, axis=-1)
        acc[:, i * HOP:i * HOP + N_FFT] += segment * window
        weight[i * HOP:i * HOP + N_FFT] += window ** 2
    acc /= np.maximum(weight, 1e-8)
    return acc[:, N_FFT // 2:N_FFT // 2 + length]


def split_vocals(vocals: np.ndarray, progress=None) -> tuple[np.ndarray, np.ndarray]:
    """[samples, 2] のボーカル → (backing, lead)。"""
    model_path = Path(os.environ.get('KARA2_MODEL_DIR', ROOT / 'models' / 'kara2')) / 'kara2.onnx'
    if not model_path.exists():
        raise SystemExit(f'KARA2 モデルがありません: {model_path}')

    audio = vocab = np.asarray(vocals, dtype=np.float32)[:, :2].T
    peak = max(float(np.abs(audio).max()), 1e-8)
    x = audio / peak

    spec = stft(x)
    frames = spec.shape[2]
    chunks = (frames + DIM_T - 1) // DIM_T
    padded = np.zeros((2, DIM_F, chunks * DIM_T), dtype=np.complex64)
    padded[:, :, :frames] = spec[:, :DIM_F]
    padded[:, :3, :] = 0

    session = ort.InferenceSession(str(model_path), providers=['CPUExecutionProvider'])
    input_name = session.get_inputs()[0].name
    out_spec = np.zeros((2, DIM_F, chunks * DIM_T), dtype=np.complex64)
    for c in range(chunks):
        chunk = padded[:, :, c * DIM_T:(c + 1) * DIM_T]
        tensor = np.zeros((1, 4, DIM_F, DIM_T), dtype=np.float32)
        tensor[0, 0] = chunk[0].real
        tensor[0, 1] = chunk[0].imag
        tensor[0, 2] = chunk[1].real
        tensor[0, 3] = chunk[1].imag
        out = session.run(None, {input_name: tensor})[0][0]
        out_spec[0, :, c * DIM_T:(c + 1) * DIM_T] = out[0] + 1j * out[1]
        out_spec[1, :, c * DIM_T:(c + 1) * DIM_T] = out[2] + 1j * out[3]
        if progress:
            progress(c + 1, chunks)
    out_spec = out_spec[:, :, :frames]

    full = np.zeros((2, N_FFT // 2 + 1, frames), dtype=np.complex64)
    full[:, :DIM_F] = out_spec
    separated = istft(full, x.shape[1])

    backing = (separated * peak).T
    lead = ((x - COMPENSATION * separated) * peak).T
    return backing, lead


def main() -> None:
    if len(sys.argv) != 4:
        raise SystemExit('usage: kara2.py <vocals.wav> <backing.wav> <lead.wav>')
    input_path, backing_path, lead_path = map(Path, sys.argv[1:])
    backing_path.parent.mkdir(parents=True, exist_ok=True)
    lead_path.parent.mkdir(parents=True, exist_ok=True)

    audio, sample_rate = sf.read(input_path, always_2d=True, dtype='float32')
    if sample_rate != SAMPLE_RATE:
        raise SystemExit(f'{SAMPLE_RATE} Hz の音声が必要です（{sample_rate} Hz）')
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)

    backing, lead = split_vocals(audio, progress=lambda done, total: print(f'chunk {done}/{total}', flush=True))
    sf.write(backing_path, backing, SAMPLE_RATE)
    sf.write(lead_path, lead, SAMPLE_RATE)
    print('done', flush=True)


if __name__ == '__main__':
    main()
