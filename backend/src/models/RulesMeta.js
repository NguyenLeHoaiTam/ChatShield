const mongoose = require('mongoose');

// rules_meta { _id: 'keyword_rules', version } (DESIGN 6.7). Tăng 1 mỗi lần sửa rule; worker so version
// mỗi 10 giây rồi biên dịch lại trie.
const rulesMetaSchema = new mongoose.Schema(
  {
    _id: { type: String },
    version: { type: Number, default: 0 },
    updatedAt: { type: Date, default: Date.now },
  },
  { collection: 'rules_meta', versionKey: false }
);

module.exports = mongoose.model('RulesMeta', rulesMetaSchema);
