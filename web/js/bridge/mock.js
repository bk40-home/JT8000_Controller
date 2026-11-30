// =============================================================================
// mock.js — in-memory backend for browser design work.
//
// Values live only in the bridge. The modulation display comes from
// modsim.js (shared with the plugin backend).
// ?log in the URL prints gestures and coalesced sends to the console.
// =============================================================================
import { startModSim } from "./modsim.js";

const LOG = new URLSearchParams(location.search).has("log");

export class MockBackend {
  connect(onRemote, onMod) {
    this._onRemote = onRemote;
    this._onMod = onMod;
  }

  /** Called by the Bridge once it exists: start the on-screen LFOs. */
  attach(bridge) {
    startModSim(bridge, this._onMod);
  }

  send(key, norm) {
    if (LOG) console.log(`[mock] set ${key} = ${norm.toFixed(4)}`);
  }

  gesture(key, isBegin) {
    if (LOG) console.log(`[mock] ${isBegin ? "begin" : "end"} ${key}`);
  }

  action(a) {
    if (LOG) console.log(`[mock] action ${a}`);
  }

  /** Test helper: pretend the host or Teensy changed a value. */
  simulateRemote(key, norm) {
    this._onRemote?.(key, norm);
  }
}
