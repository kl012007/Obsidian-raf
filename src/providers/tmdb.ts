import { getLanguage } from "obsidian";
import { BookData, compact, languageName, names, yearOf } from "../book";
import { getJson } from "../http";
import type { Provider } from "./types";

interface Movie {
  id: number;
  title?: string;
  original_title?: string;
  overview?: string;
  release_date?: string;
  poster_path?: string | null;
  runtime?: number | null;
  original_language?: string;
  genres?: { name?: string }[];
  production_companies?: { name?: string }[];
  credits?: { cast?: { name?: string }[]; crew?: { name?: string; job?: string }[] };
}

/** TMDB hands out a short key and a long token. Either works. */
function get<T>(path: string, key: string, params: Record<string, string> = {}): Promise<T> {
  const query = new URLSearchParams({ language: getLanguage() === "tr" ? "tr-TR" : "en-US", ...params });
  const long = key.length > 40;
  if (!long) query.set("api_key", key);
  return getJson<T>({ url: `https://api.themoviedb.org/3/${path}?${query}`, headers: long ? { Authorization: `Bearer ${key}` } : {} });
}

export const tmdb: Provider = {
  id: "tmdb",
  name: "TMDB",
  kinds: ["movie"],
  about: "The best source for films: posters, cast, directors and descriptions, in English and Turkish.",
  key: { required: true, help: "Free account. Copy either the API key or the read access token.", url: "https://www.themoviedb.org/settings/api" },
  byText: async (query, key) => ((await get<{ results?: Movie[] }>("search/movie", key, { query })).results ?? []).slice(0, 10).map(toBook),
  async details(book, key) {
    const id = book.url?.match(/\/movie\/(\d+)$/)?.[1];
    return id ? toBook(await get<Movie>(`movie/${id}`, key, { append_to_response: "credits" })) : null;
  },
};

function toBook(m: Movie): BookData {
  return compact({
    source: tmdb.name,
    kind: "movie",
    title: m.title,
    originalTitle: m.original_title === m.title ? undefined : m.original_title,
    authors: names(m.credits?.crew?.filter((c) => c.job === "Director").map((c) => c.name)),
    cast: names(m.credits?.cast?.slice(0, 8).map((c) => c.name)),
    publisher: m.production_companies?.[0]?.name,
    year: yearOf(m.release_date),
    minutes: m.runtime || undefined,
    language: languageName(m.original_language),
    genres: names(m.genres?.map((g) => g.name)),
    description: m.overview,
    cover: m.poster_path ? `https://image.tmdb.org/t/p/w500${m.poster_path}` : undefined,
    url: `https://www.themoviedb.org/movie/${m.id}`,
  });
}
