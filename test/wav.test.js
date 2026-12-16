import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeWav } from '../src/lib/wav.js';

function fakeBuffer(channels, sampleRate = 8000) {
  const data = channels.map((channel) => Float32Array.from(channel));
  return {
    numberOfChannels: data.length,
    length: data[0].length,
    sampleRate,
    duration: data[0].length / sampleRate,
    getChannelData: (index) => data[index],
  };
}

test('WAV のヘッダーとインターリーブ PCM を書き出す', () => {
  const wav = encodeWav(fakeBuffer([[0, 0.5, -0.5], [1, -1, 0]]));
  const view = new DataView(wav);
  const text = (offset, length) => String.fromCharCode(...new Uint8Array(wav, offset, length));

  assert.equal(text(0, 4), 'RIFF');
  assert.equal(text(8, 4), 'WAVE');
  assert.equal(text(12, 4), 'fmt ');
  assert.equal(text(36, 4), 'data');
  assert.equal(view.getUint32(4, true), 36 + 12);
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 2); // ステレオ
  assert.equal(view.getUint32(24, true), 8000);
  assert.equal(view.getUint16(32, true), 4); // block align
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), 12);

  // L0, R0, L1, R1, L2, R2
  assert.equal(view.getInt16(44, true), 0);
  assert.equal(view.getInt16(46, true), 32767);
  assert.equal(view.getInt16(48, true), Math.trunc(0.5 * 32767));
  assert.equal(view.getInt16(50, true), -32768);
  assert.equal(view.getInt16(52, true), Math.trunc(-0.5 * 32768));
  assert.equal(view.getInt16(54, true), 0);
});

test('範囲外のサンプルはクリップする', () => {
  const wav = encodeWav(fakeBuffer([[2, -2]]));
  const view = new DataView(wav);
  assert.equal(view.getInt16(44, true), 32767);
  assert.equal(view.getInt16(46, true), -32768);
});

test('モノラルでも書き出せる', () => {
  const wav = encodeWav(fakeBuffer([[0.25, 0.25]]));
  const view = new DataView(wav);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(40, true), 4);
});
