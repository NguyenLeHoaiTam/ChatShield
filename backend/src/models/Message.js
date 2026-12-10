const mongoose = require('mongoose');
const {
  MAX_MESSAGE_LENGTH,
  MAX_CLIENT_MESSAGE_ID_LENGTH,
  MESSAGE_TYPES,
  MODERATION_STATUSES,
} = require('../config/constants');

const { ObjectId, Mixed } = mongoose.Schema.Types;

// DESIGN 6.4.
const mediaSchema = new mongoose.Schema(
  {
    key: String,
    mimeType: String, // đã sniff, không tin client
    size: Number,
    width: Number,
    height: Number,
    durationSec: Number,
    sha256: String,
    thumbnailKey: String,
    originalName: String,
    purgedAt: Date, // job maintenance đã xoá file (media bị chặn quá hạn lưu, DESIGN 15)
  },
  { _id: false }
);

const finalSchema = new mongoose.Schema(
  {
    decision: { type: String, enum: ['allow', 'block'] },
    decidedBy: { type: String, enum: ['system', 'admin'] },
    decidedAt: Date,
    tier: { type: Number, enum: [1, 2, 3] },
    category: { type: String, default: null },
    reviewerId: { type: ObjectId, default: null },
  },
  { _id: false }
);

const moderationSchema = new mongoose.Schema(
  {
    status: { type: String, enum: MODERATION_STATUSES, required: true, default: 'pending' },
    final: { type: finalSchema, default: null },
    // ModerationResult (DESIGN 10). Mixed vì cấu trúc labels / evidence khác nhau theo provider
    results: { type: [Mixed], default: [] },
    error: {
      type: new mongoose.Schema({ code: String, retryable: Boolean, message: String }, { _id: false }),
      default: null,
    },
    // Hậu kiểm (9.4.4): text do dự phòng cho qua → { status: 'pending'|'clean'|'flagged', queuedAt, tries, checkedAt, result,
    //                  resolvedAt, resolvedBy, note } (resolved*: admin đã xử lý tin bị gắn cờ, GĐ4)
    postcheck: { type: Mixed, default: null },
    // Kiểm tra lại bằng provider chính (9.4.4): tin review vì dự phòng / mọi provider lỗi → { count, at, done, lastError }
    recheck: { type: Mixed, default: null },
    // Admin đang nhận xử lý tin review (DESIGN 16): { by, name, until }. Hết hạn sau 5 phút; recheck bỏ qua tin đang được nhận
    claim: { type: Mixed, default: null },
    attempt: { type: Number, default: 1 },
    // Lúc tin (lại) vào 'pending': sweeper so mốc này, không so createdAt, vì "Thử lại" đưa tin cũ về pending
    pendingAt: { type: Date, default: null },
    // Số lần sweeper đẩy lại job (8.5). Quá 3 lần → review 'stuck'
    requeues: { type: Number, default: 0 },
    history: {
      type: [
        new mongoose.Schema(
          {
            status: String,
            at: Date,
            by: { type: String, enum: ['system', 'admin', 'sender'] },
            actorId: { type: ObjectId, default: null },
            note: { type: String, default: null },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
  },
  { _id: false }
);

const messageSchema = new mongoose.Schema(
  {
    conversationId: { type: ObjectId, ref: 'Conversation', required: true },
    senderId: { type: ObjectId, ref: 'User', required: true },
    // Chống trùng khi gửi lại (giữ từ chat-service)
    clientMessageId: { type: String, maxlength: MAX_CLIENT_MESSAGE_ID_LENGTH },
    type: { type: String, enum: MESSAGE_TYPES, required: true },
    // Ảnh/video: null cho tới khi làm caption (Q8)
    text: { type: String, default: null, maxlength: MAX_MESSAGE_LENGTH },
    media: { type: mediaSchema, default: null },

    // Khoá sắp xếp và phân trang: = createdAt lúc tạo, = publishedAt lúc duyệt (DESIGN 8.6)
    sortAt: { type: Date, required: true },
    publishedAt: { type: Date, default: null },

    moderation: { type: moderationSchema, required: true, default: () => ({}) },

    // publishMessage() đặt true ở bước 1 và gỡ sau khi cập nhật phòng + phát event xong. Process chết
    // giữa chừng thì sweeper thấy cờ này và chạy lại phần còn lại (DESIGN 24, GĐ1 còn để ngỏ).
    fanoutPending: { type: Boolean, default: undefined },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// Lịch sử, cursor 2 chiều; phủ đủ trường sort
messageSchema.index({ conversationId: 1, sortAt: -1, _id: -1 });
// Chống trùng (partial: tin không có clientMessageId không bị coi là trùng nhau)
messageSchema.index(
  { conversationId: 1, senderId: 1, clientMessageId: 1 },
  { unique: true, partialFilterExpression: { clientMessageId: { $type: 'string' } } }
);
// Hàng chờ admin, sweeper
messageSchema.index(
  { 'moderation.status': 1, createdAt: 1 },
  { partialFilterExpression: { 'moderation.status': { $in: ['review', 'pending'] } } }
);
// Đếm media đang chờ của mỗi user (DESIGN 15)
messageSchema.index({ senderId: 1, 'moderation.status': 1, type: 1 });
// Sweeper tìm tin đã duyệt nhưng chưa phát xong
messageSchema.index({ publishedAt: 1 }, { partialFilterExpression: { fanoutPending: true } });

module.exports = mongoose.model('Message', messageSchema);
