const crypto = require('node:crypto');
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const nacl = require('tweetnacl');
const bs58 = require('bs58').default;

const COOKIE = 'sid';
const SESSION_DAYS = 30;
const USERNAME = /^[A-Za-z0-9_]{3,20}$/;

const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');

function decodeWallet(wallet) {
  if (typeof wallet !== 'string' || wallet.length < 32 || wallet.length > 44) return null;
  try {
    const bytes = bs58.decode(wallet);
    return bytes.length === 32 ? bytes : null;
  } catch {
    return null;
  }
}

function authRoutes(db, config) {
  const router = express.Router();
  const limit = rateLimit({ windowMs: 15 * 60 * 1000, limit: config.limits.auth });

  const publicUser = (u) =>
    u && { id: u.id, username: u.username, wallet: u.wallet, isAdmin: config.adminWallets.has(u.wallet) };

  async function startSession(req, res, userId) {
    const token = crypto.randomBytes(32).toString('hex');
    if (req.cookies[COOKIE]) {
      await db.query('DELETE FROM sessions WHERE token_hash = $1', [hash(req.cookies[COOKIE])]);
    }
    await db.query(
      `INSERT INTO sessions VALUES ($1, $2, now() + make_interval(days => $3))`,
      [hash(token), userId, SESSION_DAYS]
    );
    res.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      maxAge: SESSION_DAYS * 86400 * 1000,
    });
  }

  // Returns null when the name is taken.
  async function insertUser(username, wallet = null) {
    const { rows } = await db.query(
      'INSERT INTO users (username, wallet) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING *',
      [username, wallet]
    );
    return rows[0] || null;
  }

  router.get('/me', (req, res) => res.json({ user: publicUser(req.user) }));

  router.post('/me/username', limit, async (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Sign in first' });
    const name = String(req.body?.username || '').trim();
    if (!USERNAME.test(name)) return res.status(400).json({ error: 'Use 3-20 letters, numbers or _' });
    try {
      const { rows } = await db.query('UPDATE users SET username = $1 WHERE id = $2 RETURNING *', [name, req.user.id]);
      res.json({ user: publicUser(rows[0]) });
    } catch (err) {
      if (err.code !== '23505') throw err;
      res.status(409).json({ error: 'That name is taken' });
    }
  });

  router.post('/auth/guest', limit, async (req, res) => {
    const wanted = String(req.body?.username || '').trim();
    if (wanted && !USERNAME.test(wanted)) {
      return res.status(400).json({ error: 'Use 3-20 letters, numbers or _' });
    }
    const user = await insertUser(wanted || `guest_${crypto.randomBytes(4).toString('hex')}`);
    if (!user) return res.status(409).json({ error: 'That name is taken' });
    await startSession(req, res, user.id);
    res.json({ user: publicUser(user) });
  });

  router.post('/auth/nonce', limit, async (req, res) => {
    const { wallet } = req.body || {};
    if (!decodeWallet(wallet)) return res.status(400).json({ error: 'Invalid wallet address' });
    const message = [
      `Sign in to Social House at ${config.appUrl || req.get('host')}`,
      'This does not send a transaction or cost anything.',
      `Wallet: ${wallet}`,
      `Nonce: ${crypto.randomBytes(16).toString('hex')}`,
    ].join('\n');
    await db.query(
      `INSERT INTO nonces VALUES ($1, $2, now() + interval '5 minutes')
       ON CONFLICT (wallet) DO UPDATE SET message = $2, expires_at = excluded.expires_at`,
      [wallet, message]
    );
    res.json({ message });
  });

  router.post('/auth/verify', limit, async (req, res) => {
    const { wallet, signature } = req.body || {};
    const key = decodeWallet(wallet);
    const sig = Buffer.from(String(signature || ''), 'base64');
    if (!key || sig.length !== 64) return res.status(400).json({ error: 'Invalid request' });

    // Deleting on read makes each nonce single-use.
    const { rows } = await db.query(
      'DELETE FROM nonces WHERE wallet = $1 AND expires_at > now() RETURNING message',
      [wallet]
    );
    if (!rows[0] || !nacl.sign.detached.verify(Buffer.from(rows[0].message), sig, key)) {
      return res.status(401).json({ error: 'Signature check failed. Try again.' });
    }

    let user = (await db.query('SELECT * FROM users WHERE wallet = $1', [wallet])).rows[0];
    if (!user && req.user && !req.user.wallet) {
      // A guest connecting a wallet keeps their name and posts.
      user = (await db.query('UPDATE users SET wallet = $1 WHERE id = $2 RETURNING *', [wallet, req.user.id])).rows[0];
    }
    if (!user) {
      user = await insertUser(`${wallet.slice(0, 4)}_${crypto.randomBytes(4).toString('hex')}`, wallet);
    }
    if (!user) return res.status(409).json({ error: 'Could not create account. Try again.' });
    await startSession(req, res, user.id);
    res.json({ user: publicUser(user) });
  });

  router.post('/auth/logout', async (req, res) => {
    if (req.cookies[COOKIE]) {
      await db.query('DELETE FROM sessions WHERE token_hash = $1', [hash(req.cookies[COOKIE])]);
    }
    res.clearCookie(COOKIE).json({ ok: true });
  });

  return router;
}

function loadUser(db, config) {
  return async (req, res, next) => {
    const token = req.cookies[COOKIE];
    if (token) {
      const { rows } = await db.query(
        `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > now()`,
        [hash(token)]
      );
      if (rows[0]) req.user = { ...rows[0], isAdmin: config.adminWallets.has(rows[0].wallet) };
    }
    next();
  };
}

module.exports = { authRoutes, loadUser };
