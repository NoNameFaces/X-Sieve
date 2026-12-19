import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followOperation, profileSummary, webFollowing } from '../src/following/web.js';
import { readFollowingV2 } from '../src/following/official.js';

const origin='https://x.com',job={owner:'alice',ownerId:'123',stage:'list'};
const target=id=>'/i/api/graphql/key-22/Following?variables='+encodeURIComponent(JSON.stringify({userId:id}));
const item=(id,name,extra={},props={})=>({entryId:'user-'+id,content:{itemContent:{
  itemType:'TimelineUser',user_results:{result:{__typename:'User',rest_id:id,core:{screen_name:name},...extra}},...props
}}});
const response=(entries,owner={})=>({data:{user:{result:{...owner,timeline:{timeline:{instructions:[
  {type:'TimelineAddEntries',entries}
]}}}}}});
test('following worker selects only the correct operation, host, stage and account',()=>{
  assert.deepEqual(followOperation(target('123'),origin,job),{op:'Following',target:'123'});
  for(const url of [target('456'),target('123').replace('Following','Followers'),'/i/api/graphql/x/FollowersYouKnow',
    'https://evil.test'+target('123'),'/dm?op=Following','/i/api/graphql/hash/Following?variables=invalid']){
    assert.equal(followOperation(url,origin,job),undefined);
  }
  assert.equal(followOperation(target('123'),origin,{...job,stage:'count'}),undefined);
  const url='/i/api/graphql/hash/UserByScreenName';
  assert.equal(followOperation(url,origin,{stage:'count'}).op,'UserByScreenName');
  assert.equal(followOperation(url,origin,job),undefined);
});
test('profile extraction binds count to the exact account and preserves zero',()=>{
  const p={data:{user:{result:{rest_id:'123',legacy:{friends_count:250,followers_count:500,screen_name:'Alice'}}}}};
  assert.deepEqual(profileSummary(p,'alice'),{id:'123',count:250});
  assert.equal(profileSummary(p,'bob'),undefined);
  const v={data:{user:{result:{core:{screen_name:'Alice'},relationship_counts:{following:0}}}}};
  assert.equal(profileSummary(v,'alice').count,0);
});
test('direct items only, excluding recommendations, self, ads, negative or pending relationships',()=>{
  const entries=[
    item('1','Me1',{relationship_perspectives:{following:true}}),item('2','Me2'),
    item('3','alice'),item('4','no',{legacy:{following:false}}),
    item('5','pending',{relationship_perspectives:{follow_request_sent:true}}),
    item('6','ad',{}, {promotedMetadata:{}}),item('7','other',{}, {userDisplayType:'UserRecommendation'}),
    {entryId:'who-to-follow',content:{items:[item('8','unrelated')]}},
    item('10','idOff',{rest_id:'200',legacy:{following:true}}),item('1','ME1'),
    {entryId:'user-9',content:{itemContent:{user_results:{result:{rest_id:'9',legacy:{screen_name:'Old',following:true}}}}}}
  ];
  assert.deepEqual(webFollowing(response(entries),job,'123'),['me1','me2','old']);
  assert.deepEqual(webFollowing(response(entries),job,''),['me1','old']);
  assert.deepEqual(webFollowing(response(entries,{rest_id:'666'}),job,'123'),[]);
  assert.deepEqual(webFollowing(response(entries,{core:{screen_name:'bob'}}),job,'123'),[]);
  assert.deepEqual(webFollowing({...response(entries),errors:[{}]},job,'123'),[]);
});
const me=(n,name='Alice')=>({data:{id:'123',username:name,public_metrics:{following_count:n}}});
const data=(start,n)=>Array.from({length:n},(_,i)=>({id:String(start+i+1000),username:'U'+(start+i)}));
const page=(rows,token)=>({meta:{result_count:rows.length,...(token?{next_token:token}:{})},data:rows});
function sequence(...pages) {
  const paths=[];
  const get=async path=>{paths.push(path);assert.ok(pages.length,'no replay');return pages.shift()};
  return {paths,get};
}
test('direct v2 250/250 takes one identity and one list call',async()=>{
  const {get,paths}=sequence(me(250),page(data(0,250)));
  const result=await readFollowingV2('alice',get);
  assert.equal(result.partial,false);
  assert.equal(result.rows.length,250);
  assert.deepEqual(paths,['me?user.fields=public_metrics','123/following?max_results=1000&user.fields=username']);
});
test('official pagination uses only the supplied cursor, deduplicates overlapping pages',async()=>{
  const {get,paths}=sequence(me(1500),page(data(0,1000),'cursor=next&test'),page(data(999,501)));
  const result=await readFollowingV2('alice',get);
  assert.equal(result.rows.length,1500);
  assert.equal(result.rows.at(-1),'u1499');
  assert.equal(result.partial,false);
  assert.equal(paths.length,3);
  assert.ok(paths.at(-1).endsWith('&pagination_token=cursor%3Dnext%26test'));
});
test('official pagination waits for the final cursor even after reaching the expected count',async()=>{
  const {get,paths}=sequence(me(2),page(data(0,2),'last'),{meta:{result_count:0}});
  const result=await readFollowingV2('alice',get);
  assert.equal(paths.length,3);
  assert.deepEqual(result.rows,['u0','u1']);
  assert.equal(result.partial,false);
});
test('direct API ends incomplete 248/250 as partial, empty confirmation can clear if owner matches',async()=>{
  const row=await readFollowingV2('alice',sequence(me(250),page(data(0,248))).get);
  assert.ok(row.partial && row.expected===250 && row.rows.length===248);
  const zero=sequence(me(0));
  assert.deepEqual((await readFollowingV2('alice',zero.get)).rows,[]);
  assert.equal(zero.paths.length,1);
});
test('fail closed on foreign account, 200 errors, mismatched totals, identity conflicts, stalled cursor',async()=>{
  for(const pages of [
    [me(2,'bob')],[{errors:[{}]}],[me(1),{...page(data(0,1)),errors:[{}]}],
    [me(1),page(data(0,2))],[me(2),page([{id:'124',username:'a'},{id:'124',username:'b'}])],
    [me(1),page([])],[me(2),{data:data(0,1),meta:{result_count:2}}],
    [me(9),page(data(0,3),'abc'),page(data(3,3),'abc')],
    [me(4),page(data(0,1),'abc'),page(data(0,1),'def')],
    [me(1),page([{username:'unsafe <tag>',id:'345'}])],[me(1),page([{username:'ALICE',id:'123'}])]
  ]){
    const {get,paths}=sequence(...pages);
    await assert.rejects(readFollowingV2('alice',get),/账号|原名单/);
    assert.equal(paths.length,pages.length);
  }
});
