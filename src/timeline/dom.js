import { accountKey } from "../core/util.js";

// X may keep the semantic article but drop the test id, or vice versa.
// A timeline cell can also be the post itself. Never select a cell around
// a regular article or group multiple posts under one fallback card.
const primary = 'article,[role="article"],[data-testid="tweet"]';
const cards = primary+',[data-testid="cellInnerDiv"]';
function isCard(node) {
  return node.matches(primary) || (!node.querySelector(primary) && !!node.querySelector('a[href*="/status/"] time'));
}
const headers = '[data-testid="User-Name"],[data-testid="UserName"]';
const quotes = '[data-testid="quoteTweet"],blockquote,[role="link"]:not(a)';
function belongsTo(article, node) {
  if (node.closest(cards) !== article) return false;
  const quote = node.closest(quotes);
  return !quote || quote === article || !article.contains(quote);
}
function ownTextNode(article) {
  for (const text of article.querySelectorAll('[data-testid="tweetText"]')) {
    if (belongsTo(article,text)) return text;
  }
  // Some layouts retain the language and direction but omit tweetText.
  for (const text of article.querySelectorAll('div[lang][dir="auto"]')) {
    if (belongsTo(article,text) && !text.closest(headers+',a,[data-testid="card.wrapper"]')) return text;
  }
  return null;
}
function hasChineseBody(article) {
  return /\p{Script=Han}/u.test(ownTextNode(article)?.textContent||'');
}
function localPath(link) {
  try {
    const u = new URL(link.getAttribute('href'),location.origin);
    if (u.protocol === 'https:' && /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/i.test(u.hostname)) return u.pathname;
  } catch { /* Ignore malformed links in partially rendered cards. */ }
  return '';
}
function profileHandle(root) {
  if (!root) return '';
  for (const link of root.querySelectorAll('a[href]')) {
    const h = localPath(link).match(/^\/(\w{1,15})\/?$/)?.[1];
    if (h && !/^(i|search|home|explore|notifications|messages)$/i.test(h)) return h;
  }
  return '';
}
function permalink(article, header) {
  let result;
  for (const a of article.querySelectorAll('a[href*="/status/"]')) {
    if (!belongsTo(article,a) || a.closest('[data-testid="tweetText"],div[lang][dir="auto"],[data-testid="card.wrapper"]')) continue;
    const time = a.querySelector('time');
    if (!time && !header?.contains(a)) continue;
    const match = localPath(a).match(/^\/(\w{1,15})\/status\/(\d{1,24})\/?$/);
    if (match && match[1].toLowerCase() !== 'i') {
      if (result && result.tweetId !== match[2]) return null;
      result = { handle:match[1], tweetId:match[2], stamp:time?.dateTime || '' };
    }
  }
  return result;
}
function getAuthor(article) {
  if (article.parentElement?.closest(primary) && article.closest(quotes)) return null;
  if (article.closest('[data-testid="quoteTweet"],blockquote')) return null;
  const userName = [...article.querySelectorAll(headers)].find(n => belongsTo(article,n));
  const link = permalink(article,userName);
  if (!link && !article.matches(primary)) return null;
  if (!link && article.dataset.testid !== 'tweet' && !(userName && ownTextNode(article))) return null;
  // Prefer a profile explicitly attached to the header. Never infer a user
  // from body mentions, display text, links inside quotes or external URLs.
  let handle = profileHandle(userName) || link?.handle;
  if (!handle) {
    const avatar = [...article.querySelectorAll('[data-testid="Tweet-User-Avatar"],[data-testid^="UserAvatar-Container-"]')].find(n => belongsTo(article,n));
    handle = profileHandle(avatar);
  }
  if (!handle) return null;
  const displayName = (userName?.textContent || '').split('@')[0].trim();
  const blue = !!userName?.querySelector('[data-testid="icon-verified"],svg[aria-label*="Verified"],[aria-label*="Verified account"],[data-testid*="verified"]');
  return { handle, displayName, blue, link:link && accountKey(link.handle) === accountKey(handle) ? link : null };
}
function postInfo(article, author) {
  const handle = accountKey(author.handle);
  const tweetId = author.link?.tweetId || '';
  const node = ownTextNode(article);
  const body = node?.textContent || node?.innerText || '';
  const stamp = author.link?.stamp || [...article.querySelectorAll('time')].find(t => belongsTo(article,t))?.dateTime || '';
  const text = body.normalize('NFKC').replace(/(显示更多|Show more)\s*$/i,'').replace(/[\s\u200b-\u200d]/g,'');
  const fingerprint = text||stamp ? JSON.stringify([handle,stamp,text]) : '';
  const id = tweetId ? 'id:'+tweetId : stamp ? handle+'@'+stamp : fingerprint;
  return {id, tweetId, fingerprint, body, handle, stamp};
}

export { cards, isCard, ownTextNode, hasChineseBody, getAuthor, postInfo };
