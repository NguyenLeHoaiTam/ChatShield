require('../helpers/env');
const crypto = require('node:crypto');
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const webpush = require('web-push');
const { startStack } = require('../helpers/stack');
const { http, register, connect, emitAck, waitFor, sleep } = require('../helpers/client');

// GĐ5: web push (Q16, giữ từ chat-service). Chỉ push lúc publish [I1], không push cho người đang xem phòng,
// không push cho chính người gửi. Hàm gửi được thay bằng hàm ghi lại (không gọi push service thật).

describe('web push: /devices và queue notify (GĐ5)', () => {
  let stack;
  let base;
  let alice;
  let bob;
  let conv;
  let sa;
  let sb;
  const sent = [];
  let nextError = null;
  const vapid = webpush.generateVAPIDKeys();
  const FCM = 'https://fcm.googleapis.com/fcm/send/';
  const sub = (id) => ({ endpoint: `${FCM}${id}`, expirationTime: null, keys: { p256dh: `p256dh-${id}`, auth: `auth-${id}` } });

  before(async () => {
    const fakeSender = async (subscription, payload, options) => {
      if (nextError) {
        const e = nextError;
        nextError = null;
        throw e;
      }
      sent.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload), options });
      return { statusCode: 201 };
    };
    stack = await startStack({
      workerQueues: ['mod-text', 'notify'],
      env: { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: 'mailto:test@example.com' },
    });
    require('../../src/services/notificationService').setPushSender(fakeSender);
    base = stack.url();
    alice = await register(base, 'alice');
    bob = await register(base, 'bob');
    conv = (await http(base, 'POST', '/conversations/direct', { token: alice.accessToken, body: { userId: bob.id } })).body;
    sa = await connect(base, alice.accessToken);
    sb = await connect(base, bob.accessToken);
    await emitAck(sa, 'join_conversation', { conversationId: conv._id });
  });
  after(async () => {
    require('../../src/services/notificationService').setPushSender(null);
    sa?.close();
    sb?.close();
    await stack?.stop();
  });

  const send = async (text) => {
    const ack = await emitAck(sa, 'send_message', { conversationId: conv._id, type: 'text', text, clientMessageId: crypto.randomUUID() });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    const id = String(ack.message._id);
    const st = await waitFor(sa, 'message_status', (p) => String(p.messageId) === id && p.status !== 'pending', 8000);
    return { id, status: st.status };
  };
  const notifyJob = (id) => stack.worker.ctx.queues.get('notify').getJob(`notify-${id}`);
  const until = async (pred, timeoutMs = 5000) => {
    const end = Date.now() + timeoutMs;
    while (!pred()) {
      if (Date.now() > end) throw new Error(`Hết thời gian chờ, đã gửi: ${JSON.stringify(sent)}`);
      await sleep(50); // eslint-disable-line no-await-in-loop
    }
  };

  test('public key: không cần đăng nhập', async () => {
    const r = await http(base, 'GET', '/devices/vapid-public-key');
    assert.equal(r.status, 200);
    assert.equal(r.body.publicKey, vapid.publicKey);
  });

  test('đăng ký thiết bị: chỉ nhận endpoint https của push service (chống SSRF)', async () => {
    const post = (body, token = bob.accessToken) => http(base, 'POST', '/devices', { token, body });
    assert.equal((await post({ subscription: sub('x') }, null)).status, 401);
    assert.equal((await post({})).status, 400);
    assert.equal((await post({ subscription: { endpoint: `${FCM}x`, keys: {} } })).status, 400);
    assert.equal((await post({ subscription: { ...sub('x'), endpoint: 'http://fcm.googleapis.com/fcm/send/x' } })).status, 400, 'không phải https');
    assert.equal((await post({ subscription: { ...sub('x'), endpoint: 'https://redis.internal/x' } })).status, 400, 'host nội bộ');
    assert.equal((await post({ subscription: { ...sub('x'), endpoint: 'https://fcm.googleapis.com.evil.com/x' } })).status, 400, 'giả host');
    assert.equal((await post({ subscription: sub('bob-1') })).status, 201);
    assert.equal((await post({ subscription: sub('bob-1') })).status, 201, 'đăng ký lại thì cập nhật');
    // alice không xoá được thiết bị của bob
    const del = await http(base, 'DELETE', `/devices?endpoint=${encodeURIComponent(`${FCM}bob-1`)}`, { token: alice.accessToken });
    assert.deepEqual(del.body, { removed: false });
  });

  test('tin được duyệt → push tới người nhận không xem phòng; không push cho người gửi', async () => {
    sent.length = 0;
    await http(base, 'POST', '/devices', { token: alice.accessToken, body: { subscription: sub('alice-1') } });
    const { id, status } = await send('chào bob, tối nay đi ăn không');
    assert.equal(status, 'approved');
    await until(() => sent.length >= 1);
    await sleep(200);
    assert.equal(sent.length, 1, 'chỉ bob');
    const [p] = sent;
    assert.equal(p.endpoint, `${FCM}bob-1`);
    assert.equal(p.payload.title, 'alice');
    assert.equal(p.payload.body, 'chào bob, tối nay đi ăn không');
    assert.deepEqual(p.payload.data, { conversationId: conv._id, messageId: id, url: `/c/${conv._id}` });
    assert.equal(p.options.topic, conv._id, 'push mới cùng phòng thay push cũ chưa tới');
    assert.equal(p.options.TTL, 86400);
  });

  test('tin bị chặn / chờ duyệt: không có job notify, không push [I1]', async () => {
    sent.length = 0;
    const blocked = await send('[[block:violence]] nội dung bị chặn');
    const review = await send('[[review]] nội dung chờ duyệt');
    assert.equal(blocked.status, 'blocked');
    assert.equal(review.status, 'review');
    await sleep(300);
    assert.equal(await notifyJob(blocked.id), undefined);
    assert.equal(await notifyJob(review.id), undefined);
    assert.equal(sent.length, 0);
  });

  test('người nhận đang xem phòng → không push; rời phòng → có push', async () => {
    sent.length = 0;
    await emitAck(sb, 'join_conversation', { conversationId: conv._id });
    const viewing = await send('bob đang xem phòng');
    await sleep(300);
    assert.equal(await notifyJob(viewing.id), undefined);
    assert.equal(sent.length, 0);

    sb.emit('leave_conversation', { conversationId: conv._id }); // vd tab bị ẩn
    await sleep(100);
    await send('bob đã rời phòng');
    await until(() => sent.length === 1);
  });

  test('tin dài: body cắt còn 150 ký tự (theo code point, không cắt đôi emoji)', async () => {
    sent.length = 0;
    await send(`${'😀'.repeat(149)}ab`);
    await until(() => sent.length === 1);
    assert.equal(Array.from(sent[0].payload.body).length, 151);
    assert.ok(sent[0].payload.body.endsWith('😀a…'));
  });

  test('push service trả 410 → xoá subscription hết hạn', async () => {
    const UserDevice = require('../../src/models/UserDevice');
    sent.length = 0;
    nextError = Object.assign(new Error('Gone'), { statusCode: 410 });
    await send('thiết bị cũ đã huỷ đăng ký');
    await until(() => nextError === null);
    const left = async () => UserDevice.countDocuments({ endpoint: `${FCM}bob-1` });
    for (let i = 0; i < 40 && (await left()) > 0; i += 1) await sleep(50); // eslint-disable-line no-await-in-loop
    assert.equal(await left(), 0);

    // Huỷ đăng ký chủ động (đăng xuất)
    await http(base, 'POST', '/devices', { token: bob.accessToken, body: { subscription: sub('bob-2') } });
    const del = await http(base, 'DELETE', '/devices', { token: bob.accessToken, body: { endpoint: `${FCM}bob-2` } });
    assert.deepEqual(del.body, { removed: true });
  });
});
