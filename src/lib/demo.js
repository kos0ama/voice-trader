// デモ用の合成歌声。マイクなしでも音程トレース・採点・ビブラート表示を試せる。
// オリジナルの短いメロディを、ビブラート付きの倍音構成で合成する。

import { midiToHz } from './notes.js';

export const DEMO_TITLE = 'デモ曲「小さなメロディ」';

// [MIDI ノート番号（0 は休符）, 長さ（秒）]
const MELODY = [
  [60, 0.4], [64, 0.4], [67, 0.4], [69, 0.4], [67, 0.6], [64, 0.4], [62, 0.4], [60, 0.8], [0, 0.3],
  [62, 0.4], [65, 0.4], [69, 0.4], [71, 0.4], [69, 0.6], [65, 0.4], [64, 0.4], [62, 0.8], [0, 0.3],
  [64, 0.4], [67, 0.4], [72, 0.4], [71, 0.4], [69, 0.4], [67, 0.4], [64, 0.4], [67, 0.8], [0, 0.3],
  [69, 0.4], [67, 0.4], [64, 0.4], [62, 0.4], [60, 1.2], [0, 0.6],
];

/**
 * デモメロディを Float32Array で合成する。
 * @param {number} sampleRate
 * @returns {{data: Float32Array, duration: number}}
 */
export function synthesizeDemoMelody(sampleRate = 44100) {
  const total = MELODY.reduce((sum, [, dur]) => sum + dur, 0) + 0.2;
  const data = new Float32Array(Math.ceil(total * sampleRate));
  let cursor = 0;

  for (const [midi, dur] of MELODY) {
    if (midi > 0) {
      const f0 = midiToHz(midi);
      const start = Math.floor(cursor * sampleRate);
      const length = Math.floor(dur * sampleRate);
      let phase = 0;
      for (let i = 0; i < length; i++) {
        const t = i / sampleRate;
        const env = Math.min(1, t / 0.02) * Math.min(1, (dur - t) / 0.08);
        // 0.2 秒後からビブラートを深くする
        const vibDepth = 0.006 * Math.min(1, Math.max(0, t - 0.2) / 0.2);
        const vibrato = 1 + vibDepth * Math.sin(2 * Math.PI * 5.2 * t);
        phase += (2 * Math.PI * f0 * vibrato) / sampleRate;
        const voice =
          Math.sin(phase) +
          0.38 * Math.sin(2 * phase) +
          0.18 * Math.sin(3 * phase) +
          0.08 * Math.sin(4 * phase);
        data[start + i] += 0.16 * env * voice;
      }
    }
    cursor += dur;
  }

  // 軽いフェードアウト
  const fade = Math.floor(0.2 * sampleRate);
  for (let i = 0; i < fade; i++) {
    data[data.length - 1 - i] *= i / fade;
  }
  return { data, duration: total };
}
