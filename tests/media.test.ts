import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clock, fits, inOrder, readMedia, toUrl, typeOf } from "../src/media";
import { Device, wait } from "./device";

describe("linked files", () => {
  it("knows books, sound and films by their ending", () => {
    expect(["a.EPUB", "b.pdf", "c.flac", "d.m4b", "e.mkv", "f.mp4", "g.exe", "h", "i.md"].map(typeOf)).toEqual(["read", "read", "audio", "audio", "video", "video", null, null, null]);
  });
  it.each([
    ["C:\\Films\\Dune #2 100%.mkv", "file:///C:/Films/Dune%20%232%20100%25.mkv", "C:/Films/Dune #2 100%.mkv"],
    ["/home/me/Müzik/Şarkı.flac", "file:///home/me/M%C3%BCzik/%C5%9Eark%C4%B1.flac", "/home/me/Müzik/Şarkı.flac"],
  ])("goes from %s to a link and back", (path, url, back) => {
    expect(toUrl(path)).toBe(url);
    expect(readMedia([url])[0]).toMatchObject({ outside: back, name: back.split("/").pop() });
  });
  it("reads links in the vault", () => {
    expect(readMedia("[[Library/Files/Dune/Dune.epub|Dune]]")).toEqual([{ raw: "[[Library/Files/Dune/Dune.epub|Dune]]", name: "Dune.epub", type: "read", inside: "Library/Files/Dune/Dune.epub" }]);
    expect(readMedia(["[[a.mp3]]", "[[a.mp3]]", 5, null, "a.mp3"])).toHaveLength(1);
  });
  it("opens nothing on another computer and no programs", () => {
    const bad = ["file://server/x.mp4", "file:////server/x.mp4", "file:///%5C%5Cserver/x.mp4", "file:///%2Fserver/x.mp4", "file:///C:/a.exe", "file:///C:/a.exe:b.mp4", "file:///a/../b.mp4", "file:///a/..%5Cb.mp4", "file:///a%00.mp4", "file:///%zz.mp4", "https://x.org/a.mp4", "[[a.exe]]", "\\\\server\\x.mp4"];
    expect(readMedia(bad)).toEqual([]);
    expect(["\\\\server\\x.mp4", "//server/x.mp4", "a.mp4", "C:a.mp4"].map(toUrl)).toEqual([null, null, null, null]);
  });
  it("finds the file that belongs to a title", () => {
    const by = ["Frank Herbert"];
    expect(fits("Books/Frank Herbert - Dune.epub", "Dune", by)).toBe(1);
    expect(fits("Music/dune.mp3", "Dune", by)).toBeGreaterThan(0);
    expect(fits("Music/Dune.mp3", "Dune", by)).toBeLessThan(1);
    expect(fits("x/9780441172719.epub", "Dune", by, "9780441172719")).toBe(1);
    expect(fits("Books/Emma.epub", "Dune", by)).toBe(0);
    expect(["10 b.mp3", "2 a.mp3", "1 c.mp3"].sort(inOrder)).toEqual(["1 c.mp3", "2 a.mp3", "10 b.mp3"]);
    expect([42, 723, 3723].map(clock)).toEqual(["0:42", "12:03", "1:02:03"]);
  });
});

describe("links in notes", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  it("adds and removes them, and nothing else", async () => {
    const d = new Device(null, 0);
    const file = await d.write("Library/Books/Dune.md", '---\ntype: "book"\ntitle: "Dune"\n---\nMy text').then(() => d.vault.getFileByPath("Library/Books/Dune.md")!);
    await wait();
    await d.library.link(file, ["[[a.epub]]", "file:///b.mp3"]);
    await d.library.link(file, ["[[a.epub]]", "[[c.pdf]]"]);
    await wait();
    expect(d.library.props(file)?.files).toEqual(["[[a.epub]]", "file:///b.mp3", "[[c.pdf]]"]);
    await d.library.unlink(file, "file:///b.mp3");
    await d.library.unlink(file, "[[a.epub]]");
    await wait();
    expect(d.library.props(file)?.files).toEqual(["[[c.pdf]]"]);
    await d.library.unlink(file, "[[c.pdf]]");
    await wait();
    expect(d.library.props(file)).not.toHaveProperty("files");
    expect(d.text("Library/Books/Dune.md")).toContain("My text");
  });
  it("copies into its own folder and never over another file", async () => {
    const d = new Device(null, 0);
    await d.write("Library/Books/Dune.md", '---\ntype: "book"\ntitle: "Dune"\n---\n');
    await wait();
    const file = d.vault.getFileByPath("Library/Books/Dune.md")!;
    expect(await d.library.placeFor(file, "a:b.epub", 3)).toMatchObject({ make: true });
    const { path } = await d.library.placeFor(file, "a.epub", 3);
    expect(path).toBe("Library/Files/Dune/a.epub");
    await d.vault.createBinary(path, new ArrayBuffer(3));
    expect(await d.library.placeFor(file, "a.epub", 3)).toEqual({ path, make: false });
    expect(await d.library.placeFor(file, "a.epub", 9)).toEqual({ path: "Library/Files/Dune/a 2.epub", make: true });
  });
});
