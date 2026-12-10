// Queue maintenance (DESIGN 8.5, 13.1, 15). Job lặp do worker chạy queue này tự đăng ký (upsertJobScheduler).
//   sweep            mỗi phút: tin kẹt 'pending' + publish dở dang (fan-out)
//   cleanup-uploads  mỗi giờ: phiếu upload không được gắn vào tin sau 24 giờ → xoá file
//   cleanup-media    mỗi giờ: media bị chặn quá 30 ngày → xoá file (giữ bản ghi)
//   recheck          mỗi phút: tin review vì dự phòng / mọi provider lỗi → chạy lại bằng provider chính (9.4.4)
//   postcheck        mỗi phút: tin text dự phòng đã cho qua → hậu kiểm bằng provider chính (9.4.4)
const env = require('../../config/env');
const Message = require('../../models/Message');
const Upload = require('../../models/Upload');
const storage = require('../../services/storageService');
const { finalizeHidden, fanoutPublished } = require('../../services/messageService');
const { QUEUE_NAMES, moderationJobId } = require('../../services/queueService');
const { createResult } = require('../../moderation/result');
const logger = require('../../utils/logger');
const { recheck, postcheck } = require('./recheck');

const MAX_REQUEUES = 3;
const ALIVE = ['waiting', 'active', 'delayed', 'prioritized', 'waiting-children'];

/** Job của lượt chạy hiện tại còn sống? Có 10.000 video thì chờ lâu là bình thường, không đụng vào. */
const pipelineAlive = async (ctx, m) => {
  const attempt = m.moderation.attempt;
  const state = await ctx.queues.get(QUEUE_NAMES[m.type]).getJobState(moderationJobId(m.type, m._id, attempt));
  if (ALIVE.includes(state)) return true;
  if (m.type === 'video') {
    const decide = await ctx.queues.get(QUEUE_NAMES.videoDecide).getJobState(`video-decide-${m._id}-${attempt}`);
    if (ALIVE.includes(decide)) return true;
  }
  return false;
};

/**
 * Tin 'pending' lâu hơn STUCK_AFTER mà job không còn (enqueue lỗi, Redis mất dữ liệu, job hỏng hết lượt):
 * đẩy lại thành một lượt chạy MỚI (attempt + 1) để có jobId mới (job cũ có thể còn trong tập
 * completed / failed, add trùng jobId bị bỏ qua). Quá MAX_REQUEUES lần → review 'stuck' (fail-closed).
 * Sau đó chạy lại phần fan-out của các tin đã duyệt nhưng publish dở dang.
 */
const sweep = async (ctx, { now = Date.now(), stuckAfterMs = env.STUCK_AFTER_MS, fanoutAfterMs = 30000 } = {}) => {
  const stats = { stuck: 0, requeued: 0, reviewed: 0, refanned: 0 };
  const stuck = await Message.find({
    'moderation.status': 'pending',
    'moderation.pendingAt': { $lt: new Date(now - stuckAfterMs) },
  })
    .select('type conversationId senderId moderation.attempt moderation.requeues')
    .sort({ createdAt: 1 })
    .limit(500)
    .lean();

  for (const m of stuck) {
    if (await pipelineAlive(ctx, m)) continue; // eslint-disable-line no-await-in-loop
    stats.stuck += 1;
    const attempt = m.moderation.attempt;
    if ((m.moderation.requeues ?? 0) >= MAX_REQUEUES) {
      const result = createResult({ kind: m.type, decision: 'review', reasons: ['stuck'], tier: 2, provider: 'system', attempt });
      if (await finalizeHidden(ctx, m._id, 'review', { results: [result], attempt, note: 'stuck' })) stats.reviewed += 1; // eslint-disable-line no-await-in-loop
      continue;
    }
    const next = await Message.findOneAndUpdate( // eslint-disable-line no-await-in-loop
      { _id: m._id, 'moderation.status': 'pending', 'moderation.attempt': attempt },
      {
        $inc: { 'moderation.attempt': 1, 'moderation.requeues': 1 },
        $set: { 'moderation.pendingAt': new Date() },
        $push: { 'moderation.history': { status: 'pending', at: new Date(), by: 'system', actorId: null, note: 'requeue' } },
      },
      { returnDocument: 'after', lean: true }
    );
    if (!next) continue;
    await ctx.queues.enqueueModeration(next.type, next._id, next.moderation.attempt); // eslint-disable-line no-await-in-loop
    stats.requeued += 1;
    logger.warn({ messageId: String(m._id), attempt: next.moderation.attempt }, 'Sweeper: đẩy lại tin kẹt pending');
  }

  const unfinished = await Message.find({ fanoutPending: true, publishedAt: { $lt: new Date(now - fanoutAfterMs) } })
    .limit(200)
    .lean();
  for (const msg of unfinished) {
    await fanoutPublished(ctx, msg); // eslint-disable-line no-await-in-loop
    stats.refanned += 1;
    logger.warn({ messageId: String(msg._id) }, 'Sweeper: chạy lại fan-out của tin publish dở dang');
  }
  return stats;
};

const cleanupUploads = async (ctx, { now = Date.now() } = {}) => {
  const cutoff = new Date(now - ctx.cfg.limits.retention.unattachedUploadHours * 3600 * 1000);
  const stale = await Upload.find({ status: 'presigned', createdAt: { $lt: cutoff } }).select('key').limit(500).lean();
  await storage.deleteObjects(stale.map((u) => u.key));
  await Upload.deleteMany({ _id: { $in: stale.map((u) => u._id) }, status: 'presigned' });
  return { removed: stale.length };
};

const cleanupMedia = async (ctx, { now = Date.now() } = {}) => {
  const cutoff = new Date(now - ctx.cfg.limits.retention.blockedMediaDays * 24 * 3600 * 1000);
  const old = await Message.find({
    'moderation.status': 'blocked',
    type: { $in: ['image', 'video'] },
    'moderation.final.decidedAt': { $lt: cutoff },
    'media.key': { $exists: true },
    'media.purgedAt': { $exists: false },
  })
    .select('media')
    .limit(200)
    .lean();
  for (const m of old) {
    await storage.deleteObjects([m.media.key, m.media.thumbnailKey]); // eslint-disable-line no-await-in-loop
    await storage.deletePrefix(`frames/${m._id}/`); // eslint-disable-line no-await-in-loop
    await Message.updateOne({ _id: m._id }, { $set: { 'media.purgedAt': new Date() } }); // eslint-disable-line no-await-in-loop
  }
  return { purged: old.length };
};

const HANDLERS = { sweep, 'cleanup-uploads': cleanupUploads, 'cleanup-media': cleanupMedia, recheck, postcheck };

/** Job lặp: worker nào chạy queue maintenance thì đăng ký (upsert nên nhiều worker cùng đăng ký không sao). */
const SCHEDULES = [
  { id: 'sweep', every: () => env.SWEEP_EVERY_MS },
  { id: 'cleanup-uploads', every: () => 3600 * 1000 },
  { id: 'cleanup-media', every: () => 3600 * 1000 },
  { id: 'recheck', every: () => env.RECHECK_EVERY_MS },
  { id: 'postcheck', every: () => env.RECHECK_EVERY_MS },
];

const processor = async (ctx, job) => {
  const handler = HANDLERS[job.name];
  if (!handler) throw new Error(`maintenance: job "${job.name}" lạ`);
  // Job lặp không có data; job đẩy tay (vd admin bấm "Chạy lại", Q13) mang tuỳ chọn trong data
  return handler(ctx, { ...(job.data ?? {}) });
};

module.exports = processor;
module.exports.sweep = sweep;
module.exports.cleanupUploads = cleanupUploads;
module.exports.cleanupMedia = cleanupMedia;
module.exports.SCHEDULES = SCHEDULES;
