// Producer của load test (DESIGN 18.3): gửi tin qua đúng đường của trình duyệt.
//   video / ảnh: POST /api/media/presign → POST file thẳng lên storage → socket send_message
//   text:        socket send_message
// Mỗi người dùng tôn trọng giới hạn của hệ thống (≤ 3 video / 10 ảnh đang chờ, 30 tin / 10 giây): gặp
// TOO_MANY_PENDING / RATE_LIMITED / SYSTEM_BUSY thì chờ rồi gửi lại, như client thật.
//
// Tracker ghi mọi mốc thời gian của từng tin (gửi, ack, trạng thái cuối phía người gửi, nhận phía người nhận)
// để tính độ trễ, và đếm new_message theo _id để phát hiện tin giao 2 lần / tin chưa duyệt lọt tới người nhận.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { http, sleep, percentile, round } = require('./lib');

const FINAL = new Set(['approved', 'blocked', 'review', 'error']);
const RETRYABLE_SEND = new Set(['SYSTEM_BUSY', 'TOO_MANY_PENDING', 'RATE_LIMITED']);

class Tracker {
  constructor(t0 = Date.now()) {
    this.t0 = t0;
    this.records = new Map(); // clientMessageId → record
    this.byId = new Map(); // messageId → record
    this.deliveries = new Map(); // messageId → { count, firstAt }
    this.typing = 0;
  }

  register(cmid, info) {
    let resolve;
    const done = new Promise((r) => {
      resolve = r;
    });
    // status: trạng thái MỚI NHẤT (review có thể thành approved nhờ recheck / admin); firstStatus + tFinal: kết quả đầu tiên
    const rec = { cmid, ...info, tSend: null, tAck: null, tFinal: null, status: null, firstStatus: null, messageId: null, retries: 0, error: null, done, resolve };
    this.records.set(cmid, rec);
    return rec;
  }

  setId(rec, id) {
    if (!id || rec.messageId) return;
    rec.messageId = String(id); // eslint-disable-line no-param-reassign
    this.byId.set(rec.messageId, rec);
  }

  /** Kết quả đầu tiên chốt độ trễ; các lần sau (vd review → approved) chỉ cập nhật trạng thái mới nhất */
  finish(rec, status, error = null) {
    /* eslint-disable no-param-reassign */
    if (rec.firstStatus) {
      if (FINAL.has(status)) rec.status = status;
      return;
    }
    rec.status = status;
    rec.firstStatus = status;
    rec.error = error;
    rec.tFinal = Date.now();
    /* eslint-enable no-param-reassign */
    rec.resolve();
  }

  /** Gắn vào socket của mọi người tham gia */
  attach(socket) {
    socket.on('message_status', (p) => {
      const rec = this.records.get(p?.clientMessageId);
      if (!rec) return;
      this.setId(rec, p.messageId);
      if (FINAL.has(p.status)) this.finish(rec, p.status);
    });
    socket.on('new_message', (m) => {
      const id = String(m?._id);
      const d = this.deliveries.get(id);
      if (d) d.count += 1;
      else this.deliveries.set(id, { count: 1, firstAt: Date.now() });
    });
    socket.on('user_typing', () => {
      this.typing += 1;
    });
  }

  /** Chờ mọi tin có trạng thái cuối, tối đa timeoutMs; tin còn lại tính là 'timeout' (mất / kẹt) */
  async drain(timeoutMs) {
    const pending = [...this.records.values()].filter((r) => !r.firstStatus);
    let timer;
    const timeout = new Promise((r) => {
      timer = setTimeout(r, timeoutMs);
    });
    await Promise.race([Promise.all(pending.map((r) => r.done)), timeout]);
    clearTimeout(timer); // không để timer giữ process sống sau khi đã xong
    for (const r of this.records.values()) if (!r.firstStatus) this.finish(r, 'timeout');
  }

  /**
   * @param {object} [o]
   * @param {number} [o.warmupMs]  độ trễ "ổn định" chỉ tính tin gửi sau mốc này (bỏ đợt dồn lúc mọi người cùng bắt đầu gửi)
   * @param {number} [o.binMs]     độ rộng mỗi ô của chuỗi độ trễ theo thời gian
   */
  summary({ warmupMs = 15000, binMs = 5000 } = {}) {
    const recs = [...this.records.values()];
    const byStatus = {};
    for (const r of recs) byStatus[r.status ?? 'none'] = (byStatus[r.status ?? 'none'] ?? 0) + 1;
    // Tin đổi trạng thái sau kết quả đầu tiên, vd "review→approved" (recheck tự duyệt khi provider chính sống lại)
    const transitions = {};
    for (const r of recs) if (r.firstStatus && r.status !== r.firstStatus) transitions[`${r.firstStatus}→${r.status}`] = (transitions[`${r.firstStatus}→${r.status}`] ?? 0) + 1;
    const lat = (kind, from, to) =>
      recs.filter((r) => r.kind === kind && r[from] && r[to] && r.status !== 'send_error').map((r) => r[to] - r[from]);
    const stats = (xs) => ({ n: xs.length, p50: percentile(xs, 50), p95: percentile(xs, 95), p99: percentile(xs, 99), max: xs.length ? Math.max(...xs) : null });

    // Giao tin: chỉ tin approved mới được tới người nhận [I1], và đúng một lần [I5]
    let duplicates = 0;
    let deliveredNotApproved = 0;
    let unknownDeliveries = 0;
    for (const [id, d] of this.deliveries) {
      if (d.count > 1) duplicates += 1;
      const rec = this.byId.get(id);
      if (!rec) unknownDeliveries += 1;
      else if (rec.status !== 'approved') deliveredNotApproved += 1;
    }
    const approved = recs.filter((r) => r.status === 'approved');
    const missing = approved.filter((r) => !r.messageId || !this.deliveries.has(r.messageId)).length;
    const recvLat = (kind) =>
      approved.filter((r) => r.kind === kind && r.messageId && this.deliveries.has(r.messageId)).map((r) => this.deliveries.get(r.messageId).firstAt - r.tSend);

    const kinds = [...new Set(recs.map((r) => r.kind))];
    const steady = (kind) =>
      recs.filter((r) => r.kind === kind && r.tSend && r.tFinal && r.status !== 'send_error' && r.tSend - this.t0 >= warmupMs).map((r) => r.tFinal - r.tSend);
    // Chuỗi theo thời gian gửi: mỗi ô binMs có n, p50, p95 của gửi → kết quả
    const series = (kind) => {
      const bins = new Map();
      for (const r of recs) {
        if (r.kind !== kind || !r.tSend || !r.tFinal || r.status === 'send_error') continue;
        const b = Math.floor((r.tSend - this.t0) / binMs) * binMs;
        if (!bins.has(b)) bins.set(b, []);
        bins.get(b).push(r.tFinal - r.tSend);
      }
      return [...bins.entries()].sort((a, b) => a[0] - b[0]).map(([t, xs]) => ({ t: t / 1000, n: xs.length, p50: percentile(xs, 50), p95: percentile(xs, 95) }));
    };
    // Lý do lỗi gửi, gom theo 80 ký tự đầu
    const errors = {};
    for (const r of recs) if (r.error) errors[String(r.error).slice(0, 80)] = (errors[String(r.error).slice(0, 80)] ?? 0) + 1;
    return {
      sent: recs.length,
      byStatus,
      transitions,
      retries: recs.reduce((s, r) => s + r.retries, 0),
      latencyMs: Object.fromEntries(kinds.map((k) => [k, { sendToFinal: stats(lat(k, 'tSend', 'tFinal')), sendToReceiver: stats(recvLat(k)), steadyToFinal: stats(steady(k)) }])),
      warmupMs,
      series: { text: series('text') },
      delivery: { approved: approved.length, delivered: this.deliveries.size, missing, duplicates, deliveredNotApproved, unknownDeliveries },
      typingReceived: this.typing,
      errors,
    };
  }

  /** Mỗi tin một dòng (thời điểm tính từ đầu kịch bản, ms) */
  rows() {
    return [...this.records.values()].map((r) => ({
      kind: r.kind,
      i: r.i,
      tSend: r.tSend === null ? '' : r.tSend - this.t0,
      sendToAck: r.tAck && r.tSend ? r.tAck - r.tSend : '',
      sendToFinal: r.tFinal && r.tSend ? r.tFinal - r.tSend : '',
      sendToReceiver: r.messageId && this.deliveries.has(r.messageId) && r.tSend ? this.deliveries.get(r.messageId).firstAt - r.tSend : '',
      status: r.status,
      firstStatus: r.firstStatus,
      retries: r.retries,
      error: r.error ? String(r.error).replace(/[\r\n,]+/g, ' ').slice(0, 200) : '',
    }));
  }
}

// ===== File video mẫu =====

const run = (bin, args) =>
  new Promise((resolve, reject) => {
    execFile(bin, args, { windowsHide: true, timeout: 120000 }, (error, _o, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve()));
  });

/**
 * MP4 nhỏ (1 giây, 64×48) làm "vỏ" cho video tổng hợp: worker vẫn tải file, sniff, tính SHA-256 như thật,
 * nhưng khung hình là khung dựng sẵn (LOADTEST_SYNTHETIC_FRAMES). Mỗi lần gửi nối thêm 16 byte ngẫu nhiên
 * vào cuối → SHA-256 khác nhau, tầng 1 (hash) không nhận ra là trùng.
 */
const makeBaseVideo = async () => {
  const ffmpeg = require('ffmpeg-static');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-base-'));
  try {
    const out = path.join(dir, 'base.mp4');
    await run(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=5:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', out]);
    return await fs.readFile(out);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
};

const uniqueVariant = (base) => Buffer.concat([base, crypto.randomBytes(16)]);

// ===== Gửi =====

const presign = async (user, { kind, mimeType, size, name }) => {
  for (;;) {
    const res = await http('POST', '/media/presign', { token: user.token, body: { kind, mimeType, size, name } }); // eslint-disable-line no-await-in-loop
    if (res.status === 200 || res.status === 201) return res.body;
    // 429: quá nhiều media đang chờ hoặc quá 20 lần presign / phút → chờ rồi xin lại
    if (res.status === 429) {
      await sleep(1000); // eslint-disable-line no-await-in-loop
      continue; // eslint-disable-line no-continue
    }
    throw new Error(`presign ${res.status}: ${JSON.stringify(res.body)}`);
  }
};

const upload = async ({ url, fields }, bytes, mimeType, name) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append('file', new Blob([bytes], { type: mimeType }), name);
  const res = await fetch(url, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`upload lên storage lỗi ${res.status}: ${await res.text()}`);
};

/** send_message có thử lại khi hệ thống bảo chờ (giống client thật) */
const emitSend = async (tracker, rec, socket, payload) => {
  for (;;) {
    rec.tSend ??= Date.now(); // eslint-disable-line no-param-reassign
    let ack;
    try {
      ack = await socket.timeout(30000).emitWithAck('send_message', payload); // eslint-disable-line no-await-in-loop
    } catch (error) {
      tracker.finish(rec, 'send_error', `ack: ${error.message}`);
      return;
    }
    if (ack?.ok) {
      rec.tAck = Date.now(); // eslint-disable-line no-param-reassign
      tracker.setId(rec, ack.message?._id);
      const st = ack.message?.moderation?.status;
      if (FINAL.has(st)) tracker.finish(rec, st);
      return;
    }
    if (RETRYABLE_SEND.has(ack?.code)) {
      rec.retries += 1; // eslint-disable-line no-param-reassign
      await sleep(ack.retryAfterMs ?? 1000); // eslint-disable-line no-await-in-loop
      continue; // eslint-disable-line no-continue
    }
    tracker.finish(rec, 'send_error', ack?.error ?? 'unknown');
    return;
  }
};

/**
 * Gửi `total` video, chia động cho mọi người dùng của các cặp; mỗi người tối đa `maxInFlight` video đang chờ.
 * @param {object} o
 * @param {(i: number) => string} o.nameFor     tên file (MockProvider đọc marker trong tên)
 * @param {(i: number) => Buffer} o.bytesFor    nội dung file
 * @param {'video'|'image'} [o.kind]
 */
const runMedia = async ({ pairs, tracker, total, nameFor, bytesFor, kind = 'video', mimeType = 'video/mp4', maxInFlight = 3, onProgress }) => {
  const senders = pairs.flatMap((p) => [
    { user: p.a, conversationId: p.conversationId },
    { user: p.b, conversationId: p.conversationId },
  ]);
  let next = 0;
  let done = 0;
  const sendOne = async (s, i) => {
    const name = nameFor(i);
    const bytes = bytesFor(i);
    const rec = tracker.register(`${s.user.id}-${kind}-${i}`, { kind, i });
    try {
      const ticket = await presign(s.user, { kind, mimeType, size: bytes.length, name });
      await upload(ticket, bytes, mimeType, name);
      await emitSend(tracker, rec, s.user.socket, { conversationId: s.conversationId, type: kind, uploadId: ticket.uploadId, clientMessageId: rec.cmid });
    } catch (error) {
      tracker.finish(rec, 'send_error', error.message);
    }
    await rec.done;
    done += 1;
    onProgress?.(done, total);
  };
  await Promise.all(
    senders.map(async (s) => {
      const inflight = new Set();
      for (;;) {
        while (inflight.size >= maxInFlight) await Promise.race(inflight); // eslint-disable-line no-await-in-loop
        if (next >= total) break;
        const i = next;
        next += 1;
        const p = sendOne(s, i).finally(() => inflight.delete(p));
        inflight.add(p);
      }
      await Promise.all(inflight);
    })
  );
};

/**
 * Gửi text đều `ratePerSec` tin / giây (xoay vòng người gửi trong các cặp) tới khi `until()` trả true hoặc đủ
 * `count` tin. Lịch gửi tính theo mốc tuyệt đối nên không bị trôi khi event loop bận.
 */
const runTexts = async ({ pairs, tracker, ratePerSec, until = () => false, count = Infinity, textFor = (i) => `lt text ${i} ${crypto.randomBytes(4).toString('hex')}` }) => {
  const senders = pairs.flatMap((p) => [
    { user: p.a, conversationId: p.conversationId },
    { user: p.b, conversationId: p.conversationId },
  ]);
  const start = Date.now();
  const sends = [];
  for (let i = 0; i < count && !until(); i += 1) {
    const wait = start + (i * 1000) / ratePerSec - Date.now();
    if (wait > 0) await sleep(wait); // eslint-disable-line no-await-in-loop
    const s = senders[i % senders.length];
    const rec = tracker.register(`${s.user.id}-text-${i}`, { kind: 'text', i });
    sends.push(emitSend(tracker, rec, s.user.socket, { conversationId: s.conversationId, type: 'text', text: textFor(i), clientMessageId: rec.cmid }));
  }
  await Promise.all(sends);
};

module.exports = { Tracker, makeBaseVideo, uniqueVariant, runMedia, runTexts, FINAL, round };
