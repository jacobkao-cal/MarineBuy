// Shared, polite HTTP helper for every collector reader: honest User-Agent, time limit, retries with growing pauses.
export const USER_AGENT = 'MarineBuy data collector (+https://github.com/jacobkao-cal/MarineBuy)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchJson(url, init = {}, { attempts = 3, timeoutMs = 20000, pauseMs = 1000, fetchImpl = fetch } = {}) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetchImpl(url, { ...init, headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...init.headers }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status >= 500 || res.status === 429) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
      if (!res.ok) { const e = new Error(`HTTP ${res.status} from ${new URL(url).host}`); e.permanent = true; throw e; }
      return await res.json();
    } catch (e) {
      last = e;
      if (e.permanent || i === attempts - 1) break;
      await sleep(pauseMs * 2 ** i);
    }
  }
  throw last;
}
