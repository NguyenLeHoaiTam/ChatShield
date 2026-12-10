// Tự kiểm tra lại khi provider chính hoạt động lại (DESIGN 9.4.4). Hai job lặp của queue maintenance:
//
//   recheck    tin 'review' vì fallback_unverified / all_providers_failed (text, ảnh) → đẩy lại job với
//              primaryOnly: CHỈ gọi provider chính. Kết luận rõ → duyệt / chặn; vẫn lưng chừng → ở lại hàng chờ.
//   postcheck  tin text đã được DỰ PHÒNG cho qua → đẩy job 'postcheck' vào mod-text: quét lại bằng provider
//              chính (không fallback). Vi phạm → postcheck 'flagged' + báo room admins. Tin KHÔNG bị gỡ (Q10).
//
// Chỉ chạy khi breaker của provider chính đang đóng ở MỌI worker (đọc trạng thái worker ghi lên Redis, 9.4.2).
// Việc gọi provider nằm ở worker-text / worker-image (nơi có provider), maintenance chỉ chọn tin và đẩy job.
const env = require('../../config/env');
const Message = require('../../models/Message');

const RECHECK_REASONS = ['fallback_unverified', 'all_providers_failed'];
const MAX_RECHECKS = 5;
const MAX_POSTCHECK_TRIES = 20;
// Đã đẩy job mà chưa có kết quả sau chừng này thì coi như job mất, đẩy lại
const REQUEUE_AFTER_MS = 5 * 60 * 1000;

/** Có worker nào báo breaker của provider chính đang mở / nửa mở không? */
const primaryBreakerOpen = async (redis, kind) => {
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `breaker:${kind}:primary:*`, 'COUNT', 100); // eslint-disable-line no-await-in-loop
    cursor = next;
    if (keys.length) {
      const values = await redis.mget(keys); // eslint-disable-line no-await-in-loop
      const open = values.some((v) => {
        try {
          return JSON.parse(v)?.state !== 'closed';
        } catch {
          return false;
        }
      });
      if (open) return true;
    }
  } while (cursor !== '0');
  return false;
};

const notRecently = (field, now) => ({
  $or: [{ [field]: { $exists: false } }, { [field]: null }, { [field]: { $lt: new Date(now - REQUEUE_AFTER_MS) } }],
});

/** Tin không có admin nào đang nhận xử lý (claim còn hạn), DESIGN 9.4.4 */
const notClaimed = (now) => ({ $or: [{ 'moderation.claim': null }, { 'moderation.claim.until': { $lte: new Date(now) } }] });

/**
 * @param {object} [opts]
 * @param {boolean} [opts.force]  admin bấm "Chạy lại" (Q13): bỏ qua khoảng chờ 5 phút và giới hạn số lượt
 */
const recheck = async (ctx, { now = Date.now(), batch = env.RECHECK_BATCH, force = false } = {}) => {
  const stats = { text: 0, image: 0, skipped: [] };
  for (const kind of ['text', 'image']) {
    if (await primaryBreakerOpen(ctx.redis, kind)) { // eslint-disable-line no-await-in-loop
      stats.skipped.push(kind);
      continue;
    }
    const candidates = await Message.find({ // eslint-disable-line no-await-in-loop
      type: kind,
      'moderation.status': 'review',
      'moderation.results.reasons': { $in: RECHECK_REASONS },
      'moderation.recheck.done': { $ne: true },
      ...(force ? {} : { 'moderation.recheck.count': { $not: { $gte: MAX_RECHECKS } } }),
      $and: [notClaimed(now), ...(force ? [] : [notRecently('moderation.recheck.at', now)])],
    })
      .select('type moderation.attempt')
      .sort({ createdAt: 1 })
      .limit(batch)
      .lean();

    for (const m of candidates) {
      // Lượt chạy mới (attempt + 1) để có jobId mới; tin vẫn ở 'review'
      const next = await Message.findOneAndUpdate( // eslint-disable-line no-await-in-loop
        { _id: m._id, 'moderation.status': 'review', 'moderation.attempt': m.moderation.attempt },
        [
          {
            $set: {
              'moderation.attempt': { $add: ['$moderation.attempt', 1] },
              'moderation.recheck': {
                $mergeObjects: [
                  { $ifNull: ['$moderation.recheck', {}] },
                  { at: '$$NOW', count: { $add: [{ $ifNull: ['$moderation.recheck.count', 0] }, 1] } },
                ],
              },
            },
          },
        ],
        { returnDocument: 'after', updatePipeline: true, lean: true, projection: { type: 1, 'moderation.attempt': 1 } }
      );
      if (!next) continue;
      await ctx.queues.enqueueModeration(kind, next._id, next.moderation.attempt, { primaryOnly: true }); // eslint-disable-line no-await-in-loop
      stats[kind] += 1;
    }
  }
  return stats;
};

const postcheckJobId = (messageId, tries) => `postcheck-${messageId}-${tries}`;

const postcheck = async (ctx, { now = Date.now(), batch = env.RECHECK_BATCH } = {}) => {
  if (!env.POSTCHECK_ENABLED) return { queued: 0, disabled: true };
  if (await primaryBreakerOpen(ctx.redis, 'text')) return { queued: 0, skipped: true };
  const candidates = await Message.find({
    type: 'text',
    'moderation.status': 'approved',
    'moderation.postcheck.status': 'pending',
    'moderation.postcheck.tries': { $not: { $gte: MAX_POSTCHECK_TRIES } },
    ...notRecently('moderation.postcheck.queuedAt', now),
  })
    .select('_id')
    .sort({ publishedAt: 1 })
    .limit(batch)
    .lean();

  let queued = 0;
  for (const m of candidates) {
    const next = await Message.findOneAndUpdate( // eslint-disable-line no-await-in-loop
      { _id: m._id, 'moderation.postcheck.status': 'pending' },
      { $set: { 'moderation.postcheck.queuedAt': new Date(now) }, $inc: { 'moderation.postcheck.tries': 1 } },
      { returnDocument: 'after', lean: true, projection: { 'moderation.postcheck': 1 } }
    );
    if (!next) continue;
    await ctx.queues // eslint-disable-line no-await-in-loop
      .get('mod-text')
      .add('postcheck', { messageId: String(m._id) }, { jobId: postcheckJobId(m._id, next.moderation.postcheck.tries), attempts: 1 });
    queued += 1;
  }
  return { queued };
};

module.exports = { recheck, postcheck, primaryBreakerOpen, RECHECK_REASONS, MAX_RECHECKS };
