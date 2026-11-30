// =============================================================================
// keyboard.js — computer-keyboard note entry (standalone plugin only).
//
// Same layout as the RmlUi editor (PluginEditor.cpp semitoneForKey):
//   A W S E D F T G Y H U J K O L   = C C# D D# E F F# G G# A A# B C C# D
//   Z / X  octave down / up   (base note 0..108, starts at middle C = 60)
//   C / V  velocity -10 / +10 (1..127, starts at 100)
//
// WebView2 takes the key presses away from JUCE, so the page catches them and
// sends { t:"note", n, v } over the bridge (v = 0 is note-off). The plugin
// applies them to the processor's MidiKeyboardState, exactly as before.
// Active only when the plugin reports { standalone: true } — in a DAW the
// host provides note input.
// =============================================================================
import { bridge } from "./bridge/bridge.js";

const SEMI = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14 };
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

let enabled = false;
let base = 60;
let velocity = 100;
const held = new Map();            // key -> MIDI note sounding (so octave changes don't strand notes)

/** Tell the LCD what changed (it shows a short message). */
function show(name, value) {
  document.dispatchEvent(new CustomEvent("jt-lcd-message", { detail: { name, value } }));
}

function releaseAll() {
  for (const n of held.values()) bridge.sendNote(n, 0);
  held.clear();
}

bridge.onInfo((info) => {
  enabled = !!info.standalone;
  if (!enabled) releaseAll();
});

document.addEventListener("keydown", (e) => {
  if (!enabled || e.ctrlKey || e.altKey || e.metaKey) return;
  const k = e.key.toLowerCase();

  if (k === "z" || k === "x") {
    base = Math.max(0, Math.min(108, base + (k === "x" ? 12 : -12)));
    show("KEYBOARD OCTAVE", `${NAMES[base % 12]}${Math.floor(base / 12) - 1}`);
    e.preventDefault();
    return;
  }
  if (k === "c" || k === "v") {
    velocity = Math.max(1, Math.min(127, velocity + (k === "v" ? 10 : -10)));
    show("KEYBOARD VELOCITY", String(velocity));
    e.preventDefault();
    return;
  }

  const semi = SEMI[k];
  if (semi === undefined) return;
  e.preventDefault();
  if (e.repeat || held.has(k)) return;          // auto-repeat must not retrigger
  const note = Math.min(127, base + semi);
  held.set(k, note);
  bridge.sendNote(note, velocity);
});

document.addEventListener("keyup", (e) => {
  const k = e.key.toLowerCase();
  const note = held.get(k);
  if (note === undefined) return;
  held.delete(k);
  bridge.sendNote(note, 0);
});

// Window loses focus while a key is down: release everything, no stuck notes.
window.addEventListener("blur", releaseAll);
document.addEventListener("visibilitychange", () => document.hidden && releaseAll());
