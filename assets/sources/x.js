/* X 推荐与搜索需登录。公开订阅保留单独的匿名读取路径。 */
(function(){
  'use strict';
  const HOME='https://x.com';
  const FAIL='站点接口已变化，请稍后重试';
  let bootstrap;
  let preferBrowser=false;
  const BROWSER_FALLBACK_CODES=new Set(['NETWORK','CONNECTION','TIMEOUT','RECEIVE_TIMEOUT','CLOUDFLARE']);
  function urlHost(raw){try{return new URL(raw).host;}catch{return '';}}
  function browserOptions(opts={}){
    const headers={};
    for(const [k,v] of Object.entries(opts.headers||{})){
      const low=k.toLowerCase();
      if(low==='cookie'||low==='referer'||low==='proxy-authorization')continue;
      if(low==='authorization'&&!String(v||'').startsWith('Bearer '))continue;
      headers[k]=v;
    }
    if(!Object.keys(headers).some(k=>k.toLowerCase()==='accept'))headers.Accept='*/*';
    return {...opts,mode:'browser',headers};
  }
  async function xHttpGet(source,url,opts={}){
    if(preferBrowser){
      return await source.http.get(url,browserOptions(opts));
    }
    try{
      return await source.http.get(url,opts);
    }catch(err){
      if(!BROWSER_FALLBACK_CODES.has(err?.code))throw err;
      try{
        const res=await source.http.get(url,browserOptions(opts));
        preferBrowser=true;
        return res;
      }catch(browserErr){
        if(browserErr?.code==='UNSUPPORTED')throw err;
        const bCode=browserErr?.code||'NETWORK';
        const bMsg=browserErr?.message&&browserErr.message!==bCode?browserErr.message:bCode;
        const nReason=err?.diagnostics?.reason||err?.code||'ERR';
        throw Park.error(bCode,bMsg+' [browser '+urlHost(url)+'; native:'+nReason+']',{diagnostics:browserErr?.diagnostics});
      }
    }
  }
  async function xHttpText(source,url,opts={}){
    const res=await xHttpGet(source,url,opts);
    if(!res.ok)throw Park.error(res.status===429?'BLOCKED':'NETWORK','请求失败（HTTP '+res.status+' '+urlHost(url)+'）');
    return String(res.body||'');
  }
  function normalize(input){
    let s=String(input||'').trim();
    if(/^community:[1-9]\d{0,24}$/.test(s))return {id:s,label:s,kind:'community'};
    if(/^https?:\/\//i.test(s)){
      const u=new URL(s);
      if(u.protocol!=='https:'||!['x.com','www.x.com','twitter.com','www.twitter.com'].includes(u.hostname)||u.username||u.password) throw Park.error('CONFIG','订阅目标无效');
      const parts=u.pathname.split('/').filter(Boolean);
      if(parts.length===3&&parts[0]==='i'&&parts[1]==='communities'&&/^[1-9]\d{0,24}$/.test(parts[2]))return {id:'community:'+parts[2],label:'community:'+parts[2],kind:'community'};
      if(parts.length>2||(parts.length===2&&!['media','with_replies'].includes(parts[1])))throw Park.error('CONFIG','订阅目标无效');
      s=parts[0]||'';
    }
    s=s.replace(/^@/,'').toLowerCase();
    if(!/^[a-z0-9_]{1,15}$/.test(s)||['home','explore','i','settings','search'].includes(s)) throw Park.error('CONFIG','订阅目标无效');
    return {id:s,label:'@'+s};
  }
  function walk(v,p){let out=[];if(v&&typeof v==='object'){if(p(v))out.push(v);for(const x of Object.values(v))out.push(...walk(x,p));}return out;}
  function initialState(html){
    const marker=/(?:window\.)?__INITIAL_STATE__\s*=\s*/.exec(html);
    if(!marker)throw Park.error('PARSE',FAIL);
    const start=marker.index+marker[0].length;let depth=0,quote=false,escape=false;
    for(let i=start;i<html.length;i++){const c=html[i];if(quote){if(escape)escape=false;else if(c==='\\')escape=true;else if(c==='"')quote=false;}else{if(c==='"')quote=true;else if(c==='{')depth++;else if(c==='}'&&--depth===0)return JSON.parse(html.slice(start,i+1));}}
    throw Park.error('PARSE',FAIL);
  }
  const XWEB_ROUTES={
    HomeTimeline:['/home'],
    SearchByRawQuery:['/search'],
    UserTweets:['/$username/_profile/','/$username/_profile/all'],
    UserOriginalsTimeline:['/$username/_profile/'],
    followingQuery:['/$username/_followers/following'],
    TweetResultByRestId:['/$username/status/$id/'],
    CachedFocalTweetQuery:['/$username/status/$id/'],
    CommunityByRestId:['/i/communities/$communityId/_community/'],
    communityTimelineRankedQuery:['/i/communities/$communityId/_community/'],
    communitiesMembershipsQuery:['/$username/communities/_communities/memberships'],
  };

  function routeChunkUrls(dynamicJs,baseUrl,routes){
    const urls=new Set();
    for(const route of routes){
      let pos=0;
      const needle='`'+route+'`';
      while((pos=dynamicJs.indexOf(needle,pos))>=0){
        const slice=dynamicJs.slice(Math.max(0,pos-300),Math.min(dynamicJs.length,pos+350));
        for(const m of slice.matchAll(/import\(\s*["'\x60](\.\/[\w.-]+\.js)["'\x60]\s*\)/g)){
          urls.add(new URL(m[1],baseUrl).href);
        }
        pos+=needle.length;
      }
    }
    return [...urls];
  }

  function directJsImports(jsText,baseUrl){
    const out=[];
    for(const m of jsText.matchAll(/\bfrom\s*["'\x60](\.\/[\w.-]+\.js)["'\x60]/g)){
      const rel=m[1];
      if(/vendor|startup/.test(rel))continue;
      out.push(new URL(rel,baseUrl).href);
    }
    return [...new Set(out)];
  }

  function registerOperations(state, text){
    // Relay metadata contains the operation kind as well as the persisted ID.
    const registry=/\bid\s*:\s*[\x60"']([\w-]{4,128})[\x60"']\s*,\s*metadata\s*:\s*\{[^{}]{0,256}\}\s*,\s*name\s*:\s*[\x60"'](\w+)[\x60"']\s*,\s*operationKind\s*:\s*[\x60"'](query|mutation)[\x60"']/g;
    for(const match of text.matchAll(registry)){
      const [,id,name,kind]=match;
      const tail=text.slice(match.index+match[0].length,match.index+match[0].length+4096);
      const providers=/^\s*,\s*text\s*:\s*null\s*,\s*providedVariables\s*:\s*\{([^{}]+)\}/.exec(tail);
      const flags=providers?.[1].match(/__relay_internal__pv__\w+(?=\s*:)/g)||[];
      state.operations.set(name,{id,kind,flags});
    }
  }

  function clientAssets(entry,url){
    // Vite records route dependencies by index. Keep those and static imports
    // ahead of unrelated routes, which can exceed the browsing time budget.
    const paths=new Set();
    function add(path){
      if(/^(?:\.\/)?(?:assets\/)?[\w.-]+\.js$/.test(path))paths.add(new URL(path,url).href);
    }
    const manifest=/\.f\s*=\s*(\[[^\]]+\])/.exec(entry);
    const home=/preloadSavedHomeTabFirstPage[\s\S]{0,512}?__vite__mapDeps\(\[([\d,\s]+)\]/.exec(entry);
    if(manifest&&home){
      let assets;
      try{assets=JSON.parse(manifest[1]);}catch{assets=[];}
      for(const index of home[1].split(','))add(assets[Number(index)]);
    }
    for(const match of entry.matchAll(/\bfrom\s*["'\x60]([^"'\x60]+\.js)["'\x60]/g))add(match[1]);
    for(const match of entry.matchAll(/["'\x60]((?:\.\/)?(?:assets\/)?[\w.-]+\.js)["'\x60]/g)){
      add(match[1]);
      if(paths.size>=256)break;
    }
    return [...paths];
  }

  function webClient(html){
    const text=html.replace(/\\(["/])/g,'$1');
    const entry=/\/\/abs\.twimg\.com\/x-web\/(?:[\w-]+\/)*entry-client-([\w-]+)\.js\b/.exec(text);
    if(!entry)return null;
    if(entry[1].startsWith('logged-out-'))throw Park.error('LOGIN_REQUIRED','登录信息无效，请重新登录 (xweb_logged_out)');
    const client=/\b(AAAAAAAA[A-Za-z0-9%_-]{50,180})\b/.exec(text);
    if(!client)throw Park.error('PARSE',FAIL);
    const state={
      time:Date.now(), entry:'https:'+entry[0], operations:new Map(), assets:null,
      scanned:new Set(), dynamicJs:null, dynamicUrl:null, startupUrl:null,
      bearer:decodeURIComponent(client[1]),
      screenName:/"screen_name"\s*:\s*"([A-Za-z0-9_]{1,15})"/.exec(text)?.[1]
    };
    registerOperations(state,text);
    const early=/\/graphql\/([\w-]+)\/earlyActiveUserRequestQuery\b/.exec(text);
    const inline=/"(?:id|queryId)"\s*:\s*"([\w-]+)"[^{}]{0,120}"(?:name|operationName)"\s*:\s*"earlyActiveUserRequestQuery"/.exec(text);
    if(early||inline)state.operations.set('earlyActiveUserRequestQuery',{id:(early||inline)[1],kind:'query'});
    return state;
  }

  async function scanChunk(source,state,url){
    if(!url)return '';
    if(state.scanned.has(url))return url===state.dynamicUrl?(state.dynamicJs||''):'';
    state.scanned.add(url);
    const body=await xHttpText(source,url);
    if(url===state.dynamicUrl)state.dynamicJs=body;
    if(body.length<=4*1024*1024)registerOperations(state,body);
    return body;
  }

  async function resolveOperation(source,state,name){
    if(state.operations.has(name))return state.operations.get(name);
    if(state.loading)await state.loading;
    if(state.operations.has(name))return state.operations.get(name);
    state.loading=(async()=>{
      if(!state.assets){
        const entry=await xHttpText(source,state.entry);
        registerOperations(state,entry);
        state.assets=clientAssets(entry,state.entry);
        const startups=[...new Set([...entry.matchAll(/(?:\.\/)?assets\/startup[^"'\x60]+\.js/g)].map(m=>new URL(m[0],state.entry).href))];
        state.dynamicUrl=startups.find(u=>u.includes('startup-dynamic-'))||null;
        state.startupUrl=startups.find(u=>!u.includes('startup-dynamic-')&&!u.includes('startup-vendor-'))||null;
      }
      if(state.operations.has(name))return;
      // 1. HomeTimeline 优先直接读 preloadSavedHomeTabFirstPage 对应的极小 chunk（仅 ~14KB）。
      if(name==='HomeTimeline'&&state.assets.length){
        const first=state.assets.slice(0,3);
        await Promise.allSettled(first.map(u=>scanChunk(source,state,u)));
        if(state.operations.has(name))return;
      }
      // 2. viewerQuery / UserByScreenName 等全局操作位于 startup 主包中。
      if(['viewerQuery','UserByScreenName'].includes(name)&&state.startupUrl){
        await scanChunk(source,state,state.startupUrl);
        if(state.operations.has(name))return;
      }
      // 3. 按 TanStack Router 路由精准定位目标 chunk 及 1 跳依赖（SearchByRawQuery、UserTweets、followingQuery、TweetResultByRestId、Communities）。
      const routes=XWEB_ROUTES[name];
      if(routes&&state.dynamicUrl){
        if(!state.dynamicJs){
          state.dynamicJs=await scanChunk(source,state,state.dynamicUrl);
        }
        if(state.operations.has(name))return;
        const routeChunks=routeChunkUrls(state.dynamicJs,state.dynamicUrl,routes);
        for(const chunkUrl of routeChunks){
          const body=await scanChunk(source,state,chunkUrl);
          if(state.operations.has(name))return;
          const subs=directJsImports(body,chunkUrl);
          for(let i=0;i<subs.length&&!state.operations.has(name);i+=3){
            await Promise.allSettled(subs.slice(i,i+3).map(u=>scanChunk(source,state,u)));
          }
          if(state.operations.has(name))return;
        }
      }
      // 4. 兜底：若路由名变化，回退 startup 主包 + entry 静态资源扫描。
      if(!state.operations.has(name)&&state.startupUrl&&!state.scanned.has(state.startupUrl)){
        await scanChunk(source,state,state.startupUrl);
      }
      let budget=12;
      while(!state.operations.has(name)&&state.assets.length&&budget>0){
        const batch=state.assets.splice(0,3).filter(u=>!u.includes('vendor')&&!state.scanned.has(u));
        if(!batch.length)continue;
        const scripts=await Promise.allSettled(batch.map(u=>scanChunk(source,state,u)));
        if(scripts.every(script=>script.status==='rejected'))throw scripts[0].reason;
        budget-=batch.length;
      }
    })();
    try{await state.loading;}finally{state.loading=null;}
    const operation=state.operations.get(name);
    if(!operation)throw Park.error('PARSE',FAIL);
    return operation;
  }

  function findMainScript(html, doc){
    const fromDom=Array.from(doc.querySelectorAll('script[src]')).map(n=>n.getAttribute('src')).filter(s=>{try{const u=new URL(s);return u.protocol==='https:'&&u.hostname==='abs.twimg.com'&&u.pathname.includes('/main.');}catch{return false;}});
    if(fromDom.length>0)return fromDom.find(s=>!s.includes('legacy'))||fromDom[0];
    const fromRegex=[...String(html||'').matchAll(/https:\/\/abs\.twimg\.com\/[^"'\s<>]+\/main\.[^"'\s<>]+\.js/gi)].map(m=>m[0]);
    if(fromRegex.length>0)return fromRegex.find(s=>!s.includes('legacy'))||fromRegex[0];
    return null;
  }
  function extractInitialUser(state, html){
    try{
      const users=state?.entities?.users?.entities;
      const uid=state?.session?.user_id||state?.session?.userId;
      if(uid&&users&&users[uid]&&users[uid].screen_name){
        return {rest_id:String(uid),screen_name:String(users[uid].screen_name)};
      }
      if(users&&typeof users==='object'){
        for(const [id,u] of Object.entries(users)){
          if(u&&u.screen_name&&/^[1-9]\d*$/.test(String(id))){
            return {rest_id:String(id),screen_name:String(u.screen_name)};
          }
        }
      }
    }catch(_){}
    const sn=/"screen_name"\s*:\s*"([A-Za-z0-9_]{1,15})"/.exec(String(html||''))?.[1];
    const id=/"user_id"\s*:\s*"([1-9]\d{4,24})"/.exec(String(html||''))?.[1];
    if(sn&&id)return {rest_id:id,screen_name:sn};
    return null;
  }
  async function fetchHomeDocument(source){
    const looksLoggedOut=res=>!res.ok||/entry-client-logged-out-/.test(String(res.body||''))||
      (!/abs\.twimg\.com\/x-web\/(?:[\w-]+\/)*entry-client-/.test(String(res.body||''))&&!/abs\.twimg\.com\/[^"'\s<>]+\/main\.[^"'\s<>]+\.js/i.test(String(res.body||'')));
    const wasBrowser=preferBrowser;
    let r=await xHttpGet(source,HOME+'/home');
    let stage=preferBrowser?'browser':'native';
    if(!wasBrowser&&!preferBrowser&&r.status!==429&&looksLoggedOut(r)){
      try{
        // 若原生 TLS（rustls）被 Cloudflare/X 降级为 403 或 logged-out 页，改用浏览器空白同源 fetch 拿原始 HTML（真实 Chrome TLS 指纹，不执行重型 SPA）。
        const br=await source.http.get(HOME+'/home',browserOptions());
        if(br&&br.ok&&!looksLoggedOut(br)){
          r=br;
          stage='browser';
          preferBrowser=true;
        }else if(br&&!r.ok){
          r=br;
          stage='browser';
        }
      }catch(_){}
    }
    return {r,stage};
  }
  async function prepare(source,refresh){
    if(!refresh&&bootstrap&&Date.now()-bootstrap.time<15*60*1000)return bootstrap;
    const {r,stage}=await fetchHomeDocument(source);
    if(r.status===429)throw Park.error('BLOCKED','请求过于频繁，请稍后重试');
    if(!r.ok)throw Park.error('LOGIN_REQUIRED','登录信息无效，请重新登录 ('+stage+'_home_http_'+r.status+')');
    const client=webClient(r.body);
    if(client){
      if(bootstrap?.entry===client.entry&&Date.now()-bootstrap.time<15*60*1000){
        for(const [name,op] of bootstrap.operations)if(!client.operations.has(name))client.operations.set(name,op);
        client.assets=bootstrap.assets?.slice();
        client.time=bootstrap.time;
      }
      bootstrap=client;
      return client;
    }
    const doc=Park.html.parse(r.body);
    const mainScript=findMainScript(r.body,doc);
    if(!mainScript)throw Park.error('LOGIN_REQUIRED','登录信息无效，请重新登录 ('+stage+'_no_main_len_'+String(r.body||'').length+')');
    const js=await xHttpText(source,mainScript,{headers:{Cookie:''}});
    const bearer=/["'](AAAAAAAA[A-Za-z0-9%_-]{50,})["']/.exec(js);
    if(!bearer)throw Park.error('PARSE',FAIL);
    const state=initialState(r.body),features={};
    for(const d of walk(state.featureSwitch||{},()=>true))for(const [k,v]of Object.entries(d)){
      if(typeof v==='boolean')features[k]=v;else if(v&&typeof v.value==='boolean')features[k]=v.value;
    }
    const chunks=[];
    const runtime=Array.from(doc.querySelectorAll('script')).map(s=>s.textContent||'').find(s=>s.includes('.u='))||'';
    const names={},hashes={};
    for(const m of runtime.matchAll(/(?:\{|,)(\d+):"([A-Za-z0-9_.~-]+)"/g)){
      if(/bundle\.(?:HomeTimeline|Tweet|Bookmark|UserProfile|UserFollowLists|Search|Communities)/.test(m[2]))names[m[1]]=m[2];
      else if(/^[a-f0-9]{8,64}$/.test(m[2]))hashes[m[1]]=m[2];
    }
    const suffix=/\}\)\[[a-zA-Z]\]\+"([a-z]*\.js)"/.exec(runtime)?.[1];
    if(suffix)for(const [id,name]of Object.entries(names).sort((a,b)=>(a[1]==='bundle.HomeTimeline'?-1:1)-(b[1]==='bundle.HomeTimeline'?-1:1))){
      if(hashes[id])chunks.push(new URL(name+'.'+hashes[id]+suffix,new URL('.',mainScript)).href);
    }
    const initialUser=extractInitialUser(state,r.body);
    bootstrap={time:Date.now(),js,bearer:decodeURIComponent(bearer[1]),features,chunks,initialUser};return bootstrap;
  }
  function cleanCookieToken(raw,key){
    let s=String(raw||'').trim();
    if(!s)return '';
    const prefix=new RegExp('^(?:cookie\\s*:\\s*)?(?:.*?;\\s*)?'+key+'\\s*=\\s*([^;\\r\\n\\s]+)','i').exec(s);
    if(prefix)s=prefix[1];
    s=s.replace(/^["']+|["';,\s]+$/g,'').trim();
    return s;
  }
  function parseXCookieInputs(values){
    const rawAuth=String(values?.auth_token||'').trim();
    const rawCt0=String(values?.ct0||'').trim();
    const combined=[rawAuth,rawCt0].filter(Boolean).join('; ');
    let auth=cleanCookieToken(rawAuth,'auth_token');
    let ct0=cleanCookieToken(rawCt0,'ct0');
    if(!ct0&&/\bct0\s*=/i.test(combined))ct0=cleanCookieToken(combined,'ct0');
    if(!auth&&/\bauth_token\s*=/i.test(combined))auth=cleanCookieToken(combined,'auth_token');
    return {auth_token:auth,ct0};
  }
  function randomHex(bytesLen=16){
    const arr=new Uint8Array(bytesLen);
    crypto.getRandomValues(arr);
    return Array.from(arr,b=>b.toString(16).padStart(2,'0')).join('');
  }
  async function ensureCsrfToken(source){
    let cookies=await source.cookies.get(HOME+'/');
    if(cookies.ct0)return cookies.ct0;
    try{await xHttpGet(source,HOME+'/home');}catch(_){}
    cookies=await source.cookies.get(HOME+'/');
    if(cookies.ct0)return cookies.ct0;
    const generated=randomHex(16);
    await source.cookies.set(HOME+'/',{ct0:generated});
    return generated;
  }
  async function api(source,name,variables){
    let cookies=await source.cookies.get(HOME+'/');
    if(!cookies.auth_token)throw Park.error('LOGIN_REQUIRED','请先登录 X 后使用推荐和搜索');
    const b=await prepare(source,name==='Viewer');
    // GET /home 可能刷新 Set-Cookie: ct0，必须在 prepare() 之后重新读取最新 ct0，避免 X-CSRF-Token 与 Cookie 不一致导致 403。
    cookies=await source.cookies.get(HOME+'/');
    const ct0=cookies.ct0||await ensureCsrfToken(source);
    if(!cookies.auth_token||!ct0)throw Park.error('LOGIN_REQUIRED','请先登录 X 后使用推荐和搜索');
    let url,payload,write;
    if(b.entry){
      if(name==='Viewer'){
        name=b.operations.has('earlyActiveUserRequestQuery')?'earlyActiveUserRequestQuery':'viewerQuery';
        variables={};
      }else if(name==='HomeTimeline'){
        variables={count:variables.count,requestContext:variables.cursor?'navigate':'launch',
          seenTweetIds:[],topicIds:[],tag:null,...(variables.cursor?{cursor:variables.cursor}:{})};
      }else if(name==='SearchTimeline'){
        name='SearchByRawQuery';
        variables={count:variables.count||20,product:variables.product||'Top',
          querySource:variables.querySource||'typed_query',rawQuery:variables.rawQuery,
          withMediaGridTweet:false,...(variables.cursor?{cursor:variables.cursor}:{})};
      }else if(name==='UserByScreenName'){
        variables={screenName:variables.screen_name,withIdentity:false};
      }else if(name==='UserTweets'){
        variables={count:variables.count||20,screenName:variables.screenName||variables.screen_name,
          sortByMostLiked:false,...(variables.cursor?{cursor:variables.cursor}:{})};
      }else if(name==='Following'){
        name='followingQuery';
        variables={count:variables.count||100,screenName:variables.screenName||b.screenName,
          ...(variables.cursor?{cursor:variables.cursor}:{})};
      }else if(name==='TweetResultByRestId'){
        variables={restId:variables.tweetId,withFocalTweet:true};
      }else if(name==='CommunityByRestId'){
        variables={communityId:variables.communityId};
      }else if(name==='CommunityTweetsTimeline'){
        name='communityTimelineRankedQuery';
        variables={communityId:variables.communityId,count:variables.count||20,
          displayLocation:variables.displayLocation||'Community',
          rankingMode:variables.rankingMode||'Relevance',
          ...(variables.cursor?{cursor:variables.cursor}:{})};
      }else if(name==='CommunitiesMembershipsTimeline'){
        name='communitiesMembershipsQuery';
        variables={count:100,...(variables.cursor?{cursor:variables.cursor}:{})};
      }
      const operation=await resolveOperation(source,b,name);
      for(const flag of operation.flags||[])variables[flag]=flag.endsWith('viewerisloggedinrelayprovider');
      url='https://api.x.com/graphql/'+operation.id+'/'+name;
      write=operation.kind==='mutation';
      if(write!==['FavoriteTweet','UnfavoriteTweet','CreateBookmark','DeleteBookmark','FriendshipsCreate'].includes(name))
        throw Park.error('PARSE',FAIL);
      payload=write?{queryId:operation.id,variables}:{variables};
    }else{
      const pattern=new RegExp('queryId:"([A-Za-z0-9_-]+)",operationName:"'+name+'".{0,200}?featureSwitches:(\\[[^\\]]*\\])(?:,fieldToggles:(\\[[^\\]]*\\]))?');
      let m=pattern.exec(b.js);
      if(!m&&(b.chunks.length||b.chunkLoad)){
        if(!b.chunkLoad)b.chunkLoad=(async()=>{
          try {
            for(const url of b.chunks){
              const chunk=await xHttpText(source,url,{headers:{Cookie:'',Authorization:''}});
              if(chunk.length>4*1024*1024)throw Park.error('PARSE',FAIL);
              b.js+='\n'+chunk;
            }
            b.chunks=[];
          } catch(e){ bootstrap=null;throw e; }
        })();
        await b.chunkLoad;
        m=pattern.exec(b.js);
      }
      if(!m)throw Park.error('PARSE',FAIL);
      payload={variables,features:Object.fromEntries(JSON.parse(m[2]).map(k=>[k,b.features[k]===true])),fieldToggles:Object.fromEntries((m[3]?JSON.parse(m[3]):[]).map(k=>[k,false]))};
      url=HOME+'/i/api/graphql/'+m[1]+'/'+name;
      write=['FavoriteTweet','UnfavoriteTweet','CreateBookmark','DeleteBookmark','FriendshipsCreate'].includes(name);
    }
    const headers={Authorization:'Bearer '+b.bearer,'X-CSRF-Token':ct0,'X-Twitter-Auth-Type':'OAuth2Session','X-Twitter-Active-User':'yes',Referer:HOME+'/',Accept:'application/json, */*'};
    let res;
    if(write){
      res=await source.http.post(url,{json:payload,headers});
    }else{
      const queryParams=Object.fromEntries(Object.entries(payload).map(([k,v])=>[k,JSON.stringify(v)]));
      res=await xHttpGet(source,url,{params:queryParams,headers});
      // 移动端 x-web 的 api.x.com 若因跨子域 Cookie/Origin 返回 401/403，回退同源 x.com/i/api/graphql 再试一次。
      if(b.entry&&(res.status===401||res.status===403)&&url.startsWith('https://api.x.com/graphql/')){
        const altUrl=HOME+'/i/api/graphql/'+url.slice('https://api.x.com/graphql/'.length);
        try{
          const alt=await xHttpGet(source,altUrl,{params:queryParams,headers});
          if(alt&&alt.ok)res=alt;
        }catch(_){}
      }
    }
    if(res.status===404){bootstrap=null;throw Park.error('PARSE',FAIL);}
    if(res.status===429)throw Park.error('BLOCKED','请求过于频繁，请稍后重试');
    if(res.status===401){source.store.set('account',null);bootstrap=null;throw Park.error('LOGIN_REQUIRED','登录信息无效，请重新登录 ('+name+'_http_401)');}
    let data;try{data=res.json();}catch{throw Park.error('PARSE',FAIL);}
    if(res.status===401||data.errors?.some(e=>[32,89,239].includes(e.code))){
      const codes=(data.errors||[]).map(e=>e.code).filter(Boolean).join(',');
      source.store.set('account',null);bootstrap=null;throw Park.error('LOGIN_REQUIRED','登录信息无效，请重新登录 ('+name+'_err_'+codes+')');
    }
    if(res.status===429||data.errors?.some(e=>e.code===88))throw Park.error('BLOCKED','请求过于频繁，请稍后重试');
    if(!res.ok||!data.data||data.errors?.length)throw Park.error('BLOCKED','访问受限，请在原站检查权限或手动关注、加入');
    if(b.entry&&name==='UserByScreenName'&&data.data.user_result_by_screen_name){
      return {...data.data,user:data.data.user_result_by_screen_name};
    }
    return data.data;
  }
  async function currentUser(source){
    try{
      const data=await api(source,'Viewer',{withCommunitiesMemberships:true,withSubscribedTab:true,withCommunitiesMetadata:true});
      const viewer=data.viewer||data.viewer_v2;
      const active=viewer?.user_results?.result||viewer?.user||data.activeUser||data.user?.result;
      if(active?.rest_id)return active;
      if(bootstrap?.entry&&bootstrap.screenName&&viewer){
        const profile=await api(source,'UserByScreenName',{screen_name:bootstrap.screenName});
        if(profile.user?.result?.rest_id)return profile.user.result;
      }else if(!bootstrap?.entry){
        const user=walk(data,x=>x.__typename==='User'&&x.rest_id)[0];
        if(user)return user;
      }
    }catch(error){
      if(error?.code==='LOGIN_REQUIRED')throw error;
      if(bootstrap?.initialUser?.screen_name){
        return bootstrap.initialUser;
      }
      if(bootstrap?.entry&&bootstrap.screenName){
        return {rest_id:'0',screen_name:bootstrap.screenName};
      }
      throw error;
    }
    if(bootstrap?.initialUser?.screen_name){
      return bootstrap.initialUser;
    }
    if(bootstrap?.entry&&bootstrap.screenName){
      return {rest_id:'0',screen_name:bootstrap.screenName};
    }
    throw Park.error('LOGIN_REQUIRED','登录信息无效，请重新登录 (viewer_no_user)');
  }
  async function accountStatus(source){
    const cookies=await source.cookies.get(HOME+'/');
    if(!cookies.auth_token){
      bootstrap=null;
      source.store.set('account',null);
      return {loggedIn:false};
    }
    const user=await currentUser(source);
    const name=user.core?.screen_name||user.legacy?.screen_name||user.screen_name||'X';
    source.store.set('account',{name});
    return {loggedIn:true,name};
  }
  function isoDate(value){const d=new Date(value);return Number.isNaN(d.getTime())?'':d.toISOString();}
  async function homeTimeline(source,req){return api(source,'HomeTimeline',{count:20,includePromotedContent:false,latestControlAvailable:true,requestContext:'launch',withCommunity:true,...(req.cursor?{cursor:req.cursor}:{})});}
  function isTweetNode(t){return !!(t?.rest_id&&(t.legacy||t.details||Array.isArray(t.media_entities2)));}
  function tweetPost(tweet,userId){
    let t=tweet?.tweet||tweet;if(!isTweetNode(t))return null;
    const rt=t.legacy?.retweeted_status_result||t.retweeted_status_result||t.retweeted_status_results;
    if (rt) {
      if (userId) return null;
      const original=rt.result||rt;
      t=original?.tweet||original;
      if(!isTweetNode(t))return null;
    }
    const author=t.core?.user_results?.result;
    if(userId && (author?.rest_id!==userId||t.legacy?.retweeted_status_result||t.retweeted_status_result||t.retweeted_status_results))return null;
    const attachments=(Array.isArray(t.media_entities2)&&t.media_entities2.length?t.media_entities2:null)||t.legacy?.extended_entities?.media||[];
    const media=attachments.map(m=>{
      if(m.type==='photo')return {id:String(m.id_str||m.id||m.media_key),type:'image',url:m.media_url_https,preview:m.media_url_https};
      const v=(m.video_info?.variants||[]).filter(v=>v.content_type==='video/mp4').sort((a,b)=>(b.bitrate||0)-(a.bitrate||0))[0];
      return v?{id:String(m.id_str||m.id||m.media_key),type:'video',url:v.url,preview:m.media_url_https}:null;
    }).filter(Boolean);
    const handle=author?.core?.screen_name||author?.legacy?.screen_name||'';
    const name=author?.core?.name||author?.legacy?.name||'';
    const note=t.note_tweet?.note_tweet_results?.result;
    const hashtags=note?.entity_set?.hashtags||t.details?.hashtag_entities||t.legacy?.entities?.hashtags;
    const tags=[],seenTags=new Set();
    for(const h of Array.isArray(hashtags)?hashtags:[]){
      const tag=typeof h?.text==='string'?h.text.trim():'';
      if(!tag||tag.length>240||seenTags.has(tag.toLowerCase()))continue;
      seenTags.add(tag.toLowerCase());tags.push(tag);
    }
    const fullText=note?.text||t.details?.full_text||t.legacy?.full_text||'';
    const created=t.details?.created_at_ms!=null?Number(t.details.created_at_ms):t.legacy?.created_at;
    return {id:t.rest_id,title:name||'@'+handle,uploader:handle,authors:handle?[handle]:[],tags,text:fullText,date:isoDate(created),url:HOME+'/i/status/'+t.rest_id,media};
  }
  function timelinePosts(data,userId){
    const entries=walk(data,d=>(d.entryId||d.entry_id)&&d.content);
    const tweets=[];
    for(const e of entries){
      const eid=String(e.entryId||e.entry_id||'');
      if(/^promoted/.test(eid))continue;
      const c=e.content;const direct=c.itemContent?.tweet_results?.result;if(direct)tweets.push(direct);
      for(const i of c.items||[]){const t=i.item?.itemContent?.tweet_results?.result;if(t)tweets.push(t);}
    }
    return [...new Map(tweets.map(t=>tweetPost(t,userId)).filter(Boolean).map(p=>[p.id,p])).values()];
  }
  function bottomCursor(data){
    return walk(data,x=>(x.cursorType==='Bottom'||x.cursor_type==='Bottom')&&x.value).at(-1)?.value;
  }
  function workId(id) {
    id=String(id);
    if(!/^[1-9]\d{0,24}$/.test(id))throw Park.error('NOT_FOUND','内容不存在或已被删除');
    return id;
  }
  async function tweet(source,id) {
    const data=await api(source,'TweetResultByRestId',{tweetId:workId(id),withCommunity:true,includePromotedContent:false,withVoice:true});
    const result=walk(data,v=>v.rest_id===String(id)&&isTweetNode(v))[0];
    if(!result)throw Park.error('NOT_FOUND','内容不存在或已被删除');
    return result;
  }
  function commentTimeline(data) {
    const instructions=data?.threaded_conversation_with_injections_v2?.instructions;
    if(!Array.isArray(instructions))throw Park.error('PARSE','评论数据无效');
    const rows=[],cursors=[];
    let terminated=false,cleared=false;
    const add=item=>{
      if(item?.itemType!=='TimelineTweet'||item.promotedMetadata)return;
      const result=item.tweet_results?.result;
      const value=result?.tweet||result;
      if(value?.rest_id&&value.legacy&&!value.legacy.retweeted_status_result)rows.push(value);
    };
    for(const instruction of instructions){
      if(instruction.type==='TimelineClearCache'){
        rows.length=0;cursors.length=0;terminated=false;cleared=true;
        continue;
      }
      if(instruction.type==='TimelineTerminateTimeline'&&instruction.direction==='Bottom')terminated=true;
      if(instruction.type!=='TimelineAddEntries')continue;
      const entries=instruction.entries;
      if(!Array.isArray(entries))throw Park.error('PARSE','评论数据无效');
      for(const entry of entries){
        const content=entry?.content;
        if(!content||content.promotedMetadata||/(?:^|-)promoted-/.test(entry.entryId||''))continue;
        if(content.entryType==='TimelineTimelineCursor'&&content.cursorType==='Bottom'){
          if(typeof content.value!=='string'||content.value.length>32768)throw Park.error('PARSE','评论数据无效');
          if(content.value)cursors.push(content.value);
        }else if(content.entryType==='TimelineTimelineItem')add(content.itemContent);
        else if(content.entryType==='TimelineTimelineModule'){
          if(!Array.isArray(content.items))throw Park.error('PARSE','评论数据无效');
          for(const child of content.items){
            if(!/(?:^|-)promoted-/.test(child.entryId||''))add(child.item?.itemContent);
          }
        }
      }
    }
    if(new Set(cursors).size>1)throw Park.error('PARSE','评论数据无效');
    return {rows,cursor:cursors[0],terminated,cleared};
  }
  async function commentFocus(source,root,focusId,rows) {
    if(focusId===root.rest_id)return root;
    const byId=new Map(rows.map(value=>[value.rest_id,value]));
    const focus=byId.get(focusId)||await tweet(source,focusId);
    const conversation=root.legacy.conversation_id_str;
    if(!conversation||focus.legacy.conversation_id_str!==conversation)throw Park.error('NOT_FOUND','内容不存在或已被删除');
    if(conversation===root.rest_id)return focus;
    // 作品本身也可能是一条回复；同一 conversation 的旁支不属于其评论。
    const visited=new Set([focusId]);
    let current=focus,lookups=0;
    for(let depth=0;depth<64;depth++){
      const parent=current.legacy.in_reply_to_status_id_str;
      if(parent===root.rest_id)return focus;
      if(!parent||parent===conversation||visited.has(parent))break;
      visited.add(parent);
      if(!byId.has(parent)){
        if(++lookups>8)throw Park.error('UNSUPPORTED','此内容暂不支持评论');
        byId.set(parent,await tweet(source,parent));
      }
      current=byId.get(parent);
      if(current.legacy.conversation_id_str!==conversation)break;
      if(depth===63)throw Park.error('UNSUPPORTED','此内容暂不支持评论');
    }
    throw Park.error('NOT_FOUND','内容不存在或已被删除');
  }
  function commentItem(value,parentId) {
    const legacy=value.legacy,author=value.core?.user_results?.result;
    const note=value.note_tweet?.note_tweet_results?.result;
    let text=note?.text??legacy.full_text??'';
    if(typeof text!=='string')throw Park.error('PARSE','评论数据无效');
    const urls=note?.entity_set?.urls||legacy.entities?.urls||[];
    for(const link of Array.isArray(urls)?urls:[]){
      const target=Park.comments.url(link.expanded_url);
      if(target&&typeof link.url==='string'&&link.url)text=text.split(link.url).join(target);
    }
    const body=Park.comments.text(text);
    const attachments=legacy.extended_entities?.media||[];
    for(const attachment of Array.isArray(attachments)?attachments:[]){
      const url=attachment.type==='photo'?Park.comments.url(attachment.media_url_https):null;
      if(url)body.push({type:'image',url});
    }
    if(!body.length&&attachments.length){
      const url=HOME+'/i/status/'+value.rest_id;
      body.push({type:'link',text:url,url});
    }
    if(!body.length)return null;
    const handle=author?.core?.screen_name||author?.legacy?.screen_name||'';
    const count=number=>Number.isSafeInteger(number)&&number>=0?number:undefined;
    const replyCount=count(legacy.reply_count)||0;
    return {id:workId(value.rest_id),parentId:parentId||undefined,
      author:{name:author?.core?.name||author?.legacy?.name||'',
        url:/^[A-Za-z0-9_]{1,15}$/.test(handle)?HOME+'/'+handle:undefined,
        avatar:Park.comments.url(author?.avatar?.image_url||author?.legacy?.profile_image_url_https)||undefined},
      body,date:isoDate(legacy.created_at),likes:count(legacy.favorite_count),replyCount,repliesAvailable:replyCount>0};
  }
  async function comments(source,value,req={}) {
    const id=workId(value),parent=req.parentId==null?null:workId(req.parentId),focus=parent||id;
    const page=Number(req.page||1);
    if(!Number.isSafeInteger(page)||page<1||!['default',''].includes(req.sort||'default'))throw Park.error('CONFIG','评论数据无效');
    let previous;
    if(req.cursor!=null){
      let cursor;
      try{if(typeof req.cursor!=='string'||req.cursor.length>65536)throw new Error();cursor=JSON.parse(req.cursor);}catch{throw Park.error('CONFIG','评论数据无效');}
      if(cursor?.work!==id||cursor.focus!==focus||cursor.kind!=='Bottom'||typeof cursor.value!=='string'||!cursor.value||cursor.value.length>32768||/[\x00-\x1f\x7f]/.test(cursor.value))throw Park.error('CONFIG','评论数据无效');
      previous=cursor.value;
    }else if(page!==1)throw Park.error('CONFIG','评论数据无效');
    // 每次先确认原作品仍可读；父楼请求不能绕过原作品权限。
    const root=await tweet(source,id);
    const data=await api(source,'TweetDetail',{focalTweetId:focus,referrer:'tweet',
      with_rux_injections:false,rankingMode:'Relevance',includePromotedContent:false,
      withCommunity:true,withQuickPromoteEligibilityTweetFields:true,withBirdwatchNotes:true,
      withVoice:true,isReaderMode:false,...(previous?{cursor:previous}:{})});
    const timeline=commentTimeline(data),focal=await commentFocus(source,root,focus,timeline.rows);
    const seen=new Set(),items=[];
    for(const row of timeline.rows){
      if(row.rest_id===focus||row.legacy.in_reply_to_status_id_str!==focus||
          row.legacy.conversation_id_str!==focal.legacy.conversation_id_str||seen.has(row.rest_id))continue;
      seen.add(row.rest_id);
      const item=commentItem(row,parent);
      if(item)items.push(item);
    }
    if(items.length>200)throw Park.error('PARSE','评论数据无效');
    const hasNext=!timeline.terminated&&!!timeline.cursor&&timeline.cursor!==previous;
    const reset=!!previous&&timeline.cleared;
    return {items,page:reset?1:page,reset,hasNext,
      cursor:hasNext?JSON.stringify({work:id,focus,kind:'Bottom',value:timeline.cursor}):undefined,
      total:Number.isSafeInteger(focal.legacy.reply_count)&&focal.legacy.reply_count>=0?focal.legacy.reply_count:undefined};
  }
  const mediaFilter={key:'mediaType',label:'媒体类型',type:'select',default:'all',values:[{value:'all',label:'全部'},{value:'image',label:'图片'},{value:'video',label:'视频'},{value:'text',label:'纯文本'},{value:'mediaOnly',label:'仅有媒体'}]};
  function publicPost(t){
    const handle=t.author?.screen_name||'';
    return {id:String(t.id),title:t.author?.name||handle,uploader:handle,authors:handle?[handle]:[],text:t.text||'',url:t.url||HOME+'/i/status/'+t.id,date:isoDate(t.created_at),media:[...(t.media?.photos||[]).map(p=>({type:'image',url:p.url,preview:p.url})),...(t.media?.videos||[]).map(v=>({type:'video',url:v.url,preview:v.thumbnail_url||''}))]};
  }
  function postWork(post,type){
    const media=post.media.filter(m=>type==='all'||type==='mediaOnly'||m.type===type);
    if((type==='text'&&post.media.length)||(type==='mediaOnly'&&!post.media.length)||(['image','video'].includes(type)&&!media.length))return null;
    const first=media[0];
    return {...post,media:post.media,subtitle:post.text,cover:first?.preview||'',presentation:'post',mediaKind:first?.type==='video'?'video':media.length?'comic':'article',coverAspect:first?.type==='video'?16/9:1,pages:post.media.length};
  }
  function workPage(data,req,mediaType='all'){
    if(!['all','image','video','text','mediaOnly'].includes(mediaType))throw Park.error('CONFIG','媒体类型无效');
    const cursor=bottomCursor(data);
    const items=timelinePosts(data).map(post=>{
      const media=post.media.filter(m=>mediaType==='all'||mediaType==='mediaOnly'||m.type===mediaType);
      if((mediaType==='text'&&post.media.length)||(mediaType==='mediaOnly'&&!post.media.length)||(['image','video'].includes(mediaType)&&!media.length))return null;
      const first=media[0];
      return {...post,media:post.media,subtitle:post.text,cover:first?.preview||'',
        presentation:'post',
        mediaKind:first?.type==='video'?'video':'comic',coverAspect:first?.type==='video'?16/9:1,
        pages:post.media.length};
    }).filter(Boolean);
    return {items,page:Math.max(1,Number(req.page)||1),cursor,hasNext:!!cursor&&cursor!==req.cursor};
  }
  async function community(source,target){
    const data=await api(source,'CommunityByRestId',{communityId:target.id.slice('community:'.length)});
    const result=data.communityResults?.result;
    if(result?.__typename!=='Community'||!result.name)throw Park.error('NOT_FOUND','内容不存在或已被删除');
    return {...target,label:result.name};
  }
  async function communityPosts(source,target,cursor){
    const data=await api(source,'CommunityTweetsTimeline',{
      communityId:target.id.slice('community:'.length),count:20,
      displayLocation:'Community',rankingMode:'Relevance',withCommunity:true,
      ...(cursor?{cursor}:{})
    });
    const result=data.communityResults?.result;
    if(result?.__typename!=='Community')throw Park.error('NOT_FOUND','内容不存在或已被删除');
    const timeline=result.ranked_community_timeline?.timeline;
    if(!timeline)throw Park.error('PARSE',FAIL);
    const page=workPage(timeline,{cursor});
    return {items:page.items,cursor:page.cursor,hasNext:page.hasNext};
  }
  Park.register({i18n:{"zh-Hant":{"推特（X）":"推特（X）","匿名访问受限，请登录后重试":"匿名存取受限，請登入後重試","可先订阅；匿名访问可能受限。需要关注时请到原站手动操作。":"可先訂閱；匿名存取可能受限。需要追蹤時請至原站手動操作。","媒体类型":"媒體類型","媒体类型无效":"媒體類型無效","搜索排序无效":"搜尋排序無效","未知推荐列表":"未知推薦列表","登录 X":"登入 X","登录信息无效，请重新登录":"登入資訊無效，請重新登入","访问受限，请在原站检查权限或手动关注、加入":"存取受限，請在原站檢查權限或手動追蹤、加入","请使用 auth_token 和 ct0；敏感内容需在原站开启显示权限":"請使用 auth_token 與 ct0；敏感內容需至原站開啟顯示權限","请先登录 X 后使用推荐和搜索":"請先登入 X 後使用推薦和搜尋","请按顺序加载推荐":"請按順序載入推薦","请按顺序加载搜索":"請按順序載入搜尋","请求过于频繁，请稍后重试":"請求過於頻繁，請稍後重試","公开用户订阅与匿名搜索；登录后可浏览推荐":"公開使用者訂閱與匿名搜尋；登入後可瀏覽推薦","登录后搜索帖子、用户或话题":"登入後搜尋貼文、使用者或話題","登录后可粘贴社群链接浏览帖子；短视频模式只播放当前社群的视频。":"登入後可貼上社群連結瀏覽貼文；短影片模式只播放目前社群的影片。"},"ja":{"推特（X）":"X / Twitter","匿名访问受限，请登录后重试":"匿名アクセスが制限されています。ログインしてからお試しください","可先订阅；匿名访问可能受限。需要关注时请到原站手动操作。":"先に購読できます。匿名アクセスは制限される場合があります。必要に応じてサイトで手動フォローしてください。","媒体类型":"メディアの種類","媒体类型无效":"メディアの種類が無効です","搜索排序无效":"検索の並び順が無効です","未知推荐列表":"不明なおすすめリストです","登录 X":"Xにログイン","登录信息无效，请重新登录":"ログイン情報が無効です。もう一度ログインしてください","访问受限，请在原站检查权限或手动关注、加入":"アクセスが制限されています。元のサイトで権限を確認するか、フォローや参加を手動で行ってください","请使用 auth_token 和 ct0；敏感内容需在原站开启显示权限":"auth_tokenとct0を使用してください。センシティブな内容の表示はサイトで有効にしてください","请先登录 X 后使用推荐和搜索":"おすすめと検索を使うには X にログインしてください","请按顺序加载推荐":"おすすめは順番に読み込んでください","请按顺序加载搜索":"検索結果は順番に読み込んでください","请求过于频繁，请稍后重试":"リクエストが多すぎます。しばらくしてからお試しください","公开用户订阅与匿名搜索；登录后可浏览推荐":"公開ユーザーの購読と匿名検索。ログイン後におすすめを閲覧できます","登录后搜索帖子、用户或话题":"ログインして投稿、ユーザー、トピックを検索","登录后可粘贴社群链接浏览帖子；短视频模式只播放当前社群的视频。":"ログイン後にコミュニティのリンクを貼り付けて投稿を閲覧できます。ショート動画モードはそのコミュニティの動画のみ再生します。"},"ko":{"推特（X）":"X / 트위터","匿名访问受限，请登录后重试":"익명 접근이 제한되었습니다. 로그인 후 다시 시도하세요","可先订阅；匿名访问可能受限。需要关注时请到原站手动操作。":"먼저 구독할 수 있습니다. 익명 접근은 제한될 수 있으며, 필요시 사이트에서 직접 팔로우하세요.","媒体类型":"미디어 유형","媒体类型无效":"미디어 형식이 잘못되었습니다","搜索排序无效":"검색 정렬이 잘못되었습니다","未知推荐列表":"알 수 없는 추천 목록입니다","登录 X":"X에 로그인","登录信息无效，请重新登录":"로그인 정보가 잘못되었습니다. 다시 로그인하세요","访问受限，请在原站检查权限或手动关注、加入":"접근이 제한되었습니다. 원래 사이트에서 권한을 확인하거나 직접 팔로우·가입하세요","请使用 auth_token 和 ct0；敏感内容需在原站开启显示权限":"auth_token과 ct0를 사용하세요. 민감한 콘텐츠 표시는 원본 사이트에서 활성화하세요","请先登录 X 后使用推荐和搜索":"추천과 검색을 쓰려면 X에 로그인하세요","请按顺序加载推荐":"추천은 순서대로 불러와 주세요","请按顺序加载搜索":"검색 결과는 순서대로 불러와 주세요","请求过于频繁，请稍后重试":"요청이 너무 많습니다. 잠시 후 다시 시도하세요","公开用户订阅与匿名搜索；登录后可浏览推荐":"공개 사용자 구독과 익명 검색. 로그인하면 추천을 볼 수 있습니다","登录后搜索帖子、用户或话题":"로그인 후 게시물, 사용자 또는 주제 검색","登录后可粘贴社群链接浏览帖子；短视频模式只播放当前社群的视频。":"로그인 후 커뮤니티 링크를 붙여 넣어 게시물을 볼 수 있습니다. 숏폼 모드는 현재 커뮤니티의 동영상만 재생합니다."},"en":{"推特（X）":"X / Twitter","匿名访问受限，请登录后重试":"Anonymous access is limited. Sign in and try again.","可先订阅；匿名访问可能受限。需要关注时请到原站手动操作。":"Subscribe first; anonymous access may be restricted. Follow manually on the site when needed.","媒体类型":"Media type","媒体类型无效":"Invalid media type","搜索排序无效":"Invalid search order","未知推荐列表":"Unknown recommendation list","登录 X":"Sign in to X","登录信息无效，请重新登录":"Your login is invalid. Sign in again.","访问受限，请在原站检查权限或手动关注、加入":"Access is restricted. Check permissions on the original site, or follow or join there.","请使用 auth_token 和 ct0；敏感内容需在原站开启显示权限":"Use auth_token and ct0; enable sensitive content on the site","请先登录 X 后使用推荐和搜索":"Sign in to X to use recommendations and search","请按顺序加载推荐":"Load recommendations in order","请按顺序加载搜索":"Load search results in order","请求过于频繁，请稍后重试":"Too many requests. Try again later.","公开用户订阅与匿名搜索；登录后可浏览推荐":"Public user subscriptions and anonymous search; sign in for recommendations","登录后搜索帖子、用户或话题":"Sign in to search posts, users or topics","登录后可粘贴社群链接浏览帖子；短视频模式只播放当前社群的视频。":"Sign in and paste a community link to browse posts. Short video mode plays videos from that community only."},"es":{"推特（X）":"X / Twitter","匿名访问受限，请登录后重试":"El acceso anónimo está limitado. Inicia sesión e inténtalo de nuevo.","可先订阅；匿名访问可能受限。需要关注时请到原站手动操作。":"Puedes suscribirte primero; el acceso anónimo puede estar restringido. Sigue al usuario manualmente si es necesario.","媒体类型":"Tipo de contenido","媒体类型无效":"Tipo de contenido no válido","搜索排序无效":"Orden de búsqueda no válido","未知推荐列表":"Lista de recomendaciones desconocida","登录 X":"Iniciar sesión en X","登录信息无效，请重新登录":"Tu sesión no es válida. Vuelve a iniciar sesión.","访问受限，请在原站检查权限或手动关注、加入":"Acceso restringido. Revisa los permisos en el sitio original o sigue o únete allí.","请使用 auth_token 和 ct0；敏感内容需在原站开启显示权限":"Usa auth_token y ct0; activa el contenido sensible en el sitio","请先登录 X 后使用推荐和搜索":"Inicia sesión en X para usar recomendaciones y búsqueda","请按顺序加载推荐":"Carga las recomendaciones en orden","请按顺序加载搜索":"Carga los resultados en orden","请求过于频繁，请稍后重试":"Demasiadas solicitudes. Inténtalo más tarde.","公开用户订阅与匿名搜索；登录后可浏览推荐":"Suscripciones públicas y búsqueda anónima; inicia sesión para recomendaciones","登录后搜索帖子、用户或话题":"Inicia sesión para buscar publicaciones, usuarios o temas","登录后可粘贴社群链接浏览帖子；短视频模式只播放当前社群的视频。":"Inicia sesión y pega un enlace de comunidad para ver publicaciones. El modo de vídeos cortos solo reproduce vídeos de esa comunidad."},"ru":{"推特（X）":"X / Твиттер","匿名访问受限，请登录后重试":"Анонимный доступ ограничен. Войдите и повторите попытку.","可先订阅；匿名访问可能受限。需要关注时请到原站手动操作。":"Можно подписаться заранее; анонимный доступ может быть ограничен. При необходимости подпишитесь на сайте вручную.","媒体类型":"Тип медиа","媒体类型无效":"Недопустимый тип медиа","搜索排序无效":"Недопустимый порядок поиска","未知推荐列表":"Неизвестный список рекомендаций","登录 X":"Войти в X","登录信息无效，请重新登录":"Данные входа недействительны. Войдите снова.","访问受限，请在原站检查权限或手动关注、加入":"Доступ ограничен. Проверьте права на исходном сайте или подпишитесь/вступите там вручную.","请使用 auth_token 和 ct0；敏感内容需在原站开启显示权限":"Используйте auth_token и ct0; включите показ чувствительного контента на сайте","请先登录 X 后使用推荐和搜索":"Войдите в X, чтобы пользоваться рекомендациями и поиском","请按顺序加载推荐":"Загружайте рекомендации по порядку","请按顺序加载搜索":"Загружайте результаты поиска по порядку","请求过于频繁，请稍后重试":"Слишком много запросов. Повторите позже.","公开用户订阅与匿名搜索；登录后可浏览推荐":"Открытые подписки и анонимный поиск; рекомендации доступны после входа","登录后搜索帖子、用户或话题":"Войдите для поиска публикаций, пользователей и тем","登录后可粘贴社群链接浏览帖子；短视频模式只播放当前社群的视频。":"Войдите и вставьте ссылку на сообщество для просмотра публикаций. Режим коротких видео воспроизводит видео только из этого сообщества."},"ar":{"推特（X）":"إكس / تويتر","匿名访问受限，请登录后重试":"الوصول المجهول محدود. سجّل الدخول وحاول مجددًا.","可先订阅；匿名访问可能受限。需要关注时请到原站手动操作。":"يمكن الاشتراك أولاً؛ قد يكون الوصول المجهول مقيداً. تابع يدوياً على الموقع عند الحاجة.","媒体类型":"نوع الوسائط","媒体类型无效":"نوع وسائط غير صالح","搜索排序无效":"ترتيب بحث غير صالح","未知推荐列表":"قائمة توصيات غير معروفة","登录 X":"تسجيل الدخول إلى X","登录信息无效，请重新登录":"بيانات تسجيل الدخول غير صالحة. سجّل الدخول مجددًا.","访问受限，请在原站检查权限或手动关注、加入":"الوصول مقيّد. تحقق من الأذونات في الموقع الأصلي أو تابع أو انضم يدويًا.","请使用 auth_token 和 ct0；敏感内容需在原站开启显示权限":"استخدم auth_token وct0؛ فعّل عرض المحتوى الحساس على الموقع","请先登录 X 后使用推荐和搜索":"سجّل الدخول إلى X لاستخدام التوصيات والبحث","请按顺序加载推荐":"حمّل التوصيات بالترتيب","请按顺序加载搜索":"حمّل نتائج البحث بالترتيب","请求过于频繁，请稍后重试":"طلبات كثيرة جدًا. حاول لاحقًا.","公开用户订阅与匿名搜索；登录后可浏览推荐":"اشتراكات عامة وبحث مجهول؛ سجّل الدخول للتوصيات","登录后搜索帖子、用户或话题":"سجّل الدخول للبحث عن المنشورات أو المستخدمين أو المواضيع","登录后可粘贴社群链接浏览帖子；短视频模式只播放当前社群的视频。":"سجّل الدخول والصق رابط المجتمع لتصفح المنشورات. يعرض وضع الفيديوهات القصيرة فيديوهات المجتمع الحالي فقط."}},key:'x',name:'推特（X）',version: '0.0.34', minAppVersion: '0.13.6',postShortVideos:true,type:'video',category:'other',homepage:HOME,domains:['x.com','twitter.com','abs.twimg.com','pbs.twimg.com','video.twimg.com','api.fxtwitter.com'],network:{vpnHint:true},media:{mode:'native',scope:'session',origin:HOME},description:'登录后浏览推荐、关注博主与查看已关注列表',idExample:'NASA',
    linkPatterns:['(?:x|twitter)\\.com/(?:[A-Za-z0-9_]+/status|i/(?:web/)?status)/(\\d+)(?:[/?#]|$)'],
    idPattern:'^([1-9]\\d{14,24})$',
    defaultFeed:'recommend',feeds:[{key:'recommend',label:'推荐',options:[mediaFilter]},{key:'photos',label:'图集'},{key:'videos',label:'视频集'}],
    comments(id,req={}) { return comments(this,id,req); },
    async detail(id) {
      const post=tweetPost(await tweet(this,id));
      const first=post.media[0];
      return {...post,description:post.text,subtitle:post.text,cover:first?.preview||'',mediaKind:first?.type==='video'?'video':'comic',
        tags:post.tags.length?[{namespace:'tag',label:'标签',tags:post.tags.map(name=>({name,keyword:'#'+name}))}]:[],
        pages:post.media.filter(m=>m.type==='image').length,chapters:post.media.length?null:[]};
    },
    async chapter(id) {
      const post=tweetPost(await tweet(this,id));
      return {pages:post.media.filter(m=>m.type==='image').map(m=>({url:m.url}))};
    },
    async videos(id) {
      const post=tweetPost(await tweet(this,id));
      return post.media.filter(m=>m.type==='video').map((m,i)=>({url:m.url,label:String(i+1),type:'mp4'}));
    },
    async interaction(id,req={}) {
      let result=await tweet(this,id);
      const states=()=> {
        const fav=result.perspective?.favorited??result.legacy?.favorited;
        const bm=result.perspective?.bookmarked??result.legacy?.bookmarked??false;
        if(typeof fav!=='boolean'||typeof bm!=='boolean')throw Park.error('PARSE','原站互动数据无效');
        return [{type:'like',value:fav},{type:'favorite',value:bm}];
      };
      if(req.value!==undefined){
        if(!['like','favorite'].includes(req.type)||typeof req.value!=='boolean')throw Park.error('CONFIG','原站互动数据无效');
        if(states().find(s=>s.type===req.type).value!==req.value){
          const name=req.type==='like'?(req.value?'FavoriteTweet':'UnfavoriteTweet'):(req.value?'CreateBookmark':'DeleteBookmark');
          await api(this,name,{tweet_id:workId(id)});
          result=await tweet(this,id);
          if(states().find(s=>s.type===req.type).value!==req.value)throw Park.error('AUTH','原站操作未成功，请重试');
        }
      }
      return states();
    },
    searchHint:'登录后搜索帖子、用户或话题',searchFilters:[mediaFilter,{key:'sort',label:'排序',type:'select',default:'Top',values:[{value:'Top',label:'热门'},{value:'Latest',label:'最新'}]}],
    async feed(key,req={}){
      if(!['recommend','photos','videos'].includes(key))throw Park.error('CONFIG','未知推荐列表');
      if(Number(req.page)>1&&!req.cursor)throw Park.error('CONFIG','请按顺序加载推荐');
      const data=await homeTimeline(this,req);
      return workPage(data,req,key==='photos'?'image':key==='videos'?'video':req.options?.mediaType||'all');
    },
    async search(req={}){
      const keyword=String(req.keyword||'').trim();
      if(!keyword)return {items:[],page:1,hasNext:false};
      if(Number(req.page)>1&&!req.cursor)throw Park.error('CONFIG','请按顺序加载搜索');
      const type=req.filters?.mediaType||'all';
      if(!['all','image','video','text','mediaOnly'].includes(type))throw Park.error('CONFIG','媒体类型无效');
      const sort=req.filters?.sort||'Top';
      if(!['Top','Latest'].includes(sort))throw Park.error('CONFIG','搜索排序无效');
      const data=await api(this,'SearchTimeline',{rawQuery:keyword,count:20,querySource:'typed_query',product:type==='image'?'Photos':type==='video'?'Videos':sort,withGrokTranslatedBio:false,...(req.cursor?{cursor:req.cursor}:{})});
      return workPage(data,req,type);
    },
    account:{type:'cookies',title:'登录 X',hint:'只需粘贴 auth_token 即可（ct0 可留空自动获取）；敏感内容需在原站开启显示权限',loginUrl:HOME+'/i/flow/login',loginDomains:['x.com','twitter.com','accounts.google.com','appleid.apple.com','account.apple.com','oauth.twitter.com'],cookieUrl:HOME+'/',requiredCookies:['auth_token'],fields:[{key:'auth_token',label:'auth_token',secret:true},{key:'ct0',label:'ct0（可选，留空自动获取）',secret:true,optional:true}],
      async login(values){
        const parsed=parseXCookieInputs(values);
        if(!parsed.auth_token)throw Park.error('LOGIN_REQUIRED','登录信息无效，请重新登录 (empty_auth_token)');
        // 先清空旧会话残留（避免历史 HostOnly auth_token / 旧 ct0 / 旧 twid 冲突导致登录被拒）。
        await this.cookies.clear(HOME+'/');
        const toSet={auth_token:parsed.auth_token};
        if(parsed.ct0)toSet.ct0=parsed.ct0;
        await this.cookies.set(HOME+'/',toSet);
        bootstrap=null;
        this.store.set('account',null);
        try{
          const status=await accountStatus(this);
          if(!status.loggedIn)throw Park.error('LOGIN_REQUIRED','登录信息无效，请重新登录 (status_logged_out)');
          return {name:status.name};
        }catch(error){
          bootstrap=null;
          await this.cookies.clear(HOME+'/');
          throw error;
        }
      },
      async logout(){
        await this.cookies.clear(HOME+'/');
        this.store.set('account',null);
        bootstrap=null;
      },
      async status(){return accountStatus(this);}
    },
    subscription:{joinedCreators:true,async media(scope,options={}){
      let result;
      if(scope.search)result=await this.search({...options,...scope.search});
      else if(scope.target)result=await this.subscription.posts.call(this,scope.target,options);
      else {
        if(!['recommend','photos','videos'].includes(scope.feed))throw Park.error('CONFIG','未知推荐列表');
        const kind=scope.feed==='photos'?'image':scope.feed==='videos'?'video':scope.options?.mediaType||'all';
        if(!['all','image','video','text','mediaOnly'].includes(kind))throw Park.error('CONFIG','媒体类型无效');
        result=workPage(await homeTimeline(this,options),options,kind);
      }
      if(scope.target&&scope.options?.mediaType&&scope.options.mediaType!=='all'){
        const kind=scope.options.mediaType;
        if(!['image','video','text','mediaOnly'].includes(kind))throw Park.error('CONFIG','媒体类型无效');
        result.items=result.items.flatMap(post=>{
          const media=post.media||[];
          if((kind==='text'&&media.length)||(kind==='mediaOnly'&&!media.length)||(['image','video'].includes(kind)&&!media.some(m=>m.type===kind)))return [];
          return [{...post,media:kind==='image'||kind==='video'?media.filter(m=>m.type===kind):media}];
        });
      }
      return {...result,items:result.items.map(p=>({...p,presentation:'post',
        media:p.media.map((m,i)=>({...m,id:m.id||String(i)}))}))};
    },communities:true,communityHint:'登录后可粘贴社群链接浏览帖子；短视频模式只播放当前社群的视频。',communityExample:'https://x.com/i/communities/1234567890123456789',hint:'必须先登录 X；输入 @id 后会关注该博主。',normalize,
      async resolve(input){const target=normalize(input);if(target.kind==='community')return community(this,target);if(!this.store.get('account'))throw Park.error('LOGIN_REQUIRED','请先登录 X');const d=await api(this,'UserByScreenName',{screen_name:target.id,withSafetyModeUserFields:true,withGrokTranslatedBio:false});const u=d.user?.result;if(!u?.rest_id)throw Park.error('NOT_FOUND','内容不存在或已被删除');await api(this,'FriendshipsCreate',{user_id:u.rest_id,include_blocked_by:true,include_blocking:true,include_followed_by:true,include_want_retweets:true,include_mute_edge:true,include_can_dm:true});return {id:target.id,label:u.core?.name||u.legacy?.name||target.label};},
      async targets(options={}){
        if(!this.store.get('account'))throw Park.error('LOGIN_REQUIRED','请先登录 X');
        const self=await currentUser(this);
        if(!self?.rest_id)throw Park.error('LOGIN_REQUIRED','登录信息无效，请重新登录');
        if(options.mode==='page'){
          const query=String(options.query||'').trim();
          let data,targets;
          if(options.kind==='community'){
            data=await api(this,'CommunitiesMembershipsTimeline',{userId:self.rest_id,withCommunity:true,...(options.cursor?{cursor:options.cursor}:{})});
            targets=walk(data,x=>x.__typename==='Community'&&x.rest_id&&x.name).map(c=>({id:'community:'+c.rest_id,label:c.name,kind:'community'}));
          }else if(query){
            data=await api(this,'SearchTimeline',{rawQuery:query,count:20,querySource:'typed_query',product:'People',withGrokTranslatedBio:false,...(options.cursor?{cursor:options.cursor}:{})});
            targets=walk(data,x=>x.__typename==='User'&&x.rest_id&&(x.relationship_perspectives?.following===true||x.legacy?.following===true)).map(u=>{const id=String(u.core?.screen_name||u.legacy?.screen_name||'').toLowerCase();return id?{id,label:'@'+id,kind:'creator'}:null;}).filter(Boolean);
          }else{
            const selfName=self.core?.screen_name||self.legacy?.screen_name||self.screen_name;
            data=await api(this,'Following',{userId:self.rest_id,screenName:selfName,count:100,includePromotedContent:false,withVoice:true,...(options.cursor?{cursor:options.cursor}:{})});
            targets=walk(data,x=>x.__typename==='User'&&x.rest_id).map(u=>{const id=String(u.core?.screen_name||u.legacy?.screen_name||'').toLowerCase();return id?{id,label:'@'+id,kind:'creator'}:null;}).filter(Boolean);
          }
          const cursor=bottomCursor(data)||null;
          return {targets,queryApplied:!!query&&options.kind!=='community',cursor,hasNext:!!cursor&&cursor!==options.cursor};
        }
        if(options.kind==='community') {
          const targets=[],seen=new Set(),seenCursors=new Set();
          let cursor;
          do {
            const data=await api(this,'CommunitiesMembershipsTimeline',{userId:self.rest_id,withCommunity:true,...(cursor?{cursor}:{})});
            for(const c of walk(data,x=>x.__typename==='Community'&&x.rest_id&&x.name)){
              const id='community:'+c.rest_id;
              if(!seen.has(id)){seen.add(id);targets.push({id,label:c.name,kind:'community'});}
            }
            const next=bottomCursor(data);
            if(!next)break;
            if(seenCursors.has(next))throw Park.error('PARSE',FAIL);
            seenCursors.add(next);
            cursor=next;
          } while(cursor);
          return targets;
        }
        const authors=[],seen=new Set(),cursors=new Set();let cursor;
        const selfName=self.core?.screen_name||self.legacy?.screen_name||self.screen_name;
        do{
          const data=await api(this,'Following',{userId:self.rest_id,screenName:selfName,count:100,includePromotedContent:false,withVoice:true,...(cursor?{cursor}:{})});
          for(const u of walk(data,x=>x.__typename==='User'&&x.rest_id)){
            const id=String(u.core?.screen_name||u.legacy?.screen_name||'').toLowerCase();
            if(id&&!seen.has(id)){seen.add(id);authors.push({id,label:'@'+id,kind:'creator'});}
          }
          const next=bottomCursor(data);
          if(!next)break;
          if(cursors.has(next))throw Park.error('PARSE',FAIL);
          cursors.add(next);
          cursor=next;
        }while(cursor);
        return authors;
      },
      async posts(input,options){const target=normalize(input),cursor=options?.cursor;
        if(target.kind==='community')return communityPosts(this,target,cursor);
        const cookies=await this.cookies.get(HOME+'/');
        if(!cookies.auth_token){
          if(this.store.get('account'))throw Park.error('LOGIN_REQUIRED','登录信息无效，请重新登录');
          const r=await xHttpGet(this,'https://api.fxtwitter.com/2/profile/'+target.id+'/media',{params:cursor?{cursor}:undefined,headers:{Cookie:'',Authorization:''}});
          if(!r.ok)throw Park.error('LOGIN_REQUIRED','匿名访问受限，请登录后重试');const d=r.json();if(d.code!==200)throw Park.error('LOGIN_REQUIRED','匿名访问受限，请登录后重试');
          const items=(d.results||[]).map(t=>({id:String(t.id),title:t.author?.name||t.author?.screen_name||'@'+target.id,uploader:t.author?.screen_name||'',authors:t.author?.screen_name?[t.author.screen_name]:[],text:t.text||'',url:t.url||HOME+'/'+target.id+'/status/'+t.id,date:isoDate(t.created_at),media:[...(t.media?.photos||[]).map(p=>({type:'image',url:p.url,preview:p.url})),...(t.media?.videos||[]).map(v=>({type:'video',url:v.url,preview:v.thumbnail_url||''}))]})).filter(p=>p.media.length);
          return {items,cursor:d.cursor?.bottom,hasNext:!!d.cursor?.bottom};
        }
        const user=await api(this,'UserByScreenName',{screen_name:target.id,withSafetyModeUserFields:true,withGrokTranslatedBio:false});const u=user.user?.result;
        if(!u?.rest_id)throw Park.error('NOT_FOUND','内容不存在或已被删除');
        const data=await api(this,'UserTweets',{userId:u.rest_id,screenName:target.id,count:20,includePromotedContent:false,withQuickPromoteEligibilityTweetFields:true,withVoice:true,...(cursor?{cursor}:{})});
        const bottom=bottomCursor(data);
        const items=timelinePosts(data,u.rest_id);
        if(!items.length&&!bottom&&u.privacy?.protected&&!u.relationship_perspectives?.following)throw Park.error('BLOCKED','访问受限，请在原站检查权限或手动关注、加入');
        return {items,cursor:bottom,hasNext:!!bottom&&bottom!==cursor};
      }
    }
  });
})();

// 更新订阅维度由本站插件声明，保留原有浏览入口。
Park.enableUpdateSubscriptions(Park.__pending, {"dimensions":[{"key":"posts","label":"频道或博主","hint":"用户名、频道名或主页链接"},{"key":"search","label":"搜索关键词","hint":"输入作品、作者或话题关键词"},{"key":"filter","label":"标签或作者筛选","hint":"从详情页标签菜单添加"}],"searchFilters":{"sort":"Latest"}});
