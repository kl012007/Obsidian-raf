import { App, arrayBufferToBase64, base64ToArrayBuffer, Events, Notice, TFile } from "obsidian";
import { toCode } from "./book";
import { labelText, laterOf, Labels, NO_LABELS, readLabels } from "./labels";
import { KINDS } from "./kinds";
import { followUse, MAIN, Offer, readOffers } from "./libraries";
import { AddResult, AddState, bookId, coverName, imageType, Library } from "./library";
import type RafPlugin from "./main";
import { ORDER, readOrder, sumsOf } from "./order";
import { money } from "./purchase";
import { baseOf, Bases, baseTag, BookRecord, has, hash, Index, Joiner, merge, parseRecord, plan, same, Side, stampOf, Stamp, Tombstones, toParts } from "./sync-core";
import { locale, t } from "./words";

interface LinkPeer {
  id: string;
  name: string;
}

/** The part of LAN Link's API that is used here. See github.com/kl012007/obsidian-lan-link */
interface LanLinkApi {
  version: number;
  open(): void;
  channel(id: string): {
    /** `to`, `from` and `onPeers` came with LAN Link 0.4. Before that there was only one other device. */
    send(data: unknown, to?: string): void;
    onMessage(cb: (data: unknown, from?: LinkPeer) => void): () => void;
    onStatus(cb: (connected: boolean, peerName: string | null) => void): () => void;
    onPeers?(cb: (peers: LinkPeer[]) => void): () => void;
  };
}

type Message = { t: string; [key: string]: unknown };
export type ScanResult = AddResult & { message?: string };

/** Something that was scanned, by another device or this one. */
export interface Scan {
  /** The scanner's Raf id. */
  by: string;
  code: string;
  at: number;
  state: "busy" | AddState;
  /** The id of the library it went to. */
  lib: string;
  labels: Labels["list"];
  title?: string;
  path?: string;
  /** How many there are, if this scan counted another copy. */
  copies?: number;
}

const VERSION = 1;
const BATCH = 10;
const MAX_COVER = 3_000_000;
const MAX_SCANS = 1000;
const STATES: AddState[] = ["added", "exists", "missing", "failed"];

const OLD_KINDS = ["book", "movie", "music"];

/** In the place of a scanner's id: the labels that all of them get. */
export const SHARED = "";

const SYNCING = new Set(["index", "want", "none", "book", "have", "cover?", "cover"]);

/** One connected device. */
export class Peer {
  /** Its Raf id. Null until it has said hello, so also when Raf isn't running there. */
  id: string | null = null;
  readonly joiner = new Joiner();
  queue: Promise<void> = Promise.resolve();
  wanted: string[] = [];
  waiting = new Set<string>();
  stalled = 0;
  received = 0;
  quiet = true;
  /** The kinds of things that its version knows. It would make new notes of the others again and again. */
  kinds: readonly string[] = OLD_KINDS;
  told = false;
  /** What libraries it has. Empty for older versions, which have one. */
  libraries: Offer[] = [];
  /** The books it had when it last listed them. */
  shown = new Set<string>();
  /** How often each book was sent back in this round, so two devices can never argue forever. */
  readonly echoes = new Map<string, number>();

  constructor(readonly link: string, public name: string) {}
}

/**
 * Keeps a library the same on every connected device. Each library has a Sync and a LAN Link channel of its own.
 * The one of the first library also lets devices be barcode scanners for another, into any library.
 * Triggers "change" when a device, a scan or a label changed.
 */
export class Sync extends Events {
  /** By LAN Link's id. */
  private peers = new Map<string, Peer>();
  /** Newest first. Filled on the device that scans are sent to. */
  scans: Scan[] = [];
  /** Names of devices that sent scans, also after they left. */
  readonly names = new Map<string, string>();
  readonly me: string;
  private api: LanLinkApi | null = null;
  private channel: ReturnType<LanLinkApi["channel"]> | null = null;
  private cleanup: (() => void)[] = [];
  private counter = 0;
  /** What each book looked like when this device and another last agreed on it, per device. */
  private bases: Record<string, Bases>;
  private dead: Tombstones;
  private timers = new Map<string, number>();
  /** The last version seen of each book here. */
  private known = new Map<string, Stamp>();
  /** Being moved to the trash right now because another device did. */
  private mirrored = new Set<string>();
  /** Each note's id when it was last readable. */
  private ids = new Map<TFile, string>();
  /** Deletions that are over with here, followed or undone, and when they were made. None is followed twice. */
  private past: Record<string, number>;
  /** Ids that shouldn't come back: ones that changed, with the new id, and ones moved out of the library. */
  private left: Record<string, string>;
  /** What each scanner writes on its scans, by Raf id, this device included. */
  private labels: Record<string, Labels>;
  /** Scans without an answer yet. They are sent again after a lost connection. */
  private asked = new Map<string, { to: string; msg: Message; done: (r: ScanResult) => void }>();
  private said = new Set<string>();
  /** Answers to the last scans, in case one is asked for twice. */
  private answers = new Map<string, Promise<Message>>();

  constructor(private app: App, private plugin: RafPlugin, private library: Library = plugin.library) {
    super();
    // Kept outside the plugin's settings, because those get copied between devices along with a vault.
    this.me = (app.loadLocalStorage("raf-device") as string | null) ?? crypto.randomUUID();
    app.saveLocalStorage("raf-device", this.me);
    this.bases = (app.loadLocalStorage(this.key("raf-sync-base")) as Record<string, Bases> | null) ?? {};
    this.dead = (app.loadLocalStorage(this.key("raf-deleted")) as Tombstones | null) ?? {};
    this.past = (app.loadLocalStorage(this.key("raf-past")) as Record<string, number> | null) ?? {};
    this.left = (app.loadLocalStorage(this.key("raf-left")) as Record<string, string> | null) ?? {};
    this.labels = {};
    for (const [id, x] of Object.entries((app.loadLocalStorage("raf-labels") as object | null) ?? {})) {
      const labels = readLabels(x);
      if (labels) this.labels[id] = labels;
    }
  }

  /** The one that also takes care of scanning. */
  private get isMain(): boolean {
    return this.library.id === MAIN;
  }
  private key(name: string): string {
    return this.isMain ? name : `${name}/${this.library.id}`;
  }
  /** Behind messages, when there are several libraries. */
  private get inLibrary(): string {
    return this.plugin.libraries.length > 1 ? ` · ${this.library.name}` : "";
  }

  /** After the library was removed here. What the other devices have stays. */
  forget(): void {
    this.detach();
    for (const name of ["raf-sync-base", "raf-deleted", "raf-past", "raf-left"]) this.app.saveLocalStorage(this.key(name), null);
  }

  get installed(): boolean {
    return !!this.api;
  }
  /** Connected devices that run Raf too. */
  get ready(): Peer[] {
    return [...this.peers.values()].filter((p) => p.id);
  }
  /** Connected devices where Raf hasn't answered. */
  get silent(): Peer[] {
    return [...this.peers.values()].filter((p) => !p.id);
  }

  /** The device that scans are sent to, if one is chosen and connected. */
  get target(): Peer | null {
    const id = this.app.loadLocalStorage("raf-scan-to") as string | null;
    return this.ready.find((p) => p.id === id) ?? null;
  }
  /** Name of the device that scans should go to, while it isn't connected. */
  get away(): string | null {
    const id = this.app.loadLocalStorage("raf-scan-to") as string | null;
    return id && !this.target ? (this.names.get(id) ?? t("the other device")) : null;
  }
  sendScansTo(peer: Peer | null): void {
    this.app.saveLocalStorage("raf-scan-to", peer?.id ?? null);
    if (peer) this.sendLabels(peer, this.me);
    this.trigger("change");
  }

  attach(): void {
    this.detach();
    void this.remember(); // also without LAN Link, so that later deletions are known
    const plugins = (this.app as unknown as { plugins: { plugins: Record<string, { api?: LanLinkApi } | undefined> } }).plugins.plugins;
    const api = plugins["lan-link"]?.api;
    if (api?.version !== 1) return;
    this.api = api;
    const channel = (this.channel = api.channel(this.key(this.plugin.manifest.id)));
    this.cleanup = [
      channel.onMessage((data, from) => {
        const peer = this.peers.get(from?.id ?? "");
        if (peer) this.receive(peer, data);
      }),
      channel.onPeers
        ? channel.onPeers((peers) => this.connected(peers))
        : channel.onStatus((connected, name) => this.connected(connected ? [{ id: "", name: name ?? t("the other device") }] : [], true)),
    ];
  }

  /** `fresh` when a device may have come back under the same id without this having seen it leave. */
  private connected(now: LinkPeer[], fresh = false): void {
    for (const [link, peer] of this.peers) if (fresh || !now.some((p) => p.id === link)) this.drop(peer);
    for (const { id, name } of now) {
      const known = this.peers.get(id);
      if (known) known.name = name;
      else {
        const peer = new Peer(id, name);
        this.peers.set(id, peer);
        this.greet(peer, false);
      }
      const raf = this.peers.get(id)?.id;
      if (raf) this.names.set(raf, name);
    }
    this.trigger("change");
  }

  private drop(peer: Peer): void {
    if (this.timers.has("store")) this.flush();
    window.clearTimeout(peer.stalled);
    peer.waiting.clear();
    peer.joiner.clear();
    peer.id = null;
    this.peers.delete(peer.link);
  }

  detach(): void {
    this.cleanup.forEach((stop) => stop());
    this.cleanup = [];
    this.api = this.channel = null;
    for (const peer of [...this.peers.values()]) this.drop(peer);
    this.timers.forEach((t) => window.clearTimeout(t));
    this.timers.clear();
  }

  /** `re` marks an answer. Everything else gets one, so it doesn't matter which device starts first or restarts. */
  private greet(peer: Peer, re: boolean): void {
    this.send(peer, { t: "hello", v: VERSION, from: this.me, auto: this.plugin.settings.autoSync && this.library.syncs, re, kinds: [...KINDS, ORDER] });
  }

  open(): void {
    if (this.api) this.api.open();
    else new Notice(t("Install and turn on LAN Link first, on both devices."));
  }

  private send(peer: Peer, msg: Message): boolean {
    try {
      for (const part of toParts(msg, `${this.me}-${this.counter++}`)) this.channel?.send(part, peer.link || undefined);
      return !!this.channel;
    } catch (e) {
      console.error("Raf: could not send", msg.t, e);
      return false;
    }
  }

  // Starting a sync

  syncNow(): void {
    if (!this.library.syncs) return;
    if (!this.ready.length) {
      const [other] = this.silent;
      if (other) new Notice(t`Raf isn't running on ${other.name}.`);
      else this.open();
      return;
    }
    for (const peer of this.ready) {
      peer.quiet = false;
      void this.sendIndex(peer, true);
    }
  }

  /** Reads every book, also so that a later deletion knows what was deleted. */
  private async remember(): Promise<Index> {
    const books = await this.library.stamps();
    this.known = new Map(Object.entries(books));
    for (const [id, file] of this.library.books()) this.ids.set(file, id);
    return books;
  }

  private async side(peer: Peer): Promise<Side> {
    const books = await this.remember();
    for (const id of Object.keys(this.dead)) if (has(books, id) && !this.mirrored.has(id)) this.revive(id);
    return { books, dead: this.dead, tags: Object.fromEntries(Object.entries(this.baseOf(peer)).map(([id, b]) => [id, baseTag(b)])) };
  }

  private async sendIndex(peer: Peer, reply: boolean): Promise<void> {
    if (!this.library.syncs) return;
    peer.echoes.clear();
    const { books, dead, tags } = await this.side(peer);
    const unknown = [...this.library.books()].filter(([, file]) => !peer.kinds.includes(String(this.library.props(file)?.type)) && this.library.props(file)).map(([id]) => id);
    for (const id of unknown) delete books[id];
    if (unknown.length && !peer.told) {
      peer.told = true;
      new Notice(t`Update Raf on ${peer.name} to sync ${unknown.length === 1 ? t("1 note") : t`${unknown.length} notes`} of a new kind too.`);
    }
    const back = Object.fromEntries(Object.entries(this.past).filter(([id]) => has(books, id)));
    if (peer.id) this.send(peer, { t: "index", books, dead, tags, back, reply });
  }

  private baseOf(peer: Peer): Bases {
    return peer.id ? (this.bases[peer.id] ??= {}) : {};
  }

  private baseFor(peer: Peer, id: string) {
    const bases = this.baseOf(peer);
    return has(bases, id) ? bases[id] : undefined;
  }

  private agree(peer: Peer, r: BookRecord): void {
    this.baseOf(peer)[r.id] = baseOf(r);
    this.store();
  }

  private sendBook(peer: Peer, r: BookRecord): boolean {
    if (!peer.kinds.includes(String(r.props.type))) return false;
    const was = Object.keys(this.left).filter((old) => this.left[old] === r.id);
    return this.send(peer, { t: "book", r, b: baseTag(this.baseFor(peer, r.id)), ...(was.length ? { was } : {}) });
  }

  private store(): void {
    window.clearTimeout(this.timers.get("store"));
    this.timers.set("store", window.setTimeout(() => this.flush(), 500));
  }

  flush(): void {
    window.clearTimeout(this.timers.get("store"));
    this.timers.delete("store");
    this.app.saveLocalStorage(this.key("raf-sync-base"), this.bases);
    this.app.saveLocalStorage(this.key("raf-deleted"), this.dead);
    this.app.saveLocalStorage(this.key("raf-past"), this.past);
    this.app.saveLocalStorage(this.key("raf-left"), this.left);
    if (this.isMain) this.app.saveLocalStorage("raf-labels", this.labels);
  }

  // Receiving. Everything here comes from another device, so it is checked first.

  private receive(peer: Peer, data: unknown): void {
    let m = data as Message | null;
    if (m?.t === "part") m = peer.joiner.add(m) as Message | null;
    if (!m || typeof m !== "object") return;
    const msg = m;
    if (msg.t === "hello") return this.hello(peer, msg);
    if (!peer.id) return;
    // One at a time, so two messages about the same book can't overlap.
    peer.queue = peer.queue.then(() => (peer.id ? this.handle(peer, msg) : undefined)).catch((e) => console.error("Raf: sync failed on", msg.t, e));
  }

  private hello(peer: Peer, m: Message): void {
    if (m.v !== VERSION || typeof m.from !== "string" || !/^[\da-f-]{36}$/i.test(m.from)) {
      new Notice(t`Update Raf on this device and ${peer.name} to sync your library.`);
      return;
    }
    // A greeting that isn't an answer means it just started, even if it was known before.
    const first = peer.id !== m.from || m.re !== true;
    peer.id = m.from;
    peer.kinds = Array.isArray(m.kinds) ? strings(m.kinds) : OLD_KINDS;
    this.names.set(m.from, peer.name);
    // LAN Link's demo device echoes everything, so it answers with this device's own id.
    const real = m.from !== this.me;
    if (m.re !== true && real) this.greet(peer, true);
    if (first && real) {
      if (this.plugin.settings.autoSync) void this.sendIndex(peer, m.auto !== true);
      if (this.plugin.settings.autoSync && this.library.syncs && peer.kinds !== OLD_KINDS) void this.askBills(peer);
      if (!this.isMain) return;
      this.sendLibraries(peer);
      this.sendLabels(peer, this.me);
      this.share(m.from);
      this.sendLabels(peer, m.from);
      for (const { to, msg } of this.asked.values()) if (to === m.from) this.send(peer, msg);
    }
    this.trigger("change");
  }

  /** Photos that didn't come with their note, as the connection broke or this device had an older version. */
  private async askBills(peer: Peer): Promise<void> {
    for (const name of await this.library.missingBills()) this.send(peer, { t: "cover?", name, bill: true });
  }

  private async handle(peer: Peer, m: Message): Promise<void> {
    if (!this.library.syncs && SYNCING.has(m.t)) return;
    if (!this.isMain && !SYNCING.has(m.t)) return;
    switch (m.t) {
      case "index":
        return this.compare(peer, m);
      case "want":
        for (const id of strings(m.ids).slice(0, BATCH)) {
          const r = await this.library.record(id);
          if (!r || !this.sendBook(peer, r)) this.send(peer, { t: "none", id });
        }
        return;
      case "none":
        return this.arrived(peer, String(m.id));
      case "book":
        return this.takeBook(peer, m);
      case "have": {
        const r = typeof m.id === "string" ? await this.library.record(m.id) : null;
        const stamp = toStamp(m.s);
        if (r && stamp && same(stampOf(r), stamp)) this.agree(peer, r);
        return;
      }
      case "cover?": {
        const data = coverName(m.name) ? await this.library.readCover(m.name as string, m.bill === true) : null;
        if (data && data.byteLength <= MAX_COVER) this.send(peer, { t: "cover", name: m.name, d: arrayBufferToBase64(data), ...(m.bill === true ? { bill: true } : {}) });
        return;
      }
      case "cover": {
        const name = coverName(m.name);
        if (!name || typeof m.d !== "string") return;
        const image = base64ToArrayBuffer(m.d);
        if (imageType(image)) await this.library.writeCover(name, image, m.bill === true);
        return;
      }
      case "scan":
        return void this.remoteAdd(peer, m);
      case "scanned":
        return this.scanAnswer(peer, m);
      case "labels": {
        const labels = readLabels(m.labels);
        // Its own, or this device's as changed over there.
        if (labels && (m.of === peer.id || m.of === this.me)) this.takeLabels(peer, m.of as string, labels);
        return;
      }
      case "libraries":
        peer.libraries = readOffers(m.list);
        this.offer(peer);
        void this.followUses(peer).catch((e) => console.error("Raf: could not follow the settings of", peer.name, e));
        return void this.trigger("change");
      case "open-scanner":
        new Notice(t`Scan something for ${peer.name}`);
        this.sendScansTo(peer);
        return this.plugin.openScanner();
      case "open-order": {
        const offer = peer.libraries.find((l) => l.id === m.lib);
        if (offer) this.plugin.takeOrders(offer, peer.name);
      }
    }
  }

  private sendLibraries(peer: Peer): void {
    this.send(peer, { t: "libraries", list: this.plugin.libraries.map((l) => ({ id: l.id, name: l.name, sync: l.syncs, ...l.use })) });
  }
  /** Whether it is an inventory, and its currency and VAT, are the same on every device. */
  private async followUses(peer: Peer): Promise<void> {
    if (peer.id === this.me) return;
    for (const offer of peer.libraries) {
      const config = this.plugin.settings.libraries.find((l) => l.id === offer.id);
      const next = config && followUse(config, offer);
      if (!config || !next) continue;
      await this.plugin.change(next);
      if (!!config.inventory !== !!next.inventory) new Notice(next.inventory ? t`“${config.name}” is an inventory now, as on ${peer.name}` : t`“${config.name}” isn't an inventory any more, as on ${peer.name}`);
    }
  }
  /** Opens the window for a new order on other devices. */
  askForOrders(library: Library): void {
    if (!library.syncs) return void new Notice(t`Turn on syncing for “${library.name}” first.`);
    const able = this.others().filter((p) => p.kinds.includes(ORDER) && this.send(p, { t: "open-order", lib: library.id }));
    if (able.length) new Notice(t`Look at ${able.map((p) => p.name).join(t(" and "))} to take orders`);
    else if (this.others().length) new Notice(t("Update Raf on the other devices to take orders there."));
    else this.syncNow();
  }
  /** After one was added, renamed or removed here. */
  librariesChanged(): void {
    for (const peer of this.others()) this.sendLibraries(peer);
    this.trigger("change");
  }
  /** Libraries that only other devices have. */
  get offers(): (Offer & { from: string })[] {
    const all = this.others().flatMap((p) => p.libraries.filter((o) => o.sync && !this.plugin.libraryById(o.id)).map((o) => ({ ...o, from: p.name })));
    return all.filter((o, i) => all.findIndex((x) => x.id === o.id) === i);
  }
  /** Says once that there is a library to sync. Nothing is added without being asked for. */
  private offer(peer: Peer): void {
    const said = strings(this.app.loadLocalStorage("raf-offered"));
    const fresh = this.offers.filter((o) => !said.includes(o.id));
    if (!fresh.length) return;
    this.app.saveLocalStorage("raf-offered", [...said, ...fresh.map((o) => o.id)]);
    new Notice(t`${peer.name} also has ${fresh.map((o) => `“${o.name}”`).join(t(" and "))}. To sync that library, add it in Raf's settings.`, 10_000);
  }

  private async compare(peer: Peer, m: Message): Promise<void> {
    const theirs: Side = { books: {}, dead: {}, tags: {} };
    for (const [id, x] of Object.entries((m.books ?? {}) as object)) {
      const s = toStamp(x);
      if (s) theirs.books[id] = s;
    }
    peer.shown = new Set(Object.keys(theirs.books));
    for (const [id, x] of Object.entries((m.dead ?? {}) as object)) {
      const { s, at } = (x ?? {}) as { s?: unknown; at?: unknown };
      const stamp = toStamp(s);
      // Followed before, so it is here again because the user wanted it back.
      if (stamp && typeof at === "number" && this.past[id] !== at) theirs.dead[id] = { at, s: stamp };
    }
    for (const [id, at] of Object.entries((m.back ?? {}) as object)) if (has(this.dead, id) && this.dead[id].at === at) this.revive(id);
    for (const [id, x] of Object.entries((m.tags ?? {}) as object)) if (typeof x === "string") theirs.tags[id] = x;
    // Deleted on both: the later deletion counts, so that bringing it back undoes both.
    for (const [id, theirDead] of Object.entries(theirs.dead)) if (has(this.dead, id) && this.dead[id].at < theirDead.at) this.dead[id] = theirDead;

    const { library } = this;
    const { settings } = this.plugin;
    const p = plan(await this.side(peer), theirs, this.baseOf(peer), settings.syncDeletions);
    const hidden = new Set([...this.ids].filter(([file]) => library.unreadable(file)).map(([, id]) => id));
    p.want = p.want.filter((id) => !hidden.has(id) && !(has(this.left, id) && !this.left[id]));
    for (const id of p.equal) {
      if (same(this.baseFor(peer, id)?.s, theirs.books[id])) continue;
      const r = await library.record(id);
      if (r && same(stampOf(r), theirs.books[id])) this.agree(peer, r);
    }
    for (const id of p.remove) {
      this.mirrored.add(id);
      // Kept as it was made there, so that it reaches a third device as the same deletion.
      this.past[id] = theirs.dead[id].at;
      this.dead[id] = theirs.dead[id];
      for (const base of Object.values(this.bases)) delete base[id];
      this.store();
      await library.trash(id);
      // Obsidian may not say what was deleted, and then the next deletion must still count.
      window.setTimeout(() => this.mirrored.delete(id), 10_000);
    }
    if (p.remove.length) new Notice(t`Moved ${p.remove.length} note${p.remove.length > 1 ? "s" : ""} to the trash, as on ${peer.name}${this.inLibrary}`);
    if (p.remove.length) this.spread();
    if (m.reply === true) await this.sendIndex(peer, false);
    peer.received = 0;
    peer.wanted = p.want;
    peer.waiting.clear();
    if (p.want.length) this.askMore(peer);
    else this.finish(peer);
  }

  /** Asks for a few books at a time, so a big library doesn't flood the connection. */
  private askMore(peer: Peer): void {
    window.clearTimeout(peer.stalled);
    const next = peer.wanted.splice(0, BATCH);
    if (!next.length) return this.finish(peer);
    peer.waiting = new Set(next);
    this.send(peer, { t: "want", ids: next });
    this.nudge(peer);
  }

  /** Messages can get lost, so a batch that stops arriving is skipped. */
  private nudge(peer: Peer): void {
    window.clearTimeout(peer.stalled);
    peer.stalled = window.setTimeout(() => peer.waiting.size && this.askMore(peer), 15_000);
  }

  private arrived(peer: Peer, id: string): void {
    if (!peer.waiting.delete(id)) return;
    if (peer.waiting.size) this.nudge(peer);
    else this.askMore(peer);
  }

  private finish(peer: Peer): void {
    const n = peer.received;
    if (n || !peer.quiet) new Notice(n ? t`Synced ${n} note${n > 1 ? "s" : ""} from ${peer.name}${this.inLibrary}` : t`Up to date with ${peer.name}${this.inLibrary}`);
    peer.received = 0;
    peer.quiet = true;
  }

  private async takeBook(peer: Peer, m: Message): Promise<void> {
    const theirs = parseRecord(m.r);
    if (!theirs || bookId(theirs.props) !== theirs.id) return this.arrived(peer, String((m.r as { id?: unknown } | null)?.id));
    const { id } = theirs;
    const { library } = this;
    const olds = strings(m.was).slice(0, 50);
    const now = has(this.left, id) ? this.left[id] : "";
    // If both changed it at once, the later one counts. Otherwise each would keep taking over the other's.
    const own = now ? library.books().get(now) : undefined;
    const later = !own || theirs.mtime > own.stat.mtime || (theirs.mtime === own.stat.mtime && id > now);
    if (now && ((olds.includes(now) && later) || !library.books().has(now) || (toCode(id) && (!this.baseFor(peer, now) || peer.shown.has(now))))) {
      // It got its old id back there, or this is another book that really has that code.
      delete this.left[id];
    }
    if (has(this.left, id)) {
      // The other device doesn't know yet that this one goes by another id now.
      const mine = now ? await library.record(now) : null;
      if (mine) this.sendBook(peer, mine);
      return this.arrived(peer, id);
    }
    if ([...this.ids].some(([file, known]) => known === id && library.unreadable(file))) return this.arrived(peer, id);
    // A code can belong to another book here, so it only counts if the two devices shared that one.
    const was = library.books().has(id) ? undefined : olds.find((old) => library.books().has(old) && (!toCode(old) || this.baseFor(peer, old)));
    const base = this.baseFor(peer, id) ?? (was ? this.baseFor(peer, was) : undefined);
    const { saved: merged, changed, missing } = await library.save(theirs, (mine) => {
      const r = merge(mine, theirs, m.b === baseTag(base) ? base : undefined);
      if (m.b === baseTag(base) || bookId(r.props) === id) return r;
      // Nothing tells which side changed the code, so the id of this message counts, or the two would never agree.
      const props = { ...r.props };
      for (const k of ["isbn", "barcode", "bookId"]) {
        if (has(theirs.props, k)) props[k] = theirs.props[k];
        else delete props[k];
      }
      return { ...r, props };
    }, was);
    const real = bookId(merged.props);
    if (real && real !== id) {
      // Its code was changed here in the meantime, and that stands.
      if (was && was !== real) this.changedId(was, real);
      this.changedId(id, real);
      this.known.set(real, stampOf(merged));
      const n = peer.echoes.get(real) ?? 0;
      peer.echoes.set(real, n + 1);
      if (n < 3) this.sendBook(peer, { ...merged, id: real });
      return this.arrived(peer, id);
    }
    const stamp = stampOf(merged);
    this.known.set(id, stamp);
    if (was) this.changedId(was, id);
    if (changed) {
      if (has(this.dead, id)) this.revive(id);
      peer.received++;
      this.sayOrder(peer, theirs, merged);
      for (const { name, bill } of missing) this.send(peer, { t: "cover?", name, ...(bill ? { bill } : {}) });
    }
    // Named on the scanner after no source knew it here.
    const file = library.books().get(id);
    const { sync } = this.plugin;
    if (file && sync.scans.some((x) => x.code === id && x.lib === library.id && !x.path && x.state !== "busy")) sync.solve(id, file, library.id);
    if (same(stamp, stampOf(theirs))) {
      this.agree(peer, merged);
      this.send(peer, { t: "have", id, s: stamp });
    } else {
      const n = peer.echoes.get(id) ?? 0;
      peer.echoes.set(id, n + 1);
      if (n < 3) this.sendBook(peer, merged);
    }
    this.arrived(peer, id);
  }

  /** An order that was just taken on another device. Those that come in together when it connects aren't said one by one. */
  private sayOrder(peer: Peer, theirs: BookRecord, merged: BookRecord): void {
    const order = readOrder(merged.props);
    if (!order || peer.waiting.has(theirs.id) || order.cancelled || Date.now() - order.at > 120_000 || this.said.has(theirs.id)) return;
    this.said.add(theirs.id);
    const { total, due } = sumsOf(order);
    new Notice(t`${order.seller ?? peer.name} sold ${order.lines.map((l) => (l.quantity > 1 ? `${l.quantity} × ${l.title}` : l.title)).slice(0, 3).join(", ")}${order.lines.length > 3 ? "…" : ""} for ${money(total, order.currency, locale())}${due ? t(", not fully paid yet") : ""}${this.inLibrary}`);
  }

  // Changes made on this device

  bookChanged(file: TFile): void {
    const now = bookId(this.library.props(file));
    const before = this.ids.get(file);
    if (now) {
      this.ids.set(file, now);
      if (has(this.dead, now)) this.revive(now);
      delete this.left[now];
      if (before && before !== now && !this.library.books().has(before)) this.changedId(before, now);
    }
    window.clearTimeout(this.timers.get(file.path));
    const push = async () => {
      this.timers.delete(file.path);
      const id = bookId(this.library.props(file));
      const r = id ? await this.library.record(id) : null;
      if (!r) return;
      this.known.set(r.id, stampOf(r));
      if (!this.plugin.settings.autoSync || !this.library.syncs) return;
      for (const peer of this.others()) {
        if (same(stampOf(r), this.baseFor(peer, r.id)?.s)) continue;
        peer.echoes.delete(r.id);
        this.sendBook(peer, r);
      }
    };
    this.timers.set(file.path, window.setTimeout(() => void push(), 2500));
  }

  /** Connected devices to sync with. LAN Link's demo device is this one's own echo. */
  private others(): Peer[] {
    return this.ready.filter((p) => p.id !== this.me);
  }

  /** Tells the other devices about deletions, shortly after the last one. */
  private spread(): void {
    if (!this.plugin.settings.autoSync) return;
    window.clearTimeout(this.timers.get("deleted"));
    this.timers.set("deleted", window.setTimeout(() => {
      for (const peer of this.others()) void this.sendIndex(peer, false);
    }, 2500));
  }

  /** For example because a book got its ISBN later. What was agreed about it still counts. */
  private changedId(from: string, to: string): void {
    this.left[from] = to;
    for (const [old, id] of Object.entries(this.left)) if (id === from) this.left[old] = to;
    delete this.left[to];
    for (const base of Object.values(this.bases)) {
      if (has(base, from) && !has(base, to)) base[to] = base[from];
      delete base[from];
    }
    this.store();
  }

  /** Moved out of the library: it stays on the other device, and isn't brought back here. */
  bookLeft(file: TFile): void {
    const id = this.ids.get(file);
    this.ids.delete(file);
    if (!id || this.library.books().has(id)) return;
    this.left[id] = "";
    this.store();
  }

  /** A deleted book that is back counts as new, or the other device wouldn't hear of it. */
  private revive(id: string): void {
    if (has(this.dead, id)) this.past[id] = this.dead[id].at;
    delete this.dead[id];
    for (const base of Object.values(this.bases)) delete base[id];
    this.store();
  }

  bookDeleted(id: string): void {
    if (this.mirrored.delete(id)) return;
    const at = Date.now();
    this.dead[id] = { at, s: this.known.get(id) };
    // Other devices may still know it by an older id.
    for (const [old, now] of Object.entries(this.left)) {
      if (now !== id) continue;
      const s = Object.values(this.bases).find((b) => has(b, id))?.[id].s;
      if (s) this.dead[old] = { at, s };
      delete this.left[old];
    }
    this.store();
    this.spread();
  }

  // Labels: what a scanner writes on everything it scans. Changed on either side.

  labelsOf(id: string): Labels {
    return has(this.labels, id) ? this.labels[id] : NO_LABELS;
  }

  setLabels(id: string, list: Labels["list"], lib = this.labelsOf(id).lib): void {
    this.labels[id] = { n: Math.max(Date.now(), this.labelsOf(id).n + 1), list, ...(lib ? { lib } : {}) };
    this.store();
    // Whoever has to know: the scanner itself, or the device this one scans for.
    for (const peer of this.others()) if (id === peer.id || id === this.me) this.sendLabels(peer, id);
    this.trigger("change");
  }

  /** The library that a scanner's scans go to, on the device it scans for. Changed on either side, like its labels. */
  libraryFor(id: string, there: { id: string }[] = this.plugin.libraries): string {
    const { lib } = this.labelsOf(id);
    return lib && there.some((l) => l.id === lib) ? lib : MAIN;
  }
  setLibraryFor(id: string, lib: string): void {
    this.setLabels(id, this.labelsOf(id).list, lib);
  }

  /** Labels for every scanner, also ones that connect later. Only what changed is passed on, so a scanner keeps its own column. */
  setShared(list: Labels["list"], scanners: string[]): void {
    const before = this.labelsOf(SHARED).list;
    const gone = before.filter((l) => !list.some((x) => x.name === l.name));
    const changed = list.filter((l) => !before.some((x) => x.name === l.name && x.value === l.value));
    this.setLabels(SHARED, list);
    for (const id of scanners) this.setLabels(id, combine(this.labelsOf(id).list.filter((l) => !gone.some((x) => x.name === l.name)), changed));
  }

  /** Gives a scanner the shared labels, unless its own were changed later. */
  private share(id: string): void {
    const [shared, own] = [this.labelsOf(SHARED), this.labelsOf(id)];
    if (!shared.list.length || own.n >= shared.n) return;
    this.labels[id] = { n: shared.n, list: combine(own.list, shared.list), ...(own.lib ? { lib: own.lib } : {}) };
    this.store();
  }

  private sendLabels(peer: Peer, of: string): void {
    const labels = this.labelsOf(of);
    if (labels.n) this.send(peer, { t: "labels", of, labels });
  }

  private takeLabels(peer: Peer, of: string, theirs: Labels): void {
    const mine = this.labelsOf(of);
    if (theirs.n > 1e15) return; // far beyond any clock, and close to where counting on would stop working
    const kept = laterOf(mine, theirs);
    if (kept === mine) {
      if (JSON.stringify(mine) !== JSON.stringify(theirs)) this.sendLabels(peer, of);
      return;
    }
    this.labels[of] = kept;
    this.store();
    this.trigger("change");
  }

  // Scanning for another device

  /** Opens the scanner on the given devices, or on all of them. */
  askForScanner(peers = this.others()): void {
    if (!peers.length) return this.syncNow();
    const sent = peers.filter((p) => this.send(p, { t: "open-scanner" }));
    if (sent.length) new Notice(t`Look at ${sent.map((p) => p.name).join(t(" and "))} to scan`);
  }

  /** Adds something that was scanned, here or on the chosen device. */
  scan(code: string, another?: true): Promise<ScanResult> {
    const { target } = this;
    const { list } = this.labelsOf(this.me);
    if (!target?.id) return this.add(this.me, code, list, { another, lib: this.plugin.library.id });
    const { id: to, name } = target;
    return new Promise((resolve) => {
      const k = hash(`${this.me}${this.counter++}${code}${Date.now()}`);
      const timer = window.setTimeout(() => done({ state: "failed", message: t`No answer from ${name}` }), 120_000);
      const done = (r: ScanResult) => {
        window.clearTimeout(timer);
        this.asked.delete(k);
        resolve(r);
      };
      const msg = { t: "scan", code, k, labels: { n: 0, list }, ...(target.libraries.length ? { lib: this.libraryFor(this.me, target.libraries) } : {}), ...(another ? { another } : {}) };
      this.asked.set(k, { to, msg, done });
      this.send(target, msg); // sent again when it reconnects, if this one gets lost
    });
  }

  /** Looks something up, saves it with its labels, and keeps track of how that went. */
  async add(by: string, code: string, list: Labels["list"], more: { scan?: Scan; another?: true; lib?: string } = {}): Promise<AddResult> {
    const { scan, another } = more;
    const library = this.plugin.libraryById(scan?.lib ?? more.lib ?? MAIN);
    if (!library) return { state: "failed" };
    const entry: Scan = scan ?? { by, code, at: Date.now(), state: "busy", labels: list, lib: library.id };
    if (scan) scan.state = "busy";
    else this.scans.unshift(entry);
    this.scans.splice(MAX_SCANS);
    this.trigger("change");
    const r = await library.addCode(code, undefined, list, another);
    Object.assign(entry, { state: r.state, title: r.title, path: r.file?.path, copies: r.copies });
    this.trigger("change");
    return r;
  }

  /** Takes care of a scan that no source knew, once it was added by hand or by name. */
  solve(code: string, file: TFile, lib?: string): void {
    const library = this.plugin.libraryOf(file);
    const labels = new Map<string, Labels["list"][number]>();
    // Oldest first, so that the last place it was scanned at counts.
    for (const s of [...this.scans].reverse()) {
      if (s.code !== code || s.path || s.state === "busy" || (lib && s.lib !== lib)) continue;
      Object.assign(s, { state: "added", title: library.title(file), path: file.path, lib: library.id });
      for (const l of s.labels) labels.set(l.name, l);
    }
    void library.label(file, [...labels.values()]).catch((e) => console.error("Raf: could not label", code, e));
    this.trigger("change");
  }

  private async remoteAdd(peer: Peer, m: Message): Promise<void> {
    const code = toCode(m.code);
    const by = peer.id;
    if (!code || !by || typeof m.k !== "string") return;
    const key = `${by}|${m.k}`;
    let answer = this.answers.get(key);
    if (!answer) {
      answer = this.add(by, code, readLabels(m.labels)?.list ?? [], { another: m.another === true || undefined, lib: typeof m.lib === "string" ? m.lib : MAIN }).then((r) => {
        this.announce(peer.name, code, r, typeof m.lib === "string" ? m.lib : MAIN);
        return { t: "scanned", k: m.k, state: r.state, title: r.title ?? null, ...(r.copies !== undefined ? { copies: r.copies } : {}) };
      });
      this.answers.set(key, answer);
      if (this.answers.size > 200) this.answers.delete(this.answers.keys().next().value as string);
    }
    const msg = await answer;
    // It may have reconnected in the meantime.
    const now = this.ready.find((p) => p.id === by);
    if (now) this.send(now, msg);
  }

  private announce(name: string, code: string, r: AddResult, lib: string): void {
    if (this.plugin.hubOpen) return; // shown there
    const what = r.title ?? code;
    if (r.state === "added") new Notice(t`${name} added ${what}${this.plugin.libraries.length > 1 ? t` to ${this.plugin.libraryById(lib)?.name ?? ""}` : ""}`);
    else if (r.state === "exists") new Notice(r.copies === undefined ? t`Duplicate: ${what} is already on your shelf` : t`${what}: now ${r.copies} ${this.plugin.libraryById(lib)?.inventory ? t("in stock") : t("copies")}`);
    else {
      new Notice(t`Scanned ${code}, but no source could name it.`);
      if (this.others().length < 2) {
        this.plugin.choose(lib);
        this.plugin.openSearch("", code);
      }
    }
  }

  private scanAnswer(peer: Peer, m: Message): void {
    const state = STATES.find((s) => s === m.state);
    if (!state || typeof m.k !== "string") return;
    const asked = this.asked.get(m.k);
    if (asked?.to !== peer.id) return;
    const title = typeof m.title === "string" ? m.title.slice(0, 300) : undefined;
    const list = readLabels(asked.msg.labels)?.list ?? [];
    const inventory = !!peer.libraries.find((l) => l.id === (asked.msg.lib ?? MAIN))?.inventory;
    const copies = typeof m.copies === "number" && (inventory || m.copies > 1) && Number.isSafeInteger(Math.floor(m.copies)) ? Math.floor(m.copies) : undefined;
    const into = peer.libraries.length > 1 ? peer.libraries.find((l) => l.id === asked.msg.lib)?.name : undefined;
    const on = into ? t`in ${into} on ${peer.name}` : t`on ${peer.name}`;
    const message = { added: t`Added ${on}`, exists: copies !== undefined ? (inventory ? t`Now ${copies} in stock ${on}` : t`Duplicate: now ${copies} copies ${on}`) : t`Duplicate: already ${on}`, missing: t("No source knows this one"), failed: t("Couldn't look it up") }[state];
    asked.done({ state, title, copies, message: [message, state === "added" || state === "exists" ? labelText(list) : ""].filter(Boolean).join(" · ") });
  }
}

const combine = (own: Labels["list"], over: Labels["list"]): Labels["list"] =>
  [...own.map((l) => over.find((x) => x.name === l.name) ?? l), ...over.filter((l) => !own.some((x) => x.name === l.name))];

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);

const toStamp = (x: unknown): Stamp | null =>
  Array.isArray(x) && x.length === 2 && x.every((s) => typeof s === "string" && s.length < 40) ? (x as Stamp) : null;
