// Drawing pad. Pointer events cover mouse, touch and stylus.
window.drawPad = (() => {
  const canvas = document.getElementById('canvas');
  const ctx = canvas.getContext('2d');
  const color = document.getElementById('color');
  const size = document.getElementById('size');
  const eraser = document.getElementById('eraser');
  let history = [];
  let pointer = null;
  let last;

  function reset() {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    history = [];
  }

  const point = (e) => {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height];
  };

  function stroke(from, to) {
    ctx.strokeStyle = eraser.classList.contains('active') ? '#fff' : color.value;
    ctx.lineWidth = Number(size.value);
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(...from);
    ctx.lineTo(...to);
    ctx.stroke();
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (pointer !== null || e.button !== 0) return;
    pointer = e.pointerId;
    canvas.setPointerCapture(pointer);
    history.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
    if (history.length > 20) history.shift();
    last = point(e);
    stroke(last, last);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointer) return;
    const next = point(e);
    stroke(last, next);
    last = next;
  });
  for (const type of ['pointerup', 'pointercancel']) {
    canvas.addEventListener(type, (e) => { if (e.pointerId === pointer) pointer = null; });
  }

  for (const swatch of document.querySelectorAll('.swatch')) {
    swatch.onclick = () => {
      color.value = swatch.dataset.color;
      eraser.classList.remove('active');
    };
  }

  eraser.onclick = () => eraser.classList.toggle('active');
  document.getElementById('undo').onclick = () => {
    const previous = history.pop();
    if (previous) ctx.putImageData(previous, 0, 0);
  };
  document.getElementById('clear').onclick = () => { if (confirm('Clear your drawing?')) reset(); };
  reset();

  return {
    reset,
    isBlank: () => history.length === 0,
    toBlob: () => new Promise((resolve) => canvas.toBlob(resolve, 'image/png')),
  };
})();
