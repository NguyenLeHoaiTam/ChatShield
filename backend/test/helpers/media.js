// Sinh ảnh / video cho test bằng sharp và ffmpeg-static: không commit file mẫu nào.
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const sharp = require('sharp');
const ffmpegPath = require('ffmpeg-static');

let counter = 0;

/** Số giả ngẫu nhiên tất định theo seed (mulberry32) */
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

/**
 * Ảnh có nội dung riêng: seed khác → SHA-256 khác.
 * noise: lưới khối màu ngẫu nhiên (12×10 khối) → có cấu trúc rõ cho dHash, ảnh khác seed khác hẳn nhau.
 */
const makeImage = async ({ format = 'png', width = 160, height = 120, seed = Date.now() + (counter += 1), noise = false } = {}) => {
  let img;
  if (noise) {
    const gw = 12;
    const gh = 10;
    const next = rng(seed);
    const raw = Buffer.alloc(gw * gh * 3);
    for (let i = 0; i < raw.length; i += 1) raw[i] = Math.floor(next() * 256);
    img = sharp(raw, { raw: { width: gw, height: gh, channels: 3 } }).resize(width, height, { kernel: 'nearest', fit: 'fill' });
  } else {
    img = sharp({ create: { width, height, channels: 3, background: { r: seed % 256, g: (seed >> 8) % 256, b: (seed >> 16) % 256 } } });
  }
  return img.toFormat(format).toBuffer();
};

const run = (args) =>
  new Promise((resolve, reject) => {
    execFile(ffmpegPath, args, { windowsHide: true, timeout: 120000 }, (error, _out, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve()));
  });

/**
 * Video MP4 ngắn, 10 fps.
 * - mặc định: mỗi giây là một ảnh khối màu ngẫu nhiên khác hẳn (không bị bỏ do gần trùng);
 * - still: một màu suốt video;
 * - audioOnly: file chỉ có tiếng (không có luồng hình).
 */
const makeVideo = async ({ seconds = 3, still = false, audioOnly = false, width = 160, height = 120, seed = Date.now() + (counter += 1) } = {}) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sm-mkvideo-'));
  const out = path.join(dir, 'v.mp4');
  const x264 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-r', '10'];
  try {
    if (audioOnly) {
      await run(['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, '-c:a', 'aac', out]);
    } else if (still) {
      await run(['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x3366cc:s=${width}x${height}:d=${seconds}:r=10`, ...x264, out]);
    } else {
      for (let i = 0; i < seconds; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await fs.writeFile(path.join(dir, `img_${String(i).padStart(3, '0')}.png`), await makeImage({ format: 'png', width, height, seed: seed * 31 + i, noise: true }));
      }
      await run(['-v', 'error', '-y', '-framerate', '1', '-i', path.join(dir, 'img_%03d.png'), ...x264, '-t', String(seconds), out]);
    }
    return await fs.readFile(out);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
};

module.exports = { makeImage, makeVideo };
