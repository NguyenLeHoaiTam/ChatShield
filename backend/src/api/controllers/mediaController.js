// Upload và truy cập media (DESIGN 15).
const Message = require('../../models/Message');
const mediaService = require('../../services/mediaService');
const conversationService = require('../../services/conversationService');
const { consumeOrThrow } = require('../middlewares/rateLimit');
const { HttpError } = require('../../utils/httpError');
const { normalizeObjectId } = require('../../utils/objectId');

module.exports = (ctx) => ({
  /** POST /media/presign { kind, mimeType, size, name? } → { uploadId, url, fields, expiresAt } */
  presign: async (req, res) => {
    await consumeOrThrow(ctx.limiters.presign, req.user.id);
    res.status(201).json(await mediaService.createUploadTicket(req.user.id, req.body ?? {}));
  },

  /**
   * GET /messages/:id/media → { url, thumbnailUrl, urlExpiresAt } (presigned GET 10 phút)
   *   không phải thành viên phòng → 404 (không tiết lộ tin có tồn tại)
   *   tin bị chặn → 403 với MỌI user; tin chưa duyệt của người khác → 403
   */
  getMedia: async (req, res) => {
    const id = normalizeObjectId(req.params.id);
    if (!id) throw new HttpError(400, 'messageId không hợp lệ', 'VALIDATION');
    const msg = await Message.findById(id).select('conversationId senderId type media moderation.status').lean();
    if (!msg || !(await conversationService.isMember(msg.conversationId, req.user.id))) {
      throw new HttpError(404, 'Không tìm thấy tin nhắn', 'NOT_FOUND');
    }
    const access = mediaService.mediaAccess(msg, req.user.id);
    if (access === 'gone') throw new HttpError(410, 'Tin nhắn không có file hoặc file đã bị xoá', 'GONE');
    if (access !== 'ok') throw new HttpError(403, 'Không xem được file này', 'FORBIDDEN');
    res.set('Cache-Control', 'no-store').json(await mediaService.signMedia(msg));
  },
});
