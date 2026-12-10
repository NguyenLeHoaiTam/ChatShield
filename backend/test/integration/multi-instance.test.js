require('../helpers/env');
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startStack } = require('../helpers/stack');
const { http, register, connect, emitAck, waitFor, sleep } = require('../helpers/client');

// Scale ngang (DESIGN 14): 2 instance API dùng chung Redis; worker phát event bằng redis-emitter.
describe('2 instance API chat chéo được', () => {
  let stack;
  let alice;
  let bob;
  let conv;
  let sa;
  let sb;

  before(async () => {
    stack = await startStack({ apis: 2 });
    alice = await register(stack.url(0), 'alice');
    bob = await register(stack.url(1), 'bob');
    conv = (await http(stack.url(0), 'POST', '/conversations/direct', { token: alice.accessToken, body: { userId: bob.id } })).body;
  });
  after(async () => {
    sa?.close();
    sb?.close();
    await stack?.stop();
  });

  test('presence đi qua Redis: bob ở instance 2 thấy alice ở instance 1 online', async () => {
    sb = await connect(stack.url(1), bob.accessToken);
    const online = waitFor(sb, 'user_status_changed', (p) => p.userId === alice.id && p.status === 'online');
    sa = await connect(stack.url(0), alice.accessToken);
    await online;
  });

  test('alice (instance 1) gửi → bob (instance 2) nhận new_message', async () => {
    await emitAck(sa, 'join_conversation', { conversationId: conv._id });
    await emitAck(sb, 'join_conversation', { conversationId: conv._id });
    const received = waitFor(sb, 'new_message');
    const ack = await emitAck(sa, 'send_message', { conversationId: conv._id, text: 'chào từ instance 1' });
    assert.equal(ack.ok, true);
    const msg = await received;
    assert.equal(msg.text, 'chào từ instance 1');
  });

  test('instance chết không dọn được presence → sau PRESENCE_STALE_MS user tự thành offline', async () => {
    const presence = require('../../src/services/presenceService');
    // Giả lập socket "ma" của một instance đã crash: có trong ZSET nhưng không ai heartbeat
    await presence.connect(stack.redis, 'ghost-user', 'ghost-socket');
    assert.equal(await presence.isOnline(stack.redis, 'ghost-user'), true);
    await sleep(Number(process.env.PRESENCE_STALE_MS) + 300);
    assert.equal(await presence.isOnline(stack.redis, 'ghost-user'), false);
    // Socket thật vẫn được heartbeat giữ online
    assert.equal(await presence.isOnline(stack.redis, alice.id), true);
  });
});
