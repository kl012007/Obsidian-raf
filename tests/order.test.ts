import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeUse, followUse, newLibrary, readLibraries, readOffers, withUse } from "../src/libraries";
import { bookId, fitBase, stockBase } from "../src/library";
import * as lookup from "../src/lookup";
import { clock, inPeriod, numberOf, Order, orderProps, parseRate, readOrder, reportOf, settle, soldIn, stateOf, sumsOf } from "../src/order";
import { ordersFile } from "../src/order-file";
import { splitNote } from "../src/template";
import { Device, Link, wait } from "./device";

const X = "9789750719387";
const order = (more: Partial<Order> = {}): Order => ({
  id: "0f8fad5b-d9cb-469f-a165-70867728950e", at: 1_790_000_000_000, date: "2026-12-26T14:05", included: true, currency: "TRY",
  lines: [{ item: X, title: "Dune", quantity: 2, price: 250 }], payments: { cash: 200, card: 300 }, ...more,
});

describe("what an order adds up to", () => {
  it("knows how a payment was split", () => {
    expect(sumsOf(order())).toEqual({ net: 500, vat: 0, total: 500, count: 2, paid: 500, due: 0 });
    expect(stateOf(order())).toBe("paid");
    expect(stateOf(order({ payments: { cash: 200 } }))).toBe("unpaid");
    expect(sumsOf(order({ payments: { cash: 200 } })).due).toBe(300);
    expect(stateOf(order({ cancelled: true }))).toBe("cancelled");
  });
  it("finds the VAT in prices, or puts it on top, for each rate", () => {
    const lines = [{ item: "a", title: "A", quantity: 1, price: 120, vat: 20, buy: 50 }, { item: "b", title: "B", quantity: 3, price: 11, vat: 10, buy: 5 }, { item: "c", title: "C", quantity: 1, price: 7, buy: 7 }];
    expect(sumsOf({ lines, included: true, payments: {} })).toMatchObject({ total: 160, vat: 23, net: 137, profit: 65 });
    expect(sumsOf({ lines, included: false, payments: {} })).toMatchObject({ net: 160, vat: 27.3, total: 187.3 });
    expect(sumsOf({ lines: [...lines, { item: "d", title: "D", quantity: 1, price: 1 }], included: true, payments: {} }).profit).toBeUndefined();
    expect(sumsOf({ lines: [{ item: "a", title: "A", quantity: 3, price: 0.1 }], included: true, payments: { cash: 0.3 } })).toMatchObject({ total: 0.3, due: 0 });
  });
  it("gives back cash, and nothing else", () => {
    expect(settle(500, { cash: 200, card: 300 })).toEqual({ payments: { cash: 200, card: 300 } });
    expect(settle(500, { cash: 250, card: 300 })).toEqual({ payments: { cash: 200, card: 300 }, change: 50 });
    expect(settle(300, { cash: 50, card: 300 })).toEqual({ payments: { card: 300 }, change: 50 });
    expect(settle(500, { cash: 100 })).toEqual({ payments: { cash: 100 } });
    expect(() => settle(500, { card: 501 })).toThrow(/Only cash/);
  });
  it("reads a percentage", () => {
    expect([parseRate("20"), parseRate("%20"), parseRate("8,5 %"), parseRate(""), parseRate("abc"), parseRate(120), parseRate(0)]).toEqual([20, 20, 8.5, undefined, undefined, undefined, 0]);
  });
  it("adds up a day, for each currency", () => {
    const [euro, gone] = [order({ currency: "EUR", payments: { transfer: 500 } }), order({ cancelled: true })];
    const [first, second] = reportOf([order({ lines: [{ item: X, title: "Dune", quantity: 1, price: 250, buy: 100 }], payments: { cash: 100 } }), order(), euro, gone]);
    expect(first).toMatchObject({ currency: "TRY", orders: 2, count: 3, total: 750, cash: 300, card: 300, due: 150, profit: 150, unknown: 1 });
    expect(second).toMatchObject({ currency: "EUR", orders: 1, transfer: 500 });
    expect(soldIn([order(), euro, gone]).get(X)).toBe(4);
  });
  it("knows what was today", () => {
    const now = new Date(2026, 11, 26, 0, 5);
    expect(clock(now)).toBe("2026-12-26T00:05");
    expect([inPeriod("2026-12-26T00:01", "today", now), inPeriod("2026-12-25T23:59", "today", now), inPeriod("2026-12-20T10:00", "week", now), inPeriod("2026-12-19T10:00", "week", now), inPeriod("2026-11-30T10:00", "month", now), inPeriod("2020-01-01T10:00", "all", now)]).toEqual([true, false, true, false, false, true]);
  });
});

describe("the note of an order", () => {
  it("comes back as it was", () => {
    const o = order({ customer: "Ali", seller: "Phone", change: 50 });
    const props = orderProps(o);
    expect(props).toMatchObject({ type: "order", bookId: o.id, title: `Order ${numberOf(o)}`, items: ["2 × Dune"], total: 500, cash: 200, card: 300, status: "paid", currency: "TRY" });
    expect(numberOf(o)).toBe("261226-0F8F");
    expect(readOrder(props)).toEqual(o);
    expect(bookId(props)).toBe(o.id);
    const cheaper = orderProps(order({ payments: { card: 500 } }), { ...props, mine: "kept" });
    expect(cheaper).toMatchObject({ mine: "kept", card: 500 });
    expect("cash" in cheaper || "change" in cheaper || "customer" in cheaper).toBe(false);
  });
  it("doesn't trust what is in it", () => {
    expect(readOrder({ type: "order", bookId: "a", data: "{" })).toBeNull();
    expect(readOrder({ type: "order", bookId: "a", data: "null" })).toBeNull();
    expect(readOrder({ type: "book", data: JSON.stringify(order()) })).toBeNull();
    const odd = { ...order(), lines: [null, { item: X, title: 5, quantity: 1.5, price: 1 }, { item: X, title: "", quantity: 1, price: -1 }, { item: X, quantity: 1, price: 2 }], payments: { cash: "7", card: 2, gold: 9 } };
    expect(readOrder({ type: "order", bookId: "a", data: JSON.stringify(odd) })).toMatchObject({ id: "a", lines: [{ item: X, title: X, quantity: 1, price: 2 }], payments: { card: 2 } });
  });
  it("can be exported", () => {
    expect(ordersFile([order(), order({ cancelled: true })]).length).toBeGreaterThan(1000);
  });
});

describe("what a library is for", () => {
  const main = readLibraries({})[0];
  it("is kept, and checked", () => {
    const shop = withUse(newLibrary([main], "Shop"), { inventory: true, currency: "TRY", vat: 10 });
    expect(shop.templates.book).toBe("Item");
    expect(readLibraries({ libraries: [main, shop] })[1]).toEqual(shop);
    expect(readLibraries({ libraries: [{ ...main, inventory: "yes", currency: "lots", vat: 900, changed: 1e18 }] })[0]).toEqual(main);
    expect(readOffers([{ id: "a", name: "A", inventory: true, currency: "₺", vat: 20, vatOnTop: true, changed: 5 }])).toEqual([{ id: "a", name: "A", sync: true, inventory: true, currency: "TRY", vat: 20, vatOnTop: true, changed: 5 }]);
  });
  it("can change and change back", () => {
    const own = { ...main, templates: { ...main.templates, book: "Mine" } };
    const shop = changeUse(own, { inventory: true });
    expect(shop.templates).toMatchObject({ book: "Mine", movie: "Item" });
    const back = changeUse(shop, {});
    expect(back.templates).toEqual(own.templates);
    expect(back.changed).toBeGreaterThan(shop.changed!);
    expect(changeUse(main, {})).toBe(main);
  });
  it("follows the device where it was changed last", () => {
    const shop = changeUse(main, { inventory: true, currency: "EUR" });
    const offer = { id: "main", name: "x", sync: true, inventory: true, currency: "EUR", changed: shop.changed };
    expect(followUse(main, offer)).toEqual({ ...shop });
    expect(followUse(shop, { id: "main", name: "x", sync: true })).toBeNull();
    expect(followUse({ ...main, sync: false }, offer)).toBeNull();
    expect(followUse(main, { ...offer, sync: false })).toBeNull();
  });
});

let link: Link;
let a: Device;
let b: Device;
const add = async (d: Device, title = "Dune", isbn = X) => (await d.library.add({ source: "", title, isbn, authors: ["Frank Herbert"] })).file!;
const props = (d: Device, path: string) => splitNote(d.text(path)!).props;
beforeEach(() => {
  vi.useFakeTimers();
  link = new Link();
  vi.spyOn(lookup, "lookupCode").mockImplementation(async (code) => ({ book: { source: "", isbn: code, title: `Book ${code}` }, from: {}, report: [] }));
});
afterEach(() => {
  for (const d of [a, b]) {
    d?.syncs.forEach((s) => s.detach());
    d?.libraries.forEach((l) => l.stop());
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("an inventory", () => {
  beforeEach(async () => {
    a = new Device(link, 0);
    b = new Device(link, 1);
    await a.use({ inventory: true, currency: "TRY", vat: 10 });
  });

  it("has no status, progress or rating, but a stock", async () => {
    const file = await add(a);
    await wait();
    const p = props(a, file.path);
    for (const k of ["status", "progress", "rating", "started", "finished"]) expect(p).not.toHaveProperty(k);
    expect(p).toMatchObject({ received: 1, stock: 1 });
    expect(a.text(file.path)).not.toContain("Review");
  });
  it("counts every scan", async () => {
    await a.library.addCode(X);
    await wait();
    expect(await a.library.addCode(X)).toMatchObject({ state: "exists", copies: 2 });
    expect((await a.library.addCode(X)).copies).toBe(3);
  });
  it("takes what is sold out of the stock, and puts a cancelled order back", async () => {
    const file = await add(a);
    await wait();
    await a.library.saveGoods(file, { stock: 5, sell: 250, buy: 100 });
    await wait();
    const note = await a.library.saveOrder(order());
    expect(note.path).toBe("Library/Orders/Order 261226-0F8F.md");
    expect(a.library.goodsOf(props(a, file.path))).toMatchObject({ received: 5, stock: 3, sell: 250, buy: 100, vat: 10 });
    await wait();
    expect(props(a, file.path).stock).toBe(3);
    await a.library.saveOrder(order({ cancelled: true }), note);
    await wait();
    expect(props(a, file.path).stock).toBe(5);
    expect(props(a, note.path).status).toBe("cancelled");
    // Counting by hand after a sale.
    await a.library.saveOrder(order(), note);
    await wait();
    await a.library.saveGoods(file, { stock: 10 });
    await wait();
    expect(props(a, file.path)).toMatchObject({ stock: 10, received: 12 });
    // Orders are no books.
    expect(a.library.entries().length).toBe(1);
  });
  it("still knows what was sold after the ISBN was corrected", async () => {
    const file = await add(a);
    await wait();
    await a.library.saveOrder(order());
    await wait();
    await a.library.edit(file, { ...a.library.read(file), isbn: "9780306406157" });
    await wait();
    expect(props(a, file.path)).toMatchObject({ isbn: "9780306406157", soldAs: [X], stock: -1 });
  });
  it("can turn back into a library without losing anything", async () => {
    const file = await add(a);
    await a.library.setStatus(file, "reading");
    await a.library.saveGoods(file, { stock: 4 });
    await a.library.saveOrder(order());
    await wait();
    expect(props(a, file.path)).toMatchObject({ stock: 2, status: "reading" });
    await a.use({});
    await wait();
    expect(props(a, file.path)).toMatchObject({ status: "reading", received: 4 });
    expect(props(a, file.path)).not.toHaveProperty("stock");
    await a.use({ inventory: true });
    await wait();
    expect(props(a, file.path).stock).toBe(2);
  });
  it("leaves no stock behind on something that was never counted", async () => {
    await a.use({});
    await a.write("Library/Books/Dune.md", `---\ntype: "book"\ntitle: "Dune"\nisbn: "${X}"\ncopies: 2\nprice: 10\ncurrency: "EUR"\n---\ntext`);
    await wait();
    const before = props(a, "Library/Books/Dune.md");
    await a.use({ inventory: true, currency: "TRY" });
    await wait();
    expect(props(a, "Library/Books/Dune.md")).toEqual({ ...before, stock: 2 });
    expect(a.library.goodsOf(before).buy).toBeUndefined();
    await a.use({ currency: "EUR" });
    await wait();
    expect(props(a, "Library/Books/Dune.md")).toEqual(before);
  });
  it("keeps the numbers of a list that had a stock before", async () => {
    await a.use({});
    await a.write("Library/Books/Dune.md", `---\ntype: "book"\ntitle: "Dune"\nisbn: "${X}"\nstock: 7\n---\ntext`);
    await wait();
    await a.use({ inventory: true });
    await wait();
    expect(props(a, "Library/Books/Dune.md")).toMatchObject({ stock: 7, received: 7 });
  });
});

describe("two devices that sell", () => {
  beforeEach(async () => {
    a = new Device(link, 0);
    b = new Device(link, 1);
    await add(a);
    await a.use({ inventory: true, currency: "TRY", vat: 10 });
    await a.library.saveGoods(a.library.books().get(X)!, { stock: 10, sell: 250 });
    link.set(true);
    await wait();
  });
  const dune = (d: Device) => d.library.books().get(X)!;

  it("share what the library is for, whoever changes it", async () => {
    expect(b.settings.libraries[0]).toMatchObject({ inventory: true, currency: "TRY", vat: 10 });
    expect(props(b, dune(b).path)).toMatchObject({ stock: 10, sellPrice: 250 });
    await b.use({ inventory: true, currency: "EUR" });
    await wait();
    expect(a.settings.libraries[0].currency).toBe("EUR");
    expect(a.settings.libraries[0].vat).toBeUndefined();
  });
  it("sees an order from the other one, and counts it once", async () => {
    await b.library.saveOrder(order({ seller: "Phone" }));
    await wait();
    expect(a.library.orders().map((o) => o.order)).toEqual([order({ seller: "Phone" })]);
    expect([props(a, dune(a).path).stock, props(b, dune(b).path).stock]).toEqual([8, 8]);
    expect(a.notes()).toEqual(b.notes());
  });
  it("adds up what both sold while they were apart", async () => {
    link.set(false);
    await a.library.saveOrder(order({ id: "aaaaaaaa-0000-4000-8000-000000000000" }));
    await b.library.saveOrder(order({ id: "bbbbbbbb-0000-4000-8000-000000000000", lines: [{ item: X, title: "Dune", quantity: 3, price: 240 }], payments: {} }));
    await wait();
    expect([props(a, dune(a).path).stock, props(b, dune(b).path).stock]).toEqual([8, 7]);
    link.set(true);
    await wait(60_000);
    expect([props(a, dune(a).path).stock, props(b, dune(b).path).stock]).toEqual([5, 5]);
    expect(a.library.orders().length).toBe(2);
    // Nothing goes back and forth.
    const n = link.sent.length;
    await wait(60_000);
    expect(link.sent.length).toBe(n);
  });
  it("agrees on an order that was changed on both", async () => {
    const mine = await a.library.saveOrder(order());
    await wait();
    link.set(false);
    await a.library.saveOrder(order({ payments: { card: 500 } }), mine);
    await wait(5000);
    const theirs = b.library.orders()[0];
    await b.library.saveOrder(order({ payments: { cash: 100 }, cancelled: true }), theirs.file);
    await wait();
    link.set(true);
    await wait(60_000);
    const now = [a, b].map((d) => props(d, d.library.orders()[0].file.path));
    expect(now[0]).toEqual(now[1]);
    expect(now[0]).toMatchObject({ status: "cancelled", cash: 100 });
    expect(now[0]).not.toHaveProperty("card");
  });
  it("doesn't send orders to a version that can't read them", async () => {
    link.set(false);
    link.lose = (m) => m.t === "hello";
    link.set(true);
    const from = b.sync.me;
    link.inject(1, { t: "hello", v: 1, from, auto: true, re: false, kinds: ["book", "movie", "music"] });
    await wait();
    link.sent = [];
    await a.library.saveOrder(order());
    await wait();
    link.inject(1, { t: "index", books: {}, dead: {}, tags: {}, back: {}, reply: true });
    await wait();
    const sent = JSON.stringify(link.sent.filter((s) => s.from === 0).map((s) => s.m));
    expect(sent).not.toContain(order().id);
    expect(sent).toContain(X);
  });
  it("asks another device to take orders", async () => {
    a.sync.askForOrders(a.library);
    await wait();
    expect(b.takeOrders).toHaveBeenCalledWith(expect.objectContaining({ id: "main", inventory: true }), expect.any(String));
  });
});

describe("the shelf of an inventory", () => {
  it("has a table for the stock, and nothing about reading", async () => {
    a = new Device(null, 0);
    await a.library.setUp();
    const normal = a.text("Library/Library.base")!;
    const stock = fitBase(normal, "Library", true);
    expect(stock).toBe(stockBase("Library"));
    expect(stock).toContain("note.stock");
    expect(stock).not.toContain("status");
    expect(fitBase(stock, "Library", false)).toBe(normal);
  });
  it("keeps what the user changed", () => {
    const own = "filters: x\nviews:\n  - type: table\n    name: Mine\n";
    const wide = fitBase(own, "Library", true);
    expect(wide.startsWith(own)).toBe(true);
    expect(wide).toContain("name: Stock");
    expect(fitBase(wide, "Library", true)).toBe(wide);
    expect(fitBase(wide, "Library", false)).toBe(own);
  });
});
