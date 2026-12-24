const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const { rateLimit } = require('express-rate-limit');
const sharp = require('sharp');

const PAGE = 20;
const REJECTIONS = {
  blocked: 'This looks like explicit content, so it was not posted',
  unreadable: 'That file could not be read',
  'too-long': 'Videos must be under 10 minutes',
};

// Identify files by their first bytes. The name and type sent by the browser are not trusted.
function sniff(b) {
  const at = (start, end) => b.toString('latin1', start, end);
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ['image', 'jpg'];
  if (at(0, 8) === '\x89PNG\r\n\x1a\n') return ['image', 'png'];
  if (at(0, 6) === 'GIF87a' || at(0, 6) === 'GIF89a') return ['image', 'gif'];
  if (at(0, 4) === 'RIFF' && at(8, 12) === 'WEBP') return ['image', 'webp'];
  if (b.length >= 4 && b.readUInt32BE(0) === 0x1a45dfa3) return ['video', 'webm'];
  if (at(4, 8) === 'ftyp') {
    const brand = at(8, 12);
    if (brand === 'qt  ') return ['video', 'mov'];
    if (/^(isom|iso\d|mp4\d|avc1|M4V |dash)$/.test(brand)) return ['video', 'mp4'];
  }
  return null;
}

// Re-encoding drops camera metadata such as GPS location, after applying the rotation it describes.
async function cleanImage(source, target) {
  try {
    await sharp(source, { animated: true }).autoOrient().toFile(target);
    return true;
  } catch {
    await fs.rm(target, { force: true });
    return false;
  }
}

const toId = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n < 2 ** 31 ? n : null;
};

const requireUser = (req, res, next) =>
  req.user ? next() : res.status(401).json({ error: 'Sign in first' });

function postRoutes(db, config, screen) {
  const router = express.Router();
  const limiter = (limit) => rateLimit({ windowMs: 60 * 60 * 1000, limit });
  const upload = multer({
    dest: config.pendingDir,
    limits: { fileSize: config.maxUploadBytes, files: 1, fields: 2, fieldSize: 4096 },
  }).single('file');

  async function selectPosts(req, where, params) {
    const { rows } = await db.query(
      `SELECT p.id, p.kind, p.filename, p.caption, p.created_at, p.user_id, u.username,
              (SELECT count(*)::int FROM likes l WHERE l.post_id = p.id) AS like_count,
              EXISTS (SELECT 1 FROM likes l WHERE l.post_id = p.id AND l.user_id = $${params.length + 1}) AS liked,
              u.wallet IS NOT NULL AS verified,
              (SELECT count(*)::int FROM comments c WHERE c.post_id = p.id) AS comment_count,
              (SELECT count(*)::int FROM reports r WHERE r.post_id = p.id) AS report_count
       FROM posts p JOIN users u ON u.id = p.user_id
       ${where} ORDER BY p.id DESC LIMIT ${PAGE}`,
      [...params, req.user?.id ?? null]
    );
    return rows.map(({ filename, user_id, report_count, ...post }) => ({
      ...post,
      userId: user_id,
      url: `/media/${filename}`,
      canDelete: Boolean(req.user && (req.user.id === user_id || req.user.isAdmin)),
      ...(req.user?.isAdmin && { reportCount: report_count }),
    }));
  }

  router.get('/posts', async (req, res) => {
    const before = toId(req.query.before);
    const posts = await selectPosts(req, before ? 'WHERE p.id < $1' : '', before ? [before] : []);
    res.json({ posts, next: posts.length === PAGE ? posts.at(-1).id : null });
  });

  router.get('/posts/:id', async (req, res) => {
    const id = toId(req.params.id);
    const [post] = id ? await selectPosts(req, 'WHERE p.id = $1', [id]) : [];
    post ? res.json({ post }) : res.status(404).json({ error: 'Post not found' });
  });

  router.post('/posts', requireUser, limiter(config.limits.upload), upload, async (req, res) => {
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'Choose a file' });
    let stored = file.path;
    try {
      const handle = await fs.open(file.path);
      const head = Buffer.alloc(16);
      await handle.read(head, 0, 16, 0);
      await handle.close();

      const type = sniff(head);
      if (!type) {
        await fs.unlink(stored);
        return res.status(415).json({ error: 'Only JPG, PNG, GIF, WEBP, MP4, MOV or WEBM' });
      }
      const [kind, ext] = type;
      const filename = `${crypto.randomUUID()}.${ext}`;
      const published = path.join(config.uploadDir, filename);
      const target = path.join(config.pendingDir, filename);
      if (kind === 'image') {
        if (!(await cleanImage(file.path, target))) {
          await fs.unlink(file.path);
          return res.status(415).json({ error: 'That image could not be read' });
        }
        await fs.unlink(file.path);
      } else {
        await fs.rename(file.path, target);
      }
      stored = target;

      // Nothing is listed or linked until it passes. If screening breaks, the upload fails.
      const verdict = await screen(target, kind);
      if (verdict !== 'ok') {
        await fs.rm(target, { force: true });
        return res.status(422).json({ error: REJECTIONS[verdict] });
      }
      await fs.rename(target, published);
      stored = published;

      const caption = String(req.body.caption || '').trim().slice(0, 500);
      const { rows } = await db.query(
        'INSERT INTO posts (user_id, kind, filename, caption) VALUES ($1, $2, $3, $4) RETURNING id',
        [req.user.id, kind, filename, caption]
      );
      res.status(201).json({ id: rows[0].id });
    } catch (err) {
      await fs.rm(stored, { force: true });
      throw err;
    }
  });

  router.delete('/posts/:id', requireUser, async (req, res) => {
    const { rows } = await db.query(
      'DELETE FROM posts WHERE id = $1 AND (user_id = $2 OR $3) RETURNING filename',
      [toId(req.params.id), req.user.id, req.user.isAdmin]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Post not found' });
    await fs.rm(path.join(config.uploadDir, rows[0].filename), { force: true });
    res.json({ ok: true });
  });

  // PUT and DELETE set the state outright, so a double tap or retry cannot flip it by accident.
  const setLike = (sql) => async (req, res) => {
    const id = toId(req.params.id);
    await db.query(sql, [id, req.user.id]);
    const { rows } = await db.query('SELECT count(*)::int AS count FROM likes WHERE post_id = $1', [id]);
    res.json({ likeCount: rows[0].count });
  };
  const likeLimit = rateLimit({ windowMs: 60 * 60 * 1000, limit: 600 });
  router.put('/posts/:id/like', requireUser, likeLimit,
    setLike('INSERT INTO likes SELECT id, $2 FROM posts WHERE id = $1 ON CONFLICT DO NOTHING'));
  router.delete('/posts/:id/like', requireUser, likeLimit,
    setLike('DELETE FROM likes WHERE post_id = $1 AND user_id = $2'));

  router.post('/posts/:id/report', requireUser, limiter(config.limits.comment), async (req, res) => {
    await db.query(
      `INSERT INTO reports SELECT id, $2 FROM posts WHERE id = $1 ON CONFLICT DO NOTHING`,
      [toId(req.params.id), req.user.id]
    );
    res.json({ ok: true });
  });

  router.get('/posts/:id/comments', async (req, res) => {
    const { rows } = await db.query(
      `SELECT c.id, c.body, c.created_at, c.user_id, u.username, u.wallet IS NOT NULL AS verified
       FROM comments c JOIN users u ON u.id = c.user_id
       WHERE c.post_id = $1 ORDER BY c.id DESC LIMIT 200`,
      [toId(req.params.id)]
    );
    res.json({
      comments: rows.reverse().map(({ user_id, ...c }) => ({
        ...c,
        canDelete: Boolean(req.user && (req.user.id === user_id || req.user.isAdmin)),
      })),
    });
  });

  router.post('/posts/:id/comments', requireUser, limiter(config.limits.comment), async (req, res) => {
    const body = String(req.body?.body || '').trim();
    if (!body || body.length > 1000) return res.status(400).json({ error: 'Comments are 1-1000 characters' });
    const { rowCount } = await db.query(
      'INSERT INTO comments (post_id, user_id, body) SELECT id, $2, $3 FROM posts WHERE id = $1',
      [toId(req.params.id), req.user.id, body]
    );
    rowCount ? res.status(201).json({ ok: true }) : res.status(404).json({ error: 'Post not found' });
  });

  router.delete('/comments/:id', requireUser, async (req, res) => {
    const { rowCount } = await db.query(
      'DELETE FROM comments WHERE id = $1 AND (user_id = $2 OR $3)',
      [toId(req.params.id), req.user.id, req.user.isAdmin]
    );
    rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Comment not found' });
  });

  return router;
}

module.exports = { postRoutes, sniff };
