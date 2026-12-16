// 周波数と音名（12平均律）の相互変換。

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);

/** 周波数(Hz) → MIDIノート番号（小数）。A4 = 69 = 440Hz。 */
export function hzToMidi(hz) {
  return 69 + 12 * Math.log2(hz / 440);
}

/** MIDIノート番号 → 周波数(Hz)。 */
export function midiToHz(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** MIDIノート番号 → 音名（例: 61 → "C#4"）。 */
export function midiToNoteName(midi) {
  const rounded = Math.round(midi);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

/** 2つの周波数の差をセントで返す。 */
export function centsBetween(hz, refHz) {
  return 1200 * Math.log2(hz / refHz);
}

/** 最も近い半音からのずれ（セント、-50〜+50）。 */
export function centsOffPitch(hz) {
  const midi = hzToMidi(hz);
  return (midi - Math.round(midi)) * 100;
}

/** 黒鍵かどうか（ピアノロールの描き分け用）。 */
export function isBlackKey(midi) {
  return BLACK_KEYS.has(((Math.round(midi) % 12) + 12) % 12);
}
