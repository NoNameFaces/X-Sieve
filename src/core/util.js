const delay = ms => new Promise(r=>setTimeout(r,ms));
const norm = s => String(s || '').normalize('NFKC').toLowerCase();
const accountKey = handle => norm(handle).replace(/^@/, '');
function parseTerms(value) {
  return [...new Set(String(value || '').split(/[\r\n,，;；]+/).map(x => x.trim()).filter(Boolean))];
}
const $ = id=>document.getElementById('xtf-'+id);

function download(name, value) {
  const csv=name.endsWith('.csv');
  const data=csv ? '\ufeff'+value.map(row=>row.map(cell=>{
    let s=String(cell??'');
    if(/^\s*[=+@-]/.test(s)) s="'"+s;
    return '"'+s.replace(/"/g,'""')+'"';
  }).join(',')).join('\r\n') : JSON.stringify(value,null,2);
  const blob=new Blob([data],{type:(csv?'text/csv':'application/json')+';charset=utf-8'});
  const link=document.createElement('a');
  link.href=URL.createObjectURL(blob);
  link.download=name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}


export { delay, norm, accountKey, parseTerms, $, download };
