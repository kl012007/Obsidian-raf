import { getLanguage, ItemView, MarkdownRenderChild, Notice, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import type { Library } from "./library";
import type RafPlugin from "./main";
import { cents, inPeriod, METHOD, METHODS, numberOf, Order, Period, PERIODS, Report, reportOf, stateOf, sumsOf } from "./order";
import { orderHas, ordersFile } from "./order-file";
import { day, money } from "./purchase";
import { safeName } from "./sync-core";
import { today } from "./template";

export const ORDERS = "raf-orders";
const MOST = 200;

const when = (o: Order): string => `${day(o.date.slice(0, 10), getLanguage())}, ${o.date.slice(11)}`;
const paidWith = (o: Order): string => METHODS.filter((m) => o.payments[m]).map((m) => `${METHOD[m]} ${money(o.payments[m] as number, o.currency, getLanguage())}`).join(" + ");
const TAG = { paid: "", unpaid: "Not fully paid", cancelled: "Cancelled" } as const;

/** The block in the note of an order: what was sold, for how much and how it was paid. */
export class OrderCard extends MarkdownRenderChild {
  private drawn = "";
  constructor(el: HTMLElement, private file: TFile, private plugin: RafPlugin) {
    super(el);
  }

  onload(): void {
    this.registerEvent(this.plugin.app.metadataCache.on("changed", (f) => f === this.file && this.draw()));
    this.draw();
  }

  private draw(): void {
    const library = this.plugin.libraryOf(this.file);
    const order = library.orders().find((o) => o.file === this.file)?.order;
    const now = JSON.stringify(order ?? null);
    if (now === this.drawn) return;
    this.drawn = now;
    const el = this.containerEl;
    el.empty();
    if (!order) return void el.createDiv({ cls: "raf-card-facts", text: "This order can't be read. Its property “data” was changed." });
    const amount = (n: number) => money(n, order.currency, getLanguage());
    const s = sumsOf(order);
    const state = stateOf(order);
    const card = el.createDiv(`raf-card raf-receipt is-${state}`);
    const head = card.createDiv("raf-receipt-head");
    const name = head.createDiv();
    name.createDiv({ cls: "raf-card-title", text: `Order ${numberOf(order)}` });
    name.createDiv({ cls: "raf-card-facts", text: [when(order), order.customer, order.seller ? `sold on ${order.seller}` : ""].filter(Boolean).join(" · ") });
    if (TAG[state]) head.createSpan({ cls: "raf-tag is-double", text: TAG[state] });
    if (library.inventory) {
      const edit = head.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Change this order" } });
      setIcon(edit, "pencil");
      edit.addEventListener("click", () => this.plugin.openOrder(this.file));
    }
    const lines = card.createDiv("raf-receipt-lines");
    for (const l of order.lines) {
      const row = lines.createDiv();
      const title = row.createDiv();
      const item = library.books().get(l.item) ?? library.byCode(l.item);
      if (item) title.createEl("a", { text: l.title, href: item.path }).addEventListener("click", (e) => {
        e.preventDefault();
        void this.plugin.openBook(item);
      });
      else title.createSpan({ text: l.title });
      if (l.quantity > 1) title.createDiv({ cls: "raf-card-facts", text: `${l.quantity} × ${amount(l.price)}` });
      row.createDiv({ text: amount(cents(l.price * l.quantity)) });
    }
    const sums = card.createDiv("raf-order-sums");
    const row = (text: string, n: number, cls = "") => {
      const r = sums.createDiv(cls);
      r.createSpan({ text });
      r.createSpan({ text: amount(n) });
    };
    if (s.vat && !order.included) row("Before VAT", s.net);
    if (s.vat && !order.included) row("VAT", s.vat);
    row("Total", s.total, "is-total");
    if (s.vat && order.included) row("VAT in it", s.vat);
    for (const m of METHODS) if (order.payments[m]) row(METHOD[m], order.payments[m] as number);
    if (order.change) row("Given back", order.change);
    if (s.due) row("Still to pay", s.due, "is-wrong");
  }
}

/** Every order of an inventory, with what they add up to. Those taken on other devices appear by themselves. */
export class OrdersView extends ItemView {
  private period: Period = "today";
  private query = "";
  private queued = 0;
  private stats!: HTMLElement;
  private list!: HTMLElement;
  private top!: HTMLElement;
  private drawnTop = "";

  constructor(leaf: WorkspaceLeaf, private plugin: RafPlugin) {
    super(leaf);
  }
  getViewType(): string {
    return ORDERS;
  }
  getDisplayText(): string {
    return "Orders";
  }
  getIcon(): string {
    return "receipt";
  }

  private get library(): Library | undefined {
    const { library, inventories } = this.plugin;
    return library.inventory ? library : inventories[0];
  }

  async onOpen(): Promise<void> {
    const el = this.contentEl;
    el.empty();
    el.addClass("raf-hub", "raf-orders");
    this.top = el.createDiv();
    this.stats = el.createDiv("raf-orders-stats");
    this.list = el.createDiv("raf-orders-list");
    this.registerEvent(this.app.metadataCache.on("changed", () => this.later()));
    this.registerEvent(this.app.metadataCache.on("deleted", () => this.later()));
    this.registerEvent(this.plugin.sync.on("change", () => this.later()));
    // "Today" ends at midnight.
    this.registerInterval(window.setInterval(() => this.draw(), 60_000));
    this.draw();
  }
  async onClose(): Promise<void> {
    window.clearTimeout(this.queued);
  }

  private later(): void {
    window.clearTimeout(this.queued);
    this.queued = window.setTimeout(() => this.contentEl.isConnected && this.draw(), 150);
  }

  private chosen(library: Library): { file: TFile; order: Order }[] {
    return library.orders().filter(({ order }) => inPeriod(order.date, this.period) && orderHas(order, this.query));
  }

  private draw(): void {
    const { library, plugin } = this;
    const others = plugin.sync.ready.some((p) => p.id !== plugin.sync.me);
    // The search field keeps what is typed in it, unless something around it changed.
    const now = JSON.stringify([library?.id, this.period, others, plugin.inventories.map((l) => [l.id, l.name])]);
    if (now !== this.drawnTop) this.drawTop(library, others);
    this.drawnTop = now;
    this.stats.empty();
    this.list.empty();
    if (!library) return void this.list.createEl("p", { cls: "raf-empty", text: "No library is an inventory. Make one in Raf's settings." });
    const orders = this.chosen(library);
    this.drawStats(orders.map((o) => o.order), library);
    let last = "";
    for (const { file, order } of orders.slice(0, MOST)) {
      const date = order.date.slice(0, 10);
      if (date !== last) this.list.createDiv({ cls: "raf-orders-day", text: date === today() ? "Today" : day(date, getLanguage()) });
      last = date;
      this.row(file, order);
    }
    if (orders.length > MOST) this.list.createEl("p", { cls: "raf-empty", text: `And ${orders.length - MOST} older ones.` });
    if (!orders.length) this.list.createEl("p", { cls: "raf-empty", text: library.orders().length ? "No orders like that." : "No orders yet. Take the first one here, or on a phone that has this library." });
  }

  private drawTop(library: Library | undefined, others: boolean): void {
    const { top, plugin } = this;
    top.empty();
    if (!library) return;
    const head = top.createDiv("raf-hub-head");
    const pills = head.createDiv("raf-pills");
    if (plugin.inventories.length > 1) {
      const pick = head.createEl("select", { cls: "dropdown", attr: { "aria-label": "Inventory" } });
      for (const l of plugin.inventories) pick.createEl("option", { value: l.id, text: l.name });
      pick.value = library.id;
      pick.addEventListener("change", () => plugin.choose(pick.value));
      head.prepend(pick);
    }
    for (const [id, text] of Object.entries(PERIODS)) {
      const b = pills.createEl("button", { cls: "raf-pill", text, attr: { "aria-pressed": String(id === this.period) } });
      b.addEventListener("click", () => {
        this.period = id as Period;
        this.draw();
      });
    }
    const buttons = head.createDiv("raf-hub-buttons");
    const button = (text: string, run: () => void, cls = "") => buttons.createEl("button", { text, cls }).addEventListener("click", run);
    button("New order", () => plugin.openOrder(undefined, this.library), "mod-cta");
    if (others) button("Take orders on other devices", () => plugin.sync.askForOrders(this.library ?? library));
    button("Export", () => void this.export());
    const find = top.createEl("input", { type: "search", placeholder: "Title, customer, device or number…", value: this.query, attr: { "aria-label": "Find an order" } });
    find.addClass("raf-orders-find");
    find.addEventListener("input", () => {
      this.query = find.value;
      this.later();
    });
  }

  private drawStats(orders: Order[], library: Library): void {
    const reports = reportOf(orders);
    const language = getLanguage();
    const sum = (k: Exclude<keyof Report, "currency">) => reports.filter((r) => r[k] || reports.length === 1).map((r) => money(r[k], r.currency || undefined, language)).join(" + ") || money(0, library.currency, language);
    const count = (k: "orders" | "count") => String(reports.reduce((n, r) => n + r[k], 0));
    const some = (k: Exclude<keyof Report, "currency">) => reports.some((r) => r[k]);
    const stat = (value: string, text: string, cls = "") => {
      const box = this.stats.createDiv(`raf-stat ${cls}`);
      box.createDiv({ cls: "raf-stat-n", text: value });
      box.createDiv({ cls: "raf-stat-text", text });
    };
    stat(sum("total"), "sold", "is-main");
    stat(count("orders"), count("orders") === "1" ? "order" : "orders");
    stat(count("count"), count("count") === "1" ? "item" : "items");
    for (const m of METHODS) if (some(m) || m === "cash" || m === "card") stat(sum(m), METHOD[m].toLowerCase());
    if (some("due")) stat(sum("due"), "not paid yet", "is-wrong");
    if (some("vat")) stat(sum("vat"), "VAT");
    const unknown = reports.reduce((n, r) => n + r.unknown, 0);
    if (orders.length > unknown && some("profit")) stat(sum("profit"), unknown ? `profit, without ${unknown} order${unknown > 1 ? "s" : ""} with no buy price` : "profit after VAT");
  }

  private row(file: TFile, order: Order): void {
    const s = sumsOf(order);
    const state = stateOf(order);
    const row = this.list.createEl("button", { cls: `raf-orders-row is-${state}` });
    row.createDiv({ cls: "raf-orders-time", text: order.date.slice(11) });
    const text = row.createDiv("raf-search-text");
    text.createDiv({ cls: "raf-search-title", text: order.lines.map((l) => (l.quantity > 1 ? `${l.quantity} × ${l.title}` : l.title)).join(", ") });
    text.createDiv({ cls: "raf-search-meta", text: [paidWith(order), order.customer, order.seller, numberOf(order)].filter(Boolean).join(" · ") });
    if (TAG[state]) text.createDiv("raf-search-tags").createSpan({ cls: "raf-tag is-double", text: state === "unpaid" ? `${money(s.due, order.currency, getLanguage())} not paid yet` : TAG[state] });
    row.createDiv({ cls: "raf-orders-total", text: money(s.total, order.currency, getLanguage()) });
    row.addEventListener("click", () => void this.plugin.openBook(file, "tab"));
  }

  private async export(): Promise<void> {
    const { library } = this;
    if (!library) return;
    const orders = this.chosen(library).map((o) => o.order);
    if (!orders.length) return void new Notice("There are no orders to export.");
    const file = await library.saveExport(safeName(`${library.name} orders ${today()}`), "xlsx", ordersFile(orders));
    new Notice(`Saved ${orders.length} order${orders.length > 1 ? "s" : ""} in ${file.path}`);
  }
}
