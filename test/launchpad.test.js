const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const sharp = require('sharp');
const { launchpadRoutes } = require('../src/launchpad');
const pinata = require('../src/pinata');

const TOKEN = 'a-long-test-admin-token';

async function serve(config, db) {
  const app = express();
  app.use('/api/admin', launchpadRoutes(db, config));
  const server = app.listen(0);
  return { server, base: `http://127.0.0.1:${server.address().port}/api/admin` };
}
const auth = { Authorization: `Bearer ${TOKEN}` };

test('launchpad is off without a long ADMIN_TOKEN', async (t) => {
  for (const adminToken of ['', 'short']) {
    const { server, base } = await serve({ adminToken, cluster: 'devnet' });
    t.after(() => server.close());
    assert.equal((await fetch(`${base}/state`, { headers: { Authorization: `Bearer ${adminToken}` } })).status, 503);
  }
});

test('every route needs the token, and guessing gets locked out', async (t) => {
  const { server, base } = await serve({ adminToken: TOKEN, cluster: 'devnet' });
  t.after(() => server.close());
  for (const [route, method] of [['state', 'GET'], ['metadata', 'POST'], ['coins', 'POST'], ['rpc/devnet', 'POST']]) {
    assert.equal((await fetch(`${base}/${route}`, { method })).status, 401, route);
  }
  for (let i = 0; i < 20; i++) await fetch(`${base}/state`, { headers: { Authorization: 'Bearer wrong' } });
  assert.equal((await fetch(`${base}/state`, { headers: { Authorization: 'Bearer wrong' } })).status, 429);
});

test('coin details are pinned to IPFS and only allowed RPC calls pass', async (t) => {
  const uploads = [];
  const fake = { enabled: () => true, upload: async (name, data, type) => (uploads.push({ name, data, type }), `https://gw.test/ipfs/${name}`) };
  const { server, base } = await serve({ adminToken: TOKEN, cluster: 'devnet', pinata: fake });
  t.after(() => server.close());

  const form = new FormData();
  form.append('name', 'House Coin');
  form.append('symbol', 'HOUSE');
  form.append('website', 'https://example.test');
  const picture = await sharp({ create: { width: 900, height: 400, channels: 3, background: '#88f' } }).jpeg().toBuffer();
  form.append('image', new Blob([picture]), 'a.jpg');
  const res = await fetch(`${base}/metadata`, { method: 'POST', headers: auth, body: form });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).uri, 'https://gw.test/ipfs/HOUSE.json');
  assert.deepEqual(uploads.map((u) => u.type), ['image/png', 'application/json']);
  assert.equal((await sharp(uploads[0].data).metadata()).width, 512);
  assert.equal(JSON.parse(uploads[1].data).image, 'https://gw.test/ipfs/HOUSE.png');

  const rpc = (cluster, method) => fetch(`${base}/rpc/${cluster}`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ method }) });
  assert.equal((await rpc('devnet', 'requestAirdrop')).status, 400);
  assert.equal((await rpc('mainnet', 'getSlot')).status, 404);
});

test('a web page from the RPC address is reported clearly', async (t) => {
  const web = express().use((req, res) => res.send('<!DOCTYPE html>')).listen(0);
  const devnetRpcUrl = `http://127.0.0.1:${web.address().port}/secret-key`;
  const { server, base } = await serve({ adminToken: TOKEN, cluster: 'devnet', devnetRpcUrl });
  t.after(() => (web.close(), server.close()));
  const res = await fetch(`${base}/rpc/devnet`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{"method":"getSlot"}' });
  assert.equal(res.status, 502);
  const { error } = await res.json();
  assert.match(error, /DEVNET_RPC_URL/);
  assert.ok(!error.includes('secret-key'));
});

test('pinata upload is public and never leaks the key', async (t) => {
  const realFetch = global.fetch;
  t.after(() => { global.fetch = realFetch; delete process.env.PINATA_JWT; });
  process.env.PINATA_JWT = 'secret-jwt';
  const cid = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';
  let sent;
  global.fetch = async (url, options) => ((sent = options), { ok: true, status: 200, json: async () => ({ data: { cid } }) });
  assert.equal(await pinata.upload('a.json', '{}', 'application/json'), `https://gateway.pinata.cloud/ipfs/${cid}`);
  assert.equal(sent.body.get('network'), 'public');
  global.fetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
  await assert.rejects(pinata.upload('a', 'b', 'text/plain'), (e) => e.expose && !e.message.includes('secret-jwt'));
});
