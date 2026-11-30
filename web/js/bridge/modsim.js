// =============================================================================
// modsim.js — on-screen modulation display (signed off: O-5 = b).
//
// The UI calculates LFO movement itself from the patch values, so no extra
// MIDI traffic is needed. Runs on every backend (mock in the browser, JUCE in
// the plugin). Display only: offsets are normalised (-1..1) and never written
// to parameters.
//
//   LFO 1  per-destination depth knobs (lfo1.pitch_depth / filter_depth / pwm_depth / amp_depth)
//   LFO 2  one routed destination (lfo2.destination) scaled by lfo2.depth
//
// Phase is free-running (the UI cannot see the engine's LFO phase), so the
// sweep shows rate, shape and depth, not the exact position.
// Cost: two LFOs + a handful of control updates per animation frame, and the
// browser pauses requestAnimationFrame when the page is hidden.
// =============================================================================
import { param, toEng } from "../params.js";

/** Destination -> controls that show the sweep. Order matches lfoN.destination. */
const DEST = {
  pitch:  ["osc1.fine_tune", "osc2.fine_tune"],
  filter: ["filter.cutoff"],
  pwm:    ["osc2.shape_dc"],
  amp:    ["master.volume"],
};
const DEST_ORDER = [null, "pitch", "filter", "pwm", "amp"];
const ALL_KEYS = [...new Set(Object.values(DEST).flat())];
const DISPLAY_SCALE = 0.5;          // full depth = ±0.5 of the control's travel

/** One LFO's phase and output, -1..1, for waveform index 0..5. */
class Lfo {
  constructor(prefix) { this.p = prefix; this.phase = Math.random(); this.sh = 0; }
  step(b, dt) {
    const hz = toEng(param(`${this.p}.freq`), b.get(`${this.p}.freq`));
    const prev = this.phase;
    this.phase = (this.phase + hz * dt) % 1;
    const ph = this.phase;
    switch (Math.round(b.get(`${this.p}.waveform`) * 5)) {
      case 0: return Math.sin(2 * Math.PI * ph);
      case 1: return 1 - 4 * Math.abs(ph - 0.5);
      case 2: return 2 * ph - 1;
      case 3: return ph < 0.5 ? 1 : -1;
      case 4: if (ph < prev) this.sh = Math.random() * 2 - 1; return this.sh;   // S&H
      default: return Math.random() * 2 - 1;                                     // NOISE
    }
  }
}

/**
 * Start the display simulation. `onMod(key, offset)` is the bridge's mod input.
 * Returns a stop function.
 */
export function startModSim(bridge, onMod) {
  const lfo1 = new Lfo("lfo1");
  const lfo2 = new Lfo("lfo2");
  let last = performance.now();
  let running = true;

  const tick = (now) => {
    if (!running) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;

    const v1 = lfo1.step(bridge, dt);
    const v2 = lfo2.step(bridge, dt);
    const sum = new Map(ALL_KEYS.map((k) => [k, 0]));
    const add = (dest, amt) => { for (const k of DEST[dest]) sum.set(k, sum.get(k) + amt); };

    // LFO 1: every destination has its own depth knob.
    for (const dest of Object.keys(DEST)) add(dest, v1 * bridge.get(`lfo1.${dest}_depth`));
    // LFO 2: one routed destination, one depth.
    const d2 = DEST_ORDER[Math.round(bridge.get("lfo2.destination") * 4)];
    if (d2) add(d2, v2 * bridge.get("lfo2.depth"));

    for (const [k, v] of sum) onMod(k, Math.max(-1, Math.min(1, v * DISPLAY_SCALE)));
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return () => { running = false; };
}
