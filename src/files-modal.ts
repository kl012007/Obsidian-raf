import { Modal, Notice, Platform, setIcon, Setting, TFile } from "obsidian";
import { fold } from "./book";
import { copyIn, insideOf, pathOf } from "./disk";
import { itemOf } from "./item";
import { isPrint } from "./kinds";
import type RafPlugin from "./main";
import { fits, inOrder, insideLink, MEDIA, readMedia, toUrl, typeOf, USUAL } from "./media";
import { creators } from "./library";
import { t } from "./words";

const MOST = 60;

/** Links files to a note: ones in the vault, or ones chosen on this device. */
export class FilesModal extends Modal {
  constructor(private plugin: RafPlugin, private file: TFile) {
    super(plugin.app);
  }

  onOpen(): void {
    const { plugin, contentEl: el } = this;
    const library = plugin.libraryOf(this.file);
    const item = itemOf(library, this.file);
    this.modalEl.addClass("raf-find");
    this.setTitle(t`Files of ${item.title}`);

    const input = el.createEl("input", { type: "file" });
    input.multiple = true;
    // Phones don't know most of these and would hide them.
    if (!Platform.isMobile) input.accept = MEDIA.map((e) => `.${e}`).join();
    input.hide();
    const button = el.createEl("button", { cls: "mod-cta raf-import-choose" });
    setIcon(button.createSpan(), "folder-open");
    const label = button.createSpan({ text: t("Choose files on this device") });
    button.addEventListener("click", () => input.click());
    input.addEventListener("change", () => {
      const files = [...(input.files ?? [])];
      input.value = "";
      if (!files.length) return;
      button.disabled = true;
      void this.take(files, (n) => label.setText(n)).finally(() => {
        button.disabled = false;
        label.setText(t("Choose files on this device"));
      });
    });
    if (Platform.isDesktopApp) {
      new Setting(el).setName(t("Copy into the vault")).setDesc(t("Then they also work on your other devices, if your vault gets there. Otherwise only the link is kept, and the files stay where they are.")).addToggle((t) =>
        t.setValue(plugin.settings.copyFiles).onChange((v) => void plugin.save({ copyFiles: v }))
      );
    } else el.createEl("p", { cls: "setting-item-description", text: t("They are copied into the vault, because a phone doesn't let Obsidian open them elsewhere. For a big film, put it in the vault's folder with your files app and choose it below.") });

    el.createDiv("raf-export-head").createSpan({ text: t("Or from your vault") });
    const props = library.props(this.file) ?? {};
    const code = isPrint(item.kind) ? props.isbn : props.barcode;
    const usual = USUAL[item.kind];
    const all = this.app.vault.getFiles().flatMap((f) => {
      const type = typeOf(f.name);
      return type ? [{ f, words: fold(f.path), type: usual.indexOf(type), fit: fits(f.path, item.title, creators(props, item.kind), code ? String(code) : undefined) }] : [];
    });
    all.sort((a, b) => b.fit - a.fit || a.type - b.type || inOrder(a.f.path, b.f.path));
    const search = el.createEl("input", { type: "search", placeholder: t("Search by name"), cls: "raf-find-input" });
    const list = el.createDiv("raf-search-list");
    const draw = () => {
      list.empty();
      const words = fold(search.value).split(" ").filter(Boolean);
      const found = all.filter((x) => words.every((w) => x.words.includes(w)));
      const linked = new Set(this.linked().map((m) => m.inside));
      for (const { f, fit } of found.slice(0, MOST)) {
        const on = linked.has(f.path);
        const row = list.createEl("button", { cls: `raf-file-pick${on ? " is-on" : ""}`, attr: { "aria-pressed": String(on) } });
        setIcon(row.createSpan("raf-file-icon"), on ? "check" : "plus");
        const text = row.createDiv("raf-file-text");
        text.createDiv({ cls: "raf-file-name", text: f.name });
        text.createDiv({ cls: "raf-file-about", text: [f.parent?.path, fit ? t("looks right") : ""].filter(Boolean).join(" · ") });
        row.addEventListener("click", () => {
          row.disabled = true;
          const work = on ? library.unlink(this.file, this.linked().find((m) => m.inside === f.path)?.raw ?? "") : library.link(this.file, [insideLink(f.path)]);
          // Obsidian reads the note again a moment later.
          void work.then(() => window.setTimeout(draw, 300));
        });
      }
      if (found.length > MOST) list.createEl("p", { cls: "raf-empty", text: t`And ${found.length - MOST} more. Search to find the right one.` });
      if (!found.length) list.createEl("p", { cls: "raf-empty", text: all.length ? t("No file with that name.") : t("There are no e-books, music or films in your vault yet.") });
    };
    search.addEventListener("input", draw);
    draw();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private linked() {
    return readMedia(this.plugin.libraryOf(this.file).props(this.file)?.files);
  }

  private async take(files: File[], say: (text: string) => void): Promise<void> {
    const library = this.plugin.libraryOf(this.file);
    const links: string[] = [];
    const wrong: string[] = [];
    for (const [i, file] of files.sort((a, b) => inOrder(a.name, b.name)).entries()) {
      if (!typeOf(file.name)) {
        wrong.push(t`${file.name} is no e-book, music or film.`);
        continue;
      }
      const path = pathOf(file);
      const here = path && insideOf(this.app, path);
      const url = path && toUrl(path);
      if (here) links.push(insideLink(here.path));
      else if (url && !this.plugin.settings.copyFiles) links.push(url);
      else {
        say(t`Copying ${files.length > 1 ? t`${i + 1} of ${files.length}` : file.name}…`);
        try {
          const to = await library.placeFor(this.file, file.name, file.size);
          if (to.make) await copyIn(this.app, file, to.path);
          links.push(insideLink(to.path));
        } catch (e) {
          console.error("Raf: could not copy", file.name, e);
          wrong.push(t`${file.name} couldn't be copied. ${(e as Error).message}`);
        }
      }
    }
    if (links.length) await library.link(this.file, links);
    if (wrong.length) new Notice(wrong.slice(0, 5).join("\n"), 10_000);
    if (!links.length) return;
    new Notice(t`Linked ${links.length} file${links.length === 1 ? "" : "s"}`);
    this.close();
  }
}
