import { App, normalizePath, requestUrl, TAbstractFile, TFile, TFolder } from "obsidian";
import { BookData, compact, fold, toIsbn13 } from "./book";
import { completeHit, lookupIsbn, LookupOptions, SearchHit, SourceReport } from "./lookup";
import type { RafSettings } from "./settings-data";
import { BookRecord, Index, Props, safeName, stampOf } from "./sync-core";
import { applyTemplate, bookProps, joinNote, render, splitNote, STARTER_TEMPLATES, Status, today } from "./template";

export type AddState = "added" | "exists" | "missing" | "failed";
export interface AddResult {
  state: AddState;
  title?: string;
  file?: TFile;
  report?: SourceReport[];
}

/** Travels in place of a cover's path, because the other device may use another folder. */
const COVER = "raf-cover:";

export function bookId(props: Props | undefined | null): string | null {
  if (props?.type !== "book") return null;
  const isbn = toIsbn13(props.isbn);
  if (isbn) return isbn;
  if (typeof props.bookId === "string" && props.bookId) return props.bookId;
  const authors = Array.isArray(props.authors) ? props.authors : [props.authors];
  return `t:${fold(String(props.title ?? ""))}|${fold(String(authors[0] ?? ""))}`;
}

export class Library {
  /** Book id to its note. Rebuilt when asked for after something changed. */
  private index: Map<string, TFile> | null = null;
  private adding = new Map<string, Promise<AddResult>>();
  /** Notes just written, which Obsidian hasn't read the properties of yet. */
  private recent = new Map<string, TFile>();

  constructor(private app: App, private settings: () => RafSettings, private lookup: () => LookupOptions) {}

  get folder(): string {
    return normalizePath(this.settings().folder || "Books");
  }
  get basePath(): string {
    return `${this.folder}/Library.base`;
  }
  private get templates(): string {
    return `${this.folder}/Templates`;
  }
  private get covers(): string {
    return `${this.folder}/Covers`;
  }

  changed(): void {
    this.index = null;
  }

  books(): Map<string, TFile> {
    if (this.index) return this.index;
    const index = new Map<string, TFile>();
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (!this.owns(file)) continue;
      const id = bookId(this.props(file));
      if (id && !index.has(id)) index.set(id, file);
    }
    for (const [id, file] of this.recent) {
      if (this.props(file) || this.app.vault.getFileByPath(file.path) !== file) this.recent.delete(id);
      else if (!index.has(id)) index.set(id, file);
    }
    return (this.index = index);
  }

  owns(file: TAbstractFile): boolean {
    return file.path.startsWith(`${this.folder}/`) && !file.path.startsWith(`${this.templates}/`);
  }

  props(file: TFile): Props | undefined {
    return this.app.metadataCache.getFileCache(file)?.frontmatter;
  }

  find(book: BookData): TFile | undefined {
    const books = this.books();
    const isbn = toIsbn13(book.isbn);
    const known = isbn && books.get(isbn);
    if (known) return known;
    const title = fold(book.title ?? "");
    const author = fold(book.authors?.[0] ?? "");
    return [...books.values()].find((f) => {
      const p = this.props(f);
      // Another ISBN is another edition, so names only count when one of the two has none.
      if (isbn && toIsbn13(p?.isbn)) return false;
      return fold(String(p?.title ?? "")) === title && fold(String([p?.authors].flat()[0] ?? "")) === author;
    });
  }

  /** Looks up an ISBN and adds the book. Two quick scans of one book share the same work. */
  addIsbn(isbn: string, template?: string): Promise<AddResult> {
    const running = this.adding.get(isbn);
    if (running) return running;
    const work = this.addNew(isbn, template)
      .catch((e): AddResult => {
        console.error("Raf: could not add", isbn, e);
        return { state: "failed" };
      })
      .finally(() => this.adding.delete(isbn));
    this.adding.set(isbn, work);
    return work;
  }

  private async addNew(isbn: string, template?: string): Promise<AddResult> {
    const have = this.books().get(isbn);
    if (have) return { state: "exists", file: have, title: this.title(have) };
    const { book, report } = await lookupIsbn(isbn, this.lookup());
    if (!book.title) {
      const offline = report.every((r) => r.state === "failed" || r.state === "needs key");
      return { state: offline ? "failed" : "missing", report };
    }
    return { ...(await this.add(book, template)), report };
  }

  async addHit(hit: SearchHit, template?: string): Promise<AddResult> {
    const have = this.find(hit.merged);
    if (have) return { state: "exists", file: have, title: this.title(have) };
    return this.add(await completeHit(hit, this.lookup()), template);
  }

  async add(book: BookData, template = this.settings().template): Promise<AddResult> {
    const have = this.find(book);
    if (have) return { state: "exists", file: have, title: this.title(have) };
    await this.setUp();
    const cover = await this.saveCover(book);
    let note = render(await this.readTemplate(template), book, cover);
    if (!book.isbn) {
      const { props, body } = splitNote(note);
      note = joinNote({ ...props, bookId: crypto.randomUUID() }, body);
    }
    const file = await this.app.vault.create(this.freePath(book.title ?? "", book.authors?.[0]), note);
    this.remember(bookId(splitNote(note).props), file);
    return { state: "added", file, title: book.title };
  }

  private remember(id: string | null, file: TFile): void {
    if (id) this.recent.set(id, file);
    this.changed();
  }

  title(file: TFile): string {
    return String(this.props(file)?.title ?? file.basename);
  }

  /** Looks a book up again and fills in what its note is missing. Returns how many properties were added. */
  async refresh(file: TFile): Promise<number> {
    const before = this.props(file) ?? {};
    const isbn = toIsbn13(before.isbn);
    if (!isbn) throw new Error("This book has no ISBN to look up");
    const { book } = await lookupIsbn(isbn, this.lookup());
    if (!book.title) throw new Error("No source knows this book");
    const cover = before.cover ? undefined : await this.saveCover(book);
    let added = 0;
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      for (const [k, v] of Object.entries(compact(bookProps(book, cover) as unknown as BookData))) {
        if (fm[k] === undefined || fm[k] === null || fm[k] === "") {
          fm[k] = v;
          added++;
        }
      }
    });
    return added;
  }

  async setStatus(file: TFile, status: Status): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm: Props) => {
      fm.status = status;
      if (status === "reading" && !fm.started) fm.started = today();
      if (status === "finished") {
        if (!fm.finished) fm.finished = today();
        if (typeof fm.pages === "number") fm.progress = fm.pages;
      }
    });
  }

  // Templates

  templateNames(): string[] {
    const folder = this.app.vault.getAbstractFileByPath(this.templates);
    const own = folder instanceof TFolder ? folder.children.filter((f): f is TFile => f instanceof TFile && f.extension === "md") : [];
    return (own.length ? own.map((f) => f.basename) : Object.keys(STARTER_TEMPLATES)).sort();
  }

  templateFile(name: string): TFile | null {
    return this.app.vault.getFileByPath(`${this.templates}/${name}.md`);
  }

  private async readTemplate(name: string): Promise<string> {
    const file = this.templateFile(name);
    return file ? this.app.vault.read(file) : (STARTER_TEMPLATES[name] ?? STARTER_TEMPLATES.Book);
  }

  async useTemplate(file: TFile, name: string): Promise<void> {
    const p = this.props(file) ?? {};
    const text = (k: string) => (typeof p[k] === "string" || typeof p[k] === "number" ? String(p[k]) : undefined);
    const many = (k: string) => (Array.isArray(p[k]) ? (p[k] as unknown[]).map(String) : text(k) ? [text(k) as string] : undefined);
    const book: BookData = {
      source: "", title: this.title(file), subtitle: text("subtitle"), originalTitle: text("originalTitle"), authors: many("authors"),
      translators: many("translators"), publisher: text("publisher"), year: Number(p.year) || undefined, pages: Number(p.pages) || undefined,
      isbn: text("isbn"), language: text("language"), genres: many("genres"), url: text("url"),
    };
    const rendered = render(await this.readTemplate(name), book, text("cover"));
    await this.app.vault.process(file, (note) => applyTemplate(note, rendered));
  }

  // Files

  /** Creates the folders, starter templates and Library.base if they aren't there. */
  async setUp(): Promise<void> {
    const { vault } = this.app;
    const fresh = !(await vault.adapter.exists(this.templates));
    await this.ensureFolder(this.templates);
    if (fresh) for (const [name, text] of Object.entries(STARTER_TEMPLATES)) await vault.create(`${this.templates}/${name}.md`, text);
    if (!(await vault.adapter.exists(this.basePath))) await vault.create(this.basePath, baseFile(this.folder));
  }

  private async ensureFolder(path: string): Promise<void> {
    let at = "";
    for (const part of path.split("/")) {
      at = at ? `${at}/${part}` : part;
      if (!(await this.app.vault.adapter.exists(at))) await this.app.vault.createFolder(at);
    }
  }

  private freePath(title: string, author?: string): string {
    const taken = new Set(this.app.vault.getAllLoadedFiles().map((f) => f.path.toLowerCase()));
    const name = safeName(title);
    const options = [name, ...(author ? [safeName(`${name} (${author})`)] : [])];
    for (let n = 2; ; n++) {
      for (const o of options.splice(0)) {
        const path = `${this.folder}/${o}.md`;
        if (!taken.has(path.toLowerCase())) return path;
      }
      options.push(`${name} ${n}`);
    }
  }

  private async saveCover(book: BookData): Promise<string | undefined> {
    const urls = book.covers ?? (book.cover ? [book.cover] : []);
    if (!this.settings().downloadCovers) return urls[0];
    let unreachable: string | undefined;
    for (const url of urls.slice(0, 5)) {
      try {
        const res = await requestUrl({ url, throw: false });
        const ext = res.status < 400 ? imageType(res.arrayBuffer) : null;
        if (!ext) continue;
        return coverLink(await this.writeCover(`${book.isbn ?? safeName(book.title ?? "cover")}.${ext}`, res.arrayBuffer));
      } catch {
        unreachable ??= url; // Try the next source's cover.
      }
    }
    // Shown from the web instead, once there is a connection.
    return unreachable;
  }

  /** Never replaces an image that is already there. */
  async writeCover(name: string, data: ArrayBuffer): Promise<string> {
    const path = `${this.covers}/${name}`;
    await this.ensureFolder(this.covers);
    if (!(await this.app.vault.adapter.exists(path))) await this.app.vault.createBinary(path, data);
    return path;
  }

  /** An address the shelf can show, from a link or a web address. */
  coverSrc(file: TFile): string | null {
    const raw = this.props(file)?.cover;
    if (typeof raw !== "string" || !raw) return null;
    if (/^https:\/\//.test(raw)) return raw;
    const target = this.app.metadataCache.getFirstLinkpathDest(raw.replace(/^!?\[\[|\]\]$/g, "").split("|")[0], file.path);
    return target ? this.app.vault.getResourcePath(target) : null;
  }

  // Syncing

  async record(id: string): Promise<BookRecord | null> {
    const file = this.books().get(id);
    if (!file) return null;
    const { props, body } = splitNote(await this.app.vault.cachedRead(file));
    if (typeof props.cover === "string") {
      const local = props.cover.match(/^!?\[\[(.+?)(\|.*)?\]\]$/)?.[1];
      if (local?.startsWith(`${this.covers}/`)) props.cover = COVER + local.slice(this.covers.length + 1);
    }
    return { id, name: file.basename, props, body, mtime: file.stat.mtime };
  }

  async stamps(): Promise<Index> {
    const out: Index = {};
    for (const id of this.books().keys()) {
      const r = await this.record(id).catch(() => null); // A note with broken properties is left alone.
      if (r) out[id] = stampOf(r);
    }
    return out;
  }

  /** Saves a synced book. Returns the name of a cover that is missing here, if any. */
  async save(r: BookRecord): Promise<string | null> {
    const props = { ...r.props, type: "book" } as Props;
    let missing: string | null = null;
    if (typeof props.cover === "string" && props.cover.startsWith(COVER)) {
      const name = coverName(props.cover.slice(COVER.length));
      if (name) {
        props.cover = coverLink(`${this.covers}/${name}`);
        if (!(await this.app.vault.adapter.exists(`${this.covers}/${name}`))) missing = name;
      } else delete props.cover;
    }
    const note = joinNote(props, r.body);
    const file = this.books().get(r.id);
    if (file) await this.app.vault.process(file, () => note);
    else {
      await this.setUp();
      this.remember(r.id, await this.app.vault.create(this.freePath(r.name), note));
    }
    this.changed();
    return missing;
  }

  async trash(id: string): Promise<void> {
    const file = this.books().get(id);
    if (file) await this.app.fileManager.trashFile(file);
    this.changed();
  }

  async readCover(name: string): Promise<ArrayBuffer | null> {
    const file = coverName(name) && this.app.vault.getFileByPath(`${this.covers}/${name}`);
    return file ? this.app.vault.readBinary(file) : null;
  }
}

const coverLink = (path: string) => `[[${path}]]`;

/** Only a plain image file name, never a path. */
export const coverName = (s: unknown): string | null =>
  typeof s === "string" && /^[^\x00-\x1f\\/:*?"<>|#^[\].][^\x00-\x1f\\/:*?"<>|#^[\]]{0,150}\.(jpg|png|webp|gif)$/.test(s) ? s : null;

/** Looks at the data itself: some sites answer with a web page or a 1-pixel image instead of an error. */
export function imageType(data: ArrayBuffer): "jpg" | "png" | "webp" | "gif" | null {
  if (data.byteLength < 1000) return null;
  const b = new Uint8Array(data, 0, 12);
  const text = String.fromCharCode(...b);
  if (b[0] === 0xff && b[1] === 0xd8) return "jpg";
  if (text.startsWith("\x89PNG")) return "png";
  if (text.startsWith("RIFF") && text.endsWith("WEBP")) return "webp";
  return text.startsWith("GIF8") ? "gif" : null;
}

const baseFile = (folder: string): string => `filters:
  and:
    - file.inFolder(${JSON.stringify(folder)})
    - note.type == "book"
formulas:
  read: if(pages, (progress / pages * 100).round() + "%", "")
properties:
  file.name:
    displayName: Book
  formula.read:
    displayName: Read
views:
  - type: raf-shelf
    name: Shelf
    groupBy:
      property: note.status
      direction: ASC
    sort:
      - property: note.added
        direction: DESC
  - type: table
    name: Everything
    order:
      - file.name
      - note.authors
      - note.status
      - formula.read
      - note.rating
      - note.year
      - note.pages
      - note.publisher
      - note.language
    sort:
      - property: note.title
        direction: ASC
  - type: cards
    name: Finished
    filters:
      and:
        - note.status == "finished"
    image: note.cover
    imageAspectRatio: 1.5
    order:
      - file.name
      - note.authors
      - note.rating
      - note.finished
    sort:
      - property: note.finished
        direction: DESC
`;
