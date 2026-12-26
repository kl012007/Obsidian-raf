import type { TFile } from "obsidian";
import { copiesOf, isBig, Kind, KIND, toKind } from "./kinds";
import { creators, Library } from "./library";
import type { Props } from "./sync-core";
import { reachOf } from "./track";

type Shape = "book" | "comic" | "manga" | "dvd" | "bluray" | "uhd" | "cd" | "vinyl" | "tape";

/** What is needed to draw something on the shelf. */
export interface Look {
  kind: Kind;
  title: string;
  by: string;
  cover: string | null;
  shape: Shape;
  big: boolean;
  discs: number;
  /** Said on its cover if there are several. */
  copies?: number;
}

export interface Item extends Look {
  file: TFile;
  status: string;
  pages: number;
  /** How far it was read, from 0 to 1. */
  read: number;
  rating: number;
  facts: string;
}

/** Quiet cloth colours for spines and for things without a cover. */
const CLOTH = ["#3f4a5a", "#7a5548", "#56694f", "#8a6d3b", "#5d4a66", "#2f5d62", "#8c4a4a", "#6b6a5e", "#39516f", "#a0785a"];
export const hue = (s: string): number => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);

function shapeOf(kind: Kind, format: unknown): Shape {
  const f = String(format ?? "");
  const { like } = KIND[kind];
  if (like === "movie") return /4k|uhd/i.test(f) ? "uhd" : /blu/i.test(f) ? "bluray" : "dvd";
  if (like === "music") return /vinyl|lp|plak/i.test(f) ? "vinyl" : /cassette|tape|kaset/i.test(f) ? "tape" : "cd";
  return kind as "book" | "comic" | "manga";
}

export function lookOf(p: Props, title: string, by: string, cover: string | null): Look {
  const kind = toKind(p.type) ?? "book";
  return { kind, title, by, cover, shape: shapeOf(kind, p.format), big: isBig(p), discs: Math.max(1, Math.min(4, Number(p.discs) || 1)) };
}

export function itemOf(library: Library, file: TFile): Item {
  const p = library.props(file) ?? {};
  const kind = toKind(p.type) ?? "book";
  const pages = Number(p.pages) || 0;
  const total = reachOf(p)?.total ?? 0;
  const many = (k: string, word: string) => (Number(p[k]) > 0 ? `${String(p[k])} ${word}${Number(p[k]) === 1 ? "" : "s"}` : null);
  const minutes = Number(p.minutes) || 0;
  const discs = Number(p.discs) || 0;
  const facts = [
    p.series ? `${String(p.series)}${p.volume ? ` ${String(p.volume)}` : ""}` : p.volume ? `Volume ${String(p.volume)}` : null,
    p[KIND[kind].maker], p.year, many("seasons", "season"), many("episodes", "episode"), many("volumes", "volume"), many("issues", "issue"), many("chapters", "chapter"), pages ? `${pages} pages` : null, minutes ? (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`) : null,
    p.format, discs > 1 ? `${discs} discs` : null, p.edition, p.language,
  ];
  return {
    ...lookOf(p, library.title(file), creators(p, kind).join(", "), library.coverSrc(file)),
    file, pages, copies: copiesOf(p), facts: facts.filter(Boolean).join(" · "), status: String(p.status ?? ""), rating: Number(p.rating) || 0,
    read: p.status === KIND[kind].done ? 1 : total ? Math.min(1, (Number(p.progress) || 0) / total) : 0,
  };
}

/** Classes that set the size and shape. A row where everything is alike gets them too, to size its columns. */
export const shapeClasses = (l: Look): string[] => [`raf-${l.shape}`, ...(l.big ? ["is-big"] : [])];

/** Draws a book, film case, or album with its discs peeking out. `el` needs a `--raf-size`. */
export function draw(el: HTMLElement, l: Look & { read?: number }): HTMLElement {
  el.addClasses(shapeClasses(l));
  el.setCssProps({ "--raf-cloth": CLOTH[hue(l.title) % CLOTH.length] });
  if (l.shape === "cd" || l.shape === "vinyl") for (let i = Math.min(3, l.discs); i > 0; i--) disc(el, l).setCssProps({ "--raf-nth": String(i - 1) });
  const face = el.createDiv("raf-face");
  const insert = face.createDiv("raf-insert");
  const title = insert.createDiv({ cls: "raf-face-title", text: l.title });
  // Long words get smaller letters instead of being cut in two.
  const longest = Math.max(...l.title.split(/\s+/).map((w) => w.length));
  const fits = l.shape === "tape" ? 5 : 9;
  if (longest > fits) title.setCssProps({ "--raf-fit": String(fits / longest) });
  insert.createDiv({ cls: "raf-face-author", text: l.by });
  if (l.cover) {
    const img = insert.createEl("img", { attr: { alt: "", draggable: "false", referrerpolicy: "no-referrer" } });
    img.addEventListener("error", () => img.remove()); // leaves the plain cover with the title
    img.src = l.cover;
  }
  const badge = { bluray: "Blu-ray", uhd: "4K Ultra HD" }[l.shape as string];
  if (badge) face.createDiv({ cls: "raf-badge", text: badge });
  if (l.copies && l.copies > 1) face.createDiv({ cls: "raf-copies", text: `×${l.copies}`, attr: { "aria-label": `Duplicate: ${l.copies} copies` } });
  if (l.read && l.read < 1) face.createDiv("raf-read").setCssProps({ "--raf-read": `${l.read * 100}%` });
  return face;
}

export const disc = (el: HTMLElement, l: Look): HTMLElement => el.createDiv(`raf-disc${l.shape === "vinyl" ? " is-vinyl" : ""}`);
