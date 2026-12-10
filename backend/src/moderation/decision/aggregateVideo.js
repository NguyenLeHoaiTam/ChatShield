// Gộp kết quả các khung thành quyết định cho cả video (DESIGN 9.4.3, bước video-decide).
//   có khung block (≥ blockMinFrames)                 → block
//   có khung review, khung lỗi, hoặc khung chưa kiểm  → review   [I2: không kiểm tra được ≠ an toàn]
//   còn lại                                           → allow
// + luật tổ hợp trên TOÀN video (vd vũ khí ở khung 3 và biểu tượng cực đoan ở khung 7).
const { applyComposite } = require('./composite');
const { mostSevere } = require('../result');

/**
 * @param {object} p
 * @param {object[]} p.frames     giá trị trả về của các job frame
 * @param {string[]} [p.failures] lý do lỗi của job frame bị bỏ qua (ignoreDependencyOnFailure)
 * @param {object} [p.stats]      { durationSec, framesExtracted, framesDeduped } từ bước prepare
 * @param {object} cfg
 */
const aggregateVideo = ({ frames, failures = [], stats = {} }, cfg) => {
  const { blockMinFrames, reviewMinFrames } = cfg.thresholds.video;
  const checked = frames.filter((f) => !f.skipped && !f.failed);
  const skipped = frames.filter((f) => f.skipped);
  const failed = frames.filter((f) => f.failed);
  const blockFrames = checked.filter((f) => f.decision === 'block');
  const reviewFrames = checked.filter((f) => f.decision === 'review');
  const framesFailed = failed.length + failures.length;

  const reasons = [];
  const decisions = [];
  for (const f of blockFrames) reasons.push(`frame_blocked@${f.tMs}`);
  if (blockFrames.length >= blockMinFrames) decisions.push('block');
  else if (blockFrames.length) decisions.push('review');
  if (reviewFrames.length >= reviewMinFrames) decisions.push('review');
  for (const f of reviewFrames) reasons.push(...(f.reasons ?? []).filter((r) => r.startsWith('between_thresholds')));
  if (framesFailed) {
    decisions.push('review');
    reasons.push('frame_failed');
  }
  // Khung bị bỏ qua mà KHÔNG có khung nào chặn (vd tin đã được xử lý ở chỗ khác giữa chừng): chưa kiểm đủ
  if (skipped.length && !blockFrames.length) decisions.push('review');

  // Luật tổ hợp trên toàn bộ nhãn của các khung
  const allLabels = checked.flatMap((f) => f.labels ?? []);
  const composite = applyComposite({ labels: allLabels, kind: 'video' }, cfg.rules.rules);
  for (const v of composite.verdicts) {
    decisions.push(v.decision);
    reasons.push(v.reason);
  }

  const decision = mostSevere(decisions);
  if (decision === 'allow') reasons.push('below_low');

  const flagged = [...blockFrames, ...reviewFrames];
  const topFrame = (decision === 'block' ? blockFrames : flagged).sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))[0];
  const providerBreakdown = {};
  for (const f of checked) providerBreakdown[f.provider] = (providerBreakdown[f.provider] ?? 0) + 1;
  const providers = Object.entries(providerBreakdown).sort((a, b) => b[1] - a[1]);

  return {
    decision,
    reasons: [...new Set(reasons)],
    category: topFrame?.category ?? composite.verdicts[0]?.category ?? null,
    labels: [...flagged.flatMap((f) => f.labels ?? []), ...composite.labels],
    provider: providers[0]?.[0] ?? null,
    isFallback: checked.some((f) => f.isFallback),
    flaggedFrameKeys: flagged.map((f) => f.frameKey),
    stats: {
      durationSec: stats.durationSec ?? null,
      framesExtracted: stats.framesExtracted ?? frames.length,
      framesDeduped: stats.framesDeduped ?? 0,
      framesChecked: checked.length,
      framesSkippedEarlyStop: skipped.length,
      framesFailed,
      providerBreakdown,
    },
  };
};

module.exports = { aggregateVideo };
