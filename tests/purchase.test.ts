import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { differences, suggestTags } from "../src/copy-tags";
import { find, toDoc } from "../src/find";
import { columnsOf } from "../src/export";
import { openFile, toItems } from "../src/import";
import { money, parseMoney, readPurchase, removeCopy, slotsOf, totals, writePurchases } from "../src/purchase";
import { Device, Link, wait } from "./device";
import { splitNote } from "../src/template";

const PATH = "Library/Books/Dune.md";
const NOTE = '---\ntype: "book"\ntitle: "Dune"\nisbn: "9780441172719"\n---\nMine';
const JPG = new Uint8Array(2000).fill(1);
JPG.set([0xff, 0xd8, 0xff]);

describe("prices", () => {
  it.each([
    ["12,50", 12.5], ["12.50", 12.5], ["1.250,50 TL", 1250.5, "TRY"], ["$1,250.99", 1250.99, "USD"], ["1.250", 1250], ["1,250", 1250], ["0.125", 0.13], ["1.250.000", 1250000], ["₺ 80", 80, "TRY"], ["15 EUR", 15, "EUR"], ["1 250,5 €", 1250.5, "EUR"], ["0", 0], ["12.", 12],
  ])("reads %s", (text, price, currency?: string) => expect(parseMoney(text)).toEqual({ price, ...(currency ? { currency } : {}) }));
  it("reads nothing else", () => {
    for (const x of ["free", "", null, undefined, "-5", -5, NaN, "12 apples", {}, true]) expect(parseMoney(x), String(x)).toBeNull();
    expect(money(12, "???", "en")).toBe("12 ???");
    expect(money(12.5, "EUR", "en")).toBe("€12.50");
  });
});

describe("copies", () => {
  const both = () => ({ title: "T", copies: 3, price: 10, currency: "TRY", bought: "2024-05-01", "price 2": 20, "currency 2": "TRY", "bill 2": "[[Library/Bills/b.jpg]]", "price 3": 5, "currency 3": "EUR" });
  it("each have their own", () => {
    expect(readPurchase(both(), 2)).toEqual({ price: 20, currency: "TRY", bill: "[[Library/Bills/b.jpg]]" });
    expect([...totals(both())]).toEqual([["TRY", 30], ["EUR", 5]]);
    expect(slotsOf({ "price 2": 5 })).toBe(2);
  });
  it("move up when one is taken out", () => {
    const p = both();
    expect(removeCopy(p, 1)).toBe(2);
    expect(p).toEqual({ title: "T", copies: 2, price: 20, currency: "TRY", bill: "[[Library/Bills/b.jpg]]", "price 2": 5, "currency 2": "EUR" });
    expect(removeCopy(p, 2)).toBe(1);
    expect(p).toEqual({ title: "T", price: 20, currency: "TRY", bill: "[[Library/Bills/b.jpg]]" });
    expect(removeCopy(p, 1)).toBe(1);
    expect(p.price).toBe(20);
  });
  it("are written without leftovers", () => {
    const p: Record<string, unknown> = both();
    writePurchases(p, [{ bought: "2024-01-01", currency: "EUR" }]);
    expect(p).toEqual({ title: "T", bought: "2024-01-01" });
  });
  it("have columns next to each other", () => {
    expect(columnsOf([{ path: "", name: "T", kind: "book", props: { ...both(), zebra: 1 } }]).filter((c) => /price|currency|bought|bill|copies|zebra/.test(c))).toEqual(
      ["copies", "price", "currency", "bought", "price 2", "currency 2", "bill 2", "price 3", "currency 3", "zebra"]);
  });
  it("come from a list", () => {
    const { sheets } = openFile("a.csv", new TextEncoder().encode("Title,Purchase Price,Date Purchased,Price 2\nDune,\"12,50 TL\",03.05.2024,8\n"));
    expect(toItems(sheets[0], null).items[0].props).toMatchObject({ price: 12.5, currency: "TRY", bought: "2024-05-03", "price 2": 8 });
  });
});

describe("tags of a copy", () => {
  it("are read from lists and text, and move with their copy", () => {
    expect(readPurchase({ "difference 2": ["Signed", "signed", " ", 1] }, 2)).toEqual({ difference: ["Signed", "1"] });
    expect(readPurchase({ difference: "Signed, Gift" }, 1)).toEqual({ difference: ["Signed", "Gift"] });
    const p: Record<string, unknown> = { copies: 2, difference: ["Signed"], "difference 2": ["Gift"] };
    expect(differences(p)).toEqual(["Copy 1: Signed", "Copy 2: Gift"]);
    removeCopy(p, 1);
    expect(p).toEqual({ difference: ["Gift"] });
    expect(differences(p)).toEqual(["Gift"]);
    writePurchases(p, [{ difference: [] }]);
    expect(p).toEqual({});
  });
  it("suggest what was used before", () => {
    const e = (props: object) => ({ path: "", name: "T", kind: "book" as const, props: { title: "T", ...props } });
    expect(suggestTags([e({ difference: ["Çok eski"] }), e({ "difference 2": ["gift", "Çok eski"] })], "book").slice(0, 4)).toEqual(["Çok eski", "gift", "Signed", "First edition"]);
  });
  it("are found, and survive export and import", () => {
    const entry = { path: "", name: "T", kind: "book" as const, props: { title: "Dune", copies: 2, difference: ["Signed"], "difference 2": ["First edition"] } };
    const found = (q: string) => find([toDoc(entry)], q).length;
    expect([found("tag:signed"), found("etiket:first"), found("dune signed"), found("tag:gift")]).toEqual([1, 1, 1, 0]);
    expect(columnsOf([entry]).filter((c) => c.startsWith("diff"))).toEqual(["difference", "difference 2"]);
    const { sheets } = openFile("a.csv", new TextEncoder().encode('Title,Copies,Tags of copy 1,Difference 2\nDune,2,"Signed, Gift","First edition"\n'));
    const { props } = toItems(sheets[0], null).items[0];
    expect([readPurchase(props, 1).difference, readPurchase(props, 2).difference]).toEqual([["Signed", "Gift"], ["First edition"]]);
  });
});

describe("bills", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const run = async <T>(work: Promise<T>): Promise<T> => {
    await wait();
    return work;
  };
  it("reach the other device, with all that was noted", async () => {
    const link = new Link();
    const [a, b] = [new Device(link, 0, { folder: "Library" }), new Device(link, 1, { folder: "Kitaplar" })];
    await a.write(PATH, NOTE);
    link.set(true);
    await wait();
    const file = a.vault.getFileByPath(PATH)!;
    await run(a.library.savePurchases(file, [{ price: 10, currency: "TRY" }, { price: 20, currency: "TRY", bought: "2024-05-03", photo: JPG.slice().buffer }]));
    await wait();
    const there = splitNote(b.text("Kitaplar/Books/Dune.md")!).props;
    expect(there).toMatchObject({ copies: 2, price: 10, "price 2": 20, "bought 2": "2024-05-03" });
    expect(there["bill 2"]).toMatch(/^\[\[Kitaplar\/Bills\/Dune [\da-f]{8}\.jpg\]\]$/);
    const bill = b.library.billFile(there["bill 2"] as string, b.vault.getFileByPath("Kitaplar/Books/Dune.md")!);
    expect(new Uint8Array(await b.vault.readBinary(bill!))).toEqual(JPG);
    expect([...b.vault.files.keys()].some((p) => p.includes("Covers"))).toBe(false);
    for (const d of [a, b]) d.sync.detach();
  });
  it("come later if the device had an older version, which kept them as text", async () => {
    const link = new Link();
    const [a, b] = [new Device(link, 0), new Device(link, 1)];
    a.vault.folders.add("Library/Bills");
    await a.vault.now(() => a.vault.createBinary("Library/Bills/b.jpg", JPG.slice().buffer));
    await a.write(PATH, NOTE.replace("---\nMine", 'bill: "[[Library/Bills/b.jpg]]"\n---\nMine'));
    await b.write(PATH, NOTE.replace("---\nMine", 'bill: "raf-bill:b.jpg"\n---\nMine'));
    link.set(true);
    await wait();
    expect(splitNote(b.text(PATH)!).props.bill).toBe("[[Library/Bills/b.jpg]]");
    expect(b.vault.files.has("Library/Bills/b.jpg")).toBe(true);
    for (const d of [a, b]) d.sync.detach();
  });
  it("and prices from a scanner's label belong to the copy that was scanned", async () => {
    const d = new Device(null, 0);
    await d.write(PATH, NOTE.replace("---\nMine", "price: 5\n---\nMine"));
    await wait();
    const file = d.vault.getFileByPath(PATH)!;
    expect(await run(d.library.addCopy(file, 1, [{ name: "price", value: "9" }, { name: "shelf", value: "A" }]))).toBe(2);
    await wait();
    expect(d.library.props(file)).toMatchObject({ price: 5, "price 2": 9, copies: 2, shelf: "A" });
    expect(await run(d.library.addCopy(file, -1))).toBe(1);
    await wait();
    expect(d.library.props(file)).not.toHaveProperty("price 2");
    await run(d.library.addCopy(file, 1, [], ["Signed"]));
    await wait();
    expect(d.library.props(file)).toMatchObject({ copies: 2, "difference 2": ["Signed"] });
  });
});
