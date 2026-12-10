// typing: giữ nguyên chat-service. Không lưu DB; phía nhận tự ẩn "đang nhập…" sau vài giây.
const { room, TYPING_MIN_INTERVAL_MS } = require('../../../config/constants');
const { normalizeObjectId } = require('../../../utils/objectId');

module.exports = (io, ctx, socket) => {
  const { userId } = socket.data;

  socket.on('typing', ({ conversationId, isTyping = true } = {}) => {
    const id = normalizeObjectId(conversationId);
    // Chỉ socket ĐÃ join phòng (đã kiểm tra thành viên lúc join) mới được báo đang nhập
    if (!id || !socket.rooms.has(room.conv(id))) return;

    const typing = isTyping !== false;
    if (typing) {
      // Tối đa 1 event "đang nhập" mỗi giây cho mỗi socket
      const now = Date.now();
      if (now - (socket.data.lastTypingAt || 0) < TYPING_MIN_INTERVAL_MS) return;
      socket.data.lastTypingAt = now;
    } else {
      socket.data.lastTypingAt = 0;
    }

    // Không báo cho các tab khác của chính mình
    socket
      .to(room.conv(id))
      .except(room.user(userId))
      .emit('user_typing', { conversationId: id, userId, isTyping: typing });
  });
};
