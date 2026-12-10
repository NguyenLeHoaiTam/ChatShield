// Client giả lập cho test: REST bằng fetch, socket bằng socket.io-client (chỉ websocket, như frontend).
const { io: ioClient } = require('socket.io-client');

const http = async (base, method, path, { body, token, cookie } = {}) => {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json, headers: res.headers };
};

/** Lấy "name=value" của cookie refresh từ Set-Cookie để gửi lại như trình duyệt. */
const refreshCookieOf = (res) => {
  const all = res.headers.getSetCookie?.() ?? [];
  const c = all.find((h) => h.startsWith('sm_refresh='));
  return c ? c.split(';')[0] : null;
};

let seq = 0;
const register = async (base, prefix = 'user') => {
  seq += 1;
  const username = `${prefix}${Date.now().toString(36)}${seq}`.slice(0, 32).toLowerCase();
  const res = await http(base, 'POST', '/auth/register', {
    body: { username, displayName: prefix, password: 'password123' },
  });
  if (res.status !== 201) throw new Error(`register ${res.status}: ${JSON.stringify(res.body)}`);
  return { ...res.body, id: res.body.user._id, username, cookie: refreshCookieOf(res) };
};

const connect = (base, token) =>
  new Promise((resolve, reject) => {
    const socket = ioClient(base, { transports: ['websocket'], auth: { token }, reconnection: false, forceNew: true });
    const timer = setTimeout(() => reject(new Error('socket connect timeout')), 5000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      socket.close();
      reject(err);
    });
  });

const emitAck = (socket, event, payload, timeoutMs = 5000) =>
  socket.timeout(timeoutMs).emitWithAck(event, payload);

/** Ghi lại mọi event (kèm thời điểm) để kiểm tra "KHÔNG nhận được gì" và thứ tự. */
const record = (socket) => {
  const events = [];
  socket.onAny((event, payload) => events.push({ event, payload, at: Date.now() }));
  return {
    events,
    of: (name) => events.filter((e) => e.event === name),
    clear: () => events.splice(0),
  };
};

const waitFor = (socket, event, predicate = () => true, timeoutMs = 5000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Không nhận được ${event} sau ${timeoutMs}ms`));
    }, timeoutMs);
    function handler(payload) {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    }
    socket.on(event, handler);
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { http, register, connect, emitAck, record, waitFor, sleep, refreshCookieOf };
