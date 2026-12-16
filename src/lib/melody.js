// 伴奏入りの音源からメロディ（歌声）らしい音程線を作るための後処理。
//
// ポリフォニックな音源では、YIN が歌声ではなくベースや伴奏の倍音を拾い、
// 音程線が 1〜2 オクターブ上下に激しく飛ぶことがある。
// ここでは「近くの音程の中央値」から大きく離れたフレームだけを
// オクターブ単位で折り畳み、飛びを抑える。
//
// 注意: これはボーカル分離ではない。伴奏と歌声が同じ音域・同じタイミングで
// 鳴っている場合の誤検出までは取り除けない（本格的な分離には Demucs などの
// 音源分離モデルが必要）。

import { hzToMidi, midiToHz } from './notes.js';

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * 各有声フレームを、前後の中央値に近いオクターブへ折り畳む。
 *
 * @param {Array<{t: number, hz: number|null}>} frames
 * @param {{windowSec?: number, maxDistance?: number, clampLo?: number|null, clampHi?: number|null}} [opts]
 *   windowSec   中央値を取る時間窓（秒）
 *   maxDistance 中央値からこの半音数以上離れたフレームだけ折り畳む
 *   clampLo/Hi  折り畳み後に収めたい音域（MIDI）。音高クラスは変えずにオクターブだけ移動する
 */
export function foldOctavesToMedian(frames, opts = {}) {
  const windowSec = opts.windowSec ?? 0.9;
  const maxDistance = opts.maxDistance ?? 10.5;
  const clampLo = opts.clampLo ?? null;
  const clampHi = opts.clampHi ?? null;

  const out = frames.map((f) => ({ ...f }));

  const voiced = [];
  frames.forEach((f, i) => {
    if (f.hz) voiced.push({ i, t: f.t, midi: hzToMidi(f.hz) });
  });
  if (voiced.length < 3) return out;

  const times = voiced.map((v) => v.t);
  let lo = 0;
  let hi = 0;

  for (const v of voiced) {
    while (times[lo] < v.t - windowSec / 2) lo++;
    while (hi < times.length && times[hi] <= v.t + windowSec / 2) hi++;
    const localMedian = median(voiced.slice(lo, hi).map((x) => x.midi));
    if (localMedian == null) continue;

    let midi = v.midi;
    // 中央値から大きく離れた音は、オクターブ違いの誤検出とみなして寄せる
    if (Math.abs(midi - localMedian) > maxDistance) {
      midi += 12 * Math.round((localMedian - midi) / 12);
    }
    // 音高クラスを保ったまま、声域に収める
    if (clampLo != null && clampHi != null) {
      while (midi < clampLo && midi + 12 <= clampHi) midi += 12;
      while (midi > clampHi && midi - 12 >= clampLo) midi -= 12;
    }

    out[v.i].hz = midiToHz(midi);
    out[v.i].foldedMidi = midi;
  }
  return out;
}

/** 有声フレームの MIDI の分位点を返す（表示音域の決定などに使う）。 */
export function midiPercentile(frames, p) {
  const midis = frames.filter((f) => f.hz).map((f) => hzToMidi(f.hz)).sort((a, b) => a - b);
  if (!midis.length) return null;
  const index = Math.min(midis.length - 1, Math.max(0, Math.floor(p * (midis.length - 1))));
  return midis[index];
}
