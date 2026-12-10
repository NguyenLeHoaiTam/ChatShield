// Khớp theo RANH GIỚI ÂM TIẾT, không khớp chuỗi con (DESIGN 9.2.2, 9.2.3).
// Rule cũng là chuỗi âm tiết; matcher là trie trên token, O(số token × độ dài cụm dài nhất × số biến thể).
//
//   block      cụm chắc chắn vi phạm → chặn ở tầng 1, không gọi API
//   watch      từ đa nghĩa → không chặn, gắn cờ rồi sang tầng 2 với ngưỡng siết hơn
//   exception  cụm vô hại chứa từ watchlist; hit watch nằm TRỌN trong span của exception bị bỏ
//
// Dạng có dấu luôn được khớp. Dạng không dấu chỉ khớp rule có matchUnaccented, và chỉ trên những âm
// tiết người dùng gõ không dấu; rule 1 âm tiết khớp dạng không dấu thì chỉ hạ thành watch, không chặn.

const newNode = () => ({ next: new Map(), rules: [] });

const insert = (root, tokens, rule) => {
  let node = root;
  for (const t of tokens) {
    if (!node.next.has(t)) node.next.set(t, newNode());
    node = node.next.get(t);
  }
  node.rules.push(rule);
};

/**
 * @param {object[]} rules  { _id, phrase, tokens[], unaccentedTokens[], list, category, matchUnaccented }
 *                          (tokens lấy từ normalizePhrase lúc lưu rule)
 * @param {number} version  rulesVersion
 */
const compileRules = (rules, version = 0) => {
  const accented = newNode();
  const unaccented = newNode();
  let count = 0;
  for (const r of rules) {
    if (!r.tokens?.length) continue;
    const rule = {
      id: String(r._id ?? r.id ?? r.phrase),
      phrase: r.phrase,
      list: r.list,
      category: r.category ?? null,
      matchUnaccented: Boolean(r.matchUnaccented),
      syllables: r.tokens.length,
    };
    insert(accented, r.tokens, rule);
    if (rule.matchUnaccented) insert(unaccented, r.unaccentedTokens, rule);
    count += 1;
  }
  return { accented, unaccented, version, count };
};

/**
 * Mọi hit bắt đầu tại token i (DFS vì mỗi token có nhiều dạng).
 * Chế độ không dấu chỉ đi qua token người dùng gõ không dấu (token.plain).
 */
const walk = (root, tokens, i, key, emit) => {
  const stack = [[root, i]];
  while (stack.length) {
    const [node, j] = stack.pop();
    if (j >= tokens.length) continue;
    if (key === 'unaccented' && !tokens[j].plain) continue;
    for (const form of tokens[j][key]) {
      const child = node.next.get(form);
      if (!child) continue;
      for (const rule of child.rules) emit(rule, i, j);
      stack.push([child, j + 1]);
    }
  }
};

/**
 * @param {ReturnType<import('./normalize/vietnamese').normalizeText>} norm
 * @param {ReturnType<typeof compileRules>} compiled
 * @param {string} originalText  để trích đoạn gốc làm bằng chứng
 */
const matchText = (norm, compiled, originalText = '') => {
  const raw = new Map(); // khử trùng: cùng rule, cùng vị trí gốc, cùng chế độ
  norm.streams.forEach((tokens) => {
    for (let i = 0; i < tokens.length; i += 1) {
      for (const [root, key, mode] of [
        [compiled.accented, 'forms', 'accented'],
        [compiled.unaccented, 'unaccented', 'unaccented'],
      ]) {
        walk(root, tokens, i, key, (rule, from, to) => {
          const start = tokens[from].start;
          const end = tokens[to].end;
          const k = `${rule.id}|${start}|${end}|${mode}`;
          if (!raw.has(k)) {
            raw.set(k, {
              rule,
              start,
              end,
              mode,
              normalized: tokens.slice(from, to + 1).map((t) => (mode === 'accented' ? t.forms[0] : t.unaccented[0])).join(' '),
            });
          }
        });
      }
    }
  });

  // Đã khớp có dấu thì bỏ bản không dấu trùng vị trí của cùng rule
  const hits = [...raw.values()].filter(
    (h) => h.mode === 'accented' || !raw.has(`${h.rule.id}|${h.start}|${h.end}|accented`)
  );

  const toHit = (h, list) => ({
    ruleId: h.rule.id,
    phrase: h.rule.phrase,
    list,
    originalList: h.rule.list,
    category: h.rule.category,
    start: h.start,
    end: h.end,
    matched: originalText.slice(h.start, h.end),
    normalized: h.normalized,
    unaccented: h.mode === 'unaccented',
    downgraded: list !== h.rule.list,
  });

  const exceptions = hits.filter((h) => h.rule.list === 'exception').map((h) => toHit(h, 'exception'));
  const block = [];
  const watch = [];
  const suppressed = [];
  for (const h of hits) {
    if (h.rule.list === 'exception') continue;
    // Rule 1 âm tiết khớp dạng không dấu: va chạm quá nhiều (dam = đâm / dâm / dám / đầm) → chỉ watch
    const list = h.rule.list === 'block' && h.mode === 'unaccented' && h.rule.syllables === 1 ? 'watch' : h.rule.list;
    const hit = toHit(h, list);
    if (list === 'watch' && exceptions.some((e) => e.start <= hit.start && hit.end <= e.end)) {
      suppressed.push(hit);
    } else if (list === 'block') {
      block.push(hit);
    } else {
      watch.push(hit);
    }
  }
  const byPos = (a, b) => a.start - b.start || b.end - a.end;
  return {
    block: block.sort(byPos),
    watch: watch.sort(byPos),
    suppressed: suppressed.sort(byPos),
    exceptions: exceptions.sort(byPos),
  };
};

module.exports = { compileRules, matchText };
