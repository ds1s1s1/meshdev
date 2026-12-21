import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../build');
const docsAssetsDir = path.resolve(__dirname, '../../../docs/assets');
fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(docsAssetsDir, { recursive: true });

// CRC32 table for valid PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function clamp(v, lo = 0, hi = 255) {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function roundedBoxSDF(x, y, cx, cy, halfW, halfH, r) {
  const qx = Math.abs(x - cx) - halfW + r;
  const qy = Math.abs(y - cy) - halfH + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

// Regular pointy-top hexagon SDF (with corner rounding)
function hexSDF(px, py, cx, cy, radius, cornerR = 0) {
  let x = Math.abs(px - cx);
  let y = Math.abs(py - cy);
  const r = radius - cornerR;
  // Flat-top vs pointy-top: rotate 90deg by using kx = -0.866, ky = 0.5
  const kx = -0.866025404;
  const ky = 0.5;
  const dot = Math.min(kx * x + ky * y, 0.0) * 2.0;
  x -= dot * kx;
  y -= dot * ky;
  const clamped = Math.max(-0.577350269 * r, Math.min(0.577350269 * r, x));
  x -= clamped;
  y -= r;
  return Math.hypot(x, y) * Math.sign(y) - cornerR;
}

// Diamond (rotated square) SDF
function diamondSDF(px, py, cx, cy, radius) {
  return (Math.abs(px - cx) + Math.abs(py - cy)) * 0.70710678 - radius;
}

function blendRGB(dst, sr, sg, sb, a) {
  const alpha = Math.max(0, Math.min(1, a));
  dst[0] = mix(dst[0], sr, alpha);
  dst[1] = mix(dst[1], sg, alpha);
  dst[2] = mix(dst[2], sb, alpha);
}

function sampleBezier(p0, p1, p2, steps = 32) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    pts.push({
      x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
      y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
      t,
    });
  }
  return pts;
}

/**
 * Renders the MeshDev Orbital Squad Mesh mark at `size x size` RGBA PNG
 * using 2x2 supersampling (SSAA) for crisp vector-like edges at every resolution.
 */
function renderIconPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));

  // Normalized geometry in [0..1]
  const hexCenter = { x: 0.318, y: 0.50 };
  const hexR = 0.140;
  const hexCorner = 0.020;

  const nodes = [
    { x: 0.692, y: 0.258, r: 0.068, ctrl: { x: 0.515, y: 0.252 }, start: { x: 0.405, y: 0.422 } },
    { x: 0.742, y: 0.500, r: 0.074, ctrl: { x: 0.560, y: 0.500 }, start: { x: 0.435, y: 0.500 } },
    { x: 0.692, y: 0.742, r: 0.068, ctrl: { x: 0.515, y: 0.748 }, start: { x: 0.405, y: 0.578 } },
  ];

  const curves = nodes.map((n) => ({
    node: n,
    pts: sampleBezier(n.start, n.ctrl, { x: n.x, y: n.y }, 30),
  }));

  const orbitalCenter = { x: 0.505, y: 0.50 };
  const orbitalR = 0.335;

  const subOffsets = [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.25, 0.75],
    [0.75, 0.75],
  ];
  const aa = Math.max(0.004, 1.15 / size);

  function shadePixel(nx, ny) {
    const sdf = roundedBoxSDF(nx, ny, 0.5, 0.5, 0.46, 0.46, 0.22);
    if (sdf > aa) return [0, 0, 0, 0];

    const shapeA = 1 - smoothstep(-aa, aa, sdf);

    // Deep obsidian base (#090C12 -> #141B29 subtle top-left sheen)
    const sheen = Math.max(0, 1 - Math.hypot((nx - 0.24) * 1.1, (ny - 0.18) * 1.1) / 0.92);
    const botShadow = smoothstep(0.45, 0.98, ny);
    const rgb = [
      mix(9, 20, sheen * 0.85) - botShadow * 2,
      mix(12, 27, sheen * 0.85) - botShadow * 2,
      mix(18, 41, sheen * 0.85) - botShadow * 3,
    ];

    // Subtle interior telemetry radial ambient auras
    const dHexC = Math.hypot(nx - hexCenter.x, ny - hexCenter.y);
    const auraBlue = Math.exp(-(dHexC * dHexC) / 0.065);
    rgb[0] += 94 * auraBlue * 0.20;
    rgb[1] += 166 * auraBlue * 0.20;
    rgb[2] += 255 * auraBlue * 0.24;

    for (const n of nodes) {
      const dn = Math.hypot(nx - n.x, ny - n.y);
      const auraC = Math.exp(-(dn * dn) / 0.032);
      rgb[0] += 238 * auraC * 0.16;
      rgb[1] += 146 * auraC * 0.14;
      rgb[2] += 84 * auraC * 0.10;
    }

    // Subtle architectural grid dots inside squircle (only visible in larger sizes)
    if (size >= 48) {
      const gx = ((nx + 0.04) % 0.095) - 0.0475;
      const gy = ((ny + 0.04) % 0.095) - 0.0475;
      const gd = Math.hypot(gx, gy);
      const gridMask = Math.max(0, 1 - Math.hypot(nx - 0.5, ny - 0.5) / 0.42);
      if (gd < 0.008) {
        blendRGB(rgb, 148, 179, 224, (1 - smoothstep(0.002, 0.008, gd)) * 0.08 * gridMask);
      }
    }

    // Orbital telemetry ring
    const dOrbit = Math.abs(Math.hypot(nx - orbitalCenter.x, ny - orbitalCenter.y) - orbitalR);
    const orbitW = size <= 32 ? 0.009 : 0.0045;
    if (dOrbit < orbitW + aa) {
      const oa = 1 - smoothstep(orbitW - aa * 0.5, orbitW + aa, dOrbit);
      blendRGB(rgb, 148, 179, 224, oa * 0.20);
    }

    // Secondary inner dotted arc on bottom-left for depth
    const dInner = Math.abs(Math.hypot(nx - orbitalCenter.x, ny - orbitalCenter.y) - 0.22);
    if (dInner < 0.003 + aa && size >= 64) {
      const ia = 1 - smoothstep(0.001, 0.003 + aa, dInner);
      blendRGB(rgb, 94, 166, 255, ia * 0.14);
    }

    // Tapered curved bridge conduits (cobalt -> copper)
    for (const c of curves) {
      let bestDist = Infinity;
      let bestT = 0.5;
      for (let i = 0; i < c.pts.length - 1; i++) {
        const p1 = c.pts[i];
        const p2 = c.pts[i + 1];
        const d = distToSegment(nx, ny, p1.x, p1.y, p2.x, p2.y);
        if (d < bestDist) {
          bestDist = d;
          bestT = (p1.t + p2.t) * 0.5;
        }
      }
      // Subtle glow around trace
      const glowTrace = Math.exp(-(bestDist * bestDist) / 0.00055);
      const gr = mix(94, 238, bestT);
      const gg = mix(166, 146, bestT);
      const gb = mix(255, 84, bestT);
      rgb[0] += gr * glowTrace * 0.16;
      rgb[1] += gg * glowTrace * 0.16;
      rgb[2] += gb * glowTrace * 0.16;

      // Crisp tapered core line
      const halfW = mix(0.022, 0.015, bestT) + (size <= 32 ? 0.006 : 0);
      if (bestDist < halfW + aa) {
        const la = 1 - smoothstep(halfW - aa * 0.6, halfW + aa, bestDist);
        const lr = mix(94, 240, bestT);
        const lg = mix(172, 152, bestT);
        const lb = mix(255, 88, bestT);
        blendRGB(rgb, lr, lg, lb, la * 0.92);
      }

      // Junction highlight dot at midpoint of each bridge
      const midPt = c.pts[Math.floor(c.pts.length * 0.48)];
      const dMid = Math.hypot(nx - midPt.x, ny - midPt.y);
      const dotR = size <= 32 ? 0.020 : 0.014;
      if (dMid < dotR + aa) {
        const da = 1 - smoothstep(dotR - aa * 0.5, dotR + aa, dMid);
        blendRGB(rgb, 238, 246, 255, da * 0.92);
      }
    }

    // Antigravity Lead Hexagon Prism (outer soft rim + faceted fill + inner diamond)
    const dHex = hexSDF(nx, ny, hexCenter.x, hexCenter.y, hexR, hexCorner);
    const hexGlow = dHex > 0 ? Math.exp(-(dHex * dHex) / 0.0018) : 0;
    if (hexGlow > 0.01) {
      rgb[0] += 94 * hexGlow * 0.24;
      rgb[1] += 166 * hexGlow * 0.28;
      rgb[2] += 255 * hexGlow * 0.36;
    }

    // Outer dark halo cutout to cleanly separate hexagon from traces
    const hexCut = hexSDF(nx, ny, hexCenter.x, hexCenter.y, hexR + 0.011, hexCorner + 0.003);
    if (hexCut < aa) {
      const ca = 1 - smoothstep(-aa, aa, hexCut);
      blendRGB(rgb, 10, 14, 22, ca * 0.78);
    }

    if (dHex < aa) {
      const ha = 1 - smoothstep(-aa, aa, dHex);
      // Directional prism facet lighting (top-left bright #A8D5FF -> bottom-right deep #2B78E4)
      const facet = Math.max(0, Math.min(1, ((hexCenter.x - nx) * 2.2 + (hexCenter.y - ny) * 2.8) + 0.52));
      const hr = mix(42, 168, facet);
      const hg = mix(118, 213, facet);
      const hb = mix(228, 255, facet);
      blendRGB(rgb, hr, hg, hb, ha);

    // Subtle upper facet ridge split (clean vertical bisect matching symmetry)
      const upperTri = (ny - hexCenter.y) < (nx - hexCenter.x) * -0.45 && (ny - hexCenter.y) < 0.02;
      if (upperTri) {
        blendRGB(rgb, 212, 236, 255, ha * 0.14);
      }

      // Crisp inner rim highlight
      if (dHex > -0.013) {
        const rimA = (1 - smoothstep(-0.013, -0.002, dHex)) * 0.0 + smoothstep(-0.013, -0.002, dHex);
        blendRGB(rgb, 224, 242, 255, ha * rimA * 0.48);
      }
    }

    // Crisp inner diamond core inside Antigravity hexagon
    const dCore = diamondSDF(nx, ny, hexCenter.x, hexCenter.y, 0.046);
    if (dCore < aa) {
      const coreA = 1 - smoothstep(-aa, aa, dCore);
      blendRGB(rgb, 236, 246, 255, coreA * 0.96);
    }

    // Three Claude Squad Satellite Nodes (copper/amber with dark separation halo + crisp outer ring)
    for (const n of nodes) {
      const dn = Math.hypot(nx - n.x, ny - n.y);
      const cutR = n.r + 0.009;
      if (dn < cutR + aa) {
        const ca = 1 - smoothstep(cutR - aa, cutR + aa, dn);
        blendRGB(rgb, 10, 14, 22, ca * 0.78);
      }
      // Subtle copper ring outside node
      const ringR = n.r + 0.019;
      const dRing = Math.abs(dn - ringR);
      if (dRing < 0.0032 + aa && size >= 48) {
        const ra = 1 - smoothstep(0.001, 0.0032 + aa, dRing);
        blendRGB(rgb, 240, 147, 86, ra * 0.52);
      }
      // Solid node sphere with warm specular highlight
      if (dn < n.r + aa) {
        const na = 1 - smoothstep(n.r - aa, n.r + aa, dn);
        const spec = Math.max(
          0,
          1 - Math.hypot(nx - (n.x - n.r * 0.30), ny - (n.y - n.r * 0.32)) / (n.r * 1.35)
        );
        const nr = mix(226, 255, spec * 0.72);
        const ng = mix(122, 214, spec * 0.72);
        const nb = mix(64, 172, spec * 0.72);
        blendRGB(rgb, nr, ng, nb, na);

        // Bright center pin
        const pinR = n.r * 0.30;
        if (dn < pinR + aa) {
          const pa = 1 - smoothstep(pinR - aa * 0.6, pinR + aa, dn);
          blendRGB(rgb, 255, 243, 232, pa * 0.88);
        }
      }
    }

    // Precision double bevel rim on squircle
    const rimOuter = Math.abs(sdf + 0.008);
    if (rimOuter < 0.008 + aa) {
      const ra = 1 - smoothstep(0.002, 0.008 + aa, rimOuter);
      const topSpec = Math.max(0, 1 - ny * 1.35);
      blendRGB(rgb, mix(43, 128, topSpec * 0.65), mix(53, 162, topSpec * 0.65), mix(72, 216, topSpec * 0.65), ra * 0.92);
    }

    const rimInner = Math.abs(sdf + 0.028);
    if (rimInner < 0.004 + aa && size >= 64) {
      const ira = 1 - smoothstep(0.001, 0.004 + aa, rimInner);
      blendRGB(rgb, 255, 255, 255, ira * 0.06);
    }

    return [rgb[0], rgb[1], rgb[2], shapeA];
  }

  for (let y = 0; y < size; y++) {
    const rowOff = y * (size * 4 + 1);
    raw[rowOff] = 0; // filter: None

    for (let x = 0; x < size; x++) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;

      for (const [ox, oy] of subOffsets) {
        const s = shadePixel((x + ox) / size, (y + oy) / size);
        rAcc += s[0] * s[3];
        gAcc += s[1] * s[3];
        bAcc += s[2] * s[3];
        aAcc += s[3];
      }

      const off = rowOff + 1 + x * 4;
      if (aAcc <= 0.0001) {
        raw[off] = 0;
        raw[off + 1] = 0;
        raw[off + 2] = 0;
        raw[off + 3] = 0;
      } else {
        raw[off] = clamp(rAcc / aAcc);
        raw[off + 1] = clamp(gAcc / aAcc);
        raw[off + 2] = clamp(bAcc / aAcc);
        raw[off + 3] = clamp((aAcc / subOffsets.length) * 255);
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, makeChunk('IHDR', ihdr), makeChunk('IDAT', idat), makeChunk('IEND', Buffer.alloc(0))]);
}

function buildIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);

  const dirEntries = [];
  let offset = 6 + frames.length * 16;

  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size;
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(frame.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += frame.png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...frames.map((f) => f.png)]);
}

const png512 = renderIconPng(512);
const png256 = renderIconPng(256);
const png64 = renderIconPng(64);
const png48 = renderIconPng(48);
const png32 = renderIconPng(32);
const png16 = renderIconPng(16);

fs.writeFileSync(path.join(docsAssetsDir, 'meshdev-icon.png'), png512);
fs.writeFileSync(path.join(buildDir, 'icon.png'), png256);
fs.writeFileSync(
  path.join(buildDir, 'icon.ico'),
  buildIco([
    { size: 256, png: png256 },
    { size: 64, png: png64 },
    { size: 48, png: png48 },
    { size: 32, png: png32 },
    { size: 16, png: png16 },
  ])
);

console.log(
  'Generated MeshDev Orbital Squad Mesh icons:',
  path.join(buildDir, 'icon.png'),
  path.join(buildDir, 'icon.ico'),
  path.join(docsAssetsDir, 'meshdev-icon.png')
);
