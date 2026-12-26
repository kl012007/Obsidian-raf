import type { BookData } from "../book";

export interface Provider {
  readonly id: string;
  readonly name: string;
  readonly about: string;
  /** Turkish stores: useful first for Turkish books, last for the rest. */
  readonly turkish?: boolean;
  /** Set when the source can use, or needs, a key. */
  readonly key?: { required: boolean; help: string; url: string };
  byIsbn(isbn: string, key: string): Promise<BookData | null>;
  byText(query: string, key: string): Promise<BookData[]>;
  /** Fetches what a search result leaves out. */
  details?(book: BookData, key: string): Promise<BookData | null>;
}
