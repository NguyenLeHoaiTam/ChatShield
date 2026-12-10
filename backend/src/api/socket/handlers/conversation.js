// join_conversation / leave_conversation: giữ nguyên logic chat-service, thêm ghi `viewing` vào Redis.
const { isMember } = require('../../../services/conversationService');
const presence = require('../../../services/presenceService');
const { room } = require('../../../config/constants');
const { normalizeObjectId } = require('../../../utils/objectId');
const logger = require('../../../utils/logger');

const CONV_PREFIX = room.conv('');

// Mỗi socket chỉ "đang xem" tối đa 1 phòng: join phòng mới thì tự rời phòng cũ. Giữ lại room
// mặc định (socket.id), room cá nhân và room admins.
const leaveConversationRooms = (socket, keepRoom) => {
  for (const r of [...socket.rooms]) {
    if (r.startsWith(CONV_PREFIX) && r !== keepRoom) socket.leave(r);
  }
};

module.exports = (io, ctx, socket) => {
  const { userId } = socket.data;

  socket.on('join_conversation', async ({ conversationId } = {}, ack) => {
    try {
      const id = normalizeObjectId(conversationId);
      if (!id) return ack?.({ error: 'conversationId không hợp lệ' });

      // Ghi phòng MUỐN xem trước await: bấm A rồi B thật nhanh thì chỉ lượt join mới nhất có hiệu lực;
      // leave_conversation cũng huỷ được lượt join đang chờ.
      socket.data.conversationId = id;

      // BẮT BUỘC là thành viên: không thì đoán được conversationId là nghe lén được tin
      if (!(await isMember(id, userId))) return ack?.({ error: 'Bạn không thuộc phòng chat này' });

      // Socket đã ngắt trong lúc chờ DB: join lúc này để lại socket "ma" trong room
      if (!socket.connected) return;
      if (socket.data.conversationId !== id) {
        return ack?.({ error: 'Đã chuyển sang phòng khác hoặc đã rời phòng' });
      }

      leaveConversationRooms(socket, room.conv(id));
      socket.join(room.conv(id));
      await presence.setViewing(ctx.redis, userId, socket.id, id);
      // leave_conversation chạy xen vào trong lúc ghi Redis
      if (socket.data.conversationId !== id) await presence.clearViewing(ctx.redis, userId, socket.id);
      return ack?.({ ok: true });
    } catch (error) {
      logger.error({ err: error.message, userId }, 'join_conversation lỗi');
      return ack?.({ error: 'Không vào được phòng chat' });
    }
  });

  // Rời màn hình chat, hoặc tab bị ẩn: tin mới lúc không nhìn màn hình vẫn được web push
  socket.on('leave_conversation', ({ conversationId } = {}) => {
    const id = normalizeObjectId(conversationId);
    if (!id) return;
    if (socket.data.conversationId === id) socket.data.conversationId = null;
    socket.leave(room.conv(id));
    presence.clearViewing(ctx.redis, userId, socket.id).catch(() => {});
  });
};
