import { norm } from "../core/util.js";

const fieldNames={name:'名称',post:'正文',bio:'简介'};
const legacyTargets={post:['post'],profile:['name','bio'],both:['name','post','bio']};
const validTargets=a=>Array.isArray(a)&&a.every(v=>typeof v==='string'&&Object.hasOwn(fieldNames,v));
function readTargets(input,fallback) {
  const a=input===undefined?fallback:input;
  if(!validTargets(a))throw Error('屏蔽词的匹配范围无效');
  return Object.keys(fieldNames).filter(k=>a.includes(k));
}
const groupTargets=g=>readTargets(g.targets,legacyTargets[g.scope]);
const defaultCrypto=['name','bio'],defaultFollow=['name','post'];
const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Build one index per field. A keyword shared by multiple groups is tested once per field.
function compileRules(state) {
  const index={name:new Map(),post:new Map(),bio:new Map()};
  const groups=[
    {name:'加密货币',terms:state.cryptoTerms,targets:state.cryptoTargets,enabled:state.settings.cryptoEnabled},
    {name:'互关 / 引流',terms:state.followBaitTerms,targets:state.followBaitTargets,enabled:state.settings.followBaitEnabled},
    ...state.groups
  ];
  for(const g of groups){
    if(!g.enabled)continue;
    for(const key of g.targets){
      const map=index[key];
      for(const rawTerm of g.terms){
        const term=norm(rawTerm).trim();
        if(!term)continue;
        if(!map.has(term)){
          const pattern=/^[a-z0-9 ._-]+$/.test(term)?
            new RegExp('(^|[^a-z0-9])'+escapeRegExp(term)+'($|[^a-z0-9])'):null;
          map.set(term,{pattern,owners:new Map()});
        }
        map.get(term).owners.set(g,String(rawTerm));
      }
    }
  }
  return index;
}
function checkField(rules,field,value,reasons) {
  if(!value || !rules[field].size)return;
  const text=norm(value),hits=new Map();
  for(const [term,entry] of rules[field]){
    if(!(entry.pattern ? entry.pattern.test(text) : text.includes(term)))continue;
    for(const [g,rawTerm] of entry.owners){
      if(!hits.has(g))hits.set(g,[]);
      const list=hits.get(g);
      if(list.length<8)list.push(rawTerm);
    }
  }
  for(const [g,list] of hits)reasons.push(g.name+' · '+fieldNames[field]+'：'+list.join('、'));
}

export { compileRules, checkField, fieldNames, legacyTargets, validTargets, readTargets, groupTargets, defaultCrypto, defaultFollow };
