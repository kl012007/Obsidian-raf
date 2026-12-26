import { normalizePath } from "obsidian";
import { fold } from "./book";
import type { Kind } from "./kinds";

/** One library. Each has its own notes, covers, templates, search, duplicates and sync. */
export interface LibraryConfig {
  /** The same on every device that has this library. */
  id: string;
  name: string;
  folder: string;
  /** Whether other devices get it. */
  sync: boolean;
  /** Name of the template that new notes of each kind get. */
  templates: Record<Kind, string>;
}

/** What another device says about its libraries. */
export interface Offer {
  id: string;
  name: string;
  sync: boolean;
}

/** The first library, which every device has. */
export const MAIN = "main";
export const TEMPLATES: Record<Kind, string> = { book: "Book", comic: "Book", manga: "Book", movie: "Movie", series: "Movie", anime: "Movie", music: "Album" };

const isId = (x: unknown): x is string => typeof x === "string" && /^[\p{L}\p{N}-]{1,60}$/u.test(x) && x !== "constructor" && x !== "prototype";
const cleanName = (x: unknown): string => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, 60) : "");

/** `saved` may come from before there could be several. */
export function readLibraries(saved: { libraries?: unknown; folder?: unknown; templates?: unknown }): LibraryConfig[] {
  const read = (x: Partial<LibraryConfig> | null, id: unknown): LibraryConfig[] => {
    const folder = typeof x?.folder === "string" && x.folder.trim() ? normalizePath(x.folder.trim()) : "";
    const name = cleanName(x?.name) || (folder.split("/").pop() ?? "");
    return isId(id) && folder ? [{ id, name, folder, sync: x?.sync !== false, templates: { ...TEMPLATES, ...x?.templates } }] : [];
  };
  const all = (Array.isArray(saved.libraries) ? (saved.libraries as Partial<LibraryConfig>[]) : []).flatMap((x) => read(x, x?.id));
  const list = all.filter((l, i) => all.findIndex((o) => o.id === l.id) === i);
  if (!list.some((l) => l.id === MAIN)) list.unshift(...read({ folder: (saved.folder as string) || "Library", templates: saved.templates as Record<Kind, string> }, MAIN));
  return list;
}

export function readOffers(x: unknown): Offer[] {
  return (Array.isArray(x) ? (x as Partial<Offer>[]) : []).slice(0, 100).flatMap((o) => (isId(o?.id) && cleanName(o.name) ? [{ id: o.id, name: cleanName(o.name), sync: o.sync !== false }] : []));
}

/** The folder a library gets if nothing else is chosen. */
export const folderFor = (name: string): string => cleanName(name).replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");

/** Checks what was typed. Returns the folder, or throws what is wrong with it. */
export function checkFolder(typed: string, others: LibraryConfig[]): string {
  const folder = normalizePath(typed.trim());
  if (!folder || folder === "/" || folder.split("/").some((p) => !p || p.startsWith("."))) throw new Error("Choose a folder that isn't hidden.");
  const [mine, clash] = [`${folder.toLowerCase()}/`, others.find((o) => `${o.folder.toLowerCase()}/`.startsWith(`${folder.toLowerCase()}/`) || `${folder.toLowerCase()}/`.startsWith(`${o.folder.toLowerCase()}/`))];
  if (clash) throw new Error(mine === `${clash.folder.toLowerCase()}/` ? `“${clash.name}” uses that folder already.` : `Libraries can't be inside each other, and “${clash.name}” is in ${clash.folder}.`);
  return folder;
}

export function newLibrary(all: LibraryConfig[], name: string, folder = folderFor(name), more: Partial<LibraryConfig> = {}): LibraryConfig {
  const clean = checkName(name, all);
  // Made from the name, so that two devices where "Comics" was added have the same library.
  const base = fold(clean).replace(/ /g, "-").slice(0, 50) || "library";
  let id = more.id ?? base;
  for (let n = 2; all.some((l) => l.id === id) || !isId(id); n++) id = `${isId(base) ? base : "library"}-${n}`;
  return { sync: true, templates: { ...TEMPLATES }, ...more, id, name: clean, folder: checkFolder(folder, all) };
}

export function checkName(name: string, others: LibraryConfig[]): string {
  const clean = cleanName(name);
  if (!clean) throw new Error("Give it a name first.");
  if (others.some((o) => fold(o.name) === fold(clean))) throw new Error(`There is a library called “${clean}” already.`);
  return clean;
}
