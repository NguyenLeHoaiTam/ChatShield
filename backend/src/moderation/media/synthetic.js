// Khung hình tổng hợp cho load test (DESIGN 18.2, chú thích *).
//
// LOADTEST_SYNTHETIC_FRAMES=N: bước video-prepare KHÔNG chạy ffprobe / ffmpeg mà dùng N khung JPEG dựng sẵn
// trong RAM (1 khung / giây, video dài N giây). Mọi bước khác giữ nguyên: tải file + SHA-256 + tầng 1 (hash),
// dHash bỏ khung gần trùng, upload khung lên S3, FlowProducer, dừng sớm, dọn khung. Lý do: 10.000 lần chạy
// ffmpeg thật trên laptop đo CPU của laptop chứ không đo kiến trúc queue.
//
// AN TOÀN: khung tổng hợp KHÔNG phải nội dung thật của video. Bật với provider thật thì video được duyệt mà
// nội dung thật chưa hề được kiểm. Vì vậy chỉ cho bật khi provider ảnh là Mock (worker dừng lúc khởi động).
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

const WIDTH = 320;
const HEIGHT = 240;

/** Số giả ngẫu nhiên tất định theo seed (mulberry32): mỗi lần khởi động ra đúng bộ khung cũ */
const rng = (seed) => {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** Lưới 12×10 khối màu ngẫu nhiên: các khung khác hẳn nhau nên dHash không bỏ khung nào */
const makeFrame = (seed) => {
  const gw = 12;
  const gh = 10;
  const next = rng(seed);
  const raw = Buffer.alloc(gw * gh * 3);
  for (let i = 0; i < raw.length; i += 1) raw[i] = Math.floor(next() * 256);
  return sharp(raw, { raw: { width: gw, height: gh, channels: 3 } })
    .resize(WIDTH, HEIGHT, { kernel: 'nearest', fit: 'fill' })
    .jpeg({ quality: 80 })
    .toBuffer();
};

let cache = null; // { n, promise }

/** @returns {Promise<Buffer[]>} N khung JPEG, dựng một lần rồi dùng lại cho mọi video */
const getSyntheticFrames = (n) => {
  if (!cache || cache.n !== n) cache = { n, promise: Promise.all(Array.from({ length: n }, (_, i) => makeFrame(i + 1))) };
  return cache.promise;
};

/** Thay cho probe(): video N giây, có luồng hình */
const syntheticInfo = (n) => ({ durationSec: n, hasVideo: true, width: WIDTH, height: HEIGHT, codec: 'synthetic' });

/**
 * Thay cho extractFrames(): ghi N khung vào thư mục tạm, cùng dạng { index, tMs, file } để phần còn lại của
 * video-prepare (dHash, upload) chạy y như với khung thật.
 */
const writeSyntheticFrames = async (dir, n) => {
  const buffers = await getSyntheticFrames(n);
  return Promise.all(
    buffers.map(async (buf, i) => {
      const file = path.join(dir, `syn_${String(i).padStart(4, '0')}.jpg`);
      await fs.writeFile(file, buf);
      return { index: i, tMs: i * 1000, file };
    })
  );
};

/** Worker gọi lúc khởi động: khung tổng hợp chỉ được dùng cùng Mock (xem phần AN TOÀN ở đầu file) */
const assertSyntheticFramesSafe = (e) => {
  if (!(e.LOADTEST_SYNTHETIC_FRAMES > 0)) return;
  if (e.MOD_IMAGE_PRIMARY !== 'mock' || !['mock', 'none'].includes(e.MOD_IMAGE_FALLBACK)) {
    throw new Error(
      'LOADTEST_SYNTHETIC_FRAMES chỉ dùng được khi MOD_IMAGE_PRIMARY và MOD_IMAGE_FALLBACK là mock: khung tổng hợp không phải nội dung thật của video'
    );
  }
};

module.exports = { getSyntheticFrames, syntheticInfo, writeSyntheticFrames, assertSyntheticFramesSafe };
