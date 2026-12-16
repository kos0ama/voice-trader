import test from 'node:test';
import assert from 'node:assert/strict';
import { fitRange, rangeFromCenterSpan, expandRange } from '../src/lib/range.js';

test('余白を付けて音域を返す', () => {
  assert.deepEqual(fitRange(45, 76), { lo: 44, hi: 77 });
  assert.deepEqual(fitRange(60, 64, { margin: 0 }), { lo: 56, hi: 68 });
});

test('狭すぎる音域は最低 1 オクターブまで広げる', () => {
  const range = fitRange(60, 61);
  assert.equal(range.hi - range.lo, 12);
  assert.ok(range.lo <= 60 && range.hi >= 61);
});

test('広すぎる音域は最大 4 オクターブに収める', () => {
  const range = fitRange(24, 96);
  assert.equal(range.hi - range.lo, 48);
});

test('C5 以上の高音も切り捨てられない', () => {
  // 低音から C5+ まで歌った場合でも上限が C5 で切れない
  const range = fitRange(40, 80);
  assert.ok(range.hi >= 80, `hi=${range.hi}`);
});

test('中心と幅から音域を作る', () => {
  assert.deepEqual(rangeFromCenterSpan(57, 2), { lo: 45, hi: 69 });
  assert.deepEqual(rangeFromCenterSpan(60, 4), { lo: 36, hi: 84 });
});

test('音域を 1 音ずつ広げられる', () => {
  assert.deepEqual(expandRange({ lo: 48, hi: 72 }, 76), { lo: 48, hi: 76 });
  assert.deepEqual(expandRange({ lo: 48, hi: 72 }, 50), { lo: 48, hi: 72 });
  assert.deepEqual(expandRange({ lo: 48, hi: 72 }, 40), { lo: 40, hi: 72 });
});

test('数値でない入力には既定の音域を返す', () => {
  assert.deepEqual(fitRange(NaN, 60), { lo: 45, hi: 69 });
});
