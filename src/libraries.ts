import { normalizePath } from "obsidian";
import { fold } from "./book";
import { Kind, KINDS } from "./kinds";
import { parseRate } from "./order";
import { codeOfCurrency } from "./purchase";
import { t } from "./words";

/** What a library is for. The same on every device, so whoever changed it last decides. */
export interface Use {
  /** For selling: stock, prices and orders instead of a status and a rating. */
  inventory?: boolean;
  /** For prices that don't say their own. */
  currency?: string;
  /** In percent, for everything that doesn't say its own. */
  vat?: number;
  /** Prices don't have the VAT in them. */
  vatOnTop?: boolean;
  /** When any of these changed. */
  changed?: number;
}

/** One library. Each has its own notes, covers, templates, search, duplicates and sync. */
export interface LibraryConfig extends Use {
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
export interface Offer extends Use {
  id: string;
  name: string;
  sync: boolean;
}

/** The first library, which every device has. */
export const MAIN = "main";
export const TEMPLATES: Record<Kind, string> = { book: "Book", comic: "Book", manga: "Book", movie: "Movie", series: "Movie", anime: "Movie", music: "Album" };

/** The template of an inventory, for every kind. */
export const ITEM = "Item";

/** From storage or another device, so checked. */
export function readUse(x: Partial<Use> | null | undefined): Use {
  const [currency, vat] = [codeOfCurrency(x?.currency), parseRate(x?.vat)];
  return {
    ...(x?.inventory === true ? { inventory: true } : {}), ...(currency ? { currency } : {}), ...(vat ? { vat } : {}), ...(x?.vatOnTop === true ? { vatOnTop: true } : {}),
    // Far beyond any clock, nobody could change it any more.
    ...(typeof x?.changed === "number" && x.changed > 0 && x.changed < 1e15 ? { changed: x.changed } : {}),
  };
}
const sameUse = (a: Use, b: Use): boolean => !!a.inventory === !!b.inventory && a.currency === b.currency && a.vat === b.vat && !!a.vatOnTop === !!b.vatOnTop;

/** Gives a library another use. Templates that nobody chose go along. */
export function withUse(config: LibraryConfig, use: Use): LibraryConfig {
  const { inventory: _, currency: _c, vat: _v, vatOnTop: _o, changed: _w, ...rest } = config;
  const templates = { ...rest.templates };
  if (!!use.inventory !== !!config.inventory) {
    for (const k of KINDS) {
      if (use.inventory && templates[k] === TEMPLATES[k]) templates[k] = ITEM;
      else if (!use.inventory && templates[k] === ITEM) templates[k] = TEMPLATES[k];
    }
  }
  return { ...rest, templates, ...readUse(use) };
}
/** As it was changed here. */
export const changeUse = (config: LibraryConfig, use: Use): LibraryConfig =>
  sameUse(config, use) ? config : withUse(config, { ...use, changed: Math.max(Date.now(), (config.changed ?? 0) + 1) });
/** As another device has it, if that is later. Null if nothing changes. */
export const followUse = (config: LibraryConfig, offer: Offer): LibraryConfig | null =>
  config.sync && offer.sync && (offer.changed ?? 0) > (config.changed ?? 0) ? withUse(config, offer) : null;

const isId = (x: unknown): x is string => typeof x === "string" && /^[\p{L}\p{N}-]{1,60}$/u.test(x) && x !== "constructor" && x !== "prototype";
const cleanName = (x: unknown): string => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, 60) : "");

/** `saved` may come from before there could be several. */
export function readLibraries(saved: { libraries?: unknown; folder?: unknown; templates?: unknown }): LibraryConfig[] {
  const read = (x: Partial<LibraryConfig> | null, id: unknown): LibraryConfig[] => {
    const folder = typeof x?.folder === "string" && x.folder.trim() ? normalizePath(x.folder.trim()) : "";
    const name = cleanName(x?.name) || (folder.split("/").pop() ?? "");
    return isId(id) && folder ? [{ id, name, folder, sync: x?.sync !== false, templates: { ...TEMPLATES, ...x?.templates }, ...readUse(x) }] : [];
  };
  const all = (Array.isArray(saved.libraries) ? (saved.libraries as Partial<LibraryConfig>[]) : []).flatMap((x) => read(x, x?.id));
  const list = all.filter((l, i) => all.findIndex((o) => o.id === l.id) === i);
  if (!list.some((l) => l.id === MAIN)) list.unshift(...read({ folder: (saved.folder as string) || "Library", templates: saved.templates as Record<Kind, string> }, MAIN));
  return list;
}

export function readOffers(x: unknown): Offer[] {
  return (Array.isArray(x) ? (x as Partial<Offer>[]) : []).slice(0, 100).flatMap((o) => (isId(o?.id) && cleanName(o.name) ? [{ id: o.id, name: cleanName(o.name), sync: o.sync !== false, ...readUse(o) }] : []));
}

/** The folder a library gets if nothing else is chosen. */
export const folderFor = (name: string): string => cleanName(name).replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");

/** Checks what was typed. Returns the folder, or throws what is wrong with it. */
export function checkFolder(typed: string, others: LibraryConfig[]): string {
  const folder = normalizePath(typed.trim());
  if (!folder || folder === "/" || folder.split("/").some((p) => !p || p.startsWith("."))) throw new Error(t("Choose a folder that isn't hidden."));
  const [mine, clash] = [`${folder.toLowerCase()}/`, others.find((o) => `${o.folder.toLowerCase()}/`.startsWith(`${folder.toLowerCase()}/`) || `${folder.toLowerCase()}/`.startsWith(`${o.folder.toLowerCase()}/`))];
  if (clash) throw new Error(mine === `${clash.folder.toLowerCase()}/` ? t`“${clash.name}” uses that folder already.` : t`Libraries can't be inside each other, and “${clash.name}” is in ${clash.folder}.`);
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
  if (!clean) throw new Error(t("Give it a name first."));
  if (others.some((o) => fold(o.name) === fold(clean))) throw new Error(t`There is a library called “${clean}” already.`);
  return clean;
}
