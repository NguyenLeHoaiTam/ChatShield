require('../helpers/env');
const crypto = require('node:crypto');
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startStack } = require('../helpers/stack');
const { http, register, connect, emitAck, waitFor, record, sleep } = require('../helpers/client');
const { makeImage } = require('../helpers/media');

// GĐ4: API admin (DESIGN 7.1, 16), chạy với MockProvider. Tiêu chí 21: quyền, 2 admin bấm cùng lúc, nạp ngược vào
// blocklist / hash có tác dụng với tin sau.

describe('admin: hàng chờ, quyết định, nạp ngược, danh sách, thống kê (GĐ4)', () => {
  let stack;
  let base;
  let alice;
  let bob;
  let admin1;
  let admin2;
  let conv;
  let sa;
  let sb;
  let sAdmin;
  let adminEvents;
  let Message;
  let MediaHash;

  before(async () => {
    stack = await startStack({ storage: true, workerQueues: ['mod-text', 'mod-image', 'maintenance'], env: { MOCK_LATENCY_MS: 50, MOCK_JITTER_MS: 0 } });
    base = stack.url();
    Message = require('../../src/models/Message');
    MediaHash = require('../../src/models/MediaHash');
    alice = await register(base, 'alice');
    bob = await register(base, 'bob');
    admin1 = await register(base, 'admin1');
    admin2 = await register(base, 'admin2');
    // Nâng quyền TRƯỚC khi 2 tài khoản này gọi API nào (requireRole cache trạng thái 30 giây)
    await require('../../src/models/User').updateMany({ _id: { $in: [admin1.id, admin2.id] } }, { $set: { role: 'admin' } });
    conv = (await http(base, 'POST', '/conversations/direct', { token: alice.accessToken, body: { userId: bob.id } })).body;
    sa = await connect(base, alice.accessToken);
    sb = await connect(base, bob.accessToken);
    sAdmin = await connect(base, admin1.accessToken);
    await emitAck(sa, 'join_conversation', { conversationId: conv._id });
    await emitAck(sb, 'join_conversation', { conversationId: conv._id });
    adminEvents = record(sAdmin);
  });
  after(async () => {
    sa?.close();
    sb?.close();
    sAdmin?.close();
    await stack?.stop();
  });

  const as = (user) => ({
    get: (path) => http(base, 'GET', `/admin${path}`, { token: user.accessToken }),
    post: (path, body = {}) => http(base, 'POST', `/admin${path}`, { token: user.accessToken, body }),
    patch: (path, body = {}) => http(base, 'PATCH', `/admin${path}`, { token: user.accessToken, body }),
    del: (path) => http(base, 'DELETE', `/admin${path}`, { token: user.accessToken }),
  });
  const a1 = () => as(admin1);
  const a2 = () => as(admin2);

  /** Gửi tin text, chờ trạng thái cuối phía người gửi */
  const sendText = async (text) => {
    const ack = await emitAck(sa, 'send_message', { conversationId: conv._id, type: 'text', text, clientMessageId: crypto.randomUUID() });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    const id = String(ack.message._id);
    const st = await waitFor(sa, 'message_status', (p) => String(p.messageId) === id && p.status !== 'pending', 10000);
    return { id, status: st.status, category: st.category };
  };

  const upload = async ({ buffer, name }) => {
    const res = await http(base, 'POST', '/media/presign', { token: alice.accessToken, body: { kind: 'image', mimeType: 'image/png', size: buffer.length, name } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const form = new FormData();
    for (const [k, v] of Object.entries(res.body.fields)) form.append(k, v);
    form.append('file', new Blob([buffer], { type: 'image/png' }), name);
    const up = await fetch(res.body.url, { method: 'POST', body: form });
    assert.ok(up.status === 204 || up.status === 201, `upload S3 ${up.status}`);
    return res.body.uploadId;
  };
  const sendImage = async (buffer, name) => {
    const uploadId = await upload({ buffer, name });
    const ack = await emitAck(sa, 'send_message', { conversationId: conv._id, type: 'image', uploadId, clientMessageId: crypto.randomUUID() });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    const id = String(ack.message._id);
    const st = await waitFor(sa, 'message_status', (p) => String(p.messageId) === id && p.status !== 'pending', 20000);
    return { id, status: st.status, msg: await Message.findById(id).lean() };
  };

  const until = async (fn, pred, timeoutMs = 8000) => {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const v = await fn(); // eslint-disable-line no-await-in-loop
      if (pred(v)) return v;
      if (Date.now() > end) throw new Error(`Hết thời gian chờ: ${JSON.stringify(v)?.slice(0, 300)}`);
      await sleep(100); // eslint-disable-line no-await-in-loop
    }
  };
  const reasonsOf = (msg) => msg.moderation.results.flatMap((r) => r.reasons);

  test('quyền: chưa đăng nhập 401, user thường 403, admin 200', async () => {
    assert.equal((await http(base, 'GET', '/admin/reviews')).status, 401);
    const user = await as(alice).get('/reviews');
    assert.equal(user.status, 403);
    assert.equal(user.body.code, 'FORBIDDEN');
    assert.equal((await as(alice).post('/rules', { phrase: 'x y', list: 'block', category: 'violence' })).status, 403);
    assert.equal((await a1().get('/reviews')).status, 200);
  });

  test('hàng chờ: tin review có trong danh sách (lọc được), chi tiết kèm ngưỡng của từng nhãn', async () => {
    const added = waitFor(sAdmin, 'review_queue_changed', (p) => p.added?.length > 0);
    const { id, status } = await sendText('[[review:violence]] chiều nay ra đây');
    assert.equal(status, 'review');
    assert.deepEqual((await added).added, [id]);

    const list = await a1().get('/reviews?category=violence');
    assert.equal(list.status, 200);
    const item = list.body.items.find((i) => i.id === id);
    assert.ok(item, 'có trong hàng chờ');
    assert.equal(item.sender.username, alice.username);
    assert.ok(item.categories.includes('violence'));
    assert.ok(item.reasons.some((r) => r.startsWith('between_thresholds')));
    assert.equal(item.claim, null);
    assert.ok(!(await a1().get('/reviews?type=image')).body.items.some((i) => i.id === id), 'lọc theo loại tin');
    assert.ok((await a1().get('/reviews?reason=between_thresholds')).body.items.some((i) => i.id === id), 'lọc theo lý do (tiền tố)');

    const detail = await a1().get(`/reviews/${id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.text, '[[review:violence]] chiều nay ra đây');
    const t2 = detail.body.moderation.results.find((r) => r.tier === 2);
    assert.equal(t2.thresholdsCurrent, true);
    const label = t2.labels.find((l) => l.category === 'violence');
    assert.deepEqual(label.threshold, { low: 0.5, high: 0.85 }, 'ngưỡng của mock để admin so điểm');
    assert.equal(label.policy, 'enforce');

    // dọn: duyệt để các test sau không thấy tin này
    assert.equal((await a1().post(`/reviews/${id}/decision`, { decision: 'approve' })).status, 200);
  });

  test('claim: admin khác nhận 409 và không quyết định được; người giữ duyệt → người nhận thấy tin', async () => {
    const { id } = await sendText('[[review:violence]] tin cần xem');
    const claimed = waitFor(sAdmin, 'review_queue_changed', (p) => p.claimed?.[0]?.messageId === id);
    const c1 = await a1().post(`/reviews/${id}/claim`);
    assert.equal(c1.status, 200);
    assert.equal(c1.body.claim.by, admin1.id);
    assert.ok(new Date(c1.body.claim.until) > new Date());
    await claimed;

    const c2 = await a2().post(`/reviews/${id}/claim`);
    assert.equal(c2.status, 409);
    assert.equal(c2.body.code, 'CLAIMED');
    assert.equal(c2.body.claim.by, admin1.id, 'biết ai đang xem');
    const d2 = await a2().post(`/reviews/${id}/decision`, { decision: 'block', category: 'violence' });
    assert.equal(d2.status, 409);
    assert.equal(d2.body.code, 'CLAIMED');
    assert.equal((await a1().post(`/reviews/${id}/claim`)).status, 200, 'người giữ claim lại thì gia hạn');

    const delivered = waitFor(sb, 'new_message', (m) => String(m._id) === id);
    const removed = waitFor(sAdmin, 'review_queue_changed', (p) => p.removed?.includes(id));
    const d1 = await a1().post(`/reviews/${id}/decision`, { decision: 'approve', note: 'nói chuyện bình thường' });
    assert.equal(d1.status, 200, JSON.stringify(d1.body));
    assert.equal(d1.body.status, 'approved');
    assert.equal(d1.body.final.decidedBy, 'admin');
    assert.equal(d1.body.final.tier, 3);
    await delivered;
    await removed;

    const msg = await Message.findById(id).lean();
    assert.equal(msg.moderation.claim, null, 'claim được gỡ khi quyết định');
    const last = msg.moderation.results.at(-1);
    assert.deepEqual([last.provider, last.tier, last.reasons], ['admin', 3, ['admin_approved']]);
    assert.equal(last.actor.note, 'nói chuyện bình thường');
    const h = msg.moderation.history.at(-1);
    assert.deepEqual([h.status, h.by, String(h.actorId)], ['approved', 'admin', admin1.id]);

    const again = await a1().post(`/reviews/${id}/decision`, { decision: 'block', category: 'violence' });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'ALREADY_DECIDED');
    assert.equal(again.body.status, 'approved');
  });

  test('2 admin bấm cùng lúc (không ai claim): đúng một người thành công, người sau 409', async () => {
    const { id } = await sendText('[[review:hate]] hai người cùng bấm');
    const [r1, r2] = await Promise.all([
      a1().post(`/reviews/${id}/decision`, { decision: 'block', category: 'hate' }),
      a2().post(`/reviews/${id}/decision`, { decision: 'approve' }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
    const winner = r1.status === 200 ? r1 : r2;
    const loser = r1.status === 200 ? r2 : r1;
    assert.equal(loser.body.code, 'ALREADY_DECIDED');
    const msg = await Message.findById(id).lean();
    assert.equal(msg.moderation.status, winner.body.status);
    assert.equal(msg.moderation.results.filter((r) => r.provider === 'admin').length, 1, 'chỉ một quyết định được ghi');
  });

  test('kiểm tra đầu vào: chặn thiếu danh mục / danh mục "chỉ ghi lại" / rule sai → 400, tin vẫn chờ', async () => {
    const { id } = await sendText('[[review:violence]] kiểm tra đầu vào');
    for (const body of [
      { decision: 'maybe' },
      { decision: 'block' },
      { decision: 'block', category: 'harassment' },
      { decision: 'block', category: 'violence', feedback: { rule: { phrase: 'abc', list: 'nope' } } },
      { decision: 'block', category: 'violence', feedback: { rule: { phrase: 'abc', list: 'block', category: 'khong-co' } } },
      { decision: 'approve', note: 'x'.repeat(501) },
    ]) {
      const r = await a1().post(`/reviews/${id}/decision`, body); // eslint-disable-line no-await-in-loop
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    assert.equal((await Message.findById(id).lean()).moderation.status, 'review');
    assert.equal((await a1().post('/reviews/khong-phai-id/decision', { decision: 'approve' })).status, 400);
    assert.equal((await a1().post('/reviews/000000000000000000000000/decision', { decision: 'approve' })).status, 404);
    await a1().post(`/reviews/${id}/decision`, { decision: 'approve' });
  });

  test('chặn + nạp ngược blocklist: tin SAU chứa cụm đó bị chặn ngay ở tầng 1', async () => {
    const { id } = await sendText('[[review:violence]] tao gửi mày quả táo độc');
    const blocked = waitFor(sa, 'message_status', (p) => String(p.messageId) === id && p.status === 'blocked');
    const d = await a1().post(`/reviews/${id}/decision`, {
      decision: 'block',
      category: 'violence',
      note: 'đe doạ đầu độc',
      feedback: { rule: { phrase: 'quả táo độc', list: 'block', category: 'violence' } },
    });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.equal(d.body.status, 'blocked');
    assert.equal(d.body.final.category, 'violence');
    assert.equal(d.body.feedback.rule.created, true);
    assert.equal(d.body.feedback.hash, null, 'tin text không có hash');
    assert.equal((await blocked).category, 'violence', 'người gửi thấy danh mục');

    await stack.worker.ctx.ruleStore.refresh(); // worker tự nạp lại sau ≤ 10 giây; test gọi luôn cho nhanh
    const next = await sendText('ăn quả táo độc này đi');
    assert.equal(next.status, 'blocked');
    const msg = await Message.findById(next.id).lean();
    assert.equal(msg.moderation.final.tier, 1, 'chặn ở tầng 1, không gọi provider');
    assert.ok(reasonsOf(msg).includes('blocklist_hit'));
  });

  test('ảnh: duyệt / chặn ghi SHA-256; gửi lại đúng file thì tầng 1 quyết định; đảo verdict có tác dụng', async () => {
    const imgA = await makeImage({ format: 'png', noise: true, seed: 101 });
    const imgB = await makeImage({ format: 'png', noise: true, seed: 202 });

    // A: admin duyệt → lần sau tự duyệt bằng hash
    const a = await sendImage(imgA, 'a-review-sexual.png');
    assert.equal(a.status, 'review');
    const da = await a1().post(`/reviews/${a.id}/decision`, { decision: 'approve' });
    assert.equal(da.status, 200, JSON.stringify(da.body));
    assert.deepEqual(da.body.feedback.hash, { sha256: a.msg.media.sha256, verdict: 'approved' });
    await until(() => MediaHash.findOne({ sha256: a.msg.media.sha256 }).lean(), (h) => h?.source === 'admin' && h.verdict === 'approved');
    const a2nd = await sendImage(imgA, 'lan-hai-review-sexual.png');
    assert.equal(a2nd.status, 'approved', 'marker review trong tên file không còn tác dụng: tầng 1 đã quyết');
    assert.ok(reasonsOf(a2nd.msg).includes('hash_approved'));

    // B: admin chặn → lần sau tự chặn bằng hash
    const b = await sendImage(imgB, 'b-review-violence.png');
    assert.equal(b.status, 'review');
    assert.equal((await a1().post(`/reviews/${b.id}/decision`, { decision: 'block', category: 'violence' })).status, 200);
    await until(() => MediaHash.findOne({ sha256: b.msg.media.sha256 }).lean(), (h) => h?.source === 'admin' && h.verdict === 'blocked');
    const b2nd = await sendImage(imgB, 'b-lan-hai.png');
    assert.equal(b2nd.status, 'blocked');
    assert.ok(reasonsOf(b2nd.msg).includes('hash_blocked'));

    // Admin vẫn xem được file của tin bị chặn (người dùng thì không)
    const detail = await a1().get(`/messages/${b.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.moderation.status, 'blocked');
    assert.equal((await fetch(detail.body.media.url)).status, 200);
    assert.equal((await http(base, 'GET', `/messages/${b.id}/media`, { token: bob.accessToken })).status, 403);

    // Danh sách hash + đảo verdict
    const hashes = await a1().get('/hashes?source=admin');
    assert.ok(hashes.body.items.some((h) => h.sha256 === b.msg.media.sha256 && h.verdict === 'blocked'));
    assert.equal((await a1().patch(`/hashes/${b.msg.media.sha256}`, { verdict: 'blocked' })).status, 400, 'chặn phải có danh mục');
    const flip = await a1().patch(`/hashes/${b.msg.media.sha256.slice(7)}`, { verdict: 'approved' });
    assert.equal(flip.status, 200, JSON.stringify(flip.body));
    assert.equal(flip.body.verdict, 'approved');
    const b3rd = await sendImage(imgB, 'b-lan-ba.png');
    assert.equal(b3rd.status, 'approved');
    assert.equal((await a1().patch(`/hashes/${'0'.repeat(64)}`, { verdict: 'approved' })).status, 404);
  });

  test('video: chi tiết hàng chờ liệt kê khung bị gắn cờ từ kết quả tổng hợp (kind video) kèm link tạm', async () => {
    // Dựng sẵn tin video ở trạng thái review với đúng dạng kết quả videoDecide lưu (không chạy ffmpeg ở test này)
    const frameLabel = (i, ms, category, score) => ({
      category, rawLabel: `mock:${category}`, parentLabel: null, confidence: score, rawScore: score, scale: '0-1',
      evidence: { type: 'frame', frameIndex: i, timestampMs: ms, frameKey: `frames/x/1/${String(i).padStart(4, '0')}.jpg` },
    });
    const now = new Date();
    const msg = await Message.create({
      conversationId: conv._id, senderId: alice.id, type: 'video', sortAt: now,
      media: { key: 'uploads/x/v.mp4', mimeType: 'video/mp4', size: 1000, durationSec: 5, originalName: 'v.mp4' },
      moderation: {
        status: 'review',
        attempt: 1,
        results: [{
          resultId: crypto.randomUUID(), kind: 'video', decision: 'review', tier: 2, provider: 'mock', isFallback: false,
          reasons: ['frame_blocked@3000', 'between_thresholds:violence'],
          labels: [frameLabel(3, 3000, 'gore', 0.95), frameLabel(1, 1000, 'violence', 0.6)],
          attempt: 1, checkedAt: now,
        }],
      },
    });
    const res = await a2().get(`/reviews/${msg._id}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.frames.map((f) => [f.index, f.timestampMs, f.decision, f.labels[0].category]), [[1, 1000, 'review', 'violence'], [3, 3000, 'block', 'gore']]);
    assert.ok(res.body.frames.every((f) => typeof f.url === 'string' && f.url.includes('frames/x/1/')));
    await Message.deleteOne({ _id: msg._id });
  });

  test('rules: CRUD, trùng → 409, sai → 400, "thử câu" dùng đúng bộ chuẩn hoá của worker', async () => {
    const created = await a1().post('/rules', { phrase: 'bánh mì kẹp đinh', list: 'watch', category: 'weapons', note: 'thử' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const rule = created.body.rule;
    assert.equal(rule.normalized, 'bánh mì kẹp đinh');
    assert.equal(rule.source, 'admin');
    assert.equal(rule.createdBy, admin1.id);
    assert.equal((await a1().post('/rules', { phrase: 'Bánh  mì kẹp ĐINH', list: 'watch', category: 'weapons' })).status, 409, 'trùng sau chuẩn hoá');
    assert.equal((await a1().post('/rules', { phrase: 'abc', list: 'watch', category: 'khong-co' })).status, 400);
    assert.equal((await a1().post('/rules', { phrase: '', list: 'block', category: 'violence' })).status, 400);

    let t = await a1().post('/rules/test', { text: 'Ăn BÁNH MÌ kẹp đinh không' });
    assert.equal(t.status, 200);
    assert.ok(t.body.hits.watch.some((h) => h.ruleId === rule.id));
    assert.deepEqual(t.body.watchCategories, ['weapons']);
    assert.equal(t.body.decision, 'allow', 'watchlist không chặn');

    t = await a1().post('/rules/test', { text: 'tao g.i.ế.t m.à.y' });
    assert.equal(t.body.decision, 'block');
    assert.ok(t.body.normalized.includes('tao giết mày'));

    assert.equal((await a1().patch(`/rules/${rule.id}`, { enabled: false })).status, 200);
    t = await a1().post('/rules/test', { text: 'Ăn bánh mì kẹp đinh không' });
    assert.ok(!t.body.hits.watch.some((h) => h.ruleId === rule.id), 'rule tắt thì không khớp');
    assert.equal((await a1().patch(`/rules/${rule.id}`, { source: 'seed' })).status, 400, 'không sửa được trường hệ thống');
    const moved = await a1().patch(`/rules/${rule.id}`, { phrase: 'bánh mì kẹp ốc vít', enabled: true });
    assert.equal(moved.body.rule.normalized, 'bánh mì kẹp ốc vít');

    const list = await a1().get('/rules?list=block');
    assert.ok(list.body.total >= 20);
    assert.ok(list.body.items.every((r) => r.list === 'block'));
    assert.equal(typeof list.body.rulesVersion, 'number');
    assert.ok((await a1().get('/rules?q=ốc vít')).body.items.some((r) => r.id === rule.id));

    assert.equal((await a1().del(`/rules/${rule.id}`)).status, 200);
    assert.equal((await a1().del(`/rules/${rule.id}`)).status, 404);
  });

  test('chạy lại (Q13): tin review do provider lỗi được chạy lại ngay; tin đang được nhận xử lý thì bỏ qua', async () => {
    const { createResult } = require('../../src/moderation/result');
    const make = (text) =>
      Message.create({
        conversationId: conv._id,
        senderId: alice.id,
        type: 'text',
        text,
        sortAt: new Date(),
        moderation: {
          status: 'review',
          attempt: 1,
          // giả như đã chạy lại 5 lần: lượt tự động đã hết, chỉ "Chạy lại" (force) mới đẩy tiếp
          recheck: { count: 5, at: new Date() },
          results: [createResult({ kind: 'text', decision: 'review', reasons: ['all_providers_failed'], tier: 2, provider: 'mock', attempt: 1 })],
        },
      });
    const free = await make('hôm nay trời đẹp');
    const held = await make('tin admin đang xem');
    assert.equal((await a1().post(`/reviews/${held._id}/claim`)).status, 200);

    const r = await a1().post('/reviews/rerun');
    assert.equal(r.status, 202);
    assert.equal(r.body.queued, true);
    assert.deepEqual(r.body.breakerOpen, []);
    const done = await until(() => Message.findById(free._id).lean(), (m) => m.moderation.status === 'approved', 10000);
    assert.ok(reasonsOf(done).includes('rechecked_by_primary'));
    const still = await Message.findById(held._id).lean();
    assert.equal(still.moderation.status, 'review');
    assert.equal(still.moderation.attempt, 1, 'tin đang được nhận xử lý không bị đẩy lại');

    assert.deepEqual((await a1().del(`/reviews/${held._id}/claim`)).body, { released: true });
    assert.deepEqual((await a2().del(`/reviews/${held._id}/claim`)).body, { released: false }, 'chỉ người giữ mới trả được');
    await a1().post(`/reviews/${held._id}/decision`, { decision: 'approve' });
  });

  test('hậu kiểm: danh sách tin dự phòng đã cho qua bị gắn cờ, đánh dấu đã xử lý một lần', async () => {
    const msg = await Message.create({
      conversationId: conv._id,
      senderId: alice.id,
      type: 'text',
      text: 'tin dự phòng đã cho qua',
      sortAt: new Date(),
      publishedAt: new Date(),
      moderation: { status: 'approved', postcheck: { status: 'flagged', checkedAt: new Date(), result: { decision: 'block', reasons: ['postcheck_flag', 'above_high:violence'] } } },
    });
    const list = await a1().get('/postchecks?resolved=false');
    assert.equal(list.status, 200);
    assert.ok(list.body.items.some((i) => i.id === String(msg._id)));

    const r = await a1().post(`/postchecks/${msg._id}/resolve`, { note: 'đã nhắc người gửi', rule: { phrase: 'dự phòng đã cho', list: 'watch', category: 'violence' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.postcheck.note, 'đã nhắc người gửi');
    assert.equal(r.body.rule.created, true);
    assert.equal((await a1().post(`/postchecks/${msg._id}/resolve`)).status, 409);
    assert.ok(!(await a1().get('/postchecks?resolved=false')).body.items.some((i) => i.id === String(msg._id)));
  });

  test('tra cứu (phân trang), thống kê, cấu hình', async () => {
    const blocked = await a1().get('/messages?status=blocked&limit=1');
    assert.equal(blocked.status, 200);
    assert.equal(blocked.body.items.length, 1);
    assert.equal(blocked.body.items[0].status, 'blocked');
    assert.ok(blocked.body.nextCursor);
    const page2 = await a1().get(`/messages?status=blocked&limit=1&cursor=${encodeURIComponent(blocked.body.nextCursor)}`);
    assert.notEqual(page2.body.items[0]?.id, blocked.body.items[0].id);
    assert.ok((await a1().get('/messages?decidedBy=admin')).body.items.every((i) => i.final.decidedBy === 'admin'));
    assert.equal((await a1().get('/messages?status=sai')).status, 400);
    assert.equal((await a1().get('/messages?cursor=rac')).status, 400);

    const s = await a1().get('/stats?hours=1');
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.ok(s.body.messages.byStatus.blocked >= 1);
    assert.ok(s.body.review.admin.allow >= 1 && s.body.review.admin.block >= 1);
    assert.ok(s.body.review.admin.byReason.between_thresholds);
    assert.equal(typeof s.body.decisions.tier1Share, 'number');
    const mock = s.body.providers.items.find((p) => p.provider === 'mock' && p.kind === 'text');
    assert.ok(mock.calls >= 1);
    assert.equal(typeof mock.p50Ms, 'number');
    assert.ok('mod-text' in s.body.queues);
    assert.equal((await a1().get('/stats?hours=0')).status, 400);

    const c = await a1().get('/config');
    assert.equal(c.status, 200);
    assert.equal(c.body.versions.thresholds, '2026.12.10-1');
    assert.equal(c.body.providers.text.primary, 'mock');
    assert.equal(c.body.categories.weapons.policy, 'review_only');
  });
});
