// =============================================================================
// bridge.js — the one interface every control talks to (decision 4b).
//
// Values on the bridge are always NORMALISED 0..1, keyed by dotted param key.
// A backend moves them to wherever the synth lives:
//   mock    — browser only, values held in memory (design work, gallery)
//   juce    — inside the plugin WebView (juce.js, Phase 0b)
//   webmidi — a web page (GitHub Pages, H-1): Chrome/Edge to the Teensy over
//             NRPN and SysEx (webmidi.js). ?mock in the URL keeps the mock.
//
// Controls never know which backend is active. They call:
//   bridge.get(key)                  -> norm
//   bridge.beginGesture(key)         -> host starts an undo/automation gesture
//   bridge.set(key, norm)            -> new value (coalesced to one per frame)
//   bridge.endGesture(key)
//   bridge.subscribe(key, fn)        -> fn(norm, source) on every change; returns unsubscribe
//   bridge.subscribeAll(fn)          -> fn(key, norm, source) for any change (LCD, etc.)
//   bridge.subscribeMod(key, fn)     -> fn(offset) live modulation, offset in norm units
//                                       (-1..1, 0 = none). Display only — never saved.
//   bridge.sendNote(n, v)            -> computer-keyboard note on (v 1..127) / off (v 0)
//   bridge.action(name, args)        -> plugin action: init | load | save | sendall | library,
//                                       prog+ | prog- | names | write {slot, name} (patch store)
//   bridge.onScope(fn)               -> fn(points|null) output scope from the plugin (D1a)
//   bridge.onInfo(fn)                -> fn(info) non-parameter state from the backend,
//                                       e.g. { patch, slot, names[64], link }. Called with the latest at once.
// `source` is "ui" for our own edits and "remote" for host/Teensy changes, so a
// control being dragged can ignore its own echo.
// =============================================================================
import { allParams, defaultNorm, hasParam } from "../params.js";
import { MockBackend } from "./mock.js";
import { JuceBackend } from "./juce.js";
import { WebMidiBackend } from "./webmidi.js";

export class Bridge {
  /** @param backend object with connect(onRemote, onMod, onInfo), send(key, norm),
   *                 gesture(key, isBegin), optional attach(bridge). */
  constructor(backend) {
    this._backend = backend;
    this._values = new Map();
    this._subs = new Map();          // key -> Set<fn>
    this._anySubs = new Set();
    this._pending = new Map();       // key -> norm, flushed once per animation frame
    this._flushQueued = false;

    // Start every param at its default so the UI is never blank.
    for (const p of allParams()) this._values.set(p.key, defaultNorm(p));

    this._modSubs = new Map();       // key -> Set<fn(offset)>
    this._mod = new Map();           // key -> last offset

    this._info = {};
    this._infoSubs = new Set();
    this._scopeSubs = new Set();

    backend.connect(
      (key, norm, source = "remote") => this._applyRemote(key, norm, source),
      (key, offset) => this._applyMod(key, offset),
      (info) => this._applyInfo(info),
      (pts) => this._applyScope(pts)
    );
    backend.attach?.(this);
  }

  /** Note on/off from the computer keyboard (v = 0 is note-off). Backends
   *  without a note path (mock) ignore it. */
  sendNote(note, velocity) {
    this._backend.note?.(note, velocity);
  }

  /** Patch bar / page actions handled by the plugin ("init", "load", ...).
   *  `args` travel with it (WRITE: { slot, name }). */
  action(name, args = {}) {
    this._backend.action?.(name, args);
  }

  /** Output scope frames from the plugin: fn(points[] | null). */
  onScope(fn) {
    this._scopeSubs.add(fn);
    return () => this._scopeSubs.delete(fn);
  }

  _applyScope(pts) {
    for (const fn of this._scopeSubs) fn(pts);
  }

  /** Non-parameter state (patch name ...). fn gets the latest now and on every change. */
  onInfo(fn) {
    this._infoSubs.add(fn);
    fn(this._info);
    return () => this._infoSubs.delete(fn);
  }

  _applyInfo(info) {
    this._info = { ...this._info, ...info };
    for (const fn of this._infoSubs) fn(this._info);
  }

  /** Live modulation for display (LFO/env sweeps). Not a parameter value. */
  subscribeMod(key, fn) {
    if (!this._modSubs.has(key)) this._modSubs.set(key, new Set());
    this._modSubs.get(key).add(fn);
    return () => this._modSubs.get(key).delete(fn);
  }

  modOf(key) {
    return this._mod.get(key) ?? 0;
  }

  _applyMod(key, offset) {
    if (this._mod.get(key) === offset) return;
    this._mod.set(key, offset);
    const subs = this._modSubs.get(key);
    if (subs) for (const fn of subs) fn(offset);
  }

  get(key) {
    return this._values.get(key) ?? 0;
  }

  beginGesture(key) {
    this._backend.gesture(key, true);
  }

  endGesture(key) {
    this._flush();                    // make sure the last value lands inside the gesture
    this._backend.gesture(key, false);
  }

  /** UI edit. Local state and subscribers update now; the backend gets at most one send per key per frame. */
  set(key, norm) {
    if (this._values.get(key) === norm) return;
    this._values.set(key, norm);
    this._notify(key, norm, "ui");
    this._pending.set(key, norm);
    if (!this._flushQueued) {
      this._flushQueued = true;
      requestAnimationFrame(() => this._flush());
    }
  }

  subscribe(key, fn) {
    if (!this._subs.has(key)) this._subs.set(key, new Set());
    this._subs.get(key).add(fn);
    return () => this._subs.get(key).delete(fn);
  }

  subscribeAll(fn) {
    this._anySubs.add(fn);
    return () => this._anySubs.delete(fn);
  }

  _flush() {
    this._flushQueued = false;
    for (const [key, norm] of this._pending) this._backend.send(key, norm);
    this._pending.clear();
  }

  /** source: "remote" for live host/Teensy changes, "snapshot" for the full
   *  state sent when the page loads (displays like the LCD ignore those). */
  _applyRemote(key, norm, source = "remote") {
    if (!hasParam(key)) return;      // plugin knows a param this page does not: ignore
    if (this._values.get(key) === norm) return;
    this._values.set(key, norm);
    this._notify(key, norm, source);
  }

  _notify(key, norm, source) {
    const subs = this._subs.get(key);
    if (subs) for (const fn of subs) fn(norm, source);
    for (const fn of this._anySubs) fn(key, norm, source);
  }
}

// -----------------------------------------------------------------------------
// Backend selection. The plugin page sets window.__JUCE__ (JUCE 8 native
// integration), so its presence picks the JUCE backend; a browser with Web MIDI
// gets the Web MIDI backend (H-1); anything else, or ?mock in the URL: mock.
// -----------------------------------------------------------------------------
function pickBackend() {
  if (JuceBackend.available()) return new JuceBackend();
  if (!new URLSearchParams(location.search).has("mock") && WebMidiBackend.available()) return new WebMidiBackend();
  return new MockBackend();
}

/** The single shared bridge instance used by every component. */
export const bridge = new Bridge(pickBackend());
