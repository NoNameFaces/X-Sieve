import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/core/config.js';
import { DEFAULTS } from '../src/core/state.js';
import { createRankings, validateRank } from '../src/sources/rankings.js';
import { extractUsers } from '../src/metadata/extract.js';
import { registrationDefaults } from '../src/rules/registration.js';

test('0.9.2 format-4 backup defaults new switches, retains hand-edited settings', () => {
  const settings={ ...DEFAULTS.settings, queueDepth:13, earlyFilter:undefined, liveFollowing:undefined, reuseTimeline:undefined };
  for(const key of Object.keys(registrationDefaults))delete settings[key];
  const config={type:'x-timeline-filter', format:4, version:'0.9.2',settings,
    dock:{ side:'top',offset:.24,closed:true }, whitelist:['Me'], accounts:{},
    groups:[{name:'Music',enabled:true,targets:['bio'],terms:['rock']}],
    cryptoTerms:['BTC'], cryptoTargets:['post'], followBaitTerms:[],followBaitTargets:['bio'],
    lastSuccessfulUpdate:1, lastXbangdanUpdate:1, following:{owner:'alice',rows:['guest'],time:123}};
  const restored=parseConfig(JSON.stringify(config));
  assert.equal(restored.values.settings.earlyFilter,true);
  assert.equal(restored.values.settings.liveFollowing,true);
  assert.equal(restored.values.settings.reuseTimeline,true);
  assert.equal(restored.values.settings.registrationEnabled,false);
  assert.equal(restored.values.settings.queueDepth,13);
  assert.deepEqual(restored.values.groups,config.groups);
  assert.deepEqual(restored.following,config.following);
  settings.earlyFilter=false;
  assert.equal(parseConfig(JSON.stringify(config)).values.settings.earlyFilter,false);
  settings.reuseTimeline=false;
  assert.equal(parseConfig(JSON.stringify(config)).values.settings.reuseTimeline,false);
  Object.assign(settings,registrationDefaults,{registrationEnabled:true,registrationMode:'after',
    registrationDate:'2024-02-29',registrationTime:'07:15',registrationMonths:3,registrationYears:2});
  const imported=parseConfig(JSON.stringify(config)).values.settings;
  for(const key of Object.keys(registrationDefaults))assert.equal(imported[key],settings[key]);
  settings.registrationDate='2024-02-31';
  assert.throws(()=>parseConfig(JSON.stringify(config)),/注册时间过滤/);
  settings.registrationDate='2024-02-29';
  settings.liveFollowing='yes';
  assert.throws(()=>parseConfig(JSON.stringify(config)));
});

test('dual-source merge stays incremental, short rank accepted, duplicate/rank disorder rejected', () => {
  const state={rank041:true,accounts:{}};
  const boards=createRankings({store:{state}});
  const list=[['B',100],['A',90]];
  assert.equal(boards.mergeRows('xbluev',[{username:'a'}],1),1);
  assert.equal(boards.mergeRows('xbangdan',validateRank(list,2),2),1);
  assert.equal(boards.mergeRows('xbangdan',validateRank(list,2),3),0);
  assert.equal(state.accounts.a.xbluev.addedAt,1);
  assert.equal(state.accounts.a.xbangdan.lastSeenAt,3);
  assert.equal(validateRank(list,3).length,2);
  assert.throws(()=>validateRank([],3));
  assert.throws(()=>validateRank(list,1));
  assert.throws(()=>validateRank([list[0],['b',90]],2));
  assert.throws(()=>validateRank(list.reverse(),2));
});

test('id-only follow response requires known identity; unknown IDs are ignored', () => {
  const owner=id=>id==='44' ? 'bob' : undefined;
  assert.deepEqual(extractUsers({id_str:'44'},'follow',owner),[{key:'bob',id:'44',following:true}]);
  assert.deepEqual(extractUsers({id_str:'45'},'unfollow',owner),[]);
});
