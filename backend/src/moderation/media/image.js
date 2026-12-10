// Chuẩn bị ảnh trước khi gửi provider (DESIGN 11.2): giải mã TOÀN BỘ ảnh (file hỏng / cắt cụt → lỗi
// ngay), xoay theo EXIF, thu nhỏ về ≤ 2048 px, mã hoá lại JPEG. Rekognition chỉ nhận JPEG / PNG ≤ 5 MB
// khi gửi bytes; mã hoá lại cũng bỏ luôn metadata (GPS) trước khi ảnh rời hệ thống.
const sharp = require('sharp');

class CorruptImageError extends Error {}

/**
 * @param {Buffer} buffer
 * @param {{ maxPx?: number }} [opts]
 * @returns {Promise<{ buffer: Buffer, width: number, height: number, format: string }>}
 */
const prepareForProvider = async (buffer, { maxPx = 2048, minPx = 80 } = {}) => {
  try {
    const meta = await sharp(buffer, { failOn: 'error' }).metadata();
    let img = sharp(buffer, { failOn: 'error' })
      .rotate()
      .resize({ width: maxPx, height: maxPx, fit: 'inside', withoutEnlargement: true });
    // Rekognition từ chối ảnh có cạnh < 80 px: phóng to ảnh rất nhỏ (icon, sticker) thay vì báo "file lỗi"
    const [w, h] = (meta.orientation ?? 1) >= 5 ? [meta.height, meta.width] : [meta.width, meta.height];
    if (Math.min(w, h) < minPx) {
      img = sharp(await img.png().toBuffer()).resize({ width: w < h ? minPx : null, height: w < h ? null : minPx, fit: 'outside' });
    }
    const out = await img.jpeg({ quality: 85 }).toBuffer();
    return { buffer: out, width: meta.width, height: meta.height, format: meta.format };
  } catch (error) {
    throw new CorruptImageError(error.message);
  }
};

module.exports = { prepareForProvider, CorruptImageError };
