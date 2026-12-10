// send_message / retry_message (DESIGN 7.2, 8.1, 8.4).
// Khác chat-service: KHÔNG phát gì tới người nhận lúc gửi (trừ dòng "đang gửi ảnh/video…" không lộ nội
// dung). Tin chỉ tới người nhận trong publishMessage().
const { RateLimiterRes } = require('rate-limiter-flexible');
const Message = require('../../../models/Message');
const { isMember } = require('../../../services/conversationService');
const messageService = require('../../../services/messageService');
const mediaService = require('../../../services/mediaService');
const {
  MAX_MESSAGE_LENGTH,
  MAX_CLIENT_MESSAGE_ID_LENGTH,
  MESSAGE_TYPES,
  room,
} = require('../../../config/constants');
const { normalizeObjectId } = require('../../../utils/objectId');
const logger = require('../../../utils/logger');

const validateText = (text) => {
  // Phải là CHUỖI (không phải số / object → tránh `text.trim is not a function`), không rỗng
  if (typeof text !== 'string' || !text.trim()) return { error: 'text (chuỗi, không rỗng) là bắt buộc' };
  const value = text.trim();
  if (value.length > MAX_MESSAGE_LENGTH) return { error: `Nội dung tối đa ${MAX_MESSAGE_LENGTH} ký tự` };
  return { value };
};

const validClientMessageId = (id) =>
  id == null || (typeof id === 'string' && id.length >= 1 && id.length <= MAX_CLIENT_MESSAGE_ID_LENGTH);

module.exports = (io, ctx, socket) => {
  const { userId } = socket.data;

  socket.on('send_message', async (payload, ack) => {
    let claimedUploadId = null;
    try {
      const { conversationId, type = 'text', text, uploadId, clientMessageId } = payload ?? {};

      // 1. Validate theo type
      if (!MESSAGE_TYPES.includes(type)) return ack?.({ error: 'type không hợp lệ' });
      const convId = normalizeObjectId(conversationId);
      if (!convId) return ack?.({ error: 'conversationId không hợp lệ' });
      let textValue = null;
      if (type === 'text') {
        const checked = validateText(text);
        if (checked.error) return ack?.({ error: checked.error });
        textValue = checked.value;
      } else {
        // Chú thích kèm ảnh / video (Q8) chưa làm: tin chỉ được duyệt khi CẢ chú thích lẫn media đều qua
        if (typeof text === 'string' && text.trim()) return ack?.({ error: 'Chưa hỗ trợ chú thích kèm ảnh/video', code: 'NOT_IMPLEMENTED' });
        if (!uploadId) return ack?.({ error: 'uploadId là bắt buộc với ảnh/video' });
      }
      if (!validClientMessageId(clientMessageId)) {
        return ack?.({ error: `clientMessageId phải là chuỗi 1–${MAX_CLIENT_MESSAGE_ID_LENGTH} ký tự` });
      }

      // Rate limit dùng chung mọi instance. Redis lỗi thì cho qua (không phải kiểm duyệt);
      // bước đẩy job phía sau sẽ tự chuyển tin sang 'error' nếu Redis thật sự sập.
      try {
        await ctx.limiters.send.consume(userId);
      } catch (error) {
        if (error instanceof RateLimiterRes) {
          return ack?.({ error: 'Bạn gửi quá nhanh, thử lại sau', code: 'RATE_LIMITED', retryAfterMs: error.msBeforeNext });
        }
        logger.warn({ err: error.message }, 'Rate limiter lỗi, bỏ qua');
      }

      // 2. Thành viên phòng
      if (!(await isMember(convId, userId))) {
        return ack?.({ error: 'Phòng chat không tồn tại hoặc bạn không thuộc phòng này' });
      }

      // 3. Ảnh / video: phiếu upload của người gửi, file có trên S3, chưa vượt giới hạn → giữ phiếu
      let media = null;
      if (type !== 'text') {
        // Gửi lại tin cũ (ack lần trước bị mất) với cùng clientMessageId + uploadId: phiếu đã 'attached'
        // nên phải nhận ra tin trùng TRƯỚC khi giữ phiếu
        if (clientMessageId != null) {
          const existing = await Message.findOne({ conversationId: convId, senderId: userId, clientMessageId }).lean();
          if (existing) return ack?.({ ok: true, message: await messageService.toMessageDTOAsync(existing, userId), duplicate: true });
        }
        try {
          const claimed = await mediaService.claimUpload({ userId, uploadId, kind: type, queues: ctx.queues });
          media = claimed.media;
          claimedUploadId = claimed.upload._id;
        } catch (error) {
          if (error instanceof mediaService.SendMediaError) return ack?.({ error: error.message, code: error.code });
          throw error;
        }
      }

      // 4–9. Lưu 'pending' + đẩy job. Báo 'pending' cho các tab khác của người gửi
      const { message, duplicate } = await messageService.createPending(ctx, {
        conversationId: convId,
        senderId: userId,
        type,
        text: textValue,
        media,
        clientMessageId,
        onCreated: async (m) => socket.to(room.user(userId)).emit('message_status', await messageService.statusPayload(m)),
      });
      if (claimedUploadId) {
        // Trùng clientMessageId (gửi lại tin cũ): tin cũ đã có file riêng, trả phiếu vừa giữ
        if (duplicate) await mediaService.releaseUpload(claimedUploadId);
        else await mediaService.linkUpload(claimedUploadId, message._id);
        claimedUploadId = null;
      }

      return ack?.({
        ok: true,
        message: await messageService.toMessageDTOAsync(message, userId),
        ...(duplicate ? { duplicate: true } : {}),
      });
    } catch (error) {
      logger.error({ err: error.message, userId }, 'send_message lỗi');
      if (claimedUploadId) await mediaService.releaseUpload(claimedUploadId).catch(() => {});
      return ack?.({ error: 'Không gửi được tin nhắn' });
    }
  });

  socket.on('retry_message', async ({ messageId } = {}, ack) => {
    try {
      const id = normalizeObjectId(messageId);
      if (!id) return ack?.({ error: 'messageId không hợp lệ' });
      const msg = await messageService.retryMessage(ctx, { messageId: id, senderId: userId });
      if (!msg) return ack?.({ error: 'Tin nhắn không thử lại được' });
      return ack?.({ ok: true, message: await messageService.toMessageDTOAsync(msg, userId) });
    } catch (error) {
      logger.error({ err: error.message, userId }, 'retry_message lỗi');
      return ack?.({ error: 'Không thử lại được' });
    }
  });
};
