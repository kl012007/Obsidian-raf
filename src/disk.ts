import { App, FileSystemAdapter, Platform, TFile } from "obsidian";
import type { Media } from "./media";
import { t } from "./words";

// Files outside the vault only work on computers: phones don't let an app keep a link to them.

interface Electron {
  webUtils?: { getPathForFile(file: File): string };
  shell: { openPath(path: string): Promise<string>; showItemInFolder(path: string): void };
}
type Fs = { existsSync(path: string): boolean; promises: { copyFile(from: string, to: string, mode?: number): Promise<void> } };
const load = <T>(name: string): T | null => {
  try {
    return Platform.isDesktopApp ? ((window as unknown as { require(n: string): T }).require(name) ?? null) : null;
  } catch {
    return null;
  }
};
const native = (path: string): string => (Platform.isWin ? path.replace(/\//g, "\\") : path);

/** Where a chosen file is on this computer. Null on phones. */
export function pathOf(file: File): string | null {
  const path = load<Electron>("electron")?.webUtils?.getPathForFile(file) ?? (file as File & { path?: string }).path;
  return path || null;
}

/** Its path in the vault, if it is in there. */
export function insideOf(app: App, path: string): TFile | null {
  const { adapter } = app.vault;
  if (!(adapter instanceof FileSystemAdapter)) return null;
  const [root, full] = [adapter.getBasePath(), path].map((p) => p.replace(/\\/g, "/"));
  return full.startsWith(`${root}/`) ? app.vault.getFileByPath(full.slice(root.length + 1)) : null;
}

const MOST_IN_MEMORY = 300 * 1024 * 1024;

export async function copyIn(app: App, file: File, to: string): Promise<void> {
  const { adapter } = app.vault;
  const from = pathOf(file);
  const fs = load<Fs>("fs");
  // Without reading it: a film doesn't fit in memory.
  if (from && fs && adapter instanceof FileSystemAdapter) await fs.promises.copyFile(from, adapter.getFullPath(to), 1);
  else if (file.size > MOST_IN_MEMORY) throw new Error(t("It is too big for that here. Put it in the vault with your files app instead."));
  else await app.vault.createBinary(to, await file.arrayBuffer());
}

export interface Found {
  /** For players inside Obsidian. */
  src: string;
  file?: TFile;
}

/** Looks a linked file up on this device. */
export function locate(app: App, m: Media, from: string): Found | null {
  if (m.inside) {
    const { vault, metadataCache } = app;
    // Another device may keep it in another folder.
    const file = vault.getFileByPath(m.inside) ?? metadataCache.getFirstLinkpathDest(m.inside, from) ?? metadataCache.getFirstLinkpathDest(m.name, from);
    return file ? { file, src: vault.getResourcePath(file) } : null;
  }
  if (!m.outside || !load<Fs>("fs")?.existsSync(native(m.outside))) return null;
  return { src: Platform.resourcePathPrefix + m.outside.replace(/^\//, "").split("/").map(encodeURIComponent).join("/").replace(/^([a-z])%3A/i, "$1:") };
}

type WithDefaults = App & { openWithDefaultApp?(path: string): void; showInFolder?(path: string): void; viewRegistry?: { getTypeByExtension(ext: string): string | undefined } };

/** Whether Obsidian itself, or another plugin, can show it. */
export const opensHere = (app: App, f: Found): boolean => !!f.file && !!(app as WithDefaults).viewRegistry?.getTypeByExtension(f.file.extension.toLowerCase());

/** Opens it in the app that the device uses for such files. Returns what went wrong. */
export async function openOutside(app: App, m: Media, f: Found): Promise<string> {
  if (!f.file) return (await load<Electron>("electron")?.shell.openPath(native(m.outside ?? ""))) ?? t("This only works on a computer.");
  const open = (app as WithDefaults).openWithDefaultApp;
  if (!open) return t("This device can't open files in other apps.");
  open.call(app, f.file.path);
  return "";
}

export function showInFolder(app: App, m: Media, f: Found): void {
  if (f.file) (app as WithDefaults).showInFolder?.(f.file.path);
  else if (m.outside) load<Electron>("electron")?.shell.showItemInFolder(native(m.outside));
}
