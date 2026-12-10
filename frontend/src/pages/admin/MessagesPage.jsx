// Tra cứu tin đã chặn / đã duyệt / mọi trạng thái (DESIGN 16 "Lịch sử"). Admin xem được cả media của tin bị chặn.
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../../lib/api';
import { categoryLabel, displayName, formatTime, STATUS_LABELS } from '../../lib/format';
import MessageDetail, { StatusChip } from '../../components/admin/MessageDetail';

export default function MessagesPage() {
  const [params, setParams] = useSearchParams();
  const filters = { status: params.get('status') ?? 'blocked', type: params.get('type') ?? '', decidedBy: params.get('decidedBy') ?? '' };
  const [list, setList] = useState({ items: [], nextCursor: null, loading: true, error: null });
  const [selectedId, setSelectedId] = useState(params.get('id'));
  const [detail, setDetail] = useState(null);

  const load = useCallback(
    async (cursor = null) => {
      try {
        const res = await api('/admin/messages', { query: { ...filters, limit: 50, cursor } });
        setList((l) => ({ items: cursor ? [...l.items, ...res.items] : res.items, nextCursor: res.nextCursor, loading: false, error: null }));
      } catch (e) {
        setList((l) => ({ ...l, loading: false, error: e.message }));
      }
    },
    [filters.status, filters.type, filters.decidedBy] // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!selectedId) return;
    setDetail(null);
    api(`/admin/messages/${selectedId}`).then(setDetail).catch(() => setDetail(null));
  }, [selectedId]);

  const setFilter = (k, v) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  return (
    <div className="split">
      <section className="split-list">
        <div className="toolbar">
          <select className="input" value={filters.status} onChange={(e) => setFilter('status', e.target.value)}>
            {Object.entries(STATUS_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
          <select className="input" value={filters.type} onChange={(e) => setFilter('type', e.target.value)}>
            <option value="">Mọi loại</option>
            <option value="text">Text</option>
            <option value="image">Ảnh</option>
            <option value="video">Video</option>
          </select>
          <select className="input" value={filters.decidedBy} onChange={(e) => setFilter('decidedBy', e.target.value)}>
            <option value="">Ai quyết cũng được</option>
            <option value="system">Hệ thống tự quyết</option>
            <option value="admin">Admin quyết</option>
          </select>
        </div>
        {list.error && <div className="banner error">{list.error}</div>}
        <ul className="queue">
          {list.items.map((i) => (
            <li key={i.id}>
              <button type="button" className={`queue-item ${i.id === selectedId ? 'active' : ''}`} onClick={() => setSelectedId(i.id)}>
                <span className="queue-top">
                  <StatusChip status={i.status} />
                  <strong>{displayName(i.sender)}</strong>
                  <small className="muted">{formatTime(i.createdAt)}</small>
                </span>
                <span className="queue-preview">{i.preview ?? (i.type === 'image' ? '[Ảnh]' : '[Video]')}</span>
                <span className="chips">
                  {i.final?.category && <span className="chip strong">{categoryLabel(i.final.category)}</span>}
                  {i.final && <span className="chip">{i.final.decidedBy === 'admin' ? 'admin' : `tầng ${i.final.tier}`}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {!list.loading && list.items.length === 0 && <p className="empty">Không có tin nào.</p>}
        {list.nextCursor && (
          <button type="button" className="btn block" onClick={() => load(list.nextCursor)}>Tải thêm</button>
        )}
      </section>
      <section className="split-detail">
        {!selectedId && <p className="empty">Chọn một tin để xem bằng chứng và lịch sử quyết định.</p>}
        {detail?.moderation.status === 'review' && (
          <div className="banner info">
            Tin đang chờ duyệt. <Link to={`/admin?id=${detail.id}`}>Mở trong hàng chờ để quyết định</Link>
          </div>
        )}
        <MessageDetail detail={detail} />
      </section>
    </div>
  );
}
