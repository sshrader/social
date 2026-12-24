// Shared by /admin and /admin/manage.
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

// Shows the page once the server accepts the token. `load` fetches what the page needs.
function unlockWith(load) {
  $('unlock').onsubmit = async (e) => {
    e.preventDefault();
    globalThis.SOCIAL_ADMIN_TOKEN = $('token').value.trim();
    try {
      await load();
      $('token').value = '';
      $('lock').hidden = true;
      $('panel').hidden = false;
    } catch (err) {
      $('lockMessage').textContent = err.message;
    }
  };
}
