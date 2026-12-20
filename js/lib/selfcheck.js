// Width self-check for ?selfcheck=1 (used by tools/shot.mjs). Only runs when called.
// .app has overflow:hidden, so document scrollWidth alone can never show overflow:
// this walks every element instead and reports any that stick out of the viewport.

function describe(el) {
  let s = el.tagName.toLowerCase();
  if (el.id) s += `#${el.id}`;
  for (const c of el.classList) s += `.${c}`;
  return s;
}

/**
 * True for a decorative shape: inside an aria-hidden="true" box AND without any text. A box with
 * text is content even when it is hidden from screen readers, so aria-hidden cannot quiet the check.
 */
function decorative(el) {
  return !!el.closest('[aria-hidden="true"]') && !String(el.textContent ?? '').trim();
}

/**
 * True when the element sits in a box that is MEANT to scroll sideways (tables: .tbl-wrap, or any
 * box marked data-scroll-x) and that box itself is inside the viewport. Other scrolling boxes (the
 * question sheet, dialogs) are not exempt: something sticking out there is a layout bug.
 */
function inScroller(el, vw) {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const ox = getComputedStyle(p).overflowX;
    if (ox === 'auto' || ox === 'scroll') {
      if (!p.matches('.tbl-wrap, [data-scroll-x]')) return false;
      const r = p.getBoundingClientRect();
      return r.left >= -0.5 && r.right <= vw + 0.5;
    }
  }
  return false;
}

/** Elements whose box goes past the left or right edge of the viewport. */
export function overflowing() {
  const vw = window.innerWidth;
  const out = [];
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    if (r.right <= vw + 0.5 && r.left >= -0.5) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'contents') continue;
    if (decorative(el) || inScroller(el, vw)) continue;
    out.push(`${describe(el)} [${Math.round(r.left)}..${Math.round(r.right)}]`);
  }
  return out;
}

/** Keeps document.title = 'W:<scrollWidth>/<innerWidth> O:<overflowing count>'. */
export function startSelfcheck() {
  window.__overflowing = overflowing;
  const tick = () => {
    document.title = `W:${document.documentElement.scrollWidth}/${window.innerWidth} O:${overflowing().length}`;
  };
  tick();
  setInterval(tick, 300);
}
