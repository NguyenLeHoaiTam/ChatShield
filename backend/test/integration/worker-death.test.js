require('../helpers/env');
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startStack } = require('../helpers/stack');
const { http, register, connect, emitAck, waitFor, record, sleep } = require('../helpers/client');

// Worker chết giữa lúc đang gọi provider (DESIGN 8.5, 19): job bị "stalled" → worker khác chạy lại;
// tin vẫn được duyệt ĐÚNG MỘT LẦN, người nhận nhận đúng 1 new_message.
// Worker 1 là process con thật (bị SIGKILL), worker 2 chạy trong process test.
const LOCK_MS = 2000;
const STALLED_MS = 1000;

describe('worker chết giữa chừng', () => {
  let stack;
  let base;
  let child;

  before(async () => {
    stack = await startStack({ worker: false, env: { BULL_LOCK_MS: LOCK_MS, BULL_STALLED_MS: STALLED_MS } });
    base = stack.url();
  });
  after(async () => {
    if (child && child.exitCode === null) child.kill('SIGKILL');
    await stack?.stop();
  });

  const spawnWorker = () => {
    const proc = spawn(process.execPath, [path.join(__dirname, '../../src/worker/index.js')], {
      env: { ...process.env, WORKER_QUEUES: 'mod-text', MOCK_LATENCY_MS: '8000', LOG_LEVEL: 'silent' },
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d; });
    proc.stderrText = () => stderr;
    return proc;
  };

  test('SIGKILL worker đang xử lý → worker khác chạy lại, tin được giao đúng một lần', async () => {
    const { moderationJobId } = require('../../src/services/queueService');
    const { createQueues } = require('../../src/services/queueService');
    const queues = createQueues(stack.redis);

    const alice = await register(base, 'alice');
    const bob = await register(base, 'bob');
    const conv = (await http(base, 'POST', '/conversations/direct', { token: alice.accessToken, body: { userId: bob.id } })).body;
    const sa = await connect(base, alice.accessToken);
    const sb = await connect(base, bob.accessToken);
    let second;
    try {
      await emitAck(sa, 'join_conversation', { conversationId: conv._id });
      await emitAck(sb, 'join_conversation', { conversationId: conv._id });
      const bobEvents = record(sb);

      child = spawnWorker();
      const ack = await emitAck(sa, 'send_message', { conversationId: conv._id, text: 'tin gửi lúc worker sắp chết' });
      const id = String(ack.message._id);
      const jobId = moderationJobId('text', id, 1);

      // Chờ worker con nhận job (đang "gọi provider" 8 giây) rồi giết nó
      const q = queues.get('mod-text');
      const until = Date.now() + 20000;
      while ((await q.getJobState(jobId)) !== 'active') { // eslint-disable-line no-await-in-loop
        if (child.exitCode !== null) throw new Error(`worker con thoát sớm: ${child.stderrText()}`);
        if (Date.now() > until) throw new Error('worker con không nhận job');
        await sleep(100); // eslint-disable-line no-await-in-loop
      }
      await sleep(300);
      const exited = new Promise((r) => child.once('exit', r));
      child.kill('SIGKILL');
      await exited;

      const approved = waitFor(sa, 'message_status', (p) => p.messageId === id && p.status === 'approved', LOCK_MS * 6 + 10000);
      const { startWorker } = require('../../src/worker/index');
      second = await startWorker({ queues: ['mod-text'] });
      const st = await approved;
      assert.equal(st.attempt, 1, 'vẫn là lượt chạy cũ (job stalled được chạy lại, không tạo lượt mới)');

      await sleep(1000);
      assert.equal(bobEvents.of('new_message').length, 1, 'người nhận nhận đúng 1 new_message');
      const Message = require('../../src/models/Message');
      const msg = await Message.findById(id).lean();
      assert.equal(msg.moderation.status, 'approved');
      assert.equal(msg.moderation.history.filter((h) => h.status === 'approved').length, 1, 'duyệt đúng một lần');
      const conv2 = (await http(base, 'GET', `/conversations/${conv._id}`, { token: bob.accessToken })).body;
      assert.equal(conv2.unreadCount, 1);
    } finally {
      sa.close();
      sb.close();
      await second?.close();
      await queues.close();
    }
  });
});
