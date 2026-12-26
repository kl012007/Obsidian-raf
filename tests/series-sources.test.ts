import { afterEach, expect, it, vi } from "vitest";
import * as http from "../src/http";
import { PROVIDERS } from "../src/providers";

const provider = (id: string) => PROVIDERS.find((p) => p.id === id)!;
const answer = (...all: unknown[]) => {
  const urls: string[] = [];
  const spy = vi.spyOn(http, "getJson").mockImplementation((async (p: { url: string }) => (urls.push(p.url), all.shift())) as typeof http.getJson);
  return { urls, spy };
};
afterEach(() => void vi.restoreAllMocks());

it("AniList", async () => {
  const media = { id: 1, type: "MANGA", siteUrl: "https://anilist.co/manga/1", title: { romaji: "Shingeki", english: null, native: "進撃" }, volumes: 34, chapters: 141, staff: { edges: [{ role: "Story & Art", node: { name: { full: "Hajime Isayama" } } }, { role: "Translator (English)", node: { name: { full: "X" } } }] } };
  const post = vi.spyOn(http, "postJson").mockResolvedValue({ data: { Page: { media: [media] } } });
  expect(await provider("anilist").byText!("a", "", "manga")).toMatchObject([{ kind: "manga", whole: true, title: "Shingeki", originalTitle: "進撃", authors: ["Hajime Isayama"], volumes: 34, chapters: 141 }]);
  expect(await provider("anilist").byUrl!("https://www.dr.com.tr/x", "")).toBeNull();
  expect(post).toHaveBeenCalledTimes(1);
  post.mockResolvedValue({ data: null, errors: [{ message: "Busy" }] });
  await expect(provider("anilist").byText!("a", "", "manga")).rejects.toThrow("Busy");
});

it("TVmaze counts the episodes of each season, without specials", async () => {
  const show = (list: [number, number | null][]) => ({ name: "S", url: "https://www.tvmaze.com/shows/9/s", _embedded: { episodes: list.map(([season, number]) => ({ season, number })), crew: [{ type: "Creator", person: { name: "C" } }, { type: "Producer", person: { name: "P" } }] } });
  answer(show([[1, 1], [1, 2], [1, null], [2, 1]]), show([[2011, 1], [2012, 1]]), show([]));
  const get = () => provider("tvmaze").byUrl!("https://www.tvmaze.com/shows/9/s", "");
  expect(await get()).toMatchObject({ kind: "series", authors: ["C"], seasons: 2, episodes: 3, episodesPerSeason: [2, 1] });
  const yearly = await get();
  expect([yearly?.seasons, yearly?.episodesPerSeason]).toEqual([undefined, undefined]);
  expect((await get())?.episodes).toBeUndefined();
});

it("Grand Comics Database puts the series itself first", async () => {
  const s = (name: string, n: number, id: number) => ({ name, api_url: `https://www.comics.org/api/series/${id}/?format=json`, active_issues: Array(n).fill(""), year_began: 1970, language: "it" });
  answer({ results: [s("Belzagor", 900, 1), s("Zagor", 3, 2), s("Zagor - Extra", 80, 3), s("The Zagor", 300, 4)] });
  const all = await provider("gcd").byText!("zagor", "", "comic");
  expect(all.map((b) => [b.title, b.issues])).toEqual([["The Zagor", 300], ["Zagor", 3], ["Zagor - Extra", 80], ["Belzagor", 900]]);
  expect(all[0].url).toBe("https://www.comics.org/series/4/");
});

it("Comic Vine", async () => {
  const { urls } = answer({ status_code: 1, results: [{ name: "Saga", start_year: "2012", publisher: { name: "Image" }, count_of_issues: 72, site_detail_url: "https://comicvine.gamespot.com/saga/4050-46568/" }] }, { status_code: 100, results: [] }, { status_code: 1, results: { name: "Saga", people: [{ name: "Few", count: "2" }, { name: "Most", count: "70" }] } });
  expect(await provider("comicvine").byText!("saga", "k y", "comic")).toMatchObject([{ kind: "comic", title: "Saga", publisher: "Image", year: 2012, issues: 72 }]);
  expect(urls[0]).toMatch(/query=saga&format=json&api_key=k%20y$/);
  await expect(provider("comicvine").byText!("saga", "k", "comic")).rejects.toThrow("The key isn't right");
  expect((await provider("comicvine").byUrl!("https://comicvine.gamespot.com/saga/4050-46568/", "k"))?.authors).toEqual(["Most", "Few"]);
});

it("TMDB finds series, without counting specials as a season", async () => {
  const { urls } = answer({ results: [{ id: 5, name: "Dark" }] }, { id: 5, name: "Dark", created_by: [{ name: "B" }], networks: [{ name: "Netflix" }], seasons: [{ season_number: 0, episode_count: 4 }, { season_number: 1, episode_count: 10 }, { season_number: 2, episode_count: 8 }] });
  const [hit] = await provider("tmdb").byText!("dark", "k", "series");
  expect(await provider("tmdb").details!(hit, "k")).toMatchObject({ kind: "series", authors: ["B"], publisher: "Netflix", seasons: 2, episodes: 18, episodesPerSeason: [10, 8] });
  expect(urls[0]).toContain("search/tv");
  expect(urls[1]).toContain("tv/5");
});
