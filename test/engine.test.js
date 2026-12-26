import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyURL, route } from '../src/metadata/observe.js';
import { extractUsers, userFields } from '../src/metadata/extract.js';
import { createCache, relationTTL } from '../src/metadata/cache.js';
import { createEngine } from '../src/rules/engine.js';
import { createMetrics } from '../src/core/metrics.js';

const age = '2019-05-01T12:00:00.000Z';
const lists = { actor: 'me', manual: new Set(['friend']), followed: new Set(['old']) };
const post = { key:'writer', name:'Bob', body:'中文', blue:true, han:true };
function model(patch = {}) {
  return {
    accounts: Object.create(null), profileCache: {}, profileFailCache: {},
    settings: { liveFollowing:true, reuseTimeline:true, enabled:true, profileCacheHours:72,
      cryptoEnabled:true, blueOnlyProfiles:true, rateScope:'zhBlue', blueVRateEnabled:true,
      blueVRateLimit:30, cumulativeListEnabled:true, ...patch },
    cryptoTargets:['name','bio'], cryptoTerms:['BTC'], followBaitTerms:[],
    groups:[{ name:'test', enabled:true, targets:['bio'], terms:['ＢＴＣ','other'] }]
  };
}

test('URL allowlist excludes DMs, unrelated hosts, query and malformed URLs', () => {
  const path = '/i/api/graphql/hash-id/HomeLatestTimeline';
  for (const x of [path, path+'?variables=a', 'https://api.x.com/graphql/x/TweetDetail',
     'https://twitter.com/i/api/graphql/x/SearchTimeline', '/i/api/2/timeline/home.json']) {
    assert.equal(route(x,'https://x.com'),'read');
  }
  for (const x of ['https://x.com.invalid'+path, 'https://evil.com'+path, '/dm?url='+path,
    '/i/api/graphql/key/DmConversation', 'http://x.com'+path, '/account/settings', null]) {
    assert.equal(route(x,'https://x.com'),'');
  }
  assert.equal(route('/i/api/1.1/friendships/destroy.json','https://x.com'),'unfollow');
});

test('home response subset includes both timelines, excludes search, profiles, details and query strings', () => {
  const origin = 'https://x.com';
  for (const path of ['/i/api/graphql/fixture/HomeTimeline?cursor=1', '/graphql/test/HomeLatestTimeline/',
    '/i/api/2/timeline/home_latest.json','/2/timeline/home/123.json','/i/api/1.1/statuses/home_timeline.json']) {
    assert.equal(classifyURL(path,origin),'home');
    assert.equal(route(path,origin),'read');
  }
  for (const path of ['/i/api/graphql/k/SearchTimeline?op=HomeTimeline', '/i/api/graphql/fixture/TweetDetail',
    '/i/api/2/timeline/profile/123.json','/1.1/statuses/user_timeline.json']) {
    assert.equal(classifyURL(path,origin),'read');
  }
  assert.equal(classifyURL('https://example.org/i/api/graphql/test/HomeTimeline',origin),'');
});

test('mixed user formats, no fields of another author or of the containing tweet', () => {
  const modern = { __typename:'User',rest_id:'1234', core:{ screen_name:'Writer',created_at_ms:Date.parse(age) },
    tweet_counts:{tweets:0}, relationship_counts:{following:101}, profile_bio:{description:''},
    verification:{is_blue_verified:false}, relationship_perspectives:{following:false} };
  const old = { rest_id:'345', is_blue_verified:true,
    legacy:{screen_name:'Other', description:'other', statuses_count:2, following:true, created_at:age} };
  const tweet = { __typename:'Tweet', legacy:{created_at:'2000',description:'btc'},
    core:{user_results:{result:modern}}, quoted_status_result:{result:{core:{user_results:{result:old}}}} };
  const rows = extractUsers({data:{instructions:[tweet, tweet]}});
  assert.equal(rows.length,2);
  assert.deepEqual(rows.find(r=>r.key==='writer'), {id:'1234', key:'writer', createdAt:age, statusesCount:0, bio:'', blueVerified:false, following:false});
  assert.equal(rows.find(r=>r.key==='other').following,true);
  assert.deepEqual(userFields({core:{screen_name:'abc'},relationship_counts:{following:2},
    legacy:{statuses_count:null,followed_by:true,verified:true}}),{key:'abc'});
  assert.equal(userFields({screen_name:'weird account'}),null);
});

test('relationship actions distinguish unfollow, private requests and API errors', () => {
  const user = {screen_name:'Friend'};
  assert.equal(extractUsers(user,'unfollow')[0].following,false);
  assert.equal(extractUsers(user,'follow')[0].following,true);
  assert.equal(extractUsers({...user, follow_request_sent:true},'follow')[0].following,undefined);
  assert.deepEqual(extractUsers({...user,errors:[{}]},'follow'),[]);
});

test('data expiry is per field, independent of the actor and profile lifetime', () => {
  const state=model(), c=createCache(state);
  const old=c.ticket(), recent=c.ticket();
  c.put({key:'abc',id:'1',following:true,bio:'btc'},recent);
  c.put({key:'abc',id:'1',following:false,statusesCount:0},old);
  assert.equal(c.get('abc').following,true);
  assert.equal(c.get('abc').statusesCount,0);
  const later=c.get('abc',Date.now()+relationTTL+1);
  assert.equal(later.following,undefined);
  assert.equal(later.bio,'btc');
  assert.equal(c.get('abc',Date.now()+73*3600000).bio,undefined);
  c.reset();
  assert.equal(c.put({key:'abc',following:true},recent),false);
  assert.equal(c.get('abc').following,undefined);
  assert.deepEqual(Object.keys(state.profileCache),[]);
});

test('partial merge, empty bio, in-flight profile cannot overwrite fresher API data', () => {
  const state=model();
  const c=createCache(state);
  const ticket=c.ticket();
  c.put({key:'a',bio:'',following:false},c.ticket());
  c.writeProfile({key:'a',bio:'btc',statusesCount:103,createdAt:age,following:true},ticket);
  assert.equal(c.get('a').bio,'');
  assert.equal(c.get('a').statusesCount,103);
  assert.equal(c.get('a').following,false);
  assert.equal(c.get('a').sources.statusesCount,'profile');
  assert.equal(state.profileCache.a.following,undefined);
  assert.equal(state.profileCache.a.bio,undefined);
  c.reset();
  assert.equal(c.get('a').statusesCount,103);
  assert.equal(c.get('a').following,undefined);
});

test('legacy profile migration, bounded map and handle reassignment', () => {
  const state=model();
  state.profileCache={writer:{bio:'btc',blueVerified:false,following:true,checkedAt:Date.now()}};
  const c=createCache(state,2);
  assert.deepEqual(c.get('writer'),{sources:{bio:'profile'},bio:'btc'});
  c.put({key:'writer',id:'1',following:true},c.ticket());
  c.put({key:'writer',id:'2',following:false},c.ticket());
  assert.equal(c.get('writer').bio,undefined);
  c.put({key:'b',id:'3',bio:'xx'},c.ticket());
  c.put({key:'c',id:'4',bio:'xx'},c.ticket());
  assert.equal(c.size,2);
  assert.equal(c.get('writer').following,undefined);
});

test('manual > live > imported snapshot, self exempt, independent from blacklists', () => {
  const state=model();
  for (const key of ['me','friend','old','writer']) state.accounts[key]={xbluev:{}};
  const run=createEngine(state,lists);
  assert.equal(run({...post,key:'me'},{following:false}).skip,'self');
  assert.equal(run({...post,key:'friend'},{following:false}).skip,'manual');
  assert.equal(run({...post,key:'old'},{}).skip,'snapshot');
  assert.equal(run({...post,key:'old'},{following:false}).reasons.length,1);
  assert.equal(run(post,{following:true}).skip,'live');
  state.settings.liveFollowing=false;
  assert.equal(run(post,{following:true}).reasons.length,1);
});

test('local short circuit, all bio rules share data, partial matches avoid I/O', () => {
  const state=model(), run=createEngine(state,lists);
  assert.equal(run({...post,name:'BTC'},{}).reasons.length,1);
  assert.deepEqual(run(post,{bio:''}).missing,['createdAt','statusesCount']);
  assert.equal(run(post,{bio:'btc'}).needsRequest,false);
  assert.equal(run(post,{bio:'btc'}).reasons.length,2);
  assert.equal(run(post,{blueVerified:false}).needsRequest,undefined);
  assert.equal(run({...post,han:false},{}).needsRequest,undefined);
  assert.equal(run(post,{createdAt:age,statusesCount:0,bio:''}).needsRequest,false);
  assert.equal(run(post,{createdAt:age,statusesCount:31},Date.parse(age)+1000).needsRequest,false);
  assert.equal(run(post,{createdAt:age,statusesCount:30},Date.parse(age)+1000).needsRequest,true);
  state.settings.rateScope='all';
  assert.equal(run({...post,blue:false,han:false},{}).needsRequest,true);
});

test('periodic rescans deduplicate, reset only affects metrics', () => {
  const m=createMetrics();
  for(let i=0;i<10;i++) m.once('posts','id:1');
  m.count('requests',2);
  assert.deepEqual(m.totals,{posts:1,requests:2});
  m.reset();
  m.once('posts','id:1');
  assert.deepEqual(m.totals,{posts:1});
});

test('lifetime volume uses exact user counts and valid dates, strict > 30 in the blue scope',()=>{
  const now=Date.parse('2026-12-26T00:00:00Z');
  const state=model({rateScope:'blue'});
  const run=createEngine(state,lists);
  const author=userFields({__typename:'User',username:'writer',core:{created_at_ms:0},
    created_at:'2023-05-15',tweet_counts:{tweets:'2万'},public_metrics:{tweet_count:20000},is_blue_verified:true});
  assert.equal(author.statusesCount,20000);
  assert.equal(author.createdAt,'2023-05-15T00:00:00.000Z');
  assert.equal(run(post,author,now).reasons.length,0);
  assert.match(run({...post,han:false},{...author,statusesCount:50000},now).reasons[0],/日均发帖/);
  const recent={...author,createdAt:new Date(now-10*86400000).toISOString(),statusesCount:300};
  assert.equal(run(post,recent,now).reasons.length,0);
  assert.equal(run(post,{...recent,statusesCount:301},now).reasons.length,1);
  assert.equal(run(post,{...recent,statusesCount:301,blueVerified:false},now).reasons.length,0);
  assert.equal(userFields({screen_name:'writer',statuses_count:'2万'}).statusesCount,undefined);
});

test('generic status URLs map to the exact tweet author only for the current cache',()=>{
  const state=model(),cache=createCache(state);
  cache.rememberTweet({id:'123',key:'correct'},4);
  cache.rememberTweet({id:'123',key:'late'},1);
  assert.equal(cache.tweetAuthor('123'),'correct');
  assert.equal(cache.tweetAuthor('321'),undefined);
  state.settings.reuseTimeline=false;
  assert.equal(cache.tweetAuthor('123'),undefined);
  state.settings.reuseTimeline=true;
  cache.reset();
  assert.equal(cache.tweetAuthor('123'),undefined);
});
