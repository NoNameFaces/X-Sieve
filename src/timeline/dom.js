import { accountKey } from "../core/util.js";

const primary = 'article,[role="article"],[data-testid="tweet"]';
const cards = primary+',[data-testid="cellInnerDiv"]';
function isCard(node) {
  return node.matches(primary) || (!node.querySelector(primary) && !!node.querySelector('a[href*="/status/"] time'));
}
const headers = '[data-testid="User-Name"],[data-testid="UserName"]';
const textBlocks = '[data-testid="tweetText"],div[lang][dir="auto"]';
const excluded = '[data-testid="quoteTweet"],blockquote,[data-testid="card.wrapper"],[data-testid="socialContext"]';
const clickable = '[role="link"]:not(a)';
const badge = '[data-testid="icon-verified"],[aria-label*="Verified account" i],svg[aria-label="Verified" i],[aria-label="已认证账号"],[aria-label="已认证帐户"],[aria-label="已認證帳戶"]';
const clean = s => (s||'').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,'').trim();
// A clickable container can be the entire post. Require a complete outer
// author line and its own actions. A nested quote or a clickable preview
// without these signals is never sufficient, even with a cached author.
function wrapsPost(article,el) {
  if (!article.matches(primary)) return false;
  for (let part=el; part!==article; part=part.parentElement) {
    if (part.parentElement.childElementCount!==1) return false;
  }
  const own = n => n.closest(primary)===article && !n.closest(excluded) && n.closest(clickable)===el;
  const action = el.querySelector('[data-testid="reply"],[data-testid="retweet"],[data-testid="like"],[data-testid="unlike"]');
  const head = el.querySelector(headers);
  if (!action || !head || !own(action) || !own(head)) return false;
  const name=profileHandle(head);
  const link=head.querySelector('a[href*="/status/"] time')?.closest('a');
  return !!name && !!link && own(link) &&
    localPath(link).match(/^\/(\w{1,15})\/status\/\d{1,24}\/?$/)?.[1].toLowerCase()===name.toLowerCase();
}
function belongsTo(article,node,header=false) {
  if (node.closest(primary) !== (article.matches(primary) ? article : null) || node.closest(excluded)) return false;
  // Individual handles/timestamps can themselves be clickable divs. An
  // embedded card with its own content must never supply an outer author.
  for (let el=node.closest(clickable); el && el!==article && article.contains(el); el=el.parentElement?.closest(clickable)) {
    if ((!header || el.querySelector(textBlocks)) && !wrapsPost(article,el)) return false;
  }
  return true;
}
function ownTextNode(article) {
  for (const text of article.querySelectorAll('[data-testid="tweetText"]')) {
    if (belongsTo(article,text)) return text;
  }
  for (const text of article.querySelectorAll('div[lang][dir="auto"]')) {
    if (belongsTo(article,text) && !text.closest(headers+',a')) return text;
  }
  return null;
}
function localPath(link) {
  try {
    const u = new URL(link.getAttribute('href'),location.origin);
    if (/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/i.test(u.origin)) return u.pathname;
  } catch { /* Ignore malformed links in partially rendered cards. */ }
  return '';
}
function profileHandle(root,cache) {
  if (!root) return '';
  for (const link of root.querySelectorAll('a[href]')) {
    const path = localPath(link);
    const h = path.match(/^\/@?(\w{1,15})\/?$/)?.[1];
    if (h && !/^(i|search|home|explore|notifications|messages)$/i.test(h)) return h;
    const id = path.match(/^\/i\/user\/(\d{1,24})\/?$/)?.[1];
    if (id && cache?.keyById(id)) return cache.keyById(id);
  }
  return '';
}
function permalink(article,header,cache) {
  let result;
  for (const a of article.querySelectorAll('a[href*="/status/"]')) {
    if (!belongsTo(article,a,true) || a.closest(textBlocks)) continue;
    const time = a.querySelector('time');
    if (!time && !header?.contains(a)) continue;
    const match = localPath(a).match(/^\/(\w{1,15}|i\/web)\/status\/(\d{1,24})\/?$/i);
    if (!match) continue;
    if (result && result.tweetId !== match[2]) return null;
    const handle = /^i(?:\/web)?$/i.test(match[1]) ? cache?.tweetAuthor(match[2]) : match[1];
    result = { handle, tweetId:match[2], stamp:time?.dateTime || '' };
  }
  return result;
}
function before(el,end) {
  return !!end && !!(el.compareDocumentPosition(end) & 4);
}
function visibleHeader(article,header,cache) {
  const body = ownTextNode(article);
  const time = [...article.querySelectorAll('time')].find(t => belongsTo(article,t,true));
  const candidates = new Map();
  const root = header || article;
  // Read only isolated @handles in the author line. Body mentions, quoted
  // users, repost labels and arbitrary links to a profile are never authors.
  for (const el of root.querySelectorAll('span,bdi,[dir="ltr"],[role="link"],a[href]')) {
    if (el.childElementCount > 3 || el.closest(textBlocks) || !belongsTo(article,el,true)) continue;
    if (!header && ((time && !before(el,time)) || (body && !before(el,body)))) continue;
    const handle = clean(el.textContent).match(/^@(\w{1,15})(?:\s*[·•].*)?$/)?.[1];
    if (!handle) continue;
    const key=accountKey(handle);
    const a=el.closest('a[href]');
    if (a && !localPath(a)) continue;
    const direct = a && localPath(a).toLowerCase().replace(/\/$/,'')==='/'+key;
    if (!header && !time && !body && !direct && !(cache?.hasAuthor(key) && el.closest('[dir="ltr"],[role="link"]'))) continue;
    candidates.set(key,{handle,el});
  }
  if (candidates.size===1) return candidates.values().next().value;
  if (candidates.size || !cache || !article.matches(primary)) return;
  // A translated page may flatten the username into plain text. Examine
  // only the first header, before any post text/time or nested quote. An
  // exact author already present in this tab's response is required.
  const walker=document.createTreeWalker(root,4);
  let prefix='';
  for (let node=walker.nextNode(); node && prefix.length<160; node=walker.nextNode()) {
    const el=node.parentElement;
    if (el.closest('time,'+textBlocks+','+excluded) || el.closest(primary)!==article) break;
    const wrapper=el.closest(clickable);
    if (wrapper && wrapper!==article && article.contains(wrapper) && wrapper.querySelector(textBlocks)) {
      if (!wrapsPost(article,wrapper)) break;
    }
    prefix+=node.textContent;
    const h=clean(prefix).match(/@(\w{1,15})(?=$|[\s·•])/);
    if (h && cache.hasAuthor(accountKey(h[1])) && (time || body || header || /[·•]/.test(prefix))) {
      return {handle:h[1],el};
    }
  }
}
function authorClues(article) {
  if (article.closest(excluded) || (article.parentElement?.closest(primary) && article.closest(clickable))) return '引用或嵌套';
  const head=article.querySelector(headers);
  return [head && '作者栏',article.querySelector('time') && '时间',article.querySelector('a[href*="/status/"]') && '帖链',
    /@\w/.test(article.textContent) && '@', article.querySelector(textBlocks) && '正文',
    head && !belongsTo(article,head,true) && '作者栏被排除'].filter(Boolean).join(' / ') || '无作者线索';
}
function getAuthor(article,cache) {
  if (article.parentElement?.closest(primary) && article.closest(clickable)) return null;
  if (article.closest(excluded)) return null;
  const userName = [...article.querySelectorAll(headers)].find(n => belongsTo(article,n,true));
  const link = permalink(article,userName,cache);
  if (!link && !article.matches(primary)) return null;
  let handle = profileHandle(userName,cache) || link?.handle;
  if (!handle) {
    const avatar = [...article.querySelectorAll('[data-testid="Tweet-User-Avatar"],[data-testid^="UserAvatar-Container-"]')].find(n => belongsTo(article,n,true));
    handle = profileHandle(avatar,cache);
  }
  const visible = !handle ? visibleHeader(article,userName,cache) : null;
  handle ||= visible?.handle;
  if (!handle) return null;
  const displayName = clean((userName?.textContent || '').split('@')[0]);
  const blue = !!userName?.querySelector(badge) || (!userName && [...article.querySelectorAll(badge)].some(n =>
    belongsTo(article,n,true) && !n.closest(textBlocks) && (!visible || before(n,visible.el))));
  const matched = link && (!link.handle || accountKey(link.handle)===accountKey(handle));
  return {handle,displayName,blue,link:matched ? link : null};
}
function postInfo(article,author) {
  const handle = accountKey(author.handle);
  const tweetId = author.link?.tweetId || '';
  const node = ownTextNode(article);
  const body = node?.textContent || node?.innerText || '';
  const stamp = author.link?.stamp || [...article.querySelectorAll('time')].find(t => belongsTo(article,t,true))?.dateTime || '';
  const text = body.normalize('NFKC').replace(/(显示更多|Show more)\s*$/i,'').replace(/[\s\u200b-\u200d]/g,'');
  const fingerprint = text||stamp ? JSON.stringify([handle,stamp,text]) : '';
  const id = tweetId ? 'id:'+tweetId : stamp ? handle+'@'+stamp : fingerprint;
  return {id,tweetId,fingerprint,body,handle,stamp};
}

export { cards, isCard, ownTextNode, getAuthor, postInfo, authorClues };
