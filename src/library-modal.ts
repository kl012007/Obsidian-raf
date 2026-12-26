import { FuzzySuggestModal, Modal, Notice, Setting } from "obsidian";
import { checkFolder, checkName, folderFor, LibraryConfig, MAIN, newLibrary } from "./libraries";
import type { Library } from "./library";
import type RafPlugin from "./main";

/** A drop-down with the libraries, if there are several. */
export function libraryPicker(el: HTMLElement, plugin: RafPlugin, changed: () => void, name = "Library"): void {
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
  constructor(private plugin: RafPlugin, private config: LibraryConfig | null, private done: () => void = () => {}, private offer?: { id?: string; name: string; folder?: string }) {
    super(plugin.app);
  }

  onOpen(): void {
    const { config, offer, plugin, contentEl: el } = this;
    const { libraries } = plugin.settings;
    const others = libraries.filter((l) => l !== config);
    this.setTitle(config ? "Change this library" : "New library");
    let name = config?.name ?? offer?.name ?? "";
    let folder = config?.folder ?? offer?.folder ?? folderFor(name);
    let sync = config?.sync ?? true;
    let own = !!(config ?? offer?.folder);
    if (!config) el.createEl("p", { cls: "setting-item-description", text: "It gets its own shelf, templates, search and duplicates. Nothing is mixed with your other libraries." });
    let place: HTMLInputElement | undefined;
    new Setting(el).setName("Name").addText((t) => {
      t.setPlaceholder("Comics").setValue(name).onChange((v) => {
        name = v;
        if (own || !place) return;
        folder = folderFor(v);
        place.value = folder;
      });
      t.inputEl.addEventListener("keydown", (e) => e.key === "Enter" && void save());
      window.setTimeout(() => t.inputEl.focus(), 0);
    });
    new Setting(el).setName("Folder").setDesc(config ? "Where its notes and covers are kept. They move along when you change it." : "Where its notes and covers are kept.").addText((t) => {
      place = t.inputEl;
      t.setValue(folder).onChange((v) => {
        folder = v;
        own = true;
      });
    });
    new Setting(el).setName("Sync with other devices").setDesc("Only devices that have this library too get its notes.").addToggle((t) => t.setValue(sync).onChange((v) => (sync = v)));

    const save = async () => {
      try {
        if (config) {
          const next = { ...config, name: checkName(name, others), folder: checkFolder(folder, others), sync };
          const moved = await plugin.change(next);
          if (next.folder !== config.folder) new Notice(moved ? `Moved ${moved} note${moved === 1 ? "" : "s"} to ${next.folder}` : `“${next.name}” is in ${next.folder} now`);
        } else {
          const next = newLibrary(libraries, name, folder, { sync, ...(offer?.id ? { id: offer.id } : {}) });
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
        b.setButtonText("Remove").onClick(async () => {
          if (!sure) {
            sure = true;
            b.setButtonText("Remove, but keep its notes").setWarning();
            return;
          }
          await plugin.save({ libraries: others });
          new Notice(`Removed “${config.name}”. Its notes are still in ${config.folder}.`);
          this.close();
          this.done();
        })
      );
    }
    foot.addButton((b) => b.setButtonText(config ? "Save" : "Add library").setCta().onClick(() => void save()));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** For the command that goes to another library. */
export class SwitchModal extends FuzzySuggestModal<Library> {
  constructor(private plugin: RafPlugin) {
    super(plugin.app);
    this.setPlaceholder("Open another library");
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
