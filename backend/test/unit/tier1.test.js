require('../helpers/env');
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeText, normalizePhrase, canonicalTone, stripAccents } = require('../../src/moderation/tier1/normalize/vietnamese');
const { compileRules } = require('../../src/moderation/tier1/keywordMatcher');
const { evaluateText } = require('../../src/moderation/tier1/textTier1');
const { prepareRule } = require('../../src/services/ruleService');
const { getModerationConfig } = require('../../src/moderation/config');
const SEED = require('../../src/moderation/tier1/seed-rules.json');

const cfg = getModerationConfig();
const seedCompiled = compileRules(
  ['block', 'watch', 'exception'].flatMap((list) => SEED[list].map((r, i) => ({ _id: `${list}${i}`, ...prepareRule({ ...r, list }) }))),
  42
);
const rules = (list) => list.map(([phrase, l, category, matchUnaccented = false], i) => ({ _id: `r${i}`, ...prepareRule({ phrase, list: l, category, matchUnaccented }) }));

/** Dạng chính của luồng cuối (đã ghép chữ cách quãng nếu có) */
const forms = (text) => {
  const n = normalizeText(text);
  return n.streams[n.streams.length - 1].map((t) => t.forms[0]);
};

describe('chuẩn hoá tiếng Việt (bảng 9.2.1)', () => {
  test('1. NFKC + chữ thường: full-width → thường', () => {
    assert.deepEqual(forms('ＧＩẾＴ'), ['giết']);
  });

  test('1b. gõ kiểu tổ hợp (dấu rời) cho cùng kết quả với dựng sẵn', () => {
    assert.deepEqual(forms('Giết'), ['giết']);
  });

  test('2. bỏ ký tự vô hình', () => {
    assert.deepEqual(forms('gi​ết'), ['giết']);
    assert.deepEqual(forms('gi﻿ết­'), ['giết']);
  });

  test('3. ký tự trông giống (Cyrillic е) → Latin', () => {
    assert.deepEqual(forms('giеt'), ['giet']);
  });

  test('4. ghép chữ viết cách quãng, luồng gốc vẫn giữ', () => {
    assert.deepEqual(forms('g i ế t'), ['giết']);
    assert.deepEqual(forms('g.i.ế.t nó'), ['giết', 'nó']);
    assert.deepEqual(forms('g-i_ế*t'), ['giết']);
    const n = normalizeText('g i ế t');
    assert.equal(n.streams.length, 2, 'luồng gốc + luồng đã ghép');
    assert.equal(n.streams[0].length, 4);
    // 2 chữ cái thì không ghép (tránh làm hỏng câu bình thường)
    assert.equal(normalizeText('a b').streams.length, 1);
  });

  test('4b. nhiều từ cách quãng liền nhau được tách lại thành âm tiết (eval GĐ3)', () => {
    // Dùng cả dấu câu lẫn khoảng trắng: khoảng trắng là ranh giới từ
    assert.deepEqual(forms('tao g.i.ế.t m.à.y'), ['tao', 'giết', 'mày']);
    assert.deepEqual(forms('t.ự t.ử đ.i'), ['tự', 'tử', 'đi']);
    // Chỉ khoảng trắng: tách theo cấu trúc âm tiết, phụ âm giữa hai nguyên âm thuộc âm tiết sau
    assert.deepEqual(forms('g i ế t c ả n h à m à y'), ['giết', 'cả', 'nhà', 'mày']);
    assert.deepEqual(forms('c h ế t ạ o b o m'), ['chế', 'tạo', 'bom']);
    // Không tách được thành âm tiết → giữ một token như cũ (ký tự lặp vẫn được gộp)
    assert.deepEqual(forms('g i ế t t t t'), ['giết']);
    // Vị trí gốc của từng âm tiết vẫn đúng
    const text = 'tao g.i.ế.t m.à.y';
    const [, giet, may] = normalizeText(text).streams[1];
    assert.equal(text.slice(giet.start, giet.end), 'g.i.ế.t');
    assert.equal(text.slice(may.start, may.end), 'm.à.y');
  });

  test('5. leetspeak chỉ cho token trộn chữ và số', () => {
    assert.deepEqual(forms('gi3t'), ['giet']);
    assert.deepEqual(forms('ch3t'), ['chet']);
    assert.deepEqual(forms('3 người'), ['3', 'người']);
    assert.deepEqual(forms('ch@t'), ['chat']);
  });

  test('6. teencode sinh thêm biến thể, không mất dạng gốc', () => {
    const [ko] = normalizeText('ko').streams[0];
    assert.ok(ko.forms.includes('ko') && ko.forms.includes('không'));
    const [z] = normalizeText('zết').streams[0];
    assert.ok(z.forms.includes('dết') && z.forms.includes('giết'), 'z → d / gi');
    assert.ok(normalizeText('jết').streams[0][0].forms.includes('giết'));
    assert.ok(normalizeText('fá').streams[0][0].forms.includes('phá'));
    assert.ok(normalizeText('wá').streams[0][0].forms.includes('quá'), 'w + nguyên âm có dấu → qu');
  });

  test('7. gộp ký tự lặp', () => {
    assert.deepEqual(forms('chếttttt'), ['chết']);
    assert.deepEqual(forms('giiiếtttt'), ['giết']);
  });

  test('7b. vị trí dấu thanh oa / oe / uy về một kiểu', () => {
    assert.equal(canonicalTone('hòa'), canonicalTone('hoà'));
    assert.equal(canonicalTone('thúy'), canonicalTone('thuý'));
    assert.equal(canonicalTone('khỏe'), canonicalTone('khoẻ'));
    assert.equal(canonicalTone('quý'), 'quý', '"qu" là phụ âm, không đổi');
    assert.equal(canonicalTone('hoàng'), 'hoàng', 'vần có phụ âm cuối: không đổi');
  });

  test('8. dạng không dấu (đ → d) và cờ plain', () => {
    assert.equal(stripAccents('Đường đi'), 'Duong di');
    const [a, b] = normalizeText('giết giet').streams[0];
    assert.deepEqual([a.unaccented[0], a.plain], ['giet', false]);
    assert.deepEqual([b.unaccented[0], b.plain], ['giet', true]);
  });

  test('vị trí token trỏ đúng đoạn trong chuỗi GỐC (để admin tô sáng)', () => {
    const text = 'Tao ＧＩẾＴ mày';
    const [, tok] = normalizeText(text).streams[0];
    assert.equal(text.slice(tok.start, tok.end), 'ＧＩẾＴ');
    const spaced = 'nói g.i.ế.t nó';
    const joined = normalizeText(spaced).streams[1][1];
    assert.equal(spaced.slice(joined.start, joined.end), 'g.i.ế.t');
  });

  test('hasDiacritics', () => {
    assert.equal(normalizeText('may di chet di').hasDiacritics, false);
    assert.equal(normalizeText('mày đi').hasDiacritics, true);
  });

  test('normalizePhrase của rule dùng cùng bộ chuẩn hoá', () => {
    const p = normalizePhrase('Hòa  Bình');
    assert.deepEqual(p.tokens, ['hoà', 'bình']);
    assert.deepEqual(p.unaccented, ['hoa', 'binh']);
  });
});

describe('matcher: blocklist / watchlist / ngoại lệ (9.2.2, 9.2.3)', () => {
  const run = (text, compiled = seedCompiled) => evaluateText(text, compiled, cfg);

  test('các câu ví dụ của bảng 9.2.2', () => {
    for (const s of ['Mình vừa đánh giá sản phẩm 5 sao', 'Cuối tuần đi chém gió không', 'Ngồi giết thời gian thôi']) {
      const r = run(s);
      assert.equal(r.decision, 'allow', s);
      assert.deepEqual(r.watchCategories, [], `${s}: hit watch phải bị ngoại lệ bỏ`);
      assert.ok(r.result.reasons.includes('exception_suppressed'), s);
      assert.equal(r.tier1Clean, true);
    }
    const threat = run('Tao sẽ đánh mày');
    assert.equal(threat.decision, 'allow', 'watchlist không chặn');
    assert.deepEqual(threat.watchCategories, ['violence'], 'nhưng gắn cờ để tầng 2 siết ngưỡng');
    assert.equal(threat.tier1Clean, false);
  });

  test('biến thể lách luật khớp như chữ gốc', () => {
    for (const s of ['g.i.ế.t', 'gi3t', 'giếttttt', 'gi​ết']) {
      assert.deepEqual(run(s).watchCategories, ['violence'], s);
    }
  });

  test('blocklist chặn ở tầng 1, kèm bằng chứng trỏ đúng đoạn gốc', () => {
    const text = 'nói thật, tao g i ế t mày';
    const r = run(text);
    assert.equal(r.decision, 'block');
    assert.equal(r.category, 'violence');
    const ev = r.result.labels.find((l) => l.evidence.list === 'block').evidence;
    assert.equal(text.slice(ev.start, ev.end), ev.matched);
    assert.equal(ev.matched, 'g i ế t mày');
    assert.equal(r.result.provider, 'keyword');
    assert.equal(r.result.tier, 1);
    assert.equal(r.result.rulesVersion, 42);
    assert.equal(r.result.modelVersion, 'rules@42');
  });

  test('teencode: "giết m" khớp rule "giết mày"', () => {
    assert.equal(run('giết m').decision, 'block');
  });

  test('không dấu: chỉ rule matchUnaccented, và chỉ trên âm tiết gõ không dấu', () => {
    const r = run('tao giet m');
    assert.equal(r.decision, 'block', 'cụm nhiều âm tiết, ít va chạm');
    assert.ok(r.result.reasons.includes('unaccented_match'), 'tin không dấu + hit không dấu');
    assert.equal(run('mua dam').decision, 'allow', '"mua dâm" tắt matchUnaccented vì trùng "mua đầm"');
    assert.equal(run('mua đầm mới').decision, 'allow');
    assert.equal(run('mua dâm').decision, 'block', 'gõ có dấu thì khớp');
  });

  test('người đã gõ có dấu thì không bị ép sang dạng không dấu ("đánh mày" ≠ "đánh máy")', () => {
    assert.deepEqual(run('Tao sẽ đánh mày').watchCategories, ['violence']);
    assert.ok(!run('Tao sẽ đánh mày').result.reasons.includes('exception_suppressed'));
  });

  test('rule 1 âm tiết khớp dạng không dấu chỉ hạ thành watch', () => {
    const c = compileRules(rules([['đâm', 'block', 'violence', true]]), 1);
    assert.equal(run('đâm', c).decision, 'block', 'có dấu: chặn');
    const r = run('dam', c);
    assert.equal(r.decision, 'allow', 'không dấu 1 âm tiết: không chặn');
    assert.deepEqual(r.watchCategories, ['violence']);
    assert.equal(r.result.labels[0].evidence.downgradedFrom, 'block');
  });

  test('khớp theo ranh giới âm tiết, không khớp chuỗi con', () => {
    const c = compileRules(rules([['bom', 'block', 'terrorism', true]]), 1);
    assert.equal(run('bomb', c).decision, 'allow');
    assert.equal(run('bom', c).decision, 'block');
  });

  test('blocklist của danh mục "chỉ review" (chất cấm, vũ khí) → review, không tự chặn', () => {
    const r = run('Bán ma túy đá giá rẻ');
    assert.equal(r.decision, 'review', 'dấu thanh "túy" khớp rule viết "tuý"');
    assert.equal(r.category, 'drugs');
  });

  test('tin sạch: result vẫn được ghi (giải thích được, I4)', () => {
    const r = run('hôm nay trời đẹp quá');
    assert.equal(r.decision, 'allow');
    assert.deepEqual(r.result.reasons, []);
    assert.equal(r.tier1Clean, true);
    assert.match(r.result.contentHash, /^sha256:[0-9a-f]{64}$/);
  });
});
