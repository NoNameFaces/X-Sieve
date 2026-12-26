import { exemption } from "./allowlist.js";
import { checkLists } from "./lists.js";
import { compileRules, checkField } from "./keywords.js";
import { withinScope, checkRate } from "./rate.js";
import { checkRegistration } from "./registration.js";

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

  function decide(post, data, now = Date.now(), plan, trace) {
    const opts = state.settings;
    const reasons = [];
    const skip = exemption(post.key, lists, data.following, opts.liveFollowing);
    if (!opts.enabled || skip) return { reasons, skip };
    if (plan) reasons.push(...plan.list);
    else checkLists(opts, state.accounts[post.key], reasons);
    if (trace) trace.list = reasons.length;
    if (plan?.name.length && (plan.nameText === post.name || !post.name.trim().split('@')[0])) {
      reasons.push(...plan.name);
    } else checkField(index, 'name', post.name, reasons);
    if (trace) trace.name = reasons.length - trace.list;
    if (plan?.body.length && (!post.body || plan.bodyText === post.body)) reasons.push(...plan.body);
    else checkField(index, 'post', post.body, reasons);
    if (trace) trace.body = reasons.length - trace.list - trace.name;
    if (reasons.length) return { reasons };

    const blue = data.blueVerified ?? post.blue;
    const rate = opts.blueVRateEnabled;
    // Scan scope gates bio and volume, but registration applies independently.
    const inScope = rate ? withinScope(opts.rateScope, blue, post.han) : (!opts.blueOnlyProfiles || blue);
    const bio = inScope && index.bio.size;
    const volume = inScope && rate;
    if (trace) Object.assign(trace,{inScope,volume});
    if (!bio && !volume && !opts.registrationEnabled) return { reasons };

    const required = [];
    if (bio) {
      required.push('bio');
      checkField(index, 'bio', data.bio, reasons);
    }
    if (trace) trace.bio = reasons.length;
    if (volume || opts.registrationEnabled) required.push('createdAt');
    if (opts.registrationEnabled) checkRegistration(opts, data.createdAt, reasons, now);
    if (trace) trace.registration = reasons.length - trace.bio;
    if (volume) {
      required.push('statusesCount');
      checkRate(opts, data, reasons, now);
    }
    if (trace) {
      trace.rate = reasons.length - trace.bio - trace.registration;
      trace.required = required;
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
