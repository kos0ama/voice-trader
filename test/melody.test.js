import test from 'node:test';
import assert from 'node:assert/strict';
import { foldOctavesToMedian, midiPercentile } from '../src/lib/melody.js';
import { midiToHz, hzToMidi } from '../src/lib/notes.js';

/** MIDI 列から連続フレーム列を作る（20ms 間隔、すべて有声）。 */
function framesFrom(notes, stepSec = 0.02) {
  return notes.map((midi, i) =>
    midi == null
      ? { t: i * stepSec, hz: null }
      : { t: i * stepSec, hz: midiToHz(midi) });
}

const midisOf = (frames) => frames.map((f) => (f.hz ? Math.round(hzToMidi(f.hz)) : null));

test('安定したメロディは変えない', () => {
  const notes = [57, 57, 57, 57, 60, 60, 60, 60, 64, 64, 64, 64];
  const out = foldOctavesToMedian(framesFrom(notes), { windowSec: 0.2 });
  assert.deepEqual(midisOf(out), notes);
});

test('オクターブ下の伴奏（ベース）を歌声のオクターブへ寄せる', () => {
  // G3 が続く中に G2（1 オクターブ下）が混ざる
  const notes = [55, 55, 55, 43, 55, 55, 55, 43, 55];
  const out = foldOctavesToMedian(framesFrom(notes), { windowSec: 0.2 });
  assert.deepEqual(midisOf(out), [55, 55, 55, 55, 55, 55, 55, 55, 55]);
});

test('オクターブ上の誤検出も折り畳む', () => {
  const notes = [57, 57, 57, 69, 57, 57, 57];
  const out = foldOctavesToMedian(framesFrom(notes), { windowSec: 0.2 });
  assert.deepEqual(midisOf(out), [57, 57, 57, 57, 57, 57, 57]);
});

test('普通の音程跳躍（完全 5 度 = 7 半音）は残す', () => {
  const notes = [60, 60, 60, 60, 67, 67, 67, 67];
  const out = foldOctavesToMedian(framesFrom(notes), { windowSec: 0.2 });
  assert.deepEqual(midisOf(out), notes);
});

test('音域の外は音高クラスを保ったままオクターブ移動する', () => {
  const notes = [33, 33, 33, 34, 35, 36]; // 低すぎる音
  const out = foldOctavesToMedian(framesFrom(notes), { windowSec: 0.2, clampLo: 45, clampHi: 84 });
  const midis = midisOf(out);
  for (let i = 0; i < notes.length; i++) {
    assert.ok(midis[i] >= 45 && midis[i] <= 84, `範囲内: ${midis[i]}`);
    assert.equal(((midis[i] % 12) + 12) % 12, ((notes[i] % 12) + 12) % 12, '音高クラスは同じ');
  }
});

test('無声フレームはそのまま残す', () => {
  const notes = [57, null, 57, null, 57];
  const out = foldOctavesToMedian(framesFrom(notes), { windowSec: 0.2 });
  assert.deepEqual(midisOf(out), [57, null, 57, null, 57]);
});

test('分位点は有声フレームだけから計算する', () => {
  const frames = framesFrom([48, null, 60, 72]);
  assert.equal(midiPercentile(frames, 0), 48);
  assert.equal(midiPercentile(frames, 1), 72);
  assert.equal(midiPercentile(framesFrom([null, null]), 0.5), null);
});
