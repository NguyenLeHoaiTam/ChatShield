import { useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../state/AuthContext';

function AuthCard({ title, children, footer }) {
  return (
    <main className="auth-page">
      <div className="auth-card">
        <div className="brand big">
          <img src="/favicon.svg" alt="" width="40" height="40" />
          <span>ChatShield</span>
        </div>
        <p className="auth-tagline">Nhắn tin an toàn: mọi tin được kiểm duyệt trước khi tới người nhận.</p>
        <h1>{title}</h1>
        {children}
        <p className="auth-footer">{footer}</p>
      </div>
    </main>
  );
}

const errorText = (e) => {
  if (e?.code === 'RATE_LIMITED' || e?.status === 429) return 'Thử quá nhiều lần, đợi một lát rồi thử lại';
  return e?.message || 'Có lỗi xảy ra, thử lại sau';
};

export function LoginPage() {
  const { login } = useAuth();
  const [form, setForm] = useState({ username: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(form.username.trim().toLowerCase(), form.password);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <AuthCard title="Đăng nhập" footer={<>Chưa có tài khoản? <Link to="/register">Đăng ký</Link></>}>
      <form onSubmit={submit} className="form">
        <label>
          Tên đăng nhập
          <input className="input" autoComplete="username" required value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} autoFocus />
        </label>
        <label>
          Mật khẩu
          <input className="input" type="password" autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        </label>
        {error && <div className="form-error" role="alert">{error}</div>}
        <button className="btn primary block" disabled={busy}>{busy ? 'Đang đăng nhập…' : 'Đăng nhập'}</button>
      </form>
    </AuthCard>
  );
}

export function RegisterPage() {
  const { register } = useAuth();
  const [form, setForm] = useState({ username: '', displayName: '', password: '', confirm: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (form.password !== form.confirm) return setError('Mật khẩu nhập lại không khớp');
    setBusy(true);
    setError(null);
    try {
      await register({ username: form.username.trim().toLowerCase(), displayName: form.displayName.trim(), password: form.password });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
    return undefined;
  };

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  return (
    <AuthCard title="Tạo tài khoản" footer={<>Đã có tài khoản? <Link to="/login">Đăng nhập</Link></>}>
      <form onSubmit={submit} className="form">
        <label>
          Tên đăng nhập
          <input className="input" autoComplete="username" required minLength={3} maxLength={32} pattern="[a-zA-Z0-9_.]{3,32}" title="3–32 ký tự: chữ không dấu, số, dấu gạch dưới, dấu chấm" value={form.username} onChange={set('username')} autoFocus />
        </label>
        <label>
          Tên hiển thị
          <input className="input" autoComplete="name" maxLength={64} value={form.displayName} onChange={set('displayName')} placeholder="vd Nguyễn Văn A" />
        </label>
        <label>
          Mật khẩu (ít nhất 8 ký tự)
          <input className="input" type="password" autoComplete="new-password" required minLength={8} value={form.password} onChange={set('password')} />
        </label>
        <label>
          Nhập lại mật khẩu
          <input className="input" type="password" autoComplete="new-password" required minLength={8} value={form.confirm} onChange={set('confirm')} />
        </label>
        {error && <div className="form-error" role="alert">{error}</div>}
        <button className="btn primary block" disabled={busy}>{busy ? 'Đang tạo…' : 'Đăng ký'}</button>
      </form>
    </AuthCard>
  );
}
