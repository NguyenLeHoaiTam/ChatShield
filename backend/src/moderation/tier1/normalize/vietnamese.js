// Chuẩn hoá tiếng Việt cho tầng 1 (DESIGN 9.2.1). Mỗi token giữ vị trí [start, end) trong CHUỖI GỐC
// (đơn vị UTF-16 như String.slice), nên bằng chứng trỏ đúng đoạn người dùng đã gõ và admin tô sáng được.
//
// Các bước:
//   1. Unicode NFKC + chữ thường, xử lý theo cụm "ký tự gốc + dấu tổ hợp" (gõ kiểu tổ hợp vẫn đúng)
//   2. Bỏ ký tự vô hình (U+200B…, U+FEFF, U+00AD, điều khiển hướng chữ)
//   3. Đổi ký tự trông giống nhau (Cyrillic / Greek → Latin)
//   4. Ghép chữ viết cách quãng ("g i ế t", "g.i.ế.t") → luồng token THỨ HAI, luồng gốc giữ nguyên
//   5. Leetspeak, chỉ cho token trộn chữ và số
//   6. Teencode → thêm biến thể (token có thể có nhiều dạng: "m" = "m" | "mày")
//   7. Gộp ký tự lặp ("chếttttt" → "chết"); thêm: chuẩn hoá vị trí dấu thanh oa / oe / uy ("hòa" = "hoà")
//   8. Mỗi dạng có bản có dấu và bản không dấu (đ → d); token gõ không dấu được đánh dấu plain
const CONFUSABLES = require('./confusables.json').map;
const LEET = require('./leet.json').map;
const TEENCODE = require('./teencode.json');

const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠋-᠎​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ]/u;
const COMBINING = /\p{M}/u;
const WORD_CHAR = /[\p{L}\p{M}\p{Nd}]/u;
const LETTER = /\p{L}/u;
const SINGLE_LETTER = /^\p{L}\p{M}*$/u;
const SPACED_SEPARATOR = /^[\s.\-_*/]+$/u;
const TONE_MARKS = /[̣̀́̃̉]/gu;

/** Bỏ dấu: "Giết" → "Giet", "đ" → "d". Giữ nguyên độ dài với chuỗi NFC tiếng Việt. */
const stripAccents = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').normalize('NFC');

/** Gộp ký tự lặp liên tiếp: "chếttttt" → "chết". Rule cũng được gộp cùng cách nên vẫn khớp. */
const collapse = (s) => s.replace(/(.)\1+/gsu, '$1');

/**
 * Vị trí dấu thanh của vần mở oa / oe / uy có 2 kiểu đều phổ biến ("hòa" / "hoà", "thúy" / "thuý").
 * Đưa về một kiểu (dấu trên nguyên âm thứ hai) để rule viết kiểu nào cũng khớp tin gõ kiểu kia.
 */
const canonicalTone = (syllable) => {
  const nfd = syllable.normalize('NFD');
  const tones = nfd.match(TONE_MARKS);
  if (!tones || tones.length !== 1) return syllable;
  const base = nfd.replace(TONE_MARKS, '').normalize('NFC');
  if (!/(?:^|[^q])(?:oa|oe|uy)$/u.test(base)) return syllable;
  return (base.slice(0, -1) + base.slice(-1) + tones[0]).normalize('NFC');
};

const finish = (form) => canonicalTone(collapse(form));

// Luật teencode: so trên dạng KHÔNG DẤU (để "wá" khớp "w + nguyên âm"), thay trên dạng có dấu.
// stripAccents giữ nguyên độ dài nên vị trí khớp dùng được cho cả hai.
const TEEN_RULES = TEENCODE.rules.map((r) => ({
  re: new RegExp(r.match, r.global ? 'gu' : 'u'),
  replace: r.replace,
  global: Boolean(r.global),
}));

const applyRule = (form, rule, replacement) => {
  const plain = stripAccents(form);
  if (plain.length !== form.length) return null;
  const matches = rule.global ? [...plain.matchAll(rule.re)] : [rule.re.exec(plain)].filter(Boolean);
  if (!matches.length) return null;
  let out = form;
  for (const m of matches.reverse()) out = out.slice(0, m.index) + replacement + out.slice(m.index + m[0].length);
  return out;
};

/**
 * Mọi dạng (có dấu / không dấu) của một token đã chữ thường.
 * plain = người dùng gõ token này KHÔNG dấu. Chỉ token plain mới được khớp dạng không dấu: người đã gõ
 * "đánh mày" thì không được coi là "danh may" rồi khớp ngoại lệ "đánh máy" (9.2.3).
 */
const tokenForms = (raw) => {
  let base = raw;
  if (LETTER.test(raw) && /[\p{Nd}@]/u.test(raw)) base = [...raw].map((c) => LEET[c] ?? c).join('');
  base = finish(base);

  const forms = new Set([base]);
  for (const alt of TEENCODE.tokens[base] ?? []) forms.add(finish(alt));
  for (const rule of TEEN_RULES) {
    for (const rep of rule.replace) {
      const out = applyRule(base, rule, rep);
      if (out) forms.add(finish(out));
    }
  }
  const unaccented = new Set([...forms].map((f) => collapse(stripAccents(f))));
  return { forms: [...forms], unaccented: [...unaccented], plain: stripAccents(raw) === raw };
};

/** Cụm "ký tự gốc + các dấu tổ hợp theo sau", kèm vị trí trong chuỗi gốc. */
function* clusters(text) {
  let i = 0;
  while (i < text.length) {
    const start = i;
    i += text.codePointAt(i) > 0xffff ? 2 : 1;
    while (i < text.length) {
      const cp = text.codePointAt(i);
      if (!COMBINING.test(String.fromCodePoint(cp))) break;
      i += cp > 0xffff ? 2 : 1;
    }
    yield { raw: text.slice(start, i), start, end: i };
  }
}

/** Bước 1–3: chuỗi ký tự đã chuẩn hoá, mỗi ký tự nhớ vị trí gốc. */
const charStream = (text) => {
  const chars = [];
  for (const { raw, start, end } of clusters(text)) {
    const mapped = [...raw.normalize('NFKC').toLowerCase()]
      .filter((c) => !INVISIBLE.test(c))
      .map((c) => CONFUSABLES[c] ?? c)
      .join('')
      .normalize('NFC');
    for (const ch of mapped) chars.push({ ch, start, end });
  }
  return chars;
};

/** Tách token theo khoảng trắng và dấu câu; '@' giữa 2 chữ cái tính là chữ ("ch@t"). */
const rawTokens = (chars) => {
  const tokens = [];
  let cur = null;
  let sep = '';
  chars.forEach((c, i) => {
    const isWord =
      WORD_CHAR.test(c.ch) ||
      (c.ch === '@' && LETTER.test(chars[i - 1]?.ch ?? '') && LETTER.test(chars[i + 1]?.ch ?? ''));
    if (isWord) {
      if (!cur) {
        cur = { text: '', start: c.start, end: c.end, sepBefore: sep };
        sep = '';
        tokens.push(cur);
      }
      cur.text += c.ch;
      cur.end = Math.max(cur.end, c.end);
    } else {
      cur = null;
      sep += c.ch;
    }
  });
  return tokens;
};

// Âm tiết tiếng Việt (so trên dạng bỏ dấu): phụ âm đầu? + vần (nguyên âm đôi / ba) + phụ âm cuối?
// Dùng để tách lại cụm chữ cách quãng thành âm tiết ("giếtcảnhàmày" → giết cả nhà mày), không dùng nơi khác.
const SYLLABLE = new RegExp(
  '^(?:ngh|ng|gh|gi|kh|nh|ph|th|tr|ch|qu|[bcdghklmnprstvx])?' +
    '(?:ieu|yeu|oai|oao|oay|oeo|uay|uoi|uou|uya|uye|uyu|ai|ao|au|ay|eo|eu|ia|ie|iu|oa|oe|oi|oo|ua|ue|ui|uo|uu|uy|ya|ye|a|e|i|o|u|y)' +
    '(?:ch|ng|nh|[cmnpt])?$',
  'u'
);
const isSyllable = (s) => (s.normalize('NFD').match(TONE_MARKS) ?? []).length <= 1 && SYLLABLE.test(stripAccents(s));

const mergeTokens = (run) => ({ text: run.map((t) => t.text).join(''), start: run[0].start, end: run[run.length - 1].end, sepBefore: run[0].sepBefore });

/**
 * Tách dãy chữ cái thành âm tiết: ít âm tiết nhất; hoà thì âm tiết trước ngắn nhất (phụ âm giữa hai nguyên âm
 * thuộc về âm tiết sau: "cảnhà" → cả nhà, không phải cảnh à). Không tách được → giữ nguyên một token.
 */
const segmentSyllables = (letters) => {
  const n = letters.length;
  const cost = new Array(n + 1).fill(Infinity);
  const next = new Array(n + 1).fill(-1);
  cost[n] = 0;
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = i + 1; j <= Math.min(n, i + 7); j += 1) {
      if (cost[j] + 1 < cost[i] && isSyllable(letters.slice(i, j).map((t) => t.text).join(''))) {
        cost[i] = cost[j] + 1;
        next[i] = j;
      }
    }
  }
  if (!Number.isFinite(cost[0])) return [mergeTokens(letters)];
  const out = [];
  for (let i = 0; i < n; i = next[i]) out.push(mergeTokens(letters.slice(i, next[i])));
  return out;
};

/**
 * Bước 4: chuỗi ≥ 3 token 1 chữ cái, cách nhau bởi khoảng trắng hoặc . - _ * / → ghép lại thành âm tiết.
 * Cụm dùng cả dấu câu lẫn khoảng trắng ("g.i.ế.t m.à.y") thì khoảng trắng là ranh giới từ; cụm chỉ một kiểu
 * phân cách ("g i ế t c ả n h à m à y") thì tách theo cấu trúc âm tiết.
 */
const joinSpacedLetters = (tokens) => {
  const out = [];
  let changed = false;
  for (let i = 0; i < tokens.length; ) {
    let j = i;
    while (
      j + 1 < tokens.length &&
      SINGLE_LETTER.test(tokens[j].text) &&
      SINGLE_LETTER.test(tokens[j + 1].text) &&
      SPACED_SEPARATOR.test(tokens[j + 1].sepBefore)
    ) {
      j += 1;
    }
    if (j - i + 1 >= 3) {
      const run = tokens.slice(i, j + 1);
      const seps = run.slice(1).map((t) => t.sepBefore);
      const mixed = seps.some((s) => /^\s+$/u.test(s)) && seps.some((s) => /\S/u.test(s));
      const words = [];
      run.forEach((t, k) => {
        if (k === 0 || (mixed && /^\s+$/u.test(t.sepBefore))) words.push([t]);
        else words[words.length - 1].push(t);
      });
      for (const w of words) out.push(...segmentSyllables(w));
      changed = true;
      i = j + 1;
    } else {
      out.push(tokens[i]);
      i += 1;
    }
  }
  return changed ? out : null;
};

const toTokens = (raws) => raws.map((t) => ({ ...tokenForms(t.text), start: t.start, end: t.end }));

/**
 * @typedef {{ forms: string[], unaccented: string[], plain: boolean, start: number, end: number }} Token
 * @returns {{ streams: Token[][], normalized: string, hasDiacritics: boolean }}
 *   streams[0] = luồng gốc; streams[1] (nếu có) = luồng đã ghép chữ cách quãng
 */
const normalizeText = (text) => {
  const chars = charStream(String(text ?? ''));
  const raws = rawTokens(chars);
  const streams = [toTokens(raws)];
  const joined = joinSpacedLetters(raws);
  if (joined) streams.push(toTokens(joined));
  return {
    streams,
    normalized: streams[streams.length - 1].map((t) => t.forms[0]).join(' '),
    hasDiacritics: chars.some((c) => LETTER.test(c.ch) && stripAccents(c.ch) !== c.ch),
  };
};

/** Chuẩn hoá cụm từ của rule: chỉ dạng chính, không sinh biến thể teencode. */
const normalizePhrase = (phrase) => {
  const tokens = toTokens(rawTokens(charStream(String(phrase ?? ''))));
  const accented = tokens.map((t) => t.forms[0]);
  const unaccented = accented.map((f) => collapse(stripAccents(f)));
  return { tokens: accented, unaccented, normalized: accented.join(' '), unaccentedText: unaccented.join(' ') };
};

module.exports = { normalizeText, normalizePhrase, stripAccents, collapse, canonicalTone };
