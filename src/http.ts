import { requestUrl, RequestUrlParam } from "obsidian";

/** requestUrl instead of fetch: it isn't blocked by CORS and works the same on phones. */
export async function request(param: RequestUrlParam, timeout = 12_000): Promise<{ status: number; text: string }> {
  let timer = 0;
  const late = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error("No answer in time")), timeout);
  });
  try {
    const res = await Promise.race([requestUrl({ ...param, throw: false }), late]);
    return { status: res.status, text: res.text };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function getText(param: RequestUrlParam): Promise<string> {
  const { status, text } = await request(param);
  if (status === 429) throw new Error("Too many requests, try again later");
  if (status === 401 || status === 403) throw new Error(`Access refused (${status})`);
  if (status >= 400) throw new Error(`Error ${status}`);
  return text;
}

export async function getJson<T>(param: RequestUrlParam): Promise<T> {
  const text = await getText(param);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error("Unexpected answer");
  }
}

export const postJson = <T>(url: string, body: unknown, headers: Record<string, string> = {}): Promise<T> =>
  getJson<T>({ url, method: "POST", contentType: "application/json", headers, body: JSON.stringify(body) });
