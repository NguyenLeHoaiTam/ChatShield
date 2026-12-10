// Queue notify: web push cho tin VỪA ĐƯỢC DUYỆT (DESIGN 8.2 bước 4). Job chỉ được đẩy trong publishMessage() [I1].
// job.data = { messageId, recipients: [userId] } (người gửi và người đang xem phòng đã bị loại lúc đẩy job).
const Message = require('../../models/Message');
const User = require('../../models/User');
const presence = require('../../services/presenceService');
const { sendPushToUser } = require('../../services/notificationService');

const bodyOf = (msg) => {
  if (msg.type === 'image') return '[Ảnh]';
  if (msg.type === 'video') return '[Video]';
  return msg.text ?? '';
};

module.exports = async (ctx, job) => {
  const { messageId, recipients = [] } = job.data ?? {};
  const msg = await Message.findById(messageId).select('conversationId senderId type text moderation.status').lean();
  // Chốt chặn thứ hai cho I1: chỉ tin đã duyệt mới được push
  if (!msg || msg.moderation?.status !== 'approved' || !recipients.length) return { sent: 0, skipped: 'not_approved_or_empty' };

  const convId = String(msg.conversationId);
  // Từ lúc đẩy job tới giờ có thể người nhận đã mở phòng: đang xem thì không push
  const viewing = await presence.viewersAmong(ctx.redis, recipients, convId);
  const targets = recipients.map(String).filter((id) => !viewing.has(id) && id !== String(msg.senderId));
  if (!targets.length) return { sent: 0, skipped: 'all_viewing' };

  const sender = await User.findById(msg.senderId).select('displayName username').lean();
  const payload = {
    title: sender?.displayName || sender?.username || 'Tin nhắn mới',
    body: bodyOf(msg),
    data: { conversationId: convId, messageId: String(msg._id), url: `/c/${convId}` },
  };
  // topic: push mới cùng phòng thay cho push cũ chưa tới máy (tối đa 32 ký tự base64url; ObjectId hex 24 ký tự)
  const results = await Promise.all(targets.map((id) => sendPushToUser(id, payload, { topic: convId })));
  return results.reduce((acc, r) => ({ sent: acc.sent + r.sent, removed: acc.removed + r.removed, failed: acc.failed + r.failed }), { sent: 0, removed: 0, failed: 0 });
};
