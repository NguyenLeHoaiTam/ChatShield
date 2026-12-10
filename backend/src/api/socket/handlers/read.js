// mark_as_read: giữ từ chat-service.
// "Đã đọc" là quyết định phía client (emit khi tin của người khác thực sự hiển thị). Join phòng
// chỉ là subscribe room, không chứng minh user đã nhìn thấy tin.
const Conversation = require('../../../models/Conversation');
const { room } = require('../../../config/constants');
const { normalizeObjectId, toObjectId } = require('../../../utils/objectId');
const logger = require('../../../utils/logger');

module.exports = (io, ctx, socket) => {
  const { userId } = socket.data;

  socket.on('mark_as_read', async ({ conversationId } = {}) => {
    try {
      const id = normalizeObjectId(conversationId);
      if (!id) return;
      const readAt = new Date();
      const conv = await Conversation.findOneAndUpdate(
        { _id: id, 'participants.userId': toObjectId(userId) },
        {
          // $max: các mốc chỉ tiến, không lùi. Đã xem thì chắc chắn đã nhận.
          $max: { 'participants.$.lastReadAt': readAt, 'participants.$.lastDeliveredAt': readAt },
          $set: { 'participants.$.unreadCount': 0 },
        },
        // timestamps: false: "đã đọc" không phải hoạt động mới, không được đẩy phòng lên đầu hộp thư
        { projection: 'participants.userId', timestamps: false, lean: true }
      );
      // Không thuộc phòng → không bắn "đã đọc" giả vào phòng người khác
      if (!conv) return;

      const payload = { conversationId: id, readerId: userId, readAt };
      for (const p of conv.participants) io.to(room.user(String(p.userId))).emit('messages_read', payload);
    } catch (error) {
      logger.error({ err: error.message, userId }, 'mark_as_read lỗi');
    }
  });
};
