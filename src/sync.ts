import { App, arrayBufferToBase64, base64ToArrayBuffer, Notice, TFile } from "obsidian";
import { toIsbn13 } from "./book";
import { AddResult, AddState, bookId, coverName, imageType } from "./library";
import type RafPlugin from "./main";
import { baseOf, Bases, baseTag, BookRecord, has, hash, Index, Joiner, merge, parseRecord, plan, same, Side, stampOf, Stamp, Tombstones, toParts } from "./sync-core";

/** The part of LAN Link's API that is used here. See github.com/kl012007/obsidian-lan-link */
interface LanLinkApi {
  version: number;
  open(): void;
  channel(id: string): {
    send(data: unknown): void;
    onMessage(cb: (data: unknown) => void): () => void;
    onStatus(cb: (connected: boolean, peerName: string | null) => void): () => void;
  };
}

type Message = { t: string; [key: string]: unknown };
export type ScanResult = AddResult & { message?: string };

const VERSION = 1;
const BATCH = 10;
const MAX_COVER = 3_000_000;
const STATES: AddState[] = ["added", "exists", "missing", "failed"];

/** Keeps the books the same on two devices, and lets one be the other's barcode scanner. */
export class Sync {
  peerName: string | null = null;
  private api: LanLinkApi | null = null;
  private channel: ReturnType<LanLinkApi["channel"]> | null = null;
  private cleanup: (() => void)[] = [];
  private joiner = new Joiner();
  private counter = 0;
  private me: string;
  private peerId: string | null = null;
  /** What each book looked like when this device and another last agreed on it, per device. */
  private bases: Record<string, Bases>;
  private dead: Tombstones;
  private queue: Promise<void> = Promise.resolve();
  private wanted: string[] = [];
  private waiting = new Set<string>();
  private stalled = 0;
  private received = 0;
  private quiet = true;
  private timers = new Map<string, number>();
  /** How often each book was sent back in this round, so two devices can never argue forever. */
  private echoes = new Map<string, number>();
  /** The last version seen of each book here. */
  private known = new Map<string, Stamp>();
  private mirrored = new Set<string>();
  private scans = new Map<string, (r: ScanResult) => void>();

  constructor(private app: App, private plugin: RafPlugin) {
    // Kept outside the plugin's settings, because those get copied between devices along with a vault.
    this.me = (app.loadLocalStorage("raf-device") as string | null) ?? crypto.randomUUID();
    app.saveLocalStorage("raf-device", this.me);
    this.bases = (app.loadLocalStorage("raf-sync-base") as Record<string, Bases> | null) ?? {};
    this.dead = (app.loadLocalStorage("raf-deleted") as Tombstones | null) ?? {};
  }

  get installed(): boolean {
    return !!this.api;
  }
  /** The other device runs Raf too. */
  get ready(): boolean {
    return !!this.peerName && !!this.peerId;
  }
  get remoteScan(): boolean {
    return this.app.loadLocalStorage("raf-remote-scan") === true;
  }
  set remoteScan(on: boolean) {
    this.app.saveLocalStorage("raf-remote-scan", on || null);
  }
  get sendsScans(): boolean {
    return this.ready && this.remoteScan;
  }

  attach(): void {
    this.detach();
    const plugins = (this.app as unknown as { plugins: { plugins: Record<string, { api?: LanLinkApi } | undefined> } }).plugins.plugins;
    const api = plugins["lan-link"]?.api;
    if (api?.version !== 1) return;
    this.api = api;
    void this.remember();
    this.channel = api.channel(this.plugin.manifest.id);
    this.cleanup = [
      this.channel.onMessage((data) => this.receive(data)),
      this.channel.onStatus((connected, name) => {
        this.reset();
        this.peerName = connected ? (name ?? "the other device") : null;
        // Sent by whoever is ready last too, so it doesn't matter which device starts first.
        if (connected) this.send({ t: "hello", v: VERSION, from: this.me, auto: this.plugin.settings.autoSync });
      }),
    ];
  }

  detach(): void {
    this.cleanup.forEach((stop) => stop());
    this.cleanup = [];
    this.api = this.channel = null;
    this.peerName = null;
    this.reset();
  }

  open(): void {
    if (this.api) this.api.open();
    else new Notice("Install and turn on LAN Link first, on both devices.");
  }

  private reset(): void {
    this.peerId = null;
    this.joiner.clear();
    this.wanted = [];
    this.waiting.clear();
    this.echoes.clear();
    window.clearTimeout(this.stalled);
    this.timers.forEach((t) => window.clearTimeout(t));
    this.timers.clear();
    this.scans.forEach((done) => done({ state: "failed", message: "The connection was lost" }));
    this.scans.clear();
  }

  private send(msg: Message): boolean {
    try {
      for (const part of toParts(msg, `${this.me}-${this.counter++}`)) this.channel?.send(part);
      return !!this.channel;
    } catch (e) {
      console.error("Raf: could not send", msg.t, e);
      return false;
    }
  }

  // Starting a sync

  syncNow(): void {
    if (!this.ready) {
      if (this.peerName) new Notice(`Raf isn't running on ${this.peerName}.`);
      else this.open();
      return;
    }
    this.quiet = false;
    void this.sendIndex(true);
  }

  /** Reads every book, also so that a later deletion knows what was deleted. */
  private async remember(): Promise<Index> {
    const books = await this.plugin.library.stamps();
    this.known = new Map(Object.entries(books));
    return books;
  }

  private async side(): Promise<Side> {
    const books = await this.remember();
    for (const id of Object.keys(this.dead)) if (has(books, id)) this.revive(id);
    return { books, dead: this.dead, tags: Object.fromEntries(Object.entries(this.base).map(([id, b]) => [id, baseTag(b)])) };
  }

  private async sendIndex(reply: boolean): Promise<void> {
    this.echoes.clear();
    this.send({ t: "index", ...(await this.side()), reply });
  }

  private get base(): Bases {
    return (this.bases[this.peerId ?? ""] ??= {});
  }

  private baseFor(id: string) {
    return has(this.base, id) ? this.base[id] : undefined;
  }

  private agree(r: BookRecord): void {
    this.base[r.id] = baseOf(r);
    this.store();
  }

  private sendBook(r: BookRecord): boolean {
    return this.send({ t: "book", r, b: baseTag(this.baseFor(r.id)) });
  }

  private store(): void {
    window.clearTimeout(this.timers.get("store"));
    this.timers.set("store", window.setTimeout(() => this.flush(), 500));
  }

  flush(): void {
    delete this.bases[""];
    this.app.saveLocalStorage("raf-sync-base", this.bases);
    this.app.saveLocalStorage("raf-deleted", this.dead);
  }

  // Receiving. Everything here comes from another device, so it is checked first.

  private receive(data: unknown): void {
    let m = data as Message | null;
    if (m?.t === "part") m = this.joiner.add(m) as Message | null;
    if (!m || typeof m !== "object") return;
    const msg = m;
    if (msg.t === "hello") return this.hello(msg);
    if (!this.peerId) return;
    // One at a time, so two messages about the same book can't overlap.
    this.queue = this.queue.then(() => this.handle(msg)).catch((e) => console.error("Raf: sync failed on", msg.t, e));
  }

  private hello(m: Message): void {
    if (m.v !== VERSION || typeof m.from !== "string") {
      new Notice("Update Raf on both devices to sync your books.");
      return;
    }
    const first = this.peerId !== m.from;
    this.peerId = m.from;
    if (first) this.send({ t: "hello", v: VERSION, from: this.me, auto: this.plugin.settings.autoSync });
    // LAN Link's demo device echoes everything, so it answers with this device's own id.
    if (first && this.plugin.settings.autoSync && m.from !== this.me) void this.sendIndex(m.auto !== true);
  }

  private async handle(m: Message): Promise<void> {
    switch (m.t) {
      case "index":
        return this.compare(m);
      case "want":
        for (const id of strings(m.ids).slice(0, BATCH)) {
          const r = await this.plugin.library.record(id);
          if (!r || !this.sendBook(r)) this.send({ t: "none", id });
        }
        return;
      case "none":
        return this.arrived(String(m.id));
      case "book":
        return this.takeBook(m);
      case "have": {
        const r = typeof m.id === "string" ? await this.plugin.library.record(m.id) : null;
        const stamp = toStamp(m.s);
        if (r && stamp && same(stampOf(r), stamp)) this.agree(r);
        return;
      }
      case "cover?": {
        const data = coverName(m.name) ? await this.plugin.library.readCover(m.name as string) : null;
        if (data && data.byteLength <= MAX_COVER) this.send({ t: "cover", name: m.name, d: arrayBufferToBase64(data) });
        return;
      }
      case "cover": {
        const name = coverName(m.name);
        if (!name || typeof m.d !== "string") return;
        const image = base64ToArrayBuffer(m.d);
        if (imageType(image)) await this.plugin.library.writeCover(name, image);
        return;
      }
      case "scan":
        return void this.remoteAdd(m);
      case "scanned":
        return this.scanAnswer(m);
      case "open-scanner":
        new Notice(`Scan a book for ${this.peerName}`);
        this.remoteScan = true;
        return this.plugin.openScanner();
    }
  }

  private async compare(m: Message): Promise<void> {
    const theirs: Side = { books: {}, dead: {}, tags: {} };
    for (const [id, x] of Object.entries((m.books ?? {}) as object)) {
      const s = toStamp(x);
      if (s) theirs.books[id] = s;
    }
    for (const [id, x] of Object.entries((m.dead ?? {}) as object)) {
      const s = toStamp((x as { s?: unknown } | null)?.s);
      if (s) theirs.dead[id] = { at: 0, s };
    }
    for (const [id, x] of Object.entries((m.tags ?? {}) as object)) if (typeof x === "string") theirs.tags[id] = x;

    const { library, settings } = this.plugin;
    const p = plan(await this.side(), theirs, this.base, settings.syncDeletions);
    for (const id of p.equal) {
      if (same(this.baseFor(id)?.s, theirs.books[id])) continue;
      const r = await library.record(id);
      if (r && same(stampOf(r), theirs.books[id])) this.agree(r);
    }
    for (const id of p.remove) {
      // The other device's deletion, so it isn't remembered as this one's.
      this.mirrored.add(id);
      delete this.base[id];
      await library.trash(id);
    }
    if (p.remove.length) new Notice(`Moved ${p.remove.length} book${p.remove.length > 1 ? "s" : ""} to the trash, as on ${this.peerName}`);
    if (m.reply === true) await this.sendIndex(false);
    this.received = 0;
    this.wanted = p.want;
    this.waiting.clear();
    if (p.want.length) this.askMore();
    else this.finish();
  }

  /** Asks for a few books at a time, so a big library doesn't flood the connection. */
  private askMore(): void {
    window.clearTimeout(this.stalled);
    const next = this.wanted.splice(0, BATCH);
    if (!next.length) return this.finish();
    this.waiting = new Set(next);
    this.send({ t: "want", ids: next });
    this.nudge();
  }

  /** Messages can get lost, so a batch that stops arriving is skipped. */
  private nudge(): void {
    window.clearTimeout(this.stalled);
    this.stalled = window.setTimeout(() => this.waiting.size && this.askMore(), 15_000);
  }

  private arrived(id: string): void {
    if (!this.waiting.delete(id)) return;
    if (this.waiting.size) this.nudge();
    else this.askMore();
  }

  private finish(): void {
    if (this.received || !this.quiet) {
      const n = this.received;
      new Notice(n ? `Synced ${n} book${n > 1 ? "s" : ""} from ${this.peerName}` : "Your books are up to date");
    }
    this.received = 0;
    this.quiet = true;
  }

  private async takeBook(m: Message): Promise<void> {
    const theirs = parseRecord(m.r);
    if (!theirs || bookId(theirs.props) !== theirs.id) return this.arrived(String((m.r as { id?: unknown } | null)?.id));
    const { id } = theirs;
    const { library } = this.plugin;
    const mine = await library.record(id);
    const base = this.baseFor(id);
    const merged = mine ? merge(mine, theirs, m.b === baseTag(base) ? base : undefined) : theirs;
    const stamp = stampOf(merged);
    if (!mine || !same(stamp, stampOf(mine))) {
      const cover = await library.save(merged);
      delete this.dead[id];
      this.received++;
      if (cover) this.send({ t: "cover?", name: cover });
    }
    if (same(stamp, stampOf(theirs))) {
      this.agree(merged);
      this.send({ t: "have", id, s: stamp });
    } else {
      const n = this.echoes.get(id) ?? 0;
      this.echoes.set(id, n + 1);
      if (n < 3) this.sendBook(merged);
    }
    this.arrived(id);
  }

  // Changes made on this device

  bookChanged(file: TFile): void {
    const added = bookId(this.plugin.library.props(file));
    if (added && has(this.dead, added)) this.revive(added);
    if (!this.installed) return;
    window.clearTimeout(this.timers.get(file.path));
    const push = async () => {
      this.timers.delete(file.path);
      const id = bookId(this.plugin.library.props(file));
      const r = id ? await this.plugin.library.record(id) : null;
      if (!r) return;
      this.known.set(r.id, stampOf(r));
      if (!this.ready || this.peerId === this.me || !this.plugin.settings.autoSync) return;
      if (same(stampOf(r), this.baseFor(r.id)?.s)) return;
      this.echoes.delete(r.id);
      this.sendBook(r);
    };
    this.timers.set(file.path, window.setTimeout(() => void push(), 2500));
  }

  /** A deleted book that is back counts as new, or the other device wouldn't hear of it. */
  private revive(id: string): void {
    delete this.dead[id];
    for (const base of Object.values(this.bases)) delete base[id];
    this.store();
  }

  bookDeleted(id: string): void {
    if (this.mirrored.delete(id)) return;
    this.dead[id] = { at: Date.now(), s: this.known.get(id) };
    this.store();
  }

  // Using one device as the other's scanner

  askForScanner(): void {
    if (!this.ready) this.syncNow();
    else if (this.send({ t: "open-scanner" })) new Notice(`Look at ${this.peerName} to scan`);
  }

  scan(isbn: string): Promise<ScanResult> {
    return new Promise((resolve) => {
      const k = hash(`${this.me}${this.counter++}${isbn}`);
      const timer = window.setTimeout(() => done({ state: "failed", message: `No answer from ${this.peerName}` }), 45_000);
      const done = (r: ScanResult) => {
        window.clearTimeout(timer);
        this.scans.delete(k);
        resolve(r);
      };
      this.scans.set(k, done);
      if (!this.send({ t: "scan", isbn, k })) done({ state: "failed", message: "Not connected" });
    });
  }

  private async remoteAdd(m: Message): Promise<void> {
    const isbn = toIsbn13(m.isbn);
    if (!isbn || typeof m.k !== "string") return;
    const r = await this.plugin.library.addIsbn(isbn);
    this.send({ t: "scanned", k: m.k, state: r.state, title: r.title ?? null });
    const what = r.title ?? isbn;
    if (r.state === "added") new Notice(`${this.peerName} added ${what}`);
    else if (r.state === "exists") new Notice(`${what} is already on your shelf`);
    else {
      new Notice(`Scanned ${isbn}, but no source could name it.`);
      this.plugin.openSearch("", isbn);
    }
  }

  private scanAnswer(m: Message): void {
    const state = STATES.find((s) => s === m.state);
    if (!state || typeof m.k !== "string") return;
    const title = typeof m.title === "string" ? m.title.slice(0, 300) : undefined;
    const message = { added: `Added on ${this.peerName}`, exists: `Already on ${this.peerName}`, missing: "No source knows this book", failed: "Couldn't look it up" }[state];
    this.scans.get(m.k)?.({ state, title, message });
  }
}

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);

const toStamp = (x: unknown): Stamp | null =>
  Array.isArray(x) && x.length === 2 && x.every((s) => typeof s === "string" && s.length < 40) ? (x as Stamp) : null;
