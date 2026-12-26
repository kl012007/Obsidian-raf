import { fold } from "./book";
import type { Kind } from "./kinds";

export type MediaType = "read" | "audio" | "video";

const TYPES: Record<MediaType, string[]> = {
  read: ["epub", "pdf", "mobi", "azw", "azw3", "fb2", "djvu", "cbz", "cbr"],
  audio: ["mp3", "flac", "m4a", "m4b", "aac", "ogg", "oga", "opus", "wav", "aif", "aiff", "wma", "ape", "alac"],
  video: ["mp4", "mkv", "m4v", "webm", "mov", "avi", "mpg", "mpeg", "m2ts", "wmv", "ogv"],
};
export const MEDIA = Object.values(TYPES).flat();

/** What each kind usually has comes first. Everything can have everything: there are audiobooks and concert films. */
export const USUAL: Record<Kind, MediaType[]> = {
  book: ["read", "audio", "video"], comic: ["read", "video", "audio"], manga: ["read", "video", "audio"],
  movie: ["video", "audio", "read"], series: ["video", "audio", "read"], anime: ["video", "audio", "read"], music: ["audio", "video", "read"],
};

export function typeOf(name: string): MediaType | null {
  const ext = name.match(/\.([^./\\]+)$/)?.[1].toLowerCase() ?? "";
  return (Object.keys(TYPES) as MediaType[]).find((t) => TYPES[t].includes(ext)) ?? null;
}

/** A linked file: inside the vault, or anywhere else on a computer. */
export interface Media {
  /** As it is written in the note. */
  raw: string;
  name: string;
  type: MediaType;
  /** Path in the vault. */
  inside?: string;
  /** Full path on the computer. */
  outside?: string;
}

/**
 * Reads the property `files`. Notes also come from other devices and from imports, so only known kinds of media count,
 * and nothing on another computer: opening "\\server\x.mp4" would send that server the user's login.
 */
export function readMedia(value: unknown): Media[] {
  const out: Media[] = [];
  for (const raw of [value].flat()) {
    if (typeof raw !== "string") continue;
    const link = raw.match(/^!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]$/)?.[1].trim();
    const outside = link ? null : fromUrl(raw.trim());
    const path = link ?? outside;
    const type = path && typeOf(path);
    if (!path || !type || out.some((m) => m.raw === raw)) continue;
    out.push({ raw, type, name: path.split("/").pop() as string, ...(outside ? { outside } : { inside: path }) });
  }
  return out;
}

export const insideLink = (path: string): string => `[[${path}]]`;

/** "C:\Films\Dune 2.mkv" as "file:///C:/Films/Dune%202.mkv". Null for files on another computer. */
export function toUrl(path: string): string | null {
  const p = path.replace(/^([a-z]):\\/i, "$1:/").replace(/^\/?([a-z]:\/)/i, "$1");
  const windows = /^[a-z]:\//i.test(p);
  const parts = (windows ? p.replace(/\\/g, "/") : p).split("/");
  if (!windows && !/^\/[^/\\]/.test(p)) return null;
  return `file://${windows ? "/" : ""}${parts.map((s, i) => (windows && !i ? s : encodeURIComponent(s))).join("/")}`;
}

function fromUrl(url: string): string | null {
  if (!/^file:\/\/\/[^/\\]/i.test(url)) return null;
  try {
    const path = decodeURIComponent(url.slice(7));
    if (/^\/[/\\]/.test(path) || path.includes("\0") || path.split(/[/\\]/).includes("..")) return null;
    const drive = path.match(/^\/([a-z]:\/.*)$/i)?.[1];
    // "a.exe:b.mp4" is a.exe for Windows.
    if (drive?.includes(":", 2)) return null;
    return drive ?? path;
  } catch {
    return null;
  }
}

/** "2 Track" before "10 Track". */
export const inOrder = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** How well a file's path fits something in the library, from 0 to 1. */
export function fits(path: string, title: string, by: string[], code?: string): number {
  if (code && path.replace(/[^\dXx/]/g, "").includes(code)) return 1;
  const have = new Set(fold(path.replace(/\.[^.]*$/, "")).split(" "));
  const share = (words: string[]) => (words.length ? words.filter((w) => have.has(w)).length / words.length : 0);
  const words = fold(title).split(" ").filter(Boolean);
  const found = share(words);
  return found < 0.5 ? 0 : found * 0.8 + 0.2 * Math.max(0, ...by.map((b) => share(fold(b).split(" ").filter(Boolean))));
}

/** "0:42" or "1:02:03". */
export function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const two = (n: number) => String(n).padStart(2, "0");
  return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
