import { App, PluginSettingTab, SecretComponent, Setting } from "obsidian";
import { Kind, KIND, KINDS } from "./kinds";
import { LibraryModal, libraryPicker } from "./library-modal";
import type RafPlugin from "./main";
import { PROVIDERS } from "./providers";
import { PLACEHOLDERS } from "./template";

export class RafSettingTab extends PluginSettingTab {
  /** The lists of sources that are folded out. */
  private unfolded = new Set<Kind>();
  constructor(app: App, private plugin: RafPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl: el, plugin } = this;
    const { settings: s, library, sync } = plugin;
    const scroll = el.scrollTop;
    el.empty();

    const toggle = (name: string, desc: string, key: { [K in keyof typeof s]: (typeof s)[K] extends boolean ? K : never }[keyof typeof s]) =>
      new Setting(el).setName(name).setDesc(desc).addToggle((t) => t.setValue(s[key]).onChange((v) => void plugin.save({ [key]: v })));

    const redraw = () => this.display();
    new Setting(el).setName("Libraries").setHeading();
    for (const config of s.libraries) {
      const n = plugin.libraryById(config.id)?.entries().length ?? 0;
      new Setting(el)
        .setName(config.name)
        .setDesc([`${n} item${n === 1 ? "" : "s"}`, `in ${config.folder}`, config.inventory ? "inventory" : "", config.sync ? "" : "only on this device"].filter(Boolean).join(" · "))
        .addExtraButton((b) => b.setIcon("pencil").setTooltip("Change this library").onClick(() => new LibraryModal(plugin, config, redraw).open()));
    }
    for (const { folder, count } of plugin.strays()) {
      new Setting(el)
        .setName(`${count} item${count === 1 ? "" : "s"} in ${folder}`)
        .setDesc("No library uses this folder.")
        .addButton((b) => b.setButtonText(`Move to ${library.name}`).onClick(() => {
          b.setDisabled(true);
          void plugin.gather(library, folder).then(redraw);
        }))
        .addButton((b) => b.setButtonText("Add as a library").onClick(() => new LibraryModal(plugin, null, redraw, { name: folder.split("/").pop() ?? folder, folder }).open()));
    }
    for (const offer of sync.offers) {
      new Setting(el)
        .setName(offer.name)
        .setDesc(`On ${offer.from}. Add it to have it here too.`)
        .addButton((b) => b.setButtonText("Add").onClick(() => new LibraryModal(plugin, null, redraw, offer).open()));
    }
    new Setting(el)
      .setName("Add a library")
      .setDesc("For example one for each person, or for things you want to buy. Libraries never mix: each has its own shelf, templates, search and duplicates.")
      .addButton((b) => b.setButtonText("Add").onClick(() => new LibraryModal(plugin, null, redraw).open()));

    new Setting(el).setName("Sources").setHeading();
    el.createEl("p", {
      cls: "setting-item-description",
      text: "Every source that is on gets asked. When several know the same thing, the higher one wins, and the others fill the gaps.",
    });
    for (const kind of KINDS) this.sources(el, kind);
    toggle("Turkish stores last for other books", "Kitapyurdu and D&R keep their place for Turkish ISBNs, and drop below the others for the rest.", "smartTurkish");

    new Setting(el).setName("Pages").setHeading();
    libraryPicker(el, plugin, redraw, "Templates of");
    const names = library.templateNames();
    el.createEl("p", {
      cls: "setting-item-description",
      text: `New notes start from a template. They live in ${library.folder}/Templates. Edit them or add your own, for example with a review or a reading log.`,
    });
    for (const kind of KINDS) {
      const chosen = () => library.templateFor(kind);
      new Setting(el)
        .setName(`${KIND[kind].one} template`)
        .addDropdown((d) => {
          names.forEach((n) => d.addOption(n, n));
          d.setValue(chosen()).onChange((v) => void plugin.save({ libraries: s.libraries.map((l) => (l.id === library.id ? { ...l, templates: { ...l.templates, [kind]: v } } : l)) }));
        })
        .addExtraButton((b) =>
          b.setIcon("pencil").setTooltip("Edit this template").onClick(async () => {
            await library.setUp();
            const file = library.templateFile(chosen());
            if (!file) return;
            await this.app.workspace.getLeaf("tab").openFile(file);
            (this.app as unknown as { setting: { close(): void } }).setting.close();
          })
        );
    }
    el.createEl("p", { cls: "setting-item-description", text: `You can use ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(" ")}.` });
    toggle("Choose a template each time", "Shows the choice when you add something by name. You can add another template later with a command.", "chooseTemplate");
    toggle("Hide properties when reading", "The card at the top shows them already. They still appear while editing.", "tidyPages");
    toggle("Save covers in the vault", "Covers then work offline and sync to your other device. Otherwise they load from the web.", "downloadCovers");

    new Setting(el).setName("Import and export").setHeading();
    new Setting(el)
      .setName("Import a list")
      .setDesc("From Goodreads, StoryGraph, Letterboxd, IMDb, Discogs, LibraryThing, a spreadsheet, a database or another vault.")
      .addButton((b) =>
        b.setButtonText("Import").onClick(() => {
          (this.app as unknown as { setting: { close(): void } }).setting.close();
          plugin.openImport();
        })
      );
    new Setting(el)
      .setName("Export the library")
      .setDesc(`To Excel, SQLite, CSV and more. Choose what goes in, and save your choices for next time. The files go to the folder Exports in the library.`)
      .addButton((b) =>
        b.setButtonText("Export").onClick(() => {
          (this.app as unknown as { setting: { close(): void } }).setting.close();
          plugin.openExport();
        })
      );

    new Setting(el).setName("Scanner").setHeading();
    toggle("Only barcodes", "Ignore QR codes. Turn this off to also read an ISBN from a QR code.", "onlyBarcodes");
    toggle("Keep scanning", "Stay open after each scan, to add a whole pile.", "keepScanning");
    new Setting(el)
      .setName("When you scan something you have")
      .setDesc("It is always marked as a duplicate. Counting suits shelves with several copies of the same thing.")
      .addDropdown((d) =>
        d.addOptions({ tell: "Tell me and let me choose", count: "Count another copy" }).setValue(s.countCopies ? "count" : "tell").onChange((v) => void plugin.save({ countCopies: v === "count" }))
      );

    new Setting(el).setName("Other devices").setHeading();
    new Setting(el)
      .setName("LAN Link")
      .setDesc(
        !sync.installed
          ? "Install the LAN Link plugin on your devices to sync over Wi-Fi and scan with your phone."
          : [
              sync.ready.length ? `Connected to ${sync.ready.map((p) => p.name).join(", ")}.` : "",
              ...sync.silent.map((p) => `Connected to ${p.name}, but Raf isn't running there.`),
            ].filter(Boolean).join(" ") || "Not connected."
      )
      .addButton((b) => b.setButtonText(sync.ready.length ? "Sync now" : "Connect").onClick(() => (sync.ready.length ? plugin.syncNow() : sync.open())));
    new Setting(el)
      .setName("Scan hub")
      .setDesc("Scan with several phones into this library at once, and watch what each one does. Every scanner can write labels on its scans, such as the shelf or column.")
      .addButton((b) =>
        b.setButtonText("Open").onClick(() => {
          (this.app as unknown as { setting: { close(): void } }).setting.close();
          void plugin.openHub();
        })
      );
    toggle("Sync by itself", "Whenever the devices are connected, and after every change.", "autoSync");
    toggle("Sync deletions", "Notes deleted on the other device go to the trash here too, unless you changed them since.", "syncDeletions");

    new Setting(el).setName("Experimental").setHeading();
    toggle("Open it like the real thing", "Pressing something on the shelf shows a few details. Pressing it again takes it off the shelf and opens it, with pages or discs inside, before its note opens.", "opening");
    el.scrollTop = scroll;
  }

  private sources(el: HTMLElement, kind: Kind): void {
    const { plugin } = this;
    const { settings: s } = plugin;
    const mine = s.sources[kind];
    const save = (list: typeof mine) => plugin.save({ sources: { ...s.sources, [kind]: list } });
    const box = el.createEl("details", { cls: "raf-sources" });
    box.open = this.unfolded.has(kind);
    box.addEventListener("toggle", () => (box.open ? this.unfolded.add(kind) : this.unfolded.delete(kind)));
    const names = mine.filter((x) => x.on).flatMap((x) => PROVIDERS.find((p) => p.id === x.id && !(p.key?.required && !plugin.keyFor(p.id)))?.name ?? []);
    const head = box.createEl("summary", { cls: "raf-sources-kind" });
    head.createSpan({ text: KIND[kind].many });
    head.createSpan({ cls: "raf-sources-names", text: names.join(", ") || "None" });
    mine.forEach((source, i) => {
      const p = PROVIDERS.find((x) => x.id === source.id);
      if (!p) return;
      const move = (by: number) => {
        const list = [...mine];
        list.splice(i + by, 0, ...list.splice(i, 1));
        void save(list).then(() => this.display());
      };
      const row = new Setting(box)
        .setName(`${i + 1}. ${p.name}`)
        .setDesc(p.about)
        .addExtraButton((b) => b.setIcon("chevron-up").setTooltip("Higher").setDisabled(i === 0).onClick(() => move(-1)))
        .addExtraButton((b) => b.setIcon("chevron-down").setTooltip("Lower").setDisabled(i === mine.length - 1).onClick(() => move(1)))
        .addToggle((t) => t.setValue(source.on).onChange((on) => void save(s.sources[kind].map((x) => (x.id === source.id ? { ...x, on } : x)))));
      if (!p.key) return;
      const { required, help, url } = p.key;
      const desc = createFragment((f) => {
        f.appendText(`${required ? "Needed. " : "Recommended. "}${help} `);
        f.createEl("a", { text: "Get a key", href: url });
      });
      const key = new Setting(box).setClass("raf-key").setName(`${p.name} key`).setDesc(desc);
      key.addComponent((c) => new SecretComponent(this.app, c).setValue(s.keys[p.id] ?? "").onChange((v) => void plugin.save({ keys: { ...s.keys, [p.id]: v ?? "" } })));
      if (required && !plugin.keyFor(p.id)) row.setDesc(`${p.about} Skipped until you add a key.`);
    });
  }
}
