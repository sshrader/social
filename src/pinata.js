'use strict';
// Puts each coin's image and details on IPFS through Pinata. Needs PINATA_JWT.
const UPLOAD = 'https://uploads.pinata.cloud/v3/files';
const jwt = () => String(process.env.PINATA_JWT || '').trim();
const enabled = () => !!jwt();

// PINATA_GATEWAY is your "name.mypinata.cloud" address. Pinata's shared gateway is used without it.
function gateway() {
  const host = String(process.env.PINATA_GATEWAY || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  return 'https://' + (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ? host : 'gateway.pinata.cloud');
}

// Uploads one public file and returns its link. Errors never include the key.
async function upload(name, data, type) {
  const form = new FormData();
  form.append('network', 'public'); // Pinata defaults to private, which wallets could not read
  form.append('name', name);
  form.append('file', new Blob([data], { type }), name);
  let r, j;
  try {
    r = await fetch(UPLOAD, { method: 'POST', headers: { Authorization: 'Bearer ' + jwt() }, body: form, signal: AbortSignal.timeout(30000) });
    j = await r.json().catch(() => ({}));
  } catch (e) { throw fail('Pinata did not answer. Try again.'); }
  if (r.status === 401 || r.status === 403) throw fail('Pinata refused the key. Check PINATA_JWT and that it may write files.');
  const cid = j && j.data && j.data.cid;
  if (!r.ok || !/^[A-Za-z0-9]{40,100}$/.test(String(cid || ''))) throw fail('Pinata upload failed (' + r.status + '). Try again.');
  return gateway() + '/ipfs/' + cid;
}
const fail = (message) => Object.assign(new Error(message), { expose: true });

module.exports = { enabled, upload };
