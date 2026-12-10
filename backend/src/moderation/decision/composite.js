// Luật tổ hợp (DESIGN 11.6): "khủng bố" không có provider nào phát hiện trực tiếp, nên dựng từ nhiều tín
// hiệu cùng lúc. min so trên confidence (0–1) để một luật dùng chung cho mọi provider.

const maxConfidence = (labels, pred) =>
  labels.reduce((best, l) => (pred(l) && l.confidence > best ? l.confidence : best), -1);

const checkCondition = (cond, labels, watchCategories) => {
  if (cond.watch !== undefined) {
    return watchCategories.includes(cond.watch) ? { watch: cond.watch } : null;
  }
  const pred = cond.category !== undefined ? (l) => l.category === cond.category : (l) => l.rawLabel === cond.rawLabel;
  const c = maxConfidence(labels, pred);
  if (c < cond.min) return null;
  return { ...(cond.category !== undefined ? { category: cond.category } : { rawLabel: cond.rawLabel }), confidence: c };
};

/**
 * @param {object} p
 * @param {object[]} p.labels
 * @param {'text'|'image'|'video'} p.kind
 * @param {string[]} [p.watchCategories]
 * @param {object[]} rules  rules.json → rules
 * @returns {{ labels: object[], verdicts: { decision, reason, category, confidence }[] }}
 */
const applyComposite = ({ labels, kind, watchCategories = [] }, rules) => {
  const out = { labels: [], verdicts: [] };
  for (const rule of rules) {
    if (rule.kind && rule.kind !== kind) continue;
    const components = [];
    let ok = true;
    for (const cond of rule.all) {
      const hit = checkCondition(cond, labels, watchCategories);
      if (!hit) {
        ok = false;
        break;
      }
      components.push(hit);
    }
    if (!ok) continue;

    const blockHit = rule.blockIf ? checkCondition(rule.blockIf, labels, watchCategories) : null;
    const decision = blockHit ? 'block' : rule.decision;
    const scores = components.filter((c) => c.confidence !== undefined).map((c) => c.confidence);
    const confidence = scores.length ? Math.min(...scores) : 1;
    out.labels.push({
      category: rule.category,
      rawLabel: `composite:${rule.id}`,
      parentLabel: null,
      confidence,
      rawScore: confidence,
      scale: '0-1',
      evidence: { type: 'composite', components },
    });
    out.verdicts.push({ decision, reason: `composite:${rule.id}`, category: rule.category, confidence });
  }
  return out;
};

module.exports = { applyComposite };
