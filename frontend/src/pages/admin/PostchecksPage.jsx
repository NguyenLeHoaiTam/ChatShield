// Hậu kiểm (DESIGN 9.4.4, 16): tin mà provider DỰ PHÒNG đã cho qua, provider chính quét lại thấy vi phạm. Tin đã
// giao nên không gỡ; admin xem, ghi chú, có thể thêm mẫu câu vào watchlist, rồi đánh dấu đã xử lý.
import { useCallback, useEffect, useState } from 'react';
import { useOutletContext } from 'react-router';
import { api } from '../../lib/api';
import { displayName, formatDateTime, reasonLabel } from '../../lib/format';
import { useSocketEvent } from '../../state/ChatContext';
import MessageDetail from '../../components/admin/MessageDetail';
import RuleFields, { emptyRule, ruleBody } from '../../components/admin/RuleFields';

function ResolveForm({ id, onDone }) {
  const [note, setNote] = useState('');
  const [addRule, setAddRule] = useState(false);
  const [rule, setRule] = useState(() => ({ ...emptyRule(), list: 'watch' }));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/admin/postchecks/${id}/resolve`, {
        method: 'POST',
        body: { ...(note.trim() ? { note: note.trim() } : {}), ...(addRule && rule.phrase.trim() ? { rule: ruleBody(rule) } : {}) },
      });
      onDone(id);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <div className="decision">
      <label>
        Ghi chú xử lý
        <input className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="vd đã nhắc nhở người gửi" />
      </label>
      <label className="check">
        <input type="checkbox" checked={addRule} onChange={(e) => setAddRule(e.target.checked)} />
        Thêm mẫu câu vào danh sách để lần sau tầng 1 bắt được
      </label>
      {addRule && <RuleFields value={rule} onChange={setRule} />}
      {error && <div className="form-error">{error}</div>}
      <div className="decision-actions">
        <button type="button" className="btn primary" disabled={busy} onClick={submit}>Đánh dấu đã xử lý</button>
      </div>
    </div>
  );
}

export default function PostchecksPage() {
  const { refreshCounts } = useOutletContext() ?? {};
  const [resolved, setResolved] = useState('false');
  const [list, setList] = useState({ items: [], loading: true, error: null });
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await api('/admin/postchecks', { query: { resolved, limit: 100 } });
      setList({ items: res.items, loading: false, error: null });
    } catch (e) {
      setList({ items: [], loading: false, error: e.message });
    }
  }, [resolved]);
  useEffect(() => {
    load();
  }, [load]);
  useSocketEvent('postcheck_flagged', load);

  useEffect(() => {
    if (!selectedId) return;
    setDetail(null);
    api(`/admin/messages/${selectedId}`).then(setDetail).catch(() => setDetail(null));
  }, [selectedId]);

  return (
    <div className="split">
      <section className="split-list">
        <div className="toolbar">
          <select className="input" value={resolved} onChange={(e) => setResolved(e.target.value)}>
            <option value="false">Chưa xử lý</option>
            <option value="true">Đã xử lý</option>
          </select>
        </div>
        <p className="hint">Tin do provider dự phòng cho qua lúc provider chính lỗi, sau đó provider chính quét lại thấy vi phạm. Tin đã tới người nhận nên không gỡ.</p>
        {list.error && <div className="banner error">{list.error}</div>}
        <ul className="queue">
          {list.items.map((i) => (
            <li key={i.id}>
              <button type="button" className={`queue-item ${i.id === selectedId ? 'active' : ''}`} onClick={() => setSelectedId(i.id)}>
                <span className="queue-top">
                  <strong>{displayName(i.sender)}</strong>
                  <small className="muted">{formatDateTime(i.postcheck?.checkedAt ?? i.publishedAt)}</small>
                </span>
                <span className="queue-preview">{i.text}</span>
                <span className="chips">
                  {(i.postcheck?.result?.reasons ?? []).filter((r) => r !== 'postcheck_flag').slice(0, 3).map((r) => (
                    <span key={r} className="chip strong">{reasonLabel(r)}</span>
                  ))}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {!list.loading && list.items.length === 0 && <p className="empty">Không có tin nào.</p>}
      </section>
      <section className="split-detail">
        {!selectedId && <p className="empty">Chọn một tin để xem.</p>}
        <MessageDetail detail={detail} />
        {detail && detail.moderation.postcheck?.status === 'flagged' && !detail.moderation.postcheck.resolvedAt && (
          <ResolveForm
            key={detail.id}
            id={detail.id}
            onDone={(id) => {
              setList((l) => ({ ...l, items: l.items.filter((x) => x.id !== id) }));
              setSelectedId(null);
              refreshCounts?.();
            }}
          />
        )}
      </section>
    </div>
  );
}
