// Tầng 1 cho ảnh / video: tra MediaHash theo SHA-256 (DESIGN 6.6, 9.3).
//   blocked                          → chặn luôn
//   approved do admin                → cho qua
//   approved do hệ thống             → chỉ cho qua khi thresholdsVersion trùng phiên bản hiện tại
// Danh sách "đã duyệt" chỉ dùng hash khớp tuyệt đối: hash cảm quan sẽ cho qua ảnh đã duyệt bị chèn thêm
// một vùng độc hại.
const MediaHash = require('../../models/MediaHash');
const logger = require('../../utils/logger');

/** @returns {Promise<{ verdict, category, source } | null>} */
const lookup = async (sha256, thresholdsVersion) => {
  const doc = await MediaHash.findOne({ sha256 }).lean();
  if (!doc) return null;
  const usable =
    doc.verdict === 'blocked' ||
    doc.source === 'admin' ||
    (doc.verdict === 'approved' && doc.thresholdsVersion === thresholdsVersion);
  if (!usable) return null;
  MediaHash.updateOne({ _id: doc._id }, { $inc: { hits: 1 }, $set: { lastHitAt: new Date() } })
    .exec()
    .catch((error) => logger.warn({ err: error.message }, 'Không cập nhật được hits của MediaHash'));
  return { verdict: doc.verdict, category: doc.category, source: doc.source };
};

/**
 * Ghi kết luận. Hệ thống KHÔNG ghi đè kết luận của admin; admin ghi đè mọi thứ.
 * @param {object} p
 * @param {'approved'|'blocked'} p.verdict
 * @param {'system'|'admin'} p.source
 */
const record = async ({ sha256, kind, verdict, category = null, source, thresholdsVersion, messageId = null, decidedBy = null }) => {
  if (!sha256) return;
  const set = { kind, verdict, category: verdict === 'blocked' ? category : null, source, thresholdsVersion, decidedBy };
  try {
    await MediaHash.updateOne(
      source === 'admin' ? { sha256 } : { sha256, source: { $ne: 'admin' } },
      { $set: set, $setOnInsert: { firstMessageId: messageId } },
      { upsert: true }
    );
  } catch (error) {
    // Upsert của hệ thống đụng bản ghi admin (filter loại admin → thử insert → trùng sha256): giữ của admin
    if (error.code !== 11000) throw error;
  }
};

module.exports = { lookup, record };
