import { Modal, Notice, Platform, Setting, TFile } from "obsidian";
import { DuplicateModal } from "./find-modal";
import { BookData, httpsUrl, names, toCode, withCode } from "./book";
import { shrink } from "./decode";
import { draw, lookOf } from "./item";
import { isBig, isPrint, Kind, KIND, KINDS } from "./kinds";
import type { Library, Picture } from "./library";
import { libraryPicker } from "./library-modal";
import type RafPlugin from "./main";
import { parseMoney, typedPrice } from "./purchase";
import { locale, t } from "./words";

export function kindTabs(parent: HTMLElement, current: Kind, pick: (k: Kind) => void): void {
  const tabs = parent.createDiv({ cls: "raf-tabs", attr: { role: "tablist" } });
  for (const k of KINDS) {
    const b = tabs.createEl("button", { text: t(KIND[k].one), type: "button", attr: { role: "tab", "aria-selected": String(k === current) } });
    b.addEventListener("click", () => {
      tabs.findAll("button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
      pick(k);
    });
  }
}

/** For adding something no source knows, with your own cover, or changing what a note says. */
export class FormModal extends Modal {
  private book: BookData;
  private code: string;
  /** undefined keeps the cover as it is, null removes it. */
  private picture: Picture | null | undefined;
  private shown: string | null;
  private preview!: HTMLElement;
  /** As it was typed. */
  private goods: { sell?: string; buy?: string; stock?: string } = {};

  constructor(private plugin: RafPlugin, private from: TFile | BookData) {
    super(plugin.app);
    const file = from instanceof TFile ? from : null;
    this.book = from instanceof TFile ? plugin.libraryOf(from).read(from) : { kind: "book", ...from };
    this.code = this.book.isbn ?? this.book.barcode ?? "";
    this.shown = file ? plugin.libraryOf(file).coverSrc(file) : (this.book.cover ?? null);
  }

  private get kind(): Kind {
    return this.book.kind ?? "book";
  }

  onOpen(): void {
    this.modalEl.addClass("raf-form");
    this.setTitle(this.from instanceof TFile ? t("Edit details") : t("Add it yourself"));
    this.drawForm();
  }

  onClose(): void {
    this.release();
    this.contentEl.empty();
  }

  /** Frees the preview of a chosen photo. */
  private release(): void {
    if (this.shown?.startsWith("blob:")) URL.revokeObjectURL(this.shown);
  }

  private show(): void {
    this.preview.empty();
    const { title, authors, format, discs, edition, big, seasons } = this.book;
    draw(this.preview.createDiv("raf-item"), lookOf({ type: this.kind, format, discs, edition, big, seasons }, title || t("Title"), authors?.join(", ") ?? "", this.shown));
  }

  private drawForm(): void {
    const { contentEl: el, book: b, kind } = this;
    const info = KIND[kind];
    el.empty();
    if (!(this.from instanceof TFile)) {
      libraryPicker(el, this.plugin, () => this.drawForm(), t("Add to"));
      kindTabs(el, kind, (k) => {
        this.book = { ...b, kind: k, format: undefined };
        this.drawForm();
      });
    }

    // What is printed can turn out to be a comic, and a film a series.
    if (this.from instanceof TFile && info.like !== "music") {
      new Setting(el).setName(t("Type")).addDropdown((d) => {
        for (const k of KINDS) if (KIND[k].like === info.like) d.addOption(k, t(KIND[k].one));
        d.setValue(kind).onChange((v) => {
          b.kind = v as Kind;
          this.drawForm();
        });
      });
    }

    const top = el.createDiv("raf-form-top");
    this.preview = top.createDiv("raf-form-preview");
    const cover = top.createDiv("raf-form-cover");
    const choose = (label: string, camera: boolean) => {
      const input = cover.createEl("input", { type: "file" });
      input.accept = "image/*";
      if (camera) input.setAttribute("capture", "environment");
      input.hide();
      input.addEventListener("change", () => void this.take(input.files?.[0]));
      cover.createEl("button", { text: label, type: "button" }).addEventListener("click", () => input.click());
    };
    choose(t("Choose a cover"), false);
    if (Platform.isMobile) choose(t("Take a photo"), true);
    const link = cover.createEl("input", { type: "text", placeholder: t("Or paste an image link") });
    link.inputMode = "url";
    link.addEventListener("change", () => {
      const url = httpsUrl(link.value.trim());
      if (url) this.setPicture(url, url);
      else if (link.value.trim()) new Notice(t("That isn't a web address of an image."));
    });
    if (this.shown) {
      cover.createEl("button", { text: t("Remove cover"), type: "button" }).addEventListener("click", () => {
        this.setPicture(null, null);
        this.drawForm();
      });
    }
    this.show();

    const text = (name: string, value: string | undefined, set: (v: string) => void, desc = "") =>
      new Setting(el).setName(name).setDesc(desc).addText((t) =>
        t.setValue(value ?? "").onChange((v) => {
          set(v.trim());
          this.show();
        })
      );
    const number = (name: string, key: "year" | "pages" | "minutes" | "discs" | "volume" | "volumes" | "issues" | "chapters" | "seasons" | "episodes", desc = "") =>
      text(name, b[key]?.toString(), (v) => (b[key] = Math.round(Number(v)) || undefined), desc).then((s) => s.controlEl.querySelector("input")?.setAttribute("inputmode", "numeric"));
    const list = (name: string, key: "authors" | "genres" | "cast") =>
      text(name, b[key]?.join(", "), (v) => (b[key] = names(v.split(","))), t("Separate several with commas."));

    text(t("Title"), b.title, (v) => (b.title = v));
    list(t(info.creatorLabel), "authors");
    text(t(info.makerLabel), b.publisher, (v) => (b.publisher = v || undefined));
    number(t("Year"), "year");
    if (isPrint(kind)) {
      number(t("Pages"), "pages");
      text(t("Series||of books"), b.series, (v) => (b.series = v || undefined), t("If it is a part of one."));
      number(t("Number in the series"), "volume");
      if (kind === "comic") number(t("Issues"), "issues", t("How many there are, if this stands for the whole series."));
      else number(t("Volumes"), "volumes", t("How many there are, if this stands for the whole series."));
      if (kind === "manga") number(t("Chapters"), "chapters");
    } else {
      if (kind === "series") number(t("Seasons"), "seasons");
      if (kind !== "movie" && info.like === "movie") number(t("Episodes"), "episodes");
      number(kind === "movie" || kind === "music" ? t("Minutes") : t("Minutes per episode"), "minutes");
    }
    new Setting(el).setName(t("Format")).addDropdown((d) => {
      d.addOption("", "—");
      for (const f of new Set([...info.formats, ...(b.format ? [b.format] : [])])) d.addOption(f, t(f));
      d.setValue(b.format ?? "").onChange((v) => {
        b.format = v || undefined;
        this.show();
      });
    });
    if (!isPrint(kind)) {
      number(t("Discs"), "discs");
      text(t("Edition"), b.edition, (v) => (b.edition = v || undefined), t("Such as Special Edition, Steelbook or Box Set."));
      new Setting(el).setName(t("Bigger case")).setDesc(t("Special editions and sets of discs get one by themselves.")).addToggle((t) =>
        t.setValue(isBig({ ...b, type: kind })).onChange((v) => {
          b.big = v;
          this.show();
        })
      );
      if (info.like === "movie") list(t("Cast"), "cast");
    }
    list(t("Genres"), "genres");
    this.goodsFields(el);
    text(isPrint(kind) ? t("ISBN") : t("Barcode"), this.code, (v) => (this.code = v), t("Leave it empty if it has none, as old books do."));
    if (!(this.from instanceof TFile)) {
      new Setting(el).setName(t("Description")).addTextArea((t) => t.setValue(b.description ?? "").onChange((v) => (b.description = v.trim() || undefined)));
    }
    new Setting(el).addButton((x) => x.setButtonText(this.from instanceof TFile ? t("Save") : t("Put it on the shelf")).setCta().onClick(() => void this.save(x.buttonEl)));
  }

  private goodsFields(el: HTMLElement): void {
    const library = this.from instanceof TFile ? this.plugin.libraryOf(this.from) : this.plugin.library;
    if (!library.inventory) return;
    const now = this.from instanceof TFile ? library.goodsOf(library.props(this.from) ?? {}) : null;
    const field = (key: "sell" | "buy" | "stock", name: string, value: number | undefined, desc = "") => {
      this.goods[key] ??= value === undefined ? "" : typedPrice(value, locale());
      new Setting(el).setName(name).setDesc(desc).addText((t) => {
        t.setValue(this.goods[key] ?? "").onChange((v) => (this.goods[key] = v));
        t.inputEl.inputMode = key === "stock" ? "numeric" : "decimal";
      });
    };
    field("stock", t("In stock"), now?.stock ?? 1);
    field("sell", t("Sell price"), now?.sell, library.currency);
    field("buy", t("Buy price"), now?.buy, t("Optional. It shows you the profit."));
  }

  /** What was changed about its stock and prices. Throws if something isn't a number. */
  private readGoods(library: Library): Parameters<Library["saveGoods"]>[1] {
    const out: Parameters<Library["saveGoods"]>[1] = {};
    if (!library.inventory) return out;
    const now = this.from instanceof TFile ? library.goodsOf(library.props(this.from) ?? {}) : null;
    for (const key of ["sell", "buy"] as const) {
      const typed = this.goods[key]?.trim() ?? "";
      const read = parseMoney(typed);
      if (typed && !read) throw new Error(t`“${typed}” isn't a price`);
      if (read?.price !== now?.[key]) out[key] = read ? read.price : null;
    }
    const typed = this.goods.stock?.trim();
    if (typed) {
      const n = Math.round(Number(typed));
      if (!Number.isFinite(n)) throw new Error(t`“${typed}” isn't a number`);
      if (n !== now?.stock) out.stock = n;
    }
    return out;
  }

  private setPicture(picture: Picture | null, shown: string | null): void {
    this.release();
    this.picture = picture;
    this.shown = shown;
    this.show();
  }

  private async take(file?: File): Promise<void> {
    if (!file) return;
    try {
      const small = await shrink(file, 1000);
      this.setPicture(await small.arrayBuffer(), URL.createObjectURL(small));
    } catch {
      new Notice(t("That picture can't be read. Try a JPEG or PNG."));
    }
  }

  private async save(button: HTMLButtonElement): Promise<void> {
    const code = this.code ? toCode(this.code) : null;
    if (!this.book.title) return void new Notice(t("Give it a title first."));
    if (this.code && !code) return void new Notice(t("That isn't a complete code. Check the digits, or leave it empty."));
    const library = this.from instanceof TFile ? this.plugin.libraryOf(this.from) : this.plugin.library;
    const book = code ? withCode({ ...this.book, isbn: undefined }, code) : { ...this.book, isbn: undefined, barcode: undefined };
    button.disabled = true;
    try {
      const goods = this.readGoods(library);
      if (this.from instanceof TFile) {
        await library.edit(this.from, book, this.picture);
        if (Object.keys(goods).length) await library.saveGoods(this.from, goods);
        this.close();
        return;
      }
      if (this.picture === null) delete book.cover;
      const { state, title, file } = await library.add(book, undefined, this.picture ?? undefined);
      if (state === "exists") {
        if (code && file) this.plugin.sync.solve(code, file);
        return void (file ? new DuplicateModal(this.plugin, file).open() : new Notice(t`${title} is already on your shelf`));
      }
      if (file && Object.keys(goods).length) await library.saveGoods(file, goods);
      this.close();
      if (file) await this.plugin.added(file, code ?? undefined);
    } catch (e) {
      new Notice(t`Couldn't save it: ${(e as Error).message}`);
    } finally {
      button.disabled = false;
    }
  }
}
