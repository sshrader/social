async function refresh() {
  state = await api('/state');
  const main = state.cluster === 'mainnet';
  $('network').textContent = main ? 'MAINNET · real SOL' : 'Devnet · test SOL';
  $('network').classList.toggle('token', !main);
  $('platformId').textContent = state.ownPlatform ? state.platformId : "Raydium's own (PLATFORM_ID is not set)";
}

unlockWith(refresh);

// One wallet action at a time, with its progress shown under the buttons.
async function run(work) {
  const step = logger($('log'));
  $('log').replaceChildren();
  $('create').disabled = $('claim').disabled = true;
  try {
    await work(step);
  } catch (err) {
    console.error(err);
    step('Stopped')('err', err.message || String(err));
  } finally {
    $('create').disabled = $('claim').disabled = false;
  }
}

$('platform').onsubmit = (e) => {
  e.preventDefault();
  const form = e.target;
  run(async (step) => {
    const feeBps = Math.round(Number(form.fee.value) * 100);
    const creatorFeeBps = Math.round(Number(form.creatorFee.value) * 100);
    if (state.cluster === 'mainnet' && !confirm(`Create a platform on MAINNET with real SOL? Platform fee ${feeBps / 100}%, creator fee ${creatorFeeBps / 100}%.`)) return;
    const id = await window.SocialLaunch.createPlatform({
      cluster: state.cluster, programId: state.programId, ...(await wallet()),
      web: location.origin, img: `${location.origin}/apple-touch-icon.png`, feeBps, creatorFeeBps,
    }, step);
    step('Platform address')('ok', `${id} (set PLATFORM_ID to this in Railway, then redeploy)`);
  });
};

$('claim').onclick = () => run(async (step) => {
  if (!state.ownPlatform) throw new Error('Set PLATFORM_ID on the server first.');
  const amount = await window.SocialLaunch.platformFees(state.cluster, state.programId, state.platformId);
  if (!(amount > 0)) return step('Platform fees')('ok', 'Nothing to claim');
  step('Waiting')('ok', `${amount.toFixed(6)} SOL`);
  await window.SocialLaunch.claimPlatformFees({ cluster: state.cluster, programId: state.programId, platformId: state.platformId, ...(await wallet()) }, step);
});
