/**
 * Zero-dependency ISO/IEC 18004 Byte-mode QR Code matrix + SVG path renderer (Versions 1..10, ECC-L).
 * Generates scannable crisp SVG QR codes entirely client-side without external npm dependencies.
 */

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function computeRsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = buildRsGenerator(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i += 1) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

interface QrVersionSpec {
  version: number;
  totalCodewords: number;
  ecPerBlock: number;
  blocksGroup1: [count: number, dataCw: number];
  blocksGroup2?: [count: number, dataCw: number];
  alignments: number[];
}

// Level L specs for Versions 1..10 (up to 271 UTF-8 bytes)
const QR_SPECS_L: QrVersionSpec[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 7, blocksGroup1: [1, 19], alignments: [] },
  { version: 2, totalCodewords: 44, ecPerBlock: 10, blocksGroup1: [1, 34], alignments: [6, 18] },
  { version: 3, totalCodewords: 70, ecPerBlock: 15, blocksGroup1: [1, 55], alignments: [6, 22] },
  { version: 4, totalCodewords: 100, ecPerBlock: 20, blocksGroup1: [1, 80], alignments: [6, 26] },
  { version: 5, totalCodewords: 134, ecPerBlock: 26, blocksGroup1: [1, 108], alignments: [6, 30] },
  { version: 6, totalCodewords: 172, ecPerBlock: 18, blocksGroup1: [2, 68], alignments: [6, 34] },
  { version: 7, totalCodewords: 196, ecPerBlock: 20, blocksGroup1: [2, 78], alignments: [6, 22, 38] },
  { version: 8, totalCodewords: 242, ecPerBlock: 24, blocksGroup1: [2, 97], alignments: [6, 24, 42] },
  { version: 9, totalCodewords: 292, ecPerBlock: 30, blocksGroup1: [2, 116], alignments: [6, 26, 46] },
  {
    version: 10,
    totalCodewords: 346,
    ecPerBlock: 18,
    blocksGroup1: [2, 68],
    blocksGroup2: [2, 69],
    alignments: [6, 28, 50],
  },
];

// Remainder bits after interleaving codewords for versions 1..10
const REMAINDER_BITS: Record<number, number> = {
  1: 0,
  2: 7,
  3: 7,
  4: 7,
  5: 7,
  6: 7,
  7: 0,
  8: 0,
  9: 0,
  10: 0,
};

// Precomputed 15-bit BCH format info for ECC Level L (01) and Mask 0..7, XORed with 0x5412
const FORMAT_INFO_L = [
  0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976,
];

// 18-bit version info for Versions 7..10
const VERSION_INFO: Record<number, number> = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

function selectSpecForLength(byteLen: number): QrVersionSpec {
  for (const spec of QR_SPECS_L) {
    const countBits = spec.version >= 10 ? 16 : 8;
    const totalDataCw =
      spec.blocksGroup1[0] * spec.blocksGroup1[1] +
      (spec.blocksGroup2 ? spec.blocksGroup2[0] * spec.blocksGroup2[1] : 0);
    const neededBits = 4 + countBits + byteLen * 8;
    if (neededBits <= totalDataCw * 8) {
      return spec;
    }
  }
  throw new Error('URL exceeds Version 10 QR capacity.');
}

function encodeCodewords(bytes: Uint8Array, spec: QrVersionSpec): number[] {
  const totalDataCw =
    spec.blocksGroup1[0] * spec.blocksGroup1[1] +
    (spec.blocksGroup2 ? spec.blocksGroup2[0] * spec.blocksGroup2[1] : 0);
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Mode: Byte = 0100
  pushBits(0b0100, 4);
  pushBits(bytes.length, spec.version >= 10 ? 16 : 8);
  for (const b of bytes) {
    pushBits(b, 8);
  }

  // Terminator up to 4 zeros
  const capBits = totalDataCw * 8;
  const termLen = Math.min(4, capBits - bits.length);
  pushBits(0, termLen);

  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const dataCw: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) {
      byte = (byte << 1) | bits[i + j];
    }
    dataCw.push(byte);
  }

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (dataCw.length < totalDataCw) {
    dataCw.push(padBytes[padIdx % 2]);
    padIdx += 1;
  }

  // Split into blocks + compute RS EC per block
  const blocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < spec.blocksGroup1[0]; i += 1) {
    const len = spec.blocksGroup1[1];
    const block = new Uint8Array(dataCw.slice(offset, offset + len));
    offset += len;
    blocks.push(block);
    ecBlocks.push(computeRsRemainder(block, spec.ecPerBlock));
  }
  if (spec.blocksGroup2) {
    for (let i = 0; i < spec.blocksGroup2[0]; i += 1) {
      const len = spec.blocksGroup2[1];
      const block = new Uint8Array(dataCw.slice(offset, offset + len));
      offset += len;
      blocks.push(block);
      ecBlocks.push(computeRsRemainder(block, spec.ecPerBlock));
    }
  }

  // Interleave data codewords, then EC codewords
  const outBits: number[] = [];
  const appendByte = (v: number) => {
    for (let b = 7; b >= 0; b -= 1) {
      outBits.push((v >>> b) & 1);
    }
  };

  const maxDataLen = Math.max(...blocks.map((b) => b.length));
  for (let col = 0; col < maxDataLen; col += 1) {
    for (const blk of blocks) {
      if (col < blk.length) appendByte(blk[col]);
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col += 1) {
    for (const ec of ecBlocks) {
      appendByte(ec[col]);
    }
  }
  const rem = REMAINDER_BITS[spec.version] || 0;
  for (let i = 0; i < rem; i += 1) {
    outBits.push(0);
  }
  return outBits;
}

function createBaseMatrix(spec: QrVersionSpec): {
  size: number;
  modules: Uint8Array;
  isFunction: Uint8Array;
} {
  const size = spec.version * 4 + 17;
  const modules = new Uint8Array(size * size);
  const isFunction = new Uint8Array(size * size);

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r * size + c] = dark ? 1 : 0;
    isFunction[r * size + c] = 1;
  };

  const drawFinder = (topR: number, leftC: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = topR + dr;
        const c = leftC + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const inBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(r, c, inOuter && (inBorder || inInner));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  const pos = spec.alignments;
  for (const rCenter of pos) {
    for (const cCenter of pos) {
      const overlapsTopLeft = rCenter <= 8 && cCenter <= 8;
      const overlapsTopRight = rCenter <= 8 && cCenter >= size - 8;
      const overlapsBottomLeft = rCenter >= size - 8 && cCenter <= 8;
      if (overlapsTopLeft || overlapsTopRight || overlapsBottomLeft) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFn(rCenter + dr, cCenter + dc, dark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Dark module
  setFn(size - 8, 8, true);

  // Reserve format info bits
  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      isFunction[8 * size + i] = 1;
      isFunction[i * size + 8] = 1;
    }
  }
  for (let i = size - 8; i < size; i += 1) {
    isFunction[8 * size + i] = 1;
    isFunction[i * size + 8] = 1;
  }

  // Version info (v >= 7)
  if (spec.version >= 7 && VERSION_INFO[spec.version]) {
    const bits = VERSION_INFO[spec.version];
    for (let i = 0; i < 18; i += 1) {
      const bit = ((bits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = i % 3;
      setFn(size - 11 + b, a, bit);
      setFn(a, size - 11 + b, bit);
    }
  }

  return { size, modules, isFunction };
}

function drawFormatInfo(size: number, modules: Uint8Array, maskIndex: number): void {
  const data = FORMAT_INFO_L[maskIndex];
  // First copy around top-left finder: bit 14 -> 0
  for (let i = 0; i <= 5; i += 1) {
    modules[8 * size + i] = (data >>> (14 - i)) & 1;
  }
  modules[8 * size + 7] = (data >>> 8) & 1;
  modules[8 * size + 8] = (data >>> 7) & 1;
  modules[7 * size + 8] = (data >>> 6) & 1;
  for (let r = 5; r >= 0; r -= 1) {
    modules[r * size + 8] = (data >>> r) & 1;
  }

  // Second copy around bottom-left & top-right finders
  for (let k = 0; k < 7; k += 1) {
    modules[(size - 1 - k) * size + 8] = (data >>> (14 - k)) & 1;
  }
  for (let k = 0; k < 8; k += 1) {
    modules[8 * size + (size - 8 + k)] = (data >>> (7 - k)) & 1;
  }
}

function maskBit(maskIdx: number, r: number, c: number): boolean {
  switch (maskIdx) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function computePenalty(size: number, modules: Uint8Array): number {
  let score = 0;

  // Rule 1: 5+ consecutive same color in rows and cols
  for (let r = 0; r < size; r += 1) {
    let runColor = modules[r * size];
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      const val = modules[r * size + c];
      if (val === runColor) {
        runLen += 1;
        if (runLen === 5) score += 3;
        else if (runLen > 5) score += 1;
      } else {
        runColor = val;
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = modules[c];
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      const val = modules[r * size + c];
      if (val === runColor) {
        runLen += 1;
        if (runLen === 5) score += 3;
        else if (runLen > 5) score += 1;
      } else {
        runColor = val;
        runLen = 1;
      }
    }
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r * size + c];
      if (
        v === modules[r * size + c + 1] &&
        v === modules[(r + 1) * size + c] &&
        v === modules[(r + 1) * size + c + 1]
      ) {
        score += 3;
      }
    }
  }

  // Rule 4: balance dark ratio
  let darkCount = 0;
  for (let i = 0; i < modules.length; i += 1) {
    darkCount += modules[i];
  }
  const pct = (darkCount * 100) / (size * size);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;

  return score;
}

export function generateQrMatrix(text: string): { size: number; modules: Uint8Array } {
  const bytes = new TextEncoder().encode(text);
  const spec = selectSpecForLength(bytes.length);
  const bits = encodeCodewords(bytes, spec);
  const base = createBaseMatrix(spec);
  const size = base.size;

  // Place data bits in zig-zag upward/downward right-to-left skipping col 6
  const unmasked = new Uint8Array(base.modules);
  let bitIdx = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    const colPairRight = right === 6 ? 5 : right;
    const upward = ((size - 1 - colPairRight) >> 1) % 2 === 0;
    for (let vert = 0; vert < size; vert += 1) {
      const r = upward ? size - 1 - vert : vert;
      for (const c of [colPairRight, colPairRight - 1]) {
        if (base.isFunction[r * size + c] === 0 && bitIdx < bits.length) {
          unmasked[r * size + c] = bits[bitIdx];
          bitIdx += 1;
        }
      }
    }
    if (right === 6) right = 5;
  }

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestModules = unmasked;

  for (let m = 0; m < 8; m += 1) {
    const candidate = new Uint8Array(unmasked);
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (base.isFunction[r * size + c] === 0 && maskBit(m, r, c)) {
          candidate[r * size + c] ^= 1;
        }
      }
    }
    drawFormatInfo(size, candidate, m);
    const score = computePenalty(size, candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = m;
      bestModules = candidate;
    }
  }

  drawFormatInfo(size, bestModules, bestMask);
  return { size, modules: bestModules };
}

export function buildQrSvgPath(value: string, quietZone = 2): {
  viewBoxSize: number;
  pathData: string;
} {
  const { size, modules } = generateQrMatrix(value);
  const segments: string[] = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r * size + c] === 1) {
        segments.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }
  return {
    viewBoxSize: size + quietZone * 2,
    pathData: segments.join(''),
  };
}
