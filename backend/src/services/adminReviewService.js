// Tầng 3: hàng chờ admin, nhận xử lý, quyết định, nạp ngược, tra cứu, hậu kiểm (DESIGN 7.1, 9.5, 16).
//
// Quyết định của admin đi qua CHUNG publishMessage() / finalizeHidden() với worker, cập nhật có điều kiện
// status = 'review': 2 admin bấm cùng lúc thì người sau nhận 409 [I5]. Claim (5 phút) chỉ để 2 admin không cùng
// xem một tin; admin khác đang giữ claim còn hạn thì quyết định cũng bị từ chối (409).
const Message = require('../models/Message');
const User = require('../models/User');
const storage = require('./storageService');
const ruleService = require('./ruleService');
const { publishMessage, finalizeHidden } = require('./messageService');
const { QUEUE_NAMES } = require('./queueService');
const { thresholdFor } = require('../moderation/decision/decide');
const { getModerationConfig } = require('../moderation/config');
const { createResult } = require('../moderation/result');
const { primaryBreakerOpen } = require('../worker/processors/recheck');
const { room, LAST_MESSAGE_PREVIEW_LENGTH } = require('../config/constants');
const { HttpError } = require('../utils/httpError');
const { normalizeObjectId, toObjectId, sameId } = require('../utils/objectId');
const { toPreview, escapeRegex } = require('../utils/text');

const CLAIM_MS = 5 * 60 * 1000;
const NOTE_MAX = 500;
const TIER2_PROVIDERS = ['openai', 'qwen3guard', 'rekognition', 'sightengine', 'mock'];

// ---------- tiện ích ----------

const mustId = (id, name = 'messageId') => {
  const v = normalizeObjectId(id);
  if (!v) throw new HttpError(400, `${name} không hợp lệ`, 'VALIDATION');
  return v;
};


const parseLimit = (raw, def = 20, max = 100) => {
  if (raw === undefined) return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'limit không hợp lệ', 'VALIDATION');
  return Math.min(n, max);
};

/** Cursor trang tiếp theo: "<ISO>_<id>" của phần tử cuối */
const encodeCursor = (date, id) => `${new Date(date).toISOString()}_${id}`;
const decodeCursor = (raw) => {
  if (!raw) return null;
  const m = /^(.+)_([0-9a-f]{24})$/i.exec(String(raw));
  const date = m ? new Date(m[1]) : null;
  if (!m || Number.isNaN(date.getTime())) throw new HttpError(400, 'cursor không hợp lệ', 'VALIDATION');
  return { date, id: toObjectId(m[2]) };
};
/** Điều kiện "sau cursor" theo (field, _id), hướng asc / desc */
const afterCursor = (field, cursor, dir) => {
  if (!cursor) return {};
  const op = dir === 1 ? '$gt' : '$lt';
  return { $or: [{ [field]: { [op]: cursor.date } }, { [field]: cursor.date, _id: { [op]: cursor.id } }] };
};

const optionalNote = (note) => {
  if (note === undefined || note === null || note === '') return null;
  if (typeof note !== 'string' || note.length > NOTE_MAX) throw new HttpError(400, `note tối đa ${NOTE_MAX} ký tự`, 'VALIDATION');
  return note.trim() || null;
};

const activeClaim = (msg, now = Date.now()) => {
  const c = msg?.moderation?.claim;
  return c && new Date(c.until).getTime() > now ? { by: String(c.by), name: c.name, until: c.until } : null;
};

const adminName = async (adminId) => {
  const u = await User.findById(adminId).select('username displayName').lean();
  return u?.displayName || u?.username || 'admin';
};

const userMap = async (ids) => {
  const users = await User.find({ _id: { $in: [...new Set(ids.map(String))].map(toObjectId) } })
    .select('username displayName status role')
    .lean();
  return new Map(users.map((u) => [String(u._id), { id: String(u._id), username: u.username, displayName: u.displayName, status: u.status, role: u.role }]));
};

/** Danh mục và lý do nổi bật của lượt chạy gần nhất (cho danh sách hàng chờ) */
const summarize = (msg) => {
  const results = msg.moderation?.results ?? [];
  const attempt = msg.moderation?.attempt ?? 1;
  const latest = results.filter((r) => (r.attempt ?? 1) === attempt);
  const pool = latest.length ? latest : results;
  const reasons = [...new Set(pool.flatMap((r) => r.reasons ?? []))];
  const categories = new Set();
  for (const r of pool) {
    for (const reason of r.reasons ?? []) {
      const m = /^(?:above_high|between_thresholds):(.+)$/.exec(reason);
      if (m) categories.add(m[1]);
    }
    for (const c of r.context?.watchCategories ?? []) categories.add(c);
  }
  return { reasons, categories: [...categories] };
};

const listItem = (msg, users, now = Date.now()) => ({
  id: String(msg._id),
  type: msg.type,
  conversationId: String(msg.conversationId),
  sender: users.get(String(msg.senderId)) ?? { id: String(msg.senderId) },
  createdAt: msg.createdAt,
  status: msg.moderation.status,
  attempt: msg.moderation.attempt,
  waitingMs: msg.moderation.status === 'review' ? now - new Date(msg.createdAt).getTime() : null,
  preview: msg.type === 'text' ? toPreview(msg.text ?? '', LAST_MESSAGE_PREVIEW_LENGTH) : null,
  media: msg.media ? { mimeType: msg.media.mimeType, size: msg.media.size, durationSec: msg.media.durationSec ?? null, purged: Boolean(msg.media.purgedAt) } : null,
  final: msg.moderation.final ?? null,
  claim: activeClaim(msg, now),
  ...summarize(msg),
});

const LIST_FIELDS = 'type conversationId senderId text media createdAt moderation.status moderation.attempt moderation.results moderation.claim moderation.final';

// ---------- hàng chờ ----------

/**
 * GET /admin/reviews?type&category&reason&limit&cursor — tin 'review', cũ nhất trước.
 * reason khớp theo tiền tố ("between_thresholds" khớp mọi "between_thresholds:<dm>").
 */
const listReviews = async ({ type, category, reason, limit, cursor } = {}) => {
  const filter = { 'moderation.status': 'review' };
  if (type) {
    if (!['text', 'image', 'video'].includes(type)) throw new HttpError(400, 'type không hợp lệ', 'VALIDATION');
    filter.type = type;
  }
  if (category) filter['moderation.results.labels.category'] = String(category);
  if (reason) filter['moderation.results.reasons'] = { $regex: `^${escapeRegex(String(reason))}` };
  const n = parseLimit(limit);
  const after = afterCursor('createdAt', decodeCursor(cursor), 1);
  const docs = await Message.find({ ...filter, ...after }).select(LIST_FIELDS).sort({ createdAt: 1, _id: 1 }).limit(n + 1).lean();
  const page = docs.slice(0, n);
  const users = await userMap(page.map((d) => d.senderId));
  const total = await Message.countDocuments(filter);
  return {
    items: page.map((d) => listItem(d, users)),
    total,
    nextCursor: docs.length > n ? encodeCursor(page[n - 1].createdAt, page[n - 1]._id) : null,
  };
};

/**
 * GET /admin/messages?status&type&decidedBy&senderId&limit&cursor — tra cứu mọi tin (mới nhất trước).
 */
const listMessages = async ({ status, type, decidedBy, senderId, limit, cursor } = {}) => {
  const filter = {};
  if (status) {
    const statuses = String(status).split(',');
    if (statuses.some((s) => !['pending', 'approved', 'blocked', 'review', 'error'].includes(s))) throw new HttpError(400, 'status không hợp lệ', 'VALIDATION');
    filter['moderation.status'] = { $in: statuses };
  }
  if (type) filter.type = String(type);
  if (decidedBy) {
    if (!['system', 'admin'].includes(decidedBy)) throw new HttpError(400, 'decidedBy không hợp lệ', 'VALIDATION');
    filter['moderation.final.decidedBy'] = decidedBy;
  }
  if (senderId) filter.senderId = toObjectId(mustId(senderId, 'senderId'));
  const n = parseLimit(limit);
  const after = afterCursor('createdAt', decodeCursor(cursor), -1);
  const docs = await Message.find({ ...filter, ...after }).select(LIST_FIELDS).sort({ createdAt: -1, _id: -1 }).limit(n + 1).lean();
  const page = docs.slice(0, n);
  const users = await userMap(page.map((d) => d.senderId));
  return {
    items: page.map((d) => listItem(d, users)),
    nextCursor: docs.length > n ? encodeCursor(page[n - 1].createdAt, page[n - 1]._id) : null,
  };
};

// ---------- chi tiết ----------

/** Gắn ngưỡng (low / high) cho từng nhãn tầng 2, nếu result dùng đúng phiên bản ngưỡng hiện hành */
const annotateResult = (r, cfg) => {
  if (!TIER2_PROVIDERS.includes(r.provider) || !r.labels?.length) return r;
  const current = r.thresholdsVersion === cfg.versions.thresholds;
  const tKind = r.kind === 'text' ? 'text' : 'image';
  return {
    ...r,
    thresholdsCurrent: current,
    labels: r.labels.map((l) => ({
      ...l,
      policy: cfg.policyOf(l.category),
      threshold: current && l.category ? thresholdFor(l, { provider: r.provider, tKind, watchCategories: r.context?.watchCategories ?? [] }, cfg) : null,
    })),
  };
};

/** Đoạn khớp của tầng 1 để tô sáng (evidence.start / end trỏ vào chuỗi gốc) */
const highlightsOf = (results) =>
  results
    .filter((r) => r.provider === 'keyword')
    .flatMap((r) => r.labels ?? [])
    .filter((l) => l.evidence?.type === 'text')
    .map((l) => ({ start: l.evidence.start, end: l.evidence.end, list: l.evidence.list, category: l.category, ruleId: l.evidence.ruleId, matched: l.evidence.matched }))
    .sort((a, b) => a.start - b.start);

/**
 * Khung video bị gắn cờ (file khung được giữ lại sau khi tổng hợp, 9.3) kèm link tạm.
 * Chỉ kết quả TỔNG HỢP (kind 'video') được lưu vào message; nhãn của nó chỉ lấy từ khung block / review
 * (aggregateVideo) và mang evidence trỏ tới file khung. Khung nào chặn thì có lý do frame_blocked@<ms>.
 */
const flaggedFrames = async (results, ttl) => {
  const byKey = new Map();
  for (const r of results.filter((x) => (x.kind === 'video' || x.kind === 'frame') && x.decision !== 'allow')) {
    const blockedAt = new Set((r.reasons ?? []).filter((x) => x.startsWith('frame_blocked@')).map((x) => Number(x.slice('frame_blocked@'.length))));
    for (const l of r.labels ?? []) {
      const ev = l.evidence;
      if (ev?.type !== 'frame' || !ev.frameKey) continue;
      const decision = r.kind === 'frame' ? r.decision : blockedAt.has(ev.timestampMs) ? 'block' : 'review';
      const cur = byKey.get(ev.frameKey) ?? { index: ev.frameIndex, timestampMs: ev.timestampMs, decision, labels: [], key: ev.frameKey };
      cur.labels.push({ category: l.category, rawLabel: l.rawLabel, rawScore: l.rawScore, confidence: l.confidence });
      byKey.set(ev.frameKey, cur);
    }
  }
  const frames = [...byKey.values()].sort((a, b) => a.timestampMs - b.timestampMs);
  return Promise.all(frames.map(async ({ key, ...f }) => ({ ...f, url: await storage.presignGet(key, ttl).catch(() => null) })));
};

/** GET /admin/messages/:id (và /admin/reviews/:id): nội dung, mọi result, bằng chứng, link media tạm */
const getDetail = async (id) => {
  const msg = await Message.findById(mustId(id)).lean();
  if (!msg) throw new HttpError(404, 'Không tìm thấy tin nhắn', 'NOT_FOUND');
  const cfg = getModerationConfig();
  const ttl = cfg.limits.mediaUrlTtlSec;
  const users = await userMap([msg.senderId, ...(msg.moderation.history ?? []).map((h) => h.actorId).filter(Boolean)]);
  const results = msg.moderation.results ?? [];

  let media = null;
  if (msg.media) {
    const live = msg.media.key && !msg.media.purgedAt;
    const [url, thumbnailUrl] = live
      ? await Promise.all([storage.presignGet(msg.media.key, ttl), msg.media.thumbnailKey ? storage.presignGet(msg.media.thumbnailKey, ttl) : null])
      : [null, null];
    media = {
      mimeType: msg.media.mimeType,
      size: msg.media.size,
      width: msg.media.width ?? null,
      height: msg.media.height ?? null,
      durationSec: msg.media.durationSec ?? null,
      sha256: msg.media.sha256 ?? null,
      originalName: msg.media.originalName ?? null,
      purgedAt: msg.media.purgedAt ?? null,
      url,
      thumbnailUrl,
      urlExpiresAt: live ? new Date(Date.now() + ttl * 1000) : null,
    };
  }

  return {
    id: String(msg._id),
    type: msg.type,
    conversationId: String(msg.conversationId),
    sender: users.get(String(msg.senderId)) ?? { id: String(msg.senderId) },
    text: msg.text,
    createdAt: msg.createdAt,
    publishedAt: msg.publishedAt,
    media,
    frames: msg.type === 'video' ? await flaggedFrames(results, ttl) : [],
    highlights: msg.type === 'text' ? highlightsOf(results) : [],
    moderation: {
      status: msg.moderation.status,
      attempt: msg.moderation.attempt,
      final: msg.moderation.final,
      error: msg.moderation.error,
      claim: activeClaim(msg),
      recheck: msg.moderation.recheck ?? null,
      postcheck: msg.moderation.postcheck ?? null,
      thresholdsVersion: cfg.versions.thresholds,
      results: results.map((r) => annotateResult(r, cfg)),
      history: (msg.moderation.history ?? []).map((h) => ({ ...h, actor: h.actorId ? users.get(String(h.actorId)) ?? null : null })),
    },
    ...summarize(msg),
  };
};

// ---------- nhận xử lý ----------

/** POST /admin/reviews/:id/claim — khoá 5 phút; chính mình claim lại thì gia hạn */
const claimReview = async (ctx, adminId, id) => {
  const _id = mustId(id);
  const me = toObjectId(adminId);
  const now = new Date();
  const claim = { by: me, name: await adminName(adminId), until: new Date(now.getTime() + CLAIM_MS) };
  const msg = await Message.findOneAndUpdate(
    {
      _id,
      'moderation.status': 'review',
      $or: [{ 'moderation.claim': null }, { 'moderation.claim.until': { $lte: now } }, { 'moderation.claim.by': me }],
    },
    { $set: { 'moderation.claim': claim } },
    { returnDocument: 'after', lean: true, projection: { 'moderation.claim': 1 } }
  );
  if (!msg) {
    const cur = await Message.findById(_id).select('moderation.status moderation.claim').lean();
    if (!cur) throw new HttpError(404, 'Không tìm thấy tin nhắn', 'NOT_FOUND');
    if (cur.moderation.status !== 'review') throw new HttpError(409, 'Tin không còn trong hàng chờ', 'NOT_IN_REVIEW', { status: cur.moderation.status });
    throw new HttpError(409, `Tin đang được ${cur.moderation.claim.name} xử lý`, 'CLAIMED', { claim: activeClaim(cur) });
  }
  const out = activeClaim(msg);
  ctx.emitter.to(room.admins).emit('review_queue_changed', { claimed: [{ messageId: _id, ...out }] });
  return out;
};

/** DELETE /admin/reviews/:id/claim — trả lại (chỉ người đang giữ) */
const releaseClaim = async (ctx, adminId, id) => {
  const _id = mustId(id);
  const r = await Message.updateOne({ _id, 'moderation.claim.by': toObjectId(adminId) }, { $set: { 'moderation.claim': null } });
  if (r.modifiedCount) ctx.emitter.to(room.admins).emit('review_queue_changed', { released: [_id] });
  return { released: r.modifiedCount > 0 };
};

// ---------- quyết định + nạp ngược ----------

/** Rule nạp ngược từ một tin text: kiểm tra trước khi quyết định, để rule sai không làm quyết định nửa vời */
const prepareFeedbackRule = (rule, msgType, cfg) => {
  if (!rule) return null;
  if (msgType !== 'text') throw new HttpError(400, 'Chỉ tin text mới nạp được cụm từ vào danh sách', 'VALIDATION');
  if (typeof rule !== 'object' || typeof rule.phrase !== 'string' || !rule.phrase.trim() || rule.phrase.length > 200) {
    throw new HttpError(400, 'feedback.rule.phrase phải là chuỗi 1–200 ký tự', 'VALIDATION');
  }
  if (!['block', 'watch', 'exception'].includes(rule.list)) throw new HttpError(400, 'feedback.rule.list phải là block | watch | exception', 'VALIDATION');
  if (rule.list !== 'exception' && !cfg.policyOf(rule.category)) throw new HttpError(400, 'feedback.rule.category không có trong categories.json', 'VALIDATION');
  try {
    ruleService.prepareRule({ phrase: rule.phrase, list: rule.list, category: rule.category ?? null });
  } catch (error) {
    throw new HttpError(400, error.message, 'VALIDATION');
  }
  return { phrase: rule.phrase.trim(), list: rule.list, category: rule.list === 'exception' ? null : rule.category, matchUnaccented: Boolean(rule.matchUnaccented) };
};

const addFeedbackRule = async (rule, adminId, messageId) => {
  if (!rule) return null;
  const created = await ruleService.upsertRules([{ ...rule, createdBy: toObjectId(adminId), note: `nạp ngược từ tin ${messageId}` }], { source: 'admin' });
  return { ...rule, created: created > 0 };
};

/**
 * POST /admin/reviews/:id/decision
 * body: { decision: 'approve' | 'block', category?, note?, feedback?: { hash?: boolean, rule?: { phrase, list, category?, matchUnaccented? } } }
 *   hash (mặc định true, chỉ ảnh / video): ghi SHA-256 vào danh sách đã duyệt / đã chặn, lần gửi lại quyết định ngay ở tầng 1
 *   rule (chỉ text): thêm cụm từ vào blocklist / watchlist / ngoại lệ, worker nạp lại trong ≤ 10 giây
 */
const decideReview = async (ctx, adminId, id, body = {}) => {
  const _id = mustId(id);
  const cfg = getModerationConfig();
  const { decision, category = null, feedback = {} } = body;
  if (!['approve', 'block'].includes(decision)) throw new HttpError(400, 'decision phải là approve | block', 'VALIDATION');
  const policy = category ? cfg.policyOf(category) : null;
  if (decision === 'block' && (!policy || policy === 'record')) {
    throw new HttpError(400, 'Chặn tin phải chọn danh mục (khác danh mục "chỉ ghi lại")', 'VALIDATION');
  }
  const note = optionalNote(body.note);
  if (feedback !== null && typeof feedback !== 'object') throw new HttpError(400, 'feedback không hợp lệ', 'VALIDATION');

  const msg = await Message.findById(_id).select('type text media moderation.status moderation.attempt moderation.claim').lean();
  if (!msg) throw new HttpError(404, 'Không tìm thấy tin nhắn', 'NOT_FOUND');
  if (msg.moderation.status !== 'review') throw new HttpError(409, 'Tin đã được quyết định', 'ALREADY_DECIDED', { status: msg.moderation.status });
  const claim = activeClaim(msg);
  if (claim && !sameId(claim.by, adminId)) throw new HttpError(409, `Tin đang được ${claim.name} xử lý`, 'CLAIMED', { claim });
  const rule = prepareFeedbackRule(feedback?.rule, msg.type, cfg);
  const recordHash = feedback?.hash !== false;

  const approve = decision === 'approve';
  const result = createResult({
    kind: msg.type,
    decision: approve ? 'allow' : 'block',
    reasons: [approve ? 'admin_approved' : 'admin_blocked'],
    tier: 3,
    provider: 'admin',
    attempt: msg.moderation.attempt,
    labels: approve ? [] : [{ category, rawLabel: 'admin', parentLabel: null, confidence: 1, rawScore: 1, scale: 'match', evidence: null }],
    thresholdsVersion: cfg.versions.thresholds,
    actor: { adminId: String(adminId), note },
  });

  const done = approve
    ? await publishMessage(ctx, _id, { decidedBy: 'admin', tier: 3, results: [result], reviewerId: adminId, note, fromStatuses: ['review'], recordHash })
    : await finalizeHidden(ctx, _id, 'blocked', {
        fromStatuses: ['review'],
        results: [result],
        by: 'admin',
        note,
        recordHash,
        final: { tier: 3, category, decidedBy: 'admin', reviewerId: adminId },
      });
  if (!done) {
    const cur = await Message.findById(_id).select('moderation.status').lean();
    throw new HttpError(409, 'Tin đã được quyết định', 'ALREADY_DECIDED', { status: cur?.moderation.status ?? null });
  }

  return {
    id: _id,
    status: done.moderation.status,
    final: done.moderation.final,
    feedback: {
      hash: msg.type !== 'text' && recordHash && msg.media?.sha256 ? { sha256: msg.media.sha256, verdict: approve ? 'approved' : 'blocked' } : null,
      rule: await addFeedbackRule(rule, adminId, _id),
    },
  };
};

/**
 * POST /admin/reviews/rerun — "Chạy lại tự động" (Q13): đẩy ngay job recheck với force (bỏ qua khoảng chờ và
 * giới hạn lượt) cho các tin review vì provider lỗi / dự phòng. Breaker chính đang mở thì báo luôn.
 */
const rerun = async (ctx) => {
  const breakerOpen = [];
  for (const kind of ['text', 'image']) {
    if (await primaryBreakerOpen(ctx.redis, kind)) breakerOpen.push(kind); // eslint-disable-line no-await-in-loop
  }
  const job = await ctx.queues.get(QUEUE_NAMES.maintenance).add('recheck', { force: true }, { jobId: `recheck-manual-${Date.now()}`, attempts: 1 });
  return { queued: true, jobId: job.id, breakerOpen };
};

// ---------- hậu kiểm ----------

/** GET /admin/postchecks?status=flagged&resolved=false — tin dự phòng đã cho qua, OpenAI quét lại */
const listPostchecks = async ({ status = 'flagged', resolved, limit, cursor } = {}) => {
  if (!['pending', 'clean', 'flagged'].includes(status)) throw new HttpError(400, 'status không hợp lệ', 'VALIDATION');
  const filter = { type: 'text', 'moderation.postcheck.status': status };
  if (resolved === 'true') filter['moderation.postcheck.resolvedAt'] = { $ne: null };
  if (resolved === 'false') filter['moderation.postcheck.resolvedAt'] = null;
  const n = parseLimit(limit);
  const after = afterCursor('publishedAt', decodeCursor(cursor), -1);
  const docs = await Message.find({ ...filter, ...after })
    .select('conversationId senderId text createdAt publishedAt moderation.postcheck')
    .sort({ publishedAt: -1, _id: -1 })
    .limit(n + 1)
    .lean();
  const page = docs.slice(0, n);
  const users = await userMap(page.map((d) => d.senderId));
  return {
    items: page.map((d) => ({
      id: String(d._id),
      conversationId: String(d.conversationId),
      sender: users.get(String(d.senderId)) ?? { id: String(d.senderId) },
      text: d.text,
      publishedAt: d.publishedAt,
      postcheck: d.moderation.postcheck,
    })),
    total: await Message.countDocuments(filter),
    nextCursor: docs.length > n ? encodeCursor(page[n - 1].publishedAt, page[n - 1]._id) : null,
  };
};

/** POST /admin/postchecks/:id/resolve { note?, rule? } — đánh dấu đã xử lý; tuỳ chọn thêm mẫu câu vào danh sách */
const resolvePostcheck = async (ctx, adminId, id, body = {}) => {
  const _id = mustId(id);
  const note = optionalNote(body.note);
  const rule = prepareFeedbackRule(body.rule, 'text', getModerationConfig());
  const msg = await Message.findOneAndUpdate(
    { _id, 'moderation.postcheck.status': 'flagged', 'moderation.postcheck.resolvedAt': null },
    { $set: { 'moderation.postcheck.resolvedAt': new Date(), 'moderation.postcheck.resolvedBy': toObjectId(adminId), 'moderation.postcheck.note': note } },
    { returnDocument: 'after', lean: true, projection: { 'moderation.postcheck': 1 } }
  );
  if (!msg) {
    const cur = await Message.findById(_id).select('moderation.postcheck').lean();
    if (!cur) throw new HttpError(404, 'Không tìm thấy tin nhắn', 'NOT_FOUND');
    throw new HttpError(409, 'Tin không ở trạng thái hậu kiểm "flagged" chưa xử lý', 'NOT_FLAGGED', { postcheck: cur.moderation.postcheck ?? null });
  }
  return { id: _id, postcheck: msg.moderation.postcheck, rule: await addFeedbackRule(rule, adminId, _id) };
};

module.exports = {
  listReviews,
  listMessages,
  getDetail,
  claimReview,
  releaseClaim,
  decideReview,
  rerun,
  listPostchecks,
  resolvePostcheck,
  CLAIM_MS,
};
