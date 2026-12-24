// Admin-only coin launcher API. Every route needs ADMIN_TOKEN. The wallet signs and pays in the browser;
// no private key ever reaches this server.
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const { rateLimit } = require('express-rate-limit');
const { readLinks, saveLinks } = require('./links');

const PROGRAMS = { mainnet: 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj', devnet: 'DRay6fNdQ5J82H7xV6uq2aV3mNrUZ1J4PgSKsWgptcm6' };
// Raydium's own LaunchLab platform accounts, used unless PLATFORM_ID names your own.
const RAYDIUM_PLATFORM = { mainnet: '4Bu96XjU84XjPDSpveTVf6LYGCkfW5FK7SNkREWcEfV4', devnet: '2Jx4KTDrVSdWNazuGpcA8n3ZLTRGGBDxAWhuKe2Xcj2a' };
const RPC_METHODS = new Set(['getLatestBlockhash', 'getBlockHeight', 'getAccountInfo', 'getMultipleAccounts', 'getBalance', 'getSlot',
  'simulateTransaction', 'sendTransaction', 'getSignatureStatuses', 'getTransaction', 'getGenesisHash', 'getFeeForMessage',
  'getMinimumBalanceForRentExemption', 'getRecentPrioritizationFees', 'getTokenAccountBalance', 'getTokenAccountsByOwner',
  'getEpochInfo', 'getVersion']);
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{60,100}$/;
const MIN_TOKEN = 16;

const digest = (value) => crypto.createHash('sha256').update(value).digest();
const field = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const bad = (res, error, status = 400) => res.status(status).json({ error });

// Returns '' when empty, null when it is not an https link.
function httpsLink(value) {
  const text = field(value, 200);
  if (!text) return '';
  try {
    const url = new URL(text);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function launchpadRoutes(db, config) {
  const router = express.Router();

  // Only wrong tries count, so normal use (many RPC calls) is not limited.
  router.use(rateLimit({ windowMs: 60 * 60 * 1000, limit: 20, skipSuccessfulRequests: true, requestWasSuccessful: (req, res) => res.statusCode !== 401 }));
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (config.adminToken.length < MIN_TOKEN) {
      return bad(res, `The launcher is off. Set ADMIN_TOKEN (at least ${MIN_TOKEN} characters) on the server.`, 503);
    }
    const given = /^Bearer (.+)$/.exec(req.get('authorization') || '')?.[1] || '';
    if (!crypto.timingSafeEqual(digest(given), digest(config.adminToken))) return bad(res, 'Wrong token.', 401);
    next();
  });

  router.get('/state', async (req, res) => {
    const { rows } = await db.query(
      'SELECT venue, name, symbol, mint, image, confirmed, created_at FROM coins WHERE cluster = $1 ORDER BY id DESC LIMIT 100',
      [config.cluster]
    );
    res.json({
      cluster: config.cluster,
      maxBuy: config.cluster === 'mainnet' ? 10 : 5,
      programId: PROGRAMS[config.cluster],
      platformId: ADDRESS.test(config.platformId) ? config.platformId : RAYDIUM_PLATFORM[config.cluster],
      ownPlatform: ADDRESS.test(config.platformId),
      pinata: config.pinata.enabled(),
      coins: rows,
      links: await readLinks(db, config),
    });
  });

  // The image is held in memory only, then pinned to IPFS. Nothing about a coin is written to this server's disk.
  const image = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 6, fieldSize: 4096 } }).single('image');
  router.post('/metadata', image, async (req, res) => {
    if (!config.pinata.enabled()) return bad(res, 'Set PINATA_JWT on the server first.', 503);
    const body = req.body || {};
    const name = field(body.name, 64);
    const symbol = field(body.symbol, 20);
    // On-chain limits are counted in bytes, not characters.
    if (!name || Buffer.byteLength(name) > 32) return bad(res, 'Name is required, up to 32 characters.');
    if (!/^[A-Za-z0-9$._-]{1,10}$/.test(symbol)) return bad(res, 'Ticker must be 1 to 10 letters or digits.');
    const links = {};
    for (const key of ['twitter', 'website']) {
      links[key] = httpsLink(body[key]);
      if (links[key] === null) return bad(res, `The ${key} link must start with https://`);
    }
    if (!req.file) return bad(res, 'Choose a coin image.');
    let png;
    try {
      png = await sharp(req.file.buffer).autoOrient().resize(512, 512, { fit: 'cover' }).png().toBuffer();
    } catch {
      return bad(res, 'That image could not be read.');
    }

    try {
      const imageUrl = await config.pinata.upload(`${symbol}.png`, png, 'image/png');
      const details = { name, symbol, description: field(body.description, 500), image: imageUrl };
      if (links.twitter) details.twitter = links.twitter;
      if (links.website) details.website = details.external_url = links.website;
      const uri = await config.pinata.upload(`${symbol}.json`, JSON.stringify(details, null, 2), 'application/json');
      res.status(201).json({ name, symbol, uri, image: imageUrl });
    } catch (err) {
      if (!err.expose) throw err;
      bad(res, err.message, 502);
    }
  });

  router.use(express.json({ limit: '200kb' }));

  router.post('/links', async (req, res) => {
    const x = httpsLink(req.body?.x);
    const tokenUrl = httpsLink(req.body?.tokenUrl);
    const tokenName = field(req.body?.tokenName, 20);
    const tokenCa = field(req.body?.tokenCa, 60);
    if (x === null || tokenUrl === null) return bad(res, 'Links must start with https://');
    if (tokenCa && !ADDRESS.test(tokenCa)) return bad(res, 'That is not a Solana contract address.');
    if (Boolean(tokenName) !== Boolean(tokenUrl || tokenCa)) return bad(res, 'The coin button needs a name, plus a CA or a link.');
    await saveLinks(db, { x, tokenName, tokenUrl, tokenCa });
    res.json({ x, tokenName, tokenUrl, tokenCa });
  });

  // Keeps a record of what was launched. The chain is the source of truth.
  router.post('/coins', async (req, res) => {
    const b = req.body || {};
    const name = field(b.name, 32);
    const symbol = field(b.symbol, 10);
    const uri = httpsLink(b.uri);
    const imageUrl = httpsLink(b.image);
    if (!name || !symbol || !uri || !imageUrl || !['pump', 'launchlab'].includes(b.venue)
      || !ADDRESS.test(b.mint) || !SIGNATURE.test(b.signature)) return bad(res, 'Invalid coin record.');
    await db.query(
      `INSERT INTO coins (cluster, venue, name, symbol, mint, signature, uri, image, confirmed)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (mint) DO NOTHING`,
      [config.cluster, b.venue, name, symbol, b.mint, b.signature, uri, imageUrl, b.confirmed === true]
    );
    res.status(201).json({ ok: true });
  });

  router.post('/rpc/:cluster', async (req, res) => {
    if (req.params.cluster !== config.cluster) return bad(res, `This site is set to ${config.cluster}.`, 404);
    const body = req.body;
    if (!body || Array.isArray(body) || !RPC_METHODS.has(body.method)) return bad(res, 'That call is not allowed.');
    let upstream;
    try {
      upstream = await fetch(config.cluster === 'mainnet' ? config.rpcUrl : config.devnetRpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: body.id ?? 1, method: body.method, params: Array.isArray(body.params) ? body.params : [] }),
        signal: AbortSignal.timeout(20_000),
      });
      const text = await upstream.text();
      // A wrong address or a refused key often returns a web page. Say which setting to check, without showing it.
      try {
        JSON.parse(text);
      } catch {
        const name = config.cluster === 'mainnet' ? 'RPC_URL' : 'DEVNET_RPC_URL';
        return bad(res, `The RPC address did not return RPC data (status ${upstream.status}). Check ${name}.`, 502);
      }
      res.status(upstream.status === 429 ? 429 : 200).type('json').send(text);
    } catch {
      bad(res, 'The RPC server did not answer.', 502);
    }
  });

  return router;
}

module.exports = { launchpadRoutes };
