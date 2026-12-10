// Giữ nguyên từ chat-service. Origin dùng chung cho Express `cors` và Socket.IO.
//
// Vì sao không viết `(ALLOWED_ORIGINS || '*').split(',')`: khi biến chưa đặt, biểu thức thành
// mảng ['*'], thư viện `cors` so khớp chính xác `origin === '*'` nên mọi origin thật đều trượt.
//
// Trả về '*' khi không cấu hình, hoặc mảng origin đã trim.
// Có credentials (cookie refresh) thì trình duyệt không chấp nhận '*', nên production bắt buộc đặt.
const env = require('./env');

const getCorsOrigin = (raw = env.ALLOWED_ORIGINS) => {
  const value = (raw || '').trim();
  if (!value || value === '*') return '*';
  const origins = value
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  return origins.length ? origins : '*';
};

module.exports = { getCorsOrigin };
