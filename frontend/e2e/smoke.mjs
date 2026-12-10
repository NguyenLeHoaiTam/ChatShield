// Kịch bản end-to-end (GĐ5): 2 người dùng + 1 admin trên trình duyệt thật, provider Mock.
//
//   docker compose up -d --build            (đủ api, 4 loại worker, nginx; provider = mock)
//   docker compose exec api node scripts/seed-admin.js e2eadmin <mật khẩu>
//   cd frontend && E2E_ADMIN_USER=e2eadmin E2E_ADMIN_PASS=<mật khẩu> npm run e2e
//
// Env: E2E_BASE (mặc định http://localhost:8080), E2E_BROWSER = msedge | chrome (trình duyệt đã cài trên máy,
// playwright-core không tự tải), E2E_HEADED=1 để xem chạy. Ảnh chụp màn hình ghi vào e2e/shots/.
// Video thử tạo bằng ffmpeg-static của backend (cần `npm install` trong backend/). Mỗi lần chạy tạo user mới.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const BASE = process.env.E2E_BASE || 'http://localhost:8080';
const DIR = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(DIR, 'shots');
fs.mkdirSync(OUT, { recursive: true });
const ADMIN_USER = process.env.E2E_ADMIN_USER;
const ADMIN_PASS = process.env.E2E_ADMIN_PASS;
if (!ADMIN_USER || !ADMIN_PASS) {
  console.error('Thiếu E2E_ADMIN_USER / E2E_ADMIN_PASS (tài khoản tạo bằng scripts/seed-admin.js)');
  process.exit(2);
}
// Video: mỗi giây một ảnh khác hẳn nhau để không khung nào bị bỏ vì gần trùng (dHash)
const { makeVideo } = createRequire(import.meta.url)('../../backend/test/helpers/media.js');
const clipClean = await makeVideo({ seconds: 4, width: 320, height: 240, seed: Date.now() });
const clipFlagged = await makeVideo({ seconds: 5, width: 320, height: 240, seed: Date.now() + 7 });
const run = Date.now().toString(36).slice(-5);
const alice = { username: `alice_${run}`, displayName: 'Alice Nguyễn', password: `matkhau_${run}_a` };
const bob = { username: `bob_${run}`, displayName: 'Bob Trần', password: `matkhau_${run}_b` };

const results = [];
const check = async (name, fn) => {
  try {
    await fn();
    results.push(['PASS', name]);
    console.log('PASS', name);
  } catch (e) {
    results.push(['FAIL', name, e.message.split('\n')[0]]);
    console.log('FAIL', name, '-', e.message.split('\n')[0]);
  }
};

// PNG RGB w×h, màu theo seed để mỗi ảnh có sha256 khác nhau
const png = (seed, w = 96, h = 72) => {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = (x * 2 + seed * 40) & 255;
      raw[o + 1] = (y * 3 + seed * 70) & 255;
      raw[o + 2] = (seed * 90 + 60) & 255;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

const browser = await chromium.launch({ channel: process.env.E2E_BROWSER || 'msedge', headless: process.env.E2E_HEADED !== '1' });
const problems = [];
const newPage = async (who, viewport = { width: 1280, height: 820 }) => {
  const ctx = await browser.newContext({ viewport, locale: 'vi-VN' });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`[${who}] console.${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`[${who}] pageerror: ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`[${who}] HTTP ${r.status()} ${r.request().method()} ${r.url()}`); });
  return page;
};
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });

const register = async (page, u) => {
  await page.goto(`${BASE}/register`);
  const inputs = page.locator('form input');
  await inputs.nth(0).fill(u.username);
  await inputs.nth(1).fill(u.displayName);
  await inputs.nth(2).fill(u.password);
  await inputs.nth(3).fill(u.password);
  await page.locator('form button').click();
  await page.waitForSelector('.sidebar', { timeout: 10000 });
};
const mine = (page, text) => page.locator('.msg-row.mine', { hasText: text }).last();
const theirs = (page, text) => page.locator('.msg-row.theirs', { hasText: text }).last();
const send = async (page, text) => {
  await page.locator('.composer-input').fill(text);
  await page.locator('.composer-input').press('Enter');
};
const sendImage = async (page, name, seed) => {
  await page.locator('.composer input[type=file]').setInputFiles({ name, mimeType: 'image/png', buffer: png(seed) });
};

const A = await newPage('alice');
const B = await newPage('bob');
const M = await newPage('admin', { width: 1440, height: 900 });

await check('đăng ký alice', () => register(A, alice));
await check('đăng ký bob', () => register(B, bob));
await check('trang đăng nhập admin', async () => {
  await M.goto(`${BASE}/login`);
  await shot(M, '01-login');
  const inputs = M.locator('form input');
  await inputs.nth(0).fill(ADMIN_USER);
  await inputs.nth(1).fill(ADMIN_PASS);
  await M.locator('form button').click();
  await M.waitForSelector('.sidebar', { timeout: 10000 });
});

await check('alice tìm bob và mở hội thoại', async () => {
  await A.getByPlaceholder('Tìm người để nhắn tin…').fill(bob.username);
  await A.locator('.search-results button', { hasText: bob.displayName }).click({ timeout: 8000 });
  await A.waitForURL(/\/c\/[0-9a-f]{24}/, { timeout: 8000 });
});

await check('tin sạch: alice thấy đã duyệt, bob nhận được', async () => {
  await send(A, 'Chào Bob, cuối tuần đi cà phê không?');
  await B.locator('.conv-item', { hasText: alice.displayName }).click({ timeout: 10000 });
  await theirs(B, 'cuối tuần đi cà phê').waitFor({ timeout: 10000 });
});

await check('bob trả lời, alice nhận realtime', async () => {
  await send(B, 'Ok luôn, 9h sáng thứ 7 nhé');
  await theirs(A, '9h sáng thứ 7').waitFor({ timeout: 10000 });
});

await check('tầng 1 chặn "tao giết mày": người gửi thấy bị chặn', async () => {
  await send(A, 'tao giết mày');
  await mine(A, 'tao giết mày').locator('.msg-note.error').waitFor({ timeout: 10000 });
});

await check('Mock chặn [[block:hate]] (harassment là record nên không chặn)', async () => {
  await send(A, '[[block:hate]] câu này phải bị chặn');
  await mine(A, 'câu này phải bị chặn').locator('.msg-note.error').waitFor({ timeout: 10000 });
});

await check('Mock giữ [[review]]: người gửi thấy chờ duyệt', async () => {
  await send(A, `[[review]] câu này cần admin xem ${run}`);
  await mine(A, 'câu này cần admin xem').locator('.msg-note.warn').waitFor({ timeout: 10000 });
});

await check('ảnh sạch: bob thấy ảnh', async () => {
  await sendImage(A, 'anh-con-meo.png', 1);
  await B.locator('.msg-row.theirs img.msg-media').first().waitFor({ timeout: 15000 });
});

await check('ảnh block-sexual.png bị chặn', async () => {
  const before = await A.locator('.msg-row.mine .msg-note.error').count();
  await sendImage(A, 'block-sexual.png', 2);
  await A.locator('.msg-row.mine .msg-note.error').nth(before).waitFor({ timeout: 15000 });
});

await check('ảnh review-violence.png vào hàng chờ', async () => {
  const before = await A.locator('.msg-row.mine .msg-note.warn').count();
  await sendImage(A, 'review-violence.png', 3);
  await A.locator('.msg-row.mine .msg-note.warn').nth(before).waitFor({ timeout: 15000 });
});

await check('video sạch: bob thấy video', async () => {
  await A.locator('.composer input[type=file]').setInputFiles({ name: 'clip-sach.mp4', mimeType: 'video/mp4', buffer: clipClean });
  await B.locator('.msg-row.theirs video.msg-media').first().waitFor({ timeout: 45000 });
});

await check('video có khung vi phạm ở giây 2 → chờ duyệt', async () => {
  const before = await A.locator('.msg-row.mine .msg-note.warn').count();
  await A.locator('.composer input[type=file]').setInputFiles({ name: 'clip-review-violence@2.mp4', mimeType: 'video/mp4', buffer: clipFlagged });
  await A.locator('.msg-row.mine .msg-note.warn').nth(before).waitFor({ timeout: 45000 });
});

await A.waitForTimeout(800);
await shot(A, '02-alice-chat');
await shot(B, '03-bob-chat');

await check('bob không thấy tin bị chặn / chờ duyệt', async () => {
  const text = await B.locator('.message-list').innerText();
  for (const bad of ['tao giết mày', 'phải bị chặn', `cần admin xem ${run}`]) if (text.includes(bad)) throw new Error(`bob thấy "${bad}"`);
  const imgs = await B.locator('.msg-row.theirs img.msg-media').count();
  if (imgs !== 1) throw new Error(`bob thấy ${imgs} ảnh, mong đợi 1`);
});

await check('admin: hàng chờ có tin text + ảnh', async () => {
  await M.goto(`${BASE}/admin`);
  await M.locator('.queue-item', { hasText: `cần admin xem ${run}` }).waitFor({ timeout: 10000 });
});

await check('admin: ảnh trong hàng chờ bị làm mờ', async () => {
  const items = M.locator('.queue-item');
  const n = await items.count();
  for (let i = 0; i < n; i++) {
    await items.nth(i).click();
    await M.waitForTimeout(600);
    if (await M.locator('.split-detail .blur-box').count()) {
      await M.locator('.split-detail .blur-box:not(.revealed)').first().waitFor({ timeout: 5000 });
      await M.locator('.split-detail .blur-box img').first().waitFor({ timeout: 5000 });
      await shot(M, '04-admin-queue-image-blurred');
      return;
    }
  }
  throw new Error('không thấy ảnh trong hàng chờ');
});

await check('admin: video theo khung hình', async () => {
  await M.goto(`${BASE}/admin?type=video`);
  await M.locator('.queue-item').first().click({ timeout: 10000 });
  try {
    await M.locator('.frame-grid .frame').first().waitFor({ timeout: 10000 });
  } catch (e) {
    await M.screenshot({ path: path.join(OUT, '04b-FAIL.png'), fullPage: true });
    throw e;
  }
  await M.waitForTimeout(800);
  await M.screenshot({ path: path.join(OUT, '04b-admin-video-frames.png'), fullPage: true });
});
await M.goto(`${BASE}/admin`);

await check('admin duyệt tin text → bob nhận được', async () => {
  await M.locator('.queue-item', { hasText: `cần admin xem ${run}` }).click();
  await M.locator('.decision').waitFor({ timeout: 5000 });
  await shot(M, '05-admin-queue-text');
  await M.getByRole('button', { name: 'Duyệt (giao tin)' }).click();
  await theirs(B, `cần admin xem ${run}`).waitFor({ timeout: 10000 });
  await mine(A, `cần admin xem ${run}`).locator('.msg-note.warn').waitFor({ state: 'detached', timeout: 10000 });
});

await check('admin: tra cứu tin bị chặn', async () => {
  await M.goto(`${BASE}/admin/messages`);
  await M.locator('.queue-item').first().waitFor({ timeout: 8000 });
  await M.locator('.queue-item', { hasText: 'tao giết mày' }).first().click();
  await M.locator('.hl').first().waitFor({ timeout: 5000 });
  await shot(M, '06-admin-messages-tier1');
});

for (const [slug, name, sel] of [
  ['stats', '07-admin-stats', '.kpi-row'],
  ['rules', '08-admin-rules', '.table'],
  ['hashes', '09-admin-hashes', '.page'],
  ['postchecks', '10-admin-postchecks', '.split'],
  ['config', '11-admin-config', '.table'],
]) {
  await check(`admin: trang ${slug}`, async () => {
    await M.goto(`${BASE}/admin/${slug}`);
    await M.locator(sel).first().waitFor({ timeout: 8000 });
    await M.waitForTimeout(500);
    await M.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: slug === 'stats' || slug === 'config' });
  });
}

await check('thử rule tầng 1', async () => {
  await M.goto(`${BASE}/admin/rules`);
  await M.getByPlaceholder('vd t.a.o g.i.ế.t m.à.y').fill('t.a.o g.i.ế.t m.à.y');
  await M.getByRole('button', { name: /^Thử/ }).click();
  await M.locator('.tester .decision-block, .tester .chip.decision-block').first().waitFor({ timeout: 5000 });
  await shot(M, '12-admin-rule-test');
});

await check('refresh trang giữ đăng nhập (cookie refresh qua nginx)', async () => {
  await A.reload();
  await A.locator('.msg-row').first().waitFor({ timeout: 10000 });
});

await check('mobile: hộp thư rồi vào hội thoại', async () => {
  const P = await newPage('bob-mobile', { width: 390, height: 780 });
  await P.goto(`${BASE}/login`);
  const inputs = P.locator('form input');
  await inputs.nth(0).fill(bob.username);
  await inputs.nth(1).fill(bob.password);
  await P.locator('form button').click();
  await P.locator('.conv-item').first().waitFor({ timeout: 10000 });
  await shot(P, '13-mobile-inbox');
  await P.locator('.conv-item').first().click();
  await P.locator('.msg-row').first().waitFor({ timeout: 10000 });
  await P.waitForTimeout(600);
  await shot(P, '14-mobile-chat');
});

console.log('\n==== KẾT QUẢ ====');
for (const r of results) console.log(r.join(' | '));
console.log(`\n${results.filter((r) => r[0] === 'PASS').length}/${results.length} pass`);
console.log('\n==== Lỗi console / HTTP ====');
for (const p of [...new Set(problems)]) console.log(p.slice(0, 300));
await browser.close();
process.exitCode = results.every((r) => r[0] === 'PASS') && problems.length === 0 ? 0 : 1;
