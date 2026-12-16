"""Demucs でボーカルと伴奏（ボーカル以外）に分離する。

使い方:
    .venv-demucs\\Scripts\\python.exe tools\\separate.py input.wav vocals.wav instrumental.wav

初回は htdemucs のモデル（約 80MB）をダウンロードするため時間がかかる。
"""
import argparse
import sys
import wave

import torch
from demucs.apply import apply_model
from demucs.audio import AudioFile
from demucs.pretrained import get_model


def write_wav(path: str, tensor: torch.Tensor, samplerate: int) -> None:
    """[channels, samples] の float テンソルを 16bit PCM WAV として保存する。"""
    data = tensor.clamp(-1, 1).transpose(0, 1).numpy()
    pcm = (data * 32767.0).astype("<i2")
    with wave.open(path, "wb") as w:
        w.setnchannels(data.shape[1])
        w.setsampwidth(2)
        w.setframerate(samplerate)
        w.writeframes(pcm.tobytes())


def main() -> int:
    parser = argparse.ArgumentParser(description="Separate vocals / instrumental with Demucs")
    parser.add_argument("input")
    parser.add_argument("vocals_output")
    parser.add_argument("instrumental_output")
    parser.add_argument("--model", default="htdemucs")
    parser.add_argument("--device", default="cpu")
    args = parser.parse_args()

    print(f"loading model: {args.model}", file=sys.stderr)
    model = get_model(args.model)
    model.eval()

    wav = AudioFile(args.input).read(
        streams=0, samplerate=model.samplerate, channels=model.audio_channels
    )
    print(f"input: {wav.shape[1] / model.samplerate:.1f}s @ {model.samplerate}Hz", file=sys.stderr)

    # 全体の平均・分散で正規化してから分離する（Demucs の推奨手順）
    ref = wav.mean(0)
    normalized = (wav - ref.mean()) / (ref.std() + 1e-8)

    with torch.no_grad():
        sources = apply_model(model, normalized[None], device=args.device, progress=True)[0]
    sources = sources * ref.std() + ref.mean()

    vocals = sources[model.sources.index("vocals")]
    instrumental = sources.sum(0) - vocals

    write_wav(args.vocals_output, vocals.cpu(), model.samplerate)
    write_wav(args.instrumental_output, instrumental.cpu(), model.samplerate)
    print("done", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
