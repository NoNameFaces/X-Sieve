import { extractUsers } from "./extract.js";

// The fallback page can contain suggested accounts. Never pick the first
// status counter / description in the whole HTML or mistake it for the owner.
function parseProfileHtml(html, key) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = { key };
  const url = doc.querySelector('meta[property="og:url"], link[rel="canonical"]');
  const link = url?.content || url?.getAttribute('href');
  if (link) {
    const match = new URL(link, 'https://x.com').pathname.match(/^\/(\w{1,15})\/?$/);
    if (!match || match[1].toLowerCase() !== key) return out;
  }
  const meta = doc.querySelector('meta[property="og:description"],meta[name="og:description"]');
  if (meta) out.bio = meta.content.slice(0,2048);
  for (const tag of doc.scripts) {
    const text = tag.textContent.trim();
    if (!text.includes('screen_name')) continue;
    try {
      const json = text.replace(/^window\.__INITIAL_STATE__\s*=\s*/, '').replace(/;$/, '');
      const match = extractUsers(JSON.parse(json)).find(row => row.key === key);
      if (match) Object.assign(out,match);
    } catch { /* Ignore executable JS; never evaluate page scripts. */ }
  }
  return out;
}

export { parseProfileHtml };
