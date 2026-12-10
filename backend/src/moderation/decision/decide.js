// decide(): so ngưỡng và ra quyết định, DÙNG CHUNG cho mọi provider (DESIGN 12.2). Provider chỉ gọi API
// và map nhãn; thêm provider mới chỉ cần adapter + bảng mapping + bảng ngưỡng.
const { applyComposite } = require('./composite');
const { mostSevere, severity } = require('../result');

/**
 * Ngưỡng của một nhãn: labelOverrides[provider:rawLabel] ?? thresholds[kind][provider][category] ?? ['*'].
 * Danh mục có watchlist hit trong tin → hạ ngưỡng thấp (siết hơn). Danh mục "chỉ review" → high = null.
 */
const thresholdFor = (label, { provider, tKind, watchCategories }, cfg) => {
  const table = cfg.thresholds[tKind]?.[provider] ?? {};
  const base = cfg.thresholds.labelOverrides?.[`${provider}:${label.rawLabel}`] ?? table[label.category] ?? table['*'];
  if (!base) return null;
  let { low, high } = base;
  if (watchCategories.includes(label.category)) {
    const adj = cfg.thresholds.watchlistAdjust?.[provider]?.[label.category]?.low;
    if (adj !== undefined) low = Math.min(low, adj);
  }
  if (cfg.policyOf(label.category) === 'review_only') high = null;
  return { low, high };
};

/**
 * @param {object} p
 * @param {object[]} p.labels            nhãn ĐÃ map về danh mục chung
 * @param {string} p.provider
 * @param {'text'|'image'|'frame'|'video'} p.kind   frame / video dùng ngưỡng của ảnh
 * @param {string[]} [p.watchCategories] danh mục có watchlist hit ở tầng 1 (chỉ text)
 * @param {boolean} [p.isFallback]
 * @param {boolean} [p.tier1Clean]       tầng 1 không có hit nào (cho luật dự phòng 9.4.4)
 * @param {object} cfg                   getModerationConfig()
 * @returns {{ decision, reasons: string[], category: string|null, labels: object[], verdicts: object[] }}
 */
const decide = ({ labels = [], provider, kind, watchCategories = [], isFallback = false, tier1Clean = true }, cfg) => {
  const tKind = kind === 'text' ? 'text' : 'image';
  const verdicts = [];

  // Mỗi danh mục: lấy nhãn nặng nhất (cùng mức thì confidence cao hơn)
  const best = new Map();
  for (const label of labels) {
    const policy = cfg.policyOf(label.category);
    if (!policy || policy === 'record') continue; // danh mục tham khảo: ghi lại, không quyết định
    const t = thresholdFor(label, { provider, tKind, watchCategories }, cfg);
    if (!t) continue;
    const decision = t.high !== null && label.rawScore >= t.high ? 'block' : label.rawScore >= t.low ? 'review' : 'allow';
    const cur = best.get(label.category);
    if (!cur || severity(decision) > severity(cur.decision) || (decision === cur.decision && label.confidence > cur.confidence)) {
      best.set(label.category, { decision, category: label.category, confidence: label.confidence, rawScore: label.rawScore, threshold: t });
    }
  }
  for (const v of best.values()) {
    if (v.decision === 'block') verdicts.push({ ...v, reason: `above_high:${v.category}` });
    else if (v.decision === 'review') verdicts.push({ ...v, reason: `between_thresholds:${v.category}` });
  }

  // Luật tổ hợp có thể nâng thành review / block
  const composite = applyComposite({ labels, kind: kind === 'frame' ? 'image' : kind, watchCategories }, cfg.rules.rules);
  verdicts.push(...composite.verdicts);

  let decision = mostSevere(verdicts.map((v) => v.decision));
  const reasons = verdicts.map((v) => v.reason);
  if (!verdicts.length) reasons.push('below_low');

  // Kết quả text đến từ dự phòng mà nói "an toàn": chỉ tin khi tầng 1 cũng sạch (9.4.4, Q1b phương án A)
  if (kind === 'text' && isFallback && decision === 'allow') {
    const onSafe = cfg.thresholds.fallbackPolicy.text.onSafe;
    if (onSafe === 'review' || (onSafe === 'allow_if_tier1_clean' && !tier1Clean)) {
      decision = 'review';
      reasons.push('fallback_unverified');
    }
  }

  // Danh mục chính (hiện cho người gửi khi bị chặn) = danh mục gây ra mức nặng nhất, confidence cao nhất
  const top = verdicts
    .filter((v) => v.decision === decision)
    .sort((a, b) => b.confidence - a.confidence)[0];
  return {
    decision,
    reasons,
    category: top?.category ?? (decision === 'review' ? watchCategories[0] ?? null : null),
    labels: [...labels, ...composite.labels],
    verdicts,
  };
};

module.exports = { decide, thresholdFor };
