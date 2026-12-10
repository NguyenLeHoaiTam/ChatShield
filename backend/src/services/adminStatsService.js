// GET /admin/stats (DESIGN 7.1, 16): số tin theo trạng thái / tầng / provider, độ trễ, tỉ lệ fallback, cache,
// hàng chờ, hậu kiểm, độ dài queue, trạng thái breaker. Tính trên cửa sổ `hours` gần nhất (mặc định 24 giờ).
const Message = require('../models/Message');
const ProviderCall = require('../models/ProviderCall');
const { QUEUE_NAMES } = require('./queueService');
const { HttpError } = require('../utils/httpError');

const countBy = (rows) => Object.fromEntries(rows.map((r) => [r._id ?? 'null', r.n]));
const ratio = (a, b) => (b ? a / b : null);

/** Trạng thái breaker mọi worker ghi lên Redis: breaker:<kind>:<role>:<workerId> → { state, … } */
const breakerStates = async (redis) => {
  const out = [];
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', 'breaker:*', 'COUNT', 200); // eslint-disable-line no-await-in-loop
    cursor = next;
    if (keys.length) {
      const values = await redis.mget(keys); // eslint-disable-line no-await-in-loop
      keys.forEach((key, i) => {
        const [, kind, role, ...worker] = key.split(':');
        let v = null;
        try {
          v = JSON.parse(values[i]);
        } catch {
          v = null;
        }
        if (v) out.push({ kind, role, workerId: worker.join(':'), ...v });
      });
    }
  } while (cursor !== '0');
  return out.sort((a, b) => `${a.kind}${a.role}`.localeCompare(`${b.kind}${b.role}`));
};

const queueCounts = async (queues) => {
  const entries = await Promise.all(
    Object.values(QUEUE_NAMES).map(async (name) => {
      try {
        return [name, await queues.get(name).getJobCounts('waiting', 'active', 'delayed', 'failed', 'prioritized', 'waiting-children')];
      } catch (error) {
        return [name, { error: error.message }];
      }
    })
  );
  return Object.fromEntries(entries);
};

const providerStats = async (since) => {
  const rows = await ProviderCall.aggregate([
    { $match: { at: { $gte: since } } },
    {
      $group: {
        _id: { provider: '$provider', kind: '$kind', isFallback: '$isFallback' },
        calls: { $sum: 1 },
        ok: { $sum: { $cond: ['$ok', 1, 0] } },
        units: { $sum: '$units' },
        latency: { $percentile: { input: '$latencyMs', p: [0.5, 0.95], method: 'approximate' } },
        errors: { $push: '$errorCode' },
      },
    },
    { $sort: { '_id.kind': 1, '_id.isFallback': 1, '_id.provider': 1 } },
  ]);
  const items = rows.map((r) => {
    const errors = {};
    for (const e of r.errors) if (e) errors[e] = (errors[e] ?? 0) + 1;
    return {
      provider: r._id.provider,
      kind: r._id.kind,
      isFallback: Boolean(r._id.isFallback),
      calls: r.calls,
      ok: r.ok,
      errorRate: ratio(r.calls - r.ok, r.calls),
      errors,
      units: r.units,
      p50Ms: r.latency?.[0] ?? null,
      p95Ms: r.latency?.[1] ?? null,
    };
  });
  // Tỉ lệ fallback = số lần gọi thành công bằng dự phòng / số lần có kết quả, theo loại
  const fallbackRate = {};
  for (const kind of [...new Set(items.map((i) => i.kind))]) {
    const ok = items.filter((i) => i.kind === kind).reduce((s, i) => s + i.ok, 0);
    const fb = items.filter((i) => i.kind === kind && i.isFallback).reduce((s, i) => s + i.ok, 0);
    fallbackRate[kind] = ratio(fb, ok);
  }
  return { items, fallbackRate };
};

/**
 * @param {object} ctx   { redis, queues }
 * @param {{ hours?: string }} query
 */
const getStats = async (ctx, { hours = '24' } = {}) => {
  const h = Number(hours);
  if (!Number.isFinite(h) || h <= 0 || h > 24 * 90) throw new HttpError(400, 'hours phải trong (0, 2160]', 'VALIDATION');
  const now = new Date();
  const since = new Date(now.getTime() - h * 3600 * 1000);
  const created = { createdAt: { $gte: since } };

  const [byStatus, byTypeStatus, finals, cacheHits, unmapped, reviewNow, oldestReview, adminDecisions, postcheck, providers, queues, breakers] =
    await Promise.all([
      Message.aggregate([{ $match: created }, { $group: { _id: '$moderation.status', n: { $sum: 1 } } }]),
      Message.aggregate([{ $match: created }, { $group: { _id: { type: '$type', status: '$moderation.status' }, n: { $sum: 1 } } }]),
      // Quyết định cuối trong cửa sổ: tầng nào quyết, ai quyết
      Message.aggregate([
        { $match: { 'moderation.final.decidedAt': { $gte: since } } },
        { $group: { _id: { tier: '$moderation.final.tier', by: '$moderation.final.decidedBy', decision: '$moderation.final.decision' }, n: { $sum: 1 } } },
      ]),
      Message.countDocuments({ ...created, 'moderation.results.reasons': 'cache_allow' }),
      Message.aggregate([
        { $match: { ...created, 'moderation.results.context.unmapped.0': { $exists: true } } },
        { $unwind: '$moderation.results' },
        { $unwind: '$moderation.results.context.unmapped' },
        { $group: { _id: { provider: '$moderation.results.provider', label: '$moderation.results.context.unmapped' }, n: { $sum: 1 } } },
        { $sort: { n: -1 } },
        { $limit: 20 },
      ]),
      Message.aggregate([{ $match: { 'moderation.status': 'review' } }, { $group: { _id: '$type', n: { $sum: 1 } } }]),
      Message.findOne({ 'moderation.status': 'review' }).sort({ createdAt: 1 }).select('createdAt').lean(),
      // Admin quyết định tin trong hàng chờ: tỉ lệ chặn theo lý do vào hàng chờ (đo độ chính xác của vùng review)
      Message.aggregate([
        { $match: { 'moderation.final.decidedBy': 'admin', 'moderation.final.decidedAt': { $gte: since } } },
        { $project: { decision: '$moderation.final.decision', reasons: '$moderation.results.reasons' } },
        { $unwind: '$reasons' },
        { $unwind: '$reasons' },
        { $match: { reasons: { $regex: '^(between_thresholds|above_high|fallback_unverified|all_providers_failed|frame_failed|stuck|blocklist_hit|watchlist_hit|composite)' } } },
        { $group: { _id: { reason: { $arrayElemAt: [{ $split: ['$reasons', ':'] }, 0] }, decision: '$decision', id: '$_id' } } },
        { $group: { _id: { reason: '$_id.reason', decision: '$_id.decision' }, n: { $sum: 1 } } },
      ]),
      Message.aggregate([
        { $match: { 'moderation.postcheck.status': { $in: ['pending', 'clean', 'flagged'] } } },
        { $group: { _id: { status: '$moderation.postcheck.status', resolved: { $ne: [{ $ifNull: ['$moderation.postcheck.resolvedAt', null] }, null] } }, n: { $sum: 1 } } },
      ]),
      providerStats(since),
      queueCounts(ctx.queues),
      breakerStates(ctx.redis),
    ]);

  const finalRows = finals.map((f) => ({ tier: f._id.tier, decidedBy: f._id.by, decision: f._id.decision, n: f.n }));
  const systemFinals = finalRows.filter((f) => f.decidedBy === 'system');
  const systemTotal = systemFinals.reduce((s, f) => s + f.n, 0);
  const tier1 = systemFinals.filter((f) => f.tier === 1).reduce((s, f) => s + f.n, 0);

  const byReason = {};
  for (const r of adminDecisions) {
    byReason[r._id.reason] ??= { allow: 0, block: 0 };
    byReason[r._id.reason][r._id.decision] = r.n;
  }
  const adminTotals = finalRows.filter((f) => f.decidedBy === 'admin');
  const adminAllow = adminTotals.filter((f) => f.decision === 'allow').reduce((s, f) => s + f.n, 0);
  const adminBlock = adminTotals.filter((f) => f.decision === 'block').reduce((s, f) => s + f.n, 0);

  const typeStatus = {};
  for (const r of byTypeStatus) {
    typeStatus[r._id.type] ??= {};
    typeStatus[r._id.type][r._id.status] = r.n;
  }

  return {
    window: { hours: h, since, until: now },
    messages: { byStatus: countBy(byStatus), byType: typeStatus },
    decisions: {
      final: finalRows,
      // Tin hệ thống tự quyết ở tầng 1 = không phải gọi API (tiết kiệm)
      tier1Share: ratio(tier1, systemTotal),
      cacheHits,
    },
    review: {
      waiting: countBy(reviewNow),
      oldestWaitingMs: oldestReview ? now.getTime() - new Date(oldestReview.createdAt).getTime() : null,
      admin: { allow: adminAllow, block: adminBlock, blockRate: ratio(adminBlock, adminAllow + adminBlock), byReason },
    },
    postcheck: postcheck.map((p) => ({ status: p._id.status, resolved: p._id.resolved, n: p.n })),
    providers,
    unmappedLabels: unmapped.map((u) => ({ provider: u._id.provider, label: u._id.label, n: u.n })),
    queues,
    breakers,
  };
};

module.exports = { getStats, breakerStates };
