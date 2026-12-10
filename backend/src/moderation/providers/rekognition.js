// Amazon Rekognition DetectModerationLabels: provider ảnh CHÍNH (DESIGN 11.2). Taxonomy 3 cấp, điểm 0–100.
//
// Gửi bytes (không dùng S3Object) để chạy được cả khi file nằm trên S3 giả lập. MinConfidence = ngưỡng thấp
// nhỏ nhất trong cấu hình: mặc định của API là 50, để nguyên thì mất nhãn ở vùng review thấp hơn.
const { DetectModerationLabelsCommand, RekognitionClient } = require('@aws-sdk/client-rekognition');
const { ProviderError } = require('./errors');
const { makeLabel } = require('./http');

const NAME = 'rekognition';

/**
 * Nhãn → danh mục chung. Map theo nhãn CỤ THỂ NHẤT có trong response; nhãn không có trong bảng thì kế thừa
 * mapping của nhãn cha. `null` = bỏ qua có chủ đích (không tính là unmapped).
 */
const LABEL_MAP = {
  // L1 (chỉ dùng khi response không có nhãn con nào cụ thể hơn)
  Explicit: 'sexual',
  'Non-Explicit Nudity of Intimate parts and Kissing': 'suggestive',
  'Swimwear or Underwear': 'suggestive',
  Violence: 'violence',
  'Visually Disturbing': 'gore',
  'Drugs & Tobacco': 'drugs',
  Alcohol: 'alcohol',
  'Rude Gestures': 'rude_gesture',
  Gambling: 'gambling',
  'Hate Symbols': 'hate',
  // L2
  'Explicit Nudity': 'sexual',
  'Explicit Sexual Activity': 'sexual',
  'Sex Toys': 'sexual',
  'Non-Explicit Nudity': 'suggestive',
  'Obstructed Intimate Parts': 'suggestive',
  'Kissing on the Lips': null,
  'Female Swimwear or Underwear': 'suggestive',
  'Male Swimwear or Underwear': 'suggestive',
  Weapons: 'weapons',
  'Graphic Violence': 'violence',
  'Death and Emaciation': 'gore',
  Crashes: 'gore',
  Products: 'drugs',
  'Drugs & Tobacco Paraphernalia & Use': 'drugs',
  'Alcohol Use': 'alcohol',
  'Alcoholic Beverages': 'alcohol',
  'Middle Finger': 'rude_gesture',
  'Nazi Party': 'hate',
  'White Supremacy': 'hate',
  Extremist: 'terrorism', // tín hiệu trực tiếp cho "khủng bố" (11.6)
  // L3
  'Weapon Violence': 'violence',
  'Physical Violence': 'violence',
  'Self-Harm': 'self_harm',
  'Blood & Gore': 'gore',
  'Explosions and Blasts': 'violence', // + tín hiệu cho luật tổ hợp terrorism (rules.json)
  'Emaciated Bodies': 'gore',
  Corpses: 'gore',
  'Air Crash': 'gore', // labelOverrides: chỉ review
  Pills: 'drugs', // labelOverrides: chỉ review
  Smoking: 'tobacco',
  Drinking: 'alcohol',
};

/**
 * @param {Array<{ Name: string, ParentName?: string, Confidence: number, TaxonomyLevel?: number }>} moderationLabels
 * @returns {{ labels: object[], unmapped: string[] }}
 */
const mapLabels = (moderationLabels = []) => {
  const byName = new Map(moderationLabels.map((l) => [l.Name, l]));
  const parentsWithChild = new Set(moderationLabels.map((l) => l.ParentName).filter(Boolean));
  const resolve = (name, seen = new Set()) => {
    if (Object.hasOwn(LABEL_MAP, name)) return { found: true, category: LABEL_MAP[name] };
    const parent = byName.get(name)?.ParentName;
    if (!parent || seen.has(parent)) return { found: false, category: null };
    seen.add(name);
    return resolve(parent, seen);
  };

  const labels = [];
  const unmapped = [];
  for (const l of moderationLabels) {
    // Nhãn cha đã có nhãn con cụ thể hơn trong response → nhãn con quyết định
    if (parentsWithChild.has(l.Name)) continue;
    let r = resolve(l.Name);
    // Nhãn lạ mà cha không có trong response: thử thẳng ParentName
    if (!r.found && l.ParentName && Object.hasOwn(LABEL_MAP, l.ParentName)) r = { found: true, category: LABEL_MAP[l.ParentName] };
    if (!r.found) {
      unmapped.push(l.Name);
      continue;
    }
    if (!r.category) continue;
    labels.push(
      makeLabel({ category: r.category, rawLabel: l.Name, parentLabel: l.ParentName || null, rawScore: l.Confidence, scale: '0-100', confidence: l.Confidence / 100 })
    );
  }
  return { labels, unmapped };
};

const AUTH_ERRORS = ['AccessDeniedException', 'UnrecognizedClientException', 'InvalidSignatureException', 'ExpiredTokenException', 'InvalidClientTokenId', 'CredentialsProviderError'];
const RATE_ERRORS = ['ThrottlingException', 'ProvisionedThroughputExceededException', 'LimitExceededException'];
const INPUT_ERRORS = ['InvalidImageFormatException', 'ImageTooLargeException', 'InvalidParameterException'];

/** Lỗi SDK → ProviderError */
const toProviderError = (error) => {
  if (error instanceof ProviderError) return error;
  const name = error?.name ?? '';
  const httpStatus = error?.$metadata?.httpStatusCode ?? null;
  const msg = `rekognition: ${name}${error?.message ? ` ${error.message}` : ''}`;
  if (name === 'AbortError' || name === 'TimeoutError') return new ProviderError('TIMEOUT', msg, { provider: NAME, httpStatus });
  if (RATE_ERRORS.includes(name)) return new ProviderError('RATE_LIMITED', msg, { provider: NAME, httpStatus, retryAfterMs: 1000 });
  if (AUTH_ERRORS.includes(name)) return new ProviderError('AUTH', msg, { provider: NAME, httpStatus });
  if (INPUT_ERRORS.includes(name)) return new ProviderError('INVALID_INPUT', msg, { provider: NAME, httpStatus });
  return new ProviderError('UNAVAILABLE', msg, { provider: NAME, httpStatus });
};

/** Ngưỡng thấp nhỏ nhất của Rekognition trong thresholds.json (gồm cả labelOverrides) */
const minConfidenceFrom = (cfg) => {
  const lows = [
    ...Object.values(cfg.thresholds.image.rekognition ?? {}).map((t) => t.low),
    ...Object.entries(cfg.thresholds.labelOverrides ?? {})
      .filter(([k]) => k.startsWith(`${NAME}:`))
      .map(([, t]) => t.low),
  ].filter((v) => typeof v === 'number');
  return lows.length ? Math.min(...lows) : 50;
};

/**
 * @param {{ region?: string, accessKeyId?: string, secretAccessKey?: string, minConfidence: number, client?: object }} opts
 */
const createRekognitionProvider = ({ region, accessKeyId, secretAccessKey, minConfidence, client }) => {
  if (!client && (!accessKeyId || !secretAccessKey)) {
    throw new Error('MOD_IMAGE_PRIMARY=rekognition nhưng REKOGNITION_ACCESS_KEY_ID / REKOGNITION_SECRET_ACCESS_KEY trống');
  }
  // Credentials riêng, tách khỏi S3: dùng được S3 giả lập + Rekognition thật cùng lúc (DESIGN 20)
  const rek = client ?? new RekognitionClient({ region, credentials: { accessKeyId, secretAccessKey }, maxAttempts: 1 });

  return {
    name: NAME,
    moderateImage: async (buffer, { signal } = {}) => {
      const started = Date.now();
      let res;
      try {
        res = await rek.send(new DetectModerationLabelsCommand({ Image: { Bytes: buffer }, MinConfidence: minConfidence }), { abortSignal: signal });
      } catch (error) {
        throw toProviderError(error);
      }
      if (!Array.isArray(res?.ModerationLabels)) throw new ProviderError('INVALID_OUTPUT', 'rekognition: response thiếu ModerationLabels', { provider: NAME });
      const { labels, unmapped } = mapLabels(res.ModerationLabels);
      return {
        provider: NAME,
        modelVersion: res.ModerationModelVersion ?? null,
        labels,
        unmapped,
        units: 1,
        latencyMs: Date.now() - started,
        // Hoạt hình / tranh vẽ: hướng mở rộng là nâng ngưỡng gore / violence cho loại nội dung này (11.2)
        context: { contentTypes: (res.ContentTypes ?? []).map((c) => ({ name: c.Name, confidence: c.Confidence })) },
        raw: null,
      };
    },
  };
};

module.exports = { createRekognitionProvider, mapLabels, toProviderError, minConfidenceFrom, LABEL_MAP };
