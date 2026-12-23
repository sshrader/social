// The X and coin buttons in the header. Values saved on /admin win over the environment variables.
const KEYS = ['x', 'tokenName', 'tokenUrl'];

async function readLinks(db, config) {
  const links = { ...config.links };
  const { rows } = await db.query('SELECT key, value FROM settings WHERE key = ANY($1)', [KEYS]);
  for (const row of rows) links[row.key] = row.value; // A saved empty value hides the button.
  return links;
}

async function saveLinks(db, links) {
  await db.query(
    `INSERT INTO settings (key, value) SELECT * FROM unnest($1::text[], $2::text[])
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [KEYS, KEYS.map((key) => links[key])]
  );
}

module.exports = { readLinks, saveLinks };
