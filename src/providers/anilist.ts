import { BookData, compact, htmlToText, httpsUrl, names } from "../book";
import { postJson } from "../http";
import type { Kind } from "../kinds";
import type { Provider } from "./types";
import { t } from "../words";

interface Media {
  id: number;
  type?: "ANIME" | "MANGA";
  siteUrl?: string;
  title?: { romaji?: string; english?: string; native?: string };
  episodes?: number | null;
  duration?: number | null;
  chapters?: number | null;
  volumes?: number | null;
  startDate?: { year?: number | null };
  genres?: string[];
  description?: string | null;
  coverImage?: { extraLarge?: string; large?: string };
  studios?: { nodes?: { name?: string }[] };
  staff?: { edges?: { role?: string; node?: { name?: { full?: string } } }[] };
}

const FIELDS =
  "id type siteUrl title{romaji english native} episodes duration chapters volumes startDate{year} genres description(asHtml:false) coverImage{extraLarge large} studios(isMain:true){nodes{name}} staff(perPage:12){edges{role node{name{full}}}}";

async function ask(query: string, variables: Record<string, unknown>): Promise<Media[]> {
  const { data, errors } = await postJson<{ data?: { Page?: { media?: Media[] } } | null; errors?: { message?: string }[] }>("https://graphql.anilist.co", { query, variables }, { Accept: "application/json" });
  if (!data?.Page) throw new Error(errors?.[0]?.message ?? t("Unexpected answer"));
  return data.Page.media ?? [];
}

export const aniList: Provider = {
  id: "anilist",
  name: "AniList",
  kinds: ["manga", "anime"],
  about: "The best free source for manga and anime, no key. Whole series, with their volumes, chapters and episodes.",
  byText: async (query, _key, kind) =>
    (await ask(`query($q:String,$t:MediaType){Page(perPage:12){media(search:$q,type:$t,isAdult:false,format_not:NOVEL,sort:SEARCH_MATCH){${FIELDS}}}}`, { q: query, t: kind === "anime" ? "ANIME" : "MANGA" })).map(toBook),
  async byUrl(url) {
    const id = url.match(/^https:\/\/anilist\.co\/(?:anime|manga)\/(\d+)/)?.[1];
    const [m] = id ? await ask(`query($id:Int){Page(perPage:1){media(id:$id){${FIELDS}}}}`, { id: Number(id) }) : [];
    return m ? toBook(m) : null;
  },
};

function toBook(m: Media): BookData {
  const kind: Kind = m.type === "ANIME" ? "anime" : "manga";
  const title = m.title?.english || m.title?.romaji || m.title?.native;
  const by = (role: RegExp) => names(m.staff?.edges?.filter((e) => role.test(e.role ?? "")).map((e) => e.node?.name?.full));
  return compact({
    source: aniList.name,
    kind,
    whole: true,
    title,
    originalTitle: [m.title?.romaji, m.title?.native].find((t) => t && t !== title),
    authors: kind === "anime" ? by(/^(chief )?director\b/i) : by(/^(story|art|original (creator|story))\b/i),
    publisher: m.studios?.nodes?.[0]?.name,
    year: m.startDate?.year ?? undefined,
    volumes: m.volumes || undefined,
    chapters: m.chapters || undefined,
    episodes: m.episodes || undefined,
    minutes: m.duration || undefined,
    genres: names(m.genres),
    description: htmlToText(m.description),
    cover: httpsUrl(m.coverImage?.extraLarge ?? m.coverImage?.large),
    url: httpsUrl(m.siteUrl),
  });
}
