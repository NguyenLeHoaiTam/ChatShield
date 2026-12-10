require('../helpers/env');
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startStack } = require('../helpers/stack');
const { http, register, connect, emitAck, waitFor, record, sleep } = require('../helpers/client');

// Các kịch bản chuyển từ e2e / verify-fixes của chat-service, chạy với JWT và luồng pending → publish.
describe('chat lõi: phòng direct, gửi → duyệt → giao, lịch sử, đã đọc, đang nhập', () => {
  let stack;
  let base;
  let alice;
  let bob;
  let carol;
  let conv;
  let sa; // socket alice
  let sb; // socket bob

  before(async () => {
    stack = await startStack();
    base = stack.url();
    [alice, bob, carol] = [await register(base, 'alice'), await register(base, 'bob'), await register(base, 'carol')];
    sa = await connect(base, alice.accessToken);
    sb = await connect(base, bob.accessToken);
  });
  after(async () => {
    sa?.close();
    sb?.close();
    await stack?.stop();
  });

  test('tạo phòng direct: 201 lần đầu, 200 lần sau (cả từ phía bên kia)', async () => {
    const r1 = await http(base, 'POST', '/conversations/direct', { token: alice.accessToken, body: { userId: bob.id } });
    assert.equal(r1.status, 201);
    conv = r1.body;
    assert.equal(conv.type, 'direct');
    assert.equal(conv.members.length, 1);
    assert.equal(conv.members[0].user.username, bob.username);

    const r2 = await http(base, 'POST', '/conversations/direct', { token: bob.accessToken, body: { userId: alice.id } });
    assert.equal(r2.status, 200);
    assert.equal(r2.body._id, conv._id);

    const self = await http(base, 'POST', '/conversations/direct', { token: alice.accessToken, body: { userId: alice.id } });
    assert.equal(self.status, 400);
  });

  test('phòng chưa có tin đã duyệt không hiện trong hộp thư', async () => {
    const inbox = await http(base, 'GET', '/conversations', { token: alice.accessToken });
    assert.equal(inbox.status, 200);
    assert.equal(inbox.body.length, 0);
  });

  test('người ngoài phòng không join được, không đọc được lịch sử', async () => {
    const sc = await connect(base, carol.accessToken);
    const ack = await emitAck(sc, 'join_conversation', { conversationId: conv._id });
    assert.ok(ack.error);
    sc.close();
    const res = await http(base, 'GET', `/conversations/${conv._id}/messages`, { token: carol.accessToken });
    assert.equal(res.status, 404);
  });

  test('gửi text: ack pending → người gửi nhận approved → người nhận nhận new_message', async () => {
    assert.deepEqual(await emitAck(sa, 'join_conversation', { conversationId: conv._id }), { ok: true });
    assert.deepEqual(await emitAck(sb, 'join_conversation', { conversationId: conv._id }), { ok: true });

    const approved = waitFor(sa, 'message_status', (p) => p.status === 'approved');
    const received = waitFor(sb, 'new_message');
    const updated = waitFor(sb, 'conversation_updated');
    const delivered = waitFor(sa, 'messages_delivered');

    const ack = await emitAck(sa, 'send_message', { conversationId: conv._id, text: '  xin chào  ', clientMessageId: 'c-1' });
    assert.equal(ack.ok, true);
    assert.equal(ack.message.text, 'xin chào');
    assert.ok(['pending', 'approved'].includes(ack.message.moderation.status));

    const st = await approved;
    assert.equal(st.clientMessageId, 'c-1');
    assert.equal(st.message.moderation.status, 'approved');
    const msg = await received;
    assert.equal(msg.text, 'xin chào');
    assert.equal(msg.moderation, undefined, 'người nhận không thấy thông tin kiểm duyệt');
    assert.ok(msg.publishedAt);
    const cu = await updated;
    assert.equal(cu.unreadCount, 1);
    assert.equal(cu.lastMessage.preview, 'xin chào');
    const dl = await delivered;
    assert.equal(dl.userId, bob.id);
  });

  test('gửi lại cùng clientMessageId trả tin cũ, không tạo tin thứ 2', async () => {
    const ack = await emitAck(sa, 'send_message', { conversationId: conv._id, text: 'xin chào', clientMessageId: 'c-1' });
    assert.equal(ack.ok, true);
    assert.equal(ack.duplicate, true);
    assert.equal(ack.message.moderation.status, 'approved');
    const res = await http(base, 'GET', `/conversations/${conv._id}/messages`, { token: alice.accessToken });
    assert.equal(res.body.messages.length, 1);
  });

  test('lịch sử và hộp thư', async () => {
    const asBob = await http(base, 'GET', `/conversations/${conv._id}/messages`, { token: bob.accessToken });
    assert.equal(asBob.status, 200);
    assert.equal(asBob.body.messages.length, 1);
    assert.equal(asBob.body.messages[0].moderation, undefined);

    const asAlice = await http(base, 'GET', `/conversations/${conv._id}/messages`, { token: alice.accessToken });
    assert.equal(asAlice.body.messages[0].moderation.status, 'approved');

    const inbox = await http(base, 'GET', '/conversations', { token: bob.accessToken });
    assert.equal(inbox.body.length, 1);
    assert.equal(inbox.body[0].unreadCount, 1);
    assert.equal(inbox.body[0].lastMessage.preview, 'xin chào');

    const bad = await http(base, 'GET', `/conversations/${conv._id}/messages?before=abc`, { token: bob.accessToken });
    assert.equal(bad.status, 400);
  });

  test('phân trang cursor (sortAt, _id) không sót, không trùng', async () => {
    for (let i = 0; i < 5; i += 1) {
      const done = waitFor(sa, 'message_status', (p) => p.status === 'approved' && p.clientMessageId === `p-${i}`);
      await emitAck(sa, 'send_message', { conversationId: conv._id, text: `tin ${i}`, clientMessageId: `p-${i}` });
      await done;
    }
    const page1 = await http(base, 'GET', `/conversations/${conv._id}/messages?limit=4`, { token: bob.accessToken });
    assert.equal(page1.body.messages.length, 4);
    assert.equal(page1.body.hasMore, true);
    const { nextBefore, nextBeforeId } = page1.body;
    const page2 = await http(
      base,
      'GET',
      `/conversations/${conv._id}/messages?limit=4&before=${encodeURIComponent(nextBefore)}&beforeId=${nextBeforeId}`,
      { token: bob.accessToken }
    );
    assert.equal(page2.body.messages.length, 2);
    assert.equal(page2.body.hasMore, false);
    const all = [...page2.body.messages, ...page1.body.messages].map((m) => m.text);
    assert.deepEqual(all, ['xin chào', 'tin 0', 'tin 1', 'tin 2', 'tin 3', 'tin 4']);

    const after = await http(
      base,
      'GET',
      `/conversations/${conv._id}/messages?after=${encodeURIComponent(page2.body.messages[1].sortAt)}&afterId=${page2.body.messages[1]._id}`,
      { token: bob.accessToken }
    );
    assert.deepEqual(after.body.messages.map((m) => m.text), ['tin 1', 'tin 2', 'tin 3', 'tin 4']);
  });

  test('mark_as_read: unreadCount về 0, người gửi nhận messages_read', async () => {
    const read = waitFor(sa, 'messages_read', (p) => p.readerId === bob.id);
    sb.emit('mark_as_read', { conversationId: conv._id });
    await read;
    const one = await http(base, 'GET', `/conversations/${conv._id}`, { token: bob.accessToken });
    assert.equal(one.body.unreadCount, 0);
  });

  test('typing chỉ tới người khác trong phòng, chặn spam 1 lần/giây', async () => {
    const rec = record(sa);
    sb.emit('typing', { conversationId: conv._id });
    sb.emit('typing', { conversationId: conv._id }); // bị chặn (< 1 giây)
    await sleep(300);
    assert.equal(rec.of('user_typing').length, 1);
    assert.equal(rec.of('user_typing')[0].payload.userId, bob.id);
  });

  test('validate send_message', async () => {
    const empty = await emitAck(sa, 'send_message', { conversationId: conv._id, text: '   ' });
    assert.ok(empty.error);
    const notString = await emitAck(sa, 'send_message', { conversationId: conv._id, text: 123 });
    assert.ok(notString.error);
    const tooLong = await emitAck(sa, 'send_message', { conversationId: conv._id, text: 'a'.repeat(5001) });
    assert.ok(tooLong.error);
    const image = await emitAck(sa, 'send_message', { conversationId: conv._id, type: 'image', uploadId: 'x' });
    assert.equal(image.code, 'VALIDATION', 'uploadId sai định dạng');
    const noUpload = await emitAck(sa, 'send_message', { conversationId: conv._id, type: 'image' });
    assert.ok(noUpload.error, 'ảnh / video bắt buộc có uploadId');
    const caption = await emitAck(sa, 'send_message', { conversationId: conv._id, type: 'image', uploadId: 'x', text: 'chú thích' });
    assert.equal(caption.code, 'NOT_IMPLEMENTED', 'chú thích kèm ảnh chưa làm (Q8)');
    const notMember = await emitAck(sa, 'send_message', { conversationId: '0123456789abcdef01234567', text: 'hi' });
    assert.ok(notMember.error);
  });

  test('presence: bob online/offline được báo cho alice; snapshot lúc kết nối', async () => {
    const offline = waitFor(sa, 'user_status_changed', (p) => p.userId === bob.id && p.status === 'offline');
    sb.close();
    await offline;
    const online = waitFor(sa, 'user_status_changed', (p) => p.userId === bob.id && p.status === 'online');
    sb = await connect(base, bob.accessToken);
    await online;
    const snap = await new Promise((resolve) => {
      connect(base, bob.accessToken).then((s) => s.once('user_status_snapshot', (p) => { s.close(); resolve(p); }));
    });
    assert.ok(snap.onlineUserIds.includes(alice.id));
  });
});
