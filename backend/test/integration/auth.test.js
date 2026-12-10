require('../helpers/env');
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startStack } = require('../helpers/stack');
const { http, register, connect, refreshCookieOf } = require('../helpers/client');

describe('auth: đăng ký, đăng nhập, refresh xoay vòng, logout (DESIGN 5)', () => {
  let stack;
  let base;
  before(async () => {
    stack = await startStack({ worker: false });
    base = stack.url();
  });
  after(() => stack?.stop());

  test('đăng ký trả access token + cookie refresh httpOnly; username trùng → 409', async () => {
    const res = await http(base, 'POST', '/auth/register', {
      body: { username: 'Alice_01', displayName: 'Alice', password: 'password123' },
    });
    assert.equal(res.status, 201);
    assert.ok(res.body.accessToken);
    assert.equal(res.body.user.username, 'alice_01');
    assert.equal(res.body.user.passwordHash, undefined);
    const setCookie = res.headers.getSetCookie().find((c) => c.startsWith('sm_refresh='));
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    assert.match(setCookie, /Path=\/auth/);

    const dup = await http(base, 'POST', '/auth/register', {
      body: { username: 'alice_01', password: 'password123' },
    });
    assert.equal(dup.status, 409);
  });

  test('validate đầu vào', async () => {
    const badName = await http(base, 'POST', '/auth/register', { body: { username: 'a b', password: 'password123' } });
    assert.equal(badName.status, 400);
    const shortPw = await http(base, 'POST', '/auth/register', { body: { username: 'shortpw', password: '123' } });
    assert.equal(shortPw.status, 400);
    const noBody = await http(base, 'POST', '/auth/login');
    assert.equal(noBody.status, 401);
  });

  test('đăng nhập sai / đúng, /auth/me cần Bearer', async () => {
    const u = await register(base, 'login');
    const wrong = await http(base, 'POST', '/auth/login', { body: { username: u.username, password: 'wrongpass' } });
    assert.equal(wrong.status, 401);
    const ok = await http(base, 'POST', '/auth/login', { body: { username: u.username, password: 'password123' } });
    assert.equal(ok.status, 200);

    assert.equal((await http(base, 'GET', '/auth/me')).status, 401);
    assert.equal((await http(base, 'GET', '/auth/me', { token: 'rác' })).status, 401);
    const me = await http(base, 'GET', '/auth/me', { token: ok.body.accessToken });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.username, u.username);
  });

  test('refresh xoay vòng; dùng lại token cũ → thu hồi cả chuỗi', async () => {
    const u = await register(base, 'rotate');
    const r1 = await http(base, 'POST', '/auth/refresh', { cookie: u.cookie });
    assert.equal(r1.status, 200);
    const cookie2 = refreshCookieOf(r1);
    assert.ok(cookie2 && cookie2 !== u.cookie);

    // Kẻ trộm dùng lại token cũ → 401 và cả chuỗi bị thu hồi
    const reuse = await http(base, 'POST', '/auth/refresh', { cookie: u.cookie });
    assert.equal(reuse.status, 401);
    assert.equal(reuse.body.code, 'REFRESH_REUSED');
    // Token mới (của người dùng thật) cũng mất hiệu lực → phải đăng nhập lại
    const r2 = await http(base, 'POST', '/auth/refresh', { cookie: cookie2 });
    assert.equal(r2.status, 401);
  });

  test('logout mọi nơi: access token cũ bị từ chối, socket bị ngắt', async () => {
    const u = await register(base, 'logoutall');
    const socket = await connect(base, u.accessToken);
    const disconnected = new Promise((resolve) => socket.once('disconnect', resolve));

    const out = await http(base, 'POST', '/auth/logout', { cookie: u.cookie, body: { all: true } });
    assert.equal(out.status, 204);
    await disconnected;

    const me = await http(base, 'GET', '/auth/me', { token: u.accessToken });
    assert.equal(me.status, 401);
    assert.equal(me.body.code, 'TOKEN_REVOKED');
    assert.equal((await http(base, 'POST', '/auth/refresh', { cookie: u.cookie })).status, 401);
  });

  test('5 lần sai mật khẩu → username bị khoá tạm (429), kể cả khi lần sau nhập đúng', async () => {
    const u = await register(base, 'brute');
    for (let i = 0; i < 5; i += 1) {
      const r = await http(base, 'POST', '/auth/login', { body: { username: u.username, password: `wrong${i}xx` } });
      assert.equal(r.status, 401);
    }
    const blocked = await http(base, 'POST', '/auth/login', { body: { username: u.username, password: 'password123' } });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  });

  test('socket không có token / token sai bị từ chối', async () => {
    await assert.rejects(connect(base, undefined), /UNAUTHORIZED/);
    await assert.rejects(connect(base, 'not-a-jwt'), /UNAUTHORIZED/);
  });
});
