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

// Needs an EMPTY throwaway database: every table is wiped before the tests run.
const url = process.env.TEST_DATABASE_URL;

test('api', { skip: !url && 'set TEST_DATABASE_URL to run' }, async (t) => {
  const db = await createDb(url);
  await db.query('TRUNCATE users, sessions, nonces, posts, comments, reports RESTART IDENTITY CASCADE');
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-'));
  const app = createApp(db, { ...loadConfig({}), uploadDir, maxUploadBytes: 1024 });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.close();
    await db.end();
    fs.rmSync(uploadDir, { recursive: true });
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

  await t.test('comments and ownership', async () => {
    assert.equal((await bob(`/posts/${postId}/comments`, { method: 'POST', body: { body: 'nice' } })).status, 201);
    assert.equal((await alice(`/posts/${postId}/comments`)).data.comments.length, 1);
    assert.equal((await bob(`/posts/${postId}`, { method: 'DELETE' })).status, 404);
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
