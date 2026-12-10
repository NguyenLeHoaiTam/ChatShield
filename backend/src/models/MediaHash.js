const mongoose = require('mongoose');

// DESIGN 6.6: tầng 1 cho ảnh / video theo SHA-256 của file (worker tự tính, không tin client).
const mediaHashSchema = new mongoose.Schema(
  {
    sha256: { type: String, required: true, unique: true },
    kind: { type: String, enum: ['image', 'video'], required: true },
    verdict: { type: String, enum: ['approved', 'blocked'], required: true },
    category: { type: String, default: null },
    source: { type: String, enum: ['system', 'admin'], required: true },
    // Cache "approved" của hệ thống chỉ có hiệu lực khi trùng phiên bản ngưỡng hiện tại
    thresholdsVersion: { type: String, default: null },
    firstMessageId: { type: mongoose.Schema.Types.ObjectId, default: null },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    hits: { type: Number, default: 0 },
    lastHitAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'media_hashes' }
);

module.exports = mongoose.model('MediaHash', mediaHashSchema);
