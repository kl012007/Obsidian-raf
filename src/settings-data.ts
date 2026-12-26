import { getLanguage } from "obsidian";
import { type Language, LANGUAGES } from "./words";
import { codeOfCurrency } from "./purchase";
import { readPlans, SavedPlan } from "./export";
import { LibraryConfig, readLibraries } from "./libraries";
import { normalizeSources, Sources } from "./lookup";

export interface RafSettings {
  /** Empty means the one that Obsidian is in. */
  language: Language;
  /** The first one is always there. */
  libraries: LibraryConfig[];
  sources: Sources;
  smartTurkish: boolean;
  /** Source id to the name of a secret in Obsidian's secret storage. The key itself is never saved here. */
  keys: Record<string, string>;
  chooseTemplate: boolean;
  /** Hides the properties in reading view, where the book card shows them. */
  tidyPages: boolean;
  downloadCovers: boolean;
  onlyBarcodes: boolean;
  keepScanning: boolean;
  /** Whether scanning something that is there already counts another copy. Otherwise that is only said. */
  countCopies: boolean;
  /** Whether files that are linked to a note get copied into the vault, on a computer. */
  copyFiles: boolean;
  /** Code of the currency that a price gets if nothing else is chosen. */
  currency: string;
  autoSync: boolean;
  syncDeletions: boolean;
  /** Experimental: an info window first, then the book, case or sleeve opens before its page does. */
  opening: boolean;
  /** Exports that can be run again. */
  exports: SavedPlan[];
}

const DEFAULTS: RafSettings = {
  language: "",
  libraries: readLibraries({}),
  sources: normalizeSources(null),
  smartTurkish: true,
  keys: {},
  chooseTemplate: false,
  tidyPages: true,
  downloadCovers: true,
  onlyBarcodes: true,
  keepScanning: false,
  countCopies: false,
  copyFiles: false,
  currency: "",
  autoSync: true,
  syncDeletions: false,
  opening: false,
  exports: [],
};

/** From the region that the device is set to. */
function homeCurrency(): string {
  const region = navigator.language?.split("-")[1] ?? "";
  const known: Record<string, string> = { TR: "TRY", US: "USD", GB: "GBP", JP: "JPY", CH: "CHF", CA: "CAD", AU: "AUD", AZ: "AZN", RU: "RUB" };
  return known[region] ?? (/^(DE|FR|IT|ES|NL|BE|AT|IE|PT|GR|FI|LU|SK|SI|EE|LV|LT|HR|CY|MT)$/.test(region) ? "EUR" : "USD");
}

export function readSettings(saved: unknown): RafSettings {
  // Before 1.4 there was one library, with its folder and templates here.
  const { folder, templates, ...now } = (saved ?? {}) as Partial<RafSettings> & { folder?: unknown; templates?: unknown };
  const s = { ...DEFAULTS, ...now };
  if (!Object.keys(LANGUAGES).includes(s.language)) s.language = "";
  s.currency = codeOfCurrency(s.currency) ?? ((s.language || getLanguage()) === "tr" ? "TRY" : homeCurrency());
  return { ...s, libraries: readLibraries({ libraries: now.libraries, folder, templates }), keys: { ...s.keys }, sources: normalizeSources(s.sources), exports: readPlans(s.exports) };
}
