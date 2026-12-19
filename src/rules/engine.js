import { exemption } from "./allowlist.js";
import { checkLists } from "./lists.js";
import { compileRules, checkField } from "./keywords.js";
import { withinScope, checkRate } from "./rate.js";

// A pure decision. Only the queue may perform IO. All enabled bio groups share
// one field; even an incomplete record may already justify a local match.
function createEngine(state, lists) {
  const index = compileRules(state);
  // Precompute local matches only. Viewer exemptions and profile/rate
  // checks always use current data at display time, even for a prepared hit.
  function prepare(post) {
    const list = [], name = [], body = [];
    checkLists(state.settings, state.accounts[post.key], list);
    checkField(index, 'name', post.name, name);
    checkField(index, 'post', post.body, body);
    if (list.length || name.length || body.length) {
      return { list, name, body, nameText: name.length ? post.name : '', bodyText: body.length ? post.body : '' };
    }
  }

  function decide(post, data, now = Date.now(), plan) {
    const opts = state.settings;
    const reasons = [];
    const skip = exemption(post.key, lists, data.following, opts.liveFollowing);
    if (!opts.enabled || skip) return { reasons, skip };
    if (plan) reasons.push(...plan.list);
    else checkLists(opts, state.accounts[post.key], reasons);
    if (plan?.name.length && (plan.nameText === post.name || !post.name.trim().split('@')[0])) {
      reasons.push(...plan.name);
    } else checkField(index, 'name', post.name, reasons);
    if (plan?.body.length && (!post.body || plan.bodyText === post.body)) reasons.push(...plan.body);
    else checkField(index, 'post', post.body, reasons);
    if (reasons.length) return { reasons };

    const blue = data.blueVerified ?? post.blue;
    const rate = opts.blueVRateEnabled;
    // The selected scan scope also gates bio checks, as in 0.9.2.
    if (rate ? !withinScope(opts.rateScope, blue, post.han)
             : (!index.bio.size || (!blue && opts.blueOnlyProfiles))) return { reasons };

    const required = [];
    if (index.bio.size) {
      required.push('bio');
      checkField(index, 'bio', data.bio, reasons);
    }
    if (rate) {
      required.push('createdAt','statusesCount');
      checkRate(opts, data, reasons, now);
    }
    const missing = required.filter(k => data[k] == null);
    const needsRequest = !reasons.length && missing.length > 0;
    const hasApi = required.some(k => data.sources?.[k] === 'api');
    const hasProfile = required.some(k => data.sources?.[k] === 'profile');
    const source = hasApi ? (hasProfile ? 'mixed' : 'api') : 'profile';
    return { reasons, needsRequest, missing, source };
  }
  decide.prepare = prepare;
  return decide;
}

export { createEngine };
