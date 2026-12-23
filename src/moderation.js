// Screens pictures and video frames with NSFWJS, on this server. It only looks for sexual content.
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const sharp = require('sharp');
const ffmpeg = require('ffmpeg-static');
const tf = require('@tensorflow/tfjs');
require('@tensorflow/tfjs-backend-wasm');
const nsfwjs = require('nsfwjs/core');
const { MobileNetV2Model } = require('nsfwjs/models/mobilenet_v2');

const run = promisify(execFile);
const SIZE = 224;
const FRAME_BYTES = SIZE * SIZE * 3;
const MAX_VIDEO_SECONDS = 600;
const MAX_ANIMATION_CHECKS = 120;

const isExplicit = (scores, threshold) => (scores.Porn || 0) + (scores.Hentai || 0) >= threshold;

async function createScreener({ threshold = 0.6 } = {}) {
  await tf.setBackend('wasm');
  await tf.ready();
  const model = await nsfwjs.load('MobileNetV2', { modelDefinitions: [MobileNetV2Model] });

  async function frameIsExplicit(pixels) {
    const image = tf.tensor3d(new Uint8Array(pixels), [SIZE, SIZE, 3], 'int32');
    try {
      const predictions = await model.classify(image);
      return isExplicit(Object.fromEntries(predictions.map((p) => [p.className, p.probability])), threshold);
    } finally {
      image.dispose();
      await new Promise(setImmediate); // Let other requests in between frames.
    }
  }

  const pixelsOf = (file, page) =>
    sharp(file, { page })
      .flatten({ background: '#fff' })
      .resize(SIZE, SIZE, { fit: 'fill' })
      .toColourspace('srgb')
      .raw()
      .toBuffer();

  async function checkImage(file) {
    const { pages = 1 } = await sharp(file).metadata();
    const step = Math.ceil(pages / MAX_ANIMATION_CHECKS);
    for (let page = 0; page < pages; page += step) {
      if (await frameIsExplicit(await pixelsOf(file, page))) return 'blocked';
    }
    return 'ok';
  }

  // Checks one frame for every second of video.
  async function checkVideo(file) {
    let stdout;
    try {
      ({ stdout } = await run(
        ffmpeg,
        ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file', '-i', file, '-map', '0:v:0',
          '-vf', `fps=1:round=up,scale=${SIZE}:${SIZE}`, '-frames:v', String(MAX_VIDEO_SECONDS + 1),
          '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
        { encoding: 'buffer', maxBuffer: FRAME_BYTES * (MAX_VIDEO_SECONDS + 2), timeout: 120_000 }
      ));
    } catch {
      return 'unreadable';
    }
    const frames = Math.floor(stdout.length / FRAME_BYTES);
    if (!frames) return 'unreadable';
    if (frames > MAX_VIDEO_SECONDS) return 'too-long';
    for (let i = 0; i < frames; i++) {
      if (await frameIsExplicit(stdout.subarray(i * FRAME_BYTES, (i + 1) * FRAME_BYTES))) return 'blocked';
    }
    return 'ok';
  }

  // One upload at a time keeps memory use predictable.
  let queue = Promise.resolve();
  return (file, kind) => {
    const result = queue.then(() => (kind === 'video' ? checkVideo(file) : checkImage(file)));
    queue = result.catch(() => {});
    return result;
  };
}

module.exports = { createScreener, isExplicit };
