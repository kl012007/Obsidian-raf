import { normalizeSources, SourceSetting } from "./lookup";

export interface RafSettings {
  folder: string;
  sources: SourceSetting[];
  smartTurkish: boolean;
  /** Source id to the name of a secret in Obsidian's secret storage. The key itself is never saved here. */
  keys: Record<string, string>;
  /** Name of the template new books get. */
  template: string;
  chooseTemplate: boolean;
  /** Hides the properties in reading view, where the book card shows them. */
  tidyPages: boolean;
  downloadCovers: boolean;
  onlyBarcodes: boolean;
  keepScanning: boolean;
  autoSync: boolean;
  syncDeletions: boolean;
}

const DEFAULTS: RafSettings = {
  folder: "Books",
  sources: [],
  smartTurkish: true,
  keys: {},
  template: "Book",
  chooseTemplate: false,
  tidyPages: true,
  downloadCovers: true,
  onlyBarcodes: true,
  keepScanning: false,
  autoSync: true,
  syncDeletions: false,
};

export function readSettings(saved: unknown): RafSettings {
  const s = { ...DEFAULTS, ...(saved as Partial<RafSettings> | null) };
  return { ...s, keys: { ...s.keys }, sources: normalizeSources(s.sources) };
}
