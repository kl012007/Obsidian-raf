import { Modal, Platform, Setting, setIcon } from "obsidian";
import { findIsbn, toIsbn13 } from "./book";
import { decode, decodePhoto, grab } from "./decode";
import type RafPlugin from "./main";
import type { AddResult } from "./library";

const STATE_TEXT: Record<AddResult["state"], string> = {
  added: "Added",
  exists: "Already on your shelf",
  missing: "No source knows this book",
  failed: "Couldn't look it up",
};

/**
 * Scans books with live video, or with photos where video isn't allowed.
 * Obsidian for Android has no camera permission, so live video doesn't work
 * there. A photo does, because the phone's own camera app takes it.
 */
export class ScanModal extends Modal {
  private stream: MediaStream | null = null;
  private done = false;
  private last = { code: "", at: 0 };
  private hint!: HTMLElement;
  private results!: HTMLElement;
  private frame!: HTMLElement;

  constructor(private plugin: RafPlugin) {
    super(plugin.app);
  }

  onOpen(): void {
    const { settings, sync } = this.plugin;
    this.modalEl.addClass("raf-scan");
    this.setTitle("Scan a book");

    this.frame = this.contentEl.createDiv("raf-scan-frame");
    const video = this.frame.createEl("video");
    this.frame.createDiv("raf-scan-line");
    this.hint = this.contentEl.createEl("p", { cls: "raf-scan-hint", text: "Starting the camera…" });

    const photo = this.contentEl.createEl("input", { type: "file" });
    photo.accept = "image/*";
    if (Platform.isMobile) photo.setAttribute("capture", "environment");
    photo.hide();
    photo.addEventListener("change", () => {
      const file = photo.files?.[0];
      photo.value = ""; // so the same picture can be chosen again
      if (file) void this.readPhoto(file);
    });
    const button = this.contentEl.createEl("button", { cls: "raf-scan-photo" });
    setIcon(button.createSpan(), "camera");
    button.createSpan({ text: Platform.isMobile ? "Take a photo of the barcode" : "Choose a photo" });
    button.addEventListener("click", () => photo.click());

    this.results = this.contentEl.createDiv("raf-scan-results");

    if (sync.peerName) {
      new Setting(this.contentEl).setName(`Send to ${sync.peerName}`).setDesc("Books are added there instead of here.").addToggle((t) =>
        t.setValue(sync.remoteScan).onChange((v) => (sync.remoteScan = v))
      );
    }
    new Setting(this.contentEl).setName("Only barcodes").setDesc("Ignore QR codes.").addToggle((t) =>
      t.setValue(settings.onlyBarcodes).onChange((v) => void this.plugin.save({ onlyBarcodes: v }))
    );
    new Setting(this.contentEl).setName("Keep scanning").setDesc("Stay open to add several books.").addToggle((t) =>
      t.setValue(settings.keepScanning).onChange((v) => void this.plugin.save({ keepScanning: v }))
    );
    let typed = "";
    const submit = () => {
      const isbn = toIsbn13(typed);
      if (isbn) void this.found(isbn);
      else this.say("That isn't a complete ISBN. Check the digits.");
    };
    new Setting(this.contentEl)
      .addText((t) => {
        t.setPlaceholder("Or type the ISBN").onChange((v) => (typed = v));
        t.inputEl.inputMode = "numeric";
        t.inputEl.addEventListener("keydown", (e) => e.key === "Enter" && submit());
      })
      .addButton((b) => b.setButtonText("Add").onClick(submit));

    void this.start(video, button);
  }

  onClose(): void {
    this.done = true;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.contentEl.empty();
  }

  private say(text: string): void {
    this.hint.setText(text);
  }

  private async start(video: HTMLVideoElement, button: HTMLElement): Promise<void> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
      if (this.done) return stream.getTracks().forEach((t) => t.stop());
      this.stream = stream;
      video.muted = true;
      video.setAttribute("playsinline", "");
      video.srcObject = stream;
      await video.play();
    } catch {
      if (this.done) return;
      this.frame.hide();
      button.addClass("mod-cta");
      this.say(Platform.isAndroidApp ? "Obsidian on Android can't show live video, so take a photo of the barcode." : "No camera available. Use a photo or type the ISBN.");
      return;
    }
    this.say("Point the camera at the barcode on the back.");
    const ctx = createEl("canvas").getContext("2d", { willReadFrequently: true });
    while (!this.done && ctx) {
      if (video.videoWidth) {
        const codes = await decode(grab(ctx, video, video.videoWidth, video.videoHeight, 1280), this.plugin.settings.onlyBarcodes).catch((e) => {
          console.error("Raf: the barcode reader failed", e);
          return [];
        });
        if (codes.length && !this.done) this.read(codes);
      }
      await new Promise((r) => window.setTimeout(r, 120));
    }
  }

  private async readPhoto(file: File): Promise<void> {
    this.say("Reading the photo…");
    const codes = await decodePhoto(file, this.plugin.settings.onlyBarcodes).catch(() => []);
    if (this.done) return;
    this.last = { code: "", at: 0 };
    if (codes.length) this.read(codes);
    else this.say("No barcode found in that photo. Fill most of the picture with it, hold steady and try again.");
  }

  private read(codes: string[]): void {
    const isbn = codes.map(findIsbn).find((c) => c);
    const code = isbn ?? codes[0];
    // The camera sees the same book many times a second.
    const repeat = code === this.last.code && Date.now() - this.last.at < 4000;
    this.last = { code, at: Date.now() };
    if (repeat) return;
    if (isbn) void this.found(isbn);
    else this.say("That code isn't a book's. Look for the barcode that starts with 978 or 979.");
  }

  private async found(isbn: string): Promise<void> {
    if (this.done) return;
    navigator.vibrate?.(40);
    this.frame.addClass("is-hit");
    window.setTimeout(() => this.frame.removeClass("is-hit"), 500);
    const keep = this.plugin.settings.keepScanning;
    if (!keep) {
      this.stream?.getTracks().forEach((t) => t.stop());
    }
    this.say(keep ? "Got it. Next book…" : "Got it.");

    const row = createDiv("raf-scan-result is-busy");
    this.results.prepend(row);
    const title = row.createDiv({ cls: "raf-scan-title", text: isbn });
    const state = row.createDiv({ cls: "raf-scan-state", text: this.plugin.sync.sendsScans ? `Sent to ${this.plugin.sync.peerName}…` : "Looking it up…" });
    const result = await this.plugin.scanned(isbn);
    row.removeClass("is-busy");
    row.addClass(`is-${result.state}`);
    title.setText(result.title ?? isbn);
    state.setText(result.message ?? STATE_TEXT[result.state]);
    const { file } = result;
    if (file) {
      row.addClass("is-link");
      row.addEventListener("click", () => {
        this.close();
        void this.plugin.openBook(file);
      });
      if (!keep && !this.done) {
        this.close();
        void this.plugin.openBook(file);
      }
    } else if (result.state === "missing") {
      const search = row.createEl("button", { text: "Search by name" });
      search.addEventListener("click", () => {
        this.close();
        this.plugin.openSearch("", isbn);
      });
    }
  }
}
