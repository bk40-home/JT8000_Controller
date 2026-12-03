// =============================================================================
// webmidi.js — backend for the panel as a web page (GitHub Pages, H-1), talking
// straight to the Teensy over Web MIDI (Chrome / Edge; Firefox asks first).
// juce-ui/web-hosting-proposal-2026-12-02.md: H2a (NRPN from the page).
//
// It does what the plugin's C++ does for the panel:
//   knobs  -> NRPN clusters (jtwire.nrpn): Patch-scope params to the layer(s) the
//             EDIT selector names (A, B, or both), every other scope once,
//             unlayered (PluginProcessor::sendParamValue). 7-bit wire values
//             (v7 * 129) except integer params with more than 128 values
//             (bass.seed, ...): the full 14 bits (needsWire14).
//   Teensy -> knobs: its NRPN broadcasts (the layer on screen only), and after
//             a connect, a program change or an EDIT switch, what plays as a
//             JTF1 image (RQ1 01 00 71), decoded and shown with no echo back
//             (JtPatchLink::applyImage).
//   ▲▼     -> Program Change on layer A's channel; WRITE -> STORE (DT1 03 pp 7F);
//             names: RQ1 of the 64 common areas.
// Not here yet: LOAD / SAVE of .jt8k files (the plugin's), the output scope.
// A strip at the top of the page (the plugin's native strip, in HTML) picks the
// MIDI ports and connects; the ports matching "Teensy" are chosen by default.
// =============================================================================
import { allParams, param, hasParam, defaultNorm, toNorm } from "../params.js";
import { startModSim } from "./modsim.js";
import * as W from "./jtwire.js";

const PORT_RE = /teensy|jt-?8000/i;      // the Teensy's USB MIDI name
const IDENT_MS = 1500;                   // no identity reply in this long: not a JT-8000
const IMAGE_MS = 2000;                   // give up on a live image after this
const NAMES_AFTER_WRITE_MS = 400;        // re-read the names after a STORE
const SYNC_AFTER_PC_MS = 60;             // let the Teensy load the program first
const SEND_ALL_BATCH = 24;               // SEND ALL: params per burst ...
const SEND_ALL_GAP_MS = 8;               // ... and the gap between bursts
const SCOPES_SENT_ONCE = new Set(["PatchShared", "Performance", "Global"]);

export class WebMidiBackend {
  static available() {
    return typeof navigator !== "undefined" && !!navigator.requestMIDIAccess;
  }

  connect(onRemote, onMod, onInfo) {
    this._onRemote = onRemote;
    this._onMod = onMod;
    this._onInfo = onInfo;
    this._byId = new Map(allParams().map((p) => [p.id, p]));
    this._access = null; this._in = null; this._out = null;
    this._link = "none";                  // "none" | "ok": the jt-lcd shows NO TEENSY
    this._slot = -1;
    this._names = new Array(64).fill("");
    this._patch = "";
    this._nrpn = new W.NrpnDecoder();
    this._img = null;                     // a live image being gathered
    this._buildStrip();
    this._sendInfo();
  }

  /** Called by the Bridge once it exists. */
  attach(bridge) {
    this._bridge = bridge;
    startModSim(bridge, this._onMod);
  }

  // ---- page -> Teensy ------------------------------------------------------
  send(key, norm) {
    if (!this._out || !hasParam(key)) return;
    const p = param(key);
    const wide = p.type === "int" && p.max - p.min > 127;               // needsWire14
    const v14 = wide ? Math.round(norm * 16383) : Math.round(norm * 127) * 129;
    const chA = 1;                                                       // NRPN channel (the plugin's)
    if (SCOPES_SENT_ONCE.has(p.scope)) this._tx(W.nrpn(p.id, v14, 0, chA));
    else {
      const t = this._editTarget();                                      // 0 A, 1 B, 2 both
      if (t !== 1) this._tx(W.nrpn(p.id, v14, 0, chA));
      if (t !== 0) this._tx(W.nrpn(p.id, v14, 1, chA));
    }
    if (key === "perf.edit_target") this._requestImage();                // show the other layer
  }

  gesture() {}                            // (no host to tell)

  note(n, v) {
    if (!this._out) return;
    const ch = this._channelA() - 1;
    this._tx(v > 0 ? [0x90 | ch, n & 127, v & 127] : [0x80 | ch, n & 127, 0]);
  }

  action(a, args = {}) {
    if (a === "prog+" || a === "prog-") {
      if (!this._out) return;
      const s = ((this._slot < 0 ? 0 : this._slot) + (a === "prog+" ? 1 : 63)) % 64;
      this._select(s);
    } else if (a === "write") {
      this._write(args.slot, args.name);
    } else if (a === "names") {
      this._requestNames();
    } else if (a === "sendall") {
      this._sendAll();
    } else if (a === "init") {
      // INIT: every sound parameter (both patch scopes) to its default, sent as edits.
      for (const p of allParams())
        if (p.scope === "Patch" || p.scope === "PatchShared") this._bridge?.set(p.key, defaultNorm(p));
      this._patch = "INIT";
      this._sendInfo();
    } else if (a === "load" || a === "save") {
      this._say("LOAD / SAVE of patch files: in the plugin for now (the library page keeps performances)");
    }
  }

  // ---- the strip: ports, Connect, status ------------------------------------
  _buildStrip() {
    const bar = document.createElement("div");
    bar.className = "wm-strip";
    bar.innerHTML =
      '<span class="wm-title">MIDI</span>' +
      '<label>OUT <select class="wm-out"><option value="">-</option></select></label>' +
      '<label>IN <select class="wm-in"><option value="">-</option></select></label>' +
      '<button type="button" class="wm-conn">CONNECT</button>' +
      '<span class="wm-status">Connect to the Teensy (Chrome / Edge: allow MIDI and SysEx)</span>';
    document.body.prepend(bar);
    this._ui = {
      out: bar.querySelector(".wm-out"), inp: bar.querySelector(".wm-in"),
      conn: bar.querySelector(".wm-conn"), status: bar.querySelector(".wm-status"),
    };
    this._ui.conn.addEventListener("click", () => (this._out ? this._disconnect() : this._connectPorts()));
    this._ui.out.addEventListener("change", () => this._out && this._connectPorts());
    this._ui.inp.addEventListener("change", () => this._out && this._connectPorts());
  }

  _say(text) { if (this._ui) this._ui.status.textContent = text; }

  _fillPorts() {
    const fill = (sel, ports) => {
      const keep = sel.value;
      sel.replaceChildren(new Option("-", ""), ...ports.map((p) => new Option(p.name, p.id)));
      const guess = ports.find((p) => PORT_RE.test(p.name));
      sel.value = ports.some((p) => p.id === keep) ? keep : guess ? guess.id : "";
    };
    fill(this._ui.out, [...this._access.outputs.values()]);
    fill(this._ui.inp, [...this._access.inputs.values()]);
  }

  async _connectPorts() {
    try {
      if (!this._access) {
        this._access = await navigator.requestMIDIAccess({ sysex: true });
        this._access.onstatechange = () => {
          this._fillPorts();
          if (this._out && this._out.state === "disconnected") { this._disconnect(); this._say("The Teensy went away"); }
        };
        this._fillPorts();
      }
    } catch (e) { this._say("MIDI was not allowed: " + e.message); return; }
    this._closePorts();
    const out = this._access.outputs.get(this._ui.out.value), inp = this._access.inputs.get(this._ui.inp.value);
    if (!out) { this._say("Choose the Teensy's MIDI output"); return; }
    try { await out.open(); if (inp) await inp.open(); }
    catch (e) { this._say(out.name + " is in use by another program (close the plugin / DAW)"); return; }
    this._out = out; this._in = inp || null;
    if (this._in) this._in.onmidimessage = (e) => this._rx(e.data);
    this._ui.conn.textContent = "DISCONNECT";
    if (!this._in) {                       // send-only: knobs work, nothing comes back
      this._link = "ok"; this._say("Sending to " + out.name + " (no input: nothing follows the Teensy)"); this._sendInfo();
      return;
    }
    this._say("Asking " + out.name + " who it is...");
    this._identT = setTimeout(() => this._say("No JT-8000 answered on " + out.name + ": check the ports"), IDENT_MS);
    this._tx(W.IDENTITY_REQUEST);
  }

  _closePorts() {
    if (this._in) this._in.onmidimessage = null;
    this._in?.close?.(); this._out?.close?.();
    this._in = this._out = null;
  }

  _disconnect() {
    clearTimeout(this._identT);
    this._closePorts();
    this._link = "none";
    this._ui.conn.textContent = "CONNECT";
    this._say("Not connected");
    this._sendInfo();
  }

  _tx(bytes) { try { this._out?.send(bytes); } catch (e) { this._say("Send failed: " + e.message); } }

  // ---- Teensy -> page --------------------------------------------------------
  _rx(m) {
    const st = m[0];
    if (st === 0xF0) { this._sysex(m); return; }
    if ((st & 0xF0) === 0xB0) {                                   // NRPN broadcasts
      const r = this._nrpn.cc(m[1], m[2]);
      if (!r) return;
      const p = this._byId.get(r.id);
      if (!p) return;
      if (p.scope === "Patch" && r.layer !== this._layerShown()) return;   // the other layer
      this._onRemote(p.key, Math.min(1, Math.max(0, r.norm)), "remote");
      return;
    }
    if ((st & 0xF0) === 0xC0) {                                   // a program change passed on
      this._slot = m[1] & 63;
      if (this._names[this._slot]) this._patch = this._names[this._slot];
      this._sendInfo();
      setTimeout(() => this._requestImage(), SYNC_AFTER_PC_MS);
    }
  }

  _sysex(m) {
    const id = W.identity(m);
    if (id) {
      clearTimeout(this._identT);
      this._link = "ok";
      this._say("Connected: JT-8000 " + id.version + " on " + this._out.name);
      this._sendInfo();
      this._requestImage();                                       // what plays now ...
      setTimeout(() => this._requestNames(), IMAGE_MS / 4);       // ... then the 64 names
      return;
    }
    const r = W.parseDt1(m);
    if (!r) return;
    const a = r.addr;
    if (a[0] === 0x03 && a[1] < 64 && a[2] === 0x00 && a[3] === 0x00 && r.data.length >= 16) {   // a slot's name
      this._names[a[1]] = String.fromCharCode(...r.data.subarray(0, 16)).replace(/[^\x20-\x7e]/g, " ").trimEnd();
      if (a[1] === 63 || a[1] === this._slot) this._sendInfo();
      return;
    }
    if (a[0] === 0x01 && a[1] === 0x00 && a[2] === 0x71 && this._img) this._chunk(a[3], r.data);
  }

  // ---- what plays: RQ1 01 00 71 -> JTF1 -> the knobs ------------------------
  _requestImage() {
    if (!this._out || !this._in) return;
    clearTimeout(this._img?.t);
    this._img = { buf: new Uint8Array(4200), seen: new Set(), total: 0,
                  t: setTimeout(() => { this._img = null; }, IMAGE_MS) };
    this._tx(W.rq1([0x01, 0x00, 0x71, 0x00], [0, 0, 0, 0]));
  }

  _chunk(k, data) {
    const g = this._img, raw = W.unpack7(data), at = k * 64;
    if (at + raw.length > g.buf.length) { this._img = null; return; }
    g.buf.set(raw, at); g.seen.add(k);
    if (g.seen.has(0)) g.total = W.imageLength(g.buf);
    if (!g.total || g.total > g.buf.length) return;
    for (let c = 0; c < Math.ceil(g.total / 64); c++) if (!g.seen.has(c)) return;
    clearTimeout(g.t);
    this._img = null;
    const perf = W.parseImage(g.buf.subarray(0, g.total));
    if (perf) this._applyPerf(perf);
  }

  /** The layer on screen gets the image's values; the shared ones come from B (it loads last, Performance.h);
   *  perf.* from the setup, except EDIT (the user's). Shown, never sent back (the Teensy has them). */
  _applyPerf(perf) {
    const layer = this._layerShown(), su = perf.setup;
    const setup = { "perf.mode": su.mode, "perf.split_note": su.split, "perf.balance": su.balance,
                    "perf.voice_split": su.voiceSplit, "perf.midi_channel_a": su.chA - 1, "perf.midi_channel_b": su.chB - 1 };
    for (const p of allParams()) {
      let eng;
      if (p.scope === "Patch") eng = perf.layers[layer].get(p.id);
      else if (p.scope === "PatchShared") eng = perf.layers[1].get(p.id);
      else if (p.scope === "Performance") eng = setup[p.key];
      if (eng === undefined || !Number.isFinite(eng)) continue;
      this._onRemote(p.key, Math.min(1, Math.max(0, toNorm(p, eng))), "remote");
    }
    if (perf.name) this._patch = perf.name;
    this._sendInfo();
  }

  // ---- ▲▼, WRITE, names, SEND ALL ------------------------------------------
  _select(slot) {
    this._slot = slot;
    this._tx([0xC0 | (this._channelA() - 1), slot]);
    if (this._names[slot]) this._patch = this._names[slot];
    this._sendInfo();
    setTimeout(() => this._requestImage(), SYNC_AFTER_PC_MS);
  }

  _write(slot, name) {
    if (!this._out || !(slot >= 0 && slot < 64)) return;
    const nm = String(name || "").padEnd(16, " ").slice(0, 16);
    const bytes = [...nm].map((c) => { const x = c.charCodeAt(0); return x >= 32 && x <= 125 ? x : 32; });
    this._tx(W.dt1([0x03, slot, 0x7F, 0x00], [0x01, ...bytes]));        // STORE what plays
    this._slot = slot;
    if (name && name.trim()) { this._names[slot] = name.trim(); this._patch = name.trim(); }
    this._sendInfo();
    setTimeout(() => this._requestNames(), NAMES_AFTER_WRITE_MS);
  }

  _requestNames() {
    if (this._out && this._in) this._tx(W.rq1([0x03, 0x00, 0x00, 0x00], [0x00, 64, 0x00, 0x14]));
  }

  async _sendAll() {
    if (!this._out || !this._bridge) return;
    const list = allParams();
    for (let i = 0; i < list.length; i++) {
      this.send(list[i].key, this._bridge.get(list[i].key));
      if (i % SEND_ALL_BATCH === SEND_ALL_BATCH - 1) await new Promise((r) => setTimeout(r, SEND_ALL_GAP_MS));
    }
    this._say("Sent all " + list.length + " parameters");
  }

  // ---- helpers ---------------------------------------------------------------
  _sendInfo() {
    this._onInfo?.({ patch: this._patch, slot: this._slot, names: [...this._names], link: this._link,
                     standalone: this._link === "ok" });     // computer-keyboard notes once connected
  }
  _editTarget() { return Math.round((this._bridge?.get("perf.edit_target") ?? 0) * 2); }
  _layerShown() { return this._editTarget() === 1 ? 1 : 0; }          // both: A is shown (inboundLayer)
  _channelA() { return 1 + Math.round((this._bridge?.get("perf.midi_channel_a") ?? 0) * 15); }
}
