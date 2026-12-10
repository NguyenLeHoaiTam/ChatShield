// Quản lý danh sách cho admin (DESIGN 7.1, 16): rule tầng 1 (CRUD + "thử câu"), hash media, cấu hình (chỉ đọc).
// Mọi thay đổi rule đều tăng rules_meta.version: worker so version mỗi 10 giây rồi biên dịch lại trie (6.7).
const KeywordRule = require('../models/KeywordRule');
const MediaHash = require('../models/MediaHash');
const env = require('../config/env');
const ruleService = require('./ruleService');
const hashCache = require('../moderation/tier1/hashCache');
const { createRuleStore } = require('../moderation/tier1/ruleStore');
const { evaluateText } = require('../moderation/tier1/textTier1');
const { normalizeText } = require('../moderation/tier1/normalize/vietnamese');
const { matchText } = require('../moderation/tier1/keywordMatcher');
const { getModerationConfig } = require('../moderation/config');
const { MAX_MESSAGE_LENGTH } = require('../config/constants');
const { HttpError } = require('../utils/httpError');
const { normalizeObjectId, toObjectId } = require('../utils/objectId');
const { escapeRegex } = require('../utils/text');

const LISTS = ['block', 'watch', 'exception'];

const ruleDTO = (r) => ({
  id: String(r._id),
  phrase: r.phrase,
  normalized: r.normalized,
  unaccented: r.unaccented,
  list: r.list,
  category: r.category,
  matchUnaccented: r.matchUnaccented,
  enabled: r.enabled,
  source: r.source,
  note: r.note,
  createdBy: r.createdBy ? String(r.createdBy) : null,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

/** Kiểm tra + tính dạng chuẩn hoá. Lỗi → 400 */
const prepare = (fields, cfg) => {
  if (typeof fields.phrase !== 'string' || !fields.phrase.trim() || fields.phrase.length > 200) {
    throw new HttpError(400, 'phrase phải là chuỗi 1–200 ký tự', 'VALIDATION');
  }
  if (!LISTS.includes(fields.list)) throw new HttpError(400, 'list phải là block | watch | exception', 'VALIDATION');
  if (fields.list !== 'exception' && !cfg.policyOf(fields.category)) throw new HttpError(400, 'category không có trong categories.json', 'VALIDATION');
  if (fields.note !== undefined && fields.note !== null && (typeof fields.note !== 'string' || fields.note.length > 500)) {
    throw new HttpError(400, 'note tối đa 500 ký tự', 'VALIDATION');
  }
  try {
    return ruleService.prepareRule({ ...fields, category: fields.list === 'exception' ? null : fields.category, matchUnaccented: Boolean(fields.matchUnaccented) });
  } catch (error) {
    throw new HttpError(400, error.message, 'VALIDATION');
  }
};

const duplicate = (error) => {
  if (error?.code === 11000) throw new HttpError(409, 'Cụm từ này đã có trong danh sách', 'DUPLICATE');
  throw error;
};

const mustRuleId = (id) => {
  const v = normalizeObjectId(id);
  if (!v) throw new HttpError(400, 'id không hợp lệ', 'VALIDATION');
  return v;
};

/** GET /admin/rules?list&category&q&enabled&source&limit&offset */
const listRules = async ({ list, category, q, enabled, source, limit = '200', offset = '0' } = {}) => {
  const filter = {};
  if (list) {
    if (!LISTS.includes(list)) throw new HttpError(400, 'list không hợp lệ', 'VALIDATION');
    filter.list = list;
  }
  if (category) filter.category = String(category);
  if (enabled === 'true' || enabled === 'false') filter.enabled = enabled === 'true';
  if (source) filter.source = String(source);
  if (q) {
    const re = new RegExp(escapeRegex(String(q).slice(0, 100)), 'i');
    filter.$or = [{ phrase: re }, { normalized: re }, { unaccented: re }];
  }
  const n = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const skip = Math.max(Number(offset) || 0, 0);
  const [items, total, version] = await Promise.all([
    KeywordRule.find(filter).sort({ list: 1, normalized: 1 }).skip(skip).limit(n).lean(),
    KeywordRule.countDocuments(filter),
    ruleService.getRulesVersion(),
  ]);
  return { items: items.map(ruleDTO), total, rulesVersion: version };
};

/** POST /admin/rules { phrase, list, category?, matchUnaccented?, note?, enabled? } */
const createRule = async (adminId, body = {}) => {
  const doc = prepare({ ...body, source: 'admin', createdBy: toObjectId(adminId), enabled: body.enabled !== false, note: body.note ?? null }, getModerationConfig());
  const created = await KeywordRule.create(doc).catch(duplicate);
  const version = await ruleService.bumpRulesVersion();
  return { rule: ruleDTO(created.toObject()), rulesVersion: version };
};

/** PATCH /admin/rules/:id — đổi bất kỳ trường nào; đổi phrase / list thì tính lại dạng chuẩn hoá */
const updateRule = async (id, body = {}) => {
  const _id = mustRuleId(id);
  const cur = await KeywordRule.findById(_id).lean();
  if (!cur) throw new HttpError(404, 'Không tìm thấy rule', 'NOT_FOUND');
  const allowed = ['phrase', 'list', 'category', 'matchUnaccented', 'enabled', 'note'];
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new HttpError(400, `Không sửa được: ${unknown.join(', ')}`, 'VALIDATION');
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new HttpError(400, 'enabled phải là boolean', 'VALIDATION');
  const merged = { ...cur, ...body };
  const doc = prepare({ ...merged, createdBy: cur.createdBy }, getModerationConfig());
  const updated = await KeywordRule.findByIdAndUpdate(
    _id,
    { $set: { phrase: doc.phrase, normalized: doc.normalized, unaccented: doc.unaccented, tokens: doc.tokens, unaccentedTokens: doc.unaccentedTokens, list: doc.list, category: doc.category, matchUnaccented: doc.matchUnaccented, enabled: merged.enabled, note: merged.note ?? null } },
    { returnDocument: 'after', lean: true, runValidators: true }
  ).catch(duplicate);
  const version = await ruleService.bumpRulesVersion();
  return { rule: ruleDTO(updated), rulesVersion: version };
};

/** DELETE /admin/rules/:id (muốn giữ lịch sử thì PATCH enabled: false) */
const deleteRule = async (id) => {
  const r = await KeywordRule.deleteOne({ _id: mustRuleId(id) });
  if (!r.deletedCount) throw new HttpError(404, 'Không tìm thấy rule', 'NOT_FOUND');
  return { deleted: true, rulesVersion: await ruleService.bumpRulesVersion() };
};

// Bản rule của API cho ô "thử câu": nạp lại khi rules_meta.version đổi (không cần timer)
let store = null;
const ruleStore = () => {
  store ??= createRuleStore({ autoSeed: false });
  return store;
};

/** POST /admin/rules/test { text } — tầng 1 chuẩn hoá và khớp thế nào (cùng code với worker) */
const testRules = async ({ text } = {}) => {
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_MESSAGE_LENGTH) {
    throw new HttpError(400, `text phải là chuỗi 1–${MAX_MESSAGE_LENGTH} ký tự`, 'VALIDATION');
  }
  const cfg = getModerationConfig();
  const compiled = await ruleStore().refresh();
  const t1 = evaluateText(text, compiled, cfg);
  const norm = normalizeText(text);
  const m = matchText(norm, compiled, text);
  const hit = (h) => ({ ruleId: h.ruleId, phrase: h.phrase, list: h.list, originalList: h.originalList, category: h.category, start: h.start, end: h.end, matched: h.matched, normalized: h.normalized, unaccented: h.unaccented, downgraded: h.downgraded });
  return {
    decision: t1.decision,
    category: t1.category,
    watchCategories: t1.watchCategories,
    tier1Clean: t1.tier1Clean,
    reasons: t1.result.reasons,
    normalized: norm.streams.map((s) => s.map((t) => t.forms[0]).join(' ')),
    variants: norm.streams[norm.streams.length - 1].map((t) => ({ forms: t.forms, unaccented: t.unaccented, plain: t.plain, text: text.slice(t.start, t.end) })),
    hasDiacritics: norm.hasDiacritics,
    hits: { block: m.block.map(hit), watch: m.watch.map(hit), suppressed: m.suppressed.map(hit), exceptions: m.exceptions.map(hit) },
    rulesVersion: compiled.version,
  };
};

// ---------- hash media ----------

const hashKey = (raw) => {
  const s = String(raw ?? '').toLowerCase();
  const hex = s.startsWith('sha256:') ? s.slice(7) : s;
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new HttpError(400, 'sha256 không hợp lệ', 'VALIDATION');
  return `sha256:${hex}`;
};

const hashDTO = (h) => ({
  sha256: h.sha256,
  kind: h.kind,
  verdict: h.verdict,
  category: h.category,
  source: h.source,
  thresholdsVersion: h.thresholdsVersion,
  firstMessageId: h.firstMessageId ? String(h.firstMessageId) : null,
  decidedBy: h.decidedBy ? String(h.decidedBy) : null,
  hits: h.hits,
  lastHitAt: h.lastHitAt,
  createdAt: h.createdAt,
  updatedAt: h.updatedAt,
});

/** GET /admin/hashes?verdict&kind&source&limit&offset */
const listHashes = async ({ verdict, kind, source, limit = '50', offset = '0' } = {}) => {
  const filter = {};
  if (verdict) filter.verdict = String(verdict);
  if (kind) filter.kind = String(kind);
  if (source) filter.source = String(source);
  const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const skip = Math.max(Number(offset) || 0, 0);
  const [items, total] = await Promise.all([MediaHash.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(n).lean(), MediaHash.countDocuments(filter)]);
  return { items: items.map(hashDTO), total };
};

/** PATCH /admin/hashes/:sha256 { verdict, category? } — đảo verdict; bản ghi thành của admin (hệ thống không ghi đè) */
const updateHash = async (adminId, sha, { verdict, category = null } = {}) => {
  const key = hashKey(sha);
  if (!['approved', 'blocked'].includes(verdict)) throw new HttpError(400, 'verdict phải là approved | blocked', 'VALIDATION');
  const cfg = getModerationConfig();
  if (verdict === 'blocked') {
    const policy = cfg.policyOf(category);
    if (!policy || policy === 'record') throw new HttpError(400, 'Chặn phải chọn danh mục (khác danh mục "chỉ ghi lại")', 'VALIDATION');
  }
  const cur = await MediaHash.findOne({ sha256: key }).lean();
  if (!cur) throw new HttpError(404, 'Không tìm thấy hash', 'NOT_FOUND');
  await hashCache.record({ sha256: key, kind: cur.kind, verdict, category, source: 'admin', thresholdsVersion: cfg.versions.thresholds, decidedBy: toObjectId(adminId) });
  return hashDTO(await MediaHash.findOne({ sha256: key }).lean());
};

// ---------- cấu hình ----------

/** GET /admin/config — ngưỡng và luật hiện hành, chỉ đọc (sửa bằng file có version, Q15) */
const getConfig = () => {
  const cfg = getModerationConfig();
  return {
    versions: cfg.versions,
    categories: cfg.categories.categories,
    thresholds: cfg.thresholds,
    rules: cfg.rules.rules,
    limits: cfg.limits,
    providers: {
      text: { primary: env.MOD_TEXT_PRIMARY, fallback: env.MOD_TEXT_FALLBACK },
      image: { primary: env.MOD_IMAGE_PRIMARY, fallback: env.MOD_IMAGE_FALLBACK },
    },
  };
};

module.exports = { listRules, createRule, updateRule, deleteRule, testRules, listHashes, updateHash, getConfig };
