import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEarlyFilter, projectTweet } from '../src/timeline/early.js';
import { createEngine } from '../src/rules/engine.js';
import { extractUsers } from '../src/metadata/extract.js';

function tweet(id,text) {
  return {
    __typename:'Tweet',rest_id:id,legacy:{full_text:text,user_id_str:'11'},
    core:{user_results:{result:{__typename:'User',rest_id:'11',core:{screen_name:'Example',name:'Demo'}}}}
  };
}
function setup() {
  const state={settings:{enabled:true, liveFollowing:true, followBaitEnabled:true, cumulativeListEnabled:true},
    accounts:{}, groups:[], followBaitTerms:['互关'],followBaitTargets:['name','post']};
  const lists={manual:new Set(),followed:new Set(),actor:'me'};
  const decide=createEngine(state,lists);
  return {lists,decide};
}
test('API candidates are keyed to their own tweet, never to the containing quote', () => {
  const outer=tweet('100','hello');
  outer.quoted_status_result={result:tweet('101','互关')};
  const found=[];
  extractUsers({items:[outer]},'',undefined,t=>found.push(projectTweet(t)));
  assert.deepEqual(found.map(x=>[x.id,x.body]),[['100','hello'],['101','互关']]);
  const bad=tweet('100','互关');
  bad.legacy.user_id_str='12';
  assert.equal(projectTweet(bad),null);
  const repost=tweet('100','互关');
  repost.legacy.retweeted_status_result={result:tweet('101','hello')};
  assert.equal(projectTweet(repost),null);
  const note=tweet('102','short');
  note.note_tweet={note_tweet_results:{result:{text:'long'}}};
  assert.equal(projectTweet(note).body,'long');
});
test('API pre-check has no side effect, keeps current exemptions and lets rendered text win', () => {
  const {decide,lists}=setup();
  const plan=createEarlyFilter();
  try {
    const p=projectTweet(tweet('555','互关'));
    assert.ok(plan.prepare(p,1,decide));
    const info={tweetId:'555',handle:'example'};
    const hit=plan.lookup(info);
    assert.equal(plan.lookup({...info,handle:'other'}),undefined);
    assert.equal(plan.lookup({...info,tweetId:'556'}),undefined);
    const read=(data={},body='')=>decide({...p,body},data,Date.now(),hit);
    assert.equal(read().reasons.length,1);
    assert.equal(read({},'now different').reasons.length,0);
    assert.equal(read({following:true}).skip,'live');
    lists.manual.add('example');
    assert.equal(read({following:false}).skip,'manual');
  } finally { plan.clear(); }
  assert.equal(plan.lookup({tweetId:'555',handle:'example'}),undefined);
});
test('the pre-check cache drops old, evicted and expired matches', async () => {
  const {decide}=setup();
  const plan=createEarlyFilter(1,25);
  const lookup=id=>plan.lookup({tweetId:id,handle:'example'});
  plan.prepare(projectTweet(tweet('1','互关')),2,decide);
  plan.prepare(projectTweet(tweet('1','normal')),1,decide);
  assert.ok(lookup('1'));
  plan.prepare(projectTweet(tweet('2','互关')),3,decide);
  assert.equal(lookup('1'),undefined);
  assert.ok(lookup('2'));
  await new Promise(r=>setTimeout(r,40));
  assert.equal(lookup('2'),undefined);
  plan.clear();
});
