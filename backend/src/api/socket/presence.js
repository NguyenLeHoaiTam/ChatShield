// Online / offline có phạm vi (chỉ báo cho người chung phòng), snapshot, "đã nhận" khi online lại.
// Giữ logic chat-service, dữ liệu chuyển từ Map trong RAM sang Redis (DESIGN 14.2).
const Conversation = require('../../models/Conversation');
const presence = require('../../services/presenceService');
const { contactIdsOf } = require('../../services/conversationService');
const { room } = require('../../config/constants');
const { toObjectId } = require('../../utils/objectId');

const loadConversations = (userId) =>
  Conversation.find({ 'participants.userId': toObjectId(userId) })
    .select('participants lastMessage.senderId lastMessage.publishedAt')
    .lean();

const broadcastStatus = (io, contactIds, userId, status) => {
  for (const contactId of contactIds) {
    io.to(room.user(contactId)).emit('user_status_changed', { userId, status });
  }
};

// User vừa online → mọi tin ĐÃ DUYỆT người khác gửi trong lúc user offline giờ đã tới thiết bị
// → đánh dấu "đã nhận" và báo người gửi. So với publishedAt (tin chờ duyệt không tính).
const deliverPendingMessages = async (io, userId, conversations) => {
  const pending = conversations.filter((conv) => {
    const lm = conv.lastMessage;
    if (!lm?.publishedAt || String(lm.senderId) === userId) return false;
    const me = conv.participants.find((p) => String(p.userId) === userId);
    return !me?.lastDeliveredAt || new Date(me.lastDeliveredAt) < new Date(lm.publishedAt);
  });
  if (!pending.length) return;

  const deliveredAt = new Date();
  await Conversation.updateMany(
    { _id: { $in: pending.map((c) => c._id) } },
    { $max: { 'participants.$[me].lastDeliveredAt': deliveredAt } },
    { arrayFilters: [{ 'me.userId': toObjectId(userId) }], timestamps: false }
  );
  for (const conv of pending) {
    for (const p of conv.participants) {
      if (String(p.userId) === userId) continue;
      io.to(room.user(String(p.userId))).emit('messages_delivered', {
        conversationId: String(conv._id),
        userId,
        deliveredAt,
      });
    }
  }
};

const onConnectPresence = async (io, ctx, socket) => {
  const { userId } = socket.data;
  const count = await presence.connect(ctx.redis, userId, socket.id);
  // Socket đã ngắt trong lúc chờ Redis: handler disconnect có thể đã chạy TRƯỚC lệnh thêm ở trên
  if (!socket.connected) {
    await presence.disconnect(ctx.redis, userId, socket.id);
    return;
  }
  const wasOffline = count === 1;

  const conversations = await loadConversations(userId);
  const contacts = contactIdsOf(conversations, userId);

  // Không còn socket sống nào sau await → disconnect đã bắn 'offline', không bắn 'online' đè lên.
  // Kiểm tra theo user (không theo socket này): F5 nhanh thì socket mới vẫn phải báo online.
  if (!(await presence.isOnline(ctx.redis, userId))) return;
  if (wasOffline) broadcastStatus(io, contacts, userId, 'online');

  const onlineContacts = await presence.onlineAmong(ctx.redis, [...contacts]);
  socket.emit('user_status_snapshot', { onlineUserIds: [...onlineContacts] });

  await deliverPendingMessages(io, userId, conversations);
};

const onDisconnectPresence = async (io, ctx, socket) => {
  const { userId } = socket.data;
  if (!userId) return;
  const remaining = await presence.disconnect(ctx.redis, userId, socket.id);
  if (remaining > 0) return;
  const contacts = contactIdsOf(await loadConversations(userId), userId);
  // User có thể đã kết nối lại (ở instance khác) trong lúc query DB
  if (await presence.isOnline(ctx.redis, userId)) return;
  broadcastStatus(io, contacts, userId, 'offline');
};

module.exports = { onConnectPresence, onDisconnectPresence, deliverPendingMessages };
