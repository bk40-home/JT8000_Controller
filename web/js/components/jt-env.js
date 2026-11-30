// =============================================================================
// jt-env.js — live envelope shape, drawn from the envelope's own params.
//
//   <jt-env prefix="env_amp"></jt-env>
//
// Reads <prefix>.attack/decay/sustain/release and the *_curve slopes. Segment
// widths follow the NORMALISED times (the faders are log), so the drawing
// moves the way the faders feel. Redraws at most once per frame.
// =============================================================================
import { bridge } from "../bridge/bridge.js";
import { param, toEng } from "../params.js";

const W = 240, H = 96, PAD = 6;
const SUSTAIN_HOLD = 0.18;         // fraction of width for the held sustain
const PARTS = ["attack", "attack_curve", "decay", "decay_curve", "sustain", "release", "release_curve"];

/** Curved segment as a polyline. slope 1 = straight; >1 bows one way, <1 the other. */
function seg(x0, y0, x1, y1, slope, n = 24) {
  let d = "";
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const k = Math.pow(t, slope);
    d += ` L${(x0 + (x1 - x0) * t).toFixed(1)},${(y0 + (y1 - y0) * k).toFixed(1)}`;
  }
  return d;
}

export class JtEnv extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    const prefix = this.getAttribute("prefix");
    this._keys = Object.fromEntries(PARTS.map((s) => [s, `${prefix}.${s}`]));
    this.innerHTML = `
      <svg class="env" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <path class="env-grid" d="M0,${H / 2} H${W} M${W / 4},0 V${H} M${W / 2},0 V${H} M${(3 * W) / 4},0 V${H}"/>
        <path class="env-fill"/>
        <path class="env-line"/>
      </svg>`;
    this._fill = this.querySelector(".env-fill");
    this._line = this.querySelector(".env-line");
    this._unsubs = Object.values(this._keys).map((k) => bridge.subscribe(k, () => this.queue()));
    this.draw();
  }

  disconnectedCallback() {
    this._unsubs?.forEach((u) => u());
  }

  queue() {
    if (this._queued) return;
    this._queued = true;
    requestAnimationFrame(() => {
      this._queued = false;
      this.draw();
    });
  }

  draw() {
    const v = (s) => bridge.get(this._keys[s]);                 // normalised
    const e = (s) => toEng(param(this._keys[s]), v(s));         // engineering
    const span = W - 2 * PAD;
    const timeW = span * (1 - SUSTAIN_HOLD);

    // Share the non-sustain width between A, D, R by their normalised times.
    const a = v("attack"), d = v("decay"), r = v("release");
    const total = Math.max(0.05, a + d + r);
    const xa = PAD + timeW * (a / total);
    const xd = xa + timeW * (d / total);
    const xs = xd + span * SUSTAIN_HOLD;
    const xr = W - PAD;
    const top = PAD, bot = H - PAD;
    const ys = bot - (bot - top) * v("sustain");

    // Attack rises 0 -> 1: invert the slope so "curve > 1" bows outward like the engine.
    const path =
      `M${PAD},${bot}` +
      seg(PAD, bot, xa, top, 1 / e("attack_curve")) +
      seg(xa, top, xd, ys, e("decay_curve")) +
      ` L${xs.toFixed(1)},${ys.toFixed(1)}` +
      seg(xs, ys, xr, bot, e("release_curve"));

    this._line.setAttribute("d", path);
    this._fill.setAttribute("d", `${path} L${xr},${bot} Z`);
  }
}
customElements.define("jt-env", JtEnv);
