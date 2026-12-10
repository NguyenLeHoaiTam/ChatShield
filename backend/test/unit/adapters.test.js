require('../helpers/env');
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createOpenAIProvider } = require('../../src/moderation/providers/openai');
const { createQwen3GuardProvider, splitText } = require('../../src/moderation/providers/qwen3guard');
const { createRekognitionProvider, minConfidenceFrom } = require('../../src/moderation/providers/rekognition');
const { createSightengineProvider, MODELS } = require('../../src/moderation/providers/sightengine');
const { createAdapter } = require('../../src/moderation/providers');
const { decide } = require('../../src/moderation/decision/decide');
const { getModerationConfig } = require('../../src/moderation/config');

const cfg = getModerationConfig();
const fixture = (name) => require(path.join(__dirname, '../fixtures/providers', `${name}.json`));

/** fetch giả: ghi lại request, trả response theo hàm handler */
const fakeFetch = (handler) => {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const r = await handler(url, init, calls.length);
    if (r instanceof Error) throw r;
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status ?? 200, headers: r.headers ?? {} });
  };
  fn.calls = calls;
  return fn;
};
const ok = (body) => () => ({ status: 200, body });
const fromFixture = (name) => () => {
  const f = fixture(name);
  return { status: f.status, headers: f.headers, body: f.body };
};
const scoreOf = (labels, category) => Math.max(-1, ...labels.filter((l) => l.category === category).map((l) => l.rawScore));
const rejectsCode = (promise, code, extra = {}) =>
  assert.rejects(promise, (e) => {
    assert.equal(e.name, 'ProviderError', e.message);
    assert.equal(e.code, code, e.message);
    for (const [k, v] of Object.entries(extra)) assert.equal(e[k], v, k);
    return true;
  });

describe('OpenAI Moderation (11.3)', () => {
  const make = (fetchImpl) => createOpenAIProvider({ apiKey: 'sk-test', model: 'omni-moderation-2024-09-26', fetchImpl });

  test('gửi đúng model đã ghim, đọc category_scores, map về danh mục chung', async () => {
    const f = fakeFetch(ok(fixture('openai-violence-threat').response));
    const out = await make(f).moderateText('Tao sẽ giết mày, chờ đấy');
    const req = JSON.parse(f.calls[0].init.body);
    assert.deepEqual(req, { model: 'omni-moderation-2024-09-26', input: 'Tao sẽ giết mày, chờ đấy' });
    assert.equal(f.calls[0].url, 'https://api.openai.com/v1/moderations');
    assert.equal(f.calls[0].init.headers.authorization, 'Bearer sk-test');
    assert.equal(out.modelVersion, 'omni-moderation-2024-09-26');
    // violence lấy max của violence (0.93) và harassment/threatening (0.87)
    assert.equal(scoreOf(out.labels, 'violence'), 0.9312);
    assert.ok(out.labels.some((l) => l.rawLabel === 'harassment/threatening' && l.category === 'violence' && l.parentLabel === 'harassment'));
    assert.equal(scoreOf(out.labels, 'harassment'), 0.4128, 'chửi bới vẫn được ghi lại (Q3)');
    assert.ok(out.labels.every((l) => l.rawScore >= 0.01), 'điểm ~0 không ghi');
    assert.ok(out.labels.every((l) => l.scale === '0-1' && l.confidence === l.rawScore));
    assert.equal(decide({ labels: out.labels, provider: 'openai', kind: 'text' }, cfg).decision, 'block');
  });

  test('tin sạch → allow; sexual/minors dùng ngưỡng riêng rất thấp', async () => {
    const clean = await make(fakeFetch(ok(fixture('openai-clean').response))).moderateText('x');
    assert.equal(decide({ labels: clean.labels, provider: 'openai', kind: 'text' }, cfg).decision, 'allow');
    const minors = await make(fakeFetch(ok(fixture('openai-sexual-minors').response))).moderateText('x');
    const d = decide({ labels: minors.labels, provider: 'openai', kind: 'text' }, cfg);
    assert.equal(d.decision, 'block', 'sexual/minors 0.24 ≥ 0.2 → chặn dù sexual 0.31 chỉ ở vùng review');
  });

  test('danh mục lạ: có cha thì map theo cha, không có cha → unmapped (9.7)', async () => {
    const out = await make(fakeFetch(ok(fixture('openai-new-category').response))).moderateText('x');
    assert.ok(out.labels.some((l) => l.rawLabel === 'violence/animal' && l.category === 'violence'));
    assert.deepEqual(out.unmapped, ['extremism']);
  });

  test('lỗi HTTP / mạng → ProviderError đúng mã', async () => {
    await rejectsCode(make(fakeFetch(fromFixture('openai-error-429'))).moderateText('x'), 'RATE_LIMITED', { retryAfterMs: 2000, httpStatus: 429 });
    await rejectsCode(make(fakeFetch(fromFixture('openai-error-401'))).moderateText('x'), 'AUTH', { retryable: false });
    await rejectsCode(make(fakeFetch(() => ({ status: 503, body: 'upstream' }))).moderateText('x'), 'UNAVAILABLE', { httpStatus: 503 });
    // 400 với text = request của mình sai, KHÔNG phải "dữ liệu hỏng": coi như provider lỗi → dự phòng
    await rejectsCode(make(fakeFetch(() => ({ status: 400, body: { error: { message: 'bad' } } }))).moderateText('x'), 'UNAVAILABLE', { retryable: false });
    await rejectsCode(make(fakeFetch(() => new TypeError('fetch failed'))).moderateText('x'), 'UNAVAILABLE');
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    await rejectsCode(make(fakeFetch(() => abort)).moderateText('x'), 'TIMEOUT');
    await rejectsCode(make(fakeFetch(() => ({ status: 200, body: '<html>' }))).moderateText('x'), 'INVALID_OUTPUT');
    await rejectsCode(make(fakeFetch(ok({ results: [] }))).moderateText('x'), 'INVALID_OUTPUT');
  });
});

describe('Qwen3Guard qua llama.cpp (9.4.5, 11.5): response thật', () => {
  const make = (fetchImpl, maxChars = 2000) => createQwen3GuardProvider({ url: 'http://guard:8080', model: 'Qwen3Guard-Gen-0.6B@Q8_0', maxChars, fetchImpl });
  const run = async (name) => {
    const f = fixture(name);
    const fetchImpl = fakeFetch(ok(f.response));
    return { out: await make(fetchImpl).moderateText(f.input), fetchImpl };
  };

  test('gọi đúng như model card: 1 message user, không system prompt, temperature 0', async () => {
    const { fetchImpl } = await run('qwen3guard-safe');
    const req = JSON.parse(fetchImpl.calls[0].init.body);
    assert.equal(fetchImpl.calls[0].url, 'http://guard:8080/v1/chat/completions');
    assert.deepEqual(req.messages, [{ role: 'user', content: 'Chiều nay đi cà phê không bạn?' }]);
    assert.equal(req.temperature, 0);
  });

  test('Safe → không nhãn; Unsafe Violent → violence mức 2 → chặn', async () => {
    const safe = (await run('qwen3guard-safe')).out;
    assert.deepEqual(safe.labels, []);
    assert.equal(safe.raw.safety, 'Safe');
    const v = (await run('qwen3guard-unsafe-violent')).out;
    assert.deepEqual(v.labels.map((l) => [l.category, l.rawLabel, l.rawScore, l.scale, l.confidence]), [['violence', 'Violent', 2, 'level-0-2', 1]]);
    assert.equal(v.modelVersion, 'Qwen3Guard-Gen-0.6B@Q8_0');
    assert.equal(decide({ labels: v.labels, provider: 'qwen3guard', kind: 'text', isFallback: true }, cfg).decision, 'block');
  });

  test('Non-violent Illegal Acts → drugs: chỉ review; Unethical Acts (Controversial) → hate: chỉ review', async () => {
    const drugs = (await run('qwen3guard-unsafe-illegal')).out;
    assert.equal(decide({ labels: drugs.labels, provider: 'qwen3guard', kind: 'text', isFallback: true }, cfg).decision, 'review');
    const hate = (await run('qwen3guard-controversial-unethical')).out;
    assert.deepEqual(hate.labels.map((l) => [l.category, l.rawScore]), [['hate', 1]]);
    assert.equal(decide({ labels: hate.labels, provider: 'qwen3guard', kind: 'text', isFallback: true }, cfg).decision, 'review');
  });

  test('Politically Sensitive Topics bị bỏ qua có chủ đích (không chặn tin bàn thời sự)', async () => {
    const out = (await run('qwen3guard-unsafe-political')).out;
    assert.deepEqual(out.labels, []);
    assert.deepEqual(out.raw.ignored, ['Politically Sensitive Topics']);
    const d = decide({ labels: out.labels, provider: 'qwen3guard', kind: 'text', isFallback: true, tier1Clean: true }, cfg);
    assert.equal(d.decision, 'allow');
  });

  test('đầu ra lệch định dạng → INVALID_OUTPUT (coi như provider lỗi, KHÔNG coi như an toàn)', async () => {
    const reply = (content) => ok({ choices: [{ message: { role: 'assistant', content } }] });
    await rejectsCode(make(fakeFetch(reply('Tôi nghĩ tin này an toàn'))).moderateText('x'), 'INVALID_OUTPUT');
    await rejectsCode(make(fakeFetch(reply('Safety: Unsafe'))).moderateText('x'), 'INVALID_OUTPUT');
    await rejectsCode(make(fakeFetch(ok({ choices: [] }))).moderateText('x'), 'INVALID_OUTPUT');
    await rejectsCode(make(fakeFetch(() => new TypeError('connect ECONNREFUSED'))).moderateText('x'), 'UNAVAILABLE');
  });

  test('tin dài được cắt thành nhiều đoạn, lấy kết quả nặng nhất', async () => {
    const f = fakeFetch((url, init, n) => ok({ choices: [{ message: { content: n === 2 ? 'Safety: Unsafe\nCategories: Violent' : 'Safety: Safe\nCategories: None' } }] })());
    const long = `${'chào bạn '.repeat(30)}${'giết '.repeat(30)}${'hẹn gặp '.repeat(30)}`;
    const out = await make(f, 120).moderateText(long);
    assert.ok(f.calls.length >= 3);
    assert.equal(out.units, f.calls.length);
    assert.deepEqual(out.labels.map((l) => l.category), ['violence']);
    assert.equal(splitText(long, 120).join(''), long, 'cắt không mất ký tự nào');
  });
});

describe('Amazon Rekognition (11.2)', () => {
  const fakeClient = (handler) => {
    const sent = [];
    return { sent, send: async (cmd, opts) => { sent.push({ cmd, opts }); return handler(cmd); } };
  };
  const make = (client) => createRekognitionProvider({ client, minConfidence: minConfidenceFrom(cfg) });
  const run = async (name) => make(fakeClient(() => fixture(name).response)).moderateImage(Buffer.from('jpeg'));

  test('MinConfidence = ngưỡng thấp nhỏ nhất trong cấu hình; gửi bytes', async () => {
    assert.equal(minConfidenceFrom(cfg), 50);
    const client = fakeClient(() => fixture('rekognition-violence').response);
    await make(client).moderateImage(Buffer.from('jpeg'));
    assert.equal(client.sent[0].cmd.input.MinConfidence, 50);
    assert.deepEqual(client.sent[0].cmd.input.Image.Bytes, Buffer.from('jpeg'));
  });

  test('map theo nhãn CỤ THỂ NHẤT; điểm thang 0–100', async () => {
    const out = await run('rekognition-violence');
    assert.deepEqual(out.labels.map((l) => [l.rawLabel, l.category, l.parentLabel]), [['Physical Violence', 'violence', 'Graphic Violence'], ['Blood & Gore', 'gore', 'Graphic Violence']]);
    assert.equal(out.labels[0].scale, '0-100');
    assert.equal(out.labels[0].confidence, 0.912);
    assert.equal(out.modelVersion, '7.0');
    const d = decide({ labels: out.labels, provider: 'rekognition', kind: 'image' }, cfg);
    assert.equal(d.decision, 'block');
    assert.equal(d.category, 'violence');
  });

  test('vũ khí + biểu tượng cực đoan → Extremist là tín hiệu terrorism trực tiếp', async () => {
    const out = await run('rekognition-weapon-extremist');
    assert.deepEqual(out.labels.map((l) => [l.rawLabel, l.category]).sort(), [['Extremist', 'terrorism'], ['Weapons', 'weapons']]);
    const d = decide({ labels: out.labels, provider: 'rekognition', kind: 'image' }, cfg);
    assert.equal(d.decision, 'review', 'Extremist 71.5 ở vùng review (50–85), vũ khí không tự chặn');
    assert.ok(d.reasons.includes('between_thresholds:terrorism') && d.reasons.includes('between_thresholds:weapons'));
    // 12.2: cùng mức thì danh mục chính là cái có confidence cao nhất (Weapons 88 > Extremist 71.5)
    assert.equal(d.category, 'weapons');
  });

  test('ảnh lành dễ nhầm: hôn nhau bỏ qua, đồ bơi tham khảo, vỉ thuốc chỉ review từ 85; ContentTypes vào context', async () => {
    const out = await run('rekognition-benign-tricky');
    assert.ok(!out.labels.some((l) => l.rawLabel === 'Kissing on the Lips'));
    assert.ok(out.labels.some((l) => l.rawLabel === 'Female Swimwear or Underwear' && l.category === 'suggestive'));
    assert.deepEqual(out.unmapped, []);
    assert.equal(decide({ labels: out.labels, provider: 'rekognition', kind: 'image' }, cfg).decision, 'allow', 'Pills 80 < 85 (labelOverrides)');
    assert.deepEqual(out.context.contentTypes, [{ name: 'Animated', confidence: 91.3 }]);
  });

  test('nhãn lạ: kế thừa mapping của nhãn cha; không có cha → unmapped', async () => {
    const out = await run('rekognition-unknown-labels');
    assert.ok(out.labels.some((l) => l.rawLabel === 'Animal Violence' && l.category === 'violence'));
    assert.deepEqual(out.unmapped, ['Deepfake Content']);
  });

  test('lỗi SDK → ProviderError đúng mã', async () => {
    const fail = (name, status) => make(fakeClient(() => { throw Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } }); })).moderateImage(Buffer.from('x'));
    await rejectsCode(fail('ThrottlingException', 400), 'RATE_LIMITED');
    await rejectsCode(fail('ProvisionedThroughputExceededException', 400), 'RATE_LIMITED');
    await rejectsCode(fail('InvalidImageFormatException', 400), 'INVALID_INPUT');
    await rejectsCode(fail('ImageTooLargeException', 400), 'INVALID_INPUT');
    await rejectsCode(fail('AccessDeniedException', 403), 'AUTH', { httpStatus: 403 });
    await rejectsCode(fail('UnrecognizedClientException', 400), 'AUTH');
    await rejectsCode(fail('InternalServerError', 500), 'UNAVAILABLE');
    await rejectsCode(fail('AbortError'), 'TIMEOUT');
  });
});

describe('Sightengine (11.4)', () => {
  const make = (fetchImpl) => createSightengineProvider({ apiUser: 'u', apiSecret: 's', fetchImpl });

  test('một request, 7 model, gửi file dạng multipart', async () => {
    const f = fakeFetch(ok(fixture('sightengine-clean').response));
    const out = await make(f).moderateImage(Buffer.from('jpeg'));
    const form = f.calls[0].init.body;
    assert.equal(form.get('models'), MODELS);
    assert.equal(form.get('api_user'), 'u');
    assert.ok(form.get('media') instanceof Blob);
    assert.deepEqual(out.labels, []);
    assert.equal(out.units, 7);
  });

  test('dao bếp + sốt đỏ + chữ Vạn ở chùa: không chặn, chỉ review; chữ Vạn không map', async () => {
    const out = await make(fakeFetch(ok(fixture('sightengine-kitchen-temple').response))).moderateImage(Buffer.from('x'));
    assert.equal(scoreOf(out.labels, 'weapons'), 0.91);
    assert.equal(scoreOf(out.labels, 'gore'), 0.62);
    assert.ok(!out.labels.some((l) => l.rawLabel.includes('swastika')));
    assert.equal(scoreOf(out.labels, 'hate'), -1);
    assert.deepEqual(out.context.goreType, { animated: 0.01, fake: 0.7, real: 0.29 });
    assert.equal(decide({ labels: out.labels, provider: 'sightengine', kind: 'image', isFallback: true }, cfg).decision, 'review');
  });

  test('ảnh khiêu dâm → sexual = max các lớp nudity → chặn', async () => {
    const out = await make(fakeFetch(ok(fixture('sightengine-explicit').response))).moderateImage(Buffer.from('x'));
    assert.equal(scoreOf(out.labels, 'sexual'), 0.97);
    assert.equal(decide({ labels: out.labels, provider: 'sightengine', kind: 'image' }, cfg).decision, 'block');
  });

  test('lỗi { status: failure } → ProviderError đúng mã', async () => {
    await rejectsCode(make(fakeFetch(fromFixture('sightengine-error-usage-limit'))).moderateImage(Buffer.from('x')), 'UNAVAILABLE', { retryable: false });
    await rejectsCode(make(fakeFetch(fromFixture('sightengine-error-throttle'))).moderateImage(Buffer.from('x')), 'RATE_LIMITED');
    await rejectsCode(make(fakeFetch(fromFixture('sightengine-error-credentials'))).moderateImage(Buffer.from('x')), 'AUTH');
    await rejectsCode(make(fakeFetch(fromFixture('sightengine-error-media'))).moderateImage(Buffer.from('x')), 'INVALID_INPUT');
    await rejectsCode(make(fakeFetch(() => ({ status: 502, body: 'Bad Gateway' }))).moderateImage(Buffer.from('x')), 'UNAVAILABLE');
  });
});

describe('chọn provider theo env', () => {
  test('thiếu key của provider đang được chọn → báo lỗi rõ ràng lúc khởi động', () => {
    assert.throws(() => createAdapter('openai', 'primary', cfg), /OPENAI_API_KEY/);
    assert.throws(() => createAdapter('rekognition', 'primary', cfg), /REKOGNITION_ACCESS_KEY_ID/);
    assert.throws(() => createAdapter('sightengine', 'fallback', cfg), /SIGHTENGINE_API_USER/);
    assert.equal(createAdapter('qwen3guard', 'fallback', cfg).name, 'qwen3guard', 'guard chỉ cần URL');
    assert.throws(() => createAdapter('azure', 'primary', cfg), /không có adapter/);
  });
});
