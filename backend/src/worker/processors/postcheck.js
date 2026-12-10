// mod-text / postcheck: hậu kiểm một tin text đã được DỰ PHÒNG cho qua, bằng provider CHÍNH (DESIGN 9.4.4, Q1c).
//   vi phạm (≥ ngưỡng thấp) → postcheck 'flagged' + kết quả; báo room 'admins'. Tin KHÔNG bị gỡ (Q10).
//   sạch                    → postcheck 'clean'
//   provider chính lại lỗi   → giữ 'pending', lượt postcheck sau chạy tiếp
const Message = require('../../models/Message');
const { evaluateText } = require('../../moderation/tier1/textTier1');
const { callWithFallback, outputContext } = require('../../moderation/pipeline/tier2');
const { decide } = require('../../moderation/decision/decide');
const { createResult } = require('../../moderation/result');
const { room } = require('../../config/constants');

module.exports = async (ctx, job) => {
  const { messageId } = job.data;
  const msg = await Message.findById(messageId).select('text type senderId conversationId moderation.status moderation.attempt moderation.postcheck').lean();
  if (!msg || msg.type !== 'text' || msg.moderation.status !== 'approved' || msg.moderation.postcheck?.status !== 'pending') return { skipped: true };

  const { cfg } = ctx;
  const compiled = ctx.ruleStore.get();
  const text = msg.text ?? '';
  const t1 = evaluateText(text, compiled, cfg, { attempt: msg.moderation.attempt });
  const base = {
    kind: 'text',
    attempt: msg.moderation.attempt,
    contentHash: t1.result.contentHash,
    thresholdsVersion: cfg.versions.thresholds,
    rulesVersion: compiled.version,
  };

  let r;
  try {
    r = await callWithFallback(ctx.providers.text, 'moderateText', text, { base, primaryOnly: true, log: { messageId } });
  } catch (error) {
    const lastError = error.errorResults?.find((x) => x.error)?.error ?? { message: error.message };
    await Message.updateOne({ _id: messageId, 'moderation.postcheck.status': 'pending' }, { $set: { 'moderation.postcheck.lastError': lastError } });
    return { status: 'pending' };
  }

  // Tin đã giao nên không dùng luật dự phòng: chỉ hỏi "provider chính thấy gì" theo ngưỡng thường
  const d = decide({ labels: r.output.labels, provider: r.provider, kind: 'text', watchCategories: t1.watchCategories }, cfg);
  const flagged = d.decision !== 'allow';
  const result = createResult({
    ...base,
    decision: d.decision,
    reasons: [...(flagged ? ['postcheck_flag'] : []), ...d.reasons],
    tier: 2,
    provider: r.provider,
    modelVersion: r.output.modelVersion,
    labels: d.labels,
    latencyMs: r.latencyMs,
    context: { watchCategories: t1.watchCategories, ...outputContext(r.output) },
  });
  const updated = await Message.findOneAndUpdate(
    { _id: messageId, 'moderation.postcheck.status': 'pending' },
    { $set: { 'moderation.postcheck.status': flagged ? 'flagged' : 'clean', 'moderation.postcheck.checkedAt': new Date(), 'moderation.postcheck.result': result } },
    { returnDocument: 'after', lean: true, projection: { _id: 1 } }
  );
  if (updated && flagged) {
    ctx.emitter.to(room.admins).emit('postcheck_flagged', { messageId: String(messageId), category: d.category, decision: d.decision });
  }
  return { status: flagged ? 'flagged' : 'clean' };
};
