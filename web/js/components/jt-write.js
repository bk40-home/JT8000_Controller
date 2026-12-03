// =============================================================================
// jt-write.js — WRITE: store the current sound into one of the 64 slots
// (patch store Phase 3a, P5).
//
//   <jt-write></jt-write>      one per page; panel.js opens it from the patch bar
//
// Shows the 64 slots (number + name, from the plugin's "jtInfo" names), the
// current slot preselected, and a 16-character name field. Writing over a
// slot other than the current one asks first ("REPLACE 12 PAD WARM?" — a
// second press of the button confirms). The write itself is the plugin's:
// bridge.action("write", { slot, name }) -> the Teensy's STORE (JtXfer 7F).
// Esc or a click outside closes it without writing.
// =============================================================================
import { bridge } from "../bridge/bridge.js";

const SLOTS = 64;
const two = (n) => String(n).padStart(2, "0");

export class JtWrite extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    this.hidden = true;
    this.innerHTML = `
      <div class="jw-back"></div>
      <div class="jw-box" role="dialog" aria-modal="true" aria-label="Write">
        <h2 class="jw-title">WRITE</h2>
        <label class="jw-name">NAME <input maxlength="16" spellcheck="false" autocomplete="off"></label>
        <div class="jw-grid"></div>
        <div class="jw-foot">
          <span class="jw-msg"></span>
          <button class="hw-btn jw-cancel">CANCEL</button>
          <button class="hw-btn jw-ok">WRITE</button>
        </div>
      </div>`;
    this._grid = this.querySelector(".jw-grid");
    this._input = this.querySelector("input");
    this._msg = this.querySelector(".jw-msg");
    this._ok = this.querySelector(".jw-ok");
    this._slots = [];
    for (let i = 0; i < SLOTS; i++) {
      const b = document.createElement("button");
      b.className = "jw-slot";
      b.innerHTML = `<b>${two(i + 1)}</b><span></span>`;
      b.addEventListener("click", () => this.pick(i));
      b.addEventListener("dblclick", () => { this.pick(i); this.confirm(); });
      this._grid.appendChild(b);
      this._slots.push(b);
    }
    this.querySelector(".jw-back").addEventListener("click", () => this.close());
    this.querySelector(".jw-cancel").addEventListener("click", () => this.close());
    this._ok.addEventListener("click", () => this.confirm());
    this._input.addEventListener("keydown", (e) => { if (e.key === "Enter") this.confirm(); });
    this._onKey = (e) => { if (e.key === "Escape" && !this.hidden) this.close(); };
    document.addEventListener("keydown", this._onKey);
    this._unsub = bridge.onInfo((info) => { this._info = info; if (!this.hidden) this.refresh(); });
  }

  disconnectedCallback() {
    this._unsub?.();
    document.removeEventListener("keydown", this._onKey);
  }

  /** Open with the current slot and name preselected. */
  open() {
    const info = this._info ?? {};
    this._sel = info.slot >= 0 ? info.slot : 0;
    this._input.value = (info.patch ?? "").slice(0, 16);
    this._armed = false;
    this.hidden = false;
    this.refresh();
    this._slots[this._sel]?.scrollIntoView({ block: "nearest" });
    this._input.focus();
    this._input.select();
  }

  close() { this.hidden = true; }

  pick(i) {
    this._sel = i;
    this._armed = false;
    this.refresh();
  }

  nameOf(i) { return this._info?.names?.[i] ?? ""; }

  refresh() {
    const cur = this._info?.slot ?? -1;
    this._slots.forEach((b, i) => {
      b.querySelector("span").textContent = this.nameOf(i) || "—";
      b.classList.toggle("sel", i === this._sel);
      b.classList.toggle("cur", i === cur);
    });
    const link = this._info?.link;
    if (link === "none") this._msg.textContent = "NO TEENSY — choose its MIDI output";
    else if (this._armed) this._msg.textContent = `REPLACE ${two(this._sel + 1)} ${this.nameOf(this._sel)}?`;
    else this._msg.textContent = link === "busy" ? "TEENSY INPUT IN USE — names not read" : "";
    this._ok.textContent = this._armed ? "REPLACE" : "WRITE";
    this._ok.disabled = link === "none";
  }

  /** Write, asking first when it replaces another slot than the current one. */
  confirm() {
    if (this._info?.link === "none") return;
    const cur = this._info?.slot ?? -1;
    const named = this.nameOf(this._sel) !== "";
    if (this._sel !== cur && named && !this._armed) {
      this._armed = true;
      this.refresh();
      return;
    }
    bridge.action("write", { slot: this._sel, name: this._input.value.trim() });
    document.dispatchEvent(new CustomEvent("jt-lcd-message", {
      detail: { name: "WRITE", value: `${two(this._sel + 1)} ${this._input.value.trim()}` },
    }));
    this.close();
  }
}
customElements.define("jt-write", JtWrite);
