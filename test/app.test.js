const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const nacl = require('tweetnacl');
const sharp = require('sharp');
const bs58 = require('bs58').default;
const { createDb } = require('../src/db');
const { createApp, loadConfig } = require('../src/app');
const { createScreener, isExplicit } = require('../src/moderation');
const ffmpeg = require('ffmpeg-static');
const { execFileSync } = require('node:child_process');

// Needs an EMPTY throwaway database: every table is wiped before the tests run.
const url = process.env.TEST_DATABASE_URL;

test('api', { skip: !url && 'set TEST_DATABASE_URL to run' }, async (t) => {
  const db = await createDb(url);
  await db.query('TRUNCATE users, sessions, nonces, posts, comments, likes, reports, settings, follows RESTART IDENTITY CASCADE');
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-'));
  let verdict = 'ok';
  const pendingDir = `${uploadDir}-pending`;
  const app = createApp(db, { ...loadConfig({}), uploadDir, pendingDir, maxUploadBytes: 1024 }, async () => {
    if (verdict === 'error') throw new Error('screener down (expected in tests)');
    return verdict;
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.close();
    await db.end();
    fs.rmSync(uploadDir, { recursive: true });
    fs.rmSync(pendingDir, { recursive: true });
  });

  function client() {
    let cookie = '';
    return async (route, { method = 'GET', body, headers = { 'X-Requested-With': 'social' } } = {}) => {
      const json = body && !(body instanceof FormData);
      const res = await fetch(`${base}/api${route}`, {
        method,
        headers: { cookie, ...headers, ...(json && { 'Content-Type': 'application/json' }) },
        body: json ? JSON.stringify(body) : body,
      });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: res.status, data: await res.json() };
    };
  }
  const file = (bytes, name) => {
    const form = new FormData();
    form.append('caption', '<b>hi</b>');
    form.append('file', new Blob([bytes]), name);
    return form;
  };
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#f00' } }).png().toBuffer();
  const tagged = await sharp(png).jpeg().withExif({ IFD0: { Copyright: 'secret-place' } }).toBuffer();
  const alice = client();
  const bob = client();
  let postId;

  await t.test('guest sign-in and unique names', async () => {
    assert.equal((await alice('/auth/guest', { method: 'POST', body: { username: 'alice' } })).status, 200);
    assert.equal((await bob('/auth/guest', { method: 'POST', body: { username: 'ALICE' } })).status, 409);
    assert.equal((await bob('/auth/guest', { method: 'POST', body: {} })).status, 200);
  });

  await t.test('uploads check sign-in, type, size and header', async () => {
    assert.equal((await client()('/posts', { method: 'POST', body: file(png, 'a.png') })).status, 401);
    assert.equal((await alice('/posts', { method: 'POST', body: file(png, 'a.png'), headers: {} })).status, 403);
    assert.equal((await alice('/posts', { method: 'POST', body: file('<svg/>', 'a.png') })).status, 415);
    assert.equal((await alice('/posts', { method: 'POST', body: file(Buffer.alloc(4096), 'a.png') })).status, 413);
    assert.deepEqual(fs.readdirSync(uploadDir), []);
    const ok = await alice('/posts', { method: 'POST', body: file(png, 'evil.html') });
    assert.equal(ok.status, 201);
    postId = ok.data.id;
    const { data } = await client()('/posts');
    assert.match(data.posts[0].url, /\.png$/);
    assert.equal((await fetch(base + data.posts[0].url)).headers.get('content-type'), 'image/png');
  });

  await t.test('picture metadata is removed', async () => {
    assert.ok(tagged.includes('secret-place'));
    const { data } = await alice('/posts', { method: 'POST', body: file(tagged, 'a.jpg') });
    const post = (await alice(`/posts/${data.id}`)).data.post;
    const served = Buffer.from(await (await fetch(base + post.url)).arrayBuffer());
    assert.ok(!served.includes('secret-place'));
    await alice(`/posts/${data.id}`, { method: 'DELETE' });
  });

  await t.test('blocked or unchecked uploads are never stored', async () => {
    const before = fs.readdirSync(uploadDir);
    for (const [result, status] of [['blocked', 422], ['error', 500]]) {
      verdict = result;
      assert.equal((await alice('/posts', { method: 'POST', body: file(png, 'a.png') })).status, status);
    }
    verdict = 'ok';
    assert.deepEqual(fs.readdirSync(uploadDir), before);
    assert.deepEqual(fs.readdirSync(pendingDir), []);
  });

  await t.test('likes count once per person and can be removed', async () => {
    const like = (who, method) => who(`/posts/${postId}/like`, { method });
    assert.equal((await like(client(), 'PUT')).status, 401);
    await like(alice, 'PUT');
    assert.equal((await like(alice, 'PUT')).data.likeCount, 1);
    assert.equal((await like(bob, 'PUT')).data.likeCount, 2);
    assert.equal((await alice(`/posts/${postId}`)).data.post.liked, true);
    assert.equal((await client()(`/posts/${postId}`)).data.post.liked, false);
    assert.equal((await like(bob, 'DELETE')).data.likeCount, 1);
  });

  await t.test('comments and ownership', async () => {
    assert.equal((await bob(`/posts/${postId}/comments`, { method: 'POST', body: { body: 'nice' } })).status, 201);
    assert.equal((await alice(`/posts/${postId}/comments`)).data.comments.length, 1);
    assert.equal((await bob(`/posts/${postId}`, { method: 'DELETE' })).status, 404);
  });

  await t.test('only wallet users can follow, and profiles list followers', async () => {
    const signIn = async () => {
      const who = client();
      const keys = nacl.sign.keyPair();
      const wallet = bs58.encode(keys.publicKey);
      const { data } = await who('/auth/nonce', { method: 'POST', body: { wallet } });
      const signature = Buffer.from(nacl.sign.detached(Buffer.from(data.message), keys.secretKey)).toString('base64');
      return { who, user: (await who('/auth/verify', { method: 'POST', body: { wallet, signature } })).data.user };
    };
    const fan = await signIn();
    const star = await signIn();
    const guest = client();
    await guest('/auth/guest', { method: 'POST', body: {} });
    const follow = (who, id, method = 'PUT') => who(`/users/${id}/follow`, { method });

    assert.equal((await follow(client(), star.user.id)).status, 401);
    assert.equal((await follow(guest, star.user.id)).status, 403);
    assert.equal((await follow(fan.who, fan.user.id)).status, 400);
    assert.equal((await follow(fan.who, 999999)).status, 404);
    assert.equal((await follow(fan.who, star.user.id)).status, 200);
    assert.equal((await follow(fan.who, star.user.id)).status, 200); // Twice is still one follow.

    let { data } = await fan.who(`/users/${star.user.id}`);
    assert.equal(data.profile.followerCount, 1);
    assert.equal(data.profile.isFollowing, true);
    assert.deepEqual(data.followers.map((u) => u.id), [fan.user.id]);
    assert.equal(data.followers[0].wallet, undefined);
    assert.equal((await fan.who(`/users/${fan.user.id}`)).data.profile.followingCount, 1);

    await follow(fan.who, star.user.id, 'DELETE');
    ({ data } = await star.who(`/users/${star.user.id}`));
    assert.equal(data.profile.isMe, true);
    assert.equal(data.profile.followerCount, 0);
  });

  await t.test('links saved on /admin replace the environment ones', async () => {
    const admin = createApp(db, { ...loadConfig({ ADMIN_TOKEN: 'a-long-test-admin-token', X_URL: 'https://x.com/old' }), uploadDir, pendingDir }, async () => 'ok').listen(0);
    const at = `http://127.0.0.1:${admin.address().port}/api`;
    const links = async () => (await fetch(`${at}/links`)).json();
    const save = (body, token = 'a-long-test-admin-token') => fetch(`${at}/admin/links`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    try {
      assert.equal((await links()).x, 'https://x.com/old');
      assert.equal((await save({}, 'wrong')).status, 401);
      assert.equal((await save({ x: 'javascript:alert(1)' })).status, 400);
      assert.equal((await save({ tokenName: '$HOUSE' })).status, 400);
      assert.equal((await save({ tokenName: '$HOUSE', tokenUrl: 'https://example.test/coin' })).status, 200);
      assert.deepEqual(await links(), { x: '', tokenName: '$HOUSE', tokenUrl: 'https://example.test/coin', tokenCa: '' });
      const ca = 'So1111111111111111111111111111111111111pump';
      assert.equal((await save({ tokenName: '$HOUSE', tokenCa: 'not-an-address' })).status, 400);
      assert.equal((await save({ tokenName: '$HOUSE', tokenCa: ca })).status, 200);
      assert.equal((await links()).tokenUrl, `https://pump.fun/coin/${ca}`);
      assert.equal((await links()).tokenCa, ca);
    } finally {
      admin.close();
    }
  });

  await t.test('wallet sign-in links a guest and rejects replays', async () => {
    const keys = nacl.sign.keyPair();
    const wallet = bs58.encode(keys.publicKey);
    const { data } = await alice('/auth/nonce', { method: 'POST', body: { wallet } });
    const signature = Buffer.from(nacl.sign.detached(Buffer.from(data.message), keys.secretKey)).toString('base64');
    const first = await alice('/auth/verify', { method: 'POST', body: { wallet, signature } });
    assert.equal(first.data.user.username, 'alice');
    assert.equal(first.data.user.wallet, wallet);
    assert.equal((await client()('/auth/verify', { method: 'POST', body: { wallet, signature } })).status, 401);
  });

  await t.test('a signature from another key is rejected', async () => {
    const wallet = bs58.encode(nacl.sign.keyPair().publicKey);
    const { data } = await bob('/auth/nonce', { method: 'POST', body: { wallet } });
    const other = nacl.sign.keyPair();
    const signature = Buffer.from(nacl.sign.detached(Buffer.from(data.message), other.secretKey)).toString('base64');
    assert.equal((await bob('/auth/verify', { method: 'POST', body: { wallet, signature } })).status, 401);
  });

  await t.test('owner can delete, and the file goes too', async () => {
    assert.equal((await alice(`/posts/${postId}`, { method: 'DELETE' })).status, 200);
    assert.deepEqual(fs.readdirSync(uploadDir), []);
  });
});

test('only explicit scores are blocked', () => {
  assert.ok(isExplicit({ Porn: 0.9 }, 0.6));
  assert.ok(isExplicit({ Porn: 0.35, Hentai: 0.35 }, 0.6));
  assert.ok(!isExplicit({ Sexy: 0.9, Porn: 0.1 }, 0.6));
});

test('the real model lets harmless pictures and video through', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const screen = await createScreener();
  const picture = path.join(dir, 'a.png');
  await sharp({ create: { width: 300, height: 200, channels: 3, background: '#fff' } }).png().toFile(picture);
  assert.equal(await screen(picture, 'image'), 'ok');
  const video = path.join(dir, 'a.webm');
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=10', video]);
  assert.equal(await screen(video, 'video'), 'ok');
  fs.writeFileSync(video, 'not a video');
  assert.equal(await screen(video, 'video'), 'unreadable');
});
