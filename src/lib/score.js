// 音程の一致度と判定。
//
// セント（半音の 1/100）のずれから 0〜100 の一致度を計算する。
//   一致度 = clamp(100 - |ずれ|, 0, 100)
// 判定は 15 セント以内を PERFECT、35 セント以内を GREAT、
// 60 セント以内を GOOD、それ以上を MISS。

export const PERFECT_CENTS = 15;
export const GREAT_CENTS = 35;
export const GOOD_CENTS = 60;

export const JUDGE_LABELS = {
  perfect: 'PERFECT',
  great: 'GREAT',
  good: 'GOOD',
  bad: 'MISS',
  breath: 'Breath',
  none: '--',
};

/** セント差 → 0〜100 の一致度。 */
export function accuracyForCents(cents) {
  return Math.max(0, Math.min(100, 100 - Math.abs(cents)));
}

/** セント差 → 'perfect' | 'great' | 'good' | 'bad'。 */
export function judgeForCents(cents) {
  const abs = Math.abs(cents);
  if (abs <= PERFECT_CENTS) return 'perfect';
  if (abs <= GREAT_CENTS) return 'great';
  if (abs <= GOOD_CENTS) return 'good';
  return 'bad';
}

/**
 * 時間で重み付けした一致度の累積。
 * 原曲が鳴っている区間だけ add / addMiss を呼ぶ。
 */
export class ScoreTracker {
  constructor() {
    this.accuracySum = 0;
    this.weight = 0;
  }

  add(cents, dt) {
    this.accuracySum += accuracyForCents(cents) * dt;
    this.weight += dt;
  }

  /** 原曲は鳴っているのに歌えていない区間（重みだけ加算し、一致度 0 として扱う）。 */
  addMiss(dt) {
    this.weight += dt;
  }

  get score() {
    return this.weight > 0 ? this.accuracySum / this.weight : null;
  }

  reset() {
    this.accuracySum = 0;
    this.weight = 0;
  }
}
