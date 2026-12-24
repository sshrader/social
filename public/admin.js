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
      el('a', { className: 'meta address', href: `https://explorer.solana.com/address/${c.mint}${main ? '' : '?cluster=devnet'}`, target: '_blank', rel: 'noopener', textContent: c.mint }),
      el('button', { type: 'button', textContent: 'Use on site', onclick: () => { useOnSite(c); $('links').scrollIntoView({ behavior: 'smooth' }); } })))));
  if (!state.coins.length) $('coins').append(el('p', { className: 'meta', textContent: 'Nothing launched yet.' }));
  if (!state.pinata) $('log').textContent = 'Set PINATA_JWT on the server before launching.';
}

// The coin's own page. A link filled in this way follows the CA; one you typed yourself is left alone.
const AUTO_LINK = /^https:\/\/(pump\.fun\/coin\/|raydium\.io\/launchpad\/token\/\?mint=)/;
function fillCoinLink() {
  const form = $('links');
  if (form.tokenUrl.value && !AUTO_LINK.test(form.tokenUrl.value)) return;
  const ca = form.tokenCa.value.trim();
  const lab = state.coins.some((c) => c.mint === ca && c.venue === 'launchlab');
  const page = lab ? 'https://raydium.io/launchpad/token/?mint=' : 'https://pump.fun/coin/';
  form.tokenUrl.value = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(ca) ? page + ca : '';
}
$('links').tokenCa.oninput = fillCoinLink;

// Fills in the Site links form from a launched coin. Nothing changes until you save.
function useOnSite(coin) {
  const form = $('links');
  form.tokenName.value = `$${coin.symbol}`.slice(0, 20);
  form.tokenCa.value = coin.mint;
  form.tokenUrl.value = '';
  fillCoinLink();
  $('linksMessage').textContent = `Filled in for $${coin.symbol}. Press Save links to show it on the site.`;
}

// Filled in once on unlock, so a later refresh does not overwrite what is being typed.
function showLinks(links) {
  for (const [key, value] of Object.entries(links)) $('links')[key].value = value;
}

$('links').onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target;
  try {
    showLinks(await api('/links', { method: 'POST', body: { x: form.x.value, tokenName: form.tokenName.value, tokenUrl: form.tokenUrl.value, tokenCa: form.tokenCa.value } }));
    $('linksMessage').textContent = 'Saved. Reload the site to see it.';
  } catch (err) {
    $('linksMessage').textContent = err.message;
  }
};

$('unlock').onsubmit = async (e) => {
  e.preventDefault();
  globalThis.SOCIAL_ADMIN_TOKEN = $('token').value.trim();
  try {
    await refresh();
    showLinks(state.links);
    $('token').value = '';
    $('lock').hidden = true;
    $('panel').hidden = false;
  } catch (err) {
    $('lockMessage').textContent = err.message;
  }
};

// Trading sites a coin can be opened on after launch. The mint address goes on the end.
const SITES = {
  gmgn: { name: 'GMGN', url: 'https://gmgn.ai/sol/token/' },
  padre: { name: 'Padre', url: 'https://trade.padre.gg/trade/solana/' },
};

// The tab has to open while the click still counts, so it opens empty and is pointed at the coin later.
function waitingTab(site) {
  const tab = window.open('about:blank', '_blank');
  if (tab) tab.document.body.textContent = `Waiting for your coin to launch. Approve it in your wallet; this tab then opens ${site.name}.`;
  return tab;
}

$('coin').onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target;
  const step = logger($('log'));
  $('log').replaceChildren();
  $('launch').disabled = true;
  const site = SITES[form.after.value];
  let tab = null;
  let opened = false;
  try {
    const venue = form.venue.value;
    const buySol = Number(form.buy.value) || 0;
    if (buySol < 0 || buySol > state.maxBuy) throw new Error(`The first buy can be up to ${state.maxBuy} SOL.`);
    if (state.cluster === 'mainnet' && !confirm(`Launch $${form.symbol.value} on MAINNET with real SOL? First buy: ${buySol} SOL, plus fees.`)) return;
    if (site) tab = waitingTab(site);
    const signer = await wallet();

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
      if (site) {
        const href = site.url + result.mint;
        if (tab && !tab.closed) {
          tab.opener = null;
          tab.location.href = href;
          opened = true;
        }
        step(site.name)('ok', opened ? 'Opened in a new tab' : 'Your browser blocked the new tab', href);
      }
      await api('/coins', { method: 'POST', body: record });
      await refresh();
      if (result.ok) useOnSite(record);
    }
  } catch (err) {
    console.error(err);
    step('Stopped')('err', err.message || String(err));
  } finally {
    if (tab && !opened) tab.close();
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
