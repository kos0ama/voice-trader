import test from 'node:test';
import assert from 'node:assert/strict';
import { isBundle, encodeBundle, decodeBundle, BUNDLE_VERSION } from '../src/lib/bundle.js';

const bytes = (...values) => Uint8Array.from(values).buffer;

test('バンドルは名前と各エントリーを往復できる', () => {
  const data = encodeBundle({
    name: 'テスト曲',
    createdAt: '2026-12-15T00:00:00.000Z',
    duration: 12.5,
    mixer: { vocals: 30, instrumental: 80 },
    videoMime: 'video/webm',
    entries: [
      { key: 'mix', data: bytes(1, 2, 3, 4) },
      { key: 'vocals', data: bytes(5, 6) },
      { key: 'instrumental', data: bytes(7, 8, 9) },
      { key: 'video', data: bytes(10, 11) },
    ],
  });

  assert.equal(isBundle(data), true);
  const bundle = decodeBundle(data);
  assert.equal(bundle.name, 'テスト曲');
  assert.equal(bundle.duration, 12.5);
  assert.equal(bundle.videoMime, 'video/webm');
  assert.deepEqual(bundle.mixer, { vocals: 30, instrumental: 80 });
  assert.deepEqual([...new Uint8Array(bundle.entries.mix)], [1, 2, 3, 4]);
  assert.deepEqual([...new Uint8Array(bundle.entries.vocals)], [5, 6]);
  assert.deepEqual([...new Uint8Array(bundle.entries.instrumental)], [7, 8, 9]);
  assert.deepEqual([...new Uint8Array(bundle.entries.video)], [10, 11]);
});

test('バンドルでないデータは isBundle が false', () => {
  assert.equal(isBundle(bytes(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11)), false);
  assert.equal(isBundle(new ArrayBuffer(2)), false);
  assert.equal(isBundle(null), false);
});

test('壊れたバンドルは読み込み時にエラー', () => {
  assert.throws(() => decodeBundle(bytes(0, 0, 0, 0)), /形式ではありません/);
});

test('未対応バージョンはエラー', () => {
  const data = encodeBundle({ name: 'a', entries: [{ key: 'mix', data: bytes(1) }] });
  new DataView(data).setUint32(4, BUNDLE_VERSION + 1, true);
  assert.throws(() => decodeBundle(data), /バージョン/);
});

test('データが途中で切れているバンドルはエラー', () => {
  const data = encodeBundle({ name: 'a', entries: [{ key: 'mix', data: bytes(1, 2, 3, 4) }] });
  const truncated = data.slice(0, data.byteLength - 2);
  assert.throws(() => decodeBundle(truncated), /壊れています/);
});
