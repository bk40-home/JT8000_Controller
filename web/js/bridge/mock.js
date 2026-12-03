// =============================================================================
// mock.js — in-memory backend for browser design work.
//
// Values live only in the bridge. The modulation display comes from
// modsim.js (shared with the plugin backend).
// ?log in the URL prints gestures and coalesced sends to the console.
// =============================================================================
import { startModSim } from "./modsim.js";

const LOG = new URLSearchParams(location.search).has("log");

// The JT-8000's factory bank (Jteensy8000 src/gen/FactoryBank.cpp), slots 1..63.
const FACTORY_NAMES = ["Pluck 01", "Pluck 02", "Pluck 03", "Pluck 04", "Pluck 05", "Pluck 06", "Pluck 07", "Pluck 08", "Pluck 09", "Pluck 10", "FX 01", "Misc 01", "Lead 01", "Misc 02", "Misc 03", "Misc 04", "Lead 02", "Lead 03", "Lead 04", "Lead 05", "Lead 06", "Lead 07", "Lead 08", "Lead 09", "Lead 10", "Lead 11", "Lead 12", "Lead 13", "Lead 14", "Lead 15", "Lead 16", "Lead 17", "Lead 18", "Lead 19", "Lead 20", "Lead 21", "Lead 22", "Lead 23", "Arp 01", "Misc 05", "Pad 01", "Pad 02", "Pad 03", "Pad 04", "Pad 05", "Pad 06", "Pad 07", "Pad 08", "Pad 09", "Pad 10", "Pad 11", "Pad 12", "Pad 13", "Pad 14", "Strings 01", "Misc 06", "Bass 01", "Bass 02", "Bass 03", "Bass 04", "Bass 05", "Bass 06", "Bass 07"];

export class MockBackend {
  connect(onRemote, onMod, onInfo) {
    this._onRemote = onRemote;
    this._onMod = onMod;
    // A pretend Teensy bank (the factory names, slot 64 INIT) so ▲▼ and WRITE
    // can be tried in the browser.
    this._onInfo = onInfo;
    this._names = [...FACTORY_NAMES, "INIT"];
    this._slot = 0;
    this._sendInfo();
  }

  _sendInfo() {
    this._onInfo?.({ patch: this._names[this._slot], slot: this._slot,
                     names: [...this._names], link: "ok", standalone: false });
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

  action(a, args = {}) {
    if (LOG) console.log(`[mock] action ${a}`, args);
    if (a === "prog+" || a === "prog-") {
      this._slot = (this._slot + (a === "prog+" ? 1 : 63)) % 64;
      this._sendInfo();
    } else if (a === "write" && args.slot >= 0 && args.slot < 64) {
      if (args.name) this._names[args.slot] = args.name.slice(0, 16);
      this._slot = args.slot;
      this._sendInfo();
    }
  }

  /** Test helper: pretend the host or Teensy changed a value. */
  simulateRemote(key, norm) {
    this._onRemote?.(key, norm);
  }
}
