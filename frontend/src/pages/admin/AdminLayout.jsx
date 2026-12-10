import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router';
import { api } from '../../lib/api';
import { displayName } from '../../lib/format';
import { useAuth } from '../../state/AuthContext';
import { useChat, useSocketEvent } from '../../state/ChatContext';

const TABS = [
  { to: '/admin', label: 'Hàng chờ duyệt', end: true, badge: 'queue' },
  { to: '/admin/messages', label: 'Tra cứu tin' },
  { to: '/admin/postchecks', label: 'Hậu kiểm', badge: 'postcheck' },
  { to: '/admin/rules', label: 'Từ khoá' },
  { to: '/admin/hashes', label: 'Hash media' },
  { to: '/admin/stats', label: 'Thống kê' },
  { to: '/admin/config', label: 'Cấu hình' },
];

export default function AdminLayout() {
  const { user } = useAuth();
  const { connected } = useChat();
  const [counts, setCounts] = useState({ queue: null, postcheck: null });

  const refresh = useCallback(async () => {
    try {
      const [q, p] = await Promise.all([api('/admin/reviews', { query: { limit: 1 } }), api('/admin/postchecks', { query: { resolved: 'false', limit: 1 } })]);
      setCounts({ queue: q.total, postcheck: p.total });
    } catch {
      /* mất quyền / mạng: bỏ qua, trang con sẽ báo lỗi */
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);
  useSocketEvent('review_queue_changed', (p) => {
    if (p.added || p.removed) refresh();
  });
  useSocketEvent('postcheck_flagged', refresh);

  return (
    <div className="admin">
      <header className="admin-header">
        <Link to="/" className="brand">
          <img src="/favicon.svg" alt="" width="26" height="26" />
          <span>ChatShield · Kiểm duyệt</span>
        </Link>
        <nav className="admin-tabs">
          {TABS.map((t) => (
            <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
              {t.label}
              {t.badge && counts[t.badge] > 0 && <span className="badge">{counts[t.badge]}</span>}
            </NavLink>
          ))}
        </nav>
        <span className="admin-user">
          {!connected && <span className="chip warn">mất kết nối</span>}
          {displayName(user)}
          <Link to="/" className="btn small">Về chat</Link>
        </span>
      </header>
      <main className="admin-main">
        <Outlet context={{ refreshCounts: refresh }} />
      </main>
    </div>
  );
}
