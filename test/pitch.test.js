import test from 'node:test';
import assert from 'node:assert/strict';
import { detectPitch } from '../src/lib/pitch.js';

const SR = 44100;

/** 倍音構成をもつテスト用の音を作る。 */
function tone(freq, length, harmonics = [1]) {
  const buf = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    let value = 0;
    for (let h = 0; h < harmonics.length; h++) {
      value += harmonics[h] * Math.sin(2 * Math.PI * freq * (h + 1) * (i / SR));
    }
    buf[i] = value;
  }
  return buf;
}

function centsError(hz, expected) {
  return 1200 * Math.log2(hz / expected);
}

test('正弦波の音程をセント単位で検出できる', () => {
  const result = detectPitch(tone(440, 2048), SR);
  assert.ok(result?.hz, '音程が検出されること');
  assert.ok(Math.abs(centsError(result.hz, 440)) < 5, `440Hz 付近 (実際: ${result.hz})`);
  assert.ok(result.clarity > 0.8);
});

test('倍音を含む声でも基本周波数を選ぶ（オクターブ上を選ばない）', () => {
  const result = detectPitch(tone(220, 2048, [1, 0.6, 0.3, 0.15]), SR);
  assert.ok(result?.hz);
  assert.ok(Math.abs(centsError(result.hz, 220)) < 10, `220Hz 付近 (実際: ${result.hz})`);
});

test('低音 A2 (110Hz) も検出できる', () => {
  const result = detectPitch(tone(110, 2048, [1, 0.4, 0.2]), SR);
  assert.ok(result?.hz);
  assert.ok(Math.abs(centsError(result.hz, 110)) < 10, `110Hz 付近 (実際: ${result.hz})`);
});

test('無音は null を返す', () => {
  assert.equal(detectPitch(new Float32Array(2048), SR), null);
});

test('ホワイトノイズは音程として扱わない', () => {
  let seed = 12345;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296 - 0.5;
  };
  const noise = new Float32Array(2048).map(() => rand() * 0.5);
  const result = detectPitch(noise, SR);
  assert.ok(!result || result.hz == null || result.clarity < 0.6);
});
