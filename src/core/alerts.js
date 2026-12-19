import { delay } from "./util.js";

const warnings=new Map();
const errorKey='xtf_error_log_v5';
const errors=[];
function readErrors() {
  try {
    const saved = GM_getValue(errorKey,[]);
    if (Array.isArray(saved)) errors.push(...saved.slice(0,500));
  } catch (e) { console.error('[XTF]',e); }
}
const soundKey='xtf_chime_time_09';
let audio=null, alertPrefs=null, lastChime=-Infinity;
function primeAudio(){
  try{
    if(!audio||audio.state==='closed')audio=new AudioContext();
    if(audio.state==='suspended')audio.resume().catch(()=>{});
  }catch{audio=null}
}
function listenAudio(){
  const activate=()=>{
    if(alertPrefs?.errorSound && alertPrefs.soundVolume>0 && audio?.state!=='running')primeAudio();
  };
  for(const event of ['click','keydown','pointerup'])document.addEventListener(event,activate,true);
}
// A short sine chime with a smooth attack and a fading overtone. Never queue stale errors.
async function chime(volume,preview=false){
  try{
    if(!volume)return '音量为 0';
    if(preview)primeAudio();
    if(audio?.state==='suspended'&&preview)await Promise.race([audio.resume(),delay(350)]);
    if(audio?.state!=='running')return '请先点击网页允许播放';
    const play=()=>{
      const now=Date.now();
      const previous=Math.max(lastChime,Number(GM_getValue(soundKey,0))||0);
      if(now-previous<10000)return '请在 '+Math.ceil((10000-now+previous)/1000)+' 秒后再试听';
      if(!preview&&!alertPrefs?.errorSound)return '';
      lastChime=now;
      GM_setValue(soundKey,now);
      const t=audio.currentTime+0.01;
      for(const [hz,strength] of [[523.25,1],[784,0.28]]){
        const osc=audio.createOscillator(),gain=audio.createGain();
        osc.type='sine';osc.frequency.value=hz;
        gain.gain.setValueAtTime(0,t);
        gain.gain.linearRampToValueAtTime(0.14*strength*volume/100,t+0.035);
        gain.gain.exponentialRampToValueAtTime(0.00001,t+0.53);
        osc.connect(gain);gain.connect(audio.destination);
        osc.onended=()=>{osc.disconnect();gain.disconnect()};
        osc.start(t);osc.stop(t+0.55);
      }
      return '已试听';
    };
    return navigator.locks?.request?await navigator.locks.request(soundKey,play):play();
  }catch{return '浏览器未允许播放'}
}
function warn(where,e){
  const msg=where+' · '+(e?.message||String(e));

  if(!document.body){document.addEventListener('DOMContentLoaded',()=>warn(where,e),{once:true});return}
  if(warnings.has(msg)&&Date.now()-warnings.get(msg)<60000)return;
  warnings.set(msg,Date.now());
  if(alertPrefs?.errorSound)void chime(alertPrefs.soundVolume);
  if(warnings.size>500)warnings.delete(warnings.keys().next().value);
  errors.unshift({time:new Date().toISOString(),where,message:String(e?.message||e).slice(0,1500)});
  errors.length=Math.min(errors.length,500);
  try{GM_setValue(errorKey,errors)}catch(err){console.error('[XTF]',err)}
  document.getElementById('xtf-alert')?.remove();
  const box=document.createElement('div');
  box.style.cssText='position:fixed;right:16px;top:18px;z-index:2147483647;max-width:330px;padding:14px;background:#29171b;color:white;border:1px solid #f4212e;border-radius:14px;cursor:pointer';
  box.id='xtf-alert';box.role='alert';box.textContent='X 过滤器 · '+msg+'  ×';
  box.onclick=()=>box.remove();document.body.append(box);setTimeout(()=>box.remove(),9000);
}
function setAlertPrefs(settings) { alertPrefs = settings; }

export { readErrors, warn, chime, errors, primeAudio, listenAudio, setAlertPrefs };
