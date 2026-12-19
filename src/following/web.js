import { userFields } from "../metadata/extract.js";
import { observeJSON } from "../metadata/network.js";

const userId = value => typeof value === 'string' && /^\d{1,24}$/.test(value) ? value : '';

// Match only the exact operation for the current step. The optional numeric
// target helps reject an unrelated prefetch. Never retain the request URL.
function followOperation(url,origin,job) {
  try {
    const u = new URL(url,origin);
    if (!/^https:\/\/(?:api\.)?(?:x|twitter)\.com$/.test(u.origin)) return;
    const op = u.pathname.match(/^\/(?:i\/api\/)?graphql\/(?:[\w-]+\/)?(\w+)\/?$/)?.[1];
    if (job.stage === 'count') {
      if (op==='UserByScreenName' || op==='UserByRestId') return {op};
      return;
    }
    if (job.stage!=='list' || op!=='Following') return;
    const raw = u.searchParams.get('variables');
    let target = '';
    if (raw) {
      if (raw.length>16384) return;
      const vars = JSON.parse(raw);
      if (vars.userId != null && !(target=userId(vars.userId))) return;
    }
    if (job.ownerId && target && job.ownerId!==target) return;
    return {op,target};
  } catch { return; }
}

function profileSummary(body,owner) {
  const node=body?.data?.user?.result;
  const user=userFields(node);
  if (body?.errors?.length || !user || user.key!==owner) return;
  const count=node.legacy?.friends_count ?? node.relationship_counts?.following ?? node.public_metrics?.following_count;
  return { id:user.id, count:Number.isSafeInteger(count) && count>=0 ? count : null };
}

// Read only top-level list items, never the full response user graph.
// A recommendation, bio mention, ad, follower or a pending request is not a row.
function webFollowing(body, job, target='') {
  const owner=body?.data?.user?.result;
  if (!owner || body?.errors?.length) return [];
  const key=userFields(owner)?.key;
  const id=userId(owner.rest_id);
  if (key && key!==job.owner) return [];
  if (new Set([job.ownerId,target,id].filter(Boolean)).size>1) return [];
  const verified = key===job.owner || !!(job.ownerId && (id===job.ownerId || target===job.ownerId));
  const timeline=owner.timeline ?? owner.timeline_v2;
  const instructions=timeline?.timeline?.instructions ?? timeline?.instructions;
  if (!Array.isArray(instructions)) return [];
  const names=new Set();
  for (const instruction of instructions) {
    if (!instruction || instruction.type && !['TimelineAddEntries','TimelinePinEntry','TimelineReplaceEntry'].includes(instruction.type)) continue;
    const entries=Array.isArray(instruction.entries)?instruction.entries:[instruction.entry];
    for (const entry of entries) {
      const match=entry?.entryId?.match?.(/^user-(\d+)$/);
      const item=entry?.content?.itemContent;
      if (!match || !item || (item.itemType && item.itemType!=='TimelineUser') ||
          (item.userDisplayType && item.userDisplayType!=='User') ||
          item.promotedMetadata || entry.content.promotedMetadata) continue;
      const node=item.user_results?.result;
      const user=userFields(node);
      if (!user || user.key===job.owner || (user.id && user.id!==match[1]) ||
          user.following===false || node.legacy?.follow_request_sent || node.relationship_perspectives?.follow_request_sent) continue;
      if (user.following===true || (verified && user.id===match[1])) names.add(user.key);
    }
  }
  return [...names];
}

function listenFollowing(page,job) {
  const result={jobId:job.id, profile:null, names:new Set(), error:''};
  const expected='/'+job.owner+(job.stage==='list'?'/following':'');
  const active=()=>['https://x.com','https://twitter.com'].includes(location.origin) &&
    location.pathname.toLowerCase().replace(/\/$/,'')===expected &&
    location.hash==='#xtf-follow-'+job.id;
  const select=url=>active() && followOperation(url,location.origin,job);
  observeJSON(page,{
    beginRead:select,
    matches(url,ticket) {
      const final=select(url);
      return final?.op===ticket.op && (!ticket.target || !final.target || ticket.target===final.target);
    },
    consume(value,ticket) {
      if(!active())return;
      const body=typeof value==='string'?JSON.parse(value):value;
      if(job.stage==='count') {
        const info=profileSummary(body,job.owner);
        if(info)result.profile=info;
      } else {
        for(const name of webFollowing(body,job,ticket.target))result.names.add(name);
      }
    },
    failed(ticket,status) {
      if(!active() || ticket.op!=='Following')return;
      if(status===429)result.error='关注列表触发 HTTP 429 限流，请稍后再试';
      if(status===401 || status===403)result.error='无法读取关注列表，请检查登录状态（HTTP '+status+'）';
    }
  });
  return result;
}

export { followOperation, profileSummary, webFollowing, listenFollowing };
