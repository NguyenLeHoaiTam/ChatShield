require('../helpers/env');
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { decide } = require('../../src/moderation/decision/decide');
const { aggregateVideo } = require('../../src/moderation/decision/aggregateVideo');
const { getModerationConfig, loadModerationConfig, ConfigError } = require('../../src/moderation/config');

const cfg = getModerationConfig();
const L = (category, rawScore, { rawLabel = `x:${category}`, scale = '0-1', confidence } = {}) => ({
  category,
  rawLabel,
  parentLabel: null,
  confidence: confidence ?? (scale === '0-100' ? rawScore / 100 : rawScore),
  rawScore,
  scale,
  evidence: null,
});

describe('decide() (12.2)', () => {
  test('dưới ngưỡng thấp → allow, giữa → review, từ ngưỡng cao → block', () => {
    assert.equal(decide({ labels: [L('violence', 0.2)], provider: 'mock', kind: 'text' }, cfg).decision, 'allow');
    const review = decide({ labels: [L('violence', 0.6)], provider: 'mock', kind: 'text' }, cfg);
    assert.equal(review.decision, 'review');
    assert.deepEqual(review.reasons, ['between_thresholds:violence']);
    const block = decide({ labels: [L('sexual', 0.9)], provider: 'mock', kind: 'image' }, cfg);
    assert.equal(block.decision, 'block');
    assert.equal(block.category, 'sexual');
    assert.deepEqual(block.reasons, ['above_high:sexual']);
    assert.deepEqual(decide({ labels: [], provider: 'mock', kind: 'text' }, cfg).reasons, ['below_low']);
  });

  test('so trên thang GỐC của provider (Rekognition 0–100)', () => {
    assert.equal(decide({ labels: [L('gore', 90, { scale: '0-100' })], provider: 'rekognition', kind: 'image' }, cfg).decision, 'block');
    assert.equal(decide({ labels: [L('gore', 60, { scale: '0-100' })], provider: 'rekognition', kind: 'image' }, cfg).decision, 'review');
    assert.equal(decide({ labels: [L('gore', 40, { scale: '0-100' })], provider: 'rekognition', kind: 'image' }, cfg).decision, 'allow');
  });

  test('vũ khí / chất cấm không bao giờ tự chặn (high: null, và policy review_only)', () => {
    assert.equal(decide({ labels: [L('weapons', 99, { scale: '0-100' })], provider: 'rekognition', kind: 'image' }, cfg).decision, 'review');
    // mock dùng '*' có high, nhưng danh mục review_only vẫn bị chặn trần ở review
    assert.equal(decide({ labels: [L('drugs', 0.99)], provider: 'mock', kind: 'text' }, cfg).decision, 'review');
  });

  test('danh mục tham khảo (record) được ghi nhãn nhưng không ảnh hưởng quyết định', () => {
    const d = decide({ labels: [L('harassment', 0.99), L('alcohol', 0.99)], provider: 'mock', kind: 'text' }, cfg);
    assert.equal(d.decision, 'allow');
    assert.equal(d.labels.length, 2, 'nhãn vẫn nằm trong kết quả');
  });

  test('labelOverrides ghi đè ngưỡng theo nhãn gốc', () => {
    const minors = L('sexual', 0.25, { rawLabel: 'sexual/minors' });
    assert.equal(decide({ labels: [minors], provider: 'openai', kind: 'text' }, cfg).decision, 'block', 'sexual/minors chặn từ 0.2');
    const crash = L('gore', 95, { rawLabel: 'Air Crash', scale: '0-100' });
    assert.equal(decide({ labels: [crash], provider: 'rekognition', kind: 'image' }, cfg).decision, 'review', 'Air Crash chỉ review');
  });

  test('có watchlist hit → hạ ngưỡng thấp của danh mục đó', () => {
    const label = [L('violence', 0.4)];
    assert.equal(decide({ labels: label, provider: 'mock', kind: 'text' }, cfg).decision, 'allow');
    assert.equal(decide({ labels: label, provider: 'mock', kind: 'text', watchCategories: ['violence'] }, cfg).decision, 'review');
    // watchlistAdjust không được NỚI ngưỡng đã thấp hơn (sexual/minors 0.05)
    const minors = L('sexual', 0.1, { rawLabel: 'sexual/minors' });
    assert.equal(decide({ labels: [minors], provider: 'openai', kind: 'text', watchCategories: ['sexual'] }, cfg).decision, 'review');
  });

  test('luật dự phòng text (9.4.4): dự phòng nói "an toàn" chỉ được tin khi tầng 1 sạch', () => {
    const clean = decide({ labels: [], provider: 'mock', kind: 'text', isFallback: true, tier1Clean: true }, cfg);
    assert.equal(clean.decision, 'allow');
    const watched = decide({ labels: [], provider: 'mock', kind: 'text', isFallback: true, tier1Clean: false, watchCategories: ['violence'] }, cfg);
    assert.equal(watched.decision, 'review');
    assert.ok(watched.reasons.includes('fallback_unverified'));
    // dự phòng nói "vi phạm" thì làm theo
    assert.equal(decide({ labels: [L('violence', 0.95)], provider: 'mock', kind: 'text', isFallback: true }, cfg).decision, 'block');
    // ảnh không áp luật này
    assert.equal(decide({ labels: [], provider: 'mock', kind: 'image', isFallback: true, tier1Clean: false }, cfg).decision, 'allow');
  });

  test('danh mục chính = danh mục gây ra mức nặng nhất, confidence cao nhất', () => {
    const d = decide({ labels: [L('violence', 0.9), L('gore', 0.97), L('sexual', 0.6)], provider: 'mock', kind: 'image' }, cfg);
    assert.equal(d.decision, 'block');
    assert.equal(d.category, 'gore');
  });

  test('luật tổ hợp "khủng bố" (11.6)', () => {
    const img = decide({ labels: [L('weapons', 0.8), L('hate', 0.55)], provider: 'mock', kind: 'image' }, cfg);
    assert.ok(img.reasons.includes('composite:weapon_plus_extremist_symbol'));
    assert.ok(img.labels.some((l) => l.rawLabel === 'composite:weapon_plus_extremist_symbol' && l.category === 'terrorism'));
    // luật chỉ cho text: cần watch 'terrorism' + bạo lực; blockIf khi bạo lực ≥ 0.85
    const t1 = decide({ labels: [L('violence', 0.6)], provider: 'mock', kind: 'text', watchCategories: ['terrorism'] }, cfg);
    assert.ok(t1.reasons.includes('composite:text_violence_plus_terror_term'));
    assert.equal(t1.decision, 'review');
    const t2 = decide({ labels: [L('violence', 0.9)], provider: 'mock', kind: 'text', watchCategories: ['terrorism'] }, cfg);
    assert.equal(t2.decision, 'block');
    assert.ok(t2.verdicts.some((v) => v.reason === 'composite:text_violence_plus_terror_term' && v.decision === 'block'));
    // không có watch → luật text không bật
    assert.ok(!decide({ labels: [L('violence', 0.6)], provider: 'mock', kind: 'text' }, cfg).reasons.some((r) => r.startsWith('composite')));
  });
});

describe('aggregateVideo (9.4.3)', () => {
  const frame = (index, decision, extra = {}) => ({ index, tMs: index * 1000, frameKey: `f/${index}`, decision, reasons: [], labels: [], provider: 'mock', confidence: 0.5, ...extra });

  test('mọi khung sạch → allow, có thống kê', () => {
    const a = aggregateVideo({ frames: [frame(0, 'allow'), frame(1, 'allow')], stats: { durationSec: 2, framesExtracted: 3, framesDeduped: 1 } }, cfg);
    assert.equal(a.decision, 'allow');
    assert.deepEqual(a.stats, { durationSec: 2, framesExtracted: 3, framesDeduped: 1, framesChecked: 2, framesSkippedEarlyStop: 0, framesFailed: 0, providerBreakdown: { mock: 2 } });
  });

  test('có khung chặn → block; khung sau bị bỏ qua nhờ dừng sớm', () => {
    const a = aggregateVideo({ frames: [frame(0, 'allow'), frame(2, 'block', { category: 'violence', confidence: 0.95 }), { index: 3, tMs: 3000, frameKey: 'f/3', skipped: true }] }, cfg);
    assert.equal(a.decision, 'block');
    assert.equal(a.category, 'violence');
    assert.ok(a.reasons.includes('frame_blocked@2000'));
    assert.equal(a.stats.framesSkippedEarlyStop, 1);
    assert.deepEqual(a.flaggedFrameKeys, ['f/2']);
  });

  test('khung lỗi hoặc khung chưa kiểm (không có khung chặn) → review, KHÔNG BAO GIỜ allow [I2]', () => {
    assert.equal(aggregateVideo({ frames: [frame(0, 'allow')], failures: ['boom'] }, cfg).decision, 'review');
    assert.equal(aggregateVideo({ frames: [frame(0, 'allow'), { index: 1, failed: true }] }, cfg).decision, 'review');
    assert.equal(aggregateVideo({ frames: [frame(0, 'allow'), { index: 1, skipped: true }] }, cfg).decision, 'review');
  });

  test('luật tổ hợp trên TOÀN video: vũ khí ở khung 3 + biểu tượng thù ghét ở khung 7', () => {
    const w = frame(3, 'review', { labels: [L('weapons', 0.8)] });
    const h = frame(7, 'allow', { labels: [] });
    const h2 = { ...h, labels: [L('hate', 0.55)] };
    const a = aggregateVideo({ frames: [w, h2] }, cfg);
    assert.ok(a.reasons.includes('composite:weapon_plus_extremist_symbol'));
  });
});

describe('kiểm tra file cấu hình (12.3: sai thì worker không khởi động)', () => {
  const base = () => JSON.parse(JSON.stringify({ categories: cfg.categories, thresholds: cfg.thresholds, rules: cfg.rules, limits: cfg.limits }));

  test('cấu hình hiện tại hợp lệ', () => {
    assert.doesNotThrow(() => loadModerationConfig(undefined, base()));
  });

  test('low > high, sai thang, thiếu danh mục, policy lạ, luật lạ → ConfigError', () => {
    const cases = [
      (c) => { c.thresholds.text.openai.violence = { low: 0.9, high: 0.5 }; },
      (c) => { c.thresholds.image.rekognition.gore = { low: 0.5, high: 0.8 }; c.thresholds.image.sightengine.gore = { low: 50, high: 80 }; },
      (c) => { delete c.thresholds.text.openai.sexual; },
      (c) => { c.thresholds.fallbackPolicy.text.onSafe = 'tin hết'; },
      (c) => { c.categories.categories.sexual.policy = 'chặn'; },
      (c) => { c.rules.rules[0].category = 'không_có'; },
      (c) => { c.rules.rules.push({ ...c.rules.rules[0] }); },
      (c) => { delete c.thresholds.version; },
      (c) => { c.thresholds.image.lạ = { '*': { low: 0, high: 1 } }; },
    ];
    for (const [i, mutate] of cases.entries()) {
      const c = base();
      mutate(c);
      assert.throws(() => loadModerationConfig(undefined, c), ConfigError, `case ${i}`);
    }
  });
});
