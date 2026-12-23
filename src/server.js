const { createDb } = require('./db');
const { createApp, loadConfig } = require('./app');
const { createScreener } = require('./moderation');

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const db = await createDb(process.env.DATABASE_URL);
  const port = process.env.PORT || 3000;
  const config = loadConfig();
  const screen = await createScreener({ threshold: config.nsfwThreshold });
  createApp(db, config, screen).listen(port, () => console.log(`Listening on ${port}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
