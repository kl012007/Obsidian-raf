import { readPlans, SavedPlan } from "./export";
import { LibraryConfig, readLibraries } from "./libraries";
import { normalizeSources, Sources } from "./lookup";

export interface RafSettings {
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
  autoSync: boolean;
  syncDeletions: boolean;
  /** Experimental: an info window first, then the book, case or sleeve opens before its page does. */
  opening: boolean;
  /** Exports that can be run again. */
  exports: SavedPlan[];
}

const DEFAULTS: RafSettings = {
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
  autoSync: true,
  syncDeletions: false,
  opening: false,
  exports: [],
};

export function readSettings(saved: unknown): RafSettings {
  // Before 1.4 there was one library, with its folder and templates here.
  const { folder, templates, ...now } = (saved ?? {}) as Partial<RafSettings> & { folder?: unknown; templates?: unknown };
  const s = { ...DEFAULTS, ...now };
  return { ...s, libraries: readLibraries({ libraries: now.libraries, folder, templates }), keys: { ...s.keys }, sources: normalizeSources(s.sources), exports: readPlans(s.exports) };
}
