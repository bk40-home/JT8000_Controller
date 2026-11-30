// =============================================================================
// gallery.js — gallery-only helpers: token swatches and a remote-change test.
// Not used by the plugin page.
// =============================================================================
import { bridge } from "./bridge/bridge.js";

const SWATCHES = [
  "--panel", "--panel-line", "--case", "--print", "--print-dim", "--tab",
  "--value", "--value-hot", "--knob-2", "--button-1", "--led-on", "--lcd-glass", "--lcd-trace",
];

const box = document.querySelector(".g-swatches");
const css = getComputedStyle(document.documentElement);
box.innerHTML = SWATCHES.map((t) => `
  <div class="g-swatch">
    <div style="background:var(${t})"></div>
    <code>${t}</code><code>${css.getPropertyValue(t).trim()}</code>
  </div>`).join("");

// Pretend the host / Teensy moved three controls — they must follow.
document.getElementById("g-remote").addEventListener("click", () => {
  const be = bridge._backend;
  be.simulateRemote("filter.cutoff", Math.random());
  be.simulateRemote("env_amp.attack", Math.random());
  be.simulateRemote("osc1.wave", Math.floor(Math.random() * 22) / 21);
});
