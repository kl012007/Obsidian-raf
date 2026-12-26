export const KINDS = ["book", "comic", "manga", "movie", "series", "anime", "music"] as const;
export type Kind = (typeof KINDS)[number];

interface KindInfo {
  one: string;
  /** Which of the three it is made and handled like. */
  like: "book" | "movie" | "music";
  many: string;
  /** On the button that links the first file. */
  linkFile: string;
  icon: string;
  /** Properties that are called something else for each kind. */
  creator: string;
  maker: string;
  creatorLabel: string;
  makerLabel: string;
  statuses: readonly string[];
  /** The status that sets `started`, and the one that sets `finished`. */
  doing?: string;
  done?: string;
  formats: readonly string[];
}

export const KIND: Record<Kind, KindInfo> = {
  book: {
    one: "Book", like: "book", many: "Books", linkFile: "Link an e-book or audiobook", icon: "book", creator: "authors", maker: "publisher", creatorLabel: "Author", makerLabel: "Publisher",
    statuses: ["to read", "reading", "finished", "dropped"], doing: "reading", done: "finished", formats: ["Paperback", "Hardcover", "E-book"],
  },
  comic: {
    one: "Comic", many: "Comics", like: "book", linkFile: "Link a comic", icon: "message-square", creator: "authors", maker: "publisher", creatorLabel: "Author", makerLabel: "Publisher",
    statuses: ["to read", "reading", "finished", "dropped"], doing: "reading", done: "finished", formats: ["Paperback", "Hardcover", "Single issues", "Omnibus", "E-book"],
  },
  manga: {
    one: "Manga", many: "Manga", like: "book", linkFile: "Link the manga", icon: "book-open", creator: "authors", maker: "publisher", creatorLabel: "Author", makerLabel: "Publisher",
    statuses: ["to read", "reading", "finished", "dropped"], doing: "reading", done: "finished", formats: ["Paperback", "Hardcover", "Omnibus", "E-book"],
  },
  movie: {
    one: "Movie", like: "movie", many: "Movies", linkFile: "Link the film", icon: "clapperboard", creator: "directors", maker: "studio", creatorLabel: "Director", makerLabel: "Studio",
    statuses: ["to watch", "watching", "watched", "dropped"], doing: "watching", done: "watched", formats: ["DVD", "Blu-ray", "4K UHD"],
  },
  series: {
    one: "Series", many: "Series", like: "movie", linkFile: "Link the episodes", icon: "tv", creator: "creators", maker: "network", creatorLabel: "Creator", makerLabel: "Network",
    statuses: ["to watch", "watching", "watched", "dropped"], doing: "watching", done: "watched", formats: ["DVD", "Blu-ray", "4K UHD", "Streaming"],
  },
  anime: {
    one: "Anime", many: "Anime", like: "movie", linkFile: "Link the episodes", icon: "tv", creator: "directors", maker: "studio", creatorLabel: "Director", makerLabel: "Studio",
    statuses: ["to watch", "watching", "watched", "dropped"], doing: "watching", done: "watched", formats: ["DVD", "Blu-ray", "4K UHD", "Streaming"],
  },
  music: {
    one: "Album", like: "music", many: "Music", linkFile: "Link the music", icon: "disc-3", creator: "artists", maker: "label", creatorLabel: "Artist", makerLabel: "Label",
    statuses: ["to listen", "listened"], done: "listened", formats: ["CD", "Vinyl", "Cassette"],
  },
};

/** Books, comics and manga: they have pages and ISBNs. */
export const isPrint = (kind: Kind | undefined): boolean => KIND[kind ?? "book"].like === "book";

/** What someone is busy with comes first, then what is waiting, then what is done. */
const life = (status: string): number => {
  const all = KINDS.map((k) => KIND[k]);
  if (all.some((k) => k.doing === status)) return 0;
  if (all.some((k) => k.done === status)) return 2;
  return status === "dropped" ? 3 : all.some((k) => k.statuses.includes(status)) ? 1 : 4;
};
export const byLife = (a: string, b: string): number => life(a) - life(b);

export const toKind = (x: unknown): Kind | null => KINDS.find((k) => k === x) ?? null;

const SPECIAL = "(?:super )?(?:special|collector['’]?s|limited|anniversary|deluxe|extended|ultimate)";
// Words like "ultimate" are often part of a name, as in "The Ultimate Collection", so they need "edition" or brackets of their own.
const EDITION = new RegExp(
  `(?:\\d+(?:th|st|nd|rd) )?(?<!\\bthe )\\b${SPECIAL}(?: ${SPECIAL})? (?:edition|collection|version|cut)\\b|(?<=[([])${SPECIAL}(?=[)\\]])|\\b(?:the )?criterion collection\\b` +
    "|\\bsteelbook\\b|\\bbox ?set\\b|\\bdirector['’]?s cut\\b|özel (?:baskı|edisyon|versiyon)|koleksiyon\\S* (?:baskı|edisyon)\\S*|kutulu(?: set)?",
  "i"
);
// "2CD", "2 CDs", "2-disc" and "two-disc", but not "Adele 25 CD" or "Fantastic Four Disc".
const COUNT = "\\d{1,2}[x-]?(?:cd|dvd|lp)s?|\\d{1,2} ?x? ?(?:cds|dvds|lps|plak)|\\d{1,2}[ -]?dis[ck]s?|(?:two|three|four|five|six)-dis[ck]";
const FORMAT = "4k|uhd|ultra hd|blu-?ray|cds?|dvds?|lps?|vinyl|plak|kaset|cassette";
const WORDS = ["two", "three", "four", "five", "six"];
const PACKED = new RegExp(`\\b(?:${COUNT}|${FORMAT}|digital|widescreen|full ?screen|region|new|sealed|dis[ck]s?|edition|version|remaster(?:ed)?|import|${SPECIAL}|criterion|steelbook|box ?set|(?:19|20)\\d\\d)\\b|baskı|edisyon`, "i");
const TAIL = new RegExp(`(?:^|[\\s\\-–:,+/&|]+)(?:${COUNT}|(?:${FORMAT}) (?:brand )?new|(?:brand )?new sealed|${FORMAT}|digital(?: copy| code)?|widescreen|full ?screen|region \\d|sealed|dis[ck]s?|[-–:,+/&|])$`, "i");

/** Takes what a shop added off the end, and out of brackets. Empty if there was nothing else. */
function strip(text: string): string {
  // "(500) Days of Summer" keeps its brackets, and "LP - Lost On You" the name of its singer.
  let name = text.replace(/\([^()]*\)|\[[^[\]]*\]/g, (m) => (PACKED.test(m) ? " " : m)).replace(EDITION, " ").replace(/\s+/g, " ").trim();
  for (let before = ""; before !== name; ) {
    before = name;
    name = name.replace(TAIL, "").trim();
  }
  return name;
}

/** The film or album's own name, without what the shop added. */
export const bareTitle = (text: string): string => strip(text) || text.trim();

/** What a shop's product name says about the packaging: "Dune (2-Disc Special Edition) [Blu-ray]". */
export function packaging(text: string): { format?: string; discs?: number; edition?: string } {
  const name = strip(text);
  const rest = name && text.includes(name) ? text.replace(name, " ") : text;
  const format = [
    [/\b4k\b|\buhd\b|ultra hd/i, "4K UHD"], [/blu-?ray/i, "Blu-ray"], [/(?:\b|\dx?)dvds?\b/i, "DVD"],
    [/\bvinyl\b|\bplak\b|(?:\b|\dx?)lps?\b/i, "Vinyl"], [/\bcassette\b|\bkaset\b/i, "Cassette"], [/(?:\b|\dx?)cds?\b/i, "CD"],
  ].find(([re]) => (re as RegExp).test(rest))?.[1] as string | undefined;
  const count = rest.match(new RegExp(`\\b(?:${COUNT})\\b|[([]\\s*\\d{1,2} ?x? ?(?:cd|dvd|lp)\\b`, "i"))?.[0].toLowerCase() ?? "";
  const word = WORDS.findIndex((w) => count.startsWith(w));
  const discs = (word >= 0 ? word + 2 : Number(count.match(/\d+/)?.[0])) || undefined;
  return { format, discs, edition: rest.match(EDITION)?.[0] };
}

const BIG = /special|collector|limited|anniversary|deluxe|extended|ultimate|steelbook|\bbox|\bset\b|özel|koleksiyon|kutulu/i;

/** Whether it comes in a bigger case. The `big` property decides if the user set it. */
export function isBig(p: { type?: unknown; big?: unknown; discs?: unknown; seasons?: unknown; edition?: unknown; format?: unknown }): boolean {
  if (typeof p.big === "boolean") return p.big;
  const discs = Number(p.discs) || 1;
  const like = KIND[toKind(p.type) ?? "book"].like;
  if (like === "movie") return discs >= 3 || Number(p.seasons) > 1 || BIG.test(String(p.edition ?? ""));
  if (like === "music") return p.format !== "Vinyl" && (discs >= 2 || BIG.test(String(p.edition ?? "")));
  return false;
}

/** How many of it there are. Nothing is written for the usual one. */
export const copiesOf = (props: Record<string, unknown>): number => Math.max(1, Math.floor(Number(props.copies)) || 1);
