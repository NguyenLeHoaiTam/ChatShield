// Pipeline text: tầng 1 (từ khoá) → cache → tầng 2 (chính → dự phòng) → decide (DESIGN 9.1, 9.2, 9.4).
const env = require('../../config/env');
const { evaluateText } = require('../tier1/textTier1');
const { callWithFallback, outputContext } = require('./tier2');
const { decide } = require('../decision/decide');
const { createResult, sha256 } = require('../result');
const { fromDecision, fromTier2Failure } = require('./outcome');
const logger = require('../../utils/logger');

/**
 * Cache kết quả (9.2.4, Q18): chỉ cache 'allow' do provider CHÍNH quyết định. Khoá gồm dạng chuẩn hoá,
 * rulesVersion và thresholdsVersion: đổi rule hoặc ngưỡng thì cache cũ tự mất hiệu lực.
 */
const cacheKey = (normalized, rulesVersion, thresholdsVersion) =>
  `modcache:text:${sha256(normalized).slice('sha256:'.length)}:${rulesVersion}:${thresholdsVersion}`;

/**
 * @param {object} ctx   { cfg, ruleStore, providers, redis, onRateLimited? }
 * @param {object} msg   tin nhắn (lean)
 * @param {{ attempt: number, isLastAttempt: boolean, primaryOnly?: boolean }} opts   primaryOnly: lượt recheck
 */
const moderateText = async (ctx, msg, { attempt, isLastAttempt, primaryOnly = false }) => {
  const { cfg } = ctx;
  const compiled = ctx.ruleStore.get();
  const text = msg.text ?? '';

  // Tầng 1
  const t1 = evaluateText(text, compiled, cfg, { attempt });
  const results = [t1.result];
  if (t1.decision === 'block') return { status: 'blocked', tier: 1, category: t1.category, results };
  if (t1.decision === 'review') return { status: 'review', tier: 1, category: t1.category, results };

  const base = {
    kind: 'text',
    attempt,
    contentHash: t1.result.contentHash,
    thresholdsVersion: cfg.versions.thresholds,
    rulesVersion: compiled.version,
  };

  // Cache
  const key = cacheKey(t1.normalized, compiled.version, cfg.versions.thresholds);
  const cached = await ctx.redis.get(key).catch(() => null);
  if (cached) {
    const c = JSON.parse(cached);
    results.push(
      createResult({ ...base, decision: 'allow', reasons: ['cache_allow'], tier: 2, provider: c.provider, modelVersion: c.modelVersion, context: { watchCategories: t1.watchCategories, cachedAt: c.at } })
    );
    return { status: 'approved', tier: 2, results };
  }

  // Tầng 2
  let r;
  try {
    r = await callWithFallback(ctx.providers.text, 'moderateText', text, {
      base,
      log: { messageId: msg._id },
      onRateLimited: ctx.onRateLimited,
      primaryOnly,
    });
  } catch (error) {
    return fromTier2Failure(error, results, base, isLastAttempt);
  }

  const d = decide(
    { labels: r.output.labels, provider: r.provider, kind: 'text', watchCategories: t1.watchCategories, isFallback: r.isFallback, tier1Clean: t1.tier1Clean },
    cfg
  );
  results.push(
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
      latencyMs: r.latencyMs,
      context: { watchCategories: t1.watchCategories, ...outputContext(r.output) },
    })
  );

  if (d.decision === 'allow' && !r.isFallback) {
    ctx.redis
      .set(key, JSON.stringify({ provider: r.provider, modelVersion: r.output.modelVersion, at: new Date().toISOString() }), 'EX', env.TEXT_CACHE_TTL_S)
      .catch((error) => logger.warn({ err: error.message }, 'Không ghi được cache text'));
  }
  return fromDecision(d, results, { kind: 'text', isFallback: r.isFallback });
};

module.exports = { moderateText, cacheKey };
