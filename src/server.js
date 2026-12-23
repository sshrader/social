const { createDb } = require('./db');
const { createApp, loadConfig } = require('./app');

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const db = await createDb(process.env.DATABASE_URL);
  const port = process.env.PORT || 3000;
  createApp(db, loadConfig()).listen(port, () => console.log(`Listening on ${port}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
