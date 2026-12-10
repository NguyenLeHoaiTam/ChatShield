import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import * as authApi from '../lib/api';
import { disablePush } from '../lib/push';

const AuthContext = createContext(null);

/** status: 'loading' (đang thử khôi phục phiên) | 'authed' | 'guest' */
export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading', user: null });

  useEffect(() => {
    let alive = true;
    // Đăng nhập / làm mới / đăng xuất ở tab khác cũng tới đây (BroadcastChannel trong api.js)
    const off = authApi.onSessionChange((s) => {
      setState((prev) => (s.accessToken ? { status: 'authed', user: s.user ?? prev.user } : { status: 'guest', user: null }));
    });
    authApi.restoreSession().then((user) => {
      if (alive) setState((prev) => (prev.status === 'loading' ? (user ? { status: 'authed', user } : { status: 'guest', user: null }) : prev));
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  const login = useCallback((username, password) => authApi.login(username, password), []);
  const register = useCallback((fields) => authApi.register(fields), []);
  const logout = useCallback(async ({ all = false } = {}) => {
    await disablePush().catch(() => {}); // cần token còn hiệu lực, nên làm trước
    await authApi.logout({ all });
  }, []);
  /** Phiên hết hạn mà không làm mới được (bị thu hồi / khoá): về trang đăng nhập */
  const expire = useCallback(() => setState({ status: 'guest', user: null }), []);

  const value = useMemo(() => ({ ...state, login, register, logout, expire }), [state, login, register, logout, expire]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth phải nằm trong AuthProvider');
  return ctx;
};
