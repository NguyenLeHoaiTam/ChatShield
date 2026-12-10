// Nạp và KIỂM TRA cấu hình kiểm duyệt: categories / thresholds / rules / limits (DESIGN 6.10, 12).
// Sai bất kỳ chỗ nào thì ném lỗi: worker không khởi động với cấu hình nửa vời (9.7, 12.3).
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DIR = path.join(__dirname, '../config/moderation');

class ConfigError extends Error {}

// Thang điểm gốc của từng provider (DESIGN 10.1 `scale`)
const PROVIDER_SCALES = Object.freeze({
  rekognition: [0, 100],
  sightengine: [0, 1],
  openai: [0, 1],
  qwen3guard: [0, 2],
  mock: [0, 1],
});

// Danh mục mà bảng mapping (mục 11) của từng provider có thể sinh ra, chỉ tính danh mục có xử lý
// (enforce / review_only). Mỗi danh mục ở đây phải có ngưỡng (riêng hoặc '*').
const PROVIDER_CATEGORIES = Object.freeze({
  rekognition: ['sexual', 'violence', 'gore', 'terrorism', 'hate', 'self_harm', 'weapons', 'drugs'],
  sightengine: ['sexual', 'violence', 'gore', 'terrorism', 'hate', 'self_harm', 'weapons', 'drugs'],
  openai: ['sexual', 'violence', 'gore', 'hate', 'self_harm', 'weapons', 'drugs'],
  qwen3guard: ['violence', 'sexual', 'self_harm', 'drugs', 'hate'],
  mock: [],
});

const POLICIES = ['enforce', 'review_only', 'record'];
const ON_SAFE = ['allow_if_tier1_clean', 'review', 'allow'];

const readJson = (dir, name) => {
  const file = path.join(dir, name);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new ConfigError(`Không đọc được ${name}: ${error.message}`);
  }
};

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const checkThreshold = (problems, where, t, [min, max]) => {
  if (!t || typeof t !== 'object') return problems.push(`${where}: phải là { low, high }`);
  if (!isNum(t.low)) problems.push(`${where}.low phải là số`);
  if (t.high !== null && !isNum(t.high)) problems.push(`${where}.high phải là số hoặc null`);
  if (isNum(t.low) && (t.low < min || t.low > max)) problems.push(`${where}.low = ${t.low} ngoài thang ${min}–${max}`);
  if (isNum(t.high) && (t.high < min || t.high > max)) problems.push(`${where}.high = ${t.high} ngoài thang ${min}–${max}`);
  if (isNum(t.low) && isNum(t.high) && t.low > t.high) problems.push(`${where}: low > high`);
  return undefined;
};

/** @returns {string[]} danh sách lỗi, rỗng = hợp lệ */
const validate = ({ categories, thresholds, rules, limits }) => {
  const problems = [];
  const cats = categories?.categories ?? {};
  const known = new Set(Object.keys(cats));

  for (const [name, file] of Object.entries({ categories, thresholds, rules, limits })) {
    if (typeof file?.version !== 'string' || !file.version) problems.push(`${name}.json: thiếu "version"`);
  }
  for (const [cat, c] of Object.entries(cats)) {
    if (!POLICIES.includes(c?.policy)) problems.push(`categories.${cat}.policy phải là ${POLICIES.join(' | ')}`);
    if (typeof c?.label !== 'string') problems.push(`categories.${cat}.label thiếu`);
  }
  const decided = [...known].filter((c) => cats[c].policy !== 'record');

  // thresholds
  for (const kind of ['image', 'text']) {
    const byProvider = thresholds?.[kind];
    if (!byProvider || typeof byProvider !== 'object') {
      problems.push(`thresholds.${kind} thiếu`);
      continue;
    }
    for (const [provider, table] of Object.entries(byProvider)) {
      const scale = PROVIDER_SCALES[provider];
      if (!scale) {
        problems.push(`thresholds.${kind}.${provider}: provider lạ`);
        continue;
      }
      for (const [cat, t] of Object.entries(table)) {
        if (cat !== '*' && !known.has(cat)) problems.push(`thresholds.${kind}.${provider}.${cat}: danh mục lạ`);
        checkThreshold(problems, `thresholds.${kind}.${provider}.${cat}`, t, scale);
      }
      // Thiếu danh mục: provider sinh được nhãn danh mục này mà không có ngưỡng → nhãn bị bỏ qua âm thầm
      for (const cat of PROVIDER_CATEGORIES[provider]) {
        if (decided.includes(cat) && !table[cat] && !table['*']) {
          problems.push(`thresholds.${kind}.${provider}: thiếu ngưỡng cho "${cat}"`);
        }
      }
    }
  }
  for (const [key, t] of Object.entries(thresholds?.labelOverrides ?? {})) {
    const provider = key.split(':')[0];
    if (!PROVIDER_SCALES[provider] || !key.includes(':')) problems.push(`labelOverrides "${key}": phải có dạng <provider>:<nhãn gốc>`);
    else checkThreshold(problems, `labelOverrides["${key}"]`, t, PROVIDER_SCALES[provider]);
  }
  for (const [provider, table] of Object.entries(thresholds?.watchlistAdjust ?? {})) {
    const scale = PROVIDER_SCALES[provider];
    if (!scale) {
      problems.push(`watchlistAdjust.${provider}: provider lạ`);
      continue;
    }
    for (const [cat, adj] of Object.entries(table)) {
      if (!known.has(cat)) problems.push(`watchlistAdjust.${provider}.${cat}: danh mục lạ`);
      if (!isNum(adj?.low) || adj.low < scale[0] || adj.low > scale[1]) problems.push(`watchlistAdjust.${provider}.${cat}.low sai`);
    }
  }
  if (!ON_SAFE.includes(thresholds?.fallbackPolicy?.text?.onSafe)) {
    problems.push(`fallbackPolicy.text.onSafe phải là ${ON_SAFE.join(' | ')}`);
  }
  for (const k of ['blockMinFrames', 'reviewMinFrames']) {
    const v = thresholds?.video?.[k];
    if (!Number.isInteger(v) || v < 1) problems.push(`thresholds.video.${k} phải là số nguyên ≥ 1`);
  }

  // rules (luật tổ hợp)
  const ids = new Set();
  for (const [i, r] of (rules?.rules ?? []).entries()) {
    const where = `rules[${i}]${r?.id ? ` (${r.id})` : ''}`;
    if (!r?.id) problems.push(`${where}: thiếu id`);
    else if (ids.has(r.id)) problems.push(`${where}: trùng id`);
    else ids.add(r.id);
    if (!known.has(r?.category)) problems.push(`${where}: category lạ`);
    if (!['review', 'block'].includes(r?.decision)) problems.push(`${where}: decision phải là review | block`);
    if (r?.kind !== undefined && !['text', 'image', 'video'].includes(r.kind)) problems.push(`${where}: kind sai`);
    if (!Array.isArray(r?.all) || r.all.length === 0) problems.push(`${where}: "all" phải là mảng không rỗng`);
    const conds = [...(r?.all ?? []), ...(r?.blockIf ? [r.blockIf] : [])];
    for (const c of conds) {
      const kinds = ['category', 'rawLabel', 'watch'].filter((k) => c?.[k] !== undefined);
      if (kinds.length !== 1) problems.push(`${where}: mỗi điều kiện có đúng một trong category / rawLabel / watch`);
      if ((c?.category || c?.watch) && !known.has(c.category ?? c.watch)) problems.push(`${where}: danh mục lạ trong điều kiện`);
      if (c?.watch === undefined && (!isNum(c?.min) || c.min < 0 || c.min > 1)) problems.push(`${where}: min phải trong 0–1`);
    }
  }

  // limits
  for (const kind of ['image', 'video']) {
    if (!Number.isInteger(limits?.[kind]?.maxBytes) || limits[kind].maxBytes <= 0) problems.push(`limits.${kind}.maxBytes sai`);
    if (!Array.isArray(limits?.[kind]?.mimeTypes) || !limits[kind].mimeTypes.length) problems.push(`limits.${kind}.mimeTypes sai`);
    if (!Number.isInteger(limits?.pendingPerUser?.[kind])) problems.push(`limits.pendingPerUser.${kind} sai`);
  }
  if (!isNum(limits?.video?.maxDurationSec)) problems.push('limits.video.maxDurationSec sai');
  if (!isNum(limits?.frames?.fps) || limits.frames.fps <= 0) problems.push('limits.frames.fps sai');

  return problems;
};

const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

/**
 * @param {string} [dir]  thư mục chứa 4 file (test truyền thư mục khác)
 * @param {object} [override]  ghi đè từng file (test)
 */
const loadModerationConfig = (dir = DEFAULT_DIR, override = {}) => {
  const files = {
    categories: override.categories ?? readJson(dir, 'categories.json'),
    thresholds: override.thresholds ?? readJson(dir, 'thresholds.json'),
    rules: override.rules ?? readJson(dir, 'rules.json'),
    limits: override.limits ?? readJson(dir, 'limits.json'),
  };
  const problems = validate(files);
  if (problems.length) throw new ConfigError(`Cấu hình kiểm duyệt sai:\n  - ${problems.join('\n  - ')}`);

  const cats = files.categories.categories;
  return deepFreeze({
    ...files,
    versions: {
      categories: files.categories.version,
      thresholds: files.thresholds.version,
      rules: files.rules.version,
      limits: files.limits.version,
    },
    /** @returns {'enforce'|'review_only'|'record'|null} */
    policyOf: (category) => cats[category]?.policy ?? null,
    labelOf: (category) => cats[category]?.label ?? category,
  });
};

let cached;
/** Cấu hình mặc định (đọc một lần). */
const getModerationConfig = () => {
  cached ??= loadModerationConfig();
  return cached;
};

module.exports = {
  getModerationConfig,
  loadModerationConfig,
  validate,
  ConfigError,
  PROVIDER_SCALES,
  PROVIDER_CATEGORIES,
};
