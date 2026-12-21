/**
 * Minimal offline zero-dependency QR Code SVG generator (Byte mode, ECC Level L, Versions 1..10).
 * Supports Magic Invite codes (MESH1:...) up to 271 UTF-8 bytes.
 */

// GF(256) exp/log tables with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
let val = 1;
for (let i = 0; i < 255; i++) {
  GF_EXP[i] = val;
  GF_LOG[val] = i;
  val = (val << 1) ^ (val & 0x80 ? 0x11d : 0);
}
for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

interface VersionInfo {
  v: number;
  dataCodewords: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  align: number[];
}

// ECC Level L capacity table for Versions 1..10
const VERSIONS: VersionInfo[] = [
  { v: 1, dataCodewords: 19, ecPerBlock: 7, g1Blocks: 1, g1Data: 19, g2Blocks: 0, g2Data: 0, align: [] },
  { v: 2, dataCodewords: 34, ecPerBlock: 10, g1Blocks: 1, g1Data: 34, g2Blocks: 0, g2Data: 0, align: [6, 18] },
  { v: 3, dataCodewords: 55, ecPerBlock: 15, g1Blocks: 1, g1Data: 55, g2Blocks: 0, g2Data: 0, align: [6, 22] },
  { v: 4, dataCodewords: 80, ecPerBlock: 20, g1Blocks: 1, g1Data: 80, g2Blocks: 0, g2Data: 0, align: [6, 26] },
  { v: 5, dataCodewords: 108, ecPerBlock: 26, g1Blocks: 1, g1Data: 108, g2Blocks: 0, g2Data: 0, align: [6, 30] },
  { v: 6, dataCodewords: 136, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 0, g2Data: 0, align: [6, 34] },
  { v: 7, dataCodewords: 156, ecPerBlock: 20, g1Blocks: 2, g1Data: 78, g2Blocks: 0, g2Data: 0, align: [6, 22, 38] },
  { v: 8, dataCodewords: 194, ecPerBlock: 24, g1Blocks: 2, g1Data: 97, g2Blocks: 0, g2Data: 0, align: [6, 24, 42] },
  { v: 9, dataCodewords: 232, ecPerBlock: 30, g1Blocks: 2, g1Data: 116, g2Blocks: 0, g2Data: 0, align: [6, 26, 46] },
  { v: 10, dataCodewords: 274, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 2, g2Data: 69, align: [6, 28, 50] },
];

// Precomputed BCH(15,5) format strings for ECC L (01) with masks 0..7
const FORMAT_L_MASKS = [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976];
// BCH(18,6) version strings for Versions 7..10
const VERSION_BITS: Record<number, number> = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

function encodeCodewords(bytes: Uint8Array, ver: VersionInfo): Uint8Array {
  const bits: number[] = [];
  const pushBits = (v: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((v >>> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, ver.v <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = ver.dataCodewords * 8;
  const term = Math.min(4, maxBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(ver.dataCodewords);
  const byteLen = bits.length / 8;
  for (let i = 0; i < byteLen; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    data[i] = b;
  }
  const padBytes = [0xec, 0x11];
  for (let i = byteLen; i < ver.dataCodewords; i++) {
    data[i] = padBytes[(i - byteLen) % 2];
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < ver.g1Blocks; i++) {
    const blk = data.slice(offset, offset + ver.g1Data);
    offset += ver.g1Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEc(blk, ver.ecPerBlock));
  }
  for (let i = 0; i < ver.g2Blocks; i++) {
    const blk = data.slice(offset, offset + ver.g2Data);
    offset += ver.g2Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEc(blk, ver.ecPerBlock));
  }

  const total: number[] = [];
  const maxData = Math.max(ver.g1Data, ver.g2Data);
  for (let i = 0; i < maxData; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) total.push(blk[i]);
    }
  }
  for (let i = 0; i < ver.ecPerBlock; i++) {
    for (const ec of ecBlocks) total.push(ec[i]);
  }
  return new Uint8Array(total);
}

export function generateQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const ver = VERSIONS.find((v) => {
    const headerBytes = v.v <= 9 ? 2 : 3;
    return bytes.length + headerBytes <= v.dataCodewords;
  });
  if (!ver) {
    throw new Error(`QR payload too long (${bytes.length} bytes; max 271)`);
  }

  const size = ver.v * 4 + 17;
  const mod: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const setFixed = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    mod[r][c] = dark;
    reserved[r][c] = true;
  };

  // Finder patterns + separators
  const drawFinder = (tr: number, tc: number) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const onBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const inInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setFixed(tr + r, tc + c, inOuter && (onBorder || inInner));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  for (const ar of ver.align) {
    for (const ac of ver.align) {
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) {
        continue;
      }
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
          setFixed(ar + r, ac + c, dark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }

  // Dark module
  setFixed(4 * ver.v + 9, 8, true);

  // Reserve format info spots
  for (let i = 0; i < 9; i++) {
    if (!reserved[8][i]) reserved[8][i] = true;
    if (!reserved[i][8]) reserved[i][8] = true;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = true;
    reserved[size - 1 - i][8] = true;
  }

  // Version info for >= 7
  if (ver.v >= 7 && VERSION_BITS[ver.v]) {
    const vb = VERSION_BITS[ver.v];
    for (let i = 0; i < 18; i++) {
      const dark = Boolean((vb >>> i) & 1);
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFixed(a, b, dark);
      setFixed(b, a, dark);
    }
  }

  // Place data bits in zig-zag columns
  const codewords = encodeCodewords(bytes, ver);
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = right - dc;
        if (reserved[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = Boolean((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1);
          bitIdx++;
        }
        // Apply mask 0: (r + c) % 2 === 0
        if ((r + c) % 2 === 0) dark = !dark;
        mod[r][c] = dark;
      }
    }
    upward = !upward;
  }

  // Write format info for ECC L, mask 0
  const fmt = FORMAT_L_MASKS[0];
  for (let i = 0; i < 15; i++) {
    const dark = Boolean((fmt >>> i) & 1);
    if (i < 6) mod[i][8] = dark;
    else if (i < 8) mod[i + 1][8] = dark;
    else mod[size - 15 + i][8] = dark;

    if (i < 8) mod[8][size - 1 - i] = dark;
    else if (i < 9) mod[8][7] = dark;
    else mod[8][14 - i] = dark;
  }

  return mod;
}

export function generateQrSvg(text: string, cellSize = 4, quietZone = 3): string {
  const matrix = generateQrMatrix(text);
  const n = matrix.length;
  const dim = (n + quietZone * 2) * cellSize;
  const rects: string[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        rects.push(
          `<rect x="${(c + quietZone) * cellSize}" y="${(r + quietZone) * cellSize}" width="${cellSize}" height="${cellSize}" />`
        );
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" shape-rendering="crispEdges"><rect width="${dim}" height="${dim}" fill="#ffffff"/><g fill="#0e1013">${rects.join('')}</g></svg>`;
}
