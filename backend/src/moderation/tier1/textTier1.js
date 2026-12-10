// Tầng 1 cho text: chuẩn hoá → khớp blocklist / watchlist / ngoại lệ → ModerationResult (DESIGN 9.2).
const { normalizeText } = require('./normalize/vietnamese');
const { matchText } = require('./keywordMatcher');
const { createResult, mostSevere, sha256 } = require('../result');

/**
 * Quyết định của MỘT hit blocklist theo chính sách danh mục: danh mục "chỉ review" (vũ khí, chất cấm)
 * không bao giờ bị tầng 1 tự chặn, giống như ngưỡng `high: null` ở tầng 2.
 */
const blockHitDecision = (hit, cfg) => {
  const policy = cfg.policyOf(hit.category);
  if (policy === 'enforce') return 'block';
  if (policy === 'review_only') return 'review';
  return 'allow';
};

const labelOf = (hit) => ({
  category: hit.category,
  rawLabel: `${hit.list}:${hit.ruleId}`,
  parentLabel: null,
  confidence: 1,
  rawScore: 1,
  scale: 'match',
  evidence: {
    type: 'text',
    matched: hit.matched,
    normalized: hit.normalized,
    list: hit.list,
    ruleId: hit.ruleId,
    start: hit.start,
    end: hit.end,
    ...(hit.unaccented ? { unaccented: true } : {}),
    ...(hit.downgraded ? { downgradedFrom: hit.originalList } : {}),
  },
});

/**
 * @param {string} text
 * @param {object} compiled   matcher đã biên dịch (ruleStore.get())
 * @param {object} cfg        getModerationConfig()
 * @param {{ attempt?: number }} [opts]
 * @returns {{ result, decision, category, watchCategories: string[], tier1Clean: boolean, normalized: string }}
 */
const evaluateText = (text, compiled, cfg, { attempt = 1 } = {}) => {
  const started = process.hrtime.bigint();
  const norm = normalizeText(text);
  const m = matchText(norm, compiled, text);

  const blockDecisions = m.block.map((h) => ({ hit: h, decision: blockHitDecision(h, cfg) }));
  const decision = mostSevere(blockDecisions.map((b) => b.decision));
  const main = blockDecisions.find((b) => b.decision === decision && decision !== 'allow');
  const watchCategories = [...new Set(m.watch.map((h) => h.category).filter(Boolean))];

  const reasons = [];
  if (m.block.length) reasons.push('blocklist_hit');
  if (m.watch.length) reasons.push('watchlist_hit');
  if (m.suppressed.length) reasons.push('exception_suppressed');
  // Tin không có dấu nào mà vẫn có hit nhờ khớp dạng không dấu: theo dõi riêng (9.2.3)
  if (!norm.hasDiacritics && [...m.block, ...m.watch].some((h) => h.unaccented)) reasons.push('unaccented_match');

  const result = createResult({
    kind: 'text',
    decision,
    reasons,
    tier: 1,
    provider: 'keyword',
    modelVersion: `rules@${compiled.version}`,
    labels: [...m.block, ...m.watch].map(labelOf),
    latencyMs: Number(process.hrtime.bigint() - started) / 1e6,
    contentHash: sha256(text ?? ''),
    thresholdsVersion: cfg.versions.thresholds,
    rulesVersion: compiled.version,
    attempt,
    context: {
      watchCategories,
      ...(m.suppressed.length ? { suppressed: m.suppressed.map((h) => ({ ruleId: h.ruleId, matched: h.matched, start: h.start, end: h.end })) } : {}),
    },
  });

  return {
    result,
    decision,
    category: main?.hit.category ?? null,
    watchCategories,
    tier1Clean: m.block.length === 0 && m.watch.length === 0,
    normalized: norm.normalized,
  };
};

module.exports = { evaluateText };
