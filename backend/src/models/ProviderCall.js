const mongoose = require('mongoose');

// DESIGN 6.8: nhật ký MỌI lần gọi provider, làm số liệu báo cáo (độ trễ, tỉ lệ fallback, chi phí).
const providerCallSchema = new mongoose.Schema(
  {
    messageId: { type: mongoose.Schema.Types.ObjectId, default: null },
    kind: { type: String, enum: ['text', 'image', 'frame'] },
    tier: { type: Number, default: 2 },
    provider: String,
    isFallback: Boolean,
    ok: Boolean,
    errorCode: { type: String, default: null },
    httpStatus: { type: Number, default: null },
    latencyMs: Number,
    units: { type: Number, default: 0 },
    labels: { type: [mongoose.Schema.Types.Mixed], default: [] },
    frameIndex: { type: Number, default: null },
    at: { type: Date, default: Date.now },
  },
  { collection: 'provider_calls', versionKey: false }
);

providerCallSchema.index({ at: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });
providerCallSchema.index({ messageId: 1 });

module.exports = mongoose.model('ProviderCall', providerCallSchema);
