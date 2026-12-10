// Phòng chat: tạo phòng direct, hộp thư, 1 phòng (giữ logic chat-service, sửa cho N thành viên).
const Conversation = require('../models/Conversation');
const User = require('../models/User');
const { HttpError } = require('../utils/httpError');
const { normalizeObjectId, toObjectId } = require('../utils/objectId');

const { makePairKey } = Conversation;

const userSummary = (u) => (u ? { _id: u._id, username: u.username, displayName: u.displayName } : null);

/**
 * Dạng trả về chung cho 1 phòng (hộp thư và GET /conversations/:id).
 * members: các thành viên KHÁC mình, kèm mốc đã nhận / đã xem (để hiện "Đã nhận" / "Đã xem").
 */
const toInboxItem = (conv, userId, usersById) => {
  const me = conv.participants.find((p) => String(p.userId) === String(userId));
  const members = conv.participants
    .filter((p) => String(p.userId) !== String(userId))
    .map((p) => ({
      userId: p.userId,
      user: userSummary(usersById.get(String(p.userId))),
      lastReadAt: p.lastReadAt ?? null,
      lastDeliveredAt: p.lastDeliveredAt ?? null,
    }));
  return {
    _id: conv._id,
    type: conv.type,
    name: conv.name ?? null,
    members,
    lastMessage: conv.lastMessage?.publishedAt ? conv.lastMessage : null,
    unreadCount: me?.unreadCount ?? 0,
    updatedAt: conv.updatedAt,
    createdAt: conv.createdAt,
  };
};

const loadUsersOf = async (conversations) => {
  const ids = new Set();
  for (const c of conversations) for (const p of c.participants) ids.add(String(p.userId));
  const users = await User.find({ _id: { $in: [...ids] } }).select('username displayName').lean();
  return new Map(users.map((u) => [String(u._id), u]));
};

/**
 * POST /conversations/direct: upsert theo pairKey nên 2 request đồng thời không tạo 2 phòng.
 * timestamps tắt + tự đặt createdAt/updatedAt chỉ khi insert: bấm "Nhắn tin" mà không gửi gì
 * thì không đẩy phòng lên đầu hộp thư (giữ từ chat-service).
 * @returns {{ conversation: object, created: boolean }}
 */
const getOrCreateDirect = async (userId, otherUserIdRaw) => {
  const otherId = normalizeObjectId(otherUserIdRaw);
  if (!otherId) throw new HttpError(400, 'userId không hợp lệ', 'VALIDATION');
  if (otherId === String(userId)) throw new HttpError(400, 'Không thể tạo phòng chat với chính mình', 'VALIDATION');

  const other = await User.findOne({ _id: otherId, status: 'active' }).select('_id').lean();
  if (!other) throw new HttpError(404, 'Không tìm thấy người dùng', 'NOT_FOUND');

  const now = new Date();
  const pairKey = makePairKey(userId, otherId);
  const result = await Conversation.findOneAndUpdate(
    { type: 'direct', pairKey },
    {
      $setOnInsert: {
        type: 'direct',
        pairKey,
        createdBy: toObjectId(userId),
        participants: [
          { userId: toObjectId(userId), role: 'member', joinedAt: now },
          { userId: toObjectId(otherId), role: 'member', joinedAt: now },
        ],
        createdAt: now,
        updatedAt: now,
      },
    },
    { upsert: true, returnDocument: 'after', includeResultMetadata: true, timestamps: false, lean: true }
  );

  const conv = result.value;
  const usersById = await loadUsersOf([conv]);
  return { conversation: toInboxItem(conv, userId, usersById), created: !result.lastErrorObject.updatedExisting };
};

/** Hộp thư: phòng có ít nhất 1 tin ĐÃ DUYỆT, mới nhất trước. */
const listInbox = async (userId) => {
  const conversations = await Conversation.find({
    'participants.userId': toObjectId(userId),
    'lastMessage.publishedAt': { $ne: null },
  })
    .sort({ updatedAt: -1 })
    .limit(200)
    .lean();
  const usersById = await loadUsersOf(conversations);
  return conversations.map((c) => toInboxItem(c, userId, usersById));
};

const getOne = async (userId, conversationIdRaw) => {
  const id = normalizeObjectId(conversationIdRaw);
  if (!id) throw new HttpError(400, 'conversationId không hợp lệ', 'VALIDATION');
  const conv = await Conversation.findOne({ _id: id, 'participants.userId': toObjectId(userId) }).lean();
  if (!conv) throw new HttpError(404, 'Không tìm thấy phòng chat', 'NOT_FOUND');
  return toInboxItem(conv, userId, await loadUsersOf([conv]));
};

const isMember = (conversationId, userId) =>
  Conversation.exists({ _id: conversationId, 'participants.userId': toObjectId(userId) });

/** userId của những người có chung ít nhất 1 phòng (để presence chỉ báo cho người liên quan). */
const contactIdsOf = (conversations, userId) => {
  const ids = new Set();
  for (const c of conversations) {
    for (const p of c.participants) if (String(p.userId) !== String(userId)) ids.add(String(p.userId));
  }
  return ids;
};

module.exports = { getOrCreateDirect, listInbox, getOne, isMember, contactIdsOf, toInboxItem };
