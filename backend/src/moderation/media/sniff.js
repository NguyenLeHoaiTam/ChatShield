// Xác định định dạng THẬT bằng magic bytes (DESIGN 9.1): `type` và mimeType do client khai báo chỉ là gợi ý.
// file-type là gói ESM-only nên nạp bằng import() động.
let fileTypeModule;
const load = async () => {
  fileTypeModule ??= await import('file-type');
  return fileTypeModule;
};

/** @returns {Promise<{ ext: string, mime: string } | null>} */
const sniffBuffer = async (buffer) => (await (await load()).fileTypeFromBuffer(buffer)) ?? null;

/** @returns {Promise<{ ext: string, mime: string } | null>} */
const sniffFile = async (filePath) => (await (await load()).fileTypeFromFile(filePath)) ?? null;

module.exports = { sniffBuffer, sniffFile };
