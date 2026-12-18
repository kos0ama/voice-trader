// 分離済みの原曲を 1 ファイルにまとめて保存・呼び出しするためのバンドル形式。
//
// レイアウト（すべてリトルエンディアン）:
//   0..3   : マジック "VTRD"
//   4..7   : バージョン (uint32)
//   8..11  : メタ情報の長さ (uint32)
//   12..   : メタ情報 (UTF-8 JSON)
//   以降    : 各エントリーの WAV データを連結したもの
//
// メタ情報の例:
//   { name, createdAt, duration, mixer, entries: [{ key, offset, length }] }
// offset はメタ情報の終端からのバイト位置。

const MAGIC = [0x56, 0x54, 0x52, 0x44]; // "VTRD"
export const BUNDLE_VERSION = 1;
export const BUNDLE_EXTENSION = 'vtvoice';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** ファイル先頭のマジックから、保存ファイルかどうかを判定する。 */
export function isBundle(arrayBuffer) {
  if (!arrayBuffer || arrayBuffer.byteLength < 12) return false;
  const bytes = new Uint8Array(arrayBuffer, 0, 4);
  return MAGIC.every((value, i) => bytes[i] === value);
}

/**
 * 保存用バンドルを組み立てる。
 * @param {{ name: string, createdAt?: string, duration?: number, mixer?: object,
 *           entries: Array<{ key: string, data: ArrayBuffer }> }} bundle
 * @returns {ArrayBuffer}
 */
export function encodeBundle({ name, createdAt, duration, mixer, parts, partLevels, videoMime, entries }) {
  const payload = entries.map(({ data }) => new Uint8Array(data));
  const manifest = [];
  let offset = 0;
  entries.forEach(({ key, data, ...extra }, i) => {
    manifest.push({ ...extra, key, offset, length: payload[i].byteLength });
    offset += payload[i].byteLength;
  });

  const meta = encoder.encode(
    JSON.stringify({ name, createdAt, duration, mixer, parts, partLevels, videoMime, entries: manifest }),
  );
  const headerSize = 12 + meta.byteLength;
  const total = headerSize + offset;

  const out = new Uint8Array(total);
  out.set(MAGIC, 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, BUNDLE_VERSION, true);
  view.setUint32(8, meta.byteLength, true);
  out.set(meta, 12);

  let at = headerSize;
  for (const chunk of payload) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out.buffer;
}

/**
 * 保存ファイルを読み解く。
 * @param {ArrayBuffer} arrayBuffer
 * @returns {{ name: string, createdAt?: string, duration?: number, mixer?: object,
 *             entries: Record<string, ArrayBuffer> }}
 */
export function decodeBundle(arrayBuffer) {
  if (!isBundle(arrayBuffer)) throw new Error('保存ファイルの形式ではありません');
  const view = new DataView(arrayBuffer);
  const version = view.getUint32(4, true);
  if (version !== BUNDLE_VERSION) {
    throw new Error(`対応していない保存ファイルのバージョンです（${version}）`);
  }
  const metaLength = view.getUint32(8, true);
  const metaEnd = 12 + metaLength;
  if (metaEnd > arrayBuffer.byteLength) throw new Error('保存ファイルが壊れています');

  const meta = JSON.parse(decoder.decode(new Uint8Array(arrayBuffer, 12, metaLength)));
  const entries = {};
  const entryMeta = {};
  for (const entry of meta.entries || []) {
    const start = metaEnd + entry.offset;
    const end = start + entry.length;
    if (end > arrayBuffer.byteLength) throw new Error('保存ファイルが壊れています');
    entries[entry.key] = arrayBuffer.slice(start, end);
    entryMeta[entry.key] = entry;
  }
  return { ...meta, entries, entryMeta };
}
