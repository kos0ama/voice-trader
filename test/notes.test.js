import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hzToMidi,
  midiToHz,
  midiToNoteName,
  centsBetween,
  centsOffPitch,
} from '../src/lib/notes.js';

test('A4 = 440Hz = MIDI 69', () => {
  assert.ok(Math.abs(hzToMidi(440) - 69) < 1e-9);
  assert.ok(Math.abs(midiToHz(69) - 440) < 1e-9);
});

test('周波数と MIDI は往復できる', () => {
  for (const hz of [82.41, 110, 220, 261.63, 440, 880, 1046.5]) {
    assert.ok(Math.abs(midiToHz(hzToMidi(hz)) - hz) < 1e-6);
  }
});

test('音名の表記', () => {
  assert.equal(midiToNoteName(69), 'A4');
  assert.equal(midiToNoteName(60), 'C4');
  assert.equal(midiToNoteName(61), 'C#4');
  assert.equal(midiToNoteName(63), 'D#4');
  assert.equal(midiToNoteName(45), 'A2');
});

test('セント差', () => {
  assert.ok(Math.abs(centsBetween(440, 440)) < 1e-9);
  assert.ok(Math.abs(centsBetween(880, 440) - 1200) < 1e-6);
  assert.ok(Math.abs(centsBetween(220, 440) + 1200) < 1e-6);
});

test('最も近い半音からのずれ', () => {
  assert.ok(Math.abs(centsOffPitch(440)) < 1e-6);
  const quarterTone = 440 * Math.pow(2, 50 / 1200);
  assert.ok(Math.abs(centsOffPitch(quarterTone) + 50) < 1e-6);
});
