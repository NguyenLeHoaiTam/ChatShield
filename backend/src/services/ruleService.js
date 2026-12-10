// Ghi rule tầng 1 (seed, và sau này là trang admin GĐ4). Mọi thay đổi đều bump rules_meta.version để
// worker biên dịch lại trie (DESIGN 6.7).
const KeywordRule = require('../models/KeywordRule');
const RulesMeta = require('../models/RulesMeta');
const { normalizePhrase } = require('../moderation/tier1/normalize/vietnamese');
const SEED = require('../moderation/tier1/seed-rules.json');

const META_ID = 'keyword_rules';

/** Tính các dạng chuẩn hoá của rule bằng CÙNG bộ chuẩn hoá với tin nhắn. */
const prepareRule = ({ phrase, list, category = null, matchUnaccented = false, enabled = true, source = 'admin', note = null, createdBy = null }) => {
  if (!['block', 'watch', 'exception'].includes(list)) throw new Error(`list "${list}" không hợp lệ`);
  if (list !== 'exception' && !category) throw new Error(`Rule "${phrase}" (${list}) phải có category`);
  const n = normalizePhrase(phrase);
  if (!n.tokens.length) throw new Error(`Rule "${phrase}" rỗng sau khi chuẩn hoá`);
  return {
    phrase: String(phrase).trim(),
    normalized: n.normalized,
    unaccented: n.unaccentedText,
    tokens: n.tokens,
    unaccentedTokens: n.unaccented,
    list,
    category: list === 'exception' ? null : category,
    matchUnaccented: Boolean(matchUnaccented),
    enabled,
    source,
    note,
    createdBy,
  };
};

const bumpRulesVersion = async () => {
  const meta = await RulesMeta.findOneAndUpdate(
    { _id: META_ID },
    { $inc: { version: 1 }, $set: { updatedAt: new Date() } },
    { upsert: true, returnDocument: 'after', lean: true }
  );
  return meta.version;
};

const getRulesVersion = async () => (await RulesMeta.findById(META_ID).lean())?.version ?? null;

/** Upsert theo (normalized, list). Trả số rule mới thêm. */
const upsertRules = async (rules, { source = 'admin' } = {}) => {
  const docs = rules.map((r) => prepareRule({ ...r, source }));
  if (!docs.length) return 0;
  const res = await KeywordRule.bulkWrite(
    docs.map((d) => ({
      updateOne: { filter: { normalized: d.normalized, list: d.list }, update: { $setOnInsert: d }, upsert: true },
    })),
    { ordered: false }
  );
  await bumpRulesVersion();
  return res.upsertedCount ?? 0;
};

const seedRules = () =>
  upsertRules(
    ['block', 'watch', 'exception'].flatMap((list) => SEED[list].map((r) => ({ ...r, list }))),
    { source: 'seed' }
  );

/**
 * Lần chạy đầu tiên (chưa từng có rules_meta) thì tự nạp bộ rule ban đầu, để clone về chạy là có tầng 1.
 * Đã có rules_meta (kể cả khi admin xoá hết rule) thì không đụng tới.
 */
const seedIfFirstRun = async () => {
  if ((await getRulesVersion()) !== null) return false;
  await seedRules();
  return true;
};

module.exports = { prepareRule, upsertRules, seedRules, seedIfFirstRun, bumpRulesVersion, getRulesVersion, META_ID };
