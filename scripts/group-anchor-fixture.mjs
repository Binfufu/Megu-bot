// 合成图夹具：每个 key 一种纯色，字节互不相同（指纹可辨）。
// 只生成原创合成 PNG，不下载、不读取任何真实图片。
import { deflateSync, inflateSync } from 'node:zlib';

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const value of bytes) {
    crc ^= value;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function opaquePng([r, g, b]) {
  const width = 32, height = 32;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const pixels = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = y * (width * 4 + 1) + 1 + x * 4;
      pixels[offset] = r;
      pixels[offset + 1] = g;
      pixels[offset + 2] = b;
      pixels[offset + 3] = 255;
    }
  }
  const compressed = deflateSync(pixels);
  if (!inflateSync(compressed).equals(pixels)) throw new Error('PNG compression mismatch');
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const COLORS = Object.freeze({
  A: [255, 0, 0],
  B: [0, 255, 0],
  F: [0, 0, 255],
  A1: [255, 255, 0],
  A2: [0, 255, 255],
  A3: [255, 0, 255],
});

const cache = new Map();

/** @returns {Buffer} 该 key 的合成 PNG 字节（同一进程内稳定）。 */
export function fixturePng(key) {
  if (!Object.hasOwn(COLORS, key)) throw new Error(`未知合成图 key: ${key}`);
  if (!cache.has(key)) cache.set(key, opaquePng(COLORS[key]));
  return cache.get(key);
}

/** 合成图在假 CDN 上的地址（.invalid 保留域，永不解析到真实主机）。 */
export function fixtureUrl(key) {
  return `https://isolated-qq-cdn.invalid/${key}.png`;
}

/** data URL → key 的反查表（断言「最终请求里到底带了哪张」用）。 */
export function fixtureKeyByDataUrl() {
  const map = new Map();
  for (const key of Object.keys(COLORS)) {
    map.set(`data:image/png;base64,${fixturePng(key).toString('base64')}`, key);
  }
  return map;
}
