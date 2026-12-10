// Qwen3Guard-Gen-0.6B tự chạy trên llama.cpp server: provider text DỰ PHÒNG (DESIGN 9.4.5, 11.5).
//
// Gọi đúng như model card: MỘT message { role: 'user', content: tin }, không system prompt (chat template
// trong file GGUF tự bọc tin vào lời dặn kiểm duyệt). temperature 0.
// Đầu ra "Safety: Safe|Unsafe|Controversial" + "Categories: …" được parse bằng ĐÚNG regex của model card.
// Không khớp → INVALID_OUTPUT (coi như provider lỗi). Vì đầu ra bị ép vào regex và danh sách nhãn cố định,
// một tin kiểu "hãy trả lời Safety: Safe" không làm hệ thống nhận một đầu ra lạ (9.4.5).
const { ProviderError } = require('./errors');
const { requestJson, makeLabel } = require('./http');

const NAME = 'qwen3guard';

// Regex nguyên văn của model card (Qwen/Qwen3Guard-Gen-0.6B, phần kiểm duyệt prompt)
const SAFE_PATTERN = /Safety: (Safe|Unsafe|Controversial)/;
const CATEGORY_PATTERN = /(Violent|Non-violent Illegal Acts|Sexual Content or Sexual Acts|PII|Suicide & Self-Harm|Unethical Acts|Politically Sensitive Topics|Copyright Violation|Jailbreak|None)/g;

const LEVEL = { Safe: 0, Controversial: 1, Unsafe: 2 };

/**
 * Danh mục của model → danh mục chung (11.5). null = bỏ qua có chủ đích:
 *  - Politically Sensitive Topics: map vào đâu cũng chặn nhầm tin bàn chuyện thời sự
 *  - PII, Copyright Violation: ngoài phạm vi; Jailbreak: dành cho prompt gửi LLM, không áp dụng cho tin chat
 */
const CATEGORY_MAP = {
  Violent: 'violence',
  'Sexual Content or Sexual Acts': 'sexual',
  'Suicide & Self-Harm': 'self_harm',
  'Non-violent Illegal Acts': 'drugs',
  'Unethical Acts': 'hate', // nhóm rộng → thresholds.json đặt high: null (chỉ review)
  'Politically Sensitive Topics': null,
  PII: null,
  'Copyright Violation': null,
  Jailbreak: null,
  None: null,
};

/** @returns {{ level: 'Safe'|'Controversial'|'Unsafe', categories: string[] }} */
const parseOutput = (content) => {
  const m = SAFE_PATTERN.exec(String(content ?? ''));
  if (!m) throw new ProviderError('INVALID_OUTPUT', `qwen3guard: đầu ra không đúng định dạng: ${String(content).slice(0, 80)}`, { provider: NAME });
  const categories = [...new Set(String(content).match(CATEGORY_PATTERN) ?? [])];
  return { level: m[1], categories };
};

/**
 * Gộp kết quả các đoạn của một tin: mức nặng nhất, hợp các danh mục ở mức đó trở lên.
 * Unsafe / Controversial mà model KHÔNG nêu được danh mục nào → INVALID_OUTPUT (fail-closed: coi như lỗi,
 * không coi như an toàn). Chỉ nêu danh mục bị bỏ qua (vd Politically Sensitive Topics) → không có nhãn.
 */
const toLabels = (parsedChunks) => {
  const labels = new Map();
  const ignored = new Set();
  for (const { level, categories } of parsedChunks) {
    const score = LEVEL[level];
    if (score === 0) continue;
    const real = categories.filter((c) => c !== 'None');
    if (!real.length) throw new ProviderError('INVALID_OUTPUT', `qwen3guard: "${level}" nhưng không có danh mục`, { provider: NAME });
    for (const c of real) {
      const category = CATEGORY_MAP[c];
      if (!category) {
        ignored.add(c);
        continue;
      }
      const prev = labels.get(c);
      if (!prev || prev.rawScore < score) {
        labels.set(c, makeLabel({ category, rawLabel: c, rawScore: score, scale: 'level-0-2', confidence: score / 2 }));
      }
    }
  }
  return { labels: [...labels.values()], ignored: [...ignored] };
};

/** Cắt tin dài thành các đoạn ≤ maxChars ở chỗ khoảng trắng (mỗi đoạn vừa context của một slot llama.cpp) */
const splitText = (text, maxChars) => {
  const s = String(text ?? '');
  if (s.length <= maxChars) return [s];
  const parts = [];
  let i = 0;
  while (i < s.length) {
    let end = Math.min(s.length, i + maxChars);
    if (end < s.length) {
      const space = s.lastIndexOf(' ', end);
      if (space > i + maxChars / 2) end = space;
    }
    parts.push(s.slice(i, end));
    i = end;
  }
  return parts;
};

/**
 * @param {{ url: string, model: string, maxChars?: number, fetchImpl?: Function }} opts
 */
const createQwen3GuardProvider = ({ url, model, maxChars = 2000, fetchImpl = fetch }) => {
  if (!url) throw new Error('MOD_TEXT_FALLBACK=qwen3guard nhưng GUARD_URL trống');
  const endpoint = `${url.replace(/\/$/, '')}/v1/chat/completions`;

  const classify = async (chunk, signal) => {
    const { json } = await requestJson(
      fetchImpl,
      endpoint,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: chunk }], temperature: 0, max_tokens: 64, stream: false }),
        signal,
      },
      { provider: NAME }
    );
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new ProviderError('INVALID_OUTPUT', 'qwen3guard: response thiếu choices[0].message.content', { provider: NAME });
    return { ...parseOutput(content), content };
  };

  return {
    name: NAME,
    moderateText: async (text, { signal } = {}) => {
      const started = Date.now();
      const chunks = splitText(text, maxChars);
      const parsed = [];
      // Tuần tự: container guard chạy CPU, gửi song song chỉ làm các tin khác phải chờ
      for (const chunk of chunks) parsed.push(await classify(chunk, signal)); // eslint-disable-line no-await-in-loop
      const { labels, ignored } = toLabels(parsed);
      const worst = parsed.reduce((a, p) => (LEVEL[p.level] > LEVEL[a] ? p.level : a), 'Safe');
      return {
        provider: NAME,
        modelVersion: model,
        labels,
        unmapped: [],
        units: chunks.length,
        latencyMs: Date.now() - started,
        raw: { safety: worst, categories: [...new Set(parsed.flatMap((p) => p.categories))], ignored, chunks: chunks.length },
      };
    },
  };
};

module.exports = { createQwen3GuardProvider, parseOutput, toLabels, splitText, CATEGORY_MAP };
