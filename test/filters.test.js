import test from 'node:test';
import assert from 'node:assert/strict';
import { PitchSmoother, medianFilterFrames } from '../src/lib/filters.js';
import { midiToHz } from '../src/lib/notes.js';

const frame = (t, hz) => ({ t, hz, clarity: hz ? 0.9 : 0, rms: hz ? 0.05 : 0 });

test('PitchSmoother は中央値分の遅延のあとフレームを返す', () => {
  const smoother = new PitchSmoother({ medianRadius: 2 });
  for (let i = 0; i < 4; i++) assert.equal(smoother.push(frame(i * 0.01, 220)), null);
  const out = smoother.push(frame(0.04, 220));
  assert.ok(out);
  assert.ok(Math.abs(out.hz - 220) < 1);
});

test('PitchSmoother は孤立した外れ値を捨てる', () => {
  const smoother = new PitchSmoother({ medianRadius: 2 });
  const values = [220, 220, 880, 220, 220];
  let out = null;
  for (let i = 0; i < values.length; i++) out = smoother.push(frame(i * 0.01, values[i]));
  assert.ok(out);
  assert.ok(Math.abs(out.hz - 220) < 5, `実際: ${out.hz}`);
});

test('PitchSmoother は無声音でリセットされる', () => {
  const smoother = new PitchSmoother({ medianRadius: 1 });
  smoother.push(frame(0, 220));
  smoother.push(frame(0.01, 220));
  const out = smoother.push(frame(0.02, null));
  assert.equal(out.hz, null);
});

test('medianFilterFrames はスパイクを除去し無声は維持する', () => {
  const frames = [
    frame(0, 220), frame(0.01, 220), frame(0.02, 880),
    frame(0.03, 220), frame(0.04, 220), frame(0.05, null),
    frame(0.06, 220), frame(0.07, 220), frame(0.08, 220),
  ];
  const out = medianFilterFrames(frames, 2);
  assert.ok(Math.abs(out[2].hz - 220) < 5, `スパイクが除去される (実際: ${out[2].hz})`);
  assert.equal(out[5].hz, null);
  assert.ok(Math.abs(out[7].hz - midiToHz(Math.round(69 + 12 * Math.log2(220 / 440)))) < 20);
});
