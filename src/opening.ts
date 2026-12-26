import { setIcon } from "obsidian";
import { disc, draw, Item } from "./item";
import { isPrint, KIND } from "./kinds";
import { small, t } from "./words";

/** The small window with details that the first press shows. */
export class Peek {
  private box: HTMLElement;
  private stop = new AbortController();

  constructor(private el: HTMLElement, i: Item, open: () => void) {
    const doc = el.ownerDocument;
    const win = doc.defaultView ?? window;
    const box = (this.box = doc.body.createDiv("raf-peek"));
    box.createDiv({ cls: "raf-peek-title", text: i.title });
    if (i.by) box.createDiv({ cls: "raf-peek-by", text: i.by });
    if (i.facts) box.createDiv({ cls: "raf-peek-facts", text: i.facts });
    if (i.copies && i.copies > 1) box.createSpan({ cls: "raf-tag is-double", text: t`Duplicate: ${i.copies} copies` });
    if (i.stock !== undefined) box.createDiv({ cls: "raf-peek-status", text: [i.tag, t`${i.stock} in stock`].filter(Boolean).join(" · ") });
    if (i.rating) {
      const stars = box.createDiv({ cls: "raf-stars", attr: { "aria-label": t`${i.rating} of 5` } });
      for (let n = 1; n <= 5; n++) setIcon(stars.createSpan(`raf-star${n <= i.rating ? " is-on" : ""}`), "star");
    }
    const status = i.read > 0 && i.read < 1 ? `${t(i.status)} · ${Math.round(i.read * 100)}%` : t(i.status);
    if (status) box.createDiv({ cls: "raf-peek-status", text: status });
    const button = box.createEl("button", { cls: "mod-cta", text: t`Open ${small(t(KIND[i.kind].one))}` });
    button.addEventListener("click", open);

    el.addClass("is-picked");
    // Beside the item, never over it: the second press needs to reach it.
    const at = el.getBoundingClientRect();
    const { width, height } = box.getBoundingClientRect();
    const below = at.bottom + 12 + height < win.innerHeight - 8;
    const left = Math.max(8, Math.min(win.innerWidth - width - 8, at.left + at.width / 2 - width / 2));
    box.setCssProps({ "--raf-x": `${left}px`, "--raf-y": `${below ? at.bottom + 12 : Math.max(8, at.top - height - 16)}px` });

    const { signal } = this.stop;
    const inside = (e: Event) => box.contains(e.target as Node) || el.contains(e.target as Node);
    doc.addEventListener("pointerdown", (e) => inside(e) || this.close(), { signal, capture: true });
    doc.addEventListener("keydown", (e) => e.key === "Escape" && this.close(), { signal });
    el.closest(".raf-shelf")?.addEventListener("scroll", () => this.close(), { signal, passive: true });
    win.addEventListener("resize", () => this.close(), { signal });
  }

  on(el: HTMLElement): boolean {
    return this.el === el && !this.stop.signal.aborted;
  }

  close(): void {
    this.stop.abort();
    this.el.removeClass("is-picked");
    this.box.remove();
  }
}

const EASE = "cubic-bezier(0.3, 0.7, 0.2, 1)";

/** Takes something off the shelf, turns it to face you, opens it, and moves into its page. A tap skips ahead. */
export async function playOpening(from: HTMLElement, i: Item, open: () => Promise<void>): Promise<void> {
  const doc = from.ownerDocument;
  const win = doc.defaultView ?? window;
  if (win.matchMedia("(prefers-reduced-motion: reduce)").matches || doc.querySelector(".raf-open")) return open();

  const start = from.getBoundingClientRect();
  const overlay = doc.body.createDiv("raf-open");
  try {
    const shade = overlay.createDiv("raf-open-shade");
    const stage = overlay.createDiv("raf-open-stage");
    const { w, h, lid, moving } = build(stage, i, win);
    const x = start.left + start.width / 2 - win.innerWidth / 2;
    const y = start.top + start.height / 2 - win.innerHeight / 2;
    const spine = from.hasClass("raf-spine");
    from.addClass("is-out");

    let skipped = false;
    overlay.addEventListener("click", () => {
      skipped = true;
      overlay.getAnimations({ subtree: true }).forEach((a) => a.finish());
    });
    const play = (el: HTMLElement, frames: Keyframe[], duration: number, o: KeyframeAnimationOptions = {}) =>
      el.animate(frames, { duration: skipped ? 0 : duration, easing: EASE, fill: "both", ...o, delay: skipped ? 0 : o.delay }).finished;

    const facing = "translate3d(0, 0, 0) scale(1) rotateX(6deg) rotateY(-24deg)";
    await Promise.all([
      play(shade, [{ opacity: 0 }, { opacity: 1 }], 450),
      play(stage, [{ transform: `translate3d(${x}px, ${y}px, 0) scale(${start.height / h}) rotateX(0deg) rotateY(${spine ? 80 : 0}deg)` }, { transform: facing }], 620),
    ]);
    // An open book is twice as wide, so it moves over to stay in the middle.
    const spread = i.shape === "vinyl" ? "translate3d(-22%, 0, 0) scale(1) rotateX(6deg) rotateY(0deg)" : `translate3d(${w / 2}px, 0, 0) scale(1) rotateX(10deg) rotateY(0deg)`;
    await Promise.all([
      play(stage, [{ transform: facing }, { transform: spread }], 800),
      ...(lid ? [play(lid, [{ transform: "translateZ(4px) rotateY(0deg)" }, { transform: "translateZ(4px) rotateY(-176deg)" }], 800)] : []),
      ...moving(play),
    ]);
    await open();
    await Promise.all([
      play(stage, [{ transform: spread, opacity: 1 }, { transform: `translate3d(${i.shape === "vinyl" ? "-40%" : "0"}, 0, 0) scale(2.4) rotateX(0deg) rotateY(0deg)`, opacity: 0 }], 420, { easing: "ease-in" }),
      play(shade, [{ opacity: 1 }, { opacity: 0 }], 420, { easing: "ease-in" }),
    ]);
  } finally {
    overlay.remove();
    from.removeClass("is-out");
  }
}

type Play = (el: HTMLElement, frames: Keyframe[], duration: number, o?: KeyframeAnimationOptions) => Promise<unknown>;

/** Builds the item so that it can be opened. `moving` plays what is inside. */
function build(stage: HTMLElement, i: Item, win: Window): { w: number; h: number; lid?: HTMLElement; moving: (play: Play) => Promise<unknown>[] } {
  // Drawn once to measure its shape, then as large as fits when it lies open.
  stage.setCssProps({ "--raf-size": "100px" });
  const look = { ...i, read: 0 };
  const probe = stage.createDiv("raf-open-front");
  draw(probe, look);
  const { offsetWidth: pw, offsetHeight: ph } = probe;
  probe.remove();
  const size = Math.min((win.innerHeight * 0.62) / ph, (win.innerWidth * 0.46) / pw, 440 / ph) * 100;
  stage.setCssProps({ "--raf-size": `${size}px` });

  if (i.shape === "vinyl") {
    const box = stage.createDiv("raf-open-front");
    draw(box, look);
    const records = box.findAll(".raf-disc");
    const measured = { w: box.offsetWidth, h: box.offsetHeight };
    stage.setCssProps({ "--raf-w-px": `${measured.w}px`, "--raf-h-px": `${measured.h}px` });
    return {
      ...measured,
      moving: (play) => records.slice(-1).map((d) => play(d, [{ transform: "translate(0, -50%) rotate(0deg)" }, { transform: "translate(62%, -50%) rotate(220deg)" }], 900)),
    };
  }

  const inside = stage.createDiv(`raf-open-inside is-${KIND[i.kind].like} is-${i.shape}`);
  const leaves: HTMLElement[] = [];
  const things: HTMLElement[] = [];
  if (isPrint(i.kind)) {
    lines(inside.createDiv("raf-page"), i.title);
    for (let n = 0; n < 4; n++) {
      const leaf = stage.createDiv("raf-open-leaf");
      lines(leaf.createDiv("raf-page"));
      lines(leaf.createDiv("raf-page is-back"));
      leaves.push(leaf);
    }
  } else if (i.shape === "tape") {
    const tape = inside.createDiv("raf-cassette");
    tape.createDiv({ cls: "raf-cassette-label", text: i.title });
    tape.createDiv("raf-reel");
    tape.createDiv("raf-reel");
  } else {
    for (let n = Math.min(3, i.discs); n > 0; n--) {
      const d = disc(inside, i);
      d.setCssProps({ "--raf-nth": String(n - 1) });
      if (i.cover) d.createEl("img", { attr: { alt: "" } }).src = i.cover;
      things.push(d);
    }
  }
  const lid = stage.createDiv("raf-open-lid");
  const front = lid.createDiv("raf-open-front");
  draw(front, look);
  lid.createDiv(`raf-open-back is-${KIND[i.kind].like} is-${i.shape}`);
  const [w, h] = [front.offsetWidth, front.offsetHeight];
  stage.setCssProps({ "--raf-w-px": `${w}px`, "--raf-h-px": `${h}px` });
  return {
    w, h, lid,
    moving: (play) => [
      // The topmost leaf turns first, and each one stops a little further from the last.
      ...leaves.map((leaf, n) => {
        const [z, order] = [n * 0.6 + 0.6, leaves.length - 1 - n];
        return play(leaf, [{ transform: `translateZ(${z}px) rotateY(0deg)` }, { transform: `translateZ(${z}px) rotateY(${-174 + order * 4}deg)` }], 700, { delay: 160 + order * 110 });
      }),
      ...things.map((d) => play(d, [{ transform: "translateY(-50%) rotate(-50deg) scale(0.96)" }, { transform: "translateY(-50%) rotate(130deg) scale(1)" }], 1000, { delay: 150 })),
    ],
  };
}

/** A page of make-believe text. */
function lines(page: HTMLElement, title?: string): void {
  if (title) page.createDiv({ cls: "raf-page-title", text: title });
  page.createDiv("raf-page-lines");
}
