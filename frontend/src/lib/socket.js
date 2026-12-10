// Socket.IO: chỉ websocket (nginx round-robin, không sticky session), token lấy MỚI mỗi lần kết nối
// (auth dạng hàm, DESIGN 5.2). Server từ chối token (hết hạn) → làm mới token rồi tự kết nối lại.
import { io } from 'socket.io-client';
import { getAccessToken, refreshSession } from './api';

/**
 * @param {{ onAuthLost: () => void }} opts  gọi khi không làm mới được phiên (về trang đăng nhập)
 */
export const createSocket = ({ onAuthLost }) => {
  const socket = io({
    path: '/socket.io',
    transports: ['websocket'],
    autoConnect: false,
    auth: (cb) => cb({ token: getAccessToken() }),
    reconnectionDelay: 500,
    reconnectionDelayMax: 5000,
  });

  let refreshing = false;
  const reauth = async () => {
    if (refreshing) return;
    refreshing = true;
    try {
      await refreshSession();
      socket.connect();
    } catch {
      onAuthLost();
    } finally {
      refreshing = false;
    }
  };

  // Middleware của server từ chối: client KHÔNG tự thử lại, phải tự connect()
  socket.on('connect_error', (err) => {
    if (err?.message === 'UNAUTHORIZED') reauth();
  });
  // Server chủ động ngắt (đăng xuất mọi thiết bị, bị khoá, đổi quyền): thử làm mới, không được thì thoát
  socket.on('disconnect', (reason) => {
    if (reason === 'io server disconnect') reauth();
  });

  return socket;
};

/** emit có ack + timeout, trả về ack (hoặc { error } khi hết giờ / mất kết nối) */
export const emitAck = async (socket, event, payload, timeoutMs = 10000) => {
  try {
    return await socket.timeout(timeoutMs).emitWithAck(event, payload);
  } catch {
    return { error: 'Mất kết nối tới máy chủ, thử lại sau' };
  }
};
