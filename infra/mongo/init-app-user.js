// Chạy MỘT LẦN khi volume mongo còn trống (docker-entrypoint-initdb.d), xem DESIGN 14.5.
// Tạo tài khoản app chỉ có quyền readWrite trên DB chatshield. Tài khoản root chỉ dùng để quản trị.
const user = process.env.MONGO_APP_USER;
const pwd = process.env.MONGO_APP_PASSWORD;

if (!user || !pwd) {
  throw new Error('Thiếu MONGO_APP_USER / MONGO_APP_PASSWORD trong .env');
}

db.getSiblingDB('chatshield').createUser({
  user,
  pwd,
  roles: [{ role: 'readWrite', db: 'chatshield' }],
});

print(`Đã tạo user ${user} (readWrite trên chatshield)`);
