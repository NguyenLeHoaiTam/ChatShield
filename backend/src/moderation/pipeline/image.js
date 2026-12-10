// Pipeline ảnh: tải từ S3 → sniff → SHA-256 → MediaHash (tầng 1) → sharp → tầng 2 → decide
// (DESIGN 9.1, 9.3, 11.2).
const storage = require('../../services/storageService');
const hashCache = require('../tier1/hashCache');
const { sniffBuffer } = require('../media/sniff');
const { prepareForProvider } = require('../media/image');
const { callWithFallback, outputContext } = require('./tier2');
const { decide } = require('../decision/decide');
const { createResult, sha256 } = require('../result');
const { fromDecision, fromTier2Failure, invalidMedia } = require('./outcome');

/** Kết cục khi tầng 1 tra được hash. Dùng chung cho ảnh và video. */
const hashOutcome = (hit, base) => {
  const blocked = hit.verdict === 'blocked';
  const result = createResult({
    ...base,
    decision: blocked ? 'block' : 'allow',
    reasons: [blocked ? 'hash_blocked' : 'hash_approved'],
    tier: 1,
    provider: 'hash',
    labels: blocked && hit.category
      ? [{ category: hit.category, rawLabel: 'hash:blocked', parentLabel: null, confidence: 1, rawScore: 1, scale: 'match', evidence: null }]
      : [],
    context: { hashSource: hit.source },
  });
  return blocked
    ? { status: 'blocked', tier: 1, category: hit.category, results: [result] }
    : { status: 'approved', tier: 1, results: [result] };
};

/**
 * @param {object} ctx   { cfg, providers, onRateLimited? }
 * @param {object} msg
 * @param {{ attempt: number, isLastAttempt: boolean }} opts
 */
const moderateImage = async (ctx, msg, { attempt, isLastAttempt, primaryOnly = false }) => {
  const { cfg } = ctx;
  const lim = cfg.limits.image;
  const started = Date.now();
  const thresholdsVersion = cfg.versions.thresholds;

  let buffer;
  try {
    buffer = await storage.getObjectBuffer(msg.media.key, lim.maxBytes);
  } catch (error) {
    if (error.code === 'FILE_MISSING') return invalidMedia('FILE_MISSING', 'File không còn trên hệ thống, hãy gửi lại', { kind: 'image', attempt, thresholdsVersion });
    if (error.code === 'TOO_LARGE') return invalidMedia('FILE_TOO_LARGE', 'Ảnh vượt quá dung lượng cho phép', { kind: 'image', attempt, thresholdsVersion });
    throw error; // S3 lỗi tạm thời: BullMQ retry
  }

  const contentHash = sha256(buffer);
  const base = { kind: 'image', attempt, contentHash, thresholdsVersion };
  const sniffed = await sniffBuffer(buffer);
  if (!sniffed || !lim.mimeTypes.includes(sniffed.mime)) {
    return invalidMedia('UNSUPPORTED_FORMAT', 'Định dạng ảnh không được hỗ trợ (chỉ JPEG, PNG, WebP)', base);
  }
  const media = { mimeType: sniffed.mime, sha256: contentHash, size: buffer.length };

  // Tầng 1: hash đã có kết luận → không gọi API
  const hit = await hashCache.lookup(contentHash, thresholdsVersion);
  if (hit) return { ...hashOutcome(hit, base), media };

  let prepared;
  try {
    prepared = await prepareForProvider(buffer, { maxPx: lim.providerMaxPx });
  } catch {
    return { ...invalidMedia('CORRUPT', 'Ảnh bị hỏng, không đọc được', base), media };
  }
  media.width = prepared.width;
  media.height = prepared.height;

  // Tầng 2
  let r;
  try {
    r = await callWithFallback(ctx.providers.image, 'moderateImage', prepared.buffer, {
      base,
      hints: { name: msg.media.originalName },
      log: { messageId: msg._id },
      onRateLimited: ctx.onRateLimited,
      primaryOnly,
    });
  } catch (error) {
    return { ...fromTier2Failure(error, [], base, isLastAttempt), media };
  }

  const d = decide({ labels: r.output.labels, provider: r.provider, kind: 'image', isFallback: r.isFallback }, cfg);
  const results = [
    ...r.errorResults,
    createResult({
      ...base,
      decision: d.decision,
      reasons: [...(r.isFallback ? ['fallback_used'] : []), ...d.reasons],
      tier: 2,
      provider: r.provider,
      isFallback: r.isFallback,
      modelVersion: r.output.modelVersion,
      labels: d.labels,
      latencyMs: Date.now() - started,
      context: outputContext(r.output),
    }),
  ];
  return { ...fromDecision(d, results, { kind: 'image', isFallback: r.isFallback }), media };
};

module.exports = { moderateImage, hashOutcome };
