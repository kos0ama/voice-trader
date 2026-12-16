// ピアノロールの表示音域（縦軸）の計算。
// 音を 1 つでも取りこぼさないように、余白を付けて最小・最大の幅に収める。

export const DEFAULT_MIN_SPAN = 12; // 最低 1 オクターブ
export const DEFAULT_MAX_SPAN = 48; // 最大 4 オクターブ

/**
 * 音域を表示用に整える。狭すぎれば広げ、広すぎれば中央を保って縮める。
 * @returns {{lo: number, hi: number}}
 */
export function fitRange(minMidi, maxMidi, opts = {}) {
  const margin = opts.margin ?? 1;
  const minSpan = opts.minSpan ?? DEFAULT_MIN_SPAN;
  const maxSpan = opts.maxSpan ?? DEFAULT_MAX_SPAN;
  if (!Number.isFinite(minMidi) || !Number.isFinite(maxMidi)) return { lo: 45, hi: 69 };

  let lo = Math.floor(Math.min(minMidi, maxMidi)) - margin;
  let hi = Math.ceil(Math.max(minMidi, maxMidi)) + margin;

  if (hi - lo < minSpan) {
    const mid = (lo + hi) / 2;
    lo = Math.round(mid - minSpan / 2);
    hi = lo + minSpan;
  } else if (hi - lo > maxSpan) {
    const mid = (lo + hi) / 2;
    lo = Math.round(mid - maxSpan / 2);
    hi = lo + maxSpan;
  }
  return { lo, hi };
}

/** 中心の音と幅（オクターブ）から音域を作る。 */
export function rangeFromCenterSpan(centerMidi, spanOctaves) {
  const half = (spanOctaves * 12) / 2;
  return {
    lo: Math.round(centerMidi - half),
    hi: Math.round(centerMidi + half),
  };
}

/** 音域を 1 音分広げる（既に含まれていればそのまま）。 */
export function expandRange(range, midi) {
  return {
    lo: Math.min(range.lo, Math.floor(midi)),
    hi: Math.max(range.hi, Math.ceil(midi)),
  };
}
