import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { build, columnsOf, defaultPlan, type Entry } from "../src/export";
import { find, toDoc } from "../src/find";
import { openFile, toItems } from "../src/import";
import { borrowers, isLate, loanText, readLoan, withLoans, writeLoan } from "../src/lending";
import { untracked } from "../src/order";
import { splitNote } from "../src/template";
import { speak } from "../src/words";
import { Device, Link, wait } from "./device";

const e = (title: string, props: Record<string, unknown> = {}): Entry => ({ path: `Library/${title}.md`, name: title, kind: "book", props: { type: "book", title, ...props }, text: "" });
afterEach(() => speak(""));

describe("a loan", () => {
  it("is read from what stands in the note", () => {
    expect(readLoan({})).toBeNull();
    expect(readLoan({ lentTo: " " })).toBeNull();
    expect(readLoan({ lentTo: "[[People/Ayşe|Ayşe K.]]", lentOn: "2026-05-03T10:00", dueBack: "soon" })).toEqual({ to: "Ayşe K.", on: "2026-05-03" });
    expect(readLoan({ lentTo: ["Ali", "[[Veli]]"] })).toEqual({ to: "Ali, Veli" });
  });
  it("is written, and leaves nothing behind when it is over", () => {
    const p: Record<string, unknown> = { title: "X" };
    writeLoan(p, { to: "Ali", on: "2026-05-03" });
    expect(p).toEqual({ title: "X", lentTo: "Ali", lentOn: "2026-05-03" });
    writeLoan(p, null);
    expect(p).toEqual({ title: "X" });
    // A link stays a link if only the date changes.
    const linked: Record<string, unknown> = { lentTo: "[[Ali]]" };
    writeLoan(linked, { to: "Ali", due: "2026-06-01" });
    expect(linked).toEqual({ lentTo: "[[Ali]]", dueBack: "2026-06-01" });
  });
  it("is late after the day it was due", () => {
    expect([isLate({ to: "A" }), isLate({ to: "A", due: "2026-06-01" }, "2026-06-01"), isLate({ to: "A", due: "2026-06-01" }, "2026-06-02")]).toEqual([false, false, true]);
  });
  it("is said in both languages", () => {
    expect(loanText({ to: "Ali", on: "2026-05-03", due: "2026-06-01" })).toBe("Lent to Ali since May 3, 2026 · back by Jun 1, 2026");
    speak("tr");
    expect(loanText({ to: "Ali", on: "2026-05-03", due: "2026-06-01" })).toBe("Ödünç alan: Ali, 3 May 2026 · geri gelecek: 1 Haz 2026");
  });
  it("can be searched, exported and imported", () => {
    const all = [e("A", { lentTo: "Ayşe", lentOn: "2026-05-03", dueBack: "2026-06-01" }), e("B", { lentTo: "Ali" }), e("C", { lentTo: "ayse" }), e("Ayşe")];
    const titles = (q: string) => find(all.map(toDoc), q).map((m) => m.doc.entry.name).sort();
    expect([titles("lent:ayse"), titles("odunc:ali"), titles("ayse")]).toEqual([["A", "C"], ["B"], ["A", "Ayşe", "C"]]);
    expect(borrowers(all)).toEqual(["Ali", "Ayşe"]);
    for (const language of ["en", "tr"] as const) {
      speak(language);
      const { data, extension } = build({ ...defaultPlan(), format: "csv", columns: columnsOf(all) }, all, "x");
      const opened = openFile(`x.${extension}`, data, []);
      expect(opened.sheets.flatMap((s) => toItems(s, opened.from, opened.pictures).items)[0].props).toMatchObject({ lentTo: "Ayşe", lentOn: "2026-05-03", dueBack: "2026-06-01" });
    }
    expect(untracked(all[0].props)).toEqual({ type: "book", title: "A" });
  });
});

describe("the library", () => {
  let a: Device;
  let b: Device;
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    for (const d of [a, b]) d?.syncs.forEach((s) => s.detach());
    vi.useRealTimers();
  });
  const props = (d: Device) => splitNote(d.text(d.notes()[0])!).props;

  it("gets a table of what is lent out, once, and keeps the rest", async () => {
    a = new Device(null, 0);
    await a.library.setUp();
    const { file } = await a.library.add({ source: "", title: "Dune", authors: ["Frank Herbert"] });
    await wait(100);
    const before = a.text("Library/Library.base")!;
    await a.library.lend(file!, { to: "Ali" });
    const after = a.text("Library/Library.base")!;
    expect(after).toContain('name: Lent out\n    filters:\n      and:\n        - "!note.lentTo.isEmpty()"');
    expect(after).toContain("    displayName: Read\n  note.lentTo:\n    displayName: Lent to\n");
    expect(after.startsWith(before.slice(0, before.indexOf("views:")).trimEnd())).toBe(true);
    for (const line of before.split("\n")) expect(after).toContain(line);
    await a.library.lend(file!, { to: "Veli" });
    expect(a.text("Library/Library.base")).toBe(after);
    expect(withLoans("something else")).toBe("something else");
    expect(withLoans("views:\n  - type: table\n    name: Mine\n")).toContain("name: Mine\n  - type: table\n    name: Lent out");
  });
  it("tells the other device, also when it is back", async () => {
    const link = new Link();
    [a, b] = [new Device(link, 0), new Device(link, 1)];
    const { file } = await a.library.add({ source: "", title: "Dune", authors: ["Frank Herbert"] });
    link.set(true);
    await wait();
    await a.library.lend(file!, { to: "Ali", on: "2026-05-03" });
    await wait();
    expect(props(b)).toMatchObject({ lentTo: "Ali", lentOn: "2026-05-03" });
    await b.library.lend(b.vault.getFileByPath(b.notes()[0])!, null);
    await wait();
    expect(Object.keys(props(a)).filter((k) => /lent|due/i.test(k))).toEqual([]);
    expect(a.notes()).toEqual(b.notes());
  });
});
