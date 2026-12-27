import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Engine } from "obsidian-lan-link/src/sync/engine";
import { baseOf, stampOf } from "../src/sync-core";
import { sumOf } from "../src/sync-store";
import { splitNote } from "../src/template";
import { Device, Link, wait } from "./device";

const ISBN = "9789750719387";
const OTHER = "9780306406157";
const PATH = "Library/Books/T.md";
const note = (props: object = {}, body = "text") =>
  `---\n${Object.entries({ type: "book", title: "T", isbn: ISBN, ...props }).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`).join("")}---\n${body}`;
const props = (d: Device, path = PATH) => splitNote(d.text(path) ?? "").props;

let link: Link;
let a: Device;
let b: Device;

/** Two devices, connected to each other. */
async function pair(first: object = {}, second: object = {}): Promise<void> {
  link = new Link();
  [a, b] = [new Device(link, 0, first), new Device(link, 1, second)];
  link.set(true);
  await wait(500);
}
/** Disconnects for as long as `offline` takes, then lets them sync. */
async function reconnect(offline: () => unknown = () => {}): Promise<void> {
  link.set(false);
  await wait(3000);
  await offline();
  await wait(3000);
  link.set(true);
  await wait();
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  a?.sync.detach();
  b?.sync.detach();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("connecting", () => {
  it("works when the other device starts later", async () => {
    link = new Link();
    link.set(true);
    a = new Device(link, 0);
    await wait(500);
    b = new Device(link, 1);
    await wait(500);
    expect([a.sync.ready.length, b.sync.ready.length]).toEqual([1, 1]);
    await a.write(PATH, note());
    await wait();
    expect(b.notes()).toEqual([PATH]);
  });

  it("works again after Raf restarts on one device, for example for an update", async () => {
    await pair();
    b.start();
    await wait(500);
    expect([a.sync.ready.length, b.sync.ready.length]).toEqual([1, 1]);
  });

  // One device that syncs by itself is enough for both.
  it.each([[true, true], [true, false], [false, true], [false, false]])("follows the automatic sync settings (%s, %s)", async (x, y) => {
    await pair({ autoSync: x }, { autoSync: y });
    await a.write(PATH, note());
    await b.write("Library/Books/U.md", note({ title: "U", isbn: "9780306406157" }));
    await wait();
    expect([a.notes().length, b.notes().length]).toEqual(x || y ? [2, 2] : [1, 1]);
    await reconnect();
    expect([a.notes().length, b.notes().length]).toEqual(x || y ? [2, 2] : [1, 1]);
    a.sync.syncNow();
    await wait();
    expect([a.notes().length, b.notes().length]).toEqual([2, 2]);
  });
});

describe("two devices", () => {
  interface Setup { lose: number; remove?: boolean; undo?: boolean; flap?: boolean; restart?: boolean; move?: boolean; isbn?: boolean }

  /** Random edits, syncs, lost messages, restarts and dropped connections, then a quiet time. */
  async function run(seed: number, o: Setup) {
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    await pair();
    if (o.isbn) {
      await a.write(PATH, note({ isbn: undefined, bookId: "u1" }));
      await wait();
    }
    link.lose = () => rnd() < o.lose;
    const now = (d: Device) => d.text(d.notes()[0]);
    const words: string[] = [];
    const before: string[] = [];
    for (let step = 0; step < 9; step++) {
      const d = rnd() < 0.5 ? a : b;
      const text = now(d);
      const dice = rnd();
      if (dice < 0.5) {
        const old = splitNote(text ?? note({}, ""));
        const path = d.notes()[0] ?? PATH;
        const kept = (props: object) => ({ isbn: undefined, ...props }); // only the step for it adds an ISBN
        if (text) before.push(text);
        if (o.undo && before.length && rnd() < 0.3) await d.write(path, before[Math.floor(rnd() * before.length)]);
        else if (rnd() < 0.6) {
          words.push(`w${step}`);
          await d.write(path, note(kept(old.props), rnd() < 0.5 ? `w${step}\n${old.body}` : `${old.body.trim()}\nw${step}`));
        } else await d.write(path, note({ ...kept(old.props), [`p${step % 3}`]: step }, old.body));
      } else if (dice < 0.62 && o.remove && text) await d.remove(d.notes()[0]);
      else if (dice < 0.66 && o.isbn && text) await d.write(d.notes()[0], note(splitNote(text).props, splitNote(text).body));
      else if (dice < 0.68 && o.move && text) d.vault.rename(d.vault.getFileByPath(d.notes()[0])!, `Archive/${step}.md`);
      else if (dice < 0.72 && o.restart) d.start();
      else if (dice < 0.8 && o.flap) link.set(!link.connected);
      else if (dice < 0.9 && link.connected) d.sync.syncNow();
      await wait([3, 15, 60, 3000, 16_000][Math.floor(rnd() * 5)]);
    }
    link.lose = () => false;
    await reconnect();
    await reconnect();
    const [x, y] = [now(a), now(b)];
    a.sync.detach();
    b.sync.detach();
    return { x, y, words };
  }

  it.each([
    { lose: 0 },
    { lose: 0.15, flap: true, restart: true },
    { lose: 0.15, flap: true, remove: true, undo: true },
    { lose: 0.15, flap: true, isbn: true },
    { lose: 0.15, flap: true, restart: true, move: true },
  ])("agree in the end: %o", async (o) => {
    for (let n = 1; n <= 150; n++) {
      const { x, y, words } = await run(n * 7919, o);
      if (!o.move) expect(!!x, `seed ${n}`).toBe(!!y);
      if (!x || !y) continue;
      expect(stampOf(splitNote(x)), `seed ${n}`).toEqual(stampOf(splitNote(y)));
      if (!o.remove && !o.undo && !o.move) expect(x.split("\n"), `seed ${n}`).toEqual(expect.arrayContaining(words));
    }
  });

  it("keep both people's edits from while they were apart", async () => {
    await pair();
    await a.write(PATH, note({ rating: 1, status: "to read" }, "## Review\n\n## Notes"));
    await wait();
    await reconnect(async () => {
      await a.write(PATH, note({ rating: 5, status: "to read" }, "## Review\nLoved it\n\n## Notes"));
      await wait(10);
      await b.write(PATH, note({ rating: 1, status: "reading" }, "## Review\n\n## Notes\nLent to Ali"));
    });
    for (const d of [a, b]) {
      expect(props(d)).toMatchObject({ rating: 5, status: "reading" });
      expect(d.text(PATH)).toMatch(/Loved it[^]*Lent to Ali/);
    }
  });

  it("don't lose what is typed while a synced version is being saved", async () => {
    await pair();
    await a.write(PATH, note({}, "one"));
    await wait();
    const { process } = b.vault;
    b.vault.process = async (f, change) => {
      b.vault.process = process;
      await process(f, (s) => `${s}\ntyped now`);
      return process(f, change);
    };
    await a.write(PATH, note({}, "one\ntwo"));
    await wait();
    expect(b.text(PATH)).toContain("typed now");
  });

  it("don't make a second note when a book gets its ISBN later", async () => {
    await pair();
    await a.write(PATH, note({ isbn: undefined, bookId: "u1" }));
    await wait();
    await a.write(PATH, note({ bookId: "u1" }));
    await wait();
    await reconnect();
    expect([a.notes(), b.notes()]).toEqual([[PATH], [PATH]]);
  });

  it("settle when an ISBN is added and taken away again", async () => {
    await pair();
    await a.write(PATH, note({ isbn: undefined, bookId: "u1" }));
    await wait();
    await a.write(PATH, note({ bookId: "u1" }));
    await wait();
    const before = link.sent.length;
    await a.write(PATH, note({ isbn: undefined, bookId: "u1" }));
    await wait();
    expect(link.sent.length - before).toBeLessThan(20);
    expect(props(b).isbn).toBeUndefined();
  });

  it("still have one note after both changed its ISBN", async () => {
    await pair();
    await a.write(PATH, note({ bookId: "u1" }));
    await wait();
    await reconnect(async () => {
      await a.write(PATH, note({ bookId: "u1", isbn: OTHER }, "text\nfrom a"));
      await wait(10);
      await b.write(PATH, note({ bookId: "u1", isbn: "9780441172719" }, "text\nfrom b"));
    });
    for (const d of [a, b]) {
      expect(d.notes()).toHaveLength(1);
      expect(props(d, d.notes()[0]).isbn).toBe("9780441172719");
      expect(d.text(d.notes()[0])).toMatch(/from b[^]*from a|from a[^]*from b/);
    }
  });

  it("don't make a second note when a note made by hand gets another title twice", async () => {
    // Without a code or an id of its own, it is known by its title.
    await pair();
    for (const title of ["Sefiler", "Sefiller", "Sefiller 1"]) {
      await a.write(PATH, note({ isbn: undefined, title }));
      await wait();
    }
    await reconnect();
    expect(b.notes()).toHaveLength(1);
    expect(props(b, b.notes()[0]).title).toBe("Sefiller 1");
  });

  it("don't mix two books after one got another's ISBN by mistake", async () => {
    await pair();
    await a.write(PATH, note({ isbn: ISBN }));
    await wait();
    await a.write(PATH, note({ title: "Right", isbn: OTHER }, "about the right one"));
    await wait();
    // Another device, which really has the book with the first ISBN.
    b.sync.detach();
    b = new Device(link, 1);
    await b.write("Library/Books/Real.md", note({ title: "Real" }, "about the real one"));
    await reconnect();
    await reconnect();
    expect(b.text("Library/Books/Real.md")).not.toContain("about the right one");
    for (const d of [a, b]) expect(d.notes().map((p) => props(d, p).isbn).sort()).toEqual([OTHER, ISBN].sort());
  });

  it("don't make a second note when one note's properties are broken for a while", async () => {
    await pair();
    await a.write(PATH, note());
    await wait();
    await b.write(PATH, `---\ntype: book\ntitle: Foo: bar: baz\nisbn: "${ISBN}"\n---\nmy review`);
    await reconnect();
    expect(b.text(PATH)).toContain("my review");
    expect(b.notes()).toEqual([PATH]);
  });
});

describe("deleting", () => {
  const share = async (first: object = {}, second: object = {}) => {
    await pair(first, second);
    await a.write(PATH, note());
    await wait();
  };

  it("reaches the other device", async () => {
    await share();
    await a.remove(PATH);
    await reconnect();
    expect([a.notes(), b.notes()]).toEqual([[], []]);
  });

  it("stays here if the other device doesn't follow, until the book changes there", async () => {
    await share({}, { syncDeletions: false });
    await a.remove(PATH);
    await reconnect();
    expect([a.notes(), b.notes()]).toEqual([[], [PATH]]);
    await b.write(PATH, note({ rating: 5 }));
    await wait();
    expect(props(a)).toMatchObject({ rating: 5 });
  });

  it("can be undone from the trash on the device that followed", async () => {
    await share();
    const text = b.text(PATH)!;
    await a.remove(PATH);
    await reconnect();
    await reconnect(() => b.write(PATH, text));
    await reconnect();
    expect([a.notes(), b.notes()]).toEqual([[PATH], [PATH]]);
  });

  it("counts right after the book arrived", async () => {
    await share();
    await a.write(PATH, note({ rating: 3 }));
    await wait(2600); // it is there, but b hasn't looked at it again yet
    expect(props(b)).toMatchObject({ rating: 3 });
    await b.remove(PATH);
    await reconnect();
    expect([a.notes(), b.notes()]).toEqual([[], []]);
  });

  it("counts when the book got its ISBN just before", async () => {
    await pair();
    await a.write(PATH, note({ isbn: undefined, bookId: "u1" }));
    await wait();
    await reconnect(async () => {
      await a.write(PATH, note({ bookId: "u1" }));
      await wait();
      await a.remove(PATH);
    });
    expect([a.notes(), b.notes()]).toEqual([[], []]);
  });

  it("doesn't happen to a note that was moved out of the library, which can also come back", async () => {
    await share();
    a.vault.rename(a.vault.getFileByPath(PATH)!, "Archive/T.md");
    await b.write(PATH, note({ rating: 4 }));
    await reconnect();
    expect([a.notes(), b.notes()]).toEqual([[], [PATH]]);
    a.vault.rename(a.vault.getFileByPath("Archive/T.md")!, PATH);
    await reconnect();
    expect(props(a)).toMatchObject({ rating: 4 });
  });

  it("counts while LAN Link is turned off", async () => {
    await share();
    await reconnect(async () => {
      a.lanLink(false);
      await wait(100);
      await a.remove(PATH);
      a.lanLink(true);
    });
    expect([a.notes(), b.notes()]).toEqual([[], []]);
  });
});

describe("covers", () => {
  const image = (size: number) => {
    const data = new Uint8Array(size);
    data.set([0xff, 0xd8]);
    return data.buffer;
  };
  const withCover = async (name: string) => {
    a.vault.folders.add("Library/Covers");
    await a.vault.create(`Library/Covers/${name}`, image(300_000));
    await a.write(PATH, note({ cover: `[[Library/Covers/${name}]]` }));
    await wait();
    await reconnect();
  };

  it("travel along, to whatever folder the other device uses", async () => {
    await pair({}, { folder: "Kitaplar" });
    await withCover("c.jpg");
    expect(props(b, "Kitaplar/Books/T.md").cover).toBe("[[Kitaplar/Covers/c.jpg]]");
    expect((b.vault.files.get("Kitaplar/Covers/c.jpg")?.data as ArrayBuffer).byteLength).toBe(300_000);
    expect(props(a).cover).toBe("[[Library/Covers/c.jpg]]");
  });

  it("with a long name don't disappear from the note", async () => {
    // A book without an ISBN names its cover after its title.
    await pair();
    const name = `${"k".repeat(190)}.jpg`;
    await withCover(name);
    expect(props(a).cover).toBe(`[[Library/Covers/${name}]]`);
  });
});

describe("scanning for the other device", () => {
  it("answers with what happened there", async () => {
    await pair();
    vi.spyOn(b.library, "addCode").mockResolvedValue({ state: "added", title: "X" });
    a.sync.sendScansTo(a.sync.ready[0]);
    const answer = a.sync.scan(ISBN);
    await wait(100);
    expect(await answer).toMatchObject({ state: "added", title: "X" });
  });

  it("sends a scan again after a lost connection, and gives up when no answer comes at all", async () => {
    await pair();
    const add = vi.spyOn(b.library, "addCode").mockResolvedValue({ state: "added", title: "X" });
    a.sync.sendScansTo(a.sync.ready[0]);
    link.lose = (m) => m.kind === ":scan";
    const lost = a.sync.scan(ISBN);
    await wait(500);
    link.lose = () => false;
    link.set(false);
    await wait(500);
    link.set(true);
    await wait(500);
    expect(await lost).toMatchObject({ state: "added" });
    expect(add).toHaveBeenCalledTimes(1);
    link.lose = () => true;
    const never = a.sync.scan(ISBN);
    await wait(121_000);
    expect(await never).toMatchObject({ state: "failed" });
  });
});

describe("a hostile device", () => {
  const book = (key: string, x: object = {}): [string, any] => [key, { id: ISBN, name: "n", props: { type: "book", isbn: ISBN, title: "x" }, body: "b", mtime: 1, ...x }];
  /** Another device with the engine of LAN Link, but with a plugin that says whatever it likes. */
  const evil = (device: string, all: [string, any][]) => {
    const got: string[] = [];
    const end = link.end(1);
    const engine = new Engine<any>({
      partners: "all",
      store: {
        read: async () => new Map(all.map(([k, u]) => [k, { sum: u?.props ? sumOf(stampOf(u)) : "x", at: 9e15 }])),
        get: (k) => all.find(([x]) => x === k)?.[1],
        check: (_, u) => u,
        sum: (_, u) => (u?.props ? sumOf(stampOf(u)) : "x"),
        write: async (changes) => void got.push(...changes.map((c) => c.key)),
      },
    }, { send: (m) => end.send(m), load: async () => ({ device, partners: {}, gone: {}, out: {} }), save() {} });
    end.onMessage((m) => engine.receive(m, { id: "x", name: "X" }));
    engine.setPeers([{ id: "x", name: "X" }]);
    return { engine, got };
  };

  it.each(["0", "zzzz"])("can't write outside the library, or anything but books and images (%s)", async (device) => {
    link = new Link();
    a = new Device(link, 0);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    link.set(true);
    const { engine, got } = evil(device, [
      book(ISBN, { name: "../../.obsidian/plugins/x" }), book("9780306406157"), book("t:note|", { id: "t:note|", props: { type: "note" } }), book("__proto__", { id: "__proto__" }), book("constructor", { id: "constructor" }), ["nothing", null], ["text", "x"],
    ]);
    await wait();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, ...Array(2000).fill(0)]).toString("base64");
    for (const [kind, data] of [
      ["cover?", { name: "../../secret.jpg" }], ["cover", { name: "../../x.png", d: png }], ["cover", { name: "a.md", d: png }], ["cover", { name: "a.png", d: "PGh0bWw+" }], ["cover", null], ["scan", { code: "1", k: "k" }], ["scan", null],
      ["scanned", { k: "constructor", state: "added" }], ["labels", { of: "x", labels: 5 }], ["labels", 1], ["libraries", { list: 5 }], ["open-order", { lib: "constructor" }], ["book", {}], ["", []],
    ] as [string, unknown][]) {
      void engine.tell("x", kind, data);
      await wait(50);
    }
    for (const m of [null, 5, "x", [], {}, { v: 1, type: "hello" }, { v: 1, type: "part" }, { v: 1, type: "part", id: "a", kind: "index", part: 1, parts: 1, data: "null" }, { t: "book", r: null }]) {
      link.inject(1, m);
      await wait(20);
    }
    await wait();
    const paths = [...a.vault.files.keys()].filter((p) => !/^Library\/(Templates\/|Library\.base$)/.test(p));
    expect(paths).toEqual(["Library/Books/obsidian plugins x.md"]);
    expect(errors).not.toHaveBeenCalled();
    // It still works after all that.
    await a.write("Library/Books/U.md", note({ title: "U", isbn: "9780441172719" }));
    await wait();
    expect(got).toContain("9780441172719");
    engine.close();
  });

  it("can't change every object by calling itself __proto__", async () => {
    link = new Link();
    a = new Device(link, 0);
    link.set(true);
    link.inject(1, { v: 1, type: "hello", device: "__proto__", format: 1, sync: true });
    await wait(200);
    expect("list" in {} || "name" in {}).toBe(false);
    expect(a.sync.ready).toEqual([]);
  });
});

describe("what Raf 2.0.0 knew, when it still synced by itself", () => {
  it("goes on", async () => {
    const [x, y] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
    const base = (text: string) => baseOf(splitNote(text));
    const [deleted, both, printed] = [note({ title: "Gone", isbn: OTHER }), note({ rating: 1, status: "to read" }), note({ title: "P", isbn: "9780441172719", bookId: "u1" })];
    const bare = note({ title: "P", isbn: undefined, bookId: "u1" });
    const bases = { [OTHER]: base(deleted), [ISBN]: base(both) };
    link = new Link();
    a = new Device(link, 0, {}, { "raf-device": x, "raf-sync-base": { [y]: { ...bases, "9780441172719": base(bare) } }, "raf-deleted": { [OTHER]: { at: Date.now(), s: stampOf(splitNote(deleted)) } }, "raf-left": { u1: "9780441172719" } });
    b = new Device(link, 1, {}, { "raf-device": y, "raf-sync-base": { [x]: { ...bases, u1: base(bare) } } });
    await a.write(PATH, note({ rating: 5, status: "to read" }));
    await a.write("Library/Books/P.md", printed);
    await b.write(PATH, note({ rating: 1, status: "reading" }));
    await b.write("Library/Books/P.md", `${bare}\nfrom b`);
    await b.write("Library/Books/Gone.md", deleted);
    await wait();
    link.set(true);
    await wait();
    expect([a.sync.me, b.sync.me]).toEqual([x, y]);
    for (const d of [a, b]) {
      expect(d.notes()).toEqual(["Library/Books/P.md", PATH]);
      expect(props(d)).toMatchObject({ rating: 5, status: "reading" });
      expect(props(d, "Library/Books/P.md").isbn).toBe("9780441172719");
      expect(d.text("Library/Books/P.md")).toContain("from b");
    }
  });
});
