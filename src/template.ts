import { getFrontMatterInfo, parseYaml, stringifyYaml } from "obsidian";
import type { BookData } from "./book";
import type { Props } from "./sync-core";

export const STATUSES = ["to read", "reading", "finished", "dropped"] as const;
export type Status = (typeof STATUSES)[number];

/** Templates put in the Templates folder the first time. After that they belong to the user. */
export const STARTER_TEMPLATES: Record<string, string> = {
  Book: `---
status: to read
progress: 0
rating:
started:
finished:
---
\`\`\`raf
\`\`\`

{{description}}

## Review

## Quotes

## Notes
`,
  Simple: `---
status: to read
---
\`\`\`raf
show: cover, status
\`\`\`

{{description}}
`,
  "Reading journal": `---
status: to read
progress: 0
rating:
started:
finished:
---
\`\`\`raf
\`\`\`

## Why I picked it up

## Reading log

| Date | Page | Thoughts |
| ---- | ---- | -------- |
|      |      |          |

## Characters and ideas

## Quotes

## Review
`,
};

export const PLACEHOLDERS = [
  "title", "subtitle", "originalTitle", "authors", "translators", "publisher", "year", "pages",
  "isbn", "language", "genres", "description", "cover", "url", "date",
] as const;
type Placeholder = (typeof PLACEHOLDERS)[number];

export const today = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function splitNote(content: string): { props: Props; body: string } {
  const info = getFrontMatterInfo(content);
  if (!info.exists) return { props: {}, body: content };
  const parsed: unknown = parseYaml(info.frontmatter);
  return {
    props: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Props) : {},
    body: content.slice(info.contentStart),
  };
}

export const joinNote = (props: Props, body: string): string => `---\n${stringifyYaml(props)}---\n${body.replace(/^\n+/, "")}`;

/** The properties every book has, whatever its template says. `cover` is already a link or address. */
export function bookProps(book: BookData, cover: string | undefined): Props {
  return {
    type: "book",
    title: book.title ?? "Untitled book",
    subtitle: book.subtitle,
    originalTitle: book.originalTitle,
    authors: book.authors,
    translators: book.translators,
    publisher: book.publisher,
    year: book.year,
    pages: book.pages,
    isbn: book.isbn,
    language: book.language,
    genres: book.genres,
    cover,
    url: book.url,
    added: today(),
  };
}

/** Fills in a template. Its own properties are kept, and win over the book's when they have a value. */
export function render(template: string, book: BookData, cover: string | undefined): string {
  const values: Record<Placeholder, unknown> = {
    title: book.title, subtitle: book.subtitle, originalTitle: book.originalTitle, authors: book.authors,
    translators: book.translators, publisher: book.publisher, year: book.year, pages: book.pages, isbn: book.isbn,
    language: book.language, genres: book.genres, description: book.description, cover, url: book.url, date: today(),
  };
  // {{title}} means something else in YAML, so it is swapped for a plain word until the YAML has been read.
  const info = getFrontMatterInfo(template);
  const front = info.exists ? template.slice(info.from, info.to).replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k: string) => (k in values ? `rafvar_${k}_` : all)) : "";
  let own: Props = {};
  if (front.trim()) {
    const parsed: unknown = parseYaml(front);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) own = fill(parsed, values) as Props;
  }
  const props: Props = {};
  for (const [k, v] of Object.entries(bookProps(book, cover))) if (v !== undefined) props[k] = v;
  for (const [k, v] of Object.entries(own)) if (!(k in props) || (v !== null && v !== "" && v !== undefined)) props[k] = v ?? null;
  props.type = "book";
  const body = (info.exists ? template.slice(info.contentStart) : template)
    .replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k: string) => (k in values ? asText(values[k as Placeholder]) : all))
    .replace(/\n{3,}/g, "\n\n");
  return joinNote(props, body);
}

const asText = (v: unknown): string => (Array.isArray(v) ? v.join(", ") : v === undefined || v === null ? "" : String(v));

function fill(v: unknown, values: Record<string, unknown>): unknown {
  if (Array.isArray(v)) return v.flatMap((x) => fill(x, values)).filter((x) => x !== undefined);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, values)]));
  if (typeof v !== "string") return v;
  const whole = v.match(/^rafvar_(\w+?)_$/);
  if (whole) return values[whole[1]];
  return v.replace(/rafvar_(\w+?)_/g, (_, k: string) => asText(values[k]));
}

/** Adds what a template has and a note lacks. Never changes or removes anything already there. */
export function applyTemplate(note: string, rendered: string): string {
  const [have, add] = [splitNote(note), splitNote(rendered)];
  const props = { ...have.props };
  for (const [k, v] of Object.entries(add.props)) if (!(k in props)) props[k] = v;
  const heading = (l: string) => l.match(/^#{1,6}\s+(.*?)\s*$/)?.[1].toLowerCase();
  const present = new Set(have.body.split("\n").map(heading));
  let body = have.body.trimEnd();
  for (const section of add.body.split(/^(?=#{1,6}\s)/m)) {
    const h = heading(section.split("\n")[0]);
    if (h && !present.has(h)) body += `\n\n${section.trimEnd()}`;
  }
  if (/^```raf\b/m.test(add.body) && !/^```raf\b/m.test(have.body)) {
    body = `${add.body.match(/^```raf\b[\s\S]*?^```/m)?.[0] ?? ""}\n\n${body.trimStart()}`;
  }
  return joinNote(props, `${body}\n`);
}
