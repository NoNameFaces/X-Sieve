import { $ } from "../core/util.js";
import { warn } from "../core/alerts.js";

const dockKey='xtf_dock_v5';
function wireDock(button,panel,state){
  const key=dockKey;
  const legacy=String(state.settings.dockPosition||'bottom-right');
  const dock={side:legacy.endsWith('left')?'left':'right',offset:legacy.startsWith('top')?0:1,closed:false};
  try{
    const d=GM_getValue(key,null);
    if(d&&['left','right','top','bottom'].includes(d.side)&&d.offset>=0&&d.offset<=1){
      dock.side=d.side;dock.offset=Number(d.offset);dock.closed=!!d.closed;
    }
  }catch(e){warn('读取停靠位置',e)}
  const persist=()=>{try{GM_setValue(key,{...dock})}catch(e){warn('保存停靠位置',e)}};
  const clamp=(n,limit)=>Math.max(0,Math.min(limit,n));
  const pad=10,gap=10;
  let drag=null,blockClick=false;
  const limits=()=>({x:Math.max(0,innerWidth-button.offsetWidth-2*pad),y:Math.max(0,innerHeight-button.offsetHeight-2*pad)});
  function position(el,x,y){
    el.style.left=Math.round(x)+'px';
    el.style.top=Math.round(y)+'px';
  }
  function layout(){
    if(drag)return;
    const {x,y}=limits();
    const vertical=dock.side==='left'||dock.side==='right';
    const bx=pad+(vertical?(dock.side==='left'?0:x):dock.offset*x);
    const by=pad+(vertical?dock.offset*y:(dock.side==='top'?0:y));
    position(button,bx,by);
    if(panel.hidden)return;
    const bw=button.offsetWidth,bh=button.offsetHeight;
    const narrow=vertical&&innerWidth<380+bw+gap+2*pad;
    panel.style.maxWidth=(innerWidth-2*pad-(narrow&&innerWidth>=375?bw+gap:0))+'px';
    const stack=!vertical||(narrow&&innerWidth<375);
    const above=by-pad-gap,below=innerHeight-by-bh-gap-pad;
    const onTop=above>below;
    const available=stack?Math.max(above,below):innerHeight-2*pad;
    panel.style.maxHeight=Math.min(760,Math.max(150,available))+'px';
    const pw=panel.offsetWidth,ph=panel.offsetHeight;
    const px=stack?bx+bw/2-pw/2:(dock.side==='left'?bx+bw+gap:bx-gap-pw);
    const py=stack?(onTop?by-gap-ph:by+bh+gap):by+bh/2-ph/2;
    position(panel,pad+clamp(px-pad,innerWidth-pw-2*pad),pad+clamp(py-pad,innerHeight-ph-2*pad));
  }
  function display(closed){
    panel.hidden=dock.closed=closed;
    button.setAttribute('aria-expanded',String(!closed));layout();
  }
  button.title='点击开关面板 · 拖动后自动贴边';
  button.setAttribute('aria-controls',panel.id);
  display(dock.closed);
  button.addEventListener('click',e=>{
    if(e.detail&&blockClick){blockClick=false;return}
    display(!panel.hidden);persist();
  });
  $('min').onclick=()=>{display(true);persist();button.focus({preventScroll:true})};
  for(const handle of [button,$('drag')]){
    handle.addEventListener('pointerdown',e=>{
      if(!e.isPrimary||e.button!==0||drag)return;
      // Moving the handle can expose a link underneath the starting point.
      // Keep native mouse dragging from taking over the captured pointer.
      if(e.pointerType==='mouse' && e.cancelable)e.preventDefault();
      blockClick=false;
      drag={id:e.pointerId,startX:e.clientX,startY:e.clientY,btn:button.getBoundingClientRect(),box:panel.getBoundingClientRect(),moved:false};
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointermove',e=>{
      if(!drag||e.pointerId!==drag.id)return;
      const dx=e.clientX-drag.startX,dy=e.clientY-drag.startY;
      if(!drag.moved&&Math.hypot(dx,dy)<5)return;
      drag.moved=true;
      const {btn,box}=drag,{x,y}=limits();
      position(button,pad+clamp(btn.left+dx-pad,x),pad+clamp(btn.top+dy-pad,y));
      if(!panel.hidden)position(panel,clamp(box.left+dx,innerWidth-box.width),clamp(box.top+dy,innerHeight-box.height));
    });
    const end=e=>{
      if(!drag||drag.id!==e.pointerId)return;
      const moved=drag.moved;
      drag=null;
      if(!moved)return;
      blockClick=true;
      if(e.type==='pointerup'){
        const {x,y}=limits();
        const left=clamp((handle===button?button.offsetLeft:e.clientX-button.offsetWidth/2)-pad,x);
        const top=clamp((handle===button?button.offsetTop:e.clientY-button.offsetHeight/2)-pad,y);
        const distances={left,right:x-left,top,bottom:y-top};
        dock.side=Object.keys(distances).sort((a,b)=>distances[a]-distances[b])[0];
        dock.offset=['left','right'].includes(dock.side)?top/(y||1):left/(x||1);
        persist();
      }
      layout();
    };
    for(const type of ['pointerup','pointercancel','lostpointercapture'])handle.addEventListener(type,end);
  }
  window.addEventListener('resize',layout);
  new ResizeObserver(layout).observe(panel);
  return {read:()=>({...dock}),restore:value=>{Object.assign(dock,value);display(dock.closed)}};
}

export { dockKey, wireDock };
