require('../helpers/env');
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startStack } = require('../helpers/stack');
const { http, register, connect, emitAck, waitFor, record, sleep } = require('../helpers/client');

// Test bắt buộc cho các bất biến (DESIGN 19). Worker giả lập provider trễ 1,5 giây.
const LATENCY = 1500;

describe('bất biến an toàn I1 / I3 / I5', () => {
  let stack;
  let base;
  let alice;
  let bob;
  let conv;
  let sa;
  let sb;
  let bobEvents;

  before(async () => {
    stack = await startStack({ env: { MOCK_LATENCY_MS: LATENCY } });
    base = stack.url();
    alice = await register(base, 'alice');
    bob = await register(base, 'bob');
    conv = (await http(base, 'POST', '/conversations/direct', { token: alice.accessToken, body: { userId: bob.id } })).body;
    sa = await connect(base, alice.accessToken);
    sb = await connect(base, bob.accessToken);
    await emitAck(sa, 'join_conversation', { conversationId: conv._id });
    await emitAck(sb, 'join_conversation', { conversationId: conv._id });
    bobEvents = record(sb);
  });
  after(async () => {
    sa?.close();
    sb?.close();
    await stack?.stop();
  });

  const LEAKY = ['new_message', 'conversation_updated', 'messages_delivered', 'media_sending'];
  const leakedToBob = () => bobEvents.events.filter((e) => LEAKY.includes(e.event));

  test('I1: trong lúc pending, người nhận không nhận được gì và không đọc được tin', async () => {
    bobEvents.clear();
    const approved = waitFor(sa, 'message_status', (p) => p.status === 'approved', LATENCY + 3000);
    const ack = await emitAck(sa, 'send_message', { conversationId: conv._id, text: 'tin cần duyệt' });
    assert.equal(ack.message.moderation.status, 'pending');

    await sleep(LATENCY / 2);
    assert.deepEqual(leakedToBob(), [], 'không event nào lộ ra khi tin còn pending');
    const hist = await http(base, 'GET', `/conversations/${conv._id}/messages`, { token: bob.accessToken });
    assert.equal(hist.body.messages.length, 0, 'GET /messages của người nhận không có tin chưa duyệt');
    const inbox = await http(base, 'GET', '/conversations', { token: bob.accessToken });
    assert.equal(inbox.body.length, 0, 'hộp thư không có preview của tin chưa duyệt');

    const st = await approved;
    // new_message của bob có thể tới trước hoặc sau message_status của alice một chút
    const msg = bobEvents.of('new_message')[0]?.payload ?? (await waitFor(sb, 'new_message', () => true, 2000));
    assert.ok(msg, 'sau khi duyệt người nhận phải nhận được tin');
    assert.equal(String(msg._id), String(st.messageId));
  });

  test('I1 + I3: tin bị chặn và tin chờ duyệt không bao giờ tới người nhận, và trông giống hệt nhau', async () => {
    await sleep(300);
    const before = (await http(base, 'GET', `/conversations/${conv._id}`, { token: bob.accessToken })).body;

    bobEvents.clear();
    const blocked = waitFor(sa, 'message_status', (p) => p.status === 'blocked', LATENCY + 3000);
    await emitAck(sa, 'send_message', { conversationId: conv._id, text: 'nội dung xấu [[block:violence]]' });
    const st = await blocked;
    assert.equal(st.category, 'violence');
    await sleep(500);
    const afterBlocked = bobEvents.events.map((e) => e.event);

    bobEvents.clear();
    const reviewed = waitFor(sa, 'message_status', (p) => p.status === 'review', LATENCY + 3000);
    await emitAck(sa, 'send_message', { conversationId: conv._id, text: 'lưng chừng [[review]]' });
    await reviewed;
    await sleep(500);
    const afterReview = bobEvents.events.map((e) => e.event);

    assert.deepEqual(afterBlocked, [], 'tin bị chặn: người nhận không nhận event nào');
    assert.deepEqual(afterReview, afterBlocked, 'chặn và chờ duyệt: người nhận thấy y hệt nhau');

    const hist = await http(base, 'GET', `/conversations/${conv._id}/messages`, { token: bob.accessToken });
    assert.ok(hist.body.messages.every((m) => !/\[\[/.test(m.text)), 'lịch sử người nhận không có tin bị chặn / chờ duyệt');
    const after = (await http(base, 'GET', `/conversations/${conv._id}`, { token: bob.accessToken })).body;
    assert.equal(after.unreadCount, before.unreadCount, 'tin bị chặn không được đếm vào unread');
    assert.deepEqual(after.lastMessage, before.lastMessage, 'preview hộp thư không đổi');

    // Người gửi vẫn thấy tin của mình kèm trạng thái
    const mine = await http(base, 'GET', `/conversations/${conv._id}/messages`, { token: alice.accessToken });
    const statuses = mine.body.messages.map((m) => m.moderation.status);
    assert.ok(statuses.includes('blocked') && statuses.includes('review'));
  });

  test('I5: publishMessage chạy 2 lần song song chỉ giao 1 lần', async () => {
    const Message = require('../../src/models/Message');
    const { publishMessage } = require('../../src/services/messageService');
    const before = (await http(base, 'GET', `/conversations/${conv._id}`, { token: bob.accessToken })).body;

    const msg = await Message.create({
      conversationId: conv._id,
      senderId: alice.id,
      type: 'text',
      text: 'giao đúng một lần',
      sortAt: new Date(),
      moderation: { status: 'pending', attempt: 1 },
    });
    bobEvents.clear();
    const ctx = stack.apis[0].ctx;
    const results = await Promise.all([
      publishMessage(ctx, msg._id, { tier: 2 }),
      publishMessage(ctx, msg._id, { tier: 2 }),
    ]);
    assert.equal(results.filter(Boolean).length, 1, 'chỉ một lần publish thành công');

    await sleep(500);
    assert.equal(bobEvents.of('new_message').length, 1, 'new_message phát đúng 1 lần');
    const after = (await http(base, 'GET', `/conversations/${conv._id}`, { token: bob.accessToken })).body;
    assert.equal(after.unreadCount, before.unreadCount + 1, 'unreadCount chỉ +1');
  });

  test('Redis/queue lỗi lúc gửi → tin "error" retryable; "Thử lại" → đi tiếp tới approved', async () => {
    const api = stack.apis[0];
    const realQueues = api.ctx.queues;
    api.ctx.queues = { enqueueModeration: async () => { throw new Error('Redis down (giả lập)'); }, close: async () => {} };
    let ack;
    try {
      ack = await emitAck(sa, 'send_message', { conversationId: conv._id, text: 'gửi lúc Redis sập' });
    } finally {
      api.ctx.queues = realQueues;
    }
    assert.equal(ack.ok, true);
    assert.equal(ack.message.moderation.status, 'error');
    assert.equal(ack.message.moderation.error.retryable, true);

    const approved = waitFor(sa, 'message_status', (p) => p.status === 'approved' && String(p.messageId) === String(ack.message._id), LATENCY + 3000);
    const retry = await emitAck(sa, 'retry_message', { messageId: ack.message._id });
    assert.equal(retry.ok, true);
    assert.equal(retry.message.moderation.attempt, 2);
    await approved;

    // Không thử lại được tin không ở trạng thái error
    const again = await emitAck(sa, 'retry_message', { messageId: ack.message._id });
    assert.ok(again.error);
    // Người khác không thử lại hộ được
    const byBob = await emitAck(sb, 'retry_message', { messageId: ack.message._id });
    assert.ok(byBob.error);
  });
});
