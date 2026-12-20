import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRegistration, registrationDefaults, validRegistration } from '../src/rules/registration.js';
import { createEngine } from '../src/rules/engine.js';
import { userFields } from '../src/metadata/extract.js';

const opts = { ...registrationDefaults, registrationEnabled:true };
const stamp = local => new Date(local).toISOString();
function matches(mode, created, now, values={}) {
  const reasons=[];
  checkRegistration({...opts, registrationMode:mode, ...values},created,reasons,Date.parse(now));
  return reasons.length > 0;
}

test('this month uses the local month and year, rolls at midnight and excludes unknown/future dates',()=>{
  const now = '2025-01-01T00:00:02';
  for (const date of [undefined, null, '', 'invalid', '2024-01-01T00:00', '2024-12-31T23:59:59', '2025-01-01T00:00:03']) {
    assert.equal(matches('thisMonth',date,now),false);
  }
  const first = stamp('2025-01-01T00:00');
  assert.ok(matches('thisMonth',first,now));
  assert.ok(matches('thisMonth',first,'2025-01-31T23:59:59'));
  assert.equal(matches('thisMonth',first,'2025-02-01T00:00'),false);
  assert.equal(matches('thisMonth',first,now,{registrationEnabled:false}),false);
});

test('rolling months and years include the clamped local instant, including leap days',()=>{
  for (const [mode,n,now,start] of [
    ['months',1,'2024-03-31T13:12','2024-02-29T13:12'],
    ['months',2,'2025-04-30T10:45','2025-02-28T10:45'],
    ['months',3,'2026-02-01T00:00','2025-11-01T00:00'],
    ['years',1,'2024-02-29T12:00','2023-02-28T12:00'],
    ['years',4,'2024-02-29T12:00','2020-02-29T12:00']
  ]) {
    const values = mode === 'years' ? {registrationYears:n} : {registrationMonths:n};
    assert.ok(matches(mode,stamp(start),now,values));
    assert.equal(matches(mode,new Date(Date.parse(start)-1).toISOString(),now,values),false);
  }
});

test('custom day excludes the entire selected day, a specified time excludes only that instant',()=>{
  const now='2025-01-01T00:00';
  const values={registrationDate:'2024-03-10'};
  function check(time,before,after) {
    assert.equal(matches('before',stamp(time),now,values),before);
    assert.equal(matches('after',stamp(time),now,values),after);
  }
  check('2024-03-09T23:59:59.999',true,false);
  check('2024-03-10T00:00',false,false);
  check('2024-03-10T23:59',false,false);
  check('2024-03-11T00:00',false,true);
  values.registrationTime='09:30';
  check('2024-03-10T09:29:59.999',true,false);
  check('2024-03-10T09:30',false,false);
  check('2024-03-10T09:30:00.001',false,true);
  values.registrationTime='00:00';
  check('2024-03-10T00:00:01',false,true);
});

test('bad inputs cannot turn into a different date, a fractional duration or a new mode',()=>{
  const custom = {...opts, registrationMode:'before',registrationDate:'2024-02-29'};
  assert.ok(validRegistration(custom));
  assert.ok(validRegistration(registrationDefaults));
  for (const patch of [{registrationDate:''},{registrationDate:'2024-02-30'}, {registrationDate:'2025-02-29'},
    {registrationTime:'24:00'}, {registrationTime:'12:60'}, {registrationMode:'all'}, {registrationMonths:0},
    {registrationYears:1.5},{registrationYears:-4},{registrationEnabled:'false'}]) {
    assert.equal(validRegistration({...custom,...patch}),false);
  }
});

test('registration is independent of blue and language; exemptions, shared field requests and early matches stay intact',()=>{
  const lists={actor:'self',manual:new Set(['friend']),followed:new Set(['snapshot'])};
  const post={key:'writer',name:'User',body:'hello',blue:false,han:false};
  const settings={...opts, enabled:true, liveFollowing:true, cryptoEnabled:true, blueOnlyProfiles:true,
    blueVRateEnabled:true,rateScope:'zhBlue',blueVRateLimit:30};
  const decide=createEngine({accounts:{},settings,groups:[],cryptoTargets:['bio','post'],cryptoTerms:['btc']},lists);
  const now=Date.parse('2025-01-18T12:00');
  const recent={createdAt:stamp('2025-01-02T12:00'),sources:{createdAt:'api'}};
  const hit=decide(post,recent,now);
  assert.match(hit.reasons[0],/注册于 2025-01-02 12:00.*本月注册/);
  assert.equal(hit.source,'api');
  assert.equal(hit.needsRequest,false);
  assert.deepEqual(decide(post,{},now).missing,['createdAt']);
  assert.equal(decide(post,{createdAt:stamp('2020-01-01T00:00'),bio:'btc',statusesCount:999999},now).reasons.length,0);
  for (const key of ['self','friend','snapshot','writer']) {
    const result=decide({...post,key},{...recent,following:key==='writer'?true:undefined},now);
    assert.ok(result.skip);
    assert.equal(result.reasons.length,0);
    assert.ok(!result.needsRequest);
  }
  const inScope={...post,blue:true,han:true};
  assert.deepEqual(decide(inScope,{},now).missing,['bio','createdAt','statusesCount']);
  assert.equal(decide(inScope,recent,now).needsRequest,false);
  const local={...inScope,body:'btc'};
  assert.ok(!decide(local,{},now,decide.prepare(local)).needsRequest);
  settings.blueVRateEnabled=false;
  assert.equal(decide(post,recent,now).reasons.length,1);
  settings.registrationEnabled=false;
  assert.deepEqual(decide(post,{},now),{reasons:[]});
});

test('registration comes from the author, never the containing tweet timestamp',()=>{
  const createdAt='2020-01-02T03:00:00.000Z';
  assert.equal(userFields({__typename:'Tweet',legacy:{screen_name:'writer',created_at:createdAt}}),null);
  assert.equal(userFields({core:{screen_name:'writer',created_at_ms:Date.parse(createdAt)}}).createdAt,createdAt);
  assert.equal(userFields({legacy:{screen_name:'writer',created_at:createdAt}}).createdAt,createdAt);
});
