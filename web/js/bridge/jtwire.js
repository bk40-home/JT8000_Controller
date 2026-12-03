// =============================================================================
// jtwire.js — the JT-8000's MIDI wire in the browser (GitHub Pages, H-1).
//
// What the plugin's C++ does for the panel, as plain functions (no state):
//   NRPN out    one parameter = 6 CCs (NrpnLink.h): CC99 addr>>7, CC98 addr&127,
//               CC6 v14>>7, CC38 v14&127, CC101 127, CC100 127. addr = ParamID,
//               bit 13 (0x2000) = layer B. v14 = v7*129 (7-bit params) or the
//               full 14 bits (integer params with more than 128 values).
//   NRPN in     the Teensy's broadcasts, the same clusters (NrpnDecoder)
//   SysEx       JtXfer.h (Roland JP-8080 DT1 / RQ1, device 10h): identity,
//               names (RQ1 03 00 00 00 size 00 40 00 14), what plays as a JTF1
//               (RQ1 01 00 71 00 -> DT1 01 00 71 kk, 7-bit packed), STORE (7F)
//   JTF1        Performance.h: header 40 (name 6..21, mode 23, split 24, ch A 25,
//               ch B 26, balance 27, voice split 28, lenA 32, lenB 36), layer A's
//               JTP1, layer B's JTP1, CRC-32. JTP1 (Patch.h): header 28 (count 6,
//               name 8..23), {u16 ParamID, f32 value} x count, CRC-32.
// The LIBRARY page's adapter (library/adapter-jt8000.js) carries its own copy
// of the SysEx helpers: it is a plain script, this is an ES module.
// =============================================================================

export const LAYER_BIT = 0x2000;
const ROLAND = 0x41, DEV = 0x10, MODEL = [0x00, 0x06], RQ1 = 0x11, DT1 = 0x12;

// ---- NRPN -------------------------------------------------------------------
/** One parameter as its 6-CC cluster (18 bytes) on `channel` (1..16). */
export function nrpn(paramId, v14, layer, channel = 1) {
  const st = 0xB0 | ((channel - 1) & 0x0F), addr = (paramId & 0x1FFF) | (layer ? LAYER_BIT : 0);
  return [st, 99, (addr >> 7) & 0x7F, st, 98, addr & 0x7F, st, 6, (v14 >> 7) & 0x7F,
          st, 38, v14 & 0x7F, st, 101, 127, st, 100, 127];
}

/** Turns the Teensy's NRPN clusters back into {id, layer, norm}. CC6 gives the
 *  coarse value at once (v7 / 127); CC38 refines it to v14 / 16383. */
export class NrpnDecoder {
  constructor() { this._addr = -1; this._msb = 0; this._hi = 0; this._lo = 0; }
  /** Feed one Control Change: returns {id, layer, norm} when a value lands, else null. */
  cc(num, val) {
    switch (num) {
      case 99: this._hi = val; return null;
      case 98: this._lo = val; this._addr = (this._hi << 7) | val;
               if (this._addr === 0x3FFF) this._addr = -1; return null;      // NRPN null
      case 101: case 100: this._addr = -1; return null;                       // RPN: deselect
      case 6:
        if (this._addr < 0) return null;
        this._msb = val;
        return this._out(val / 127);
      case 38:
        if (this._addr < 0) return null;
        return this._out(((this._msb << 7) | val) / 16383);
      default: return null;
    }
  }
  _out(norm) { return { id: this._addr & 0x1FFF, layer: this._addr & LAYER_BIT ? 1 : 0, norm }; }
}

// ---- SysEx (JtXfer.h) -------------------------------------------------------
const rsum = (a) => { let s = 0; for (const x of a) s += x; return (128 - (s % 128)) % 128; };
export const dt1 = (addr, data) =>
  [0xF0, ROLAND, DEV, ...MODEL, DT1, ...addr, ...data, rsum([...addr, ...data]), 0xF7];
export const rq1 = (addr, size) =>
  [0xF0, ROLAND, DEV, ...MODEL, RQ1, ...addr, ...size, rsum([...addr, ...size]), 0xF7];
export const IDENTITY_REQUEST = [0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7];

/** The identity reply: {version} for a JT-8000, else null. */
export function identity(m) {
  return m.length >= 15 && m[0] === 0xF0 && m[1] === 0x7E && m[3] === 0x06 && m[4] === 0x02 &&
    m[5] === 0x7D && String.fromCharCode(m[6], m[7], m[8], m[9]) === "JT80"
    ? { version: `${m[10]}.${m[11]}.${m[12]}` } : null;
}

/** A DT1 from the Teensy: {addr, data} (checksum good), else null. */
export function parseDt1(m) {
  if (m.length < 12 || m[0] !== 0xF0 || m[1] !== ROLAND || m[3] !== MODEL[0] || m[4] !== MODEL[1] || m[5] !== DT1) return null;
  const body = m.subarray(6, m.length - 2);
  if (rsum(body) !== m[m.length - 2]) return null;
  return { addr: body.subarray(0, 4), data: body.subarray(4) };
}

/** JtXfer::unpack7: per group, a byte of high bits then up to 7 low-7 bytes. */
export function unpack7(d) {
  const out = [];
  for (let i = 0; i < d.length;) {
    const hi = d[i++], k = Math.min(7, d.length - i);
    for (let j = 0; j < k; j++) out.push(d[i++] | ((hi >> j) & 1 ? 0x80 : 0));
  }
  return out;
}

// ---- JTF1 -------------------------------------------------------------------
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
const ascii = (b, o, n) => { let s = ""; for (let i = 0; i < n && b[o + i]; i++) s += String.fromCharCode(b[o + i]); return s.replace(/[^\x20-\x7e]/g, "?").trimEnd(); };

/** Total length of a JTF1 once its first chunk (the header) is in. */
export const imageLength = (head) => 40 + u32(head, 32) + u32(head, 36) + 4;

/** A JTF1 image -> {name, setup, layers: [Map(ParamID -> engineering value) x2]}, or null if it does not check. */
export function parseImage(img) {
  if (img.length < 48 || ascii(img, 0, 4) !== "JTF1") return null;
  const la = u32(img, 32), lb = u32(img, 36), end = 40 + la + lb;
  if (end + 4 !== img.length || crc32(img.subarray(0, end)) !== u32(img, end)) return null;
  const layers = [];
  for (const [at, len] of [[40, la], [40 + la, lb]]) {
    const p = img.subarray(at, at + len), n = u16(p, 6);
    if (ascii(p, 0, 4) !== "JTP1" || p.length !== 28 + 6 * n + 4) return null;
    const dv = new DataView(p.buffer, p.byteOffset, p.byteLength), m = new Map();
    for (let i = 0, o = 28; i < n; i++, o += 6) m.set(u16(p, o), dv.getFloat32(o + 2, true));
    layers.push(m);
  }
  return {
    name: ascii(img, 6, 16),
    setup: { mode: img[23], split: img[24], chA: img[25], chB: img[26], balance: img[27], voiceSplit: img[28] },
    layers,
  };
}
