// Danh sách SHA-256 media đã duyệt / đã chặn (tầng 1 cho ảnh, video) và đảo verdict (DESIGN 9.3, 16).
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../lib/api';
import { BLOCKABLE_CATEGORIES, CATEGORY_LABELS, categoryLabel, formatDateTime } from '../../lib/format';

const PAGE = 50;

function FlipButton({ hash, onChanged }) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState('sexual');
  const [error, setError] = useState(null);
  const toBlocked = hash.verdict === 'approved';

  const flip = async () => {
    try {
      const res = await api(`/admin/hashes/${hash.sha256.replace(/^sha256:/, '')}`, {
        method: 'PATCH',
        body: toBlocked ? { verdict: 'blocked', category } : { verdict: 'approved' },
      });
      onChanged(res);
      setOpen(false);
    } catch (e) {
      setError(e.message);
    }
  };

  if (!open) {
    return (
      <button type="button" className={`btn small ${toBlocked ? 'danger' : 'success'}`} onClick={() => setOpen(true)}>
        {toBlocked ? 'Đổi thành chặn' : 'Đổi thành duyệt'}
      </button>
    );
  }
  return (
    <span className="input-row">
      {toBlocked && (
        <select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>
          {BLOCKABLE_CATEGORIES.map((c) => (
            <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>
          ))}
        </select>
      )}
      <button type="button" className="btn small primary" onClick={flip}>Xác nhận</button>
      <button type="button" className="btn small" onClick={() => setOpen(false)}>Huỷ</button>
      {error && <small className="error">{error}</small>}
    </span>
  );
}

export default function HashesPage() {
  const [filters, setFilters] = useState({ verdict: '', kind: '', source: '' });
  const [data, setData] = useState({ items: [], total: 0, offset: 0 });
  const [error, setError] = useState(null);

  const load = useCallback(
    async (offset = 0) => {
      try {
        const res = await api('/admin/hashes', { query: { ...filters, limit: PAGE, offset } });
        setData({ ...res, offset });
        setError(null);
      } catch (e) {
        setError(e.message);
      }
    },
    [filters]
  );
  useEffect(() => {
    load(0);
  }, [load]);

  const set = (k) => (e) => setFilters({ ...filters, [k]: e.target.value });
  return (
    <div className="page">
      <section className="card">
        <p className="hint">
          Mỗi file ảnh / video đã có kết luận được nhớ theo SHA-256. Gửi lại đúng file đó (forward, tải lại) thì tầng 1 quyết định ngay,
          không gọi provider. Bản ghi do admin đặt không bị hệ thống ghi đè.
        </p>
        <div className="toolbar">
          <select className="input" value={filters.verdict} onChange={set('verdict')}>
            <option value="">Duyệt + chặn</option>
            <option value="approved">Đã duyệt</option>
            <option value="blocked">Đã chặn</option>
          </select>
          <select className="input" value={filters.kind} onChange={set('kind')}>
            <option value="">Ảnh + video</option>
            <option value="image">Ảnh</option>
            <option value="video">Video</option>
          </select>
          <select className="input" value={filters.source} onChange={set('source')}>
            <option value="">Mọi nguồn</option>
            <option value="system">Hệ thống</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        {error && <div className="banner error">{error}</div>}
        <table className="table">
          <thead>
            <tr><th>SHA-256</th><th>Loại</th><th>Kết luận</th><th>Nguồn</th><th>Lượt khớp</th><th>Cập nhật</th><th /></tr>
          </thead>
          <tbody>
            {data.items.map((h) => (
              <tr key={h.sha256}>
                <td className="mono" title={h.sha256}>
                  {h.sha256.replace(/^sha256:/, '').slice(0, 16)}…
                  {h.firstMessageId && (
                    <small className="block">
                      <Link to={`/admin/messages?status=${h.verdict === 'blocked' ? 'blocked' : 'approved'}&id=${h.firstMessageId}`}>xem tin đầu tiên</Link>
                    </small>
                  )}
                </td>
                <td>{h.kind === 'image' ? 'Ảnh' : 'Video'}</td>
                <td>
                  <span className={`chip status-${h.verdict === 'blocked' ? 'blocked' : 'approved'}`}>{h.verdict === 'blocked' ? 'Chặn' : 'Duyệt'}</span>
                  {h.category && <small className="block">{categoryLabel(h.category)}</small>}
                </td>
                <td>{h.source}</td>
                <td>{h.hits ?? 0}</td>
                <td>{formatDateTime(h.updatedAt)}</td>
                <td>
                  <FlipButton hash={h} onChanged={(nh) => setData((d) => ({ ...d, items: d.items.map((x) => (x.sha256 === nh.sha256 ? nh : x)) }))} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.items.length === 0 && <p className="empty">Chưa có hash nào.</p>}
        <div className="pager">
          <button type="button" className="btn small" disabled={data.offset === 0} onClick={() => load(Math.max(0, data.offset - PAGE))}>‹ Trước</button>
          <span className="muted">{data.total} hash</span>
          <button type="button" className="btn small" disabled={data.offset + PAGE >= data.total} onClick={() => load(data.offset + PAGE)}>Sau ›</button>
        </div>
      </section>
    </div>
  );
}
