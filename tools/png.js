// Minimal PNG reader for the batch tools: 8-bit, non-interlaced,
// gray / RGB / palette / gray+alpha / RGBA. Returns { width, height, rgb }.
'use strict';
const zlib = require('zlib');

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) {
    return a;
  }
  return pb <= pc ? b : c;
}

function decode(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) {
    throw new Error('not a PNG');
  }
  let at = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let palette = null;
  const data = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      colorType = body[9];
      const supported = body[8] === 8 && body[12] === 0 && CHANNELS[colorType];
      if (!supported) {
        throw new Error('unsupported PNG (bit depth ' + body[8] + ', color type ' + colorType + ', interlace ' + body[12] + ')');
      }
    } else if (type === 'PLTE') {
      palette = body;
    } else if (type === 'IDAT') {
      data.push(body);
    } else if (type === 'IEND') {
      break;
    }
    at += 12 + len;
  }
  const ch = CHANNELS[colorType];
  const stride = width * ch;
  const raw = zlib.inflateSync(Buffer.concat(data));
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[dst + x - ch] : 0;
      const b = y > 0 ? px[dst - stride + x] : 0;
      const c = x >= ch && y > 0 ? px[dst - stride + x - ch] : 0;
      let v = raw[src + x];
      if (filter === 1) {
        v += a;
      } else if (filter === 2) {
        v += b;
      } else if (filter === 3) {
        v += (a + b) >> 1;
      } else if (filter === 4) {
        v += paeth(a, b, c);
      }
      px[dst + x] = v & 255;
    }
  }
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    let r;
    let g;
    let b;
    if (colorType === 2 || colorType === 6) {
      r = px[i * ch];
      g = px[i * ch + 1];
      b = px[i * ch + 2];
    } else if (colorType === 3) {
      const k = px[i] * 3;
      r = palette[k];
      g = palette[k + 1];
      b = palette[k + 2];
    } else {
      r = g = b = px[i * ch];
    }
    rgb[i * 3] = r;
    rgb[i * 3 + 1] = g;
    rgb[i * 3 + 2] = b;
  }
  return { width, height, rgb };
}

module.exports = { decode };
