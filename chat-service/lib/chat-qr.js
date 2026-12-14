'use strict';
// Minimal QR encoder (byte mode, error-correction level M,
// versions 1-10) producing an SVG string. Written in-house so
// the chat service needs no new npm dependency (deploys run no
// NPM Install). Used only for the 2FA otpauth:// setup QR.
// Tables are the standard QR spec values for level M.
const EC_M = [
  null,
  { total: 26, ec: 10, groups: [[1, 16]] },
  { total: 44, ec: 16, groups: [[1, 28]] },
  { total: 70, ec: 26, groups: [[1, 44]] },
  { total: 100, ec: 18, groups: [[2, 32]] },
  { total: 134, ec: 24, groups: [[2, 43]] },
  { total: 172, ec: 16, groups: [[4, 27]] },
  { total: 196, ec: 18, groups: [[4, 31]] },
  { total: 242, ec: 22, groups: [[2, 38], [2, 39]] },
  { total: 292, ec: 22, groups: [[3, 36], [2, 37]] },
  { total: 346, ec: 26, groups: [[4, 43], [1, 44]] },
];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const REMAINDER = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];
const VERSION_INFO = { 7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3 };
const MASK = 2;

// GF(256) tables, primitive polynomial x^8+x^4+x^3+x^2+1.
const EXP = new Array(512); const LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const gmul = (a, b) => (a && b) ? EXP[LOG[a] + LOG[b]] : 0;

function rsDivisor(deg) {
  const poly = new Array(deg).fill(0); poly[deg - 1] = 1;
  let root = 1;
  for (let i = 0; i < deg; i++) {
    for (let j = 0; j < poly.length; j++) {
      poly[j] = gmul(poly[j], root);
      if (j + 1 < poly.length) poly[j] ^= poly[j + 1];
    }
    root = gmul(root, 0x02);
  }
  return poly;
}
function rsRemainder(data, divisor) {
  const result = new Array(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ result.shift(); result.push(0);
    divisor.forEach((coef, i) => { result[i] ^= gmul(coef, factor); });
  }
  return result;
}

function dataCodewords(bytes, version) {
  const spec = EC_M[version];
  const capacity = spec.groups.reduce((n, [count, len]) => n + count * len, 0);
  const bits = [];
  const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  push(0x4, 4); // byte mode
  push(bytes.length, version >= 10 ? 16 : 8);
  bytes.forEach((b) => push(b, 8));
  const capBits = capacity * 8;
  push(0, Math.min(4, capBits - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; out.length < capacity; pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

function finalBits(bytes, version) {
  const spec = EC_M[version];
  const data = dataCodewords(bytes, version);
  const divisor = rsDivisor(spec.ec);
  const blocks = []; let offset = 0;
  for (const [count, len] of spec.groups) {
    for (let i = 0; i < count; i++) {
      const block = data.slice(offset, offset + len); offset += len;
      blocks.push({ data: block, ec: rsRemainder(block, divisor) });
    }
  }
  const out = [];
  const maxData = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < maxData; i++) blocks.forEach((b) => { if (i < b.data.length) out.push(b.data[i]); });
  for (let i = 0; i < spec.ec; i++) blocks.forEach((b) => out.push(b.ec[i]));
  const bits = [];
  out.forEach((b) => { for (let i = 7; i >= 0; i--) bits.push((b >>> i) & 1); });
  for (let i = 0; i < REMAINDER[version]; i++) bits.push(0);
  return bits;
}

function formatBits(mask) {
  const data = (0x0 << 3) | mask; // level M = 00
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ (((rem >>> 9) & 1) ? 0x537 : 0);
  return ((data << 10) | rem) ^ 0x5412;
}

function buildMatrix(text) {
  const bytes = Array.from(Buffer.from(String(text), 'utf8'));
  let version = 0;
  for (let v = 1; v <= 10; v++) {
    const capacity = EC_M[v].groups.reduce((n, [c, l]) => n + c * l, 0);
    const header = v >= 10 ? 3 : 2;
    if (bytes.length + header <= capacity) { version = v; break; }
  }
  if (!version) throw new Error('QR text too long');
  const size = version * 4 + 17;
  const mod = Array.from({ length: size }, () => new Array(size).fill(null));
  const set = (x, y, dark) => { if (x >= 0 && x < size && y >= 0 && y < size) mod[y][x] = dark; };
  // Finder patterns + separators.
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      set(cx + dx, cy + dy, d !== 2 && d !== 4);
    }
  };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  // Timing.
  for (let i = 0; i < size; i++) {
    if (mod[6][i] === null) mod[6][i] = i % 2 === 0;
    if (mod[i][6] === null) mod[i][6] = i % 2 === 0;
  }
  // Alignment patterns.
  const centers = ALIGN[version];
  centers.forEach((cy, iy) => centers.forEach((cx, ix) => {
    const last = centers.length - 1;
    if ((ix === 0 && iy === 0) || (ix === 0 && iy === last) || (ix === last && iy === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }));
  // Reserve format info + dark module.
  for (let i = 0; i < 9; i++) {
    if (mod[8][i] === null) mod[8][i] = false;
    if (mod[i][8] === null) mod[i][8] = false;
  }
  for (let i = 0; i < 8; i++) {
    if (mod[8][size - 1 - i] === null) mod[8][size - 1 - i] = false;
    if (mod[size - 1 - i][8] === null) mod[size - 1 - i][8] = false;
  }
  mod[size - 8][8] = true;
  // Version info areas.
  if (version >= 7) {
    for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) {
      mod[i][size - 11 + j] = false; mod[size - 11 + j][i] = false;
    }
  }
  // Data placement, zigzag from bottom-right, mask applied.
  const bits = finalBits(bytes, version);
  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (mod[y][x] === null) {
          let dark = bitIndex < bits.length ? bits[bitIndex++] === 1 : false;
          if (x % 3 === 0) dark = !dark; // mask 2
          mod[y][x] = dark;
        }
      }
    }
  }
  // Format info.
  const fmt = formatBits(MASK);
  const bit = (i) => ((fmt >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) mod[i][8] = bit(i);
  mod[7][8] = bit(6); mod[8][8] = bit(7); mod[8][7] = bit(8);
  for (let i = 9; i < 15; i++) mod[8][14 - i] = bit(i);
  for (let i = 0; i < 8; i++) mod[8][size - 1 - i] = bit(i);
  for (let i = 8; i < 15; i++) mod[size - 15 + i][8] = bit(i);
  mod[size - 8][8] = true;
  // Version info.
  if (version >= 7) {
    const info = VERSION_INFO[version];
    for (let i = 0; i < 18; i++) {
      const dark = ((info >>> i) & 1) === 1;
      mod[Math.floor(i / 3)][size - 11 + (i % 3)] = dark;
      mod[size - 11 + (i % 3)][Math.floor(i / 3)] = dark;
    }
  }
  return { version, size, modules: mod.map((row) => row.map(Boolean)) };
}

function qrSvg(text, px) {
  const { size, modules } = buildMatrix(text);
  const quiet = 2; const total = size + quiet * 2;
  let d = '';
  modules.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
  }));
  const dim = px || 220;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${dim}" height="${dim}" viewBox="0 0 ${total} ${total}" role="img" aria-label="QR code for authenticator setup"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${d}" fill="#000000"/></svg>`;
}

module.exports = { buildMatrix, qrSvg };
