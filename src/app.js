const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const multer = require('multer');
const { authRoutes, loadUser } = require('./auth');
const { postRoutes } = require('./posts');
const { followRoutes } = require('./follows');
const { launchpadRoutes } = require('./launchpad');
const pinata = require('./pinata');
const { publicLinks } = require('./links');

function createApp(db, config, screen) {
  if (!screen) throw new Error('createApp needs a content screener');
  fs.mkdirSync(config.uploadDir, { recursive: true });
  fs.mkdirSync(config.pendingDir, { recursive: true });
  const app = express();
  app.set('trust proxy', 1); // Railway terminates HTTPS in front of the app.

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        'img-src': ["'self'", 'data:', 'blob:', 'https:'], // Coin images come from the IPFS gateway.
        'connect-src': ["'self'", 'https://*.raydium.io'], // The launch code reads Raydium's settings.
        'media-src': ["'self'", 'blob:'],
        'upgrade-insecure-requests': null,
      },
    },
  }));

  app.get('/health', async (req, res) => {
    await db.query('SELECT 1');
    res.json({ ok: true });
  });

  app.use('/media', express.static(config.uploadDir, { fallthrough: false, index: false, maxAge: '1h' }));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.get('/api/links', async (req, res) => res.json(await publicLinks(db, config)));

  app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'admin.html')));
  app.get('/admin/manage', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'manage.html')));
  // Has its own lock (ADMIN_TOKEN in a header), so it sits in front of the ordinary API rules.
  app.use('/api/admin', launchpadRoutes(db, config));

  app.use('/api', express.json({ limit: '10kb' }), cookieParser(), (req, res, next) => {
    // Other websites cannot set this header, which blocks cross-site form posts.
    if (req.method !== 'GET' && req.get('x-requested-with') !== 'social') {
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  }, loadUser(db, config), authRoutes(db, config), postRoutes(db, config, screen), followRoutes(db));

  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
      const tooBig = err.code === 'LIMIT_FILE_SIZE';
      return res.status(tooBig ? 413 : 400).json({
        error: tooBig ? `Files must be under ${Math.round(config.maxUploadBytes / 1048576)} MB` : 'Invalid upload',
      });
    }
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : 'Request failed' });
  });

  return app;
}

function loadConfig(env = process.env) {
  const uploadDir = path.resolve(
    env.UPLOAD_DIR || (env.RAILWAY_VOLUME_MOUNT_PATH ? path.join(env.RAILWAY_VOLUME_MOUNT_PATH, 'uploads') : 'uploads')
  );
  return {
    uploadDir,
    pendingDir: `${uploadDir}-pending`, // Never served. Same disk, so passing files can be moved.
    nsfwThreshold: Number(env.NSFW_THRESHOLD) || 0.6,
    maxUploadBytes: Number(env.MAX_UPLOAD_MB || 50) * 1024 * 1024,
    adminWallets: new Set((env.ADMIN_WALLETS || '').split(',').map((s) => s.trim()).filter(Boolean)),
    appUrl: env.APP_URL || '',
    adminToken: (env.ADMIN_TOKEN || '').trim(),
    // Devnet unless CLUSTER=mainnet, so a missing setting can never spend real SOL.
    cluster: env.CLUSTER === 'mainnet' ? 'mainnet' : 'devnet',
    rpcUrl: env.RPC_URL || 'https://api.mainnet-beta.solana.com',
    devnetRpcUrl: env.DEVNET_RPC_URL || 'https://api.devnet.solana.com',
    platformId: (env.PLATFORM_ID || '').trim(),
    pinata,
    links: { x: env.X_URL || '', tokenName: env.TOKEN_NAME || '', tokenUrl: env.TOKEN_URL || '' },
    limits: { auth: 30, upload: 20, comment: 120 },
  };
}

module.exports = { createApp, loadConfig };
