// Gọi REST qua /api (nginx hoặc Vite proxy). Access token chỉ nằm trong RAM (DESIGN 5.1); refresh token là
// cookie httpOnly, JS không đọc được.
//
// Làm mới token phải GOM VỀ MỘT (DESIGN 24, GĐ1): mỗi lần /auth/refresh đổi cookie mới và thu hồi cookie cũ;
// 2 tab cùng gửi cookie cũ thì tab chậm hơn bị coi là dùng lại token và CẢ CHUỖI đăng nhập bị thu hồi.
//   - trong một tab: dùng chung một promise đang chạy (single-flight)
//   - giữa các tab: khoá Web Locks 'sm-auth-refresh'; tab làm mới xong báo token mới qua BroadcastChannel,
//     tab đang chờ khoá thấy token đã đổi thì dùng luôn, không gọi refresh nữa

const BASE = '/api';

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || `HTTP ${status}`);
    this.status = status;
    this.code = body?.code ?? null;
    this.body = body ?? null;
  }
}

let session = { accessToken: null, user: null };
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn(session));

/** Đăng ký nghe thay đổi phiên (đăng nhập / làm mới / đăng xuất, kể cả từ tab khác) */
export const onSessionChange = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
export const getSession = () => session;
export const getAccessToken = () => session.accessToken;

const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sm-auth') : null;

// Gợi ý 'có phiên' (không phải bí mật): khách lần đầu vào thì khỏi gọi /auth/refresh chắc chắn 401
const HINT_KEY = 'sm_has_session';
const setHint = (on) => {
  try {
    if (on) localStorage.setItem(HINT_KEY, '1');
    else localStorage.removeItem(HINT_KEY);
  } catch {
    /* storage bị chặn: bỏ qua, chỉ mất tối ưu */
  }
};
const hasHint = () => {
  try {
    return localStorage.getItem(HINT_KEY) === '1';
  } catch {
    return true;
  }
};

const setSession = (next, { broadcast = true } = {}) => {
  session = { accessToken: next?.accessToken ?? null, user: next?.user ?? (next?.accessToken ? session.user : null) };
  if (broadcast) setHint(Boolean(session.accessToken));
  if (broadcast) channel?.postMessage({ type: session.accessToken ? 'session' : 'logout', session });
  notify();
};

channel?.addEventListener('message', (e) => {
  if (e.data?.type === 'session') setSession(e.data.session, { broadcast: false });
  if (e.data?.type === 'logout') setSession(null, { broadcast: false });
});

const parse = async (res) => {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
};

let inflight = null;

/** Làm mới access token. Lỗi (cookie hết hạn / bị thu hồi) → phiên kết thúc, ném ApiError 401. */
export const refreshSession = () => {
  if (!inflight) {
    const before = session.accessToken;
    const run = async () => {
      // Tab khác vừa làm mới xong trong lúc mình chờ khoá: dùng luôn token đó
      if (session.accessToken && session.accessToken !== before) return session;
      const res = await fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'same-origin' });
      const body = await parse(res);
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) setSession(null);
        throw new ApiError(res.status, body);
      }
      setSession(body);
      return session;
    };
    const locked = typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('sm-auth-refresh', run) : run();
    inflight = locked.finally(() => {
      inflight = null;
    });
  }
  return inflight;
};

const buildUrl = (path, query) => {
  const url = `${BASE}${path}`;
  if (!query) return url;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `${url}?${s}` : url;
};

/**
 * fetch JSON có Authorization. Gặp 401 thì làm mới token một lần rồi gửi lại.
 * @param {string} path      vd '/conversations'
 * @param {{ method?: string, body?: any, query?: object, signal?: AbortSignal, auth?: boolean, keepalive?: boolean }} [opts]
 *   keepalive: request vẫn đi khi trang đang đóng / tải lại (vd trả claim)
 */
export const api = async (path, { method = 'GET', body, query, signal, auth = true, keepalive = false } = {}) => {
  const send = () => {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (auth && session.accessToken) headers.authorization = `Bearer ${session.accessToken}`;
    return fetch(buildUrl(path, query), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      signal,
      keepalive,
    });
  };
  let res = await send();
  if (res.status === 401 && auth) {
    await refreshSession(); // ném lỗi nếu phiên đã hết
    res = await send();
  }
  const data = await parse(res);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
};

// ===== auth =====

export const login = async (username, password) => {
  const data = await api('/auth/login', { method: 'POST', body: { username, password }, auth: false });
  setSession(data);
  return data.user;
};

export const register = async ({ username, displayName, password }) => {
  const data = await api('/auth/register', { method: 'POST', body: { username, displayName, password }, auth: false });
  setSession(data);
  return data.user;
};

/** Đăng xuất (all = mọi thiết bị). Luôn xoá phiên phía client kể cả khi server lỗi. */
export const logout = async ({ all = false } = {}) => {
  try {
    await fetch(`${BASE}/auth/logout`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ all }),
    });
  } finally {
    setSession(null);
  }
};

/** Mở app: còn cookie refresh thì vào thẳng, không thì về trang đăng nhập (trả null) */
export const restoreSession = async () => {
  if (!hasHint()) return null;
  try {
    const s = await refreshSession();
    return s.user;
  } catch {
    return null;
  }
};
