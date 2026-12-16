// YIN 法による基本周波数（F0）推定。
//
// 参考文献: A. de Cheveigné, H. Kawahara,
//   "YIN, a fundamental frequency estimator for speech and music",
//   J. Acoust. Soc. Am. 111(4), 2002.
//
// 手順:
//   1. 差分関数 d(τ) = Σ (x[j] - x[j+τ])²  （積分窓は W/2）
//   2. 累積平均で正規化: d'(τ) = d(τ) / ((1/τ) Σ_{k=1..τ} d(k))  （CMNDF）
//   3. しきい値を下回る最初の谷を基本周期 τ として採用
//   4. 放物線補間で τ を小数精度にし、f0 = サンプリング周波数 / τ
//
// 純粋関数なので Node でもブラウザでも同じコードが動く。

/**
 * @param {Float32Array} buf 解析する波形（長さ W）
 * @param {number} sampleRate サンプリング周波数
 * @param {{minFreq?: number, maxFreq?: number, threshold?: number, rmsThreshold?: number}} [opts]
 * @returns {{hz: number, clarity: number, rms: number, tau: number} | {hz: null, clarity: number, rms: number} | null}
 */
export function detectPitch(buf, sampleRate, opts = {}) {
  const minFreq = opts.minFreq ?? 70;
  const maxFreq = opts.maxFreq ?? 1100;
  const threshold = opts.threshold ?? 0.15;
  const rmsThreshold = opts.rmsThreshold ?? 0.004;

  const W = buf.length;
  const half = W >> 1;
  if (!sampleRate || W < 256) return null;

  const tauMin = Math.max(2, Math.floor(sampleRate / maxFreq));
  const tauMax = Math.min(half - 1, Math.ceil(sampleRate / minFreq));
  if (tauMax <= tauMin + 2) return null;

  let energy = 0;
  for (let i = 0; i < W; i++) energy += buf[i] * buf[i];
  const rms = Math.sqrt(energy / W);
  if (rms < rmsThreshold) return null;

  // 1. 差分関数
  const d = new Float32Array(tauMax + 1);
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0;
    for (let j = 0; j < half; j++) {
      const diff = buf[j] - buf[j + tau];
      sum += diff * diff;
    }
    d[tau] = sum;
  }

  // 2. 累積平均で正規化
  const cmnd = new Float32Array(tauMax + 1);
  cmnd[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    running += d[tau];
    cmnd[tau] = running > 0 ? (d[tau] * tau) / running : 1;
  }

  // 3. しきい値を下回る最初の谷
  let tauEst = -1;
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (cmnd[tau] < threshold) {
      while (tau + 1 <= tauMax && cmnd[tau + 1] < cmnd[tau]) tau++;
      tauEst = tau;
      break;
    }
  }
  if (tauEst < 0) {
    let best = tauMin;
    for (let tau = tauMin + 1; tau <= tauMax; tau++) {
      if (cmnd[tau] < cmnd[best]) best = tau;
    }
    // 谷が浅すぎる（ノイズ・無声音）場合は音程なしとする
    if (cmnd[best] > 0.5) return { hz: null, clarity: 1 - cmnd[best], rms };
    tauEst = best;
  }

  // 4. 放物線補間
  let betterTau = tauEst;
  if (tauEst > 0 && tauEst < tauMax) {
    const s0 = cmnd[tauEst - 1];
    const s1 = cmnd[tauEst];
    const s2 = cmnd[tauEst + 1];
    const denom = 2 * (s0 + s2 - 2 * s1);
    if (Math.abs(denom) > 1e-12) {
      betterTau = tauEst + (s0 - s2) / denom;
    }
  }

  const clarity = 1 - cmnd[tauEst];
  const hz = sampleRate / betterTau;
  if (!(hz > 0) || !Number.isFinite(hz)) return { hz: null, clarity, rms };
  return { hz, clarity, rms, tau: betterTau };
}
