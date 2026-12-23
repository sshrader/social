const $ = (id) => document.getElementById(id);
let state;

// The token is kept in memory only, so closing or reloading the page locks it again.
async function api(path, options = {}) {
  const json = options.body && !(options.body instanceof FormData);
  const res = await fetch(`/api/admin${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${globalThis.SOCIAL_ADMIN_TOKEN}`, ...(json && { 'Content-Type': 'application/json' }) },
    body: json ? JSON.stringify(options.body) : options.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

// Gives the launch code a progress line it can update.
const logger = (box) => (label) => {
  const line = el('p', { textContent: `${label}…` });
  box.append(line);
  return (status, detail, href) => {
    line.className = status;
    line.replaceChildren(`${label}${detail ? `: ${detail}` : ''} `, href ? el('a', { href, target: '_blank', rel: 'noopener', textContent: 'View' }) : '');
  };
};

async function wallet() {
  if (!window.SocialLaunch) throw new Error('The launch code is missing. Run "npm run build" and redeploy.');
  const provider = window.phantom?.solana;
  if (!provider) throw new Error('Open this page in a browser with Phantom installed.');
  const { publicKey } = await provider.connect();
  return { wallet: provider, user: publicKey.toString() };
}

async function refresh() {
  state = await api('/state');
  const main = state.cluster === 'mainnet';
  $('network').textContent = main ? 'MAINNET · real SOL' : 'Devnet · test SOL';
  $('network').classList.toggle('token', !main);
  $('coin').buy.max = state.maxBuy;
  $('coins').replaceChildren(...state.coins.map((c) => el('div', { className: 'preview' },
    el('span', { className: 'thumb' }, el('img', { src: c.image, alt: '' })),
    el('span', {},
      el('strong', { textContent: `$${c.symbol} · ${c.name}` }),
      el('span', { className: 'meta', textContent: `${c.venue === 'pump' ? 'pump.fun' : 'LaunchLab'} · ${new Date(c.created_at).toLocaleString()}${c.confirmed ? '' : ' · not confirmed'}` }),
      el('a', { className: 'meta address', href: `https://explorer.solana.com/address/${c.mint}${main ? '' : '?cluster=devnet'}`, target: '_blank', rel: 'noopener', textContent: c.mint })))));
  if (!state.coins.length) $('coins').append(el('p', { className: 'meta', textContent: 'Nothing launched yet.' }));
  if (!state.pinata) $('log').textContent = 'Set PINATA_JWT on the server before launching.';
}

$('unlock').onsubmit = async (e) => {
  e.preventDefault();
  globalThis.SOCIAL_ADMIN_TOKEN = $('token').value.trim();
  try {
    await refresh();
    $('token').value = '';
    $('lock').hidden = true;
    $('panel').hidden = false;
  } catch (err) {
    $('lockMessage').textContent = err.message;
  }
};

$('coin').onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target;
  const step = logger($('log'));
  $('log').replaceChildren();
  $('launch').disabled = true;
  try {
    const venue = form.venue.value;
    const buySol = Number(form.buy.value) || 0;
    if (buySol < 0 || buySol > state.maxBuy) throw new Error(`The first buy can be up to ${state.maxBuy} SOL.`);
    const signer = await wallet();
    if (state.cluster === 'mainnet' && !confirm(`Launch $${form.symbol.value} on MAINNET with real SOL? First buy: ${buySol} SOL, plus fees.`)) return;

    const data = new FormData();
    for (const key of ['name', 'symbol', 'description', 'twitter', 'website']) data.append(key, form[key].value);
    data.append('image', form.image.files[0]);
    const uploaded = step('Upload to IPFS');
    const meta = await api('/metadata', { method: 'POST', body: data });
    uploaded('ok', 'Pinned', meta.uri);

    const [result] = await window.SocialLaunch.launchBatch({
      venue, ...signer, platform: null, cluster: state.cluster, programId: state.programId, platformId: state.platformId,
      coins: [{ id: '1', name: meta.name, symbol: meta.symbol, uri: meta.uri, buySol }],
    }, step);
    // "unknown" means it was sent but not yet confirmed. Record it so the address is not lost.
    if (result.ok || result.unknown) {
      const record = { venue, name: meta.name, symbol: meta.symbol, mint: result.mint, signature: result.signature, uri: meta.uri, image: meta.image, confirmed: result.ok };
      step('Coin address')('ok', result.mint);
      await api('/coins', { method: 'POST', body: record });
      await refresh();
    }
  } catch (err) {
    console.error(err);
    step('Stopped')('err', err.message || String(err));
  } finally {
    $('launch').disabled = false;
  }
};

function claim(button, run) {
  $(button).onclick = async () => {
    const step = logger($('feeLog'));
    $('feeLog').replaceChildren();
    $(button).disabled = true;
    try {
      await run(await wallet(), step);
    } catch (err) {
      console.error(err);
      step('Stopped')('err', err.message || String(err));
    } finally {
      $(button).disabled = false;
    }
  };
}

claim('claimPump', async (signer, step) => {
  const amount = await window.SocialLaunch.pumpCreatorFees(state.cluster, signer.user);
  if (!(amount > 0)) return step('pump.fun fees')('ok', 'Nothing to claim');
  step('Waiting')('ok', `${amount.toFixed(6)} SOL`);
  await window.SocialLaunch.claimPumpCreatorFees({ cluster: state.cluster, ...signer }, step);
});
claim('claimLab', async (signer, step) => {
  const amount = await window.SocialLaunch.creatorFees(state.cluster, state.programId, signer.user);
  if (!(amount > 0)) return step('LaunchLab fees')('ok', 'Nothing to claim');
  step('Waiting')('ok', `${amount.toFixed(6)} SOL`);
  await window.SocialLaunch.claimCreatorFees({ cluster: state.cluster, programId: state.programId, ...signer }, step);
});
