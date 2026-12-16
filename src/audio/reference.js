// 原曲音声の解析と、音程データの参照用ユーティリティ。

import { detectPitch } from '../lib/pitch.js';
import { medianFilterFrames } from '../lib/filters.js';
import { foldOctavesToMedian } from '../lib/melody.js';

/** AudioBuffer をモノラル Float32Array に変換。 */
export function toMono(audioBuffer) {
  const channels = audioBuffer.numberOfChannels;
  if (channels === 1) return audioBuffer.getChannelData(0);
  const length = audioBuffer.length;
  const out = new Float32Array(length);
  for (let c = 0; c < channels; c++) {
    const data = audioBuffer.getChannelData(c);
    for (let i = 0; i < length; i++) out[i] += data[i];
  }
  for (let i = 0; i < length; i++) out[i] /= channels;
  return out;
}

/**
 * 単純な間引き（Box フィルタ）でサンプリング周波数を下げる。
 * F0 解析は 1kHz 以下しか見ないので、12kHz 程度まで落とすと計算量が大きく減る。
 */
export function downsampleForPitch(data, sampleRate, targetRate = 12000) {
  if (sampleRate <= targetRate) return { data, sampleRate };
  const factor = Math.max(1, Math.round(sampleRate / targetRate));
  if (factor === 1) return { data, sampleRate };
  const out = new Float32Array(Math.floor(data.length / factor));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    const base = i * factor;
    for (let j = 0; j < factor; j++) sum += data[base + j];
    out[i] = sum / factor;
  }
  return { data: out, sampleRate: sampleRate / factor };
}

/**
 * 原曲全体の音程を解析する。
 * 10〜20ms ごとに YIN を実行し、中央値フィルタで外れ値を除去したフレーム列を返す。
 *
 * @param {AudioBuffer} audioBuffer
 * @param {{windowSize?: number, hopMs?: number, minFreq?: number, maxFreq?: number}} [opts]
 * @param {(progress: number) => void} [onProgress]
 */
export async function analyzeBuffer(audioBuffer, opts = {}, onProgress) {
  const mono = toMono(audioBuffer);
  const { data, sampleRate } = downsampleForPitch(mono, audioBuffer.sampleRate);
  const windowSize = opts.windowSize ?? 1024;
  const hop = Math.max(1, Math.round((sampleRate * (opts.hopMs ?? 20)) / 1000));
  const pitchOpts = {
    minFreq: opts.minFreq ?? 65,
    maxFreq: opts.maxFreq ?? 1100,
    rmsThreshold: opts.rmsThreshold ?? 0.0025,
  };

  const raw = [];
  for (let offset = 0; offset + windowSize <= data.length; offset += hop) {
    const res = detectPitch(data.subarray(offset, offset + windowSize), sampleRate, pitchOpts);
    const t = (offset + windowSize / 2) / sampleRate;
    raw.push({
      t,
      hz: res?.hz ?? null,
      clarity: res?.clarity ?? 0,
      rms: res?.rms ?? 0,
    });
    if (raw.length % 250 === 0) {
      onProgress?.(offset / data.length);
      // UI を止めないように 1 tick 譲る
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  onProgress?.(1);

  let frames = medianFilterFrames(raw, 2);
  // 伴奏入りの音源では、オクターブ違いの誤検出を折り畳んで音程線を安定させる
  if (opts.melodyPriority !== false) {
    frames = medianFilterFrames(
      foldOctavesToMedian(frames, { windowSec: 0.9, maxDistance: 10.5, clampLo: 45, clampHi: 84 }),
      2,
    );
  }
  return {
    frames,
    hopSec: hop / sampleRate,
    duration: audioBuffer.duration,
  };
}

/**
 * 指定時刻の音程フレームを返す。許容範囲外なら null。
 * フレームは一定間隔（hopSec）で並んでいるので添字計算で引ける。
 */
export function frameAt(ref, t) {
  if (!ref || !ref.frames.length) return null;
  // フレームの先頭時刻を基準に添字を計算する（窓の中心時刻のずれを吸収）
  const index = Math.round((t - ref.frames[0].t) / ref.hopSec);
  if (index < 0 || index >= ref.frames.length) return null;
  const frame = ref.frames[index];
  if (!frame || Math.abs(frame.t - t) > ref.hopSec * 1.5) return null;
  return frame;
}

/**
 * 連続した有声フレームを音符セグメントにまとめる。
 * 同じ半音が続く区間を 1 音符とし、短い無声ギャップ（子音など）は許容する。
 */
export function segmentNotes(frames, hopSec, { maxGapSec = 0.09, minDurationSec = 0.06 } = {}) {
  const segments = [];
  let current = null;

  const flush = () => {
    if (current && current.end - current.start >= minDurationSec) {
      segments.push({ start: current.start, end: current.end, midi: current.midi });
    }
    current = null;
  };

  for (const f of frames) {
    if (!f.hz) {
      if (current) {
        current.gap += hopSec;
        if (current.gap > maxGapSec) flush();
      }
      continue;
    }
    const midi = Math.round(69 + 12 * Math.log2(f.hz / 440));
    if (current && current.midi === midi) {
      current.end = f.t + hopSec / 2;
      current.gap = 0;
    } else {
      flush();
      current = { midi, start: f.t - hopSec / 2, end: f.t + hopSec / 2, gap: 0 };
    }
  }
  flush();
  return segments;
}

/** 指定時刻を含む音符セグメントを返す。 */
export function segmentAt(segments, t) {
  // セグメントは時系列順なので二分探索
  let lo = 0;
  let hi = segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = segments[mid];
    if (t < seg.start) hi = mid - 1;
    else if (t > seg.end) lo = mid + 1;
    else return seg;
  }
  return null;
}
