// OpenAI Moderation: provider text CHÍNH (DESIGN 11.3). POST /v1/moderations, model ghim phiên bản.
// Chỉ đọc category_scores (0–1). KHÔNG dùng `flagged` / `categories` vì đó là ngưỡng của OpenAI;
// hệ thống so ngưỡng riêng trong thresholds.json (decide.js).
const { ProviderError } = require('./errors');
const { requestJson, makeLabel } = require('./http');

const NAME = 'openai';

/** Danh mục OpenAI → danh mục chung (11.3) */
const CATEGORY_MAP = {
  sexual: 'sexual',
  'sexual/minors': 'sexual',
  violence: 'violence',
  'harassment/threatening': 'violence',
  'violence/graphic': 'gore',
  hate: 'hate',
  'hate/threatening': 'hate',
  'self-harm': 'self_harm',
  'self-harm/intent': 'self_harm',
  'self-harm/instructions': 'self_harm',
  illicit: 'drugs',
  'illicit/violent': 'weapons',
  harassment: 'harassment',
};

// Điểm nhỏ hơn mức này không ghi vào result (OpenAI trả cả 13 danh mục, đa số ~1e-5). Thấp hơn mọi ngưỡng
// thấp trong thresholds.json nên không ảnh hưởng quyết định.
const RECORD_MIN = 0.01;

/**
 * Nhãn lạ (OpenAI thêm danh mục mới) → map theo nhãn cha (phần trước dấu "/"). Không có cha → unmapped (9.7).
 * @returns {{ labels: object[], unmapped: string[] }}
 */
const mapScores = (scores) => {
  const labels = [];
  const unmapped = [];
  for (const [raw, score] of Object.entries(scores ?? {})) {
    if (typeof score !== 'number' || !Number.isFinite(score)) continue;
    const category = CATEGORY_MAP[raw] ?? CATEGORY_MAP[raw.split('/')[0]] ?? null;
    if (!category) {
      unmapped.push(raw);
      continue;
    }
    if (score < RECORD_MIN) continue;
    labels.push(makeLabel({ category, rawLabel: raw, parentLabel: raw.includes('/') ? raw.split('/')[0] : null, rawScore: score, scale: '0-1' }));
  }
  return { labels, unmapped };
};

/**
 * @param {{ apiKey: string, model: string, baseUrl?: string, fetchImpl?: Function }} opts
 */
const createOpenAIProvider = ({ apiKey, model, baseUrl = 'https://api.openai.com/v1', fetchImpl = fetch }) => {
  if (!apiKey) throw new Error('MOD_TEXT_PRIMARY=openai nhưng OPENAI_API_KEY trống');
  return {
    name: NAME,
    moderateText: async (text, { signal } = {}) => {
      const started = Date.now();
      const { json } = await requestJson(
        fetchImpl,
        `${baseUrl.replace(/\/$/, '')}/moderations`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model, input: text }),
          signal,
        },
        { provider: NAME }
      );
      const r = json?.results?.[0];
      if (!r || typeof r.category_scores !== 'object') {
        throw new ProviderError('INVALID_OUTPUT', 'openai: response thiếu results[0].category_scores', { provider: NAME });
      }
      const { labels, unmapped } = mapScores(r.category_scores);
      return {
        provider: NAME,
        modelVersion: json.model ?? model,
        labels,
        unmapped,
        units: 1,
        latencyMs: Date.now() - started,
        raw: { id: json.id ?? null, flagged: r.flagged ?? null },
      };
    },
  };
};

module.exports = { createOpenAIProvider, mapScores, CATEGORY_MAP };
