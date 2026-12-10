/* eslint-disable no-console */
// Nạp bộ rule tầng 1 ban đầu (src/moderation/tier1/seed-rules.json). Rule đã có (cùng dạng chuẩn hoá +
// cùng danh sách) được giữ nguyên. Worker cũng tự chạy bước này ở lần khởi động đầu tiên.
//   npm run seed:rules
const { connectDB, disconnectDB } = require('../src/config/db');
const { seedRules, getRulesVersion } = require('../src/services/ruleService');

const main = async () => {
  await connectDB();
  const added = await seedRules();
  console.log(`Đã thêm ${added} rule mới, rulesVersion = ${await getRulesVersion()}`);
  await disconnectDB();
};

main().catch((error) => {
  console.error('seed-rules lỗi:', error.message);
  process.exitCode = 1;
});
