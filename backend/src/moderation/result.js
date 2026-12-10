// ModerationResult: MỘT định dạng cho mọi tầng và mọi provider (DESIGN 10).
// provider 'system': kết quả do chính pipeline sinh ra khi không provider nào kết luận được
// (all_providers_failed, stuck), để mọi quyết định đều có một bản ghi giải thích được [I4].
const crypto = require('node:crypto');

const KINDS = ['text', 'image', 'video', 'frame'];
const DECISIONS = ['allow', 'review', 'block'];
const PROVIDERS = [
  'keyword', 'hash', 'openai', 'qwen3guard', 'rekognition', 'sightengine', 'mock', 'composite', 'admin', 'system',
];

const SEVERITY = { allow: 0, review: 1, block: 2 };

/**
 * @typedef {object} Label
 * @property {string|null} category   danh mục chung (DESIGN 11), null = chỉ tham khảo
 * @property {string} rawLabel
 * @property {string|null} [parentLabel]
 * @property {number} confidence      0–1, chỉ để hiển thị / so sánh
 * @property {number} rawScore        điểm gốc theo thang provider; ngưỡng so trên giá trị này
 * @property {'0-100'|'0-1'|'level-0-2'|'match'} scale
 * @property {object|null} [evidence]
 */

/**
 * @typedef {object} ModerationResult
 * @property {string} resultId
 * @property {'text'|'image'|'video'|'frame'} kind
 * @property {'allow'|'review'|'block'} decision
 * @property {string[]} reasons
 * @property {1|2|3} tier
 * @property {string} provider
 * @property {boolean} isFallback
 * @property {string|null} modelVersion
 * @property {Label[]} labels
 * @property {number} latencyMs
 * @property {Date} checkedAt
 * @property {string|null} contentHash
 * @property {string|null} thresholdsVersion
 * @property {number|null} rulesVersion
 * @property {object|null} error
 * @property {object} [context]
 * @property {object} [stats]
 * @property {object} [actor]
 * @property {number} attempt
 */

const sha256 = (input) => `sha256:${crypto.createHash('sha256').update(input).digest('hex')}`;

/** @returns {ModerationResult} */
const createResult = (fields) => {
  const r = {
    resultId: crypto.randomUUID(),
    kind: fields.kind,
    decision: fields.decision,
    reasons: fields.reasons ?? [],
    tier: fields.tier,
    provider: fields.provider,
    isFallback: fields.isFallback ?? false,
    modelVersion: fields.modelVersion ?? null,
    labels: fields.labels ?? [],
    latencyMs: fields.latencyMs ?? 0,
    checkedAt: fields.checkedAt ?? new Date(),
    contentHash: fields.contentHash ?? null,
    thresholdsVersion: fields.thresholdsVersion ?? null,
    rulesVersion: fields.rulesVersion ?? null,
    error: fields.error ?? null,
    attempt: fields.attempt ?? 1,
    ...(fields.context ? { context: fields.context } : {}),
    ...(fields.stats ? { stats: fields.stats } : {}),
    ...(fields.actor ? { actor: fields.actor } : {}),
  };
  assertValid(r);
  return r;
};

const assertValid = (r) => {
  const problems = [];
  if (!KINDS.includes(r.kind)) problems.push(`kind "${r.kind}"`);
  if (!DECISIONS.includes(r.decision)) problems.push(`decision "${r.decision}"`);
  if (![1, 2, 3].includes(r.tier)) problems.push(`tier "${r.tier}"`);
  if (!PROVIDERS.includes(r.provider)) problems.push(`provider "${r.provider}"`);
  if (!Array.isArray(r.reasons)) problems.push('reasons phải là mảng');
  if (!Array.isArray(r.labels)) problems.push('labels phải là mảng');
  if (problems.length) throw new Error(`ModerationResult không hợp lệ: ${problems.join(', ')}`);
};

/** Mức nặng nhất trong các quyết định: block > review > allow */
const severity = (d) => SEVERITY[d] ?? 0;

const mostSevere = (decisions) =>
  decisions.reduce((worst, d) => (SEVERITY[d] > SEVERITY[worst] ? d : worst), 'allow');

module.exports = { createResult, assertValid, mostSevere, severity, sha256, KINDS, DECISIONS, PROVIDERS };
