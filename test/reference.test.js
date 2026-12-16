import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBuffer, segmentNotes, frameAt, segmentAt } from '../src/audio/reference.js';

const SR = 44100;

/** AudioBuffer 互換の最小オブジェクト（Node には Web Audio がないため）。 */
function fakeBuffer(midiNotes, noteDuration = 0.5, restDuration = 0.15) {
  const total = midiNotes.length * noteDuration + (midiNotes.length - 1) * restDuration;
  const data = new Float32Array(Math.ceil(total * SR));
  let cursor = 0;
  for (const midi of midiNotes) {
    const hz = 440 * Math.pow(2, (midi - 69) / 12);
    const start = Math.floor(cursor * SR);
    const length = Math.floor(noteDuration * SR);
    for (let i = 0; i < length; i++) {
      const t = i / SR;
      const env = Math.min(1, t / 0.02) * Math.min(1, (noteDuration - t) / 0.05);
      data[start + i] =
        0.3 * env * (Math.sin(2 * Math.PI * hz * t) + 0.35 * Math.sin(4 * Math.PI * hz * t));
    }
    cursor += noteDuration + restDuration;
  }
  return {
    sampleRate: SR,
    numberOfChannels: 1,
    length: data.length,
    duration: data.length / SR,
    getChannelData: () => data,
  };
}

test('原曲を解析して音符セグメントに分けられる', async () => {
  const buffer = fakeBuffer([57, 60, 64]); // A3, C4, E4
  const { frames, hopSec, duration } = await analyzeBuffer(buffer, { windowSize: 1024, hopMs: 20 });
  assert.ok(frames.length > 10);
  assert.ok(duration > 1.5);
  assert.ok(hopSec > 0.015 && hopSec < 0.025);

  const segments = segmentNotes(frames, hopSec);
  const longSegments = segments.filter((s) => s.end - s.start > 0.2);
  assert.deepEqual(longSegments.map((s) => s.midi), [57, 60, 64]);
});

test('frameAt は範囲内のフレームを返し、範囲外は null', async () => {
  const buffer = fakeBuffer([60]);
  const ref = { ...(await analyzeBuffer(buffer, { windowSize: 1024, hopMs: 20 })) };
  const mid = ref.frames[Math.floor(ref.frames.length / 2)];
  assert.ok(frameAt(ref, mid.t));
  assert.equal(frameAt(ref, ref.duration + 1), null);
  assert.equal(frameAt(ref, -1), null);
});

test('segmentAt は時刻を含むセグメントを二分探索で返す', () => {
  const segments = [
    { start: 0, end: 0.5, midi: 60 },
    { start: 0.6, end: 1.1, midi: 62 },
    { start: 1.2, end: 2.0, midi: 64 },
  ];
  assert.equal(segmentAt(segments, 0.7).midi, 62);
  assert.equal(segmentAt(segments, 1.9).midi, 64);
  assert.equal(segmentAt(segments, 1.15), null);
});
