// Phần chung của processor kiểm duyệt: đọc tin, bỏ qua job cũ, đổi "kết cục" thành publish / finalize.
const Message = require('../../models/Message');
const { publishMessage, finalizeHidden } = require('../../services/messageService');
const { AllProvidersFailedError } = require('../../moderation/providers/errors');

/** Tin ở đúng trạng thái + ĐÚNG lượt chạy này? Không thì job đã cũ (admin xử lý trước, người gửi thử lại…). */
const loadAt = async (messageId, attempt, status, select = null) => {
  const q = Message.findById(messageId);
  if (select) q.select(`${select} moderation.status moderation.attempt`);
  const msg = await q.lean();
  return msg && msg.moderation.status === status && msg.moderation.attempt === attempt ? msg : null;
};

const loadPending = (messageId, attempt, select = null) => loadAt(messageId, attempt, 'pending', select);

/**
 * Lần chạy CUỐI của job? Quyết định "hết lượt → review" nằm TRONG processor chứ không ở event 'failed':
 * event chỉ chạy nếu process còn sống (DESIGN 9.4.2).
 */
const isLastAttempt = (job) => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

/** Ghi lại các lần gọi provider lỗi của một lần thử (job sẽ được BullMQ chạy lại) [I4] */
const appendPendingResults = (messageId, attempt, results) =>
  results.length
    ? Message.updateOne(
        { _id: messageId, 'moderation.status': 'pending', 'moderation.attempt': attempt },
        { $push: { 'moderation.results': { $each: results } } }
      )
    : null;

/** Kết cục → chuyển trạng thái (update có điều kiện theo status + attempt [I5]) */
const applyOutcome = async (ctx, messageId, attempt, outcome) => {
  if (outcome.media) {
    await Message.updateOne(
      { _id: messageId, 'moderation.status': 'pending', 'moderation.attempt': attempt },
      { $set: Object.fromEntries(Object.entries(outcome.media).map(([k, v]) => [`media.${k}`, v])) }
    );
  }
  const { results = [] } = outcome;
  switch (outcome.status) {
    case 'approved':
      return publishMessage(ctx, messageId, { tier: outcome.tier, results, attempt, postcheck: outcome.postcheck, fromStatuses: ['pending'] });
    case 'blocked':
      return finalizeHidden(ctx, messageId, 'blocked', { results, attempt, final: { tier: outcome.tier, category: outcome.category } });
    case 'review':
      return finalizeHidden(ctx, messageId, 'review', { results, attempt, note: outcome.note ?? null });
    case 'error':
      return finalizeHidden(ctx, messageId, 'error', { results, attempt, error: outcome.error });
    default:
      throw new Error(`Kết cục không hợp lệ: ${outcome.status}`);
  }
};

const isAllFailed = (r) => r.provider === 'system' && r.reasons.includes('all_providers_failed');

/**
 * Kết cục của lượt RECHECK (9.4.4): tin đang 'review' được chạy lại chỉ bằng provider chính.
 *   provider chính kết luận rõ (allow / block) → publishMessage / finalizeHidden từ 'review'
 *   vẫn lưng chừng                           → GIỮ 'review', ghi thêm kết quả, không recheck nữa
 *   provider chính lại lỗi                   → GIỮ 'review', lượt recheck sau thử tiếp
 * Tin vẫn ở 'review' suốt lượt chạy (không quay về 'pending'): người gửi không thấy trạng thái nhảy qua lại,
 * admin vẫn thấy tin trong hàng chờ, và admin bấm trước thì update có điều kiện của recheck tự thua [I5].
 */
const applyRecheckOutcome = async (ctx, messageId, attempt, outcome) => {
  const failed = outcome.results.some(isAllFailed);
  const results = outcome.results
    .filter((r) => !isAllFailed(r))
    .map((r) => (r.tier === 2 && !r.error && !r.isFallback && r.provider !== 'system' ? { ...r, reasons: ['rechecked_by_primary', ...r.reasons] } : r));

  if (!failed && outcome.status === 'approved') {
    return (await publishMessage(ctx, messageId, { tier: outcome.tier, results, attempt, fromStatuses: ['review'], note: 'recheck' })) ? 'approved' : 'skipped';
  }
  if (!failed && outcome.status === 'blocked') {
    const final = { tier: outcome.tier, category: outcome.category };
    return (await finalizeHidden(ctx, messageId, 'blocked', { fromStatuses: ['review'], results, attempt, final, note: 'recheck' })) ? 'blocked' : 'skipped';
  }
  const lastError = failed ? (results.find((r) => r.error)?.error ?? null) : null;
  const res = await Message.updateOne(
    { _id: messageId, 'moderation.status': 'review', 'moderation.attempt': attempt },
    {
      $push: { 'moderation.results': { $each: results } },
      $set: { 'moderation.recheck.done': !failed, 'moderation.recheck.lastError': lastError },
    }
  );
  if (!res.modifiedCount) return 'skipped';
  return failed ? 'failed' : 'review';
};

/**
 * Processor cho text / ảnh: một pipeline chạy trọn trong một job.
 * job.data.primaryOnly = lượt recheck: tin phải đang 'review' ở đúng lượt chạy, chỉ gọi provider chính,
 * lỗi thì không retry (lượt recheck sau sẽ thử lại).
 */
const moderationProcessor = (pipeline) => async (ctx, job) => {
  const { messageId, attempt, primaryOnly = false } = job.data;
  const msg = await loadAt(messageId, attempt, primaryOnly ? 'review' : 'pending');
  if (!msg) return { skipped: true };
  let outcome;
  try {
    outcome = await pipeline(ctx, msg, { attempt, isLastAttempt: primaryOnly || isLastAttempt(job), primaryOnly });
  } catch (error) {
    if (!primaryOnly && error instanceof AllProvidersFailedError) await appendPendingResults(messageId, attempt, error.errorResults);
    throw error;
  }
  if (primaryOnly) return { recheck: await applyRecheckOutcome(ctx, messageId, attempt, outcome) };
  await applyOutcome(ctx, messageId, attempt, outcome);
  return { status: outcome.status };
};

module.exports = { loadAt, loadPending, isLastAttempt, appendPendingResults, applyOutcome, applyRecheckOutcome, moderationProcessor };
