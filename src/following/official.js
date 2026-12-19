// Optional, explicitly invoked X API v2 client. The default importer never
// uses this client. Never put the user's OAuth token in the page, GM storage,
// URLs, progress reports, exported configuration or error messages.
const root='https://api.x.com/2/users/';
const handle=value=>typeof value==='string' && /^\w{1,15}$/.test(value) ? value.toLowerCase() : '';
const id=value=>typeof value==='string' && /^\d{1,19}$/.test(value) ? value : '';

function chooseTokenFile() {
  // Keep the picker detached. Its file and change event do not enter the
  // website's document, including form listeners and configuration trackers.
  const picker=document.createElement('input');
  picker.type='file';
  picker.accept='.txt,text/plain';
  return new Promise(resolve=>{
    picker.oncancel=()=>resolve(null);
    picker.onchange=()=>{
      const file=picker.files?.[0];
      picker.value='';
      resolve(file||null);
    };
    picker.click();
  });
}
async function readToken(file){
  if(!file || !file.size || file.size>8192)throw Error('请选择只含 OAuth 2.0 用户访问令牌的 TXT 文件');
  let value;
  try{value=(await file.text()).trim().replace(/^Bearer[ \t]+/i,'')}
  catch{throw Error('无法读取令牌文件')}
  if(!/^[A-Za-z0-9._~+/%=-]{10,8192}$/.test(value))throw Error('令牌格式有误，请使用仅含一行用户访问令牌的 TXT 文件');
  return value;
}

function statusError(status) {
  const hint={
    401:'令牌已失效或不是 OAuth 2.0 用户访问令牌',
    402:'请检查开发者账户的 API 额度',
    403:'请检查用户授权和 follows.read、users.read、tweet.read 权限',
    429:'请求受限，已停止同步，请稍后再试'
  };
  const code=Number.isInteger(status)&&status>=100&&status<600?status:0;
  return 'X 官方 API'+(code?' HTTP '+code:'')+' · '+(hint[code]||'读取失败，原名单保留');
}

// Return only parsed JSON or a fixed error. Never log a transport exception,
// request headers, an error body, a URL with a cursor, or any token material.
function readJSON(path,token,signal) {
  if(!/^(?:me|\d{1,19}\/following)\?/.test(path))throw Error('关注 API 路径无效');
  const url=root+path;
  return new Promise((resolve,reject)=>{
    let req,done=false;
    function settle(error,value) {
      if(done)return;
      done=true;
      clearTimeout(timer);
      signal.removeEventListener('abort',stop);
      if(error)reject(Error(error));else resolve(value);
    }
    function stop(){
      settle(signal.aborted?'同步已取消':'X 官方 API 请求超时，原名单保留');
      try{req?.abort?.()}catch{ /* The callback is already detached. */ }
    }
    const timer=setTimeout(stop,30000);
    if(signal.aborted){stop();return}
    signal.addEventListener('abort',stop,{once:true});
    try{
      req=GM_xmlhttpRequest({
        method:'GET',url,anonymous:true,redirect:'error',timeout:25000,responseType:'text',
        headers:{Accept:'application/json',Authorization:'Bearer '+token},
        onload:r=>{
          if(done)return;
          if(r.status!==200){settle(statusError(r.status));return}
          if(r.finalUrl && r.finalUrl!==url){settle('X 官方 API 地址发生变化，已停止同步');return}
          try{
            const raw=r.responseText??r.response;
            if(typeof raw!=='string' || raw.length>6*1024*1024)throw Error();
            const response=JSON.parse(raw);
            if(!response || typeof response!=='object' || Array.isArray(response))throw Error();
            settle(null,response);
          }catch{settle('X 官方 API 返回格式异常，原名单保留')}
        },
        onerror:()=>settle('无法连接 X 官方 API，请检查网络和油猴权限'),
        onabort:()=>settle('X 官方 API 请求中断'),
        ontimeout:()=>settle('X 官方 API 请求超时')
      });
    }catch{settle('X 官方 API 请求未能启动，请检查油猴权限')}
  });
}

async function readFollowingV2(owner,get,progress=()=>{}) {
  const me=await get('me?user.fields=public_metrics');
  const actor=me?.data,expected=actor?.public_metrics?.following_count;
  const account=id(actor?.id);
  if(me?.errors?.length || !account || !Number.isSafeInteger(expected) || expected<0)
    throw Error('未能从 X 官方 API 核对账号与关注数，未覆盖原名单');
  if(handle(actor.username)!==owner)
    throw Error('授权账号与当前登录的 X 账号不一致，已停止同步');
  const names=new Map(),accounts=new Map(),cursors=new Set();
  let cursor='',pages=0;
  while(expected>0){
    if(++pages>expected+1)throw Error('关注分页超出预期，原名单保留');
    progress(pages,names.size,expected);
    const page=await get(account+'/following?max_results=1000&user.fields=username'+
      (cursor?'&pagination_token='+encodeURIComponent(cursor):''));
    const rows=page?.data??[],meta=page?.meta;
    if(!Array.isArray(rows)||!meta||meta.result_count!==rows.length||rows.length>1000||page.errors?.length)
      throw Error('关注分页返回异常，原名单保留');
    const before=names.size;
    for(const row of rows){
      const key=handle(row?.username),uid=id(row?.id);
      if(!key || !uid || key===owner || uid===account ||
         (names.has(key) && names.get(key)!==uid) || (accounts.has(uid) && accounts.get(uid)!==key))
        throw Error('关注列表中有无法确认的账号，原名单保留');
      names.set(key,uid);accounts.set(uid,key);
    }
    if(names.size>expected)throw Error('关注人数已变化，原名单保留');
    const next=meta.next_token;
    if(next==null || next==='')break;
    if(typeof next!=='string' || next.length>4096 || cursors.has(next) || before===names.size)
      throw Error('关注分页没有进展，已停止请求，原名单保留');
    cursors.add(next);
    cursor=next;
  }
  if(expected && !names.size)throw Error('未读到已关注账号，原名单保留');
  return {source:'official',rows:[...names.keys()],expected,partial:names.size<expected};
}

async function syncViaAPI(file,owner,signal,guard,progress,metrics) {
  const token=await readToken(file);
  return readFollowingV2(owner,async path=>{
    guard();
    metrics.count('followApiRequests');
    const data=await readJSON(path,token,signal);
    guard();
    return data;
  },progress);
}

export { chooseTokenFile, readFollowingV2, syncViaAPI };
