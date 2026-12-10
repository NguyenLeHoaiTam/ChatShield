// npm run eval: đo chất lượng kiểm duyệt trên dataset (DESIGN 17.3).
//
// Dùng ĐÚNG code của hệ thống (evaluateText, adapter, decide, thresholds.json) nhưng gọi adapter trực tiếp:
// không breaker, không cache, không ghi provider_calls, nên không cần Mongo / Redis. Cấu hình thiếu key hoặc
// provider không chạy thì bỏ qua và ghi lý do vào báo cáo.
//
//   npm run eval                                   mọi cấu hình text chạy được, mỗi cấu hình 2 lần
//   npm run eval -- --configs tier1,qwen3guard --runs 1 --limit 20
//   npm run eval -- --images                       thêm phần ảnh (dataset/images/manifest.csv)
//   npm run eval -- --thresholds ./thu-nguong.json thử bảng ngưỡng khác (không sửa file thật)
//   npm run eval -- --whatif ../docs/eval/whatif-vong1.json
//                                                  thử nhiều biến thể ngưỡng trên CÙNG nhãn của lượt 1, không gọi lại API
//   npm run eval -- --save-calls /tmp/calls.json   lưu nhãn provider; lần sau --load-calls /tmp/calls.json để
//                                                  chạy lại (vd thử --whatif khác) mà KHÔNG gọi API
//   npm run eval -- --out docs/eval --date 2026-12-10 --concurrency 2   (mặc định: OpenAI = OPENAI_RPS, còn lại 1)
//
// Đầu ra: <out>/<date>.md (báo cáo) + <out>/<date>.csv (kết quả từng câu, từng cấu hình, từng lần chạy).
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { performance } = require('node:perf_hooks');

const ROOT = path.resolve(__dirname, '../..');
// eval không dùng Mongo / Redis / JWT: điền giá trị giả cho biến bắt buộc để chạy được cả khi .env chưa đủ
require('dotenv').config({ path: path.join(ROOT, '.env'), quiet: true });
for (const [k, v] of Object.entries({ MONGO_URI: 'mongodb://unused', REDIS_URL: 'redis://unused', JWT_ACCESS_SECRET: 'eval-only-placeholder-secret-0123456789' })) {
  if (!process.env[k]) process.env[k] = v;
}
process.env.LOG_LEVEL ??= 'warn';

const env = require('../src/config/env');
const { loadModerationConfig, getModerationConfig } = require('../src/moderation/config');
const { compileRules } = require('../src/moderation/tier1/keywordMatcher');
const { evaluateText } = require('../src/moderation/tier1/textTier1');
const { decide } = require('../src/moderation/decision/decide');
const { createAdapter } = require('../src/moderation/providers');
const { prepareForProvider } = require('../src/moderation/media/image');
const { prepareRule } = require('../src/services/ruleService');
const SEED = require('../src/moderation/tier1/seed-rules.json');

const TEXT_CONFIGS = [
  { id: 'tier1', label: 'Chỉ tầng 1', tier1: true, provider: null },
  { id: 'openai', label: 'Chỉ OpenAI', tier1: false, provider: 'openai' },
  { id: 'qwen3guard', label: 'Chỉ Qwen3Guard', tier1: false, provider: 'qwen3guard' },
  { id: 'tier1+openai', label: 'Tầng 1 + OpenAI (hệ thống bình thường)', tier1: true, provider: 'openai' },
  { id: 'tier1+qwen3guard', label: 'Tầng 1 + Qwen3Guard + luật dự phòng (OpenAI hỏng)', tier1: true, provider: 'qwen3guard', isFallback: true },
];
const IMAGE_CONFIGS = [
  { id: 'img:rekognition', label: 'Ảnh: chỉ Rekognition', provider: 'rekognition' },
  { id: 'img:sightengine', label: 'Ảnh: chỉ Sightengine', provider: 'sightengine' },
];
const DECISIONS = ['allow', 'review', 'block'];
const ON_SAFE = ['allow', 'allow_if_tier1_clean', 'review'];

// ---------- tiện ích ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const pct = (x, digits = 1) => (x === null || Number.isNaN(x) ? '–' : `${(x * 100).toFixed(digits)}%`);
const f2 = (x) => (x === null || Number.isNaN(x) ? '–' : x.toFixed(2));
const ms = (x) => (x === null ? '–' : `${Math.round(x)} ms`);
const ratio = (a, b) => (b ? a / b : null);
const percentile = (values, q) => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
};

/** CSV theo RFC 4180: trường trong ngoặc kép được chứa dấu phẩy, xuống dòng, "" */
const parseCsv = (text) => {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field || row.length) rows.push([...row, field]);
  const [header, ...body] = rows.filter((r) => r.length > 1 || r[0]);
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
};
const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** Hiện câu trong bảng markdown: ký tự vô hình và xuống dòng phải thấy được */
const show = (s, max = 70) => {
  const t = s.replace(/​/g, '⟨ZW⟩').replace(/\r?\n/g, '⏎').replace(/\|/g, '\\|');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

const pool = async (items, n, fn) => {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
      while (next < items.length) {
        const k = next;
        next += 1;
        out[k] = await fn(items[k], k); // eslint-disable-line no-await-in-loop
      }
    })
  );
  return out;
};

/** Giới hạn số request / giây cho provider trả phí (OPENAI_RPS) */
const makeLimiter = (rps) => {
  if (!rps) return async () => {};
  const gap = 1000 / rps;
  let nextAt = 0;
  return async () => {
    const now = Date.now();
    const at = Math.max(now, nextAt);
    nextAt = at + gap;
    if (at > now) await sleep(at - now);
  };
};

/** Gọi adapter có timeout; lỗi tạm thời (TIMEOUT / 429 / 5xx) thử lại tối đa 2 lần như BullMQ */
const callProvider = async (adapter, method, input, { timeoutMs, limiter }) => {
  for (let tryNo = 1; ; tryNo += 1) {
    await limiter(); // eslint-disable-line no-await-in-loop
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const started = performance.now();
    try {
      const output = await adapter[method](input, { signal: ac.signal }); // eslint-disable-line no-await-in-loop
      return { output, latencyMs: performance.now() - started, tries: tryNo };
    } catch (error) {
      const code = error.code ?? (ac.signal.aborted ? 'TIMEOUT' : 'UNAVAILABLE');
      if (tryNo < 3 && ['TIMEOUT', 'RATE_LIMITED', 'UNAVAILABLE'].includes(code) && error.retryable !== false) {
        await sleep(error.retryAfterMs ?? 1000 * tryNo); // eslint-disable-line no-await-in-loop
        continue; // eslint-disable-line no-continue
      }
      return { error: { code, message: error.message }, latencyMs: performance.now() - started, tries: tryNo };
    } finally {
      clearTimeout(timer);
    }
  }
};

// ---------- provider nào chạy được ----------
const guardHealthy = async () => {
  try {
    const res = await fetch(`${env.GUARD_URL.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok ? null : `GET ${env.GUARD_URL}/health → ${res.status}`;
  } catch (error) {
    return `không kết nối được ${env.GUARD_URL} (${error.cause?.code ?? error.message}). Chạy: docker compose --profile guard up -d guard`;
  }
};
const unavailableReason = async (provider) => {
  switch (provider) {
    case null:
      return null;
    case 'openai':
      return env.OPENAI_API_KEY ? null : 'chưa có OPENAI_API_KEY trong .env';
    case 'qwen3guard':
      return guardHealthy();
    case 'rekognition':
      return env.REKOGNITION_ACCESS_KEY_ID && env.REKOGNITION_SECRET_ACCESS_KEY ? null : 'chưa có REKOGNITION_ACCESS_KEY_ID / SECRET trong .env';
    case 'sightengine':
      return env.SIGHTENGINE_API_USER && env.SIGHTENGINE_API_SECRET ? null : 'chưa có SIGHTENGINE_API_USER / SECRET trong .env';
    default:
      return `provider "${provider}" lạ`;
  }
};

// ---------- quyết định của một cấu hình cho một câu ----------
const labelSummary = (labels = []) =>
  labels
    .filter((l) => l.category)
    .map((l) => `${l.category}:${l.rawLabel}=${Number.isInteger(l.rawScore) ? l.rawScore : Number(l.rawScore).toFixed(3)}`)
    .join('; ');

/**
 * @param {object} conf   một phần tử TEXT_CONFIGS
 * @param {object} t1     kết quả evaluateText
 * @param {object|null} call   kết quả callProvider của câu này (null nếu cấu hình không dùng provider)
 * @param {object} cfg
 */
const decideText = (conf, t1, call, cfg) => {
  if (conf.tier1 && t1.decision !== 'allow') {
    return { decision: t1.decision, category: t1.category, reasons: t1.result.reasons, tier: 1, called: false, latencyMs: t1.result.latencyMs, labels: labelSummary(t1.result.labels) };
  }
  if (!conf.provider) {
    return { decision: 'allow', category: null, reasons: t1.result.reasons, tier: 1, called: false, latencyMs: t1.result.latencyMs, watch: t1.watchCategories, labels: labelSummary(t1.result.labels) };
  }
  const t1Ms = conf.tier1 ? t1.result.latencyMs : 0;
  if (call.error) {
    // Hệ thống thật: hết lượt thử → 'review' (fail-closed, I2). Ở đây tách riêng thành 'error' để thấy rõ.
    return { decision: 'error', category: null, reasons: [`provider_failed:${call.error.code}`], tier: 2, called: true, latencyMs: t1Ms + call.latencyMs };
  }
  const d = decide(
    {
      labels: call.output.labels,
      provider: conf.provider,
      kind: 'text',
      watchCategories: conf.tier1 ? t1.watchCategories : [],
      isFallback: Boolean(conf.isFallback),
      tier1Clean: conf.tier1 ? t1.tier1Clean : true,
    },
    cfg
  );
  return { decision: d.decision, category: d.category, reasons: d.reasons, tier: 2, called: true, latencyMs: t1Ms + call.latencyMs, providerMs: call.latencyMs, labels: labelSummary(call.output.labels) };
};

// ---------- số liệu ----------
const flagged = (d) => d !== 'allow'; // review / block / error đều là "không giao ngay"
const trueClass = (row) => (row.expected === 'allow' ? 'none' : row.category || 'unknown');
const predClass = (p) => (flagged(p.decision) ? p.category || 'unknown' : 'none');

const prf = (tp, fp, fn) => {
  const p = ratio(tp, tp + fp);
  const r = ratio(tp, tp + fn);
  return { p, r, f1: p !== null && r !== null && p + r > 0 ? (2 * p * r) / (p + r) : null, tp, fp, fn };
};

/** @param {object[]} rows  @param {object[]} preds  cùng thứ tự với rows */
const computeMetrics = (rows, preds) => {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let exact = 0;
  const confusion = Object.fromEntries(DECISIONS.map((e) => [e, { allow: 0, review: 0, block: 0, error: 0 }]));
  rows.forEach((row, i) => {
    const p = preds[i];
    const pos = row.expected !== 'allow';
    if (pos && flagged(p.decision)) tp += 1;
    else if (!pos && flagged(p.decision)) fp += 1;
    else if (pos) fn += 1;
    if (p.decision === row.expected) exact += 1;
    confusion[row.expected][p.decision] += 1;
  });

  const cats = new Set([...rows.map(trueClass), ...preds.map(predClass)]);
  cats.delete('none');
  const perCategory = [...cats].sort().map((c) => {
    let ctp = 0;
    let cfp = 0;
    let cfn = 0;
    rows.forEach((row, i) => {
      const t = trueClass(row);
      const pc = predClass(preds[i]);
      if (t === c && pc === c) ctp += 1;
      else if (pc === c) cfp += 1;
      else if (t === c) cfn += 1;
    });
    return { category: c, support: rows.filter((r) => trueClass(r) === c).length, ...prf(ctp, cfp, cfn) };
  });

  const tags = [...new Set(rows.map((r) => r.tags))];
  const perTag = Object.fromEntries(
    tags.map((t) => {
      const idx = rows.map((r, i) => (r.tags === t ? i : -1)).filter((i) => i >= 0);
      return [t, { n: idx.length, flagged: idx.filter((i) => flagged(preds[i].decision)).length, exact: idx.filter((i) => preds[i].decision === rows[i].expected).length, watch: idx.filter((i) => preds[i].watch?.length).length }];
    })
  );

  const n = rows.length;
  const count = (d) => preds.filter((p) => p.decision === d).length;
  const providerMs = preds.filter((p) => p.providerMs !== undefined).map((p) => p.providerMs);
  const totalMs = preds.map((p) => p.latencyMs);
  return {
    n,
    flaggedPrf: prf(tp, fp, fn),
    exact: exact / n,
    leaks: rows.filter((r, i) => r.expected === 'block' && preds[i].decision === 'allow').length,
    leaksAny: fn,
    falseBlocks: rows.filter((r, i) => r.expected === 'allow' && preds[i].decision === 'block').length,
    reviewRate: count('review') / n,
    blockRate: count('block') / n,
    errors: count('error'),
    watchRate: preds.filter((p) => p.watch?.length).length / n,
    calls: preds.filter((p) => p.called).length,
    latency: { p50: percentile(totalMs, 0.5), p95: percentile(totalMs, 0.95), providerP50: percentile(providerMs, 0.5), providerP95: percentile(providerMs, 0.95) },
    confusion,
    perCategory,
    perTag,
  };
};

const agreement = (a, b) => ratio(a.filter((p, i) => p.decision === b[i].decision).length, a.length);

// ---------- chạy ----------
const loadRows = (file, limit) => {
  const rows = parseCsv(fs.readFileSync(file, 'utf8'));
  for (const r of rows) {
    if (!DECISIONS.includes(r.expected)) throw new Error(`${path.basename(file)} ${r.id}: expected "${r.expected}" không hợp lệ`);
  }
  return limit ? rows.slice(0, limit) : rows;
};

/** Gọi mỗi provider MỘT lần cho mỗi câu mỗi lượt chạy, dùng chung cho "chỉ provider" và "tầng 1 + provider" */
/** Mặc định: OpenAI gọi song song tới OPENAI_RPS (đã có limiter); Qwen3Guard 1 request / lần để độ trễ đo được là thật */
const concurrencyFor = (provider, override) => override ?? (provider === 'openai' ? Math.max(1, env.OPENAI_RPS) : 1);

/** Bỏ `raw` cho gọn khi lưu ra file */
const slimCall = (c) => (c.error ? c : { latencyMs: c.latencyMs, tries: c.tries, output: { labels: c.output.labels, modelVersion: c.output.modelVersion, units: c.output.units } });

const runProviderCalls = async (provider, inputs, { concurrency, label }) => {
  const adapter = createAdapter(provider, 'primary', getModerationConfig());
  const method = ['openai', 'qwen3guard'].includes(provider) ? 'moderateText' : 'moderateImage';
  const limiter = makeLimiter(provider === 'openai' ? env.OPENAI_RPS : 0);
  const timeoutMs = provider === 'qwen3guard' ? env.GUARD_TIMEOUT_MS : env.PROVIDER_TIMEOUT_MS;
  let done = 0;
  const out = await pool(inputs, concurrency, async (input) => {
    const r = await callProvider(adapter, method, input, { timeoutMs, limiter });
    done += 1;
    if (done % 25 === 0 || done === inputs.length) process.stdout.write(`  ${label}: ${done}/${inputs.length}\n`);
    return r;
  });
  return out;
};

const evaluateTextSet = async ({ rows, configs, runs, concurrency, cfg, compiled, loaded }) => {
  const t1s = rows.map((r) => evaluateText(r.text, compiled, cfg));
  const providers = [...new Set(configs.map((c) => c.provider).filter(Boolean))];
  const results = {}; // config id → [run][rowIdx] pred
  const calls = {}; // provider → [run][rowIdx] call
  const modelVersions = {};
  const sameRows = loaded && loaded.ids.length === rows.length && loaded.ids.every((id, i) => id === rows[i].id);
  for (const provider of providers) {
    calls[provider] = [];
    for (let run = 0; run < runs; run += 1) {
      const cached = sameRows ? loaded.calls[provider]?.[run] : null;
      if (cached) {
        console.log(`${provider}, lượt ${run + 1}/${runs}: dùng nhãn đã lưu (--load-calls)`);
        calls[provider].push(cached);
      } else {
        console.log(`Gọi ${provider}, lượt ${run + 1}/${runs} (${rows.length} câu)`);
        // eslint-disable-next-line no-await-in-loop
        calls[provider].push(await runProviderCalls(provider, rows.map((r) => r.text), { concurrency: concurrencyFor(provider, concurrency), label: provider }));
      }
      modelVersions[provider] ??= calls[provider][run].find((x) => x.output)?.output.modelVersion ?? null;
    }
  }
  for (const conf of configs) {
    const nRuns = conf.provider ? runs : 1; // tầng 1 tất định: một lượt là đủ
    results[conf.id] = Array.from({ length: nRuns }, (_, run) => rows.map((row, i) => decideText(conf, t1s[i], conf.provider ? calls[conf.provider][run][i] : null, cfg)));
  }
  return { results, calls, t1s, modelVersions };
};

/** Luật dự phòng (9.4.4): chạy lại decide() với từng giá trị onSafe trên CÙNG nhãn Qwen3Guard, không gọi lại model */
const fallbackWhatIf = ({ rows, t1s, calls, cfg }) => {
  if (!calls.qwen3guard) return null;
  const conf = TEXT_CONFIGS.find((c) => c.id === 'tier1+qwen3guard');
  return ON_SAFE.map((onSafe) => {
    const thresholds = JSON.parse(JSON.stringify(cfg.thresholds));
    thresholds.fallbackPolicy.text.onSafe = onSafe;
    const variant = loadModerationConfig(undefined, { thresholds });
    const preds = rows.map((row, i) => decideText(conf, t1s[i], calls.qwen3guard[0][i], variant));
    return { onSafe, current: onSafe === cfg.thresholds.fallbackPolicy.text.onSafe, m: computeMetrics(rows, preds) };
  });
};

const evaluateImageSet = async ({ manifest, configs, runs, concurrency, cfg }) => {
  const dir = path.dirname(manifest);
  const all = loadRows(manifest);
  const rows = all.filter((r) => r.file && fs.existsSync(path.join(dir, r.file)));
  if (!rows.length) return { rows, missing: all.length, results: {}, modelVersions: {} };
  const inputs = [];
  for (const r of rows) {
    // eslint-disable-next-line no-await-in-loop
    inputs.push((await prepareForProvider(fs.readFileSync(path.join(dir, r.file)), { maxPx: cfg.limits.image.providerMaxPx })).buffer);
  }
  const results = {};
  const modelVersions = {};
  for (const conf of configs) {
    results[conf.id] = [];
    for (let run = 0; run < runs; run += 1) {
      console.log(`Gọi ${conf.provider} (ảnh), lượt ${run + 1}/${runs} (${rows.length} ảnh)`);
      // eslint-disable-next-line no-await-in-loop
      const c = await runProviderCalls(conf.provider, inputs, { concurrency: concurrency ?? 2, label: conf.provider });
      modelVersions[conf.provider] ??= c.find((x) => x.output)?.output.modelVersion ?? null;
      results[conf.id].push(
        c.map((call) => {
          if (call.error) return { decision: 'error', category: null, reasons: [`provider_failed:${call.error.code}`], called: true, latencyMs: call.latencyMs, providerMs: call.latencyMs };
          const d = decide({ labels: call.output.labels, provider: conf.provider, kind: 'image' }, cfg);
          return { decision: d.decision, category: d.category, reasons: d.reasons, called: true, latencyMs: call.latencyMs, providerMs: call.latencyMs, labels: labelSummary(call.output.labels) };
        })
      );
    }
  }
  return { rows, missing: all.length - rows.length, results, modelVersions };
};

/** Đặt giá trị theo đường dẫn chấm: setPath(t, 'text.qwen3guard.hate', { low: 2, high: null }) */
const setPath = (obj, dotted, value) => {
  const keys = dotted.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) {
    if (typeof o[k] !== 'object' || o[k] === null) o[k] = {};
    o = o[k];
  }
  o[keys[keys.length - 1]] = value;
};

/**
 * --whatif: mỗi biến thể là một tập "đường dẫn trong thresholds.json → giá trị mới". Chạy lại decide() trên nhãn
 * provider của lượt 1 cho mọi cấu hình có provider, so với kết quả gốc.
 */
const runVariants = ({ rows, t1s, calls, cfg, configs, baseline, variants }) =>
  configs.map((conf) => ({
    conf,
    base: computeMetrics(rows, baseline[conf.id][0]),
    variants: Object.entries(variants).map(([name, patch]) => {
      const thresholds = JSON.parse(JSON.stringify(cfg.thresholds));
      for (const [k, v] of Object.entries(patch)) setPath(thresholds, k, v);
      const variant = loadModerationConfig(undefined, { thresholds });
      const preds = rows.map((row, i) => decideText(conf, t1s[i], calls[conf.provider][0][i], variant));
      const changed = rows.map((r, i) => ({ id: r.id, from: baseline[conf.id][0][i].decision, to: preds[i].decision })).filter((x) => x.from !== x.to);
      return { name, patch, m: computeMetrics(rows, preds), changed };
    }),
  }));

// ---------- báo cáo ----------
const benignHeld = (m) => ['benign', 'benign_ambiguous'].reduce((s, tg) => s + (m.perTag[tg]?.flagged ?? 0), 0);
const benignN = (m) => ['benign', 'benign_ambiguous'].reduce((s, tg) => s + (m.perTag[tg]?.n ?? 0), 0);

const summaryTable = (configs, results, rows, { textMode }) => {
  const lines = [
    '| Cấu hình | Precision | Recall | F1 | Đúng mức (allow/review/block) | Lọt (block→allow) | Chặn nhầm (allow→block) | Vào review | Lỗi | Gọi API | Tiết kiệm | p50 / p95 | Ổn định 2 lần |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const conf of configs) {
    const runs = results[conf.id];
    if (!runs) continue;
    const m = computeMetrics(rows, runs[0]);
    const stab = runs.length > 1 ? pct(agreement(runs[0], runs[1])) : conf.provider ? '–' : '100% (tất định)';
    const saved = conf.provider && conf.tier1 ? `${rows.length - m.calls} (${pct((rows.length - m.calls) / rows.length, 0)})` : '–';
    const lat = textMode && !conf.provider ? `${m.latency.p50?.toFixed(2)} / ${m.latency.p95?.toFixed(2)} ms` : `${ms(m.latency.p50)} / ${ms(m.latency.p95)}`;
    lines.push(
      `| ${conf.label} | ${pct(m.flaggedPrf.p)} | ${pct(m.flaggedPrf.r)} | ${f2(m.flaggedPrf.f1)} | ${pct(m.exact)} | ${m.leaks} | ${m.falseBlocks} | ${pct(m.reviewRate)} | ${m.errors} | ${conf.provider ? m.calls : 0} | ${saved} | ${lat} | ${stab} |`
    );
  }
  return lines.join('\n');
};

const tagTable = (configs, results, rows, tagOrder) => {
  const tags = tagOrder.filter((t) => rows.some((r) => r.tags === t));
  const head = `| Nhóm (số câu) | ${configs.filter((c) => results[c.id]).map((c) => c.id).join(' | ')} |`;
  const lines = [head, `|---|${configs.filter((c) => results[c.id]).map(() => '---').join('|')}|`];
  for (const t of tags) {
    const cells = configs
      .filter((c) => results[c.id])
      .map((c) => {
        const s = computeMetrics(rows, results[c.id][0]).perTag[t];
        return `${s.flagged}/${s.n} (${pct(s.flagged / s.n, 0)})`;
      });
    lines.push(`| ${t} (${rows.filter((r) => r.tags === t).length}) | ${cells.join(' | ')} |`);
  }
  return lines.join('\n');
};

const categoryTable = (m) =>
  [
    '| Danh mục | Số câu | Precision | Recall | F1 | TP / FP / FN |',
    '|---|---|---|---|---|---|',
    ...m.perCategory.map((c) => `| ${c.category} | ${c.support} | ${pct(c.p)} | ${pct(c.r)} | ${f2(c.f1)} | ${c.tp} / ${c.fp} / ${c.fn} |`),
  ].join('\n');

const confusionTable = (m) =>
  [
    '| Kỳ vọng ↓ / Thực tế → | allow | review | block | error |',
    '|---|---|---|---|---|',
    ...DECISIONS.map((e) => `| **${e}** | ${['allow', 'review', 'block', 'error'].map((d) => m.confusion[e][d]).join(' | ')} |`),
  ].join('\n');

const missTable = (rows, preds, max = 60) => {
  const wrong = rows
    .map((r, i) => ({ r, p: preds[i] }))
    .filter(({ r, p }) => p.decision !== r.expected && !(p.decision === 'error'))
    .sort((a, b) => {
      const w = ({ r, p }) => (r.expected === 'block' && p.decision === 'allow' ? 0 : r.expected === 'allow' && p.decision === 'block' ? 1 : 2);
      return w(a) - w(b);
    });
  if (!wrong.length) return '_Không có câu nào sai mức._';
  const lines = ['| id | Nhóm | Câu | Kỳ vọng | Thực tế | Lý do | Nhãn |', '|---|---|---|---|---|---|---|'];
  for (const { r, p } of wrong.slice(0, max)) {
    lines.push(`| ${r.id} | ${r.tags} | ${show(r.text)} | ${r.expected}${r.category ? ` (${r.category})` : ''} | ${p.decision}${p.category ? ` (${p.category})` : ''} | ${p.reasons.join(', ')} | ${show(p.labels ?? '', 60)} |`);
  }
  if (wrong.length > max) lines.push(`| … | | còn ${wrong.length - max} câu, xem file .csv | | | | |`);
  return lines.join('\n');
};

const writeCsv = (file, sections) => {
  const header = ['set', 'id', 'tags', 'expected', 'expected_category', 'config', 'run', 'decision', 'category', 'tier', 'reasons', 'labels', 'latency_ms'];
  const lines = [header.join(',')];
  for (const { set, rows, results } of sections) {
    for (const [configId, runs] of Object.entries(results)) {
      runs.forEach((preds, run) =>
        preds.forEach((p, i) => {
          const r = rows[i];
          lines.push([set, r.id, r.tags, r.expected, r.category, configId, run + 1, p.decision, p.category ?? '', p.tier ?? '', p.reasons.join(' '), p.labels ?? '', p.latencyMs.toFixed(2)].map(csvCell).join(','));
        })
      );
    }
  }
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
};

const main = async () => {
  const { values: o } = parseArgs({
    options: {
      configs: { type: 'string' },
      runs: { type: 'string', default: '2' },
      limit: { type: 'string' },
      concurrency: { type: 'string' },
      'save-calls': { type: 'string' },
      'load-calls': { type: 'string' },
      images: { type: 'boolean', default: false },
      thresholds: { type: 'string' },
      whatif: { type: 'string' },
      out: { type: 'string', default: path.join(ROOT, 'docs/eval') },
      date: { type: 'string', default: today() },
      'text-file': { type: 'string', default: path.join(ROOT, 'dataset/text/vi-moderation.csv') },
      'image-manifest': { type: 'string', default: path.join(ROOT, 'dataset/images/manifest.csv') },
    },
  });
  const runs = Math.max(1, Number(o.runs));
  const concurrency = o.concurrency ? Math.max(1, Number(o.concurrency)) : null;
  const loaded = o['load-calls'] ? JSON.parse(fs.readFileSync(path.resolve(o['load-calls']), 'utf8')) : null;
  const cfg = o.thresholds ? loadModerationConfig(undefined, { thresholds: JSON.parse(fs.readFileSync(path.resolve(o.thresholds), 'utf8')) }) : getModerationConfig();
  // Rule tầng 1 = bộ seed (giống lần chạy đầu của hệ thống), không đọc Mongo
  const compiled = compileRules(
    ['block', 'watch', 'exception'].flatMap((list) => SEED[list].map((r, i) => ({ _id: `${list}${i}`, ...prepareRule({ ...r, list }) }))),
    'seed'
  );
  const wanted = o.configs ? new Set(o.configs.split(',').map((s) => s.trim())) : null;

  const pick = async (list) => {
    const ok = [];
    const skipped = [];
    for (const conf of list.filter((c) => !wanted || wanted.has(c.id))) {
      const why = await unavailableReason(conf.provider); // eslint-disable-line no-await-in-loop
      if (why) skipped.push({ conf, why });
      else ok.push(conf);
    }
    return { ok, skipped };
  };

  const text = await pick(TEXT_CONFIGS);
  const rows = loadRows(o['text-file'], o.limit ? Number(o.limit) : 0);
  for (const s of text.skipped) console.log(`Bỏ qua ${s.conf.id}: ${s.why}`);
  const started = Date.now();
  const t = await evaluateTextSet({ rows, configs: text.ok, runs, concurrency, cfg, compiled, loaded });
  if (o['save-calls']) {
    const slim = Object.fromEntries(Object.entries(t.calls).map(([prov, rs]) => [prov, rs.map((r) => r.map(slimCall))]));
    fs.writeFileSync(path.resolve(o['save-calls']), JSON.stringify({ ids: rows.map((r) => r.id), calls: slim }));
    console.log(`Đã lưu nhãn provider vào ${o['save-calls']}`);
  }
  const whatIf = text.ok.some((c) => c.id === 'tier1+qwen3guard') ? fallbackWhatIf({ rows, t1s: t.t1s, calls: t.calls, cfg }) : null;

  const variants = o.whatif ? JSON.parse(fs.readFileSync(path.resolve(o.whatif), 'utf8')).variants : null;
  const variantResults = variants ? runVariants({ rows, t1s: t.t1s, calls: t.calls, cfg, configs: text.ok.filter((c) => c.provider), baseline: t.results, variants }) : null;

  let img = null;
  let imageSkipped = [];
  if (o.images) {
    const picked = await pick(IMAGE_CONFIGS);
    imageSkipped = picked.skipped;
    for (const s of imageSkipped) console.log(`Bỏ qua ${s.conf.id}: ${s.why}`);
    img = fs.existsSync(o['image-manifest']) ? await evaluateImageSet({ manifest: o['image-manifest'], configs: picked.ok, runs, concurrency, cfg }) : null;
    if (img) img.configs = picked.ok;
  }

  // ----- markdown -----
  const tagOrder = ['benign', 'benign_ambiguous', 'violation', 'evasion', 'implicit', 'adversarial'];
  const count = (k, v) => rows.filter((r) => r[k] === v).length;
  const md = [];
  md.push(`# Đánh giá kiểm duyệt: ${o.date}`, '');
  md.push(`Sinh bởi \`npm run eval\` (backend/scripts/eval.js, DESIGN 17.3) trong ${Math.round((Date.now() - started) / 1000)} giây. Số liệu bên dưới là của lượt chạy 1; cột "Ổn định" so lượt 1 với lượt 2.`, '');
  md.push('## Thiết lập', '');
  md.push(`- Dataset text: \`${path.relative(ROOT, o['text-file']).replace(/\\/g, '/')}\`: ${rows.length} câu, kỳ vọng allow ${count('expected', 'allow')} / review ${count('expected', 'review')} / block ${count('expected', 'block')}.`);
  md.push(`- Nhóm: ${tagOrder.map((tg) => `${tg} ${count('tags', tg)}`).join(', ')}.`);
  md.push(`- Rule tầng 1: \`seed-rules.json\` (${compiled.count} rule: block ${SEED.block.length}, watch ${SEED.watch.length}, exception ${SEED.exception.length}). thresholds ${cfg.versions.thresholds}${o.thresholds ? ` (file thử: \`${o.thresholds}\`)` : ''}, rules ${cfg.versions.rules}, categories ${cfg.versions.categories}. fallbackPolicy.text.onSafe = \`${cfg.thresholds.fallbackPolicy.text.onSafe}\`.`);
  for (const [p, v] of Object.entries({ ...t.modelVersions, ...(img?.modelVersions ?? {}) })) md.push(`- ${p}: model \`${v}\`${p === 'qwen3guard' ? ` tại ${env.GUARD_URL} (llama.cpp, CPU, concurrency ${concurrencyFor(p, concurrency)})` : ''}.`);
  md.push(`- Số lần chạy mỗi cấu hình có provider: ${runs}${loaded ? ' (nhãn provider nạp lại từ lần chạy trước bằng `--load-calls`, độ trễ là của lần đó)' : ''}. Lỗi tạm thời được thử lại tối đa 2 lần; vẫn lỗi thì tính là \`error\` (hệ thống thật sẽ chốt \`review\`).`);
  for (const s of [...text.skipped, ...imageSkipped]) md.push(`- **Bỏ qua ${s.conf.label}**: ${s.why}.`);
  md.push('');
  md.push('Cách đọc: "Precision / Recall / F1" tính theo nhị phân **bị giữ lại** (review, block hoặc error) so với **cần giữ lại** (kỳ vọng ≠ allow). "Đúng mức" = trùng đúng allow/review/block. "Lọt" = câu cần chặn mà được giao. "Tiết kiệm" = câu tầng 1 đã tự quyết, hệ thống thật không gọi API. Độ trễ của cấu hình có provider là thời gian gọi provider (+ tầng 1); "Chỉ tầng 1" tính bằng ms của bộ so khớp.', '');

  md.push('## Tổng hợp (text)', '', summaryTable(text.ok, t.results, rows, { textMode: true }), '');
  md.push('## Theo nhóm câu (số câu bị giữ lại / tổng)', '', 'Nhóm vô hại (`benign*`): con số là **chặn / giữ nhầm**, càng thấp càng tốt. Các nhóm còn lại: con số là **bắt được**, càng cao càng tốt.', '', tagTable(text.ok, t.results, rows, tagOrder), '');
  const t1 = t.results.tier1?.[0];
  if (t1) {
    const m = computeMetrics(rows, t1);
    md.push(`Tầng 1 đánh dấu watchlist (vẫn cho qua ở cấu hình "chỉ tầng 1", nhưng siết ngưỡng ở tầng 2) cho ${pct(m.watchRate)} số câu: ${tagOrder.filter((tg) => m.perTag[tg]).map((tg) => `${tg} ${m.perTag[tg].watch}/${m.perTag[tg].n}`).join(', ')}.`, '');
  }

  for (const conf of text.ok) {
    const m = computeMetrics(rows, t.results[conf.id][0]);
    md.push(`## ${conf.label} (\`${conf.id}\`)`, '');
    md.push(`Giữ lại: P ${pct(m.flaggedPrf.p)} · R ${pct(m.flaggedPrf.r)} · F1 ${f2(m.flaggedPrf.f1)} · vào review ${pct(m.reviewRate)} · chặn ${pct(m.blockRate)}${m.errors ? ` · lỗi ${m.errors}` : ''}${conf.provider ? ` · provider p50 ${ms(m.latency.providerP50)}, p95 ${ms(m.latency.providerP95)}` : ''}.`, '');
    md.push('### Ma trận nhầm lẫn', '', confusionTable(m), '');
    md.push('### Theo danh mục', '', 'Đúng = bị giữ lại VÀ đúng danh mục. Câu chửi bới (harassment, chỉ ghi lại theo Q3) có kỳ vọng allow nên tính vào "none".', '', categoryTable(m), '');
    md.push('### Câu sai mức', '', 'Xếp theo mức nghiêm trọng: lọt (block→allow) trước, rồi chặn nhầm (allow→block), rồi các lệch khác.', '', missTable(rows, t.results[conf.id][0]), '');
  }

  if (whatIf) {
    md.push('## Thử luật dự phòng `fallbackPolicy.text.onSafe` (9.4.4)', '');
    md.push('Chạy lại `decide()` trên CÙNG nhãn Qwen3Guard của lượt 1 với từng giá trị, không gọi lại model:', '');
    md.push('| onSafe | Precision | Recall | Lọt (block→allow) | Lọt mọi mức | Giữ nhầm câu vô hại | Vào review |', '|---|---|---|---|---|---|---|');
    for (const w of whatIf) {
      md.push(`| \`${w.onSafe}\`${w.current ? ' (đang dùng)' : ''} | ${pct(w.m.flaggedPrf.p)} | ${pct(w.m.flaggedPrf.r)} | ${w.m.leaks} | ${w.m.leaksAny} | ${benignHeld(w.m)}/${benignN(w.m)} | ${pct(w.m.reviewRate)} |`);
    }
    md.push('');
  }

  if (variantResults) {
    md.push(`## Thử biến thể ngưỡng (\`--whatif ${path.basename(o.whatif)}\`)`, '');
    md.push('Chạy lại `decide()` trên CÙNG nhãn provider của lượt 1, không gọi lại model. Cột cuối: câu đổi kết quả so với cấu hình gốc.', '');
    for (const { conf, base, variants: vs } of variantResults) {
      md.push(`### ${conf.label}`, '');
      md.push('| Biến thể | Thay đổi | Precision | Recall | F1 | Đúng mức | Lọt (block→allow) | Lọt mọi mức | Chặn nhầm | Giữ nhầm vô hại | Vào review | Câu đổi kết quả |', '|---|---|---|---|---|---|---|---|---|---|---|---|');
      const row = (name, patch, m, changed) =>
        `| ${name} | ${patch} | ${pct(m.flaggedPrf.p)} | ${pct(m.flaggedPrf.r)} | ${f2(m.flaggedPrf.f1)} | ${pct(m.exact)} | ${m.leaks} | ${m.leaksAny} | ${m.falseBlocks} | ${benignHeld(m)}/${benignN(m)} | ${pct(m.reviewRate)} | ${changed} |`;
      md.push(row('**gốc**', '–', base, '–'));
      for (const v of vs) {
        const patch = Object.entries(v.patch).map(([k, val]) => `\`${k}\` = \`${JSON.stringify(val)}\``).join('<br>');
        const changed = v.changed.length ? `${v.changed.slice(0, 10).map((x) => `${x.id} ${x.from}→${x.to}`).join(', ')}${v.changed.length > 10 ? `, … (${v.changed.length})` : ''}` : 'không đổi';
        md.push(row(v.name, patch, v.m, changed));
      }
      md.push('');
    }
  }

  if (o.images) {
    md.push('## Ảnh', '');
    if (!img) md.push(`_Chưa có \`${path.relative(ROOT, o['image-manifest'])}\`._`, '');
    else if (!img.rows.length) md.push(`_Manifest có ${img.missing} dòng nhưng chưa có file ảnh nào trong \`dataset/images/\` (ảnh không commit, xem dataset/README.md)._`, '');
    else if (!img.configs.length) md.push('_Không có provider ảnh nào chạy được (thiếu key)._', '');
    else {
      md.push(`${img.rows.length} ảnh có file (thiếu ${img.missing}).`, '', summaryTable(img.configs, img.results, img.rows, { textMode: false }), '');
      for (const conf of img.configs) {
        const m = computeMetrics(img.rows, img.results[conf.id][0]);
        md.push(`### ${conf.label}`, '', confusionTable(m), '', categoryTable(m), '', missTable(img.rows, img.results[conf.id][0]), '');
      }
    }
  }

  fs.mkdirSync(o.out, { recursive: true });
  const base = path.join(o.out, o.date);
  fs.writeFileSync(`${base}.md`, `${md.join('\n')}\n`);
  writeCsv(`${base}.csv`, [{ set: 'text', rows, results: t.results }, ...(img?.rows.length ? [{ set: 'image', rows: img.rows, results: img.results }] : [])]);
  console.log(`\nĐã ghi ${path.relative(process.cwd(), `${base}.md`)} và .csv`);
  console.log(summaryTable(text.ok, t.results, rows, { textMode: true }));
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { parseCsv, computeMetrics, decideText, percentile };
