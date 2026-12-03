// =============================================================================
// juce.js — backend for the page running inside the plugin (JtWebEditor).
//
// Protocol (must match Source/JtWebEditor.h):
//   page -> plugin   window.__JUCE__.backend.emitEvent("jt", payload)
//                      { t:"ready" }  { t:"begin", k }  { t:"set", k, v }  { t:"end", k }
//                      { t:"note", n, v }   computer-keyboard note, v = 0 is note-off
//                      { t:"action", a }    patch bar: init | load | save | sendall | library
//                      { t:"action", a:"prog+"|"prog-"|"names" }   patch select / names (Phase 3a)
//                      { t:"action", a:"write", slot, name }      store what plays (Phase 3a)
//   plugin -> page   event "jtValues"  { key: norm, ... }   changed params (30 Hz max)
//                    event "jtInfo"    { patch, standalone, slot, names[64], link }
//                    event "jtScope"   { p: [256 floats] | null }  engine output for the display
// Values are normalised 0..1, keys are the dotted params.yaml keys.
//
// JUCE injects window.__JUCE__ before any page script runs, so its presence
// is how bridge.js knows it is inside the plugin.
// =============================================================================
import { startModSim } from "./modsim.js";

export class JuceBackend {
  static available() {
    return typeof window !== "undefined" && !!window.__JUCE__?.backend;
  }

  constructor() {
    this._be = window.__JUCE__.backend;
  }

  connect(onRemote, onMod, onInfo, onScope) {
    this._onMod = onMod;
    // The first jtValues after "ready" is the full-state snapshot; later ones are live changes.
    let first = true;
    this._be.addEventListener("jtValues", (values) => {
      const source = first ? "snapshot" : "remote";
      first = false;
      for (const [key, norm] of Object.entries(values ?? {})) onRemote(key, Number(norm), source);
    });
    this._be.addEventListener("jtInfo", (info) => onInfo?.(info ?? {}));
    this._be.addEventListener("jtScope", (s) => onScope?.(Array.isArray(s?.p) ? s.p : null));
    // Ask for the full state; the plugin answers with one jtValues + jtInfo.
    this._be.emitEvent("jt", { t: "ready" });
  }

  /** Called by the Bridge once it exists: start the on-screen LFOs. */
  attach(bridge) {
    startModSim(bridge, this._onMod);
  }

  send(key, norm) {
    this._be.emitEvent("jt", { t: "set", k: key, v: norm });
  }

  action(a, args = {}) {
    this._be.emitEvent("jt", { t: "action", a, ...args });
  }

  note(n, v) {
    this._be.emitEvent("jt", { t: "note", n, v });
  }

  gesture(key, isBegin) {
    this._be.emitEvent("jt", { t: isBegin ? "begin" : "end", k: key });
  }
}
