// Thống kê (DESIGN 16): hàng KPI + số tin theo trạng thái (thanh ngang một màu) + các bảng provider / queue /
// breaker. Không có chuỗi thời gian nên không vẽ biểu đồ đường; số liệu chi tiết nằm trong bảng.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { formatDuration, percent, reasonLabel, STATUS_LABELS } from '../../lib/format';

const WINDOWS = [
  [1, '1 giờ'],
  [24, '24 giờ'],
  [24 * 7, '7 ngày'],
  [24 * 30, '30 ngày'],
];
const STATUS_ORDER = ['approved', 'blocked', 'review', 'pending', 'error'];
const BY_LABELS = { system: 'Hệ thống', admin: 'Admin' };
const DECISION_LABELS = { allow: 'Cho qua', block: 'Chặn' };
const nf = new Intl.NumberFormat('vi-VN');
const num = (v) => (v == null ? '—' : nf.format(v));

function StatTile({ label, value, caption }) {
  return (
    <div className="stat-tile">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {caption && <span className="stat-caption">{caption}</span>}
    </div>
  );
}

/** Thanh ngang xếp từ lớn tới nhỏ, một màu; giá trị in ở đầu thanh; rê chuột xem tỉ lệ */
function BarList({ rows }) {
  const total = rows.reduce((s, r) => s + r.value, 0);
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="bar-list">
      {rows.map((r) => (
        <li key={r.key} title={`${r.label}: ${nf.format(r.value)} tin (${percent(total ? r.value / total : null)})`}>
          <span className="bar-name">{r.label}</span>
          <span className="bar-track">
            {r.value > 0 && <span className="bar-fill" style={{ width: `${(r.value / max) * 100}%` }} />}
            <span className="bar-value">{nf.format(r.value)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

const BREAKER = {
  closed: { cls: 'good', icon: '✓', label: 'Đóng (bình thường)' },
  open: { cls: 'critical', icon: '✕', label: 'Mở (đang ngắt, dùng dự phòng)' },
  halfOpen: { cls: 'warning', icon: '!', label: 'Nửa mở (đang thử lại)' },
  half_open: { cls: 'warning', icon: '!', label: 'Nửa mở (đang thử lại)' },
};

export default function StatsPage() {
  const [hours, setHours] = useState(24);
  const [s, setS] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      setS(await api('/admin/stats', { query: { hours } }));
      setError(null);
    } catch (e) {
      setError(e.message);
    }
  }, [hours]);
  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  if (!s) return <div className="page">{error ? <div className="banner error">{error}</div> : <p className="muted">Đang tải…</p>}</div>;

  const byStatus = s.messages.byStatus;
  const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
  const statusRows = STATUS_ORDER.map((k) => ({ key: k, label: STATUS_LABELS[k], value: byStatus[k] ?? 0 })).sort((a, b) => b.value - a.value);
  const waiting = Object.values(s.review.waiting).reduce((a, b) => a + b, 0);
  const admin = s.review.admin;

  return (
    <div className="page stats">
      <div className="toolbar between">
        <div className="segmented" role="group" aria-label="Khoảng thời gian">
          {WINDOWS.map(([h, label]) => (
            <button key={h} type="button" className={h === hours ? 'active' : ''} onClick={() => setHours(h)}>{label}</button>
          ))}
        </div>
        <small className="muted">Tự cập nhật mỗi 15 giây</small>
      </div>
      {error && <div className="banner error">{error}</div>}

      <section className="kpi-row">
        <StatTile label="Tin đã gửi" value={num(total)} caption={`trong ${WINDOWS.find(([h]) => h === hours)?.[1]}`} />
        <StatTile label="Tầng 1 tự quyết" value={percent(s.decisions.tier1Share)} caption="không phải gọi API (từ khoá, hash)" />
        <StatTile label="Lấy từ cache" value={num(s.decisions.cacheHits)} caption="tin text trùng, không gọi lại API" />
        <StatTile label="Đang chờ duyệt" value={num(waiting)} caption={s.review.oldestWaitingMs != null ? `lâu nhất ${formatDuration(s.review.oldestWaitingMs)}` : 'hàng chờ trống'} />
        <StatTile label="Admin chặn" value={percent(admin.blockRate)} caption={`${num(admin.block)} chặn / ${num(admin.allow + admin.block)} quyết định`} />
        <StatTile label="Text dùng dự phòng" value={percent(s.providers.fallbackRate.text)} caption="số lần gọi dự phòng thành công / số lần có kết quả" />
      </section>

      <div className="grid-2">
        <section className="card">
          <h3>Tin theo trạng thái</h3>
          <BarList rows={statusRows} />
        </section>
        <section className="card">
          <h3>Quyết định cuối</h3>
          <table className="table compact">
            <thead>
              <tr><th>Ai quyết</th><th className="n">Tầng</th><th>Kết luận</th><th className="n">Số tin</th></tr>
            </thead>
            <tbody>
              {s.decisions.final
                .slice()
                .sort((a, b) => b.n - a.n)
                .map((f, i) => (
                  <tr key={i}>
                    <td>{BY_LABELS[f.decidedBy] ?? f.decidedBy}</td>
                    <td className="n">{f.tier}</td>
                    <td>{DECISION_LABELS[f.decision] ?? f.decision}</td>
                    <td className="n">{num(f.n)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          {s.decisions.final.length === 0 && <p className="empty">Chưa có.</p>}
        </section>
      </div>

      <section className="card">
        <h3>Admin quyết định theo lý do vào hàng chờ</h3>
        <p className="hint">Tỉ lệ chặn của từng lý do cho biết vùng "chờ duyệt" có hợp lý không: gần 0% nghĩa là ngưỡng thấp đang đặt quá chặt (đưa admin nhiều tin vô hại).</p>
        <table className="table compact">
          <thead>
            <tr><th>Lý do</th><th className="n">Duyệt</th><th className="n">Chặn</th><th className="n">Tỉ lệ chặn</th></tr>
          </thead>
          <tbody>
            {Object.entries(admin.byReason).map(([reason, v]) => (
              <tr key={reason}>
                <td>{reasonLabel(reason)}</td>
                <td className="n">{num(v.allow)}</td>
                <td className="n">{num(v.block)}</td>
                <td className="n">{percent(v.allow + v.block ? v.block / (v.allow + v.block) : null)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {Object.keys(admin.byReason).length === 0 && <p className="empty">Admin chưa quyết định tin nào trong khoảng này.</p>}
      </section>

      <section className="card">
        <h3>Provider</h3>
        <table className="table compact">
          <thead>
            <tr><th>Provider</th><th>Loại</th><th>Vai trò</th><th className="n">Số lần gọi</th><th className="n">Lỗi</th><th className="n">p50</th><th className="n">p95</th><th>Mã lỗi</th></tr>
          </thead>
          <tbody>
            {s.providers.items.map((p, i) => (
              <tr key={i}>
                <td>{p.provider}</td>
                <td>{p.kind}</td>
                <td>{p.isFallback ? 'dự phòng' : 'chính'}</td>
                <td className="n">{num(p.calls)}</td>
                <td className="n">{percent(p.errorRate)}</td>
                <td className="n">{p.p50Ms == null ? '—' : `${Math.round(p.p50Ms)} ms`}</td>
                <td className="n">{p.p95Ms == null ? '—' : `${Math.round(p.p95Ms)} ms`}</td>
                <td>{Object.entries(p.errors).map(([c, n]) => `${c} × ${n}`).join(', ') || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {s.providers.items.length === 0 && <p className="empty">Chưa gọi provider nào trong khoảng này.</p>}
      </section>

      <div className="grid-2">
        <section className="card">
          <h3>Hàng đợi (BullMQ)</h3>
          <table className="table compact">
            <thead>
              <tr><th>Queue</th><th className="n">Đang chờ</th><th className="n">Đang chạy</th><th className="n">Hẹn giờ</th><th className="n">Lỗi</th></tr>
            </thead>
            <tbody>
              {Object.entries(s.queues).map(([name, c]) => (
                <tr key={name}>
                  <td>{name}</td>
                  {c.error ? (
                    <td colSpan={4} className="error">{c.error}</td>
                  ) : (
                    <>
                      <td className="n">{num((c.waiting ?? 0) + (c.prioritized ?? 0) + (c['waiting-children'] ?? 0))}</td>
                      <td className="n">{num(c.active)}</td>
                      <td className="n">{num(c.delayed)}</td>
                      <td className="n">{num(c.failed)}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="card">
          <h3>Circuit breaker</h3>
          <table className="table compact">
            <thead>
              <tr><th>Loại</th><th>Vai trò</th><th>Worker</th><th>Trạng thái</th></tr>
            </thead>
            <tbody>
              {s.breakers.map((b, i) => {
                const st = BREAKER[b.state] ?? { cls: 'warning', icon: '?', label: b.state };
                return (
                  <tr key={i}>
                    <td>{b.kind}</td>
                    <td>{b.role === 'primary' ? 'chính' : 'dự phòng'}</td>
                    <td className="mono small">{b.workerId}</td>
                    <td>
                      <span className={`status-dot ${st.cls}`} aria-hidden="true">{st.icon}</span> {st.label}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {s.breakers.length === 0 && <p className="empty">Không có worker nào đang báo trạng thái (worker chưa chạy?).</p>}
        </section>
      </div>

      <div className="grid-2">
        <section className="card">
          <h3>Hậu kiểm</h3>
          <table className="table compact">
            <thead>
              <tr><th>Trạng thái</th><th>Đã xử lý</th><th className="n">Số tin</th></tr>
            </thead>
            <tbody>
              {s.postcheck.map((p, i) => (
                <tr key={i}>
                  <td>{p.status === 'flagged' ? 'Gắn cờ vi phạm' : p.status === 'clean' ? 'Sạch' : 'Chờ quét lại'}</td>
                  <td>{p.resolved ? 'rồi' : 'chưa'}</td>
                  <td className="n">{num(p.n)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {s.postcheck.length === 0 && <p className="empty">Chưa có tin nào cần hậu kiểm.</p>}
        </section>
        <section className="card">
          <h3>Nhãn provider chưa map</h3>
          <p className="hint">Nhãn lạ provider trả về mà chưa có trong bảng mapping (11.x). Nhiều thì nên bổ sung mapping.</p>
          <table className="table compact">
            <thead>
              <tr><th>Provider</th><th>Nhãn</th><th className="n">Số lần</th></tr>
            </thead>
            <tbody>
              {s.unmappedLabels.map((u, i) => (
                <tr key={i}>
                  <td>{u.provider}</td>
                  <td>{u.label}</td>
                  <td className="n">{num(u.n)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {s.unmappedLabels.length === 0 && <p className="empty">Không có.</p>}
        </section>
      </div>
    </div>
  );
}
