import { App, arrayBufferToBase64, base64ToArrayBuffer, Events, Notice, TFile } from "obsidian";
import { LanLinkClient, SyncBefore, SyncDevice } from "obsidian-lan-link/src/client";
import { toCode } from "./book";
import { labelText, laterOf, Labels, NO_LABELS, readLabels } from "./labels";
import { followUse, MAIN, Offer, readOffers } from "./libraries";
import { AddResult, AddState, bookId, coverName, imageType, Library } from "./library";
import type RafPlugin from "./main";
import { readOrder, sumsOf } from "./order";
import { money } from "./purchase";
import { Base, BookRecord, has, hash } from "./sync-core";
import { BookStore, Saved, sumOf } from "./sync-store";
import { locale, t } from "./words";

type Message = Record<string, unknown>;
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

const MAX_COVER = 3_000_000;
const MAX_SCANS = 1000;
const STATES: AddState[] = ["added", "exists", "missing", "failed"];
/** Orders that come in together, after a device was away, aren't said one by one. */
const FEW = 3;

/** In the place of a scanner's id: the labels that all of them get. */
export const SHARED = "";

/** One connected device. */
export class Peer {
  /** Its Raf id. Null if Raf isn't running there, or in a version that doesn't fit. */
  id: string | null = null;
  /** What libraries it has. */
  libraries: Offer[] = [];
  /** Someone here asked for this sync, so it says how it went. */
  asked = false;

  constructor(readonly link: string, public name: string) {}
}

/**
 * Keeps a library the same on every connected device, with LAN Link. Each library has a Sync of its own.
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
  me: string;
  private readonly store: BookStore;
  private readonly client: LanLinkClient<BookRecord>;
  private counter = 0;
  private saving = 0;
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
    this.labels = {};
    for (const [id, x] of Object.entries((app.loadLocalStorage("raf-labels") as object | null) ?? {})) {
      const labels = readLabels(x);
      if (labels) this.labels[id] = labels;
    }
    this.store = new BookStore(library, (all, from) => this.took(all, from.id));
    const sync = this;
    this.client = new LanLinkClient(plugin, this.key(plugin.manifest.id), {
      store: this.store,
      partners: "all",
      get settings() {
        return sync.wanted;
      },
      before: () => this.before(),
      changed: () => this.update(),
      met: (d) => this.met(d),
      heard: (kind, data, d) => void this.heard(kind, data, d).catch((e) => console.error("Raf: could not do", kind, e)),
      synced: (d, r) => this.done(d, r),
    });
  }

  private get wanted() {
    const { autoSync: auto, syncDeletions: deletions } = this.plugin.settings;
    return { on: this.library.syncs, auto, deletions };
  }
  /** After the settings changed. */
  configure(): void {
    this.client.sync?.configure(this.wanted);
  }
  /** Up to 2.0.0 Raf synced by itself. What the devices agreed on then still counts. */
  private before(): SyncBefore {
    const read = <T>(name: string) => (this.app.loadLocalStorage(this.key(name)) as Record<string, T> | null) ?? {};
    const left = Object.entries(read<string>("raf-left"));
    const partners: SyncBefore["partners"] = {};
    for (const [id, bases] of Object.entries(read<Record<string, Base>>("raf-sync-base"))) {
      const base = Object.fromEntries(Object.entries(bases).map(([k, b]) => [k, { sum: sumOf(b.s), data: b }]));
      // The other device may still know it by its old id.
      for (const [k, to] of left) if (to && has(base, to) && !has(base, k)) base[k] = base[to];
      partners[`?/${id}`] = { name: "", last: 0, base };
    }
    const gone: NonNullable<SyncBefore["gone"]> = Object.fromEntries(Object.entries(read<{ at: number }>("raf-deleted")).map(([k, { at }]) => [k, { at }]));
    for (const [k, to] of left) if (to) gone[k] ??= { at: Date.now(), to };
    return { device: this.me, partners, gone, out: left.filter(([, to]) => !to).map(([k]) => k) };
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

  /** "old" if LAN Link has to be updated. */
  get link(): "missing" | "off" | "old" | "ready" {
    return this.client.state;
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
    void this.store.read(); // so that later changes and deletions are known
    this.client.start();
  }
  /** What happens until `attach` is synced after it. */
  detach(): void {
    this.client.stop();
    this.flush();
    this.update();
  }

  /** The connected devices, or whether Raf is running there, may have changed. */
  private update(): void {
    const look = () => JSON.stringify([...this.peers.values()].map((p) => [p.link, p.name, p.id]));
    const before = look();
    const devices = this.client?.sync?.devices ?? [];
    for (const link of [...this.peers.keys()]) if (!devices.some((d) => d.id === link)) this.peers.delete(link);
    for (const d of devices) {
      const peer = this.peers.get(d.id) ?? new Peer(d.id, d.name);
      this.peers.set(d.id, peer);
      peer.name = d.name;
      peer.id = d.state === "old" || d.state === "newer" ? null : d.device || null;
      if (peer.id) this.names.set(peer.id, d.name);
    }
    const me = this.client?.sync?.device;
    if (me && me !== this.me) this.app.saveLocalStorage("raf-device", (this.me = me));
    if (look() !== before) this.trigger("change");
  }

  open(): void {
    if (this.link === "ready") this.client.open();
    else if (this.link === "old") new Notice(t("Update LAN Link to version 1.0.0 or newer, on both devices."));
    else new Notice(t("Install and turn on LAN Link first, on both devices."));
  }

  private send(peer: Peer, kind: string, data: Message = {}): boolean {
    const { sync } = this.client;
    if (!sync || !peer.id) return false;
    void sync.tell(peer.link, kind, data).catch((e) => console.error("Raf: could not send", kind, e));
    return true;
  }

  // Syncing

  syncNow(): void {
    if (!this.library.syncs) return;
    if (!this.ready.length) {
      const [other] = this.silent;
      if (other) new Notice(t`Raf isn't running on ${other.name}.`);
      else this.open();
      return;
    }
    for (const peer of this.ready) peer.asked = true;
    this.client.sync?.syncNow();
  }

  /** Both have the same now, or as much as they can. */
  private done({ id }: SyncDevice, { received, removed, left }: { received: number; removed: number; left: number }): void {
    const peer = this.peers.get(id);
    if (!peer) return;
    if (removed) new Notice(t`Moved ${removed} note${removed > 1 ? "s" : ""} to the trash, as on ${peer.name}${this.inLibrary}`);
    if (received) new Notice(t`Synced ${received} note${received > 1 ? "s" : ""} from ${peer.name}${this.inLibrary}`);
    else if (peer.asked && !left) new Notice(t`Up to date with ${peer.name}${this.inLibrary}`);
    if (peer.asked && left) new Notice(t`${left} note${left > 1 ? "s" : ""} couldn't be synced with ${peer.name}${this.inLibrary}. Raf tries again later.`);
    peer.asked = false;
  }

  /** Notes from another device were saved. */
  private took(all: Saved[], link: string): void {
    const peer = this.peers.get(link);
    const { sync } = this.plugin;
    const orders = all.filter((s) => s.fresh && readOrder(s.note.props)).length;
    for (const { file, note, fresh, missing } of all) {
      if (peer) for (const { name, bill } of missing) this.send(peer, "cover?", { name, bill });
      if (peer && fresh && orders <= FEW) this.sayOrder(peer, note);
      // Named on the scanner after no source knew it here.
      if (sync.scans.some((x) => x.code === note.id && x.lib === this.library.id && !x.path && x.state !== "busy")) sync.solve(note.id, file, this.library.id);
    }
  }

  /** An order that was just taken on another device. */
  private sayOrder(peer: Peer, note: BookRecord): void {
    const order = readOrder(note.props);
    if (!order || order.cancelled || Date.now() - order.at > 120_000 || this.said.has(note.id)) return;
    this.said.add(note.id);
    const { total, due } = sumsOf(order);
    new Notice(t`${order.seller ?? peer.name} sold ${order.lines.map((l) => (l.quantity > 1 ? `${l.quantity} × ${l.title}` : l.title)).slice(0, 3).join(", ")}${order.lines.length > 3 ? "…" : ""} for ${money(total, order.currency, locale())}${due ? t(", not fully paid yet") : ""}${this.inLibrary}`);
  }

  // Changes made on this device

  bookChanged(file: TFile): void {
    const { ids } = this.store;
    const now = bookId(this.library.props(file));
    const before = ids.get(file);
    this.store.changed(file);
    if (now) {
      ids.set(file, now);
      // For example because a book got its ISBN later.
      if (before && before !== now && !this.library.books().has(before)) this.client.moved(before, now);
    }
    this.client.touch(2500);
  }
  /** Moved out of the library: it stays on the other device, and isn't brought back here. */
  bookLeft(file: TFile): void {
    const { ids } = this.store;
    const id = ids.get(file);
    ids.delete(file);
    if (id && !this.library.books().has(id)) this.client.left(id);
  }
  bookDeleted(id: string): void {
    this.client.deleted(id);
  }

  // Messages. Everything here comes from another device, so it is checked first.

  private met(d: SyncDevice): void {
    this.update();
    const peer = this.peers.get(d.id);
    if (!peer?.id) return;
    if (this.plugin.settings.autoSync && this.library.syncs) void this.askBills(peer);
    if (!this.isMain) return;
    this.sendLibraries(peer);
    this.sendLabels(peer, this.me);
    this.share(peer.id);
    this.sendLabels(peer, peer.id);
    for (const { to, msg } of this.asked.values()) if (to === peer.id) this.send(peer, "scan", msg);
  }

  /** Photos that didn't come with their note, as the connection broke. */
  private async askBills(peer: Peer): Promise<void> {
    for (const name of await this.library.missingBills()) this.send(peer, "cover?", { name, bill: true });
  }

  private async heard(kind: string, data: unknown, d: SyncDevice): Promise<void> {
    const peer = this.peers.get(d.id);
    if (!peer?.id || !data || typeof data !== "object") return;
    const m = data as Message;
    if (kind === "cover?" || kind === "cover") {
      const name = coverName(m.name);
      if (!name || !this.library.syncs) return;
      if (kind === "cover?") {
        const image = await this.library.readCover(name, m.bill === true);
        if (image && image.byteLength <= MAX_COVER) this.send(peer, "cover", { name, d: arrayBufferToBase64(image), bill: m.bill === true });
      } else if (typeof m.d === "string") {
        const image = base64ToArrayBuffer(m.d);
        if (imageType(image)) await this.library.writeCover(name, image, m.bill === true);
      }
      return;
    }
    if (!this.isMain) return;
    switch (kind) {
      case "scan":
        return this.remoteAdd(peer, m);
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
        this.trigger("change");
        return this.followUses(peer);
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
    this.send(peer, "libraries", { list: this.plugin.libraries.map((l) => ({ id: l.id, name: l.name, sync: l.syncs, ...l.use })) });
  }
  /** Whether it is an inventory, and its currency and VAT, are the same on every device. */
  private async followUses(peer: Peer): Promise<void> {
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
    const able = this.ready.filter((p) => this.send(p, "open-order", { lib: library.id }));
    if (able.length) new Notice(t`Look at ${able.map((p) => p.name).join(t(" and "))} to take orders`);
    else this.syncNow();
  }
  /** After one was added, renamed or removed here. */
  librariesChanged(): void {
    for (const peer of this.ready) this.sendLibraries(peer);
    this.trigger("change");
  }
  /** Libraries that only other devices have. */
  get offers(): (Offer & { from: string })[] {
    const all = this.ready.flatMap((p) => p.libraries.filter((o) => o.sync && !this.plugin.libraryById(o.id)).map((o) => ({ ...o, from: p.name })));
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
  // Labels: what a scanner writes on everything it scans. Changed on either side.

  private save(): void {
    window.clearTimeout(this.saving);
    this.saving = window.setTimeout(() => this.flush(), 500);
  }
  private flush(): void {
    window.clearTimeout(this.saving);
    if (this.isMain) this.app.saveLocalStorage("raf-labels", this.labels);
  }

  labelsOf(id: string): Labels {
    return has(this.labels, id) ? this.labels[id] : NO_LABELS;
  }

  setLabels(id: string, list: Labels["list"], lib = this.labelsOf(id).lib): void {
    this.labels[id] = { n: Math.max(Date.now(), this.labelsOf(id).n + 1), list, ...(lib ? { lib } : {}) };
    this.save();
    // Whoever has to know: the scanner itself, or the device this one scans for.
    for (const peer of this.ready) if (id === peer.id || id === this.me) this.sendLabels(peer, id);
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
    this.save();
  }

  private sendLabels(peer: Peer, of: string): void {
    const labels = this.labelsOf(of);
    if (labels.n) this.send(peer, "labels", { of, labels });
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
    this.save();
    this.trigger("change");
  }

  // Scanning for another device

  /** Opens the scanner on the given devices, or on all of them. */
  askForScanner(peers = this.ready): void {
    if (!peers.length) return this.syncNow();
    const sent = peers.filter((p) => this.send(p, "open-scanner"));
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
      const msg = { code, k, labels: { n: 0, list }, ...(target.libraries.length ? { lib: this.libraryFor(this.me, target.libraries) } : {}), ...(another ? { another } : {}) };
      this.asked.set(k, { to, msg, done });
      this.send(target, "scan", msg); // sent again when it reconnects, if this one gets lost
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
        return { k: m.k, state: r.state, title: r.title ?? null, ...(r.copies !== undefined ? { copies: r.copies } : {}) };
      });
      this.answers.set(key, answer);
      if (this.answers.size > 200) this.answers.delete(this.answers.keys().next().value as string);
    }
    const msg = await answer;
    // It may have reconnected in the meantime.
    const now = this.ready.find((p) => p.id === by);
    if (now) this.send(now, "scanned", msg);
  }

  private announce(name: string, code: string, r: AddResult, lib: string): void {
    if (this.plugin.hubOpen) return; // shown there
    const what = r.title ?? code;
    if (r.state === "added") new Notice(t`${name} added ${what}${this.plugin.libraries.length > 1 ? t` to ${this.plugin.libraryById(lib)?.name ?? ""}` : ""}`);
    else if (r.state === "exists") new Notice(r.copies === undefined ? t`Duplicate: ${what} is already on your shelf` : t`${what}: now ${r.copies} ${this.plugin.libraryById(lib)?.inventory ? t("in stock") : t("copies")}`);
    else {
      new Notice(t`Scanned ${code}, but no source could name it.`);
      if (this.ready.length < 2) {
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
