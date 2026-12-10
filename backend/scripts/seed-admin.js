/* eslint-disable no-console */
// Tạo tài khoản admin đầu tiên (DESIGN 5.3: không có API tự nâng quyền).
//   npm run seed:admin -- <username> <mật khẩu> [tên hiển thị]
// User đã tồn tại thì chỉ nâng quyền lên admin (và tăng tokenVersion để token cũ mất hiệu lực).
const bcrypt = require('bcryptjs');
const { connectDB, disconnectDB } = require('../src/config/db');
const User = require('../src/models/User');

const main = async () => {
  const [username, password, displayName] = process.argv.slice(2);
  if (!username || !password) {
    console.error('Cách dùng: npm run seed:admin -- <username> <mật khẩu> [tên hiển thị]');
    process.exitCode = 1;
    return;
  }
  if (password.length < 8) throw new Error('Mật khẩu phải có ít nhất 8 ký tự');

  await connectDB();
  const uname = username.trim().toLowerCase();
  const existing = await User.findOne({ username: uname });
  if (existing) {
    await User.updateOne({ _id: existing._id }, { $set: { role: 'admin' }, $inc: { tokenVersion: 1 } });
    console.log(`Đã nâng ${uname} lên admin`);
  } else {
    await User.create({
      username: uname,
      displayName: displayName || uname,
      passwordHash: await bcrypt.hash(password, 10),
      role: 'admin',
    });
    console.log(`Đã tạo admin ${uname}`);
  }
  await disconnectDB();
};

main().catch(async (error) => {
  console.error('seed-admin lỗi:', error.message);
  process.exitCode = 1;
  await disconnectDB().catch(() => {});
});
