const mongoose = require('mongoose');

// DESIGN 6.7. normalized / unaccented / tokens do ruleService tính từ phrase lúc lưu (cùng bộ chuẩn
// hoá với tin nhắn), worker chỉ việc dựng trie.
const keywordRuleSchema = new mongoose.Schema(
  {
    phrase: { type: String, required: true, trim: true, maxlength: 200 },
    normalized: { type: String, required: true },
    unaccented: { type: String, required: true },
    tokens: { type: [String], required: true },
    unaccentedTokens: { type: [String], required: true },
    list: { type: String, enum: ['block', 'watch', 'exception'], required: true },
    category: { type: String, default: null }, // exception: null
    matchUnaccented: { type: Boolean, default: false },
    enabled: { type: Boolean, default: true },
    source: { type: String, enum: ['seed', 'admin'], default: 'admin' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    note: { type: String, default: null },
  },
  { timestamps: true }
);

keywordRuleSchema.index({ normalized: 1, list: 1 }, { unique: true });

module.exports = mongoose.model('KeywordRule', keywordRuleSchema);
