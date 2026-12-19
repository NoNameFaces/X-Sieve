import { $ } from "../core/util.js";
import { warn } from "../core/alerts.js";

let noteTimer;
function note(message){
  clearTimeout(noteTimer);
  $('note').textContent=message;
  noteTimer=setTimeout(()=>$('note').textContent='',4300);
}
function bind(el,type,where,fn){
  el.addEventListener(type,async event=>{
    try{await fn(event)}catch(e){warn(where,e)}
  });
}
function clearNote() { clearTimeout(noteTimer); }

export { note, bind, clearNote };
