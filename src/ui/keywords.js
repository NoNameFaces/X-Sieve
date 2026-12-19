import { $, norm, parseTerms, download } from "../core/util.js";
import { bind } from "./base.js";
import { fieldNames, groupTargets, readTargets } from "../rules/keywords.js";

function createEditor(mark) {
  const fieldsOf=card=>[...card.querySelectorAll('[data-field]:checked')].map(el=>el.value);
  const builtinFields=()=>({
    cryptoTargets:fieldsOf($('crypto').closest('.xtf-group')),
    followBaitTargets:fieldsOf($('follow').closest('.xtf-group'))
  });
  function editor(g,kind='',open=false) {
    const card=document.createElement('details');
    card.className='xtf-group';
    card.dataset.kind=kind;
    card.open=open;
    card.innerHTML=`<summary><span></span><small></small></summary>
      <div class="xtf-edit">
      <label class="xtf-line">启用此组<input aria-label="启用此组" role="switch" class="group-enabled" type="checkbox"></label>
      ${kind?'':'<input class="group-name" type="text" aria-label="分组名称" maxlength="40" placeholder="分组名称，如 NSFW">'}
      <small>检测范围 · 可多选</small>
      <div class="xtf-targets" role="group" aria-label="检测范围">
        ${Object.entries(fieldNames).map(([key,label])=>`<label><input type="checkbox" value="${key}" data-field="${key}">${label}</label>`).join('')}
      </div>
      <textarea aria-label="屏蔽词" class="xtf-terms" placeholder="输入关键词，每行一个"></textarea>
      <div class="xtf-row"><button class="xtf-single">导入本组</button>${kind?'':'<button class="xtf-delete">删除分组</button>'}</div>
      </div>`;
    const q=selector=>card.querySelector(selector);
    const name=q('.group-name'),box=q('textarea'),flag=q('.group-enabled');
    flag.checked=g.enabled;
    box.value=g.terms.join('\n');
    if(kind){
      flag.id='xtf-'+kind;box.id=flag.id+'-terms';
    }else{
      name.value=g.name;
    }
    for(const input of card.querySelectorAll('[data-field]'))input.checked=g.targets.includes(input.value);
    q('[data-field=name]').parentElement.title='昵称和 @用户名';
    const sync=()=>{
      q('summary span').textContent=kind?g.name:name.value.trim()||'新分组';
      q('summary small').textContent=!flag.checked?'已停用':!fieldsOf(card).length?'未选范围':parseTerms(box.value).length+' 词';
    };
    card.addEventListener('input',sync);
    sync();
    bind(q('.xtf-single'),'click','导入本组',()=>pick(card));
    if(!kind)bind(q('.xtf-delete'),'click','删除分组',()=>{
      if((!box.value.trim()&&!name.value.trim())||confirm('删除此分组？保存后生效。')){
        card.remove();mark();
      }
    });
    $('groups').append(card);
    return card;
  }
  function showGroups(data){
    $('groups').replaceChildren();
    editor({name:'加密货币',targets:data.cryptoTargets,terms:data.cryptoTerms,enabled:data.settings.cryptoEnabled},'crypto');
    editor({name:'互关 / 引流',targets:data.followBaitTargets,terms:data.followBaitTerms,enabled:data.settings.followBaitEnabled},'follow');
    data.groups.forEach(g=>editor(g));
  }
  function readGroups(){
    const names=new Set();
    const groups=[...$('groups').children].filter(c=>!c.dataset.kind).map(card=>{
      const name=card.querySelector('.group-name').value.trim();
      if(!name||names.has(norm(name))){
        $('rules').open=card.open=true;
        card.querySelector('.group-name').focus();
        throw Error('分组名不能为空或重复');
      }
      names.add(norm(name));
      return {name,targets:fieldsOf(card),enabled:card.querySelector('.group-enabled').checked,
        terms:parseTerms(card.querySelector('textarea').value)};
    });
    return {groups,...builtinFields(),cryptoTerms:parseTerms($('crypto-terms').value),followBaitTerms:parseTerms($('follow-terms').value),
      settings:{cryptoEnabled:$('crypto').checked,followBaitEnabled:$('follow').checked}};
  }
  bind($('add'),'click','新增分组',()=>{
    const card=editor({name:'',targets:['post'],terms:[],enabled:true},'',true);
    card.querySelector('.group-name').focus({preventScroll:true});
    card.scrollIntoView({block:'nearest'});mark();
  });
  let target=null;
  function pick(card){
    target=card;
    const file=$('terms-file');file.value='';file.accept=card?'.txt,.csv,.json':'.json';file.click();
  }
  const termsFrom=arr=>{
    if(!Array.isArray(arr)||arr.some(t=>typeof t!=='string'))throw Error('关键词需要是文本列表');
    return parseTerms(arr.join('\n'));
  };
  bind($('import-terms'),'click','导入词库',()=>pick(null));
  bind($('terms-file'),'change','导入关键词',async e=>{
    const file=e.target.files[0];if(!file)return;
    const card=target;
    const text=(await file.text()).trim();
    if(card){
      const box=card.querySelector('textarea');
      const incoming=/\.json$/i.test(file.name)?termsFrom(JSON.parse(text)):parseTerms(text);
      if(!incoming.length)throw Error('未找到关键词');
      box.value=parseTerms([box.value,...incoming].join('\n')).join('\n');
      box.dispatchEvent(new Event('input',{bubbles:true}));
    }else{
      const data=JSON.parse(text);
      if(!data||(!data.cryptoTerms&&!data.followBaitTerms&&!data.groups)) throw Error('请选择导出的词库 JSON');
      const current={...builtinFields(),cryptoTerms:parseTerms($('crypto-terms').value),followBaitTerms:parseTerms($('follow-terms').value),
        settings:{cryptoEnabled:$('crypto').checked,followBaitEnabled:$('follow').checked}};
      if(data.groups===undefined)current.groups=readGroups().groups;
      const groups=data.groups===undefined?current.groups:data.groups.map(g=>{
        if(typeof g.name!=='string'||!g.name.trim()||g.name.length>40) throw Error('分组名或范围无效');
        return {name:g.name.trim(),enabled:g.enabled!==false,targets:groupTargets(g),terms:termsFrom(g.terms)};
      });
      const incoming={groups,settings:{...current.settings},
        cryptoTargets:readTargets(data.cryptoTargets,current.cryptoTargets),
        followBaitTargets:readTargets(data.followBaitTargets,current.followBaitTargets),
        cryptoTerms:termsFrom(data.cryptoTerms??current.cryptoTerms),
        followBaitTerms:termsFrom(data.followBaitTerms??current.followBaitTerms)};
      for(const k of Object.keys(incoming.settings))if(typeof data.settings?.[k]==='boolean')incoming.settings[k]=data.settings[k];
      if(!confirm('用文件中的分组替换对应词库？保存前不会生效。'))return;
      showGroups(incoming);mark();
    }
  });
  bind($('export-terms'),'click','导出词库',()=>download('x-timeline-filter-keywords.json',{...readGroups(),exportedAt:new Date().toISOString()}));
  return { showGroups, readGroups };
}

export { createEditor };
