// ピッチ列の平滑化・外れ値除去。
// 音程は周波数ではなく MIDI ノート（対数スケール）で扱うと、
// 低音も高音も同じ重みで中央値を取れる。

import { hzToMidi, midiToHz } from './notes.js';

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * リアルタイム入力用のストリーミング平滑化。
 * 中央値フィルタ（外れ値除去）→ EMA（表示をなめらかに）の順に適用する。
 * 中央値を取るために medianRadius フレーム分の遅延が発生する。
 */
export class PitchSmoother {
  constructor({ medianRadius = 2, emaAlpha = 0.35, minVoiced = 3 } = {}) {
    this.medianRadius = medianRadius;
    this.emaAlpha = emaAlpha;
    this.minVoiced = minVoiced;
    this.buffer = [];
    this.emaMidi = null;
  }

  reset() {
    this.buffer = [];
    this.emaMidi = null;
  }

  /**
   * @param {{t: number, hz: number|null, clarity: number, rms: number}} frame
   * @returns {{t: number, hz: number|null, clarity: number, rms: number, midi?: number, rawHz?: number} | null}
   */
  push(frame) {
    this.buffer.push(frame);
    const span = this.medianRadius * 2 + 1;
    if (this.buffer.length < span) return null;
    const center = this.buffer[this.medianRadius];
    this.buffer.shift();

    const midis = [];
    for (const f of this.buffer) {
      if (f && f.hz) midis.push(hzToMidi(f.hz));
    }
    // 中央フレーム自体が無声音、または周囲に有声フレームが足りない → ノイズ扱い
    if (!center.hz || midis.length < this.minVoiced) {
      if (!center.hz) this.emaMidi = null;
      return { ...center, hz: null };
    }

    const med = median(midis);
    this.emaMidi = this.emaMidi == null
      ? med
      : this.emaMidi + this.emaAlpha * (med - this.emaMidi);
    return {
      ...center,
      hz: midiToHz(this.emaMidi),
      midi: this.emaMidi,
      rawHz: center.hz,
    };
  }
}

/**
 * オフライン解析用: 全フレームに中央値フィルタをかける。
 * 無声フレーム（hz === null）はそのまま残す。
 */
export function medianFilterFrames(frames, radius = 2) {
  const out = frames.map((f) => ({ ...f }));
  for (let i = 0; i < frames.length; i++) {
    if (!frames[i].hz) {
      out[i].hz = null;
      continue;
    }
    const midis = [];
    for (let j = Math.max(0, i - radius); j <= Math.min(frames.length - 1, i + radius); j++) {
      if (frames[j].hz) midis.push(hzToMidi(frames[j].hz));
    }
    if (midis.length < 3) {
      out[i].hz = null;
      continue;
    }
    out[i].hz = midiToHz(median(midis));
  }
  return out;
}
