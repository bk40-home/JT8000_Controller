/* SPDX-License-Identifier: MIT
 * (c) 2026 Kris Bishop.
 * JT-8000's adapter for fm1-kit's library page (fm1-kit library/adapters/README.md). Library Phase L1 (Kris 2 Dec
 * 2026, juce-ui/library-ui-proposal-2026-12-02.md v3: U1a, U3a, U4a, U5a, U6). The page runs inside the plugin's
 * WebView (web/library.html); its PANEL button goes back to the synth panel.
 *
 *   a patch     one PERFORMANCE: {img} = its JTF1 image, byte for byte as the Teensy keeps it (Jteensy8000
 *               src/core/Performance.h): header 40 (name 6..21, mode 23, split 24, channels 25/26), layer A's JTP1,
 *               layer B's JTP1, CRC-32. A JTP1 (Patch.h): header 28 (count 6, name 8..23), {u16 id, f32 value} x N,
 *               CRC-32. Nothing is re-encoded here: part moves splice images and redo the CRCs
 *   parts       A and B (A.layers). fx.* and seq.* are PatchShared: one copy, saved in BOTH images, and on load the
 *               last layer (B) wins (Performance.h LOAD ORDER). So a performance's effects = its B image's shared
 *               entries, and every image this page builds carries the same shared values in A and B:
 *                 U3a: a part moved in keeps the TARGET's effects; Shift brings the source's (take's {fx})
 *   the wire    the plugin's link to the Teensy (A.connect: no Web MIDI; the plugin holds the port), JtXfer.h:
 *                 identify   F0 7E 7F 06 01 F7 -> F0 7E 10 06 02 7D 'J' 'T' '8' '0' v1 v2 v3 00 F7
 *                 read       RQ1 03 pp 71 00 -> the slot's JTF1 as DT1 03 pp 71 kk, 64 bytes a chunk, 7-bit packed
 *                 write      the same DT1s to the Teensy (taken when all are in and the CRC is good), read back
 *                 audition   the same to 01 00 71 kk: what plays becomes it, nothing stored
 *               No clear: a slot always holds a performance (an unstored one is its factory program)
 *   files       .jtf: one performance (its JTF1). .syx / .mid of JP-8000 / JP-8080: parsed here (FK.mvb, M-vance's
 *               bank model), converted by the plugin with the engine's own JpMap (U6: no JP<->JT mapping in JS)
 *   factory     the JT-8000 factory bank, built by the plugin exactly as the Teensy builds an unstored slot
 *   a browser   (GitHub Pages) no plugin: Web MIDI straight to the Teensy (fm1-kit's Connect, H-0); the factory bank
 *               and JP files from the engine core as WebAssembly, web/wasm/jtcore.wasm (H-2: tools/build_wasm.py, the
 *               same conversion as the plugin's JtLibraryHost)
 * Needs FK_DATA = {shared: [ParamIDs], pv: {key: {id, min, max, curve, options}}} (tools/gen_library_page.py). */
(function (G) {
  "use strict";
  const FK = G.FK, D = G.FK_DATA || {}, B = FK.mvb;
  const NAME = 16, NSLOTS = 64, CHUNK = 64;
  const H = 40, HP = 28;                     /* JTF1 header, JTP1 header */
  const MODES = ["SINGLE", "LAYER", "SPLIT"];
  const PACE_MS = 12;                        /* between two DT1s to the Teensy (USB: its loop takes them one a pass) */
  const FIRST_MS = 3000, QUIET_MS = 1500;    /* a read: the first chunk may take a while; then silence = done/lost */
  const SHARED = new Set(D.shared || []);

  /* ---- bytes */
  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const put32 = (b, o, v) => { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = (v >>> 24) & 255; };
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  const ascii = (b, o, n) => { let s = ""; for (let i = 0; i < n && b[o + i]; i++) s += String.fromCharCode(b[o + i]); return s.replace(/[^\x20-\x7e]/g, "?").trimEnd(); };
  const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const hex = b => Array.from(b, x => (x < 16 ? "0" : "") + x.toString(16)).join("");
  function fnv(b, skip) {                    /* skip(i): bytes left out of the hash */
    let h = 0x811c9dc5;
    for (let i = 0; i < b.length; i++) { if (skip && skip(i)) continue; h ^= b[i]; h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, "0");
  }

  /* ---- a JTF1 image: valid (sizes and both CRCs), its parts, rebuilt */
  function valid(img) {
    if (!img || img.length < H + 2 * (HP + 4) + 4 || ascii(img, 0, 4) !== "JTF1") return false;
    const la = u32(img, 32), lb = u32(img, 36), end = H + la + lb;
    if (end + 4 !== img.length || crc32(img.subarray(0, end)) !== u32(img, end)) return false;
    return [img.subarray(H, H + la), img.subarray(H + la, end)].every(p =>
      ascii(p, 0, 4) === "JTP1" && p.length === HP + 6 * u16(p, 6) + 4 && crc32(p.subarray(0, p.length - 4)) === u32(p, p.length - 4));
  }
  const layer = (img, k) => { const la = u32(img, 32); return k ? img.subarray(H + la, H + la + u32(img, 36)) : img.subarray(H, H + la); };
  /* a new JTF1 from a header (its first 40 bytes) and two JTP1 images */
  function perf(head, a, b) {
    const out = new Uint8Array(H + a.length + b.length + 4);
    out.set(head.subarray(0, H));
    put32(out, 32, a.length); put32(out, 36, b.length);
    out.set(a, H); out.set(b, H + a.length);
    put32(out, out.length - 4, crc32(out.subarray(0, out.length - 4)));
    return out;
  }
  /* a layer's PatchShared entries: ParamID -> its 4 value bytes (copied as bytes: no float rounding) */
  function sharedOf(jtp) {
    const m = new Map(), n = u16(jtp, 6);
    for (let i = 0, o = HP; i < n; i++, o += 6) { const id = u16(jtp, o); if (SHARED.has(id)) m.set(id, jtp.subarray(o + 2, o + 6)); }
    return m;
  }
  /* a copy of a JTP1 with its shared entries set from m (ids m lacks keep theirs), CRC redone */
  function withShared(jtp, m) {
    const out = Uint8Array.from(jtp), n = u16(out, 6);
    for (let i = 0, o = HP; i < n; i++, o += 6) { const v = m.get(u16(out, o)); if (v) out.set(v, o + 2); }
    put32(out, out.length - 4, crc32(out.subarray(0, out.length - 4)));
    return out;
  }
  const effects = img => sharedOf(layer(img, 1));       /* what a performance's effects are: its B image's (B loads last) */
  const P = img => ({img});
  function setHead(p, fn) { const h = Uint8Array.from(p.img.subarray(0, H)); fn(h); return P(perf(h, layer(p.img, 0), layer(p.img, 1))); }

  /* ---- parts (A.layers) */
  /* part k of p becomes part fk of from. o.fx (Shift): from's effects come too; else p keeps its own (U3a) */
  function take(p, k, from, fk, o) {
    const fx = effects(o && o.fx ? from.img : p.img), part = layer(from.img, fk);
    const a = withShared(k ? layer(p.img, 0) : part, fx), b = withShared(k ? part : layer(p.img, 1), fx);
    return P(perf(p.img, a, b));
  }
  function swap(p) { const fx = effects(p.img); return P(perf(p.img, withShared(layer(p.img, 1), fx), withShared(layer(p.img, 0), fx))); }
  /* one part alone, as a SINGLE with that part on both layers (for ▶: an audition) */
  function solo(p, k) { const h = Uint8Array.from(p.img.subarray(0, H)); h[23] = 0; const l = layer(p.img, k); return P(perf(h, l, l)); }
  const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const noteName = n => NOTES[n % 12] + (Math.floor(n / 12) - 1);       /* 60: C4 */

  /* ---- the plugin bridge: {t:"lib", op, id, ...} out; "jtLib" {id, ...} and "jtMidi" {b} in */
  const BE = () => G.__JUCE__ && G.__JUCE__.backend;
  let reqN = 0;
  const waiting = new Map(), midiIn = new Set();
  let wired = false;
  function wire() {
    if (wired || !BE()) return !!BE();
    wired = true;
    BE().addEventListener("jtLib", r => { const w = r && waiting.get(r.id); if (w) { waiting.delete(r.id); w(r); } });
    BE().addEventListener("jtMidi", m => { if (m && Array.isArray(m.b)) { const u = Uint8Array.from(m.b); midiIn.forEach(f => f(u)); } });
    BE().emitEvent("jt", {t: "lib", op: "hello"});       /* the plugin: the library view (window size, link quiet) */
    return true;
  }
  function ask(op, args, ms) {
    if (!wire()) return Promise.reject(new Error("the plugin is not here (this page runs inside the JT-8000 plugin)"));
    const id = ++reqN;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { waiting.delete(id); rej(new Error("the plugin did not answer " + op)); }, ms || 8000);
      waiting.set(id, r => { clearTimeout(t); if (r.err) rej(new Error(r.err)); else res(r); });
      BE().emitEvent("jt", Object.assign({t: "lib", op, id}, args || {}));
    });
  }
  const imgsOf = r => (r.imgs || []).map(s => (s ? fromB64(s) : null));

  /* ---- (H-2) the engine core as WebAssembly, when there is no plugin: web/wasm/jtcore.wasm. One shared buffer in its
   * memory carries a JP program in and a JTF1 out (wasm/jt_core_wasm.h). Loaded once, on first need */
  let core = null;
  function wasmCore() {
    if (!core) core = fetch("wasm/jtcore.wasm")
      .then(r => { if (!r.ok) throw new Error("wasm/jtcore.wasm: " + r.status); return r.arrayBuffer(); })
      .then(b => WebAssembly.compile(b))
      .then(m => {
        const imp = {};                      /* (none today; any WASI call a later build makes answers "not supported") */
        for (const i of WebAssembly.Module.imports(m)) (imp[i.module] = imp[i.module] || {})[i.name] = () => 52;
        return WebAssembly.instantiate(m, imp);
      })
      .then(inst => { const x = inst.exports; if (x._initialize) x._initialize(); return x; });
    core.catch(() => { core = null; });     /* (a failed load may be retried) */
    return core;
  }
  const wasmOut = (x, n) => (n ? Uint8Array.from(new Uint8Array(x.memory.buffer, x.jt_buf(), n)) : null);
  async function wasmFactory() {
    const x = await wasmCore(), imgs = [];
    for (let i = 0; i < x.jt_factory_count(); i++) imgs.push(wasmOut(x, x.jt_factory(i, 1)));
    return imgs;
  }
  async function wasmConvert(progs) {      /* progs: Uint8Array(512) each -> JTF1 or null */
    const x = await wasmCore();
    return progs.map(p => { new Uint8Array(x.memory.buffer, x.jt_buf(), p.length).set(p); return wasmOut(x, x.jt_convert(1)); });
  }

  /* ---- the wire (JtXfer.h). One job at a time: the Teensy answers one request at a time */
  let chain = Promise.resolve();
  const serial = fn => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const rsum = a => { let s = 0; for (const x of a) s += x; return (128 - (s % 128)) % 128; };
  const dt1 = (addr, d) => [0xF0, 0x41, 0x10, 0x00, 0x06, 0x12, ...addr, ...d, rsum([...addr, ...d]), 0xF7];
  const rq1 = (addr, size) => [0xF0, 0x41, 0x10, 0x00, 0x06, 0x11, ...addr, ...size, rsum([...addr, ...size]), 0xF7];
  function pack7(b) {                        /* JtXfer::pack7: per 7 bytes, a byte of their high bits then their low 7 */
    const out = [];
    for (let i = 0; i < b.length; i += 7) {
      const k = Math.min(7, b.length - i); let hi = 0;
      for (let j = 0; j < k; j++) if (b[i + j] & 0x80) hi |= 1 << j;
      out.push(hi); for (let j = 0; j < k; j++) out.push(b[i + j] & 0x7F);
    }
    return out;
  }
  function unpack7(d) {
    const out = [];
    for (let i = 0; i < d.length;) { const hi = d[i++], k = Math.min(7, d.length - i); for (let j = 0; j < k; j++) out.push(d[i++] | (hi >> j & 1 ? 0x80 : 0)); }
    return out;
  }
  /* DT1 from the Teensy: {addr: [a3 a2 a1 a0], data} or null */
  function parseDt1(m) {
    if (m.length < 12 || m[0] !== 0xF0 || m[1] !== 0x41 || m[3] !== 0x00 || m[4] !== 0x06 || m[5] !== 0x12) return null;
    const body = m.subarray(6, m.length - 2);
    if (rsum(body) !== m[m.length - 2]) return null;
    return {addr: body.subarray(0, 4), data: body.subarray(4)};
  }
  /* the image at a3 a2 (03 pp: a slot; 01 00: what plays), chunk by chunk */
  function readImage(io, a3, a2) {
    return new Promise((res, rej) => {
      const buf = new Uint8Array(4200), seen = new Set();
      let total = 0, t = 0;
      const done = (v, e) => { clearTimeout(t); off(); if (e) rej(e); else res(v); };
      const arm = ms => { clearTimeout(t); t = setTimeout(() => done(null, new Error("no answer from the Teensy for " + (a3 === 3 ? "slot " + (a2 + 1) : "what plays"))), ms); };
      const off = io.listen(m => {
        const r = parseDt1(m);
        if (!r || r.addr[0] !== a3 || r.addr[1] !== a2 || r.addr[2] !== 0x71) return;
        const raw = unpack7(r.data), at = r.addr[3] * CHUNK;
        if (at + raw.length > buf.length) return done(null, new Error("an image too long"));
        buf.set(raw, at); seen.add(r.addr[3]);
        if (seen.has(0)) total = H + u32(buf, 32) + u32(buf, 36) + 4;
        arm(QUIET_MS);
        if (total && total <= buf.length) {
          for (let c = 0; c < Math.ceil(total / CHUNK); c++) if (!seen.has(c)) return;
          const img = buf.slice(0, total);
          if (!valid(img)) return done(null, new Error("an image with a bad CRC from " + (a3 === 3 ? "slot " + (a2 + 1) : "what plays")));
          done(P(img));
        }
      });
      arm(FIRST_MS);
      io.send(Uint8Array.from(rq1([a3, a2, 0x71, 0x00], [0, 0, 0, 0])));
    });
  }
  async function sendImage(io, a3, a2, p) {
    const img = p.img;
    for (let c = 0; c * CHUNK < img.length; c++) {
      io.send(Uint8Array.from(dt1([a3, a2, 0x71, c], pack7(img.subarray(c * CHUNK, (c + 1) * CHUNK)))));
      await sleep(PACE_MS);
    }
  }
  const identReply = m => m.length >= 15 && m[0] === 0xF0 && m[1] === 0x7E && m[3] === 0x06 && m[4] === 0x02 && m[5] === 0x7D &&
    String.fromCharCode(m[6], m[7], m[8], m[9]) === "JT80" ? {product: "JT-8000", version: m[10] + "." + m[11] + "." + m[12]} : null;
  function identify(io) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => { off(); rej(new Error("no answer")); }, 1500);
      const off = io.listen(m => { const id = identReply(m); if (id) { clearTimeout(t); off(); res(id); } });
      io.send(Uint8Array.from([0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7]));
    });
  }
  /* the plugin's link as an io: send = a SysEx out of the plugin's Teensy port, listen = its SysEx in */
  function pluginIo() {
    return {
      send: b => BE().emitEvent("jt", {t: "lib", op: "send", b: Array.from(b)}),
      listen: fn => { midiIn.add(fn); return () => midiIn.delete(fn); },
      close: () => {},
    };
  }

  /* ---- preview: the details panel's filter and envelope (layer A's values) */
  function valueOf(jtp, key) {
    const q = D.pv && D.pv[key];
    if (!q) return null;
    const n = u16(jtp, 6), dv = new DataView(jtp.buffer, jtp.byteOffset, jtp.byteLength);
    for (let i = 0, o = HP; i < n; i++, o += 6) if (u16(jtp, o) === q.id) return dv.getFloat32(o + 2, true);
    return null;
  }
  function norm(jtp, key, dflt) {
    const q = D.pv && D.pv[key], v = valueOf(jtp, key);
    if (!q || v === null) return dflt;
    const x = q.curve === "log" && q.min > 0 ? Math.log(v / q.min) / Math.log(q.max / q.min) : (v - q.min) / (q.max - q.min);
    return Math.max(0, Math.min(1, x));
  }

  FK.jt = {valid, layer, perf, take, swap, solo, sharedOf, crc32, pack7, unpack7, effects, identReply, dt1, rq1, parseDt1,
    factoryCache: null};                     /* (the mock, the tests) */
  FK.adapter = {
    id: "jt8000",
    name: "JT-8000",
    product: /^JT-8000$/,
    deviceName: "Teensy",
    portMatch: /teensy|jt-?8000/i,
    nameLength: NAME,
    bankSize: NSLOTS,
    deviceBanks: [{id: 0, name: "PERFORMANCES", size: NSLOTS}],
    fileTypes: [".jtf", ".syx", ".mid"],
    colours: ["default"],
    theme: "ice",
    autoConnect: true,
    topButtons: [{label: "◂ PANEL", title: "Back to the synth panel", run: () => { location.href = "panel.html"; }}],
    nameOf: p => ascii(p.img, 6, NAME),
    colourOf: () => "default",
    withName: (p, n) => setHead(p, h => { for (let i = 0; i < NAME; i++) { const c = n.charCodeAt(i) || 0; h[6 + i] = c >= 32 && c <= 126 ? c : (c ? 63 : 0); } }),
    withColour: p => p,
    fingerprint: p => fnv(p.img),
    soundKey: p => { const la = u32(p.img, 32); return fnv(p.img, i => i < 22 || (i >= H + 8 && i < H + 24) || (i >= H + la + 8 && i < H + la + 24) || i >= p.img.length - 4); },
    parseFile(name, bytes) {
      if (/\.jtf$/i.test(name)) return valid(bytes) ? [P(Uint8Array.from(bytes))] : null;
      if (!/\.(syx|mid)$/i.test(name)) return null;
      const its = B.parseBankFile(bytes);
      if (!its.length) return null;
      /* performances keep their own slots (03 pp); user patches in order (as M-vance's adapter) */
      const placed = its.every(it => it.kind === "P" && it.no >= 1 && it.no <= NSLOTS);
      const progs = its.map(it => { const s = B.soundOf(it), p = new Uint8Array(512); p.set(s.up, 0); p.set(s.lo, 248); p.set(s.pf.subarray(0, 16), 496); return p; });
      const conv = BE() ? ask("jp", {progs: progs.map(hex)}, 20000).then(imgsOf) : wasmConvert(progs);   /* the plugin, else wasm */
      return conv.then(imgs => {
        const out = [];
        imgs.forEach((img, k) => { if (img && valid(img)) out[placed ? its[k].no - 1 : k] = P(img); });
        return out;
      });
    },
    fileName: (p, slot) => String(slot + 1).padStart(3, "0") + ".jtf",
    serialise: p => Uint8Array.from(p.img),
    describe: p => { const m = Math.min(p.img[23], 2); return MODES[m] + (m === 2 ? " · split " + noteName(p.img[24]) : "") + " · ch " + p.img[25] + "/" + p.img[26]; },
    preview(p) {
      const a = layer(p.img, 0), mode = D.pv && D.pv["filter.mode"], mv = valueOf(a, "filter.mode");
      const label = mode && mv !== null && mode.options ? mode.options[Math.round(mv)] || "" : "";
      const ms = v => v === null ? "-" : v < 1000 ? Math.round(v) + " ms" : (v / 1000).toFixed(2) + " s";
      return {
        filter: {label, kind: /BP/.test(label) ? "bp" : "lp", order: /2/.test(label) ? 2 : 4, freq: norm(a, "filter.cutoff", 0.6), res: norm(a, "filter.resonance", 0.2)},
        env: {a: norm(a, "env_amp.attack", 0.1), d: norm(a, "env_amp.decay", 0.4), s: norm(a, "env_amp.sustain", 0.7), r: norm(a, "env_amp.release", 0.3)},
        facts: [["MODE", MODES[Math.min(p.img[23], 2)]], ["A", ascii(layer(p.img, 0), 8, NAME)], ["B", ascii(layer(p.img, 1), 8, NAME)],
          ["CUTOFF", (v => v === null ? "-" : Math.round(v) + " Hz")(valueOf(a, "filter.cutoff"))], ["A ATTACK", ms(valueOf(a, "env_amp.attack"))],
          ["A RELEASE", ms(valueOf(a, "env_amp.release"))]],
      };
    },
    factory() {
      const got = BE() ? ask("factory", null, 20000).then(imgsOf) : wasmFactory();   /* the plugin, else wasm (H-2) */
      return got.then(imgs => {
        const slots = imgs.map(img => (img && valid(img) ? P(img) : null));
        FK.jt.factoryCache = slots;
        return [{name: "JT-8000 factory", slots}];
      });
    },
    layers: {
      names: ["A", "B"],
      modeLabel: "MODE", modes: MODES,
      mode: p => Math.min(p.img[23], 2),
      withMode: (p, m) => setHead(p, h => { h[23] = m; }),
      params: [{label: "SPLIT", min: 0, max: 127, show: p => p.img[23] === 2, get: p => p.img[24], set: (p, v) => setHead(p, h => { h[24] = v; }), fmt: noteName}],
      heard: (p, k) => k === 0 || p.img[23] !== 0,          /* B plays in LAYER and SPLIT only */
      nameOf: (p, k) => ascii(layer(p.img, k), 8, NAME),
      take, swap, solo,
      copy: (p, a, b) => take(p, b, p, a),
      fxLabel: "FX & SEQ",
    },
    async connect() {
      if (!BE()) throw new Error("This page runs inside the JT-8000 plugin (LIBRARY): use the Sandbox here");
      const st = await ask("state", null, 3000);
      if (st.link === "none") throw new Error("Choose the Teensy's MIDI output at the top of the plugin window, then Connect");
      if (st.link === "busy") throw new Error("The Teensy's MIDI input is held by another program (the DAW?): the library cannot hear it");
      return pluginIo();
    },
    device: {
      identify: io => serial(() => identify(io)),
      async read(io, bank, size, onProgress) {
        const out = [];
        for (let s = 0; s < size; s++) {
          out.push(await serial(() => readImage(io, 0x03, s)));
          if (onProgress) onProgress(s + 1, size);
        }
        return out;
      },
      readSlot: (io, bank, slot) => serial(() => readImage(io, 0x03, slot)),
      write: (io, bank, slot, p) => serial(() => sendImage(io, 0x03, slot, p)),
      audition: (io, p) => serial(() => sendImage(io, 0x01, 0x00, p)),
    },
    mock: () => FK.mockDevice(),
  };
  if (BE()) wire();
  else {
    /* (H-0, GitHub Pages) a plain browser: fm1-kit's own Web MIDI Connect (portMatch finds "Teensy MIDI"); the factory
     * bank and JP files wait for the engine in WebAssembly (H-2); .jtf files and the Teensy's own slots work now */
    delete FK.adapter.connect;
    FK.adapter.autoConnect = false;
  }
})(window);
