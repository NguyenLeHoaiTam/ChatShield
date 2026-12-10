const mongoose = require('mongoose');

// DESIGN 6.1. Đăng ký bằng username + mật khẩu, không xác minh email (đã chốt Q7).
const USERNAME_RE = /^[a-z0-9_.]{3,32}$/;

const userSchema = new mongoose.Schema(
  {
    username: { type: String, required: true, unique: true, lowercase: true, trim: true, match: USERNAME_RE },
    displayName: { type: String, required: true, trim: true, minlength: 1, maxlength: 64 },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    status: { type: String, enum: ['active', 'banned'], default: 'active' },
    // Tăng khi logout mọi nơi / bị cấm / đổi role → mọi access token cũ mất hiệu lực (DESIGN 5.2)
    tokenVersion: { type: Number, default: 0 },
  },
  { timestamps: true }
);

userSchema.methods.toPublic = function toPublic() {
  return {
    _id: this._id,
    username: this.username,
    displayName: this.displayName,
    role: this.role,
  };
};

module.exports = mongoose.model('User', userSchema);
module.exports.USERNAME_RE = USERNAME_RE;
