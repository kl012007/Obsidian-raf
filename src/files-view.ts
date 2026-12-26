import { Menu, Notice, Platform, setIcon, TFile } from "obsidian";
import { Found, locate, openOutside, opensHere, showInFolder } from "./disk";
import { KIND, toKind } from "./kinds";
import type RafPlugin from "./main";
import { clock, Media, readMedia } from "./media";
import { t } from "./words";

const ICON = { read: "book-open", audio: "music", video: "film" } as const;
const PLAYED = "raf-played";

/** Only one plays at a time. */
let playing: HTMLMediaElement | null = null;

/** The files that belong to a note: opens books, and plays music and films right there. */
export class FilesView {
  private drawn = "";
  private player: HTMLMediaElement | null = null;
  private box!: HTMLElement;
  private note!: HTMLElement;
  private tracks: { m: Media; f: Found; row: HTMLElement }[] = [];
  private now = -1;
  private saved = 0;
  private leaf: HTMLElement | null = null;

  /** The element stays when the card is drawn again, so that the music goes on. */
  constructor(private el: HTMLElement, private file: TFile, private plugin: RafPlugin, private always: boolean) {}

  update(): void {
    const { app } = this.plugin;
    const props = this.plugin.libraryOf(this.file).props(this.file) ?? {};
    const all = readMedia(props.files).map((m) => ({ m, f: locate(app, m, this.file.path) }));
    const state = JSON.stringify([props.type, all.map(({ m, f }) => [m.raw, f?.file?.path ?? !!f])]);
    if (state === this.drawn) return;
    this.drawn = state;
    this.stop();
    const { el } = this;
    el.empty();
    this.tracks = [];
    this.now = -1;
    el.toggle(this.always || all.length > 0);
    this.box = el.createDiv("raf-player");
    this.note = el.createDiv("raf-player-note");
    for (const { m, f } of all) this.row(m, f);
    const add = el.createEl("button", { cls: "raf-files-add" });
    setIcon(add.createSpan(), "paperclip");
    add.createSpan({ text: all.length ? t("Link more files") : t(KIND[toKind(props.type) ?? "book"].linkFile) });
    add.addEventListener("click", () => this.plugin.openFiles(this.file));
  }

  /** When the note is closed. */
  stop(): void {
    this.remember();
    this.player?.pause();
    this.player?.removeAttribute("src");
    this.player?.load();
    this.player?.remove();
    if (playing === this.player) playing = null;
    this.player = null;
  }

  /** Obsidian draws a note twice, for editing and for reading. The hidden one must not go on, but another tab may. */
  hush(): void {
    if (!this.el.isShown() && this.leaf?.isShown()) this.player?.pause();
  }

  private row(m: Media, f: Found | null): void {
    const row = this.el.createDiv(`raf-file${f ? "" : " is-missing"}`);
    const main = row.createEl("button", { cls: "raf-file-main" });
    setIcon(main.createSpan("raf-file-icon"), ICON[m.type]);
    const text = main.createDiv("raf-file-text");
    text.createDiv({ cls: "raf-file-name", text: m.name });
    const about = text.createDiv("raf-file-about");
    if (!f) {
      about.setText(t("Not on this device"));
      main.disabled = true;
    } else if (m.type === "read") main.addEventListener("click", () => void this.open(m, f, opensHere(this.plugin.app, f)));
    else {
      const at = this.played()[m.raw];
      if (at) about.setText(t`Stopped at ${clock(at)}`);
      const n = this.tracks.push({ m, f, row }) - 1;
      main.addEventListener("click", () => this.play(n));
    }
    const more = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t`More for ${m.name}` } });
    setIcon(more, "more-vertical");
    more.addEventListener("click", (e) => {
      const menu = new Menu();
      if (f) {
        if (opensHere(this.plugin.app, f)) menu.addItem((i) => i.setTitle(t("Open in a new tab")).setIcon("file").onClick(() => void this.open(m, f, true)));
        menu.addItem((i) => i.setTitle(t("Open in another app")).setIcon("external-link").onClick(() => void this.open(m, f, false)));
        if (Platform.isDesktopApp) menu.addItem((i) => i.setTitle(t("Show in folder")).setIcon("folder-open").onClick(() => showInFolder(this.plugin.app, m, f)));
      }
      menu.addItem((i) => i.setTitle(t("Remove this link")).setIcon("unlink").onClick(() => void this.plugin.libraryOf(this.file).unlink(this.file, m.raw)));
      menu.showAtMouseEvent(e);
    });
  }

  private async open(m: Media, f: Found, here: boolean): Promise<void> {
    this.player?.pause();
    if (here && f.file) return this.plugin.app.workspace.getLeaf("tab").openFile(f.file);
    const wrong = await openOutside(this.plugin.app, m, f);
    if (wrong) new Notice(t`Couldn't open ${m.name}: ${wrong}`);
  }

  // Playing

  private play(n: number): void {
    const track = this.tracks[n];
    if (!track) return;
    if (n === this.now && this.player) return void (this.player.paused ? this.start() : this.player.pause());
    this.stop();
    this.note.empty();
    this.now = n;
    this.tracks.forEach((x, i) => x.row.toggleClass("is-playing", i === n));
    this.leaf = this.el.closest<HTMLElement>(".workspace-leaf") ?? this.leaf;
    const player = (this.player = this.box.createEl(track.m.type === "video" ? "video" : "audio", { attr: { controls: "", preload: "metadata", playsinline: "" } }));
    player.addEventListener("loadedmetadata", () => {
      const at = this.played()[track.m.raw];
      if (at && at < player.duration - 5) player.currentTime = at;
      // Sound only: Obsidian knows the container but not the picture in it.
      if (track.m.type === "video" && !(player as HTMLVideoElement).videoWidth) this.cannot(track.m, track.f, t("Obsidian can't show the picture of this file."));
    });
    player.addEventListener("timeupdate", () => Date.now() - this.saved > 5000 && !player.paused && this.remember());
    player.addEventListener("play", () => {
      const before = playing;
      playing = player;
      if (before !== player) before?.pause();
    });
    player.addEventListener("pause", () => {
      this.remember();
      // Obsidian takes the page of a hidden tab apart, which pauses it. Music goes on until the note is closed.
      if (track.m.type === "audio" && this.player === player && playing === player && !player.ended && !player.isConnected && this.leaf && !this.leaf.isShown()) this.start();
    });
    player.addEventListener("ended", () => {
      this.remember();
      const next = this.tracks[n + 1];
      if (next?.m.type === "audio" && track.m.type === "audio") this.play(n + 1);
    });
    player.addEventListener("error", () => this.player === player && this.cannot(track.m, track.f, t("Obsidian can't play this file.")));
    player.src = track.f.src;
    this.start();
  }

  private start(): void {
    // Failing also gives an "error" event, and stopping it early is no failure.
    void this.player?.play().catch(() => {});
  }

  private cannot(m: Media, f: Found, text: string): void {
    this.note.empty();
    this.note.createSpan({ text });
    this.note.createEl("button", { text: t("Open in another app") }).addEventListener("click", () => void this.open(m, f, false));
  }

  private played(): Record<string, number> {
    return (this.plugin.app.loadLocalStorage(PLAYED) as Record<string, number> | null) ?? {};
  }

  /** Where it stopped, on this device. Short things such as songs start over. */
  private remember(): void {
    const { player } = this;
    const track = this.tracks[this.now];
    if (!player || !track || !(player.duration > 600)) return;
    this.saved = Date.now();
    const { [track.m.raw]: _, ...rest } = this.played();
    const at = Math.floor(player.currentTime);
    const keep = at > 10 && at < player.duration - 30;
    // The oldest are forgotten first.
    this.plugin.app.saveLocalStorage(PLAYED, Object.fromEntries([...Object.entries(rest), ...(keep ? [[track.m.raw, at] as const] : [])].slice(-300)));
  }
}
