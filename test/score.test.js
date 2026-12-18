import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accuracyForCents,
  judgeForCents,
  ScoreTracker,
  PERFECT_CENTS,
  GREAT_CENTS,
  GOOD_CENTS,
} from '../src/lib/score.js';

test('一致度はセント差に対して線形に下がる', () => {
  assert.equal(accuracyForCents(0), 100);
  assert.equal(accuracyForCents(25), 75);
  assert.equal(accuracyForCents(-25), 75);
  assert.equal(accuracyForCents(100), 0);
  assert.equal(accuracyForCents(300), 0);
});

test('判定のしきい値', () => {
  assert.equal(judgeForCents(0), 'perfect');
  assert.equal(judgeForCents(PERFECT_CENTS), 'perfect');
  assert.equal(judgeForCents(PERFECT_CENTS + 1), 'great');
  assert.equal(judgeForCents(GREAT_CENTS), 'great');
  assert.equal(judgeForCents(GREAT_CENTS + 1), 'good');
  assert.equal(judgeForCents(GOOD_CENTS), 'good');
  assert.equal(judgeForCents(GOOD_CENTS + 1), 'bad');
  assert.equal(judgeForCents(-120), 'bad');
});

test('スコアは時間で重み付けした平均', () => {
  const tracker = new ScoreTracker();
  assert.equal(tracker.score, null);
  tracker.add(0, 1); // 100 × 1
  tracker.add(50, 1); // 50 × 1
  assert.equal(tracker.score, 75);
});

test('歌えていない区間は 0 点として重みに入る', () => {
  const tracker = new ScoreTracker();
  tracker.add(0, 1); // 100
  tracker.addMiss(3); // 0 × 3
  assert.equal(tracker.score, 25);
});

test('リセットで初期状態に戻る', () => {
  const tracker = new ScoreTracker();
  tracker.add(10, 1);
  tracker.reset();
  assert.equal(tracker.score, null);
});
