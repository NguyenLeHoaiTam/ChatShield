const mongoose = require('mongoose');
const { MAX_GROUP_MEMBERS } = require('../config/constants');

const { ObjectId } = mongoose.Schema.Types;

// DESIGN 6.3: thiết kế sẵn cho nhóm. Code KHÔNG được giả định "chỉ có đúng 1 người kia"
// ngoài POST /conversations/direct và UI phòng direct.
const participantSchema = new mongoose.Schema(
  {
    userId: { type: ObjectId, ref: 'User', required: true },
    role: { type: String, enum: ['owner', 'admin', 'member'], default: 'member' },
    joinedAt: { type: Date, default: Date.now },
    // So với Message.publishedAt: mọi tin của người khác có publishedAt <= mốc là đã xem / đã nhận
    lastReadAt: { type: Date, default: null },
    lastDeliveredAt: { type: Date, default: null },
    // Chỉ +1 lúc publish (tin bị chặn không bao giờ được đếm, DESIGN 1.3)
    unreadCount: { type: Number, default: 0, min: 0 },
  },
  { _id: false }
);

const conversationSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['direct', 'group'], required: true },
    // CHỈ direct: 2 userId đã sort, nối bằng ':'
    pairKey: { type: String, default: null },
    name: { type: String, default: null, maxlength: 100 },
    avatarKey: { type: String, default: null },
    createdBy: { type: ObjectId, ref: 'User', required: true },
    participants: {
      type: [participantSchema],
      validate: {
        validator(v) {
          if (this.type === 'direct') return v.length === 2;
          return v.length >= 2 && v.length <= MAX_GROUP_MEMBERS;
        },
        message: 'Số thành viên không hợp lệ (direct: đúng 2, group: 2–MAX_GROUP_MEMBERS)',
      },
    },
    // CHỈ tin ĐÃ DUYỆT
    lastMessage: {
      messageId: { type: ObjectId, default: null },
      type: { type: String, default: null },
      preview: { type: String, default: null },
      senderId: { type: ObjectId, default: null },
      publishedAt: { type: Date, default: null },
    },
    // Nội bộ: 50 tin được publish gần nhất đã được tính vào unreadCount / lastMessage. Nhờ vậy chạy lại
    // bước "cập nhật phòng" của publishMessage (sweeper sửa fan-out dở dang) không cộng unread 2 lần.
    recentPublished: { type: [ObjectId], default: [], select: false },
    createdAt: { type: Date, default: Date.now },
    // = lần cuối có tin ĐƯỢC DUYỆT. Không dùng timestamps tự động (giống chat-service):
    // bấm "Nhắn tin" hay "đã đọc" không được đẩy phòng lên đầu hộp thư.
    updatedAt: { type: Date, default: Date.now },
  },
  { timestamps: false }
);

conversationSchema.index(
  { pairKey: 1 },
  { unique: true, partialFilterExpression: { type: 'direct' } }
);
conversationSchema.index({ 'participants.userId': 1, updatedAt: -1 });

const makePairKey = (a, b) => [String(a), String(b)].sort().join(':');

module.exports = mongoose.model('Conversation', conversationSchema);
module.exports.makePairKey = makePairKey;
