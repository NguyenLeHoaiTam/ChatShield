require('../helpers/env');
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startStack } = require('../helpers/stack');
const { http, register, connect, emitAck, waitFor, record, sleep } = require('../helpers/client');

// Pipeline text đầy đủ (DESIGN 9.1, 9.4): tầng 1 → cache → tầng 2 (mock) → decide.
// Marker của MockProvider: [[block:cat]] [[review:cat]] [[error:<mã>]] (chỉ provider chính lỗi) [[error:all]]

describe('pipeline kiểm duyệt text', () => {
  let stack;
  let base;
  let alice;
  let bob;
  let conv;
  let sa;
  let sb;
  let bobEvents;
  let Message;

  before(async () => {
    stack = await startStack({ workerQueues: ['mod-text'] });
    base = stack.url();
    Message = require('../../src/models/Message');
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

  /** Gửi tin và chờ trạng thái cuối cùng; trả về bản ghi trong MongoDB */
  const send = async (text, timeoutMs = 8000) => {
    const ack = await emitAck(sa, 'send_message', { conversationId: conv._id, text });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    const id = String(ack.message._id);
    await waitFor(sa, 'message_status', (p) => String(p.messageId) === id && p.status !== 'pending', timeoutMs);
    return Message.findById(id).lean();
  };
  const reasonsOf = (msg) => msg.moderation.results.flatMap((r) => r.reasons);

  test('tầng 1 chặn ngay, không gọi provider', async () => {
    const msg = await send('nói thật, tao g.i.ế.t mày');
    assert.equal(msg.moderation.status, 'blocked');
    assert.equal(msg.moderation.final.tier, 1);
    assert.equal(msg.moderation.final.category, 'violence');
    assert.deepEqual(msg.moderation.results.map((r) => r.provider), ['keyword']);
    assert.ok(reasonsOf(msg).includes('blocklist_hit'));
  });

  test('tầng 2 (mock): chặn / chờ duyệt / cho qua, mọi quyết định đều có result giải thích [I4]', async () => {
    const blocked = await send('[[block:hate]] nội dung');
    assert.equal(blocked.moderation.status, 'blocked');
    assert.equal(blocked.moderation.final.category, 'hate');
    assert.ok(reasonsOf(blocked).includes('above_high:hate'));

    const review = await send('[[review:sexual]] lưng chừng');
    assert.equal(review.moderation.status, 'review');
    assert.ok(reasonsOf(review).includes('between_thresholds:sexual'));

    const ok = await send('chiều nay đi cà phê không');
    assert.equal(ok.moderation.status, 'approved');
    assert.deepEqual(ok.moderation.results.map((r) => [r.tier, r.provider]), [[1, 'keyword'], [2, 'mock']]);
    assert.ok(ok.moderation.results.every((r) => r.thresholdsVersion && r.contentHash));
  });

  test('watchlist hit + provider chính lỗi → dự phòng nói sạch vẫn KHÔNG được tin → review', async () => {
    const msg = await send('Tao sẽ đánh mày [[error:500]]');
    assert.equal(msg.moderation.status, 'review');
    const reasons = reasonsOf(msg);
    assert.ok(reasons.includes('watchlist_hit'));
    assert.ok(reasons.some((r) => r.startsWith('primary_failed:')), reasons.join(','));
    assert.ok(reasons.includes('fallback_unverified'));
    const fb = msg.moderation.results.find((r) => r.isFallback);
    assert.ok(fb, 'có result của provider dự phòng');
  });

  test('tầng 1 sạch + provider chính lỗi → dự phòng cho qua, đánh dấu hậu kiểm', async () => {
    const msg = await send('hẹn gặp lúc 7 giờ nhé [[error:timeout]]');
    assert.equal(msg.moderation.status, 'approved');
    assert.equal(msg.moderation.postcheck?.status, 'pending');
    assert.ok(reasonsOf(msg).includes('primary_failed:TIMEOUT'));
  });

  test('cả hai provider lỗi qua mọi lượt thử → review, KHÔNG BAO GIỜ approved [I2]; người nhận không thấy gì', async () => {
    bobEvents.clear();
    const msg = await send('[[error:all]] tin lúc cả hai provider sập', 15000);
    assert.equal(msg.moderation.status, 'review');
    const reasons = reasonsOf(msg);
    assert.ok(reasons.includes('all_providers_failed'));
    assert.ok(reasons.some((r) => r.startsWith('fallback_failed:')));
    const system = msg.moderation.results.find((r) => r.provider === 'system');
    assert.equal(system.attempt, 1);
    // 3 lượt thử của job, mỗi lượt 2 result lỗi + 1 result tầng 1, cuối cùng 1 result system
    assert.ok(msg.moderation.results.filter((r) => r.error).length >= 6, 'ghi lại lỗi của mọi lượt thử');
    await sleep(300);
    assert.deepEqual(bobEvents.events.filter((e) => ['new_message', 'conversation_updated'].includes(e.event)), []);
  });

  test('tin y hệt lần 2 dùng kết quả cache (không gọi provider lại)', async () => {
    const text = 'câu này gửi hai lần để thử cache';
    const first = await send(text);
    assert.equal(first.moderation.status, 'approved');
    const second = await send(text);
    assert.equal(second.moderation.status, 'approved');
    assert.ok(reasonsOf(second).includes('cache_allow'));
    // tin bị review / dự phòng thì KHÔNG được cache
    const fb = 'hẹn gặp lúc 9 giờ nhé [[error:500]]';
    await send(fb);
    assert.ok(!reasonsOf(await send(fb)).includes('cache_allow'));
  });

  describe('sweeper (8.5)', () => {
    // require lười: src chỉ được nạp SAU khi startStack đặt env
    const sweep = (...a) => require('../../src/worker/processors/maintenance').sweep(...a);
    const old = () => new Date(Date.now() - 10 * 60 * 1000);
    const ctx = () => stack.worker.ctx;

    test('tin kẹt pending (mất job) → đẩy lại thành lượt mới → được duyệt', async () => {
      const msg = await Message.create({
        conversationId: conv._id,
        senderId: alice.id,
        type: 'text',
        text: 'tin bị mất job',
        sortAt: new Date(),
        moderation: { status: 'pending', attempt: 1, pendingAt: old() },
      });
      const approved = waitFor(sa, 'message_status', (p) => String(p.messageId) === String(msg._id) && p.status === 'approved', 8000);
      const stats = await sweep(ctx());
      assert.equal(stats.requeued, 1);
      const st = await approved;
      assert.equal(st.attempt, 2, 'lượt chạy mới có jobId mới');
      // Sweep lại khi tin vừa được đẩy lại: không đụng vào
      assert.equal((await sweep(ctx())).requeued, 0);
    });

    test('đẩy lại quá 3 lần → review "stuck" (fail-closed)', async () => {
      const msg = await Message.create({
        conversationId: conv._id,
        senderId: alice.id,
        type: 'text',
        text: 'tin kẹt mãi',
        sortAt: new Date(),
        moderation: { status: 'pending', attempt: 4, requeues: 3, pendingAt: old() },
      });
      const stats = await sweep(ctx());
      assert.equal(stats.reviewed, 1);
      const after = await Message.findById(msg._id).lean();
      assert.equal(after.moderation.status, 'review');
      assert.ok(reasonsOf(after).includes('stuck'));
    });

    test('job còn sống (đang chờ trong queue) thì không đụng vào', async () => {
      const msg = await Message.create({
        conversationId: conv._id,
        senderId: alice.id,
        type: 'text',
        text: 'tin đang xếp hàng',
        sortAt: new Date(),
        moderation: { status: 'pending', attempt: 1, pendingAt: old() },
      });
      // Job trễ 60 giây (vd đang chờ backoff) cùng jobId của lượt chạy hiện tại
      const { moderationJobId } = require('../../src/services/queueService');
      const q = ctx().queues.get('mod-text');
      const jobId = moderationJobId('text', msg._id, 1);
      await q.add('text', { messageId: String(msg._id), attempt: 1 }, { jobId, delay: 60000 });
      assert.equal(await q.getJobState(jobId), 'delayed');

      const stats = await sweep(ctx());
      assert.equal(stats.requeued, 0);
      assert.equal((await Message.findById(msg._id).lean()).moderation.attempt, 1);
      await q.remove(jobId);
      await Message.deleteOne({ _id: msg._id });
    });

    test('publish dở dang (chết sau bước 1) → sweeper chạy lại fan-out, unreadCount chỉ +1', async () => {
      const before = (await http(base, 'GET', `/conversations/${conv._id}`, { token: bob.accessToken })).body;
      const msg = await Message.create({
        conversationId: conv._id,
        senderId: alice.id,
        type: 'text',
        text: 'publish dở dang',
        sortAt: old(),
        publishedAt: old(),
        fanoutPending: true,
        moderation: { status: 'approved', attempt: 1, final: { decision: 'allow', decidedBy: 'system', tier: 2 } },
      });
      bobEvents.clear();
      const stats = await sweep(ctx());
      assert.equal(stats.refanned, 1);
      await sleep(300);
      assert.equal(bobEvents.of('new_message').length, 1);
      assert.equal((await Message.findById(msg._id).lean()).fanoutPending, undefined);

      // Chạy lại fan-out lần nữa (vd 2 sweeper cùng thấy): event phát lại nhưng unread không cộng 2 lần
      const { fanoutPublished } = require('../../src/services/messageService');
      await fanoutPublished(ctx(), await Message.findById(msg._id).lean());
      const afterConv = (await http(base, 'GET', `/conversations/${conv._id}`, { token: bob.accessToken })).body;
      assert.equal(afterConv.unreadCount, before.unreadCount + 1);
    });
  });
});
