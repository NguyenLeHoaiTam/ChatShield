// mod-frame / frame: mỗi khung như một ảnh, chạy song song trên mọi worker-frame (DESIGN 9.4.3).
//   1. video:stop:<id>:<attempt> đã có → bỏ qua, KHÔNG gọi API (dừng sớm)
//   2. callWithFallback('image') → decide() (ngưỡng của ảnh)
//   3. block → đặt cờ dừng + finalizeHidden(blocked) NGAY, không chờ các khung còn lại
//   4. cứ ~5 giây phát lại media_sending { active: true } để dòng "đang gửi video…" không hết hạn
//   5. trả tóm tắt (chỉ nhãn gây ra review / block) cho video-decide
const Message = require('../../models/Message');
const storage = require('../../services/storageService');
const { finalizeHidden, emitMediaSending } = require('../../services/messageService');
const { callWithFallback, outputContext } = require('../../moderation/pipeline/tier2');
const { decide } = require('../../moderation/decision/decide');
const { createResult } = require('../../moderation/result');
const { AllProvidersFailedError, InvalidMediaError } = require('../../moderation/providers/errors');
const { isLastAttempt } = require('./common');

const stopKey = (messageId, attempt) => `video:stop:${messageId}:${attempt}`;

module.exports = async (ctx, job) => {
  const { messageId, attempt, index, tMs, frameKey } = job.data;
  const summary = { index, tMs, frameKey };

  if (await ctx.redis.exists(stopKey(messageId, attempt))) return { ...summary, skipped: true };
  const msg = await Message.findById(messageId)
    .select('type conversationId senderId media.originalName media.sha256 moderation.status moderation.attempt')
    .lean();
  if (!msg || msg.moderation.status !== 'pending' || msg.moderation.attempt !== attempt) return { ...summary, skipped: true };

  const { cfg } = ctx;
  if (await ctx.redis.set(`media_sending:${messageId}`, '1', 'PX', cfg.limits.mediaSending.refreshMs, 'NX')) {
    emitMediaSending(ctx, msg, true);
  }

  const base = { kind: 'frame', attempt, contentHash: msg.media?.sha256 ?? null, thresholdsVersion: cfg.versions.thresholds };
  const buffer = await storage.getObjectBuffer(frameKey);
  let r;
  try {
    r = await callWithFallback(ctx.providers.image, 'moderateImage', buffer, {
      base,
      hints: { name: msg.media?.originalName, tMs },
      log: { messageId, frameIndex: index },
      onRateLimited: ctx.onRateLimited,
    });
  } catch (error) {
    const errors = (error.errorResults ?? error.results ?? []).map((x) => x.error).filter(Boolean);
    // Khung không kiểm tra được ≠ khung an toàn: video-decide sẽ đưa cả video vào review [I2]
    if (error instanceof InvalidMediaError) return { ...summary, failed: true, reasons: ['frame_failed', 'invalid_input'], errors };
    if (error instanceof AllProvidersFailedError && isLastAttempt(job)) {
      return { ...summary, failed: true, reasons: ['frame_failed', 'all_providers_failed'], errors };
    }
    throw error;
  }

  const d = decide({ labels: r.output.labels, provider: r.provider, kind: 'frame', isFallback: r.isFallback }, cfg);
  const flaggedCats = new Set(d.verdicts.map((v) => v.category));
  const labels = d.labels
    .filter((l) => flaggedCats.has(l.category))
    .map((l) => ({ ...l, evidence: { type: 'frame', frameIndex: index, timestampMs: tMs, frameKey } }));
  const top = d.verdicts.filter((v) => v.decision === d.decision).sort((a, b) => b.confidence - a.confidence)[0];

  if (d.decision === 'block') {
    await ctx.redis.set(stopKey(messageId, attempt), '1', 'EX', 3600);
    const result = createResult({
      ...base,
      decision: 'block',
      reasons: [`frame_blocked@${tMs}`, ...(r.isFallback ? ['fallback_used'] : []), ...d.reasons],
      tier: 2,
      provider: r.provider,
      isFallback: r.isFallback,
      modelVersion: r.output.modelVersion,
      labels,
      latencyMs: r.latencyMs,
      context: outputContext(r.output),
    });
    await finalizeHidden(ctx, messageId, 'blocked', { results: [...r.errorResults, result], attempt, final: { tier: 2, category: d.category } });
  }

  return {
    ...summary,
    decision: d.decision,
    reasons: d.reasons,
    category: d.category,
    confidence: top?.confidence ?? 0,
    provider: r.provider,
    isFallback: r.isFallback,
    modelVersion: r.output.modelVersion,
    labels,
    errors: r.errorResults.map((x) => x.error),
  };
};

module.exports.stopKey = stopKey;
