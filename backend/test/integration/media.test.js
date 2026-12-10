require('../helpers/env');
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startStack } = require('../helpers/stack');
const { http, register, connect, emitAck, waitFor, record, sleep } = require('../helpers/client');
const { makeImage, makeVideo } = require('../helpers/media');

// Ảnh / video đi hết đường thật: presign → trình duyệt POST thẳng lên S3 (RustFS) → send_message
// → worker tải về, sniff, hash, sharp / ffmpeg, MockProvider (marker nằm trong TÊN file) → decide.
// Khung video xử lý tuần tự (CONCURRENCY_FRAME=1) và mock trễ 150 ms để thấy được dừng sớm.

describe('pipeline ảnh / video', () => {
  let stack;
  let base;
  let alice;
  let bob;
  let carol;
  let conv;
  let sa;
  let sb;
  let bobEvents;
  let Message;

  before(async () => {
    stack = await startStack({
      storage: true,
      workerQueues: ['mod-text', 'mod-image', 'mod-video', 'mod-frame', 'mod-video-decide'],
      env: { CONCURRENCY_FRAME: 1, MOCK_LATENCY_MS: 150 },
    });
    base = stack.url();
    Message = require('../../src/models/Message');
    alice = await register(base, 'alice');
    bob = await register(base, 'bob');
    carol = await register(base, 'carol');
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

  /** Xin phiếu rồi tải file thẳng lên S3 như trình duyệt */
  const upload = async ({ kind, mimeType, buffer, name }) => {
    const res = await http(base, 'POST', '/media/presign', { token: alice.accessToken, body: { kind, mimeType, size: buffer.length, name } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const form = new FormData();
    for (const [k, v] of Object.entries(res.body.fields)) form.append(k, v);
    form.append('file', new Blob([buffer], { type: mimeType }), name);
    const up = await fetch(res.body.url, { method: 'POST', body: form });
    assert.ok(up.status === 204 || up.status === 201, `upload S3 ${up.status}: ${await up.text()}`);
    return res.body.uploadId;
  };

  /** Gửi tin ảnh / video, chờ trạng thái cuối của người gửi; trả về bản ghi MongoDB */
  const sendMedia = async (opts, timeoutMs = 20000) => {
    const uploadId = await upload(opts);
    const ack = await emitAck(sa, 'send_message', { conversationId: conv._id, type: opts.kind, uploadId });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    assert.equal(ack.message.moderation.status, 'pending');
    const id = String(ack.message._id);
    const st = await waitFor(sa, 'message_status', (p) => String(p.messageId) === id && p.status !== 'pending', timeoutMs);
    return { msg: await Message.findById(id).lean(), status: st, ack };
  };
  const reasonsOf = (msg) => msg.moderation.results.flatMap((r) => r.reasons);
  const getMedia = (id, user) => http(base, 'GET', `/messages/${id}/media`, { token: user.accessToken });
  const png = (o = {}) => makeImage({ format: 'png', noise: true, ...o });

  describe('ảnh', () => {
    test('ảnh sạch → approved; người nhận nhận tin có URL tải được', async () => {
      const buffer = await png();
      const newMsg = waitFor(sb, 'new_message', (m) => m.type === 'image', 20000);
      const { msg } = await sendMedia({ kind: 'image', mimeType: 'image/png', buffer, name: 'meo.png' });
      assert.equal(msg.moderation.status, 'approved');
      assert.equal(msg.media.width, 160);
      assert.match(msg.media.sha256, /^sha256:[0-9a-f]{64}$/);
      const dto = await newMsg;
      assert.ok(dto.media.url, 'DTO của tin đã duyệt kèm URL ký sẵn');
      assert.equal(dto.media.key, undefined, 'không lộ key nội bộ');
      const file = await fetch(dto.media.url);
      assert.equal(file.status, 200);
      assert.equal(Buffer.from(await file.arrayBuffer()).length, buffer.length);

      assert.equal((await getMedia(msg._id, bob)).status, 200);
      assert.equal((await getMedia(msg._id, carol)).status, 404, 'không phải thành viên: không biết tin có tồn tại');
    });

    test('I3: ảnh bị chặn và ảnh chờ duyệt trông giống hệt nhau với người nhận', async () => {
      const shape = () => bobEvents.events.map((e) => [e.event, e.payload?.kind, e.payload?.active]);

      bobEvents.clear();
      const blocked = await sendMedia({ kind: 'image', mimeType: 'image/png', buffer: await png(), name: 'anh-block-gore.png' });
      await sleep(300);
      const seenBlocked = shape();

      bobEvents.clear();
      const review = await sendMedia({ kind: 'image', mimeType: 'image/png', buffer: await png(), name: 'anh-review-sexual.png' });
      await sleep(300);
      const seenReview = shape();

      assert.equal(blocked.msg.moderation.status, 'blocked');
      assert.equal(blocked.status.category, 'gore');
      assert.equal(review.msg.moderation.status, 'review');
      assert.deepEqual(seenBlocked, [['media_sending', 'image', true], ['media_sending', 'image', false]]);
      assert.deepEqual(seenReview, seenBlocked, 'người nhận chỉ thấy "đang gửi ảnh…" rồi tắt, như nhau');

      // Truy cập file: người nhận 403 cả hai; người gửi xem được ảnh đang review, không xem được ảnh bị chặn
      assert.equal((await getMedia(blocked.msg._id, bob)).status, 403);
      assert.equal((await getMedia(review.msg._id, bob)).status, 403);
      assert.equal((await getMedia(review.msg._id, alice)).status, 200);
      assert.equal((await getMedia(blocked.msg._id, alice)).status, 403);
      const mine = (await http(base, 'GET', `/conversations/${conv._id}/messages`, { token: alice.accessToken })).body.messages;
      assert.equal(mine.find((m) => String(m._id) === String(blocked.msg._id)).media.url, undefined, 'ảnh bị chặn không có URL');
    });

    test('gửi lại đúng file đã bị chặn (đổi tên) → chặn bằng hash, không gọi provider', async () => {
      const buffer = await png({ seed: 777 });
      const first = await sendMedia({ kind: 'image', mimeType: 'image/png', buffer, name: 'x-block-violence.png' });
      assert.equal(first.msg.moderation.status, 'blocked');
      const again = await sendMedia({ kind: 'image', mimeType: 'image/png', buffer, name: 'anh-binh-thuong.png' });
      assert.equal(again.msg.moderation.status, 'blocked');
      assert.equal(again.msg.moderation.final.category, 'violence');
      assert.ok(reasonsOf(again.msg).includes('hash_blocked'));
      assert.ok(!again.msg.moderation.results.some((r) => r.provider === 'mock'));
    });

    test('file không hợp lệ → error KHÔNG thử lại được (Q12)', async () => {
      const notImage = await sendMedia({ kind: 'image', mimeType: 'image/png', buffer: Buffer.from('đây là chữ, không phải ảnh'), name: 'gia.png' });
      assert.equal(notImage.msg.moderation.status, 'error');
      assert.deepEqual([notImage.status.error.code, notImage.status.error.retryable], ['UNSUPPORTED_FORMAT', false]);

      const jpg = await makeImage({ format: 'jpeg', width: 400, height: 400, noise: true });
      const broken = await sendMedia({ kind: 'image', mimeType: 'image/jpeg', buffer: jpg.subarray(0, Math.floor(jpg.length / 2)), name: 'hong.jpg' });
      assert.equal(broken.msg.moderation.status, 'error');
      assert.deepEqual([broken.status.error.code, broken.status.error.retryable], ['CORRUPT', false]);
      assert.ok(reasonsOf(broken.msg).includes('invalid_media:CORRUPT'), 'lỗi file cũng có result giải thích [I4]');

      const retry = await emitAck(sa, 'retry_message', { messageId: broken.msg._id });
      assert.ok(retry.error, 'không cho "Thử lại" file hỏng');
    });

    test('phiếu upload chỉ dùng được 1 lần, và chỉ bởi người xin phiếu', async () => {
      const uploadId = await upload({ kind: 'image', mimeType: 'image/png', buffer: await png(), name: 'mot-lan.png' });
      const sc = await connect(base, carol.accessToken);
      try {
        const conv2 = (await http(base, 'POST', '/conversations/direct', { token: carol.accessToken, body: { userId: alice.id } })).body;
        const stolen = await emitAck(sc, 'send_message', { conversationId: conv2._id, type: 'image', uploadId });
        assert.equal(stolen.code, 'UPLOAD_INVALID');
      } finally {
        sc.close();
      }
      const ok = await emitAck(sa, 'send_message', { conversationId: conv._id, type: 'image', uploadId });
      assert.equal(ok.ok, true);
      const twice = await emitAck(sa, 'send_message', { conversationId: conv._id, type: 'image', uploadId });
      assert.equal(twice.code, 'UPLOAD_INVALID');
      await waitFor(sa, 'message_status', (p) => String(p.messageId) === String(ok.message._id) && p.status !== 'pending', 20000);
    });
  });

  describe('video', () => {
    const mp4 = (o) => makeVideo(o);
    /** Kết quả tổng của video-decide (có stats) có thể được ghi SAU khi tin đã bị chặn sớm */
    const videoResult = async (id, timeoutMs = 20000) => {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        const m = await Message.findById(id).lean(); // eslint-disable-line no-await-in-loop
        const r = m.moderation.results.find((x) => x.stats);
        if (r) return { msg: m, result: r };
        await sleep(200); // eslint-disable-line no-await-in-loop
      }
      throw new Error('video-decide chưa ghi kết quả tổng');
    };
    /** Khung hình được dọn SAU khi đã quyết định: chờ tới khi còn đúng số key mong đợi */
    const framesLeft = async (id, expected, timeoutMs = 5000) => {
      const storage = require('../../src/services/storageService');
      const until = Date.now() + timeoutMs;
      let keys = await storage.listKeys(`frames/${id}/`);
      while (keys.length !== expected && Date.now() < until) {
        await sleep(200); // eslint-disable-line no-await-in-loop
        keys = await storage.listKeys(`frames/${id}/`); // eslint-disable-line no-await-in-loop
      }
      return keys;
    };

    test('video sạch → approved, có thumbnail, mọi khung đều được kiểm', async () => {
      const { msg } = await sendMedia({ kind: 'video', mimeType: 'video/mp4', buffer: await mp4({ seconds: 3 }), name: 'du-lich.mp4' }, 40000);
      assert.equal(msg.moderation.status, 'approved');
      assert.ok(msg.media.thumbnailKey);
      assert.ok(Math.abs(msg.media.durationSec - 3) < 0.3);
      const { result } = await videoResult(msg._id);
      assert.equal(result.stats.framesFailed, 0);
      assert.equal(result.stats.framesSkippedEarlyStop, 0);
      assert.ok(result.stats.framesChecked >= 3, JSON.stringify(result.stats));
      // Khung không bị gắn cờ được xoá sau khi quyết định
      assert.deepEqual(await framesLeft(msg._id, 0), []);
    });

    test('khung đầu vi phạm → chặn NGAY, các khung còn lại bỏ qua (dừng sớm); người nhận không thấy gì', async () => {
      bobEvents.clear();
      const { msg, status } = await sendMedia({ kind: 'video', mimeType: 'video/mp4', buffer: await mp4({ seconds: 8 }), name: 'clip-block-violence@0.mp4' }, 40000);
      assert.equal(msg.moderation.status, 'blocked');
      assert.equal(status.category, 'violence');
      const { result } = await videoResult(msg._id);
      assert.equal(result.decision, 'block');
      assert.ok(result.stats.framesSkippedEarlyStop >= 1, JSON.stringify(result.stats));
      assert.ok(result.reasons.includes('frame_blocked@0'));
      assert.equal((await framesLeft(msg._id, 1)).length, 1, 'chỉ giữ khung bị gắn cờ làm bằng chứng');
      await sleep(300);
      assert.ok(bobEvents.events.every((e) => e.event === 'media_sending'), 'người nhận chỉ thấy media_sending');
      assert.equal(bobEvents.events.at(-1).payload.active, false);
    });

    test('cả hai provider lỗi ở một khung → review, không bao giờ approved [I2]', async () => {
      const { msg } = await sendMedia({ kind: 'video', mimeType: 'video/mp4', buffer: await mp4({ seconds: 3 }), name: 'v-error-all@1.mp4' }, 40000);
      assert.equal(msg.moderation.status, 'review');
      const { result } = await videoResult(msg._id);
      assert.ok(result.stats.framesFailed >= 1, JSON.stringify(result.stats));
    });

    test('video quá 60 giây / không có hình → error không thử lại được', async () => {
      const long = await sendMedia({ kind: 'video', mimeType: 'video/mp4', buffer: await mp4({ seconds: 61, still: true }), name: 'dai.mp4' }, 40000);
      assert.equal(long.msg.moderation.status, 'error');
      assert.deepEqual([long.status.error.code, long.status.error.retryable], ['VIDEO_TOO_LONG', false]);

      const audio = await sendMedia({ kind: 'video', mimeType: 'video/mp4', buffer: await mp4({ seconds: 2, audioOnly: true }), name: 'chi-tieng.mp4' }, 40000);
      assert.equal(audio.msg.moderation.status, 'error');
      assert.ok(['NO_VIDEO_STREAM', 'UNSUPPORTED_FORMAT'].includes(audio.status.error.code), audio.status.error.code);
      assert.equal(audio.status.error.retryable, false);
    });
  });
});
