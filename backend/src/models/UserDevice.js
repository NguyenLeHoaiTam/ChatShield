const mongoose = require('mongoose');

// DESIGN 6.9. PushSubscription của trình duyệt (Web Push API): { endpoint, expirationTime, keys: { p256dh, auth } }.
// endpoint là duy nhất: cùng một trình duyệt đăng nhập tài khoản khác thì subscription chuyển sang tài khoản mới.
const userDeviceSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    endpoint: { type: String, required: true, unique: true, maxlength: 1000 },
    keys: {
      p256dh: { type: String, required: true, maxlength: 200 },
      auth: { type: String, required: true, maxlength: 100 },
    },
    expirationTime: { type: Number, default: null },
    userAgent: { type: String, default: null, maxlength: 300 },
  },
  { timestamps: true }
);

module.exports = mongoose.model('UserDevice', userDeviceSchema);
