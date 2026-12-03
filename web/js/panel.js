// =============================================================================
// panel.js — panel page glue: scale the fixed canvas to the window, and (mock
// backend only) load a demo state so the display and modulation are alive.
// =============================================================================
import { bridge } from "./bridge/bridge.js";
import { param, toNorm } from "./params.js";
import "./keyboard.js";                          // computer-keyboard notes (standalone)

const DESIGN_W = 1440, DESIGN_H = 490;
const canvas = document.getElementById("canvas");
const stage = canvas.parentElement;

const ext = document.getElementById("ext");
const extStage = ext.parentElement;
const extBtn = document.getElementById("ext-toggle");

/** Scale both canvases to the stage width (never wider than 1:1.5).
 *  Skips sub-pixel changes so a resize can never feed back into itself. */
let lastScale = 0;
function fit() {
  let s = Math.min(1.5, stage.clientWidth / DESIGN_W);
  // In the plugin with EXTENDED closed, also fit the height, so the panel can
  // never be a few pixels taller than the window (fractional DPI rounding).
  if (document.documentElement.classList.contains("in-plugin") && extStage.hidden)
    s = Math.min(s, window.innerHeight / DESIGN_H);
  if (Math.abs(s - lastScale) * DESIGN_W < 0.5 && extStage.hidden === fit.extHidden) return;
  lastScale = s;
  fit.extHidden = extStage.hidden;
  canvas.style.transform = `scale(${s})`;
  stage.style.height = `${DESIGN_H * s}px`;
  ext.style.transform = `scale(${s})`;
  extStage.style.height = extStage.hidden ? "" : `${ext.offsetHeight * s}px`;
}
new ResizeObserver(fit).observe(stage);
window.addEventListener("resize", fit);            // height changes (plugin window)
fit();

// Extended panel tabs: one page visible at a time; the last tab is remembered
// for this viewer (best effort — storage may be unavailable).
const tabs = [...document.querySelectorAll(".ext-tab")];
const pages = [...document.querySelectorAll(".ext-page")];
function showPage(name) {
  if (!pages.some((p) => p.dataset.page === name)) name = pages[0]?.dataset.page;
  for (const p of pages) p.hidden = p.dataset.page !== name;
  for (const t of tabs) {
    const on = t.dataset.page === name;
    t.setAttribute("aria-selected", String(on));
    t.querySelector("jt-led").toggleAttribute("on", on);
  }
  try { localStorage.setItem("jt.extPage", name); } catch {}
  fit.extHidden = undefined;                       // force a refit: page height changed
  fit();
}
tabs.forEach((t) => t.addEventListener("click", () => showPage(t.dataset.page)));
let savedPage = null;
try { savedPage = localStorage.getItem("jt.extPage"); } catch {}
showPage(savedPage ?? "ARP");

// Patch bar buttons -> plugin actions (no-ops in the browser mock).
// LIBRARY (Library L1) is a page of its own: web/library.html (fm1-kit's library
// page with the JT adapter); its PANEL button comes back here.
document.querySelectorAll(".patch-bar [data-action]").forEach((b) =>
  b.addEventListener("click", () => {
    if (b.dataset.action === "library") { location.href = "library.html"; return; }
    bridge.action(b.dataset.action);
  }));
// WRITE opens the slot list on the page (patch store Phase 3a, P5).
document.querySelector('.patch-bar [data-ui="write"]')?.addEventListener("click", () =>
  document.querySelector("jt-write")?.open());

// EXTENDED button: show/hide the JT-only controls below the main panel.
extBtn.addEventListener("click", () => {
  extStage.hidden = !extStage.hidden;
  document.documentElement.classList.toggle("ext-open", !extStage.hidden);
  extBtn.setAttribute("aria-expanded", String(!extStage.hidden));
  extBtn.querySelector("jt-led").toggleAttribute("on", !extStage.hidden);
  fit();
  if (!extStage.hidden) extStage.scrollIntoView({ behavior: "smooth", block: "nearest" });
});

const be = bridge._backend;

// Inside the plugin: no hint line, page background matches the window.
if (!be.simulateRemote) {
  document.body.classList.add("in-plugin");
  document.documentElement.classList.add("in-plugin");
  fit();
}

// Demo state for the mock: super-saw with some detune, LFO 1 sweeping the
// filter, LFO 2 slowly wobbling pitch.
if (be.simulateRemote) {
  const eng = (k, v) => be.simulateRemote(k, toNorm(param(k), v));
  eng("osc1.wave", param("osc1.wave").options.indexOf("SSAW"));
  eng("osc1.supersaw_detune", 0.45);
  eng("osc1.supersaw_mix", 0.8);
  eng("filter.cutoff", 1800);
  eng("filter.resonance", 0.35);
  eng("lfo1.freq", 0.8);
  eng("lfo1.filter_depth", 0.45);
  eng("lfo2.freq", 4.5);
  eng("lfo2.depth", 0.12);
  eng("lfo2.destination", 1);              // Pitch
  eng("env_amp.decay", 400);
  eng("env_amp.sustain", 0.7);
  eng("env_amp.release", 300);
  eng("env_filter.decay", 250);
  eng("env_filter.sustain", 0.3);
  eng("fx.delay_mix", 0.25);
  eng("reverb.mix", 0.3);
}
