# Social House

Draft of a social app: post pictures, videos, webcam recordings and drawings, and comment on them.
Sign in with a Phantom wallet or as a guest.

## Deploy on Railway

1. New Project → Deploy from GitHub repo → `sshrader/social`.
2. Add a PostgreSQL database to the project.
3. On the app service, add the variable `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`.
4. Attach a **volume** to the app service, mounted at `/data`. Without it, uploads are erased on every deploy.
5. Under Settings → Networking, generate a domain.
6. Optional: set `APP_URL` to that domain (shown in the Phantom sign-in message), and
   `ADMIN_WALLETS` to your wallet address so you can delete any post or comment.

## Run locally

Needs Node 20+ and PostgreSQL.

    npm install
    DATABASE_URL=postgres://localhost/social npm start

Tests wipe the database they are given, so use a separate empty one:

    TEST_DATABASE_URL=postgres://localhost/social_test npm test

## Before opening it to the public

- Uploads are screened on the server with NSFWJS for **sexual content only**. It does not catch violence,
  self-harm, hateful text, or reliably identify child abuse imagery, and it makes mistakes in both directions.
  Videos are checked one frame per second. Raise or lower `NSFW_THRESHOLD` (default 0.6) to be looser or stricter.
  Posts made before screening was added are not rechecked. Reports only show a count to admins.
- Rate limits are per IP and reset when the app restarts.
- Metadata (including GPS location) is stripped from pictures, but not from videos.
- Add terms of use, a privacy policy and a takedown contact.
- For real traffic, move uploads from the volume to object storage (such as Cloudflare R2).

## Following

Anyone can view profiles (tap a name on a post). Following needs a connected wallet. Your own profile, with your followers, is your name in the header.

## Coin launchpad (`/admin`)

Launches a coin on pump.fun or Raydium LaunchLab, signed and paid by your own Phantom wallet. The coin's
image and details are stored on IPFS through Pinata; only a record of each launch is kept in the database.
The launch code comes from `golfpad` / `trumppad`. **It has not been run against a live network from this repo.
Test on devnet first.**

| Variable | Meaning |
|---|---|
| `ADMIN_TOKEN` | required, at least 16 characters; locks the launchpad |
| `PINATA_JWT` | required; the key needs file write access |
| `PINATA_GATEWAY` | optional, your `name.mypinata.cloud` address |
| `CLUSTER` | `mainnet` spends real SOL; anything else is devnet |
| `RPC_URL`, `DEVNET_RPC_URL` | private RPC endpoints (the public mainnet one is unreliable for launches) |
| `PLATFORM_ID` | optional LaunchLab platform account; Raydium's own is used without it |

`/admin/manage` creates your own Raydium LaunchLab platform account (once per wallet and network) and claims its fees.
After creating it, set `PLATFORM_ID` to the address shown.

There is no platform fee split: creator fees go to the wallet that launches.
The build step (`npm run build`) bundles the launch code; Railway runs it on deploy.

The X and coin buttons in the header can also be set under **Site links** on `/admin`. A contract address (CA) can be saved there too: visitors can copy it, and the coin button links to the coin if you give no link. Saved values replace `X_URL`, `TOKEN_NAME` and `TOKEN_URL`.
