import { App, normalizePath, Notice, PluginSettingTab, SecretComponent, Setting } from "obsidian";
import type RafPlugin from "./main";
import { PROVIDERS } from "./providers";
import { PLACEHOLDERS } from "./template";

export class RafSettingTab extends PluginSettingTab {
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

    new Setting(el)
      .setName("Library folder")
      .setDesc("Where book notes, covers, templates and Library.base are kept. Changing it doesn't move existing books.")
      .addText((t) => {
        t.setPlaceholder("Books").setValue(s.folder);
        t.inputEl.addEventListener("change", () => {
          const path = normalizePath(t.getValue().trim() || "Books");
          if (path === "/" || path.split("/").some((p) => p.startsWith("."))) new Notice("Choose a folder that isn't hidden.");
          else void plugin.save({ folder: path });
        });
      });

    new Setting(el).setName("Book sources").setHeading();
    el.createEl("p", {
      cls: "setting-item-description",
      text: "Every source that is on gets asked. When several know the same thing, the higher one wins, and the others fill the gaps.",
    });
    const list = el.createDiv("raf-sources");
    s.sources.forEach((source, i) => {
      const p = PROVIDERS.find((x) => x.id === source.id);
      if (!p) return;
      const move = (by: number) => {
        const sources = [...s.sources];
        sources.splice(i + by, 0, ...sources.splice(i, 1));
        void plugin.save({ sources }).then(() => this.display());
      };
      const row = new Setting(list)
        .setName(`${i + 1}. ${p.name}`)
        .setDesc(p.about)
        .addExtraButton((b) => b.setIcon("chevron-up").setTooltip("Higher").setDisabled(i === 0).onClick(() => move(-1)))
        .addExtraButton((b) => b.setIcon("chevron-down").setTooltip("Lower").setDisabled(i === s.sources.length - 1).onClick(() => move(1)))
        .addToggle((t) =>
          t.setValue(source.on).onChange((on) => void plugin.save({ sources: s.sources.map((x) => (x.id === source.id ? { ...x, on } : x)) }))
        );
      if (p.key) {
        const { required, help, url } = p.key;
        const desc = createFragment((f) => {
          f.appendText(`${required ? "Needed. " : "Recommended. "}${help} `);
          f.createEl("a", { text: "Get a key", href: url });
        });
        const key = new Setting(list).setClass("raf-key").setName(`${p.name} key`).setDesc(desc);
        key.addComponent((c) => new SecretComponent(this.app, c).setValue(s.keys[p.id] ?? "").onChange((v) => void plugin.save({ keys: { ...s.keys, [p.id]: v ?? "" } })));
        if (required && !plugin.keyFor(p.id)) row.setDesc(`${p.about} Skipped until you add a key.`);
      }
    });
    toggle("Turkish stores last for other books", "Kitapyurdu and D&R keep their place for Turkish ISBNs, and drop below the others for the rest.", "smartTurkish");

    new Setting(el).setName("Book pages").setHeading();
    const names = library.templateNames();
    new Setting(el)
      .setName("Page template")
      .setDesc(`New books start from this note. Templates live in ${library.folder}/Templates. Edit them or add your own, for example with a review or a reading log.`)
      .addDropdown((d) => {
        names.forEach((n) => d.addOption(n, n));
        d.setValue(names.includes(s.template) ? s.template : names[0]).onChange((v) => void plugin.save({ template: v }));
      })
      .addExtraButton((b) =>
        b.setIcon("pencil").setTooltip("Edit this template").onClick(async () => {
          await library.setUp();
          const file = library.templateFile(plugin.settings.template) ?? library.templateFile(library.templateNames()[0]);
          if (!file) return;
          await this.app.workspace.getLeaf("tab").openFile(file);
          (this.app as unknown as { setting: { close(): void } }).setting.close();
        })
      );
    el.createEl("p", { cls: "setting-item-description", text: `You can use ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(" ")}.` });
    toggle("Choose a template for each book", "Shows the choice when you add a book by name. You can change a book's template later with a command.", "chooseTemplate");
    toggle("Hide properties when reading", "The book card shows them already. They still appear while editing.", "tidyPages");
    toggle("Save covers in the vault", "Covers then work offline and sync to your other device. Otherwise they load from the web.", "downloadCovers");

    new Setting(el).setName("Scanner").setHeading();
    toggle("Only barcodes", "Ignore QR codes. Turn this off to also read an ISBN from a QR code.", "onlyBarcodes");
    toggle("Keep scanning", "Stay open after each book, to add a whole pile.", "keepScanning");

    new Setting(el).setName("Other devices").setHeading();
    new Setting(el)
      .setName("LAN Link")
      .setDesc(
        !sync.installed
          ? "Install the LAN Link plugin on both devices to sync over Wi-Fi and scan with your phone."
          : sync.ready
            ? `Connected to ${sync.peerName}.`
            : sync.peerName
              ? `Connected to ${sync.peerName}, but Raf isn't running there.`
              : "Not connected."
      )
      .addButton((b) => b.setButtonText(sync.ready ? "Sync now" : "Connect").onClick(() => (sync.ready ? sync.syncNow() : sync.open())));
    toggle("Sync by itself", "Whenever the devices are connected, and after every change.", "autoSync");
    toggle("Sync deletions", "Books deleted on the other device go to the trash here too, unless you changed them since.", "syncDeletions");
    el.scrollTop = scroll;
  }
}
