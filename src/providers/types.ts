import type { BookData } from "../book";
import type { Kind } from "../kinds";

export interface Provider {
  readonly id: string;
  readonly name: string;
  readonly about: string;
  readonly kinds: readonly Kind[];
  /** Turkish stores: useful first for Turkish books, last for the rest. */
  readonly turkish?: boolean;
  /** Only asked for a barcode when no other source knows it, because it allows few requests. */
  readonly lastResort?: boolean;
  /** Set when the source can use, or needs, a key. */
  readonly key?: { required: boolean; help: string; url: string };
  byIsbn?(isbn: string, key: string): Promise<BookData | null>;
  /** For films and albums. The answer says which of the two it is. */
  byBarcode?(ean: string, key: string): Promise<BookData | null>;
  byText?(query: string, key: string, kind: Kind): Promise<BookData[]>;
  /** The same thing again by its address, for example to see whether a series got new episodes. Null if the address is another source's. */
  byUrl?(url: string, key: string): Promise<BookData | null>;
  /** Fetches what a search result leaves out. */
  details?(book: BookData, key: string): Promise<BookData | null>;
}

/** Catalogues list American barcodes with or without the leading zero. */
export const bothForms = (ean: string): string[] => (ean.startsWith("0") ? [ean, ean.slice(1)] : [ean]);
