// Stands in for the parts of Obsidian that the tested files use.
export async function requestUrl(p: { url: string; method?: string; headers?: Record<string, string>; body?: string; contentType?: string }) {
  const res = await fetch(p.url, {
    method: p.method,
    body: p.body,
    headers: { "User-Agent": "Mozilla/5.0", ...p.headers, ...(p.contentType ? { "Content-Type": p.contentType } : {}) },
  });
  return { status: res.status, text: await res.text() };
}
