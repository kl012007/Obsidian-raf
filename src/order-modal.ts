import { EventRef, Modal, Notice, Platform, setIcon, Setting, TFile } from "obsidian";
import { toCode } from "./book";
import { Doc, find, toDoc } from "./find";
import { draw, itemOf } from "./item";
import { toKind } from "./kinds";
import { bookId, Library } from "./library";
import type RafPlugin from "./main";
import { cents, clock, Line, Method, METHOD, METHODS, numberOf, Order, settle, stateOf, sumsOf } from "./order";
import { money, parseMoney, typedPrice } from "./purchase";
import { locale, small, t } from "./words";

interface DraftLine extends Omit<Line, "price"> {
  /** As it was typed. */
  text: string;
}
/** An order until it is saved. */
interface Draft {
  lines: DraftLine[];
  given: Partial<Record<Method, string>>;
  customer: string;
}
const blank = (): Draft => ({ lines: [], given: {}, customer: "" });
const MOST = 6;

/** Takes an order: what is sold, for how much, and how it is paid. Also changes one that was saved. */
export class OrderModal extends Modal {
  private draft: Draft;
  private before: Order | null = null;
  private file: TFile | null = null;
  /** What there is to sell. null when it has to be read again, for example as another device sent something. */
  private docs: Doc[] | null = null;
  private events: EventRef[] = [];
  private waiting = 0;
  private said!: HTMLElement;
  private input!: HTMLInputElement;
  private hits!: HTMLElement;
  private list!: HTMLElement;
  private sums!: HTMLElement;
  private due!: HTMLElement;
  private pay = new Map<Method, HTMLInputElement>();
  private go!: HTMLButtonElement;
  private customer!: HTMLInputElement;

  /** `file` is an order to change, or something to sell. */
  constructor(private plugin: RafPlugin, private library: Library, file?: TFile) {
    super(plugin.app);
    const order = file && library.orders().find((o) => o.file === file)?.order;
    if (file && order) {
      this.file = file;
      this.before = order;
      const given = Object.entries(order.payments).map(([m, n]) => [m, this.typed(m === "cash" ? cents((n ?? 0) + (order.change ?? 0)) : (n ?? 0))]);
      if (!order.payments.cash && order.change) given.push(["cash", this.typed(order.change)]);
      this.draft = { lines: order.lines.map(({ price, ...l }) => ({ ...l, text: this.typed(price) })), given: Object.fromEntries(given) as Draft["given"], customer: order.customer ?? "" };
    } else {
      this.draft = this.restore();
      if (file) this.add(file);
    }
  }

  private typed = (n: number): string => typedPrice(n, locale());
  private get currency(): string | undefined {
    return this.before ? this.before.currency : this.library.currency;
  }
  private get included(): boolean {
    return this.before ? this.before.included : this.library.vatIncluded;
  }
  private money = (n: number): string => money(n, this.currency, locale());

  // An order that wasn't finished is still there when the window opens again.
  private get key(): string {
    return `raf-order/${this.library.id}`;
  }
  private restore(): Draft {
    const x = this.app.loadLocalStorage(this.key) as Partial<Draft> | null;
    return x && Array.isArray(x.lines) ? { ...blank(), ...x } : blank();
  }
  private keep(): void {
    if (this.before) return;
    const { lines, given, customer } = this.draft;
    this.app.saveLocalStorage(this.key, lines.length || customer || Object.values(given).some(Boolean) ? this.draft : null);
  }

  onOpen(): void {
    this.modalEl.addClass("raf-order");
    const { metadataCache } = this.app;
    const again = () => {
      this.docs = null;
      window.clearTimeout(this.waiting);
      this.waiting = window.setTimeout(() => this.search(), 300);
    };
    this.events = [metadataCache.on("changed", again), metadataCache.on("deleted", again)];
    this.drawAll();
  }
  onClose(): void {
    this.events.forEach((e) => this.app.metadataCache.offref(e));
    window.clearTimeout(this.waiting);
    this.keep();
    this.contentEl.empty();
  }

  private drawAll(): void {
    const { contentEl: el, plugin, before } = this;
    el.empty();
    this.setTitle(before ? t`Order ${numberOf(before)}` : t("New order"));
    const others = plugin.inventories;
    if (!before && others.length > 1) {
      new Setting(el).setName(t("Sell from")).setClass("raf-library-pick").addDropdown((d) => {
        for (const l of others) d.addOption(l.id, l.name);
        d.setValue(this.library.id).onChange((id) => {
          this.keep();
          plugin.choose(id);
          this.library = plugin.libraryById(id) ?? this.library;
          this.draft = this.restore();
          this.drawAll();
        });
      });
    }
    this.said = el.createDiv("raf-order-said");
    this.docs = null;

    const form = el.createDiv("raf-order-find");
    this.input = form.createEl("input", { type: "search", placeholder: t("Title, author, ISBN…"), attr: { "aria-label": t("Find something to sell") } });
    this.input.enterKeyHint = "search";
    const scan = form.createEl("button", { cls: "mod-cta", type: "button", attr: { "aria-label": t("Scan") } });
    setIcon(scan.createSpan(), "scan-barcode");
    scan.createSpan({ text: t("Scan") });
    scan.addEventListener("click", () => plugin.openScanner({ add: (code) => this.addCode(code) }));
    this.hits = el.createDiv("raf-order-hits");
    this.input.addEventListener("input", () => this.search());
    this.input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      const code = toCode(this.input.value);
      if (code) {
        const r = this.addCode(code);
        if (r.ok) this.input.value = "";
        else new Notice(`${r.title}: ${r.said}`);
        this.search();
      } else this.hits.querySelector("button")?.click();
    });

    this.list = el.createDiv("raf-order-lines");
    this.sums = el.createDiv("raf-order-sums");
    this.drawPayment(el.createDiv("raf-order-pay"));
    const customer = new Setting(el).setName(t("Customer")).addText((field) => {
      this.customer = field.inputEl;
      field.setPlaceholder(t("Optional")).setValue(this.draft.customer).onChange((v) => {
        this.draft.customer = v;
        this.keep();
      });
    });
    customer.settingEl.addClass("raf-order-customer");

    const foot = el.createDiv("raf-purchase-foot");
    if (before) {
      const cancel = foot.createEl("button", { type: "button", text: before.cancelled ? t("Bring it back") : t("Cancel this order") });
      let sure = false;
      cancel.addEventListener("click", () => {
        if (!before.cancelled && !sure) {
          sure = true;
          cancel.setText(t("Cancel it, and put everything back in stock"));
          cancel.addClass("mod-warning");
          return;
        }
        void this.finish({ ...before, cancelled: !before.cancelled });
      });
    } else {
      const clear = foot.createEl("button", { type: "button", text: t("Start over") });
      clear.addEventListener("click", () => {
        this.draft = blank();
        this.keep();
        this.drawAll();
      });
    }
    this.go = foot.createEl("button", { cls: "mod-cta", type: "button" });
    this.go.addEventListener("click", () => void this.save());
    this.drawLines();
    if (!Platform.isMobile && !before) this.input.focus();
  }

  // What is sold

  private search(): void {
    const { hits, input } = this;
    hits.empty();
    const query = input.value.trim();
    if (!query) return;
    const found = find((this.docs ??= this.library.entries().map(toDoc)), query);
    for (const { doc } of found.slice(0, MOST)) {
      const file = this.app.vault.getFileByPath(doc.entry.path);
      if (!file) continue;
      const item = itemOf(this.library, file);
      const b = hits.createEl("button", { cls: "raf-search-hit", type: "button" });
      draw(b.createDiv("raf-item"), { ...item, stock: undefined, tag: undefined, read: 0 });
      const text = b.createDiv("raf-search-text");
      text.createDiv({ cls: "raf-search-title", text: item.title });
      text.createDiv({ cls: "raf-search-meta", text: [item.by, item.tag, t`${item.stock ?? 0} in stock`].filter(Boolean).join(" · ") });
      b.addEventListener("click", () => {
        this.add(file);
        input.value = "";
        this.search();
        this.drawLines();
        if (!Platform.isMobile) input.focus();
      });
    }
    if (!found.length) hits.createEl("p", { cls: "raf-empty", text: t`Nothing like that in ${this.library.name}.` });
    else if (found.length > MOST) hits.createEl("p", { cls: "raf-empty", text: t`And ${found.length - MOST} more. Type more to find the right one.` });
  }

  private add(file: TFile): DraftLine | null {
    const props = this.library.props(file);
    const item = bookId(props);
    if (!props || !item || !toKind(props.type)) return null;
    let line = this.draft.lines.find((l) => l.item === item);
    if (line) line.quantity++;
    else {
      const { sell, buy, vat } = this.library.goodsOf(props);
      line = { item, title: this.library.title(file), quantity: 1, text: sell === undefined ? "" : this.typed(sell), ...(buy !== undefined ? { buy } : {}), ...(vat ? { vat } : {}) };
      this.draft.lines.push(line);
    }
    this.keep();
    return line;
  }

  private addCode(code: string): { title: string; said: string; ok: boolean } {
    const file = this.library.byCode(code);
    const line = file && this.add(file);
    if (!line) return { title: code, said: t`Not in ${this.library.name}`, ok: false };
    this.drawLines();
    const left = this.left(line);
    return { title: line.title, said: [line.quantity > 1 ? t`${line.quantity} in this order` : t("In this order"), line.text ? this.show(line.text) : t("no price yet"), left < 0 ? t("more than there are") : ""].filter(Boolean).join(" · "), ok: true };
  }
  private show(typed: string): string {
    const price = parseMoney(typed)?.price;
    return price === undefined ? typed : this.money(price);
  }

  /** How many stay in stock after this. What an order that is changed had already doesn't count twice. */
  private left(line: DraftLine): number {
    const file = this.library.books().get(line.item) ?? this.library.byCode(line.item);
    const props = file && this.library.props(file);
    if (!props) return Infinity;
    const had = this.before && !this.before.cancelled ? this.before.lines.filter((l) => l.item === line.item).reduce((n, l) => n + l.quantity, 0) : 0;
    return this.library.goodsOf(props).stock + had - line.quantity;
  }

  private drawLines(): void {
    const { list, draft } = this;
    list.empty();
    if (!draft.lines.length) list.createEl("p", { cls: "raf-empty", text: t("Scan or find what you sell.") });
    for (const line of draft.lines) {
      const row = list.createDiv("raf-order-line");
      const name = row.createDiv("raf-order-name");
      name.createDiv({ cls: "raf-search-title", text: line.title });
      const left = name.createDiv("raf-search-meta");
      const steps = row.createDiv("raf-order-steps");
      const step = (icon: string, label: string, by: number) => {
        const b = steps.createEl("button", { cls: "clickable-icon", type: "button", attr: { "aria-label": label } });
        setIcon(b, icon);
        b.addEventListener("click", () => set(line.quantity + by));
        return b;
      };
      const less = step("minus", t`One ${line.title} less`, -1);
      const box = steps.createEl("input", { type: "number", attr: { min: "0", "aria-label": t`How many of ${line.title}` } });
      box.inputMode = "numeric";
      box.addEventListener("change", () => set(Math.round(Number(box.value)) || 0));
      step("plus", t`One more ${line.title}`, 1);
      const price = row.createEl("input", { type: "text", cls: "raf-order-price", placeholder: t("Price"), value: line.text, attr: { "aria-label": t`Price of one ${line.title}` } });
      price.inputMode = "decimal";
      const sum = row.createDiv("raf-order-sum");
      const fill = () => {
        box.value = String(line.quantity);
        less.setAttribute("aria-label", line.quantity > 1 ? t`One ${line.title} less` : t`Take ${line.title} out`);
        setIcon(less, line.quantity > 1 ? "minus" : "trash-2");
        const n = this.left(line);
        left.setText(n === Infinity ? t("Not in the inventory any more") : n < 0 ? t`${line.quantity + n} in stock, so ${-n} too many` : t`${n} left after this`);
        left.toggleClass("is-wrong", n < 0);
        const one = parseMoney(line.text)?.price;
        sum.setText(one === undefined ? "–" : this.money(cents(one * line.quantity)));
        this.count();
      };
      const set = (n: number) => {
        line.quantity = Math.min(1e6, n);
        if (n < 1) draft.lines.remove(line);
        this.keep();
        if (n < 1) this.drawLines();
        else fill();
      };
      price.addEventListener("input", () => {
        line.text = price.value;
        this.keep();
        fill();
      });
      fill();
    }
    this.count();
  }

  // The money

  private get lines(): Line[] {
    return this.draft.lines.map(({ text, ...l }) => ({ ...l, price: parseMoney(text)?.price ?? 0 }));
  }
  private given(): Partial<Record<Method, number>> {
    return Object.fromEntries(METHODS.flatMap((m) => (parseMoney(this.draft.given[m])?.price ? [[m, parseMoney(this.draft.given[m])?.price]] : [])));
  }

  private drawPayment(el: HTMLElement): void {
    const { draft } = this;
    this.pay.clear();
    el.createDiv({ cls: "raf-order-head", text: t("Paid with") });
    const grid = el.createDiv("raf-order-methods");
    for (const m of METHODS) {
      const cell = grid.createDiv("raf-order-method");
      const all = cell.createEl("button", { text: t(METHOD[m]), type: "button", attr: { "aria-label": t`Pay the rest: ${t(METHOD[m])}` } });
      const input = cell.createEl("input", { type: "text", placeholder: "0", value: draft.given[m] ?? "", attr: { "aria-label": t`Paid: ${t(METHOD[m])}` } });
      input.inputMode = "decimal";
      this.pay.set(m, input);
      const set = (text: string) => {
        draft.given[m] = text;
        this.keep();
        this.count();
      };
      input.addEventListener("input", () => set(input.value));
      all.addEventListener("click", () => {
        const others = this.given();
        delete others[m];
        const rest = sumsOf({ lines: this.lines, included: this.included, payments: others }).due;
        input.value = rest ? this.typed(rest) : "";
        set(input.value);
      });
    }
    el.createDiv({ cls: "raf-hub-hint", text: t("Tap a name to put the rest there. For a split payment, type the first part and then tap the other one.") });
    this.due = el.createDiv("raf-order-due");
  }

  /** Everything that follows from the lines and the payment. */
  private count(): void {
    const { sums, due, go, draft, before } = this;
    if (!go) return;
    const given = this.given();
    const s = sumsOf({ lines: this.lines, included: this.included, payments: given });
    sums.empty();
    const row = (name: string, n: number, cls = "") => {
      const r = sums.createDiv(cls);
      r.createSpan({ text: name });
      r.createSpan({ text: this.money(n) });
    };
    if (s.vat && !this.included) row(t("Before VAT"), s.net);
    if (s.vat && !this.included) row(t("VAT"), s.vat);
    row(t("Total"), s.total, "is-total");
    if (s.vat && this.included) row(t("VAT in it"), s.vat);

    let text = "";
    let wrong = false;
    try {
      const { change } = settle(s.total, given);
      if (change) text = t`Give back ${this.money(change)}`;
      else if (s.due && s.paid) text = t`${this.money(s.due)} still to pay`;
    } catch (e) {
      [text, wrong] = [(e as Error).message, true];
    }
    due.setText(text);
    due.toggleClass("is-wrong", wrong);
    go.disabled = !draft.lines.length || wrong;
    go.setText(before ? t("Save") : !draft.lines.length || !s.due ? t("Sell") : s.paid ? t("Sell, rest unpaid") : t("Sell, not paid yet"));
  }

  private async save(): Promise<void> {
    const { draft, before, library } = this;
    const open = draft.lines.find((l) => !parseMoney(l.text));
    if (open) return void new Notice(open.text.trim() ? t`The price of ${open.title} isn't a number.` : t`Give ${open.title} a price first. It can be 0.`);
    for (const m of METHODS) if (draft.given[m]?.trim() && !parseMoney(draft.given[m])) return void new Notice(t`What was paid with ${small(t(METHOD[m]))} isn't a number.`);
    const { lines } = this;
    const now = new Date();
    const { total } = sumsOf({ lines, included: this.included, payments: {} });
    let paid: Pick<Order, "payments" | "change">;
    try {
      paid = settle(total, this.given());
    } catch (e) {
      return void new Notice((e as Error).message);
    }
    const { change: _, customer: _c, ...rest } = before ?? { id: crypto.randomUUID(), at: now.getTime(), date: clock(now), currency: library.currency, included: library.vatIncluded, seller: this.plugin.deviceName };
    await this.finish({ ...rest, lines, ...paid, ...(draft.customer.trim() ? { customer: draft.customer.trim() } : {}) } as Order);
  }

  private async finish(order: Order): Promise<void> {
    this.go.disabled = true;
    try {
      const file = await this.library.saveOrder(order, this.file ?? undefined);
      if (this.before) return this.close();
      this.draft = blank();
      this.keep();
      this.drawAll();
      // Ready for the next customer.
      const { said } = this;
      setIcon(said.createSpan(), "check");
      const { total } = sumsOf(order);
      said.createSpan({ text: [t`Sold for ${this.money(total)}`, order.change ? t`give back ${this.money(order.change)}` : "", stateOf(order) === "unpaid" ? t("not fully paid yet") : ""].filter(Boolean).join(" · ") });
      said.createEl("button", { text: t("Show"), type: "button" }).addEventListener("click", () => {
        this.close();
        void this.plugin.openBook(file);
      });
      this.contentEl.scrollTop = 0;
    } catch (e) {
      new Notice(t`Couldn't save it: ${(e as Error).message}`);
      this.go.disabled = false;
    }
  }
}
