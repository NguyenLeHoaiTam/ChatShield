// Media: phiếu upload, quyền xem, link presigned (DESIGN 6.5, 15).
const crypto = require('node:crypto');
const path = require('node:path');
const env = require('../config/env');
const Upload = require('../models/Upload');
const Message = require('../models/Message');
const storage = require('./storageService');
const { getModerationConfig } = require('../moderation/config');
const { HttpError } = require('../utils/httpError');
const { sameId, toObjectId, normalizeObjectId } = require('../utils/objectId');

/** Tên file chỉ để hiển thị / MockProvider đọc marker: bỏ đường dẫn, ký tự điều khiển, giới hạn độ dài. */
const sanitizeName = (name) => {
  if (typeof name !== 'string') return null;
  const base = path.basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f<>"]/g, '').trim();
  return base ? base.slice(0, 100) : null;
};

const countPendingMedia = (userId, kind) =>
  Message.countDocuments({ senderId: toObjectId(userId), type: kind, 'moderation.status': 'pending' });

/**
 * POST /media/presign { kind, mimeType, size, name? } → { uploadId, url, fields, expiresAt }
 * Kiểm tra whitelist, kích thước, số media đang chờ; file đi thẳng trình duyệt → S3 (server không nhận byte nào).
 */
const createUploadTicket = async (userId, { kind, mimeType, size, name } = {}) => {
  const { limits } = getModerationConfig();
  if (!['image', 'video'].includes(kind)) throw new HttpError(400, 'kind phải là image hoặc video', 'VALIDATION');
  const lim = limits[kind];
  if (typeof mimeType !== 'string' || !lim.mimeTypes.includes(mimeType)) {
    throw new HttpError(400, `Định dạng không được hỗ trợ. Chỉ nhận: ${lim.mimeTypes.join(', ')}`, 'UNSUPPORTED_FORMAT');
  }
  if (!Number.isInteger(size) || size < 1) throw new HttpError(400, 'size (byte) là bắt buộc', 'VALIDATION');
  if (size > lim.maxBytes) {
    throw new HttpError(413, `File quá lớn (tối đa ${Math.round(lim.maxBytes / 1024 / 1024)} MB)`, 'FILE_TOO_LARGE');
  }
  if ((await countPendingMedia(userId, kind)) >= limits.pendingPerUser[kind]) {
    throw new HttpError(429, `Bạn đang có quá nhiều ${kind === 'image' ? 'ảnh' : 'video'} chờ kiểm duyệt, đợi một chút`, 'TOO_MANY_PENDING');
  }

  const key = `uploads/${userId}/${crypto.randomUUID()}`;
  const expiresAt = new Date(Date.now() + limits.presign.ticketTtlSec * 1000);
  const upload = await Upload.create({
    key,
    userId,
    kind,
    declaredMime: mimeType,
    maxSize: lim.maxBytes,
    originalName: sanitizeName(name),
    expiresAt,
  });
  const { url, fields } = await storage.presignPost({ key, mimeType, maxSize: lim.maxBytes, expiresSec: limits.presign.postExpiresSec });
  return { uploadId: upload._id, url, fields, expiresAt };
};

class SendMediaError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Bước 3 của DESIGN 8.1 cho ảnh / video: phiếu của người gửi, còn hạn, đúng loại, file có trên S3 với size
 * ≤ giới hạn, chưa vượt số media đang chờ, hệ thống chưa quá tải. Sau đó GIỮ phiếu (presigned → attached)
 * bằng update có điều kiện: 2 lần gửi cùng uploadId thì chỉ một lần thành công.
 * @returns {Promise<{ upload, media }>}
 */
const claimUpload = async ({ userId, uploadId, kind, queues }) => {
  const { limits } = getModerationConfig();
  const id = normalizeObjectId(uploadId);
  if (!id) throw new SendMediaError('VALIDATION', 'uploadId không hợp lệ');
  const upload = await Upload.findOne({ _id: id, userId: toObjectId(userId) }).lean();
  if (!upload || upload.status !== 'presigned') throw new SendMediaError('UPLOAD_INVALID', 'File tải lên không hợp lệ hoặc đã được dùng');
  if (upload.kind !== kind) throw new SendMediaError('VALIDATION', `File tải lên là ${upload.kind}, không phải ${kind}`);
  if (upload.expiresAt < new Date()) throw new SendMediaError('UPLOAD_EXPIRED', 'Phiếu tải lên đã hết hạn, hãy chọn lại file');

  const head = await storage.headObject(upload.key);
  if (!head) throw new SendMediaError('UPLOAD_MISSING', 'File chưa được tải lên xong');
  if (head.size > upload.maxSize || head.size > limits[kind].maxBytes) throw new SendMediaError('FILE_TOO_LARGE', 'File quá lớn');

  if ((await countPendingMedia(userId, kind)) >= limits.pendingPerUser[kind]) {
    throw new SendMediaError('TOO_MANY_PENDING', 'Bạn đang có quá nhiều file chờ kiểm duyệt, đợi một chút');
  }
  // Load shedding (13.4): quá nhiều video đang chờ thì từ chối video mới thay vì để hàng đợi phình mãi
  if (kind === 'video' && queues) {
    const counts = await queues.get('mod-video').getJobCounts('waiting', 'prioritized', 'delayed');
    const backlog = Object.values(counts).reduce((a, b) => a + b, 0);
    if (backlog > env.VIDEO_BACKLOG_MAX) throw new SendMediaError('SYSTEM_BUSY', 'Hệ thống đang bận, thử lại sau');
  }

  const claimed = await Upload.findOneAndUpdate(
    { _id: id, status: 'presigned' },
    { $set: { status: 'attached' } },
    { returnDocument: 'after', lean: true }
  );
  if (!claimed) throw new SendMediaError('UPLOAD_INVALID', 'File tải lên đã được dùng');
  return {
    upload: claimed,
    media: { key: claimed.key, mimeType: claimed.declaredMime, size: head.size, originalName: claimed.originalName },
  };
};

/** Gửi tin thất bại sau khi đã giữ phiếu → trả phiếu để người dùng gửi lại được. */
const releaseUpload = (uploadId) => Upload.updateOne({ _id: uploadId, status: 'attached', messageId: null }, { $set: { status: 'presigned' } });

const linkUpload = (uploadId, messageId) => Upload.updateOne({ _id: uploadId }, { $set: { messageId } });

/**
 * Ai được xem file (DESIGN 15, Q9):
 *   approved                         → mọi thành viên phòng (caller tự kiểm tra thành viên)
 *   pending / review / error         → CHỈ người gửi (xem lại file của chính mình)
 *   blocked                          → không ai (admin xem qua /admin)
 * @returns {'ok'|'forbidden'|'gone'}
 */
const mediaAccess = (msg, viewerId) => {
  if (!msg?.media?.key || msg.media.purgedAt) return 'gone';
  const status = msg.moderation?.status;
  if (status === 'approved') return 'ok';
  if (status === 'blocked') return 'forbidden';
  if (viewerId && sameId(msg.senderId, viewerId) && ['pending', 'review', 'error'].includes(status)) return 'ok';
  return 'forbidden';
};

const signMedia = async (msg) => {
  const ttl = getModerationConfig().limits.mediaUrlTtlSec;
  const [url, thumbnailUrl] = await Promise.all([
    storage.presignGet(msg.media.key, ttl),
    msg.media.thumbnailKey ? storage.presignGet(msg.media.thumbnailKey, ttl) : null,
  ]);
  return { url, thumbnailUrl, urlExpiresAt: new Date(Date.now() + ttl * 1000) };
};

/** Gắn link presigned vào DTO nếu người xem được phép (viewerId null = người nhận tin đã duyệt). */
const decorateDTO = async (dto, msg, viewerId = null) => {
  if (!dto?.media || mediaAccess(msg, viewerId) !== 'ok') return dto;
  Object.assign(dto.media, await signMedia(msg));
  return dto;
};

module.exports = {
  createUploadTicket,
  claimUpload,
  releaseUpload,
  linkUpload,
  mediaAccess,
  signMedia,
  decorateDTO,
  countPendingMedia,
  sanitizeName,
  SendMediaError,
};
