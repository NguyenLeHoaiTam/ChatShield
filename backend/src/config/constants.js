// Hằng số dùng chung giữa schema Mongoose và tầng socket / REST (giữ từ chat-service).
// Một nguồn duy nhất để validate ở socket luôn khớp giới hạn của schema.
module.exports = Object.freeze({
  MAX_MESSAGE_LENGTH: 5000,
  MAX_CLIENT_MESSAGE_ID_LENGTH: 100,
  MAX_GROUP_MEMBERS: 100,

  MESSAGE_TYPES: ['text', 'image', 'video'],
  MODERATION_STATUSES: ['pending', 'approved', 'blocked', 'review', 'error'],

  // Rate limit gửi tin: 30 tin / 10 giây / user (DESIGN 8.1, 13.4)
  SEND_RATE_POINTS: 30,
  SEND_RATE_DURATION_S: 10,
  // Đăng nhập: 10 lần / phút / IP và 5 lần sai / phút / username (DESIGN 5.1)
  LOGIN_RATE_IP_POINTS: 10,
  LOGIN_RATE_USER_POINTS: 5,
  // Đăng ký: 20 tài khoản / 10 phút / IP
  REGISTER_RATE_IP_POINTS: 20,
  // Xin link upload: 20 lần / phút / user (DESIGN 13.4)
  PRESIGN_RATE_POINTS: 20,

  TYPING_MIN_INTERVAL_MS: 1000,
  LAST_MESSAGE_PREVIEW_LENGTH: 100,

  // Room Socket.IO
  room: {
    conv: (id) => `conv:${id}`,
    user: (id) => `user:${id}`,
    admins: 'admins',
  },
});
