/** Below this many pixels the frame is just being scrolled past: leave the layout alone. */
const MIN_HEIGHT = 240;
/** Long enough for a scroll or a sliding toolbar to have stopped. */
const SETTLE_MS = 150;

/**
 * Inside a page of another website (cjwoo.net), keep the app to the part of its frame that is on
 * the screen. Google Sites makes the page 100vh tall, and an iPhone counts that without Safari's
 * toolbar, so the frame ends below the screen and the tabs at the bottom would need a scroll.
 *
 * The page around the frame cannot be read from here, but an IntersectionObserver still tells how
 * much of the frame shows. The result goes to --view-top and --view-height in index.css.
 */
export function fitToView() {
  if (window.self === window.top || !("IntersectionObserver" in window)) return;

  const root = document.documentElement;
  root.dataset.embedded = "";
  let last = "";
  let timer = 0;

  const observer = new IntersectionObserver(
    (entries) => {
      const { top, height } = entries[entries.length - 1].intersectionRect;
      const now = `${Math.round(top)} ${Math.round(height)}`;
      if (now === last) return;
      last = now;
      // The keyboard moves the page while someone types: wait until it is gone.
      if (!isTyping()) show(Math.max(0, Math.ceil(top)), Math.floor(height));
      // It only reports at the thresholds, so ask once more for where things came to rest.
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, SETTLE_MS);
    },
    { threshold: Array.from({ length: 101 }, (_, i) => i / 100) },
  );

  function measure() {
    observer.unobserve(root);
    observer.observe(root); // always reports once
  }

  function measureAgain() {
    last = "";
    window.clearTimeout(timer);
    timer = window.setTimeout(measure, SETTLE_MS);
  }

  function show(top: number, height: number) {
    if (height < MIN_HEIGHT) return;
    const isAll = top + height >= window.innerHeight - 1 && top === 0;
    for (const [name, value] of [["--view-top", top], ["--view-height", height]] as const) {
      if (isAll) root.style.removeProperty(name);
      else root.style.setProperty(name, `${value}px`);
    }
  }

  measure();
  window.addEventListener("resize", measureAgain);
  window.addEventListener("focusout", measureAgain);
}

function isTyping(): boolean {
  return document.activeElement?.matches('input[type="search"], input[type="text"]') ?? false;
}
