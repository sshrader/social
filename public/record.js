// Webcam recording. The camera only starts after the person asks, and the browser asks their permission.
window.camPad = (() => {
  const byId = (id) => document.getElementById(id);
  const view = byId('camView');
  const status = byId('camStatus');
  const onButton = byId('camOn');
  const recordButton = byId('camRecord');
  const flipButton = byId('camFlip');
  const retakeButton = byId('camRetake');
  const MAX_SECONDS = 60;
  // MP4 first because it plays in the most places.
  const TYPES = ['video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'];

  let stream = null;
  let recorder = null;
  let clip = null;
  let facing = 'user';
  let timer;
  // Goes up on every stop, so late camera or recorder results are thrown away.
  let session = 0;

  function show(state) {
    onButton.hidden = state !== 'off';
    recordButton.hidden = state !== 'live' && state !== 'recording';
    recordButton.textContent = state === 'recording' ? '■ Stop' : '● Record';
    recordButton.classList.toggle('active', state === 'recording');
    if (state !== 'live') flipButton.hidden = true;
    retakeButton.hidden = state !== 'review';
    view.hidden = state === 'off';
  }

  function release() {
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    view.srcObject = null;
  }

  function clearClip() {
    if (clip) URL.revokeObjectURL(view.src);
    clip = null;
    view.removeAttribute('src');
    view.controls = false;
  }

  function stop(message = '') {
    session++;
    clearInterval(timer);
    if (recorder?.state === 'recording') recorder.stop();
    recorder = null;
    release();
    clearClip();
    status.textContent = message;
    onButton.disabled = false;
    show('off');
  }

  async function start() {
    stop('Waiting for camera permission…');
    const current = session;
    onButton.disabled = true;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('unsupported');
      const video = { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } };
      const next = await navigator.mediaDevices.getUserMedia({ video, audio: true }).catch((err) => {
        if (err.name !== 'NotFoundError') throw err;
        return navigator.mediaDevices.getUserMedia({ video }); // No microphone.
      });
      if (current !== session) return next.getTracks().forEach((track) => track.stop());
      stream = next;
      view.srcObject = stream;
      view.muted = true;
      view.classList.toggle('mirror', facing === 'user');
      await view.play();
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (current !== session) return;
      status.textContent = stream.getAudioTracks().length
        ? `Ready. Clips can be up to ${MAX_SECONDS} seconds.`
        : 'No microphone found, so this clip will be silent.';
      show('live');
      flipButton.hidden = devices.filter((d) => d.kind === 'videoinput').length < 2;
    } catch (err) {
      if (current !== session) return;
      stop({
        NotAllowedError: 'Camera access was blocked. Allow it in your browser settings, then try again.',
        NotFoundError: 'No camera found.',
        NotReadableError: 'The camera is in use by another app.',
      }[err.name] || 'This browser cannot record here. Try Chrome or Safari, or upload a video.');
    } finally {
      if (current === session) onButton.disabled = false;
    }
  }

  function record() {
    const current = session;
    const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type));
    const chunks = [];
    recorder = new MediaRecorder(stream, { ...(mimeType && { mimeType }), videoBitsPerSecond: 2_500_000 });
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.onstop = () => {
      if (current !== session) return;
      clearInterval(timer);
      const type = recorder.mimeType.split(';')[0];
      clip = new File(chunks, `recording.${type.endsWith('mp4') ? 'mp4' : 'webm'}`, { type });
      release();
      view.classList.remove('mirror');
      view.muted = false;
      view.controls = true;
      view.src = URL.createObjectURL(clip);
      status.textContent = 'Watch it back, then post it or retake.';
      show('review');
    };
    recorder.start(1000);
    const started = Date.now();
    const tick = () => {
      const seconds = Math.floor((Date.now() - started) / 1000);
      status.textContent = `Recording ${seconds}s of ${MAX_SECONDS}s`;
      if (seconds >= MAX_SECONDS && recorder.state === 'recording') recorder.stop();
    };
    tick();
    timer = setInterval(tick, 250);
    show('recording');
  }

  onButton.onclick = start;
  retakeButton.onclick = start;
  recordButton.onclick = () => (recorder?.state === 'recording' ? recorder.stop() : record());
  flipButton.onclick = () => {
    facing = facing === 'user' ? 'environment' : 'user';
    start();
  };

  return { stop: () => stop(), file: () => clip };
})();
