/* SPDX-License-Identifier: MIT
 * (c) 2026 Kris Bishop.
 * A pretend Teensy running the JT-8000, for the LIBRARY page's Sandbox and the tests. It answers as
 * Jteensy8000 src/core/JtXfer.cpp does, for what the page uses:
 *   F0 7E .. 06 01 F7        the identity reply: 7D 'J' 'T' '8' '0' 0 0 0 00
 *   RQ1 03 pp 71 00          slot pp's JTF1 as DT1 03 pp 71 kk (64 bytes a chunk, 7-bit packed)
 *   RQ1 01 00 71 00          what plays, the same way
 *   DT1 03 pp 71 kk          into slot pp: taken when every chunk is in and the image is valid (a new image starts
 *                            with chunk 0); DT1 01 00 71 kk: what plays becomes it
 * It starts with the factory bank the plugin built (FK.jt.factoryCache) or, in a plain browser, 64 INIT-like
 * performances made here. Nothing is kept after the page closes. */
(function (G) {
  "use strict";
  const FK = G.FK, J = FK.jt;
  const CHUNK = 64;
  /* a valid empty performance (no entries) called name: the browser-only stand-in for the factory */
  function blank(name) {
    const jtp = new Uint8Array(28 + 4);
    jtp.set([74, 84, 80, 49], 0);                        /* "JTP1", schema 0, no entries */
    for (let i = 0; i < 16 && i < name.length; i++) jtp[8 + i] = name.charCodeAt(i);
    const c = J.crc32(jtp.subarray(0, 28)); jtp.set([c & 255, (c >>> 8) & 255, (c >>> 16) & 255, c >>> 24], 28);
    const head = new Uint8Array(40);
    head.set([74, 84, 70, 49], 0);                       /* "JTF1" */
    for (let i = 0; i < 16 && i < name.length; i++) head[6 + i] = name.charCodeAt(i);
    head[24] = 60; head[25] = 1; head[26] = 2; head[27] = 64; head[28] = 3;
    return {img: J.perf(head, jtp, jtp)};
  }
  FK.mockDevice = function () {
    const listeners = new Set();
    const fac = J.factoryCache;
    const slots = [];
    for (let s = 0; s < 64; s++) slots.push(fac && fac[s] ? fac[s] : blank(s === 63 ? "INIT" : "MOCK " + String(s + 1).padStart(2, "0")));
    let temp = slots[0];
    const gather = {slot: -1, buf: new Uint8Array(4200), seen: new Set()};
    const emit = bytes => setTimeout(() => listeners.forEach(f => f(Uint8Array.from(bytes))), 1);
    function dump(a3, a2, p) {
      for (let c = 0; c * CHUNK < p.img.length; c++)
        emit(J.dt1([a3, a2, 0x71, c], J.pack7(p.img.subarray(c * CHUNK, (c + 1) * CHUNK))));
    }
    function take(key, chunk, d) {
      if (gather.slot !== key || chunk === 0) { gather.slot = key; gather.seen = new Set(); }
      const raw = J.unpack7(d);
      gather.buf.set(raw, chunk * CHUNK); gather.seen.add(chunk);
      if (!gather.seen.has(0)) return;
      const b = gather.buf, total = 40 + (b[32] | b[33] << 8 | b[34] << 16 | b[35] << 24) + (b[36] | b[37] << 8 | b[38] << 16 | b[39] << 24) + 4;
      if (total > b.length) { gather.slot = -1; return; }
      for (let c = 0; c < Math.ceil(total / CHUNK); c++) if (!gather.seen.has(c)) return;
      const img = b.slice(0, total);
      gather.slot = -1;
      if (!J.valid(img)) return;                         /* (the Teensy refuses it: the read-back shows the old one) */
      if (key === 0x100) temp = {img}; else slots[key] = {img};
      dev.log.push(key === 0x100 ? "temp" : "slot " + (key + 1));
    }
    const dev = {
      slots, log: [],
      get temp() { return temp; },
      send(bytes) {
        const m = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
        if (m[0] === 0xF0 && m[1] === 0x7E && m[3] === 0x06 && m[4] === 0x01) {
          emit([0xF0, 0x7E, 0x10, 0x06, 0x02, 0x7D, 0x4A, 0x54, 0x38, 0x30, 0, 0, 0, 0x00, 0xF7]);
          return;
        }
        if (m.length < 12 || m[1] !== 0x41 || m[4] !== 0x06) return;
        const body = m.subarray(6, m.length - 2);
        let s = 0; for (const x of body) s += x;
        if ((128 - (s % 128)) % 128 !== m[m.length - 2]) return;        /* a bad checksum: ignored */
        const a = body.subarray(0, 4), d = body.subarray(4);
        if (m[5] === 0x11 && a[2] === 0x71) {                          /* RQ1 .. 71 00 */
          if (a[0] === 0x03 && a[1] < 64) dump(0x03, a[1], slots[a[1]]);
          else if (a[0] === 0x01 && a[1] === 0x00) dump(0x01, 0x00, temp);
          return;
        }
        if (m[5] === 0x12 && a[2] === 0x71) {                          /* DT1 .. 71 kk */
          if (a[0] === 0x03 && a[1] < 64) take(a[1], a[3], d);
          else if (a[0] === 0x01 && a[1] === 0x00) take(0x100, a[3], d);
        }
      },
      listen(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      close() { listeners.clear(); },
    };
    return dev;
  };
})(window);
