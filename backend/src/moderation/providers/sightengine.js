// Sightengine: provider ảnh DỰ PHÒNG (DESIGN 11.4). Một request, 7 model, điểm 0–1.
// Gói free có giới hạn operation/ngày: đủ cho vai dự phòng, không đủ chạy cả video. Lỗi trả dạng
// { status: 'failure', error: { type, code, message } }.
const { ProviderError } = require('./errors');
const { errorFromStatus, errorFromException, makeLabel } = require('./http');

const NAME = 'sightengine';
const MODELS = 'nudity-2.1,weapon,gore-2.0,violence,offensive-2.0,self-harm,recreational_drug';

/** Đường dẫn trong response → danh mục chung (11.4) */
const FIELD_MAP = [
  ['nudity.sexual_activity', 'sexual'],
  ['nudity.sexual_display', 'sexual'],
  ['nudity.erotica', 'sexual'],
  ['nudity.suggestive_classes.sextoy', 'sexual'],
  ['nudity.very_suggestive', 'suggestive'],
  ['nudity.suggestive', 'suggestive'],
  ['weapon.classes.firearm', 'weapons'],
  ['weapon.classes.knife', 'weapons'],
  ['weapon.firearm_action.aiming_threat', 'violence'],
  ['violence.classes.physical_violence', 'violence'],
  ['violence.classes.firearm_threat', 'violence'],
  ['gore.prob', 'gore'],
  ['self-harm.prob', 'self_harm'],
  ['offensive.nazi', 'hate'],
  ['offensive.supremacist', 'hate'],
  ['offensive.confederate', 'hate'],
  ['offensive.terrorist', 'terrorism'],
  ['offensive.middle_finger', 'rude_gesture'],
  ['recreational_drug.prob', 'drugs'],
  // Cố ý KHÔNG map: offensive.asian_swastika (chữ Vạn ở chùa chiền Việt Nam), violence.classes.combat_sport
  // (võ thuật, boxing), weapon.classes.firearm_toy / firearm_gesture, nudity.mildly_suggestive
];

const RECORD_MIN = 0.01;

const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

const mapResponse = (json) => {
  const labels = [];
  for (const [path, category] of FIELD_MAP) {
    const score = get(json, path);
    if (typeof score !== 'number' || score < RECORD_MIN) continue;
    labels.push(makeLabel({ category, rawLabel: path, rawScore: score, scale: '0-1' }));
  }
  const context = {};
  if (json?.gore?.type) context.goreType = json.gore.type;
  if (json?.['self-harm']?.type) context.selfHarmType = json['self-harm'].type;
  return { labels, context };
};

/** { status: 'failure', error } → ProviderError */
const failureToError = (httpStatus, err = {}) => {
  const msg = `sightengine: ${err.type ?? 'error'}${err.code != null ? ` (${err.code})` : ''}${err.message ? ` ${err.message}` : ''}`;
  const opts = { provider: NAME, httpStatus };
  if (err.type === 'usage_limit') {
    // 33 = bị throttle, thử lại sau; các mã khác (hết quota, nợ hoá đơn) thử lại cũng không được
    return err.code === 33
      ? new ProviderError('RATE_LIMITED', msg, { ...opts, retryAfterMs: 1000 })
      : new ProviderError('UNAVAILABLE', msg, { ...opts, retryable: false });
  }
  if (err.type === 'credentials_error' || err.type === 'plan_error') return new ProviderError('AUTH', msg, opts);
  if (/media/.test(err.type ?? '')) return new ProviderError('INVALID_INPUT', msg, opts);
  if (httpStatus && httpStatus !== 200 && httpStatus !== 400) return errorFromStatus(httpStatus, { provider: NAME, message: err.message, badRequest: 'INVALID_INPUT' });
  // argument_error … = request của mình sai: coi như provider lỗi, không đổ cho ảnh
  return new ProviderError('UNAVAILABLE', msg, { ...opts, retryable: false });
};

/**
 * @param {{ apiUser: string, apiSecret: string, url?: string, fetchImpl?: Function }} opts
 */
const createSightengineProvider = ({ apiUser, apiSecret, url = 'https://api.sightengine.com/1.0/check.json', fetchImpl = fetch }) => {
  if (!apiUser || !apiSecret) throw new Error('MOD_IMAGE_FALLBACK=sightengine nhưng SIGHTENGINE_API_USER / SIGHTENGINE_API_SECRET trống');
  return {
    name: NAME,
    moderateImage: async (buffer, { signal } = {}) => {
      const started = Date.now();
      const form = new FormData();
      form.append('media', new Blob([buffer], { type: 'image/jpeg' }), 'image.jpg');
      form.append('models', MODELS);
      form.append('api_user', apiUser);
      form.append('api_secret', apiSecret);

      let res;
      let json = null;
      try {
        res = await fetchImpl(url, { method: 'POST', body: form, signal });
        const text = await res.text();
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      } catch (error) {
        throw errorFromException(error, NAME);
      }
      if (json?.status === 'failure') throw failureToError(res.status, json.error);
      if (!res.ok) throw errorFromStatus(res.status, { provider: NAME, retryAfter: res.headers?.get?.('retry-after'), badRequest: 'INVALID_INPUT' });
      if (json?.status !== 'success') throw new ProviderError('INVALID_OUTPUT', 'sightengine: response không có status success', { provider: NAME, httpStatus: res.status });

      const { labels, context } = mapResponse(json);
      return {
        provider: NAME,
        modelVersion: MODELS,
        labels,
        unmapped: [],
        units: json.request?.operations ?? MODELS.split(',').length,
        latencyMs: Date.now() - started,
        context,
        raw: { requestId: json.request?.id ?? null },
      };
    },
  };
};

module.exports = { createSightengineProvider, mapResponse, failureToError, MODELS, FIELD_MAP };
