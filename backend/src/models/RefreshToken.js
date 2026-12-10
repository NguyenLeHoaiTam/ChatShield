const mongoose = require('mongoose');

// DESIGN 6.2. Chỉ lưu SHA-256 của refresh token, không lưu token gốc.
// `family`: mọi token sinh ra từ cùng một lần đăng nhập (xoay vòng). Token đã dùng mà bị dùng lại
// → coi như bị đánh cắp → thu hồi cả family.
const refreshTokenSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    family: { type: String, required: true, index: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    replacedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    userAgent: { type: String, default: null, maxlength: 300 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// TTL: MongoDB tự xoá token hết hạn
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('RefreshToken', refreshTokenSchema);
