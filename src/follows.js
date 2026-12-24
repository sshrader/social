// Profiles and following. Anyone can look; only a signed-in wallet can follow.
const express = require('express');
const { rateLimit } = require('express-rate-limit');

const LIST = 100;

const toId = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n < 2 ** 31 ? n : null;
};

function requireWallet(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Sign in first' });
  if (!req.user.wallet) return res.status(403).json({ error: 'Connect your wallet to follow people' });
  next();
}

function followRoutes(db) {
  const router = express.Router();

  // `mine` and `theirs` are fixed column names chosen below, never request input.
  const people = async (id, mine, theirs) => (await db.query(
    `SELECT u.id, u.username, u.wallet IS NOT NULL AS verified
     FROM follows f JOIN users u ON u.id = f.${theirs}
     WHERE f.${mine} = $1 ORDER BY f.created_at DESC, u.id DESC LIMIT ${LIST}`,
    [id]
  )).rows;

  router.get('/users/:id', async (req, res) => {
    const id = toId(req.params.id);
    const { rows } = await db.query(
      `SELECT u.id, u.username, u.wallet IS NOT NULL AS verified,
              (SELECT count(*)::int FROM follows WHERE followee_id = u.id) AS "followerCount",
              (SELECT count(*)::int FROM follows WHERE follower_id = u.id) AS "followingCount",
              EXISTS (SELECT 1 FROM follows WHERE follower_id = $2 AND followee_id = u.id) AS "isFollowing"
       FROM users u WHERE u.id = $1`,
      [id, req.user?.id ?? null]
    );
    if (!rows[0]) return res.status(404).json({ error: 'User not found' });
    res.json({
      profile: { ...rows[0], isMe: req.user?.id === id },
      followers: await people(id, 'followee_id', 'follower_id'),
      following: await people(id, 'follower_id', 'followee_id'),
    });
  });

  const limit = rateLimit({ windowMs: 60 * 60 * 1000, limit: 300 });
  router.put('/users/:id/follow', requireWallet, limit, async (req, res) => {
    const id = toId(req.params.id);
    if (id === req.user.id) return res.status(400).json({ error: 'You cannot follow yourself' });
    const { rows } = await db.query('SELECT 1 FROM users WHERE id = $1', [id]);
    if (!rows[0]) return res.status(404).json({ error: 'User not found' });
    await db.query('INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [req.user.id, id]);
    res.json({ ok: true });
  });
  router.delete('/users/:id/follow', requireWallet, limit, async (req, res) => {
    await db.query('DELETE FROM follows WHERE follower_id = $1 AND followee_id = $2', [req.user.id, toId(req.params.id)]);
    res.json({ ok: true });
  });

  return router;
}

module.exports = { followRoutes };
