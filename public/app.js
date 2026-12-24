const $ = (id) => document.getElementById(id);
let user = null;
let cursor = null;
let mode = 'upload';

// All user text goes in as text nodes, never as HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 4000);
}

async function api(path, { method = 'GET', body } = {}) {
  const form = body instanceof FormData;
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'X-Requested-With': 'social', ...(body && !form && { 'Content-Type': 'application/json' }) },
    body: form ? body : body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || (res.status === 429 ? 'Too many requests. Try again later.' : 'Request failed'));
  return data;
}

// Wraps an event handler so failures show up on screen.
const safely = (fn) => async (event) => {
  event?.preventDefault();
  try {
    await fn(event);
  } catch (err) {
    toast(err.message || 'Something went wrong');
  }
};

async function setUser(next) {
  user = next;
  if (!user) camPad.stop();
  $('account').replaceChildren();
  if (user) {
    $('account').append(
      el('a', { className: 'link me', textContent: user.username, title: 'My profile', href: `#user-${user.id}` }),
      user.wallet ? el('span', { className: 'meta', textContent: '✓ wallet' })
        : el('button', { textContent: 'Connect Phantom', onclick: safely(phantomSignIn) }),
      el('button', { textContent: 'Sign out', onclick: safely(signOut) })
    );
  }
  if (!user) {
    $('account').append(el('button', {
      className: 'primary',
      textContent: 'Join in',
      onclick: join,
    }));
  }
  await showPage();
}

const onWatchPage = () => /^#(watch|post-\d+)$/.test(location.hash);
const onAboutPage = () => location.hash === '#about';
const profileId = () => location.hash.match(/^#user-(\d+)$/)?.[1];

// Shows the main, Watch, About or profile page, depending on the address.
async function showPage() {
  const watching = onWatchPage();
  const about = onAboutPage();
  const profile = profileId();
  const home = !watching && !about && !profile;
  $('home').hidden = !home;
  $('signin').hidden = Boolean(user);
  $('art').hidden = Boolean(user);
  $('heroShare').hidden = !user;
  $('composer').hidden = !user;
  $('about').hidden = !about;
  $('watch').hidden = !watching;
  $('profile').hidden = !profile;
  profileRequest++;
  $('profile').replaceChildren();
  $('allPosts').hidden = !location.hash.startsWith('#post-');
  highlight(watching ? 'navWatch' : about ? 'navAbout' : null);
  if (watching) {
    latestRequest++; // A preview still loading must not appear here.
    $('latest').hidden = true;
    camPad.stop();
    await loadFeed();
  } else {
    $('feed').replaceChildren(); // Stops any video still playing.
    if (about || profile) {
      latestRequest++;
      $('latest').hidden = true;
      camPad.stop();
      if (profile) await loadProfile(profile);
      return;
    }
    await loadLatest();
  }
}

async function goHome() {
  if (!onWatchPage() && !onAboutPage() && !profileId()) return;
  history.pushState(null, '', location.pathname);
  await showPage();
}

let latestRequest = 0;
async function loadLatest() {
  const request = ++latestRequest;
  const post = (await api('/posts')).posts[0];
  if (request !== latestRequest) return;
  $('latest').hidden = onWatchPage() || onAboutPage() || Boolean(profileId()) || !post;
  if (!post) return $('latest').replaceChildren();
  const thumb = post.kind === 'video'
    ? el('video', { src: `${post.url}#t=0.1`, muted: true, playsInline: true, preload: 'metadata', tabIndex: -1 })
    : el('img', { src: post.url, alt: '' });
  $('latest').replaceChildren(
    el('h2', { textContent: 'Latest post' }),
    el('a', { className: 'preview', href: `#post-${post.id}` },
      el('span', { className: 'thumb' }, thumb, post.kind === 'video' && el('span', { className: 'play', textContent: '▶', ariaHidden: 'true' })),
      el('span', {},
        el('strong', { textContent: post.caption || (post.kind === 'video' ? 'A new clip' : 'A new picture') }),
        el('span', { className: 'meta', textContent: byline(post) }),
        el('span', { className: 'meta', textContent: `♥ ${post.like_count} · ${post.comment_count} comments` }))),
    el('a', { className: 'pill token', href: '#watch', textContent: 'Watch all posts →' })
  );
}

const personLink = (person) => el('a', { className: 'person', href: `#user-${person.id}` },
  avatar(person.username),
  el('span', { textContent: `${person.username}${person.verified ? ' ✓' : ''}` }));

let profileRequest = 0;
async function loadProfile(id) {
  const request = ++profileRequest;
  const { profile, followers, following } = await api(`/users/${id}`);
  if (request !== profileRequest) return;

  let action;
  if (profile.isMe) {
    action = el('button', { textContent: 'Change name', onclick: safely(rename) });
  } else if (!user) {
    action = el('button', { textContent: 'Join in to follow', onclick: safely(join) });
  } else if (!user.wallet) {
    action = el('button', { textContent: 'Connect Phantom to follow', onclick: safely(phantomSignIn) });
  } else {
    action = el('button', {
      className: profile.isFollowing ? '' : 'primary',
      textContent: profile.isFollowing ? 'Following ✓ (tap to unfollow)' : 'Follow',
      onclick: safely(async () => {
        action.disabled = true;
        try {
          await api(`/users/${id}/follow`, { method: profile.isFollowing ? 'DELETE' : 'PUT' });
          await loadProfile(id);
        } finally {
          action.disabled = false;
        }
      }),
    });
  }

  const list = (title, people, count, empty) => el('section', { className: 'card' },
    el('h2', { textContent: `${title} (${count})` }),
    ...(people.length ? people.map(personLink) : [el('p', { className: 'meta', textContent: empty })]));

  $('profile').replaceChildren(
    el('section', { className: 'card' },
      el('div', { className: 'author' }, avatar(profile.username),
        el('h2', { textContent: `${profile.username}${profile.verified ? ' ✓' : ''}` })),
      el('div', { className: 'actions' }, action)),
    list('Followers', followers, profile.followerCount, 'No followers yet.'),
    list('Following', following, profile.followingCount, 'Not following anyone yet.'));
}

async function join() {
  await goHome();
  $('home').scrollIntoView({ behavior: 'smooth' });
  $('guest').username.focus({ preventScroll: true });
}

function highlight(id) {
  for (const b of document.querySelectorAll('nav button')) b.classList.toggle('current', b.id === id);
}

// The X, coin and CA buttons only show when they are set.
async function showLinks() {
  const { x, tokenName, tokenUrl, tokenCa } = await api('/links');
  if (tokenCa) {
    Object.assign($('caCopy'), {
      textContent: `CA ${tokenCa.slice(0, 4)}…${tokenCa.slice(-4)} ⧉`,
      title: tokenCa,
      hidden: false,
      onclick: safely(async () => {
        await navigator.clipboard.writeText(tokenCa);
        toast('Contract address copied');
      }),
    });
  }
  for (const [id, url, label] of [['xLink', x, '𝕏'], ['tokenLink', tokenUrl, tokenName && `${tokenName} ↗`]]) {
    if (!url?.startsWith('https://') || !label) continue;
    Object.assign($(id), { href: url, textContent: label, hidden: false });
  }
}

async function rename() {
  const username = prompt('New name (3-20 letters, numbers or _)', user.username);
  if (username) await setUser((await api('/me/username', { method: 'POST', body: { username } })).user);
}

async function signOut() {
  const warning = 'Guest accounts cannot be recovered after sign out. Continue?';
  if (!user.wallet && !confirm(warning)) return;
  await api('/auth/logout', { method: 'POST' });
  await setUser(null);
}

async function phantomSignIn() {
  const provider = window.phantom?.solana;
  if (!provider) {
    // Phone browsers have no extension, so reopen this page inside the Phantom app.
    if (/Android|iPhone|iPad/i.test(navigator.userAgent)) {
      const url = encodeURIComponent(location.href);
      location.href = `https://phantom.app/ul/browse/${url}?ref=${encodeURIComponent(location.origin)}`;
      return;
    }
    throw new Error('Install the Phantom browser extension first');
  }
  const { publicKey } = await provider.connect();
  const wallet = publicKey.toString();
  const { message } = await api('/auth/nonce', { method: 'POST', body: { wallet } });
  const { signature } = await provider.signMessage(new TextEncoder().encode(message), 'utf8');
  const encoded = btoa(String.fromCharCode(...signature));
  await setUser((await api('/auth/verify', { method: 'POST', body: { wallet, signature: encoded } })).user);
}

const byline = (item) => `${item.username}${item.verified ? ' ✓' : ' (guest)'} · ${new Date(item.created_at).toLocaleString()}`;
const avatar = (name) => el('span', {
  className: `avatar c${[...name].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 6}`,
  textContent: name[0].toUpperCase(),
  ariaHidden: 'true',
});

async function showComments(post, box) {
  const { comments } = await api(`/posts/${post.id}/comments`);
  const list = comments.map((c) => el('div', { className: 'comment' },
    el('div', {}, el('div', { className: 'meta', textContent: byline(c) }), el('p', { textContent: c.body })),
    c.canDelete && el('button', {
      className: 'link',
      textContent: 'Delete',
      onclick: safely(async () => {
        await api(`/comments/${c.id}`, { method: 'DELETE' });
        await showComments(post, box);
      }),
    })
  ));
  const input = el('input', { placeholder: 'Add a comment', maxLength: 1000, required: true });
  const form = el('form', {
    onsubmit: safely(async () => {
      await api(`/posts/${post.id}/comments`, { method: 'POST', body: { body: input.value } });
      await showComments(post, box);
    }),
  }, input, el('button', { textContent: 'Send' }));
  box.replaceChildren(...list, user ? form : el('p', { className: 'meta', textContent: 'Sign in to comment.' }));
}

function likeButton(post) {
  let { liked, like_count: count } = post;
  const button = el('button', { type: 'button', className: 'like' });
  const draw = () => {
    button.textContent = `${liked ? '♥' : '♡'} ${count}`;
    button.ariaPressed = String(liked);
    button.ariaLabel = `Like, ${count} so far`;
  };
  button.onclick = safely(async () => {
    if (!user) return join();
    button.disabled = true;
    try {
      const { likeCount } = await api(`/posts/${post.id}/like`, { method: liked ? 'DELETE' : 'PUT' });
      liked = !liked;
      count = likeCount;
      draw();
    } finally {
      button.disabled = false;
    }
  });
  draw();
  return button;
}

function renderPost(post) {
  const media = post.kind === 'video'
    ? el('video', { src: post.url, controls: true, playsInline: true, preload: 'metadata' })
    : el('img', { src: post.url, alt: post.caption || `Post by ${post.username}`, loading: 'lazy' });
  const box = el('div', { className: 'comments' });
  const card = el('article', { className: 'card post' },
    el('a', { className: 'author', href: `#user-${post.userId}`, title: `${post.username}'s profile` },
      avatar(post.username), el('span', { className: 'meta', textContent: byline(post) })),
    media,
    post.caption && el('p', { textContent: post.caption }),
    el('div', { className: 'actions' },
      likeButton(post),
      el('button', { textContent: `Comments (${post.comment_count})`, onclick: safely(() => showComments(post, box)) }),
      el('button', {
        textContent: 'Share',
        onclick: safely(async () => {
          const url = `${location.origin}/#post-${post.id}`;
          if (navigator.share) return navigator.share({ url }).catch(() => {});
          await navigator.clipboard.writeText(url);
          toast('Link copied');
        }),
      }),
      user && el('button', {
        textContent: 'Report',
        onclick: safely(async () => {
          await api(`/posts/${post.id}/report`, { method: 'POST' });
          toast('Reported. Thank you.');
        }),
      }),
      post.canDelete && el('button', {
        textContent: 'Delete',
        onclick: safely(async () => {
          if (!confirm('Delete this post?')) return;
          await api(`/posts/${post.id}`, { method: 'DELETE' });
          card.remove();
        }),
      }),
      post.reportCount > 0 && el('span', { className: 'meta', textContent: `${post.reportCount} reports` })
    ),
    box
  );
  return card;
}

let feedRequest = 0;
async function loadFeed(more = false) {
  const request = ++feedRequest;
  const single = location.hash.match(/^#post-(\d+)$/);
  let posts;
  let next = null;
  if (single) posts = [(await api(`/posts/${single[1]}`)).post];
  else ({ posts, next } = await api(`/posts${more && cursor ? `?before=${cursor}` : ''}`));
  if (request !== feedRequest) return; // A newer load replaced this one.
  cursor = next;
  if (!more) $('feed').replaceChildren();
  $('feed').append(...posts.map(renderPost));
  if (!$('feed').children.length) $('feed').append(el('p', { className: 'empty', textContent: 'Nothing here yet. Be the first to post.' }));
  $('more').hidden = !cursor;
}

function setTab(next) {
  mode = next;
  for (const name of ['upload', 'draw', 'record']) {
    const tab = name[0].toUpperCase() + name.slice(1);
    $(`tab${tab}`).classList.toggle('active', name === next);
    $(`${name}Pane`).hidden = name !== next;
  }
  if (next !== 'record') camPad.stop(); // Never leave the camera on out of sight.
}

function showFileName() {
  const file = $('file').files[0];
  $('fileName').textContent = file?.name || 'Pick a picture or video';
  $('fileHint').textContent = file ? 'Tap to choose a different one' : 'Tap or drag a file here';
  showPreview(file);
}

// Shows the chosen picture, or the first frame of the chosen video, before it is posted.
let previewUrl = null;
function showPreview(file) {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  $('preview').replaceChildren();
  $('preview').hidden = true;
  if (!file || !/^(image|video)\//.test(file.type)) return;
  previewUrl = URL.createObjectURL(file);
  const video = file.type.startsWith('video/');
  const node = video
    ? el('video', { muted: true, playsInline: true, preload: 'auto', tabIndex: -1 })
    : el('img', { alt: 'Preview of your picture' });
  // Only shown once it has something to draw, so a file this browser cannot read leaves just the name.
  node[video ? 'onloadeddata' : 'onload'] = () => { $('preview').hidden = false; };
  node.src = video ? `${previewUrl}#t=0.1` : previewUrl;
  $('preview').append(node);
}

async function publish() {
  let file = $('file').files[0];
  if (mode === 'record') {
    file = camPad.file();
    if (!file) throw new Error('Record a video first');
  }
  if (mode === 'draw') {
    if (drawPad.isBlank()) throw new Error('Draw something first');
    file = new File([await drawPad.toBlob()], 'drawing.png', { type: 'image/png' });
  }
  if (!file) throw new Error('Choose a picture or video');
  const body = new FormData();
  body.append('caption', $('caption').value);
  body.append('file', file);
  $('publish').disabled = true;
  try {
    await api('/posts', { method: 'POST', body });
  } finally {
    $('publish').disabled = false;
  }
  $('file').value = $('caption').value = '';
  showFileName();
  if (mode === 'draw') drawPad.reset();
  if (mode === 'record') camPad.stop();
  toast('Posted!');
  await showPage();
}

$('phantom').onclick = safely(phantomSignIn);
$('guest').onsubmit = safely(async (e) => {
  const username = e.target.username.value;
  await setUser((await api('/auth/guest', { method: 'POST', body: { username } })).user);
});
$('file').onchange = showFileName;
$('tabUpload').onclick = () => setTab('upload');
$('tabDraw').onclick = () => setTab('draw');
$('tabRecord').onclick = () => setTab('record');
$('publish').onclick = safely(publish);
$('more').onclick = safely(() => loadFeed(true));
$('navWatch').onclick = safely(async () => {
  if (location.hash !== '#watch') history.pushState(null, '', '#watch');
  await showPage();
  scrollTo({ top: 0 });
});
$('navShare').onclick = safely(async () => {
  if (!user) return join();
  await goHome();
  highlight('navShare');
  $('composer').scrollIntoView({ behavior: 'smooth' });
});
$('heroShare').onclick = () => $('navShare').click();
$('navAbout').onclick = safely(async () => {
  if (!onAboutPage()) history.pushState(null, '', '#about');
  await showPage();
  scrollTo({ top: 0 });
});
safely(showLinks)();
window.onhashchange = safely(async () => {
  scrollTo({ top: 0 });
  await showPage();
});
safely(async () => setUser((await api('/me')).user))();
