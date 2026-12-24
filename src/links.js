// The X and coin buttons in the header. Values saved on /admin win over the environment variables.
const KEYS = ['x', 'tokenName', 'tokenUrl', 'tokenCa'];

async function readLinks(db, config) {
  const links = { tokenCa: '', ...config.links };
  const { rows } = await db.query('SELECT key, value FROM settings WHERE key = ANY($1)', [KEYS]);
  for (const row of rows) links[row.key] = row.value; // A saved empty value hides the button.
  return links;
}

// Where the coin button goes when only a contract address was saved: pump.fun, or Raydium for a LaunchLab coin.
async function coinPage(db, mint) {
  const { rows } = await db.query('SELECT venue FROM coins WHERE mint = $1', [mint]);
  return rows[0]?.venue === 'launchlab' ? `https://raydium.io/launchpad/token/?mint=${mint}` : `https://pump.fun/coin/${mint}`;
}

// What the site shows: a link of your own wins over the one worked out from the address.
async function publicLinks(db, config) {
  const links = await readLinks(db, config);
  if (links.tokenCa && !links.tokenUrl) links.tokenUrl = await coinPage(db, links.tokenCa);
  return links;
}

async function saveLinks(db, links) {
  await db.query(
    `INSERT INTO settings (key, value) SELECT * FROM unnest($1::text[], $2::text[])
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [KEYS, KEYS.map((key) => links[key])]
  );
}

module.exports = { readLinks, publicLinks, saveLinks };
