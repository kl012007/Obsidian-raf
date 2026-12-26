import { readPlans, SavedPlan } from "./export";
import type { Kind } from "./kinds";
import { normalizeSources, Sources } from "./lookup";

export interface RafSettings {
  folder: string;
  sources: Sources;
  smartTurkish: boolean;
  /** Source id to the name of a secret in Obsidian's secret storage. The key itself is never saved here. */
  keys: Record<string, string>;
  /** Name of the template that new notes of each kind get. */
  templates: Record<Kind, string>;
  chooseTemplate: boolean;
  /** Hides the properties in reading view, where the book card shows them. */
  tidyPages: boolean;
  downloadCovers: boolean;
  onlyBarcodes: boolean;
  keepScanning: boolean;
  /** Whether scanning something that is there already counts another copy. Otherwise that is only said. */
  countCopies: boolean;
  autoSync: boolean;
  syncDeletions: boolean;
  /** Experimental: an info window first, then the book, case or sleeve opens before its page does. */
  opening: boolean;
  /** Exports that can be run again. */
  exports: SavedPlan[];
}

const DEFAULTS: RafSettings = {
  folder: "Library",
  sources: normalizeSources(null),
  smartTurkish: true,
  keys: {},
  templates: { book: "Book", movie: "Movie", music: "Album" },
  chooseTemplate: false,
  tidyPages: true,
  downloadCovers: true,
  onlyBarcodes: true,
  keepScanning: false,
  countCopies: false,
  autoSync: true,
  syncDeletions: false,
  opening: false,
  exports: [],
};

export function readSettings(saved: unknown): RafSettings {
  const s = { ...DEFAULTS, ...(saved as Partial<RafSettings> | null) };
  return { ...s, keys: { ...s.keys }, templates: { ...DEFAULTS.templates, ...s.templates }, sources: normalizeSources(s.sources), exports: readPlans(s.exports) };
}
