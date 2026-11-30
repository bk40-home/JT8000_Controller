// =============================================================================
// jt-combo.js — selector for long option lists (waveforms, filter types).
//
//   <jt-combo param="osc1.wave" width="96" noarrows></jt-combo>
//   noarrows hides the step arrows (narrow spaces; wheel / popup still work).
//
// A small recessed display window with step arrows either side. Click the
// window for a popup list; wheel / arrow keys step. The popup lives on
// document.body so a section's overflow can never clip it.
// =============================================================================
import { JtControl } from "./jt-control.js";

let openPopup = null;              // only one popup at a time, page-wide

function closePopup() {
  openPopup?.remove();
  openPopup = null;
}
document.addEventListener("pointerdown", (e) => {
  if (openPopup && !openPopup.contains(e.target)) closePopup();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closePopup();
});

export class JtCombo extends JtControl {
  build() {
    this.classList.add("jt-ctl");
    const w = this.getAttribute("width");
    if (w) this.style.setProperty("--combo-w", `${w}px`);
    if (this.hasAttribute("noarrows")) this.classList.add("noarrows");
    this.innerHTML = `
      <div class="jt-legend">${this.legend}</div>
      <div class="combo">
        <button class="combo-step" data-dir="-1" aria-label="Previous">◂</button>
        <div class="combo-window" tabindex="0" role="listbox" aria-label="${this.p.name}">
          <span class="combo-text"></span>
        </div>
        <button class="combo-step" data-dir="1" aria-label="Next">▸</button>
      </div>`;
    this._text = this.querySelector(".combo-text");
    const win = this.querySelector(".combo-window");

    this.querySelectorAll(".combo-step").forEach((b) =>
      b.addEventListener("click", () => {
        if (this.disabled) return;
        this.commit(this._norm + Number(b.dataset.dir) * this.nudge);
      })
    );
    win.addEventListener("click", () => !this.disabled && this.showPopup(win));
    this.enableNudge(win);
  }

  showPopup(anchor) {
    closePopup();
    const n = this.steps;
    const cur = Math.round(this._norm * (n - 1));
    const list = document.createElement("ul");
    list.className = "combo-popup";
    this.p.options.forEach((name, i) => {
      const li = document.createElement("li");
      li.textContent = name;
      if (i === cur) li.className = "current";
      li.addEventListener("click", () => {
        this.commit(i / (n - 1));
        closePopup();
      });
      list.appendChild(li);
    });
    // Page coordinates: below the window, kept on-screen.
    const r = anchor.getBoundingClientRect();
    list.style.left = `${r.left + scrollX}px`;
    list.style.top = `${r.bottom + scrollY + 4}px`;
    list.style.minWidth = `${r.width}px`;
    document.body.appendChild(list);
    list.querySelector(".current")?.scrollIntoView({ block: "nearest" });
    openPopup = list;
  }

  render(norm) {
    this._norm = norm;
    this._text.textContent = this.valueText(norm);
  }
}
customElements.define("jt-combo", JtCombo);
