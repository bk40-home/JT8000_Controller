// =============================================================================
// jt-lcd.js — the main display (v2, Phase 2 decision D1a).
//
//   <jt-lcd patch="A11 Init"></jt-lcd>
//
// Whole screen = one trace, with text overlaid:
//   OUTPUT   default. Real output of the embedded engine when it is sounding
//            (plugin "jtScope" feed), otherwise a calculated PREVIEW of the
//            patch (osc 1 + osc 2 by the mix balance, softened by the cutoff).
//   OSC 1/2  touching an oscillator control flips the screen to that osc's
//            waveform, full width; it returns to OUTPUT HOLD_MS after the last
//            touch. ▲ / ▼ (and the wheel) are the PATCH selector, except while
//            OSC 1 is being edited, when they step OSC 1's wave.
// The touched control's name and value (with a bar for continuous values)
// sit along the bottom; mode + patch top-left; wave names top-right.
//
// Cost: one canvas, ≤ 256 line segments per frame; the loop pauses while the
// element is off-screen (IntersectionObserver).
// =============================================================================
import { bridge } from "../bridge/bridge.js";
import { param, format, stepCount, hasParam } from "../params.js";

const HOLD_MS = 1600;
const POINTS = 220;               // points for calculated traces
const SCOPE_STALE_MS = 300;       // no scope frame for this long -> PREVIEW

// --- waveform shapes: phase 0..1 -> -1..1 -----------------------------------
const saw = (p) => 2 * (p - Math.floor(p)) - 1;
const tri = (p) => 1 - 4 * Math.abs((p - Math.floor(p)) - 0.5);
const sqr = (p, w = 0.5) => ((p - Math.floor(p)) < w ? 1 : -1);

/** Shape for a wave name from the osc wave list. `t` = seconds, `d` = detune 0..1. */
function shape(name, p, t, d) {
  switch (name) {
    case "SIN": return Math.sin(2 * Math.PI * p);
    case "SAW": case "BLS": case "vSAW": case "BLvSAW": case "JvSAW": return saw(p);
    case "rSAW": case "rBLS": return -saw(p);
    case "SQR": case "BLSQ": return sqr(p);
    case "PLS": case "BLP": return sqr(p, 0.2);
    case "TRI": case "vTRI": case "BLvTRI": case "JvTRI": return tri(p);
    case "JTRIM": return Math.max(-1, Math.min(1, 1.6 * tri(p)));          // clipped tri
    case "S&H": return Math.sin(Math.floor(p * 8) * 12.9898) > 0 ? 0.7 : -0.5;
    case "ARB": return 0.6 * Math.sin(2 * Math.PI * p) + 0.4 * Math.sin(6 * Math.PI * p + 1);
    case "JFBK": return Math.tanh(2.2 * saw(p + 0.15 * Math.sin(2 * Math.PI * p)));
    case "SSAW": {
      // 7 detuned saws; spread grows with detune and slides with time so it beats.
      let s = 0;
      for (let i = -3; i <= 3; i++) s += saw(p * (1 + i * 0.012 * d) + i * 0.37 + t * i * 0.25 * d);
      return s / 3.2;
    }
    default: return saw(p);
  }
}

/** One-pole low-pass over a calculated preview, so CUTOFF visibly softens it. */
function smooth(ys, amount) {
  let y = ys[0];
  for (let i = 0; i < ys.length; i++) ys[i] = y += (ys[i] - y) * amount;
  return ys;
}

const OSCS = {
  osc1: { wave: "osc1.wave", detune: "osc1.supersaw_detune", label: "OSC 1" },
  osc2: { wave: "osc2.wave", detune: "osc2.supersaw_detune", label: "OSC 2" },
};

export class JtLcd extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    this.innerHTML = `
      <div class="lcd">
        <canvas></canvas>
        <div class="lcd-top">
          <span class="lcd-mode">OUTPUT</span>
          <span class="lcd-patch"></span>
        </div>
        <div class="lcd-waves"></div>
        <div class="lcd-readout">
          <span class="lcd-name"></span>
          <span class="lcd-value"></span>
          <div class="lcd-bar"><i></i></div>
        </div>
        <div class="lcd-arrows">
          <button data-d="1" aria-label="Next wave">▲</button>
          <button data-d="-1" aria-label="Previous wave">▼</button>
        </div>
      </div>`;
    this._cv = this.querySelector("canvas");
    this._ctx = this._cv.getContext("2d");
    this._mode = this.querySelector(".lcd-mode");
    this._waves = this.querySelector(".lcd-waves");
    this._readout = this.querySelector(".lcd-readout");
    this._name = this.querySelector(".lcd-name");
    this._value = this.querySelector(".lcd-value");
    this._bar = this.querySelector(".lcd-bar i");
    this.querySelector(".lcd-patch").textContent = this.getAttribute("patch") ?? "INIT";
    this._trace = getComputedStyle(this).getPropertyValue("--lcd-trace").trim() || "#39d0e6";

    this._view = "output";        // "output" | "osc1" | "osc2"
    this._scope = null;           // latest scope points from the plugin
    this._scopeAt = 0;            // time of the latest scope frame
    this._gain = 1;               // smoothed auto-gain for the scope

    // ▲▼ / wheel: while editing OSC 1 they step OSC 1's wave; otherwise they
    // are the patch selector (Kris 27 Nov). Patch select needs the engine's
    // performance store — planned (see juce-ui/web-ui-patch-store proposal);
    // until then it says so instead of doing something else.
    const step = (d) => {
      if (this._view !== "osc1") {
        this.showText("PATCH SELECT", d > 0 ? "NEXT ▸ (soon)" : "◂ PREV (soon)");
        return;
      }
      const key = OSCS.osc1.wave;
      const n = stepCount(param(key));
      const idx = Math.round(bridge.get(key) * (n - 1));
      bridge.beginGesture(key);
      bridge.set(key, ((idx + d + n) % n) / (n - 1));
      bridge.endGesture(key);
    };
    this.querySelectorAll(".lcd-arrows button").forEach((b) =>
      b.addEventListener("click", () => step(Number(b.dataset.d))));
    this.querySelector(".lcd").addEventListener("wheel", (e) => {
      e.preventDefault();
      step(e.deltaY < 0 ? 1 : -1);
    }, { passive: false });

    // Touched params (not the load snapshot) drive the view and readout.
    this._unsub = bridge.subscribeAll((key, norm, source) => {
      if (source === "snapshot") { this.updateWaves(); return; }
      this.showParam(key, norm);
    });
    // Short messages from elsewhere (keyboard octave / velocity).
    this._onMsg = (e) => this.showText(e.detail.name, e.detail.value);
    document.addEventListener("jt-lcd-message", this._onMsg);
    // Patch name from the plugin.
    this._unsubInfo = bridge.onInfo((info) => {
      if (info.patch) this.querySelector(".lcd-patch").textContent = info.patch;
    });
    // Real output from the plugin (null = engine stopped sounding).
    this._unsubScope = bridge.onScope((pts) => {
      this._scope = pts;
      this._scopeAt = pts ? performance.now() : 0;
    });

    this.setView("output");
    this.updateWaves();

    this._visible = true;
    this._io = new IntersectionObserver(([e]) => {
      this._visible = e.isIntersecting;
      if (this._visible) this.loop();
    });
    this._io.observe(this);
    this.loop();
  }

  disconnectedCallback() {
    this._unsub?.();
    this._unsubInfo?.();
    this._unsubScope?.();
    document.removeEventListener("jt-lcd-message", this._onMsg);
    this._io?.disconnect();
    this._visible = false;
  }

  // --- view / text -----------------------------------------------------------
  setView(view) {
    this._view = view;
    this.classList.toggle("osc-view", view !== "output");
    this.updateMode();
    this.updateWaves();
  }

  updateMode() {
    if (this._view !== "output") this._mode.textContent = OSCS[this._view].label;
    else this._mode.textContent = this.scopeLive() ? "OUTPUT" : "PREVIEW";
  }

  /** Wave names top-right: the osc in view, or both in OUTPUT. */
  updateWaves() {
    const w = (osc) => format(param(OSCS[osc].wave), bridge.get(OSCS[osc].wave));
    this._waves.textContent = this._view === "output"
      ? `${w("osc1")} · ${w("osc2")}`
      : w(this._view);
  }

  /** Back to OUTPUT after the last touch. */
  holdThenOutput() {
    clearTimeout(this._t);
    this._t = setTimeout(() => {
      this._readout.classList.remove("on");
      this.setView("output");
    }, HOLD_MS);
  }

  showParam(key, norm) {
    if (!hasParam(key)) return;
    const p = param(key);
    // Oscillator controls flip the screen to that oscillator.
    const osc = key.startsWith("osc1.") ? "osc1" : key.startsWith("osc2.") ? "osc2" : null;
    if (osc) this.setView(osc); else if (this._view !== "output") this.setView("output");
    this.updateWaves();

    this._name.textContent = p.name.toUpperCase();
    this._value.textContent = format(p, norm);
    const isList = p.type === "select" || p.type === "toggle";
    this._bar.parentElement.hidden = isList;
    if (!isList) this._bar.style.width = `${(norm * 100).toFixed(1)}%`;
    this._readout.classList.add("on");
    this.holdThenOutput();
  }

  showText(name, value) {
    this._name.textContent = name;
    this._value.textContent = value;
    this._bar.parentElement.hidden = true;
    this._readout.classList.add("on");
    this.holdThenOutput();
  }

  scopeLive() {
    return !!this._scope && performance.now() - this._scopeAt < SCOPE_STALE_MS;
  }

  // --- drawing ---------------------------------------------------------------
  loop() {
    if (!this._visible || this._raf) return;
    this._raf = requestAnimationFrame((ts) => {
      this._raf = 0;
      this.draw(ts / 1000);
      this.loop();
    });
  }

  /** Points -1..1 for the current view. */
  tracePoints(t) {
    const wave = (osc) => format(param(OSCS[osc].wave), bridge.get(OSCS[osc].wave));
    const det = (osc) => bridge.get(OSCS[osc].detune);
    const scroll = t * 0.15;
    const cycles = 2.5;

    if (this._view !== "output") {
      const name = wave(this._view), d = det(this._view);
      return Array.from({ length: POINTS + 1 }, (_, i) =>
        shape(name, (i / POINTS) * cycles + scroll, t, d));
    }

    if (this.scopeLive()) {
      // Real output: auto-gain so quiet patches still fill the screen.
      const pts = this._scope;
      let peak = 0;
      for (const v of pts) peak = Math.max(peak, Math.abs(v));
      const target = peak > 0.001 ? 0.9 / Math.max(peak, 0.05) : this._gain;
      this._gain += (target - this._gain) * 0.2;
      return pts.map((v) => v * this._gain);
    }

    // PREVIEW: osc 1 + osc 2 by the mix balance, softened by the cutoff.
    const n1 = wave("osc1"), n2 = wave("osc2"), d1 = det("osc1"), d2 = det("osc2");
    const bal = bridge.get("mix.balance");                // 0 = osc 1 ... 1 = osc 2
    const ys = Array.from({ length: POINTS + 1 }, (_, i) => {
      const ph = (i / POINTS) * cycles + scroll;
      return (1 - bal) * shape(n1, ph, t, d1) + bal * shape(n2, ph, t, d2);
    });
    const cut = bridge.get("filter.cutoff");
    return smooth(ys, 0.08 + 0.92 * cut * cut);
  }

  draw(t) {
    const cv = this._cv, ctx = this._ctx;
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth, h = cv.clientHeight;
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (this._view === "output") this.updateMode();        // OUTPUT <-> PREVIEW

    const ys = this.tracePoints(t);
    const mid = h * 0.52, amp = h * 0.3, last = ys.length - 1;
    ctx.beginPath();
    for (let i = 0; i <= last; i++) {
      const x = (i / last) * w;
      const y = mid - amp * Math.max(-1.2, Math.min(1.2, ys[i]));
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.lineJoin = "round";
    ctx.strokeStyle = this._trace;
    ctx.globalAlpha = 0.25; ctx.lineWidth = 5; ctx.stroke();
    ctx.globalAlpha = 1;    ctx.lineWidth = 1.4; ctx.stroke();

    // Fade the edges into the glass.
    const g = ctx.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, "rgba(5,8,12,1)"); g.addColorStop(0.06, "rgba(5,8,12,0)");
    g.addColorStop(0.94, "rgba(5,8,12,0)"); g.addColorStop(1, "rgba(5,8,12,1)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
}
customElements.define("jt-lcd", JtLcd);
