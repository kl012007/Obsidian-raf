import { Modal, Notice, Setting, TFile } from "obsidian";
import { borrowers, type Loan, readLoan } from "./lending";
import type RafPlugin from "./main";
import { today } from "./template";
import { t } from "./words";

/** Notes who borrows something, and until when. */
export class LendModal extends Modal {
  constructor(private plugin: RafPlugin, private file: TFile) {
    super(plugin.app);
  }

  onOpen(): void {
    const { contentEl: el, plugin, file } = this;
    const library = plugin.libraryOf(file);
    const before = readLoan(library.props(file) ?? {});
    const loan: Loan = before ? { ...before } : { to: "", on: today() };
    this.setTitle(before ? library.title(file) : t`Lend ${library.title(file)}`);
    const save = async (next: Loan | null) => {
      try {
        await library.lend(file, next);
        this.close();
      } catch (e) {
        new Notice(t`Couldn't save it: ${(e as Error).message}`);
      }
    };
    const lend = () => {
      loan.to = loan.to.trim();
      if (!loan.to) return void new Notice(t("Say who borrows it."));
      void save(loan);
    };

    new Setting(el).setName(t("Lent to")).addText((field) => {
      const { inputEl } = field;
      field.setPlaceholder(t("Name")).setValue(loan.to).onChange((v) => (loan.to = v));
      const list = el.createEl("datalist", { attr: { id: "raf-borrowers" } });
      for (const name of borrowers(library.entries())) list.createEl("option", { value: name });
      inputEl.setAttribute("list", "raf-borrowers");
      inputEl.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.isComposing) return;
        e.preventDefault();
        lend();
      });
      if (!before) window.setTimeout(() => inputEl.focus(), 0);
    });
    const when = (name: string, key: "on" | "due", about = "") =>
      new Setting(el).setName(name).setDesc(about).addText((field) => {
        field.inputEl.type = "date";
        field.setValue(loan[key] ?? "").onChange((v) => (loan[key] = v || undefined));
      });
    when(t("Lent on"), "on");
    when(t("Due back"), "due", t("Optional"));

    const foot = new Setting(el);
    if (before) foot.addButton((b) => b.setButtonText(t("It's back")).onClick(() => void save(null)));
    foot.addButton((b) => b.setButtonText(before ? t("Save") : t("Lend")).setCta().onClick(lend));
  }
  onClose(): void {
    this.contentEl.empty();
  }
}
