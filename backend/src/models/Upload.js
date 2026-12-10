const mongoose = require('mongoose');

// DESIGN 6.5: phiếu upload. Chứng minh "file này của người gửi và chưa gắn vào tin nào".
const uploadSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true }, // uploads/<userId>/<uuid>
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: ['image', 'video'], required: true },
    declaredMime: { type: String, required: true },
    maxSize: { type: Number, required: true },
    // Tên file đã làm sạch: chỉ để hiển thị và để MockProvider đọc marker (9.6)
    originalName: { type: String, default: null },
    status: { type: String, enum: ['presigned', 'attached'], default: 'presigned' },
    messageId: { type: mongoose.Schema.Types.ObjectId, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// Job maintenance dọn phiếu không được gắn vào tin
uploadSchema.index({ status: 1, createdAt: 1 });

module.exports = mongoose.model('Upload', uploadSchema);
