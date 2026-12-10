import { CATEGORY_LABELS } from '../../lib/format';

export const LIST_LABELS = { block: 'Blocklist (chặn)', watch: 'Watchlist (gắn cờ)', exception: 'Ngoại lệ' };

/** Ô nhập một rule tầng 1: cụm từ, danh sách, danh mục, khớp dạng không dấu */
export default function RuleFields({ value, onChange, children }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return (
    <div className="rule-fields">
      <label className="grow">
        Cụm từ
        <span className="input-row">
          <input className="input" maxLength={200} value={value.phrase} onChange={set('phrase')} placeholder="vd quả táo độc" />
          {children}
        </span>
      </label>
      <label>
        Danh sách
        <select className="input" value={value.list} onChange={set('list')}>
          {Object.entries(LIST_LABELS).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>
      </label>
      {value.list !== 'exception' && (
        <label>
          Danh mục
          <select className="input" value={value.category} onChange={set('category')}>
            {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </label>
      )}
      <label className="check">
        <input type="checkbox" checked={Boolean(value.matchUnaccented)} onChange={set('matchUnaccented')} />
        Khớp cả khi gõ không dấu
      </label>
    </div>
  );
}

export const emptyRule = (category = 'violence') => ({ phrase: '', list: 'block', category, matchUnaccented: false });

/** Bỏ các trường thừa trước khi gửi */
export const ruleBody = (r) => ({
  phrase: r.phrase.trim(),
  list: r.list,
  ...(r.list === 'exception' ? {} : { category: r.category }),
  matchUnaccented: Boolean(r.matchUnaccented),
  ...(r.note ? { note: r.note } : {}),
});
