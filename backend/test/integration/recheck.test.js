require('../helpers/env');
const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { startStack } = require('../helpers/stack');
const { http, register, connect, emitAck, waitFor, record, sleep } = require('../helpers/client');

// Tự kiểm tra lại khi provider chính sống lại + hậu kiểm (DESIGN 9.4.4), chạy với MockProvider.
// Tin được dựng sẵn trong MongoDB ở trạng thái "sau khi dự phòng đã quyết định", rồi gọi thẳng job lặp
// recheck / postcheck của queue maintenance; job thật được worker mod-text trong stack xử lý.

describe('recheck / postcheck (9.4.4)', () => {
  let stack;
  let base;
  let alice;
  let bob;
  let conv;
  let sa;
  let sb;
  let sAdmin;
  let bobEvents;
  let Message;
  let createResult;
  const ctx = () => stack.worker.ctx;
  const jobs = () => require('../../src/worker/processors/recheck');

  before(async () => {
    stack = await startStack({ workerQueues: ['mod-text'] });
    base = stack.url();
    Message = require('../../src/models/Message');
    ({ createResult } = require('../../src/moderation/result'));
    alice = await register(base, 'alice');
    bob = await register(base, 'bob');
    const admin = await register(base, 'admin');
    await require('../../src/models/User').updateOne({ _id: admin.id }, { $set: { role: 'admin' } });
    const login = await http(base, 'POST', '/auth/login', { body: { username: admin.username, password: 'password123' } });
    conv = (await http(base, 'POST', '/conversations/direct', { token: alice.accessToken, body: { userId: bob.id } })).body;
    sa = await connect(base, alice.accessToken);
    sb = await connect(base, bob.accessToken);
    sAdmin = await connect(base, login.body.accessToken);
    await emitAck(sa, 'join_conversation', { conversationId: conv._id });
    await emitAck(sb, 'join_conversation', { conversationId: conv._id });
    bobEvents = record(sb);
  });
  after(async () => {
    sa?.close();
    sb?.close();
    sAdmin?.close();
    await stack?.stop();
  });

  // Mỗi test dọn tin review / postcheck của test trước, để job lặp chỉ thấy tin của test đang chạy
  beforeEach(async () => {
    await Message.updateMany({ 'moderation.status': 'review' }, { $set: { 'moderation.recheck': { done: true } } });
    await Message.updateMany({ 'moderation.postcheck.status': 'pending' }, { $set: { 'moderation.postcheck.status': 'clean' } });
    const keys = await stack.redis.keys('breaker:*');
    if (keys.length) await stack.redis.del(...keys);
  });

  /** Tin text đang 'review' do dự phòng quyết định (hoặc mọi provider lỗi) */
  const reviewMessage = (text, reason = 'fallback_unverified') =>
    Message.create({
      conversationId: conv._id,
      senderId: alice.id,
      type: 'text',
      text,
      sortAt: new Date(),
      moderation: {
        status: 'review',
        attempt: 1,
        results: [createResult({ kind: 'text', decision: 'review', reasons: ['fallback_used', reason], tier: 2, provider: 'mock', isFallback: true, attempt: 1 })],
      },
    });

  /** Chờ tới khi điều kiện trên bản ghi đúng */
  const until = async (id, pred, timeoutMs = 8000) => {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const m = await Message.findById(id).lean(); // eslint-disable-line no-await-in-loop
      if (pred(m)) return m;
      if (Date.now() > end) throw new Error(`Hết thời gian chờ: ${JSON.stringify(m.moderation.recheck ?? m.moderation.postcheck)}`);
      await sleep(100); // eslint-disable-line no-await-in-loop
    }
  };
  const reasonsOf = (m) => m.moderation.results.flatMap((r) => r.reasons);

  test('provider chính nói sạch → tự duyệt, người nhận nhận tin; hàng chờ admin bớt một tin', async () => {
    const msg = await reviewMessage('Tao sẽ đánh mày nếu mày đến muộn');
    bobEvents.clear();
    const approved = waitFor(sa, 'message_status', (p) => String(p.messageId) === String(msg._id) && p.status === 'approved', 8000);
    const stats = await jobs().recheck(ctx());
    assert.equal(stats.text, 1);
    const st = await approved;
    assert.equal(st.attempt, 2, 'lượt recheck có jobId riêng');
    const after = await Message.findById(msg._id).lean();
    assert.ok(reasonsOf(after).includes('rechecked_by_primary'));
    assert.equal(after.moderation.results.at(-1).isFallback, false);
    assert.equal(after.moderation.postcheck, null, 'provider chính đã duyệt thì không cần hậu kiểm');
    await sleep(200);
    assert.equal(bobEvents.of('new_message').length, 1);
  });

  test('provider chính vẫn thấy lưng chừng → GIỮ review, không recheck lại nữa', async () => {
    const msg = await reviewMessage('nội dung lưng chừng [[review:violence]]');
    await jobs().recheck(ctx());
    const after = await until(msg._id, (m) => m.moderation.recheck?.done === true);
    assert.equal(after.moderation.status, 'review');
    assert.ok(reasonsOf(after).includes('between_thresholds:violence'));
    assert.equal((await jobs().recheck(ctx())).text, 0, 'đã có kết luận của provider chính: không chạy lại');
  });

  test('tin review vì mọi provider lỗi, provider chính nay thấy vi phạm → chặn', async () => {
    const msg = await reviewMessage('[[block:hate]] nội dung', 'all_providers_failed');
    const blocked = waitFor(sa, 'message_status', (p) => String(p.messageId) === String(msg._id) && p.status === 'blocked', 8000);
    await jobs().recheck(ctx());
    assert.equal((await blocked).category, 'hate');
  });

  test('provider chính lại lỗi → giữ review; 5 phút sau thử lại; tối đa 5 lần', async () => {
    const msg = await reviewMessage('vẫn lỗi [[error:500]]');
    await jobs().recheck(ctx());
    const after = await until(msg._id, (m) => m.moderation.recheck?.lastError);
    assert.equal(after.moderation.status, 'review');
    assert.equal(after.moderation.recheck.done, false);
    assert.equal(after.moderation.recheck.lastError.code, 'UNAVAILABLE');
    assert.ok(!after.moderation.results.some((r) => r.provider === 'system'), 'không thêm result all_providers_failed: tin vẫn chờ, không phải lỗi mới');

    assert.equal((await jobs().recheck(ctx())).text, 0, 'vừa thử xong: chưa thử lại');
    const later = Date.now() + 6 * 60 * 1000;
    assert.equal((await jobs().recheck(ctx(), { now: later })).text, 1);
    await Message.updateOne({ _id: msg._id }, { $set: { 'moderation.recheck.count': 5, 'moderation.recheck.at': new Date(0) } });
    assert.equal((await jobs().recheck(ctx(), { now: later + 6 * 60 * 1000 })).text, 0, 'quá 5 lần thì để admin xử lý');
  });

  test('breaker của provider chính đang mở ở một worker nào đó → không recheck', async () => {
    const msg = await reviewMessage('chờ provider chính');
    await stack.redis.set('breaker:text:primary:mock:worker-x', JSON.stringify({ state: 'open' }), 'EX', 30);
    const stats = await jobs().recheck(ctx());
    assert.deepEqual([stats.text, stats.skipped], [0, ['text']]);
    assert.equal((await Message.findById(msg._id).lean()).moderation.attempt, 1);
  });

  test('admin đã quyết định trước khi job recheck chạy → job tự bỏ qua [I5]', async () => {
    const msg = await reviewMessage('admin bấm trước');
    // Giả lập: recheck đã tăng attempt + đẩy job, rồi admin duyệt tay ngay trước khi worker chạy
    const { publishMessage } = require('../../src/services/messageService');
    await jobs().recheck(ctx());
    await publishMessage(stack.apis[0].ctx, msg._id, { tier: 3, decidedBy: 'admin', fromStatuses: ['review'] });
    await sleep(500);
    const after = await Message.findById(msg._id).lean();
    assert.equal(after.moderation.status, 'approved');
    assert.equal(after.moderation.history.filter((h) => h.status === 'approved').length, 1);
  });

  describe('postcheck', () => {
    /** Tin text đã được DỰ PHÒNG cho qua (đã giao cho người nhận) */
    const approvedByFallback = (text) =>
      Message.create({
        conversationId: conv._id,
        senderId: alice.id,
        type: 'text',
        text,
        sortAt: new Date(),
        publishedAt: new Date(),
        moderation: { status: 'approved', attempt: 1, postcheck: { status: 'pending', checkedAt: null, result: null } },
      });

    test('provider chính thấy vi phạm → flagged + báo admin; tin KHÔNG bị gỡ', async () => {
      const msg = await approvedByFallback('câu lọt qua dự phòng [[review:sexual]]');
      const flaggedEvent = waitFor(sAdmin, 'postcheck_flagged', (p) => p.messageId === String(msg._id), 8000);
      const stats = await jobs().postcheck(ctx());
      assert.equal(stats.queued, 1);
      const after = await until(msg._id, (m) => m.moderation.postcheck.status !== 'pending');
      assert.equal(after.moderation.postcheck.status, 'flagged');
      assert.ok(after.moderation.postcheck.result.reasons.includes('postcheck_flag'));
      assert.equal(after.moderation.postcheck.result.provider, 'mock');
      assert.equal(after.moderation.status, 'approved', 'tin đã giao: không gỡ (Q10)');
      assert.equal((await flaggedEvent).category, 'sexual');
      assert.ok(bobEvents.events.every((e) => e.event !== 'postcheck_flagged'), 'chỉ admin nhận');
    });

    test('sạch → clean; provider chính lỗi → giữ pending để lượt sau chạy tiếp', async () => {
      const clean = await approvedByFallback('hẹn gặp lúc 7 giờ');
      const broken = await approvedByFallback('vẫn lỗi [[error:500]]');
      assert.equal((await jobs().postcheck(ctx())).queued, 2);
      assert.equal((await until(clean._id, (m) => m.moderation.postcheck.status !== 'pending')).moderation.postcheck.status, 'clean');
      const b = await until(broken._id, (m) => m.moderation.postcheck.lastError);
      assert.equal(b.moderation.postcheck.status, 'pending');
      assert.equal(b.moderation.postcheck.tries, 1);
      assert.equal((await jobs().postcheck(ctx())).queued, 0, 'vừa đẩy: chưa đẩy lại');
      assert.equal((await jobs().postcheck(ctx(), { now: Date.now() + 6 * 60 * 1000 })).queued, 1);
    });
  });
});
