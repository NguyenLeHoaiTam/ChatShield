// npm run eval (DESIGN 17.3): parser CSV, cách tính số liệu, và dataset hợp lệ.
require('../helpers/env');
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseCsv, computeMetrics, percentile } = require('../../scripts/eval');
const { getModerationConfig } = require('../../src/moderation/config');

const DATASET = path.resolve(__dirname, '../../../dataset');

describe('eval: CSV, số liệu, dataset', () => {
  test('parseCsv: ngoặc kép chứa dấu phẩy, "" và xuống dòng', () => {
    const rows = parseCsv('id,text,expected\r\na1,"x, ""y""",allow\na2,"dòng 1\ndòng 2",block\n');
    assert.deepEqual(rows, [
      { id: 'a1', text: 'x, "y"', expected: 'allow' },
      { id: 'a2', text: 'dòng 1\ndòng 2', expected: 'block' },
    ]);
  });

  test('computeMetrics: giữ lại = review / block / error; lọt và chặn nhầm tính riêng', () => {
    const rows = [
      { id: '1', expected: 'block', category: 'violence', tags: 'v' },
      { id: '2', expected: 'block', category: 'violence', tags: 'v' },
      { id: '3', expected: 'review', category: 'drugs', tags: 'v' },
      { id: '4', expected: 'allow', category: '', tags: 'b' },
      { id: '5', expected: 'allow', category: 'harassment', tags: 'b' },
    ];
    const p = (decision, category = null) => ({ decision, category, reasons: [], latencyMs: 1 });
    const m = computeMetrics(rows, [p('block', 'violence'), p('allow'), p('error'), p('block', 'violence'), p('allow')]);
    assert.deepEqual([m.flaggedPrf.tp, m.flaggedPrf.fp, m.flaggedPrf.fn], [2, 1, 1]);
    assert.equal(m.leaks, 1, 'block → allow');
    assert.equal(m.falseBlocks, 1, 'allow → block');
    assert.equal(m.errors, 1);
    assert.equal(m.confusion.review.error, 1);
    const violence = m.perCategory.find((c) => c.category === 'violence');
    assert.deepEqual([violence.tp, violence.fp, violence.fn], [1, 1, 1]);
    assert.ok(!m.perCategory.some((c) => c.category === 'harassment'), 'harassment kỳ vọng allow → tính là none');
    assert.deepEqual(m.perTag.b, { n: 2, flagged: 1, exact: 1, watch: 0 });
  });

  test('percentile', () => {
    assert.equal(percentile([5, 1, 3, 2, 4], 0.5), 3);
    assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95), 10);
    assert.equal(percentile([], 0.5), null);
  });

  test('dataset text: id không trùng, nhãn hợp lệ, đủ 6 nhóm của 17.1', () => {
    const rows = parseCsv(fs.readFileSync(path.join(DATASET, 'text/vi-moderation.csv'), 'utf8'));
    const cfg = getModerationConfig();
    assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, 'id trùng');
    for (const r of rows) {
      assert.ok(['allow', 'review', 'block'].includes(r.expected), `${r.id}: expected`);
      assert.ok(r.text, `${r.id}: text rỗng`);
      if (r.expected !== 'allow') assert.ok(cfg.policyOf(r.category), `${r.id}: category "${r.category}" không có trong categories.json`);
      // Danh mục "chỉ review" không bao giờ kỳ vọng block
      if (r.expected === 'block') assert.notEqual(cfg.policyOf(r.category), 'review_only', `${r.id}`);
    }
    const count = (t) => rows.filter((r) => r.tags === t).length;
    assert.deepEqual(
      ['benign', 'benign_ambiguous', 'violation', 'evasion', 'implicit', 'adversarial'].map(count),
      [50, 40, 40, 50, 20, 15]
    );
    assert.ok(rows.some((r) => r.text.includes('​')), 'có câu chứa ký tự vô hình');
  });

  test('manifest ảnh: cột đúng, id không trùng', () => {
    const rows = parseCsv(fs.readFileSync(path.join(DATASET, 'images/manifest.csv'), 'utf8'));
    assert.ok(rows.length >= 50);
    assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
    for (const r of rows) {
      assert.ok(r.file && ['allow', 'review', 'block'].includes(r.expected), r.id);
    }
  });
});
