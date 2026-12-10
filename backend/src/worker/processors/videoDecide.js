// mod-video-decide / video-decide: chạy khi mọi khung xong / bị bỏ qua / lỗi đã bỏ qua (DESIGN 9.4.3).
//   1. job.getChildrenValues() + job.getIgnoredChildrenFailures()
//   2. aggregateVideo: block > review (khung review / lỗi / chưa kiểm) > allow, + luật tổ hợp toàn video
//   3. ghi ModerationResult tổng (stats) → publishMessage / finalizeHidden
//   4. xoá khung không bị gắn cờ khỏi S3; giữ khung bị gắn cờ làm bằng chứng cho admin
const storage = require('../../services/storageService');
const { publishMessage, finalizeHidden, appendResults } = require('../../services/messageService');
const { aggregateVideo } = require('../../moderation/decision/aggregateVideo');
const { createResult } = require('../../moderation/result');
const { frameKeyPrefix } = require('./videoPrepare');
const logger = require('../../utils/logger');

module.exports = async (ctx, job) => {
  const { messageId, attempt, startedAt, stats, contentHash } = job.data;
  const { cfg } = ctx;
  const frames = Object.values(await job.getChildrenValues());
  const failures = Object.values(await job.getIgnoredChildrenFailures());
  const agg = aggregateVideo({ frames, failures, stats }, cfg);

  const result = createResult({
    kind: 'video',
    decision: agg.decision,
    reasons: agg.reasons,
    tier: 2,
    provider: agg.provider ?? 'system',
    isFallback: agg.isFallback,
    labels: agg.labels,
    latencyMs: Date.now() - startedAt,
    contentHash,
    thresholdsVersion: cfg.versions.thresholds,
    attempt,
    stats: agg.stats,
  });

  let done;
  if (agg.decision === 'allow') {
    done = await publishMessage(ctx, messageId, { tier: 2, results: [result], attempt, fromStatuses: ['pending'] });
  } else if (agg.decision === 'review') {
    done = await finalizeHidden(ctx, messageId, 'review', { results: [result], attempt });
  } else {
    done = await finalizeHidden(ctx, messageId, 'blocked', { results: [result], attempt, final: { tier: 2, category: agg.category } });
  }
  // Đã bị chặn sớm ở một khung (hoặc đã có quyết định khác): vẫn ghi kết quả tổng để giải thích được [I4]
  if (!done) await appendResults(messageId, [result]);

  try {
    const keep = new Set(agg.flaggedFrameKeys);
    const keys = await storage.listKeys(frameKeyPrefix(messageId, attempt));
    await storage.deleteObjects(keys.filter((k) => !keep.has(k)));
  } catch (error) {
    logger.warn({ messageId, err: error.message }, 'Không dọn được khung hình');
  }
  return { decision: agg.decision, stats: agg.stats };
};
