import { FuzzySuggestModal, Modal, Notice, Setting } from "obsidian";
import { changeUse, checkFolder, checkName, folderFor, LibraryConfig, MAIN, newLibrary, readUse, Use, withUse } from "./libraries";
import type { Library } from "./library";
import type RafPlugin from "./main";
import { parseRate } from "./order";
import { CURRENCIES } from "./purchase";
import { t } from "./words";

/** A drop-down with the libraries, if there are several. */
export function libraryPicker(el: HTMLElement, plugin: RafPlugin, changed: () => void, name = t("Library")): void {
  if (plugin.libraries.length < 2) return;
  new Setting(el).setName(name).setClass("raf-library-pick").addDropdown((d) => {
    for (const l of plugin.libraries) d.addOption(l.id, l.name);
    d.setValue(plugin.library.id).onChange((id) => {
      plugin.choose(id);
      changed();
    });
  });
}

/** Adds a library, or changes one. `offer` is one that another device has. */
export class LibraryModal extends Modal {
  constructor(private plugin: RafPlugin, private config: LibraryConfig | null, private done: () => void = () => {}, private offer?: Use & { id?: string; name: string; folder?: string }) {
    super(plugin.app);
  }

  onOpen(): void {
    const { config, offer, plugin, contentEl: el } = this;
    const { libraries } = plugin.settings;
    const others = libraries.filter((l) => l !== config);
    this.setTitle(config ? t("Change this library") : t("New library"));
    let name = config?.name ?? offer?.name ?? "";
    let folder = config?.folder ?? offer?.folder ?? folderFor(name);
    let sync = config?.sync ?? true;
    const use: Use = config ? readUse(config) : offer?.id ? readUse(offer) : { currency: plugin.settings.currency };
    let rate = use.vat === undefined ? "" : String(use.vat);
    let own = !!(config ?? offer?.folder);
    if (!config) el.createEl("p", { cls: "setting-item-description", text: t("It gets its own shelf, templates, search and duplicates. Nothing is mixed with your other libraries.") });
    let place: HTMLInputElement | undefined;
    new Setting(el).setName(t("Name")).addText((field) => {
      field.setPlaceholder(t("Comics")).setValue(name).onChange((v) => {
        name = v;
        if (own || !place) return;
        folder = folderFor(v);
        place.value = folder;
      });
      field.inputEl.addEventListener("keydown", (e) => e.key === "Enter" && void save());
      window.setTimeout(() => field.inputEl.focus(), 0);
    });
    new Setting(el).setName(t("Folder")).setDesc(config ? t("Where its notes and covers are kept. They move along when you change it.") : t("Where its notes and covers are kept.")).addText((t) => {
      place = t.inputEl;
      t.setValue(folder).onChange((v) => {
        folder = v;
        own = true;
      });
    });
    new Setting(el).setName(t("Sync with other devices")).setDesc(t("Only devices that have this library too get its notes.")).addToggle((t) => t.setValue(sync).onChange((v) => (sync = v)));

    new Setting(el)
      .setName(t("Inventory"))
      .setDesc(t("For things you sell: counts the stock and takes orders, instead of keeping track of what you read, watch or listen to.") + (config ? t(" You can switch back at any time without losing anything.") : ""))
      .addToggle((t) => t.setValue(use.inventory === true).onChange((v) => {
        use.inventory = v;
        drawVat();
      }));
    new Setting(el).setName(t("Currency")).setDesc(t("Optional. For the prices in this library.")).addDropdown((d) => {
      d.addOption("", t("None"));
      for (const code of new Set([...(use.currency ? [use.currency] : []), plugin.settings.currency, ...CURRENCIES])) d.addOption(code, code);
      d.setValue(use.currency ?? "").onChange((v) => (use.currency = v || undefined));
    });
    const vat = el.createDiv();
    const drawVat = () => {
      vat.empty();
      if (!use.inventory) return;
      new Setting(vat).setName(t("VAT")).setDesc(t("Optional, in percent. An item can have its own.")).addText((field) => {
        field.setPlaceholder(t("None")).setValue(rate).onChange((v) => (rate = v));
        field.inputEl.inputMode = "decimal";
        field.inputEl.addClass("raf-purchase-price");
      });
      new Setting(vat).setName(t("Prices include VAT")).setDesc(t("Otherwise it is added to the total of an order.")).addToggle((t) => t.setValue(use.vatOnTop !== true).onChange((v) => (use.vatOnTop = !v)));
    };
    drawVat();

    const save = async () => {
      try {
        if (rate.trim() && parseRate(rate) === undefined) throw new Error(t("VAT is a percentage from 0 to 100."));
        use.vat = parseRate(rate);
        if (config) {
          const next = changeUse({ ...config, name: checkName(name, others), folder: checkFolder(folder, others), sync }, use);
          const moved = await plugin.change(next);
          if (next.folder !== config.folder) new Notice(moved ? t`Moved ${moved} note${moved === 1 ? "" : "s"} to ${next.folder}` : t`“${next.name}” is in ${next.folder} now`);
        } else {
          const plain = newLibrary(libraries, name, folder, { sync, ...(offer?.id ? { id: offer.id } : {}) });
          // As it is on the other device, unless something else was chosen here.
          const next = changeUse(offer?.id ? withUse(plain, offer) : plain, use);
          await plugin.save({ libraries: [...libraries, next] });
          plugin.choose(next.id);
        }
      } catch (e) {
        return void new Notice((e as Error).message);
      }
      this.close();
      this.done();
    };
    const foot = new Setting(el);
    if (config && config.id !== MAIN) {
      let sure = false;
      foot.addButton((b) =>
        b.setButtonText(t("Remove")).onClick(async () => {
          if (!sure) {
            sure = true;
            b.setButtonText(t("Remove, but keep its notes")).setWarning();
            return;
          }
          await plugin.save({ libraries: others });
          new Notice(t`Removed “${config.name}”. Its notes are still in ${config.folder}.`);
          this.close();
          this.done();
        })
      );
    }
    foot.addButton((b) => b.setButtonText(config ? t("Save") : t("Add library")).setCta().onClick(() => void save()));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** For the command that goes to another library. */
export class SwitchModal extends FuzzySuggestModal<Library> {
  constructor(private plugin: RafPlugin) {
    super(plugin.app);
    this.setPlaceholder(t("Open another library"));
  }
  getItems(): Library[] {
    return this.plugin.libraries;
  }
  getItemText(l: Library): string {
    return l.name;
  }
  onChooseItem(l: Library): void {
    void this.plugin.openLibrary(l);
  }
}
