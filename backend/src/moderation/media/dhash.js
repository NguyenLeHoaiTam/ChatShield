// dHash 64 bit để bỏ khung hình gần trùng khung trước (DESIGN 9.4.3 bước 4). Chỉ dùng để TIẾT KIỆM lần
// gọi API cho video, KHÔNG dùng để quyết định cho qua (xem lý do ở 9.3).
const sharp = require('sharp');

/** @returns {Promise<bigint>} */
const dhash = async (input) => {
  const data = await sharp(input).grayscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let hash = 0n;
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      hash = (hash << 1n) | (data[y * 9 + x] < data[y * 9 + x + 1] ? 1n : 0n);
    }
  }
  return hash;
};

const hamming = (a, b) => {
  let x = a ^ b;
  let count = 0;
  while (x) {
    x &= x - 1n;
    count += 1;
  }
  return count;
};

module.exports = { dhash, hamming };
