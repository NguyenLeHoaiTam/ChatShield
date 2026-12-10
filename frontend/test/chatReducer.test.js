import { describe, test, expect } from 'vitest';
import { chatReducer, initialState, selectMessages, deliveryState, localKey, selectInbox } from '../src/state/chatReducer';

const conv = 'c1';
const mine = (id, status, attempt = 1, extra = {}) => ({
  _id: id,
  conversationId: conv,
  senderId: 'me',
  type: 'text',
  text: `tin ${id}`,
  sortAt: extra.sortAt ?? '2026-12-10T10:00:00.000Z',
  publishedAt: status === 'approved' ? extra.sortAt ?? '2026-12-10T10:00:00.000Z' : null,
  clientMessageId: extra.cid ?? `cid-${id}`,
  moderation: { status, attempt, category: extra.category ?? null, error: null },
});
const run = (actions, state = { ...initialState, me: 'me' }) => actions.reduce(chatReducer, state);
const statuses = (s) => selectMessages(s, conv).map((m) => `${m._id ?? 'local'}:${m.moderation?.status ?? m.localStatus}`);

describe('gộp tin: ack và message_status tới lệch thứ tự (DESIGN 7.2)', () => {
  test('tin tạm (chưa có _id) được thay bằng bản của server theo clientMessageId', () => {
    const s = run([
      { type: 'MESSAGE_UPSERT', message: { conversationId: conv, clientMessageId: 'cid-a', sortAt: '2026-12-10T10:00:00Z', text: 'x', localStatus: 'sending' } },
      { type: 'MESSAGE_UPSERT', message: mine('a', 'pending', 1, { cid: 'cid-a' }) },
    ]);
    expect(statuses(s)).toEqual(['a:pending']);
    expect(s.rooms[conv].byKey[localKey('cid-a')]).toBeUndefined();
  });

  test('message_status "approved" tới TRƯỚC ack "pending": giữ approved', () => {
    const s = run([
      { type: 'MESSAGE_UPSERT', message: mine('a', 'approved') },
      { type: 'MESSAGE_UPSERT', message: mine('a', 'pending') },
    ]);
    expect(statuses(s)).toEqual(['a:approved']);
  });

  test('attempt lớn hơn thắng: thử lại (attempt 2, pending) thay lỗi của attempt 1; bản cũ tới muộn bị bỏ', () => {
    const s = run([
      { type: 'MESSAGE_UPSERT', message: mine('a', 'error', 1) },
      { type: 'MESSAGE_UPSERT', message: mine('a', 'pending', 2) },
      { type: 'MESSAGE_UPSERT', message: mine('a', 'error', 1) },
    ]);
    expect(statuses(s)).toEqual(['a:pending']);
  });

  test('cùng attempt: review → approved (admin duyệt) được, approved → review không', () => {
    let s = run([
      { type: 'MESSAGE_UPSERT', message: mine('a', 'review') },
      { type: 'MESSAGE_UPSERT', message: mine('a', 'approved') },
    ]);
    expect(statuses(s)).toEqual(['a:approved']);
    s = run([{ type: 'MESSAGE_UPSERT', message: mine('a', 'review') }], s);
    expect(statuses(s)).toEqual(['a:approved']);
  });

  test('giữ ảnh xem trước lấy từ file trên máy khi server trả bản mới', () => {
    const s = run([
      { type: 'MESSAGE_UPSERT', message: { conversationId: conv, clientMessageId: 'cid-a', sortAt: '2026-12-10T10:00:00Z', previewUrl: 'blob:x', type: 'image' } },
      { type: 'MESSAGE_UPSERT', message: mine('a', 'pending', 1, { cid: 'cid-a' }) },
    ]);
    expect(selectMessages(s, conv)[0].previewUrl).toBe('blob:x');
  });
});

describe('thứ tự hiển thị theo sortAt (DESIGN 8.6)', () => {
  test('tin được duyệt sau "nhảy" xuống cuối; tin bị chặn giữ chỗ cũ', () => {
    let s = run([
      { type: 'MESSAGE_UPSERT', message: mine('a', 'pending', 1, { sortAt: '2026-12-10T10:00:00Z' }) }, // video gửi trước
      { type: 'MESSAGE_UPSERT', message: mine('b', 'approved', 1, { sortAt: '2026-12-10T10:00:05Z' }) }, // text duyệt ngay
      { type: 'MESSAGE_UPSERT', message: mine('c', 'blocked', 1, { sortAt: '2026-12-10T10:00:03Z' }) },
    ]);
    expect(statuses(s)).toEqual(['a:pending', 'c:blocked', 'b:approved']);
    s = run([{ type: 'MESSAGE_UPSERT', message: mine('a', 'approved', 1, { sortAt: '2026-12-10T10:00:40Z' }) }], s);
    expect(statuses(s)).toEqual(['c:blocked', 'b:approved', 'a:approved']);
  });

  test('cùng sortAt: xếp theo _id', () => {
    const s = run([
      { type: 'MESSAGE_UPSERT', message: mine('b2', 'approved') },
      { type: 'MESSAGE_UPSERT', message: mine('b1', 'approved') },
    ]);
    expect(statuses(s)).toEqual(['b1:approved', 'b2:approved']);
  });

  test('trang cũ hơn cập nhật con trỏ; lượt bù tin khi reconnect thì không', () => {
    let s = run([{ type: 'MESSAGES_PAGE', conversationId: conv, mode: 'latest', messages: [mine('m5', 'approved')], hasMore: true, nextBefore: 't5', nextBeforeId: 'm5' }]);
    expect(s.rooms[conv]).toMatchObject({ loaded: true, hasMore: true, nextBefore: 't5' });
    s = run([{ type: 'MESSAGES_PAGE', conversationId: conv, mode: 'merge', messages: [mine('m6', 'approved')], hasMore: false }], s);
    expect(s.rooms[conv].nextBefore).toBe('t5');
    s = run([{ type: 'MESSAGES_PAGE', conversationId: conv, mode: 'older', messages: [mine('m1', 'approved', 1, { sortAt: '2026-12-09T10:00:00Z' })], hasMore: false }], s);
    expect(s.rooms[conv]).toMatchObject({ hasMore: false, nextBefore: null });
    expect(selectMessages(s, conv).map((m) => m._id)).toEqual(['m1', 'm5', 'm6']);
  });
});

describe('hộp thư, đã nhận / đã xem, đang nhập', () => {
  const inbox = [
    { _id: 'c1', members: [{ userId: 'bob', lastReadAt: null, lastDeliveredAt: null }], unreadCount: 2, lastMessage: { publishedAt: '2026-12-10T09:00:00Z' } },
    { _id: 'c2', members: [{ userId: 'carol' }], unreadCount: 0, lastMessage: { publishedAt: '2026-12-10T11:00:00Z' } },
  ];

  test('hộp thư xếp theo tin mới nhất; conversation_updated cập nhật preview + số chưa đọc', () => {
    let s = run([{ type: 'INBOX_LOADED', items: inbox }]);
    expect(selectInbox(s).map((c) => c._id)).toEqual(['c2', 'c1']);
    s = run([{ type: 'CONVERSATION_UPDATED', payload: { conversationId: 'c1', lastMessage: { publishedAt: '2026-12-10T12:00:00Z', preview: 'hi' }, unreadCount: 3, membersOnline: ['bob'] } }], s);
    expect(selectInbox(s).map((c) => c._id)).toEqual(['c1', 'c2']);
    expect(s.conversations.c1.unreadCount).toBe(3);
    expect(s.online.bob).toBe(true);
    s = run([{ type: 'CONVERSATION_UPDATED', read: true, payload: { conversationId: 'c1', unreadCount: 4 } }], s);
    expect(s.conversations.c1.unreadCount).toBe(0);
  });

  test('đã gửi → đã nhận → đã xem', () => {
    let s = run([{ type: 'INBOX_LOADED', items: inbox }]);
    const m = mine('a', 'approved', 1, { sortAt: '2026-12-10T10:00:00Z' });
    expect(deliveryState(m, s.conversations.c1)).toBe('sent');
    s = run([{ type: 'RECEIPT', conversationId: 'c1', userId: 'bob', deliveredAt: '2026-12-10T10:00:01Z' }], s);
    expect(deliveryState(m, s.conversations.c1)).toBe('delivered');
    s = run([{ type: 'RECEIPT', conversationId: 'c1', userId: 'bob', readAt: '2026-12-10T10:05:00Z' }], s);
    expect(deliveryState(m, s.conversations.c1)).toBe('read');
    // mốc chỉ tiến, không lùi
    s = run([{ type: 'RECEIPT', conversationId: 'c1', userId: 'bob', deliveredAt: '2026-12-10T09:00:00Z' }], s);
    expect(deliveryState(m, s.conversations.c1)).toBe('read');
  });

  test('mình đọc ở tab khác → hết số chưa đọc', () => {
    const s = run([{ type: 'INBOX_LOADED', items: inbox }, { type: 'RECEIPT', conversationId: 'c1', userId: 'me', readAt: '2026-12-10T10:00:00Z' }]);
    expect(s.conversations.c1.unreadCount).toBe(0);
  });

  test('"đang nhập…" và "đang gửi ảnh…" tự hết hạn', () => {
    let s = run([
      { type: 'TYPING', conversationId: conv, userId: 'bob', isTyping: true, now: 1000 },
      { type: 'MEDIA_SENDING', conversationId: conv, userId: 'bob', kind: 'video', active: true, ttlMs: 20000, now: 1000 },
    ]);
    s = run([{ type: 'EXPIRE', now: 4000 }], s);
    expect(Object.keys(s.typing[conv])).toEqual(['bob']);
    s = run([{ type: 'EXPIRE', now: 6000 }], s);
    expect(Object.keys(s.typing[conv])).toEqual([]);
    expect(s.sending[conv].bob.kind).toBe('video');
    s = run([{ type: 'MEDIA_SENDING', conversationId: conv, userId: 'bob', active: false, now: 7000 }], s);
    expect(s.sending[conv]).toEqual({});
  });
});
