import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../lib/api';
import { displayName, formatTime } from '../lib/format';
import { selectInbox } from '../state/chatReducer';
import { useChat } from '../state/ChatContext';
import { useAuth } from '../state/AuthContext';
import Avatar from './Avatar';
import PushToggle from './PushToggle';

const otherOf = (conv) => conv?.members?.[0]?.user ?? null;
export const conversationTitle = (conv) => conv?.name || displayName(otherOf(conv));

function UserSearch({ onPick }) {
  const [q, setQ] = useState('');
  const [users, setUsers] = useState([]);
  const [error, setError] = useState(null);

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setUsers([]);
      return undefined;
    }
    const controller = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await api('/users', { query: { q: term }, signal: controller.signal });
        setUsers(res.users);
        setError(null);
      } catch (e) {
        if (e.name !== 'AbortError') setError('Không tìm được người dùng');
      }
    }, 250);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [q]);

  return (
    <div className="user-search">
      <input className="input" type="search" placeholder="Tìm người để nhắn tin…" value={q} onChange={(e) => setQ(e.target.value)} />
      {error && <div className="hint error">{error}</div>}
      {users.length > 0 && (
        <ul className="search-results">
          {users.map((u) => (
            <li key={u._id}>
              <button
                type="button"
                onClick={() => {
                  setQ('');
                  onPick(u);
                }}
              >
                <Avatar user={u} size={32} />
                <span>
                  <strong>{displayName(u)}</strong>
                  <small>@{u.username}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {q.trim() && !users.length && !error && <div className="hint">Không có ai khớp "{q.trim()}"</div>}
    </div>
  );
}

export default function Sidebar({ activeId }) {
  const { state, me, startDirect, connected } = useChat();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const inbox = selectInbox(state);
  const [menu, setMenu] = useState(false);

  const pick = async (u) => {
    const id = await startDirect(u._id);
    navigate(`/c/${id}`);
  };

  return (
    <aside className="sidebar">
      <header className="sidebar-header">
        <div className="brand">
          <img src="/favicon.svg" alt="" width="28" height="28" />
          <span>ChatShield</span>
        </div>
        <div className="sidebar-actions">
          <PushToggle />
          <button type="button" className="icon-btn" onClick={() => setMenu((v) => !v)} aria-expanded={menu} title="Tài khoản">
            <Avatar user={user} size={30} />
          </button>
          {menu && (
            <div className="menu" role="menu">
              <div className="menu-head">
                <strong>{displayName(user)}</strong>
                <small>@{user.username}{user.role === 'admin' ? ' · admin' : ''}</small>
              </div>
              {user.role === 'admin' && (
                <Link to="/admin" className="menu-item" role="menuitem">Trang kiểm duyệt</Link>
              )}
              <button type="button" className="menu-item" role="menuitem" onClick={() => logout()}>Đăng xuất</button>
              <button type="button" className="menu-item" role="menuitem" onClick={() => logout({ all: true })}>Đăng xuất mọi thiết bị</button>
            </div>
          )}
        </div>
      </header>
      {!connected && <div className="banner warn">Đang kết nối lại…</div>}
      <UserSearch onPick={pick} />
      <nav className="conv-list" aria-label="Hộp thư">
        {inbox.length === 0 && state.inboxLoaded && <p className="empty">Chưa có cuộc trò chuyện nào. Tìm một người ở ô phía trên để bắt đầu.</p>}
        {inbox.map((c) => {
          const other = otherOf(c);
          const online = c.members?.some((m) => state.online[String(m.userId)]);
          const lm = c.lastMessage;
          const preview = lm ? `${String(lm.senderId) === me ? 'Bạn: ' : ''}${lm.preview}` : 'Chưa có tin nhắn';
          return (
            <Link key={c._id} to={`/c/${c._id}`} className={`conv-item ${c._id === activeId ? 'active' : ''} ${c.unreadCount ? 'unread' : ''}`}>
              <Avatar user={other} online={online} />
              <span className="conv-body">
                <span className="conv-top">
                  <strong className="conv-name">{conversationTitle(c)}</strong>
                  <small>{formatTime(lm?.publishedAt ?? c.updatedAt)}</small>
                </span>
                <span className="conv-bottom">
                  <span className="conv-preview">{preview}</span>
                  {c.unreadCount > 0 && <span className="badge">{c.unreadCount > 99 ? '99+' : c.unreadCount}</span>}
                </span>
              </span>
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
