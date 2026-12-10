// Quản lý blocklist / watchlist / ngoại lệ (tầng 1) + ô "thử câu" (DESIGN 16). Worker nạp lại rule trong ≤ 10 giây.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { CATEGORY_LABELS, categoryLabel, reasonLabel } from '../../lib/format';
import RuleFields, { LIST_LABELS, emptyRule, ruleBody } from '../../components/admin/RuleFields';

const PAGE = 50;
const DECISION_LABELS = { allow: 'Cho qua tầng 1', review: 'Đưa admin', block: 'Chặn ngay' };

function RuleTester() {
  const [text, setText] = useState('');
  const [res, setRes] = useState(null);
  const [error, setError] = useState(null);

  const run = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    try {
      setRes(await api('/admin/rules/test', { method: 'POST', body: { text } }));
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  };

  const hits = res ? [...res.hits.block, ...res.hits.watch, ...res.hits.suppressed, ...res.hits.exceptions] : [];
  return (
    <section className="card">
      <h3>Thử một câu qua tầng 1</h3>
      <form onSubmit={run} className="input-row">
        <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="vd t.a.o g.i.ế.t m.à.y" />
        <button className="btn primary">Thử</button>
      </form>
      {error && <div className="form-error">{error}</div>}
      {res && (
        <div className="tester">
          <p>
            Kết quả: <strong className={`decision-${res.decision}`}>{DECISION_LABELS[res.decision] ?? res.decision}</strong>
            {res.category ? ` · ${categoryLabel(res.category)}` : ''}
            {res.watchCategories?.length ? ` · gắn cờ: ${res.watchCategories.map(categoryLabel).join(', ')}` : ''}
            {res.decision === 'allow' && ' (tin sẽ đi tiếp sang provider ở tầng 2)'}
          </p>
          <p className="muted">
            Lý do: {res.reasons.map(reasonLabel).join(', ') || '—'} · rules v{res.rulesVersion}
          </p>
          <div>
            Sau chuẩn hoá:
            {res.normalized.map((n, i) => (
              <code key={i} className="block">{n}</code>
            ))}
          </div>
          {hits.length > 0 && (
            <table className="table compact">
              <thead>
                <tr><th>Đoạn khớp</th><th>Rule</th><th>Danh sách</th><th>Danh mục</th><th>Ghi chú</th></tr>
              </thead>
              <tbody>
                {hits.map((h, i) => (
                  <tr key={i}>
                    <td>"{h.matched}"</td>
                    <td>{h.phrase}</td>
                    <td>{LIST_LABELS[h.list] ?? h.list}</td>
                    <td>{categoryLabel(h.category)}</td>
                    <td className="muted">
                      {res.hits.suppressed.includes(h) && 'bị ngoại lệ bỏ qua '}
                      {h.downgraded && `hạ từ ${h.originalList} (khớp không dấu) `}
                      {h.unaccented && 'khớp dạng không dấu'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}

function RuleRow({ rule, onChanged, onDeleted }) {
  const [edit, setEdit] = useState(null);
  const [error, setError] = useState(null);

  const save = async (patch) => {
    try {
      const res = await api(`/admin/rules/${rule.id}`, { method: 'PATCH', body: patch });
      onChanged(res.rule);
      setEdit(null);
      setError(null);
    } catch (e) {
      setError(e.message);
    }
  };
  const remove = async () => {
    if (!window.confirm(`Xoá cụm "${rule.phrase}"?`)) return;
    try {
      await api(`/admin/rules/${rule.id}`, { method: 'DELETE' });
      onDeleted(rule.id);
    } catch (e) {
      setError(e.message);
    }
  };

  if (edit) {
    return (
      <tr className="editing">
        <td colSpan={6}>
          <RuleFields value={edit} onChange={setEdit} />
          {error && <div className="form-error">{error}</div>}
          <div className="input-row">
            <button type="button" className="btn primary small" onClick={() => save(ruleBody(edit))}>Lưu</button>
            <button type="button" className="btn small" onClick={() => setEdit(null)}>Huỷ</button>
          </div>
        </td>
      </tr>
    );
  }
  return (
    <tr className={rule.enabled ? '' : 'disabled'}>
      <td>
        <strong>{rule.phrase}</strong>
        {rule.normalized !== rule.phrase && <small className="block muted">{rule.normalized}</small>}
        {error && <small className="block error">{error}</small>}
      </td>
      <td>{LIST_LABELS[rule.list]}</td>
      <td>{categoryLabel(rule.category) || '—'}</td>
      <td>{rule.matchUnaccented ? 'có' : '—'}</td>
      <td>
        <span className="chip">{rule.source}</span>
        {rule.note && <small className="block muted">{rule.note}</small>}
      </td>
      <td className="actions">
        <label className="check">
          <input type="checkbox" checked={rule.enabled} onChange={(e) => save({ enabled: e.target.checked })} /> bật
        </label>
        <button type="button" className="btn small" onClick={() => setEdit({ phrase: rule.phrase, list: rule.list, category: rule.category ?? 'violence', matchUnaccented: rule.matchUnaccented })}>Sửa</button>
        <button type="button" className="btn small danger" onClick={remove}>Xoá</button>
      </td>
    </tr>
  );
}

export default function RulesPage() {
  const [filters, setFilters] = useState({ list: '', category: '', q: '', enabled: '', source: '' });
  const [data, setData] = useState({ items: [], total: 0, rulesVersion: null, offset: 0 });
  const [error, setError] = useState(null);
  const [draft, setDraft] = useState(() => emptyRule());
  const [note, setNote] = useState('');
  const [createMsg, setCreateMsg] = useState(null);

  const load = useCallback(
    async (offset = 0) => {
      try {
        const res = await api('/admin/rules', { query: { ...filters, limit: PAGE, offset } });
        setData({ ...res, offset });
        setError(null);
      } catch (e) {
        setError(e.message);
      }
    },
    [filters]
  );
  useEffect(() => {
    const t = setTimeout(() => load(0), 250);
    return () => clearTimeout(t);
  }, [load]);

  const create = async (e) => {
    e.preventDefault();
    try {
      const res = await api('/admin/rules', { method: 'POST', body: { ...ruleBody(draft), ...(note.trim() ? { note: note.trim() } : {}) } });
      setCreateMsg({ ok: true, text: `Đã thêm "${res.rule.phrase}" (chuẩn hoá: ${res.rule.normalized}). Worker áp dụng trong ≤ 10 giây.` });
      setDraft(emptyRule(draft.category));
      setNote('');
      load(0);
    } catch (err) {
      setCreateMsg({ ok: false, text: err.code === 'DUPLICATE' ? 'Cụm này đã có trong danh sách (sau khi chuẩn hoá)' : err.message });
    }
  };

  const set = (k) => (e) => setFilters({ ...filters, [k]: e.target.value });
  return (
    <div className="page">
      <RuleTester />
      <section className="card">
        <h3>Thêm cụm từ</h3>
        <form onSubmit={create}>
          <RuleFields value={draft} onChange={setDraft} />
          <div className="input-row">
            <input className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ghi chú (không bắt buộc)" />
            <button className="btn primary" disabled={!draft.phrase.trim()}>Thêm</button>
          </div>
        </form>
        {createMsg && <div className={createMsg.ok ? 'banner info' : 'form-error'}>{createMsg.text}</div>}
      </section>
      <section className="card">
        <div className="toolbar">
          <input className="input" type="search" placeholder="Tìm cụm từ…" value={filters.q} onChange={set('q')} />
          <select className="input" value={filters.list} onChange={set('list')}>
            <option value="">Mọi danh sách</option>
            {Object.entries(LIST_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
          <select className="input" value={filters.category} onChange={set('category')}>
            <option value="">Mọi danh mục</option>
            {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
          <select className="input" value={filters.enabled} onChange={set('enabled')}>
            <option value="">Bật + tắt</option>
            <option value="true">Đang bật</option>
            <option value="false">Đang tắt</option>
          </select>
          <select className="input" value={filters.source} onChange={set('source')}>
            <option value="">Mọi nguồn</option>
            <option value="seed">seed</option>
            <option value="admin">admin</option>
          </select>
        </div>
        {error && <div className="banner error">{error}</div>}
        <p className="muted">
          {data.total} cụm · rules v{data.rulesVersion ?? '—'}
        </p>
        <table className="table">
          <thead>
            <tr><th>Cụm từ</th><th>Danh sách</th><th>Danh mục</th><th>Không dấu</th><th>Nguồn</th><th /></tr>
          </thead>
          <tbody>
            {data.items.map((r) => (
              <RuleRow
                key={r.id}
                rule={r}
                onChanged={(nr) => setData((d) => ({ ...d, items: d.items.map((x) => (x.id === nr.id ? nr : x)) }))}
                onDeleted={(id) => setData((d) => ({ ...d, items: d.items.filter((x) => x.id !== id), total: d.total - 1 }))}
              />
            ))}
          </tbody>
        </table>
        <div className="pager">
          <button type="button" className="btn small" disabled={data.offset === 0} onClick={() => load(Math.max(0, data.offset - PAGE))}>‹ Trước</button>
          <span className="muted">
            {data.total ? `${data.offset + 1}–${Math.min(data.offset + PAGE, data.total)}` : '0'} / {data.total}
          </span>
          <button type="button" className="btn small" disabled={data.offset + PAGE >= data.total} onClick={() => load(data.offset + PAGE)}>Sau ›</button>
        </div>
      </section>
    </div>
  );
}
