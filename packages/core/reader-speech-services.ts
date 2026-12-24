// Reading aloud as sound: a chapter's text is cut into pieces of a few
// paragraphs, always at the same places; each piece is made once, by its
// language's voice (see reader-speech-voices.ts), and kept in this browser, so
// listening again, or a stopped audiobook started again, costs nothing. A
// chapter's pieces are joined into one MP3, which keeps playing when a phone's
// screen locks. Audiobooks are made the same way.
//
// Part of the reader's main script, after reader-speech-voices.ts.

export { SERVICES_CSS, SERVICES_SCRIPT };

const SERVICES_CSS = String.raw`
#bt-audio button.link{background:none;border:0;color:var(--accent);cursor:pointer;padding:0;font:inherit;text-decoration:underline}
#bt-audio{position:fixed;z-index:50;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:12px;box-shadow:0 10px 40px rgba(0,0,0,.45);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;left:50%;top:max(4vh,env(safe-area-inset-top));transform:translateX(-50%);width:min(40em,calc(100vw - 16px));box-sizing:border-box;max-height:calc(92vh - env(safe-area-inset-top));display:flex;flex-direction:column;padding:14px 16px}
#bt-audio[hidden],#bt-audio [hidden]{display:none}
#bt-audio li{display:flex;gap:8px;align-items:center;padding:9px 8px;border-bottom:1px solid var(--line);cursor:pointer;user-select:none;-webkit-user-select:none}
#bt-audio li:focus{outline:2px solid var(--accent);outline-offset:-2px}
#bt-audio .box{flex:none;display:grid;place-items:center;width:22px;height:22px;border:1.5px solid var(--muted);border-radius:6px;box-sizing:border-box}
#bt-audio li[aria-checked=true] .box{background:var(--accent);border-color:var(--accent)}#bt-audio li[aria-checked=true] .box:after{content:"";width:5px;height:10px;margin-top:-3px;border:solid var(--bg);border-width:0 2.5px 2.5px 0;transform:rotate(45deg)}
#bt-audio li[aria-checked=true]{background:color-mix(in srgb,var(--accent) 20%,transparent)}#bt-audio li[aria-checked=true] .ct{font-weight:600}#bt-audio li[aria-checked=true] .cm{color:var(--text)}
/* the list is as long as it is, and scrolls with the options above it; what it comes to stays below */
#bt-audio{touch-action:pan-y;overscroll-behavior:contain}#bt-audio .ab-body{overflow:hidden auto;touch-action:pan-y;flex:1 1 auto;min-height:0;margin:0 -16px;padding:0 16px;overscroll-behavior:contain;-webkit-overflow-scrolling:touch}#bt-audio .dlg-list{overflow:visible;max-height:none;flex:none;margin:0}
#bt-audio .ab-opts{display:flex;flex-wrap:wrap;gap:8px 16px;margin:4px 0}#bt-audio .ab-opts label{display:flex;align-items:center;gap:6px}#bt-audio .ab-opts label{flex:1 1 220px;min-width:0;max-width:100%}#bt-audio .ab-opts label[hidden]{display:none}#bt-audio .ab-opts select{flex:1;min-width:0;background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px 8px;font:inherit}@media (pointer:coarse){#bt-audio .ab-opts select{font-size:16px}}
#bt-audio .ab-head{display:flex;align-items:center;gap:8px;position:sticky;top:0;z-index:1;background:var(--panel);padding:6px 0;border-bottom:1px solid var(--line)}#bt-audio .ab-head b{flex:1}#bt-audio .ab-head button{background:none;border:1px solid var(--line);border-radius:8px;padding:6px 12px;color:var(--text);font:inherit;cursor:pointer}
#bt-audio .ab-keep{display:flex;align-items:center;gap:8px;font-size:13px;margin:6px 0;cursor:pointer}#bt-audio .ab-foot .dlg-row{flex-wrap:wrap}#bt-audio .ab-foot{flex:none;border-top:1px solid var(--line);margin:0 -16px;padding:2px 16px 0}#bt-audio .ab-foot .dlg-note{margin:4px 0 0}
/* a phone on its side: too low for a list with fixed parts above and below it, so all of it scrolls */
@media (max-height:440px){#bt-audio{overflow:hidden auto}#bt-audio .ab-body{overflow:visible;flex:none}#bt-audio .ab-head{position:static}}
@media (max-width:600px),(max-height:600px){#bt-audio{top:max(6px,env(safe-area-inset-top));max-height:calc(100dvh - 12px - env(safe-area-inset-top));padding-bottom:max(10px,env(safe-area-inset-bottom))}}
#bt-audio .ct{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#bt-audio .cm{color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}
#bt-audio .dlg-row label{display:flex;align-items:center;gap:6px}
#bt-audio progress{appearance:none;-webkit-appearance:none;display:block;width:100%;height:10px;border:0;border-radius:5px;overflow:hidden;background:var(--line);margin:8px 0;flex:none}
#bt-audio progress::-webkit-progress-bar{background:var(--line)}
#bt-audio progress::-webkit-progress-value{background:var(--accent)}
#bt-audio progress::-moz-progress-bar{background:var(--accent)}
#bt-audio button:disabled{opacity:.55;color:var(--text);background:none;border-color:var(--line);cursor:default}
#bt-audio .total{margin:6px 0;font-variant-numeric:tabular-nums}
#bt-dl-menu button[aria-disabled=true]{color:var(--muted)}#bt-dl-menu .dl-why{display:block;font-size:12px;color:var(--muted)}
`;

const SERVICES_SCRIPT = String.raw`
// ==== speech as sound
var SVC_PIECE=1200;
spk.size=spkGet("size");if(["chapter","paragraph","sentence"].indexOf(spk.size)<0)spk.size="chapter";
// ---- the pieces of a chapter: [{lang,text,marks:[{i,s,a,b}]}], cut the same way every time
function svcChapterOf(i){var x=spkItems()[i];return x&&x.closest(".chapter")}
// a free voice always goes sentence by sentence: what was heard is there for the audiobook too.
// A paid one gets a chapter in long pieces: the pauses between its paragraphs are the voice's own,
// unless someone chose their length; only the one after a heading is ours
function svcOwnGap(x,next,gap,v,size){if(size!=="chapter"||!isPaid(v)||spkHow.para!==SPK_HOW.para)return gap;var h=function(y){return y&&(y.closest("h1,h2,h3,h4,h5,h6")||y.querySelector("h1,h2,h3,h4,h5,h6"))};return h(x)&&!h(next)?gap:0}
// A long chapter's sound is made in parts of about a quarter of an hour, so that pressing play doesn't
// make (or pay for) hours of it: each starts at a new scene, or else with a paragraph. The items
// they start at; the same for playing and for the audiobook, which shares what's made
var SVC_PART=15*60*SPEECH_CPS;
function svcScene(x){var w=x.closest(".pair,.solo"),p;if(!w)return false;if(w.classList.contains("scn"))return true;p=w.previousElementSibling;if(!p&&w.parentNode.matches(".blk")){p=w.parentNode.previousElementSibling;if(p&&p.matches(".blk"))p=p.lastElementChild}return !!p&&p.matches(".brk,.orn")}
function svcCuts(first,last){var L=spkItems(),at=[],sum=0,cuts={},i,from=0,k=0;for(i=first;i<=last;i++){if(!spkWanted(L[i]))continue;
  // never between a paragraph and its translation
  if(!(spkMode==="both"&&L[i].closest(".tgt")))at.push([i,sum]);sum+=spkText(L[i]).text.length}
 while(sum-from>SVC_PART*1.5){var best=null,score=1/0;for(;k<at.length;k++){var n=at[k][1]-from;if(n<SVC_PART*0.6)continue;if(n>SVC_PART*1.4&&best!==null)break;var far=Math.abs(n-SVC_PART)+(svcScene(L[at[k][0]])?0:SVC_PART);if(far<score){score=far;best=k}}
  if(best===null)break;cuts[at[best][0]]=1;from=at[best][1];k=best+1}return cuts}
function svcPieces(first,last,size){var L=spkItems(),out=[],cur=null,part=0,cuts=size==="chapter"?svcCuts(first,last):{};for(var i=first;i<=last;i++){if(!spkWanted(L[i]))continue;if(cuts[i]){part++;cur=null}var lang=vcCode(spkLang(L[i])),v=pickFor(lang),room=v.s==="free"?400:Math.min(SVC_PIECE,v.max||SVC_PIECE),t=spkText(L[i]).text,ss=spkSentences(t,lang),fresh=true;
  for(var s=0;s<ss.length;s++){var say=spkSaid(t.slice(ss[s][0],ss[s][1])),gap=svcOwnGap(L[i],i<last?L[i+1]:null,spkGap(L[i],s),v,size);
   if(!cur||cur.gap||cur.lang!==lang||cur.text.length+say.length+2>room||(size==="paragraph"&&fresh)||size==="sentence"||v.s==="free"){cur={lang:lang,pick:v,text:"",marks:[],gap:0,part:part};out.push(cur)}
   if(cur.text)cur.text+=fresh?"\n\n":" ";fresh=false;cur.marks.push({i:i,s:s,a:cur.text.length,b:cur.text.length+say.length});cur.text+=say;cur.gap=gap}}return out}
function svcSpan(ch){var L=spkItems(),a=-1,z=-1;L.forEach(function(x,i){if(ch.contains(x)){if(a<0)a=i;z=i}});return a<0?null:[a,z]}
// ---- made pieces, kept in this browser (in memory where it can't)
var svcDbP=null,svcMem=new Map(),svcAs=null,svcCh=null;
function svcDb(){if(!svcDbP)svcDbP=new Promise(function(ok){try{var q=indexedDB.open("bitextual-speech",2);q.onupgradeneeded=function(){["pieces","files"].forEach(function(n){if(!q.result.objectStoreNames.contains(n))q.result.createObjectStore(n)})};q.onsuccess=function(){ok(q.result)};q.onerror=function(){ok(null)};q.onblocked=function(){ok(null)}}catch(e){ok(null)}});return svcDbP}
function svcStore(mode,fn){return svcDb().then(function(db){if(!db)return undefined;return new Promise(function(ok){try{var t=db.transaction("pieces",mode),r=fn(t.objectStore("pieces"));t.oncomplete=function(){ok(r&&r.result)};t.onerror=t.onabort=function(){ok(undefined)}}catch(e){ok(undefined)}})})}
function svcId(p){var v=p.pick;return [v.s,v.m,v.v,p.lang,p.text].join("|")}
function svcHas(p){var id=svcId(p);if(svcMem.has(id))return Promise.resolve(true);return svcStore("readonly",function(o){return o.count(id)}).then(Boolean)}
function svcGot(p){var id=svcId(p);if(svcMem.has(id))return Promise.resolve(svcMem.get(id));return svcStore("readonly",function(o){return o.get(id)})}
function svcKeep(p,data){var id=svcId(p),v=p.pick,k=[v.s,v.m,v.v,p.lang].join("|"),made=vcJson("made")||{};if(!made[k]){made[k]={l:p.lang,p:v};spkPut("made",JSON.stringify(made))}return svcStore("readwrite",function(o){return o.put(data,id)}).then(function(r){if(r===undefined)svcMem.set(id,data)})}
function svcSaved(){return svcStore("readonly",function(o){return o.getAll()}).then(function(a){var n=0;(a||[]).forEach(function(x){n+=x.data.length});svcMem.forEach(function(x){n+=x.data.length});return n})}
// ---- an MP3's own frames (tags and the length header left out), and how long they last: joined, they are one MP3
var MP3_BR={1:[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320],2:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160]},MP3_SR=[44100,48000,32000];
function mp3Frames(u){var at=0,first=-1,end=0,sec=0,n=0;if(u[0]===73&&u[1]===68&&u[2]===51)at=10+((u[6]&127)<<21|(u[7]&127)<<14|(u[8]&127)<<7|u[9]&127);
 while(at+4<=u.length){if(u[at]!==255||(u[at+1]&224)!==224){at++;continue}var ver=u[at+1]>>3&3,layer=u[at+1]>>1&3,br=u[at+2]>>4,sr=u[at+2]>>2&3;if(layer!==1||ver===1||br===0||br===15||sr===3){at++;continue}
  var one=ver===3,rate=MP3_SR[sr]/(one?1:ver===2?2:4),len=Math.floor((one?144:72)*MP3_BR[one?1:2][br]*1000/rate)+(u[at+2]>>1&1);if(at+len>u.length&&n)break;
  if(!n++){var mono=u[at+3]>>6===3,h=at+4+(one?(mono?17:32):(mono?9:17)),tag=String.fromCharCode(u[h],u[h+1],u[h+2],u[h+3]);if(tag==="Xing"||tag==="Info"){at+=len;continue}}
  if(first<0)first=at;at+=len;end=Math.min(at,u.length);sec+=(one?1152:576)/rate}
 if(first<0)throw new Error("The service didn’t send an MP3.");return {data:u.slice(first,end),sec:sec}}
// the pause after a piece: empty MP3 frames of the piece's own kind
function svcGap(m,sec){var h=m.data,one=(h[1]>>3&3)===3,ver=h[1]>>3&3,rate=MP3_SR[h[2]>>2&3]/(one?1:ver===2?2:4),len=Math.floor((one?144:72)*MP3_BR[one?1:2][h[2]>>4]*1000/rate),per=(one?1152:576)/rate,n=Math.round(sec/per),out=new Uint8Array(n*len);
 for(var i=0;i<n;i++){out[i*len]=255;out[i*len+1]=h[1]|1;out[i*len+2]=h[2]&253;out[i*len+3]=h[3]}return {data:out,sec:n*per}}
function svcGaps(pieces,got){return got.map(function(m,k){var sec=pieces[k].gap;if(!sec)return {data:m.data,sec:m.sec,say:m.sec};var g=svcGap(m,sec),o=new Uint8Array(m.data.length+g.data.length);o.set(m.data);o.set(g.data,m.data.length);return {data:o,sec:m.sec+g.sec,say:m.sec}})}
// ---- asking for a piece; a busy provider is asked again a few times
function b64(t){var x=atob(t),u=new Uint8Array(x.length);for(var i=0;i<x.length;i++)u[i]=x.charCodeAt(i);return u}
function svcAsk(p,signal){var v=p.pick;if(v.s==="free")return freeMp3(v,p.text,signal).then(mp3Frames);var k=svcKey(v.s),url,h={"Content-Type":"application/json"},body,read=function(r){return r.arrayBuffer().then(function(a){return new Uint8Array(a)})};
 if(v.s==="xai"){url=SVC.xai.base+"/tts";h.Authorization="Bearer "+k;body={text:p.text,voice_id:v.v,language:p.lang,output_format:{codec:"mp3",sample_rate:24000,bit_rate:64000}}}
 else if(v.s==="elevenlabs"){url=SVC.elevenlabs.base+"/v1/text-to-speech/"+encodeURIComponent(v.v)+"?output_format=mp3_44100_64";h["xi-api-key"]=k;body={text:p.text,model_id:v.m};if(/v2_5/.test(v.m))body.language_code=p.lang}
 else if(v.s==="google"){url=SVC.google.base+"/text:synthesize";h["x-goog-api-key"]=k;body={input:{text:p.text},voice:{name:v.v,languageCode:v.v.split("-").slice(0,2).join("-")},audioConfig:{audioEncoding:"MP3"}};read=function(r){return r.json().then(function(j){return b64(j.audioContent)})}}
 else{url=SVC[v.s].base+"/audio/speech";h.Authorization="Bearer "+k;body={model:v.m,input:p.text,response_format:v.fmt||"mp3"};if(v.v)body.voice=v.v;
  // a voice that only sends plain sound (24 kHz, 16 bits): made an MP3 here
  if(v.fmt==="pcm")read=function(r){var rate=Number((/rate=(\d+)/.exec(r.headers.get("content-type")||"")||[])[1])||24000;return Promise.all([r.arrayBuffer(),freeLib()]).then(function(x){return x[1].encode(x[0],rate)})}}
 var tries=0;return (function go(){return fetch(url,{method:"POST",headers:h,body:JSON.stringify(body),signal:signal}).catch(function(e){if(e.name==="AbortError")throw e;throw new Error("Couldn’t reach "+SVC[v.s].name+". Check the connection.")}).then(function(r){
  if(r.ok)return read(r).then(mp3Frames);
  return r.text().then(function(t){var msg="";try{var j=JSON.parse(t),q=j.error||j.detail||j;msg=typeof q==="string"?q:q.message||""}catch(e){}var err=svcError(r.status,msg);
   if((r.status===429||r.status>=500)&&!/quota|credit/i.test(msg)&&tries++<4)return new Promise(function(ok){setTimeout(ok,Math.min(20000,(Number(r.headers.get("retry-after"))||Math.pow(2,tries))*1000))}).then(function(){if(signal&&signal.aborted)throw new DOMException("Stopped","AbortError");return go()});throw err})})})()}
var svcFlying=new Map();
function svcPiece(p,signal){return svcGot(p).then(function(g){if(g)return g;var id=svcId(p);if(svcFlying.has(id))return svcFlying.get(id);var q=svcAsk(p,signal).then(function(m){return svcKeep(p,m).then(function(){return m})});svcFlying.set(id,q);var gone=function(){svcFlying.delete(id)};q.then(gone,gone);return q})}
// all of these pieces, three at a time, in order
// stopping is at once, also when the piece being made isn't
function svcUntil(p,signal){return signal?Promise.race([p,new Promise(function(_,no){signal.addEventListener("abort",function(){no(new DOMException("Stopped","AbortError"))},{once:true})})]):p}
function svcAll(pieces,signal,step){var out=[],next=0,done=0;function work(){if(next>=pieces.length)return Promise.resolve();if(signal&&signal.aborted)return Promise.reject(new DOMException("Stopped","AbortError"));var k=next++;/* stopped: what a paid service was asked for still arrives, and is kept */return svcUntil(svcPiece(pieces[k],isPaid(pieces[k].pick)?undefined:signal),signal).then(function(m){out[k]=m;if(step)step(++done,pieces.length,pieces[k].text.length);return work()})}
 return Promise.all([work(),work(),work()]).then(function(){return out})}
// ---- money and time
function svcMoney(x){return x==null?"price unknown":x===0?"free":x<0.01?"under $0.01":"about $"+(x<10?x.toFixed(2):x.toFixed(1))}
function svcMins(chars){var m=Math.max(1,Math.round(chars/14/60));return m<60?m+" min":Math.floor(m/60)+" h "+(m%60)+" min"}
// how much text, how much of it is still to be made, and what that costs now (null: a price isn't known)
function svcCount(pieces){var price={};return Promise.all([Promise.all(pieces.map(svcHas)),Promise.all(pieces.map(function(p){return p.pick}).filter(function(v,i,a){return isPaid(v)&&a.indexOf(v)===i}).map(function(v){return vcFresh(v).then(function(x){price[v.s+v.m]=x})}))]).then(function(r){var all=0,left=0,cost=0;pieces.forEach(function(p,k){var n=p.text.length;all+=n;if(r[0][k])return;left+=n;var x=isPaid(p.pick)?price[p.pick.s+p.pick.m]:0;cost=cost==null||x==null?null:cost+n*x});return {all:all,left:left,cost:cost}})}
function svcReady(){var l=spkReadLangs();return l.length>0&&l.every(function(x){var p=pickOf(x);return p&&p.s!=="device"})}
// ---- playing: one sound element, unlocked by the tap that starts it
var aud=null,svcClip=null,svcNext=null,svcStop=null,svcQuiet=null;
function svcSilence(){if(svcQuiet)return svcQuiet;var n=8000,u=new Uint8Array(44+n),v=new DataView(u.buffer),w=function(o,t){for(var i=0;i<t.length;i++)u[o+i]=t.charCodeAt(i)};w(0,"RIFF");v.setUint32(4,36+n,true);w(8,"WAVEfmt ");v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,8000,true);v.setUint32(28,8000,true);v.setUint16(32,1,true);v.setUint16(34,8,true);w(36,"data");v.setUint32(40,n,true);u.fill(128,44);svcQuiet=URL.createObjectURL(new Blob([u],{type:"audio/wav"}));return svcQuiet}
function svcAudio(){if(aud)return aud;aud=new Audio();aud.preload="auto";aud.addEventListener("timeupdate",svcTick);
 aud.addEventListener("ended",function(){if(!spk.on||!svcClip||aud.loop)return;var z=svcClip;spk.i=z.last;spk.s=1e9;if(spkNextItemFrom(z)){spk.cont=true;spkSay()}else{spkPause();spkMsg("The end.")}});
 aud.addEventListener("pause",function(){if(spk.on&&svcClip&&!aud.loop&&!aud.ended&&!svcClip.swap)spkPause()});
 if(navigator.mediaSession){var set=function(n,f){try{navigator.mediaSession.setActionHandler(n,f)}catch(e){}};set("play",function(){if(!spk.on)spkPlay()});set("pause",function(){if(spk.on)spkPause()});set("previoustrack",function(){spkSkip(-1)});set("nexttrack",function(){spkSkip(1)});set("seekbackward",function(){aud.currentTime=Math.max(0,aud.currentTime-10)});set("seekforward",function(){aud.currentTime+=10})}return aud}
// after a clip: its last sentence's successor
function spkNextItemFrom(z){var m=z.pieces[z.pieces.length-1].marks,l=m[m.length-1];spk.i=l.i;spk.s=l.s;return spkMove(1)}
// the pieces to play from here, as one clip: to the end of the chapter, or one paragraph or sentence
// a free voice goes sentence by sentence, or by a whole chapter that was made beforehand
var freePrep={},freePrepStop=null;
function hasFree(){return vcAny(function(p){return p.s==="free"})}
function freePrepKey(i){var ch=svcChapterOf(i);return (ch?chapters.indexOf(ch):-1)+"|"+svcSig()}
function svcSize(i){return !hasFree()?spk.size:freePrep[freePrepKey(i)]?"chapter":"sentence"}
// a paid voice starts with a block or two (or all that's already made), the rest of the part follows
function svcFirst(plan){return Promise.all(plan.pieces.map(svcHas)).then(function(had){var n=had.indexOf(false);if(n<0)return plan;var at=0,p0=plan.pieces[0],m=p0.marks.filter(function(x){return x.i===spk.i&&x.s===spk.s})[0];if(m)at=m.a;
 n=Math.max(1,n);if(n===1&&p0.text.length-at<600)n=2;plan.pieces=plan.pieces.slice(0,n);plan.last=plan.pieces[plan.pieces.length-1].marks.slice(-1)[0].i;return plan})}
function svcBest(i,s,start){var key=freePrepKey(i);if(!hasFree()&&spk.size==="chapter"&&start)return svcFirst(svcPlan(i,s));if(!hasFree()||key in freePrep)return Promise.resolve(svcPlan(i,s));var sp=svcSpan(svcChapterOf(i));return svcCount(svcPieces(sp[0],sp[1],"chapter")).then(function(n){freePrep[key]=n.all>0&&!n.left;return svcPlan(i,s)})}
function svcPlan(i,s){var size=svcSize(i),ch=svcChapterOf(i),sp=svcSpan(ch),ps=svcPieces(size==="chapter"?sp[0]:i,size==="chapter"?sp[1]:i,size),k=ps.findIndex(function(p){return p.marks.some(function(m){return m.i===i&&m.s===s})});if(k<0)k=0;
 ps=size==="sentence"?ps.slice(k,k+1):ps.slice(k).filter(function(p,n,all){return p.part===all[0].part});
 // the device speaks for itself: a clip ends where its turn comes
 var own=ps.findIndex(function(p){return p.pick.s==="device"});if(own>=0)ps=ps.slice(0,own);return {ch:ch,pieces:ps,last:ps.length?ps[ps.length-1].marks.slice(-1)[0].i:i}}
function svcJoin(got){var at=[],t=0;got.forEach(function(m){at.push(t);t+=m.sec});return {at:at,say:got.map(function(m){return m.say}),sec:t,blob:new Blob(got.map(function(m){return m.data}),{type:"audio/mpeg"})}}
function svcTimeOf(z,i,s){for(var k=0;k<z.pieces.length;k++){var p=z.pieces[k];for(var q=0;q<p.marks.length;q++){var m=p.marks[q];if(m.i===i&&m.s===s)return z.at[k]+z.say[k]*m.a/Math.max(1,p.text.length)}}return -1}
function svcTick(){if(!svcClip||aud.loop||!spk.on)return;var z=svcClip,t=aud.currentTime+0.05,k=0;while(k+1<z.at.length&&z.at[k+1]<=t)k++;var p=z.pieces[k],len=z.say[k]||1,c=(t-z.at[k])/len*p.text.length,m=p.marks[0];p.marks.forEach(function(x){if(x.a<=c)m=x});
 if(m.i!==spk.i||m.s!==spk.s){spk.i=m.i;spk.s=m.s;spkShow()}
 // the next one is made shortly before it's needed
 if(hasFree()){if(!svcNext||!svcNext.busy&&Date.now()-svcNext.at>5000)svcFill(z)}else if(!svcNext&&z.sec-aud.currentTime<(spk.size==="chapter"?180:20))svcAhead(z)}
function svcAhead(z){var i=spk.i,s=spk.s,ok=spkNextItemFrom(z),plan=ok?svcPlan(spk.i,spk.s):null;spk.i=i;spk.s=s;spk.partsOf=null;var mine=svcNext={plan:plan};if(!plan||!plan.pieces.length||!spk.on)return;var eng=svcSig(),k=0;
 svcBest(plan.pieces[0].marks[0].i,plan.pieces[0].marks[0].s).then(function(best){var ps=best.pieces;
  // paused or closed: nothing more is asked for, until it plays again
  function go(){if(k>=ps.length)return Promise.resolve();if(!spk.on||svcNext!==mine||eng!==svcSig())return Promise.reject(new DOMException("Stopped","AbortError"));return svcPiece(ps[k++]).then(go)}
  return Promise.all([go(),go(),go()])}).catch(function(e){if(e.name==="AbortError"&&svcNext===mine)svcNext=null})}
// a free voice: the sentences from here to the chapter's end, and those of them that are ready as one clip: at least so many letters
function svcFrom(i,s){var sp=svcSpan(svcChapterOf(i)),ps=svcPieces(i,Math.min(i+40,sp[1]),"sentence"),k=ps.findIndex(function(p){return p.marks.some(function(m){return m.i===i&&m.s===s})}),own;ps=ps.slice(Math.max(0,k),k+60);own=ps.findIndex(function(p){return p.pick.s==="device"});return own<0?ps:ps.slice(0,own)}
// a free voice: sentences are made two at a time, and the sound starts as soon as each of the next
// ones will be ready before it's needed, at the speed measured on this device (speech.js keeps it)
function svcSoon(sec,had,made,k,v,gone,rate){var heard=0,make=0;if(gone>10)return true;for(var q=0;q<sec.length&&q<k+5;q++){if(!had[q])make+=sec[q]/v;if(q>=k&&!made[q]&&make*1.1+sec[q]/v/2-gone>heard)return false;heard+=sec[q]/rate;if(q===k-1&&heard>=15)return true}return true}
// how many are asked for at a time: enough for every worker (speech.js), the others wait
function svcHands(p){return p.pick.s==="free"?spkGet("cores")==="low"?2:4:2}
function svcBegin(plan,run){var ps=svcFrom(spk.i,spk.s).slice(0,16);if(!ps.length)return plan;return Promise.all(ps.map(svcHas)).then(function(had){return new Promise(function(ok,no){
 var made=had.slice(),sec=ps.map(function(p){return p.text.length/SPEECH_CPS}),warm=freeOn.length>0,one=Number(spkGet("speed:"+String(ps[0].pick.v).split(":")[0]))||1,both=Number(spkGet("speed:"+String(ps[0].pick.v).split(":")[0]+":all"))||one,rate=warm?both:(one+both)/2,t0=0,next=0,over=false,timer,
 look=function(){if(over)return;if(run!==spk.run||!spk.on){over=true;clearInterval(timer);no(new DOMException("Stopped","AbortError"));return}var k=made.indexOf(false);if(k<0)k=ps.length;
  if(k&&svcSoon(sec,had,made,k,rate,t0?(Date.now()-t0)/1000:0,spkRate)){over=true;clearInterval(timer);plan.pieces=ps.slice(0,k);plan.last=ps[k-1].marks.slice(-1)[0].i;ok(plan)}},
 work=function(){while(next<ps.length&&made[next])next++;if(over||next>=ps.length)return;var q=next++;svcPiece(ps[q]).then(function(){made[q]=true;look();work()},function(e){if(!over){over=true;clearInterval(timer);no(e)}})};
 look();if(over)return;timer=setInterval(look,150);if(ps[0].pick.s==="free")freeEngine(ps[0].pick).then(function(){t0=Date.now()},function(){});else t0=Date.now();for(var h=svcHands(ps[0]);h>0;h--)work()})})}
// while a clip plays, the sentences after it, two at a time: about two minutes ahead of what's
// heard, or (if chosen) all of the chapter, and the next one when this one's end is that near
var svcFillRun=0,SVC_NEAR=120;
spk.ahead=spkGet("ahead")==="chapter"?"chapter":"near";
function svcFill(z){var i=spk.i,s=spk.s,run=++svcFillRun,eng=svcSig(),ps=[],k=0,mine=svcNext={busy:true},want=(SVC_NEAR-(z.sec-aud.currentTime))*SPEECH_CPS,sum=0,ch=svcChapterOf(z.last),next=null,full=false;
 for(var t=0,from=z;t<60&&!full&&spkNextItemFrom(from);t++){var more=svcFrom(spk.i,spk.s),here=svcChapterOf(spk.i);if(!more.length)break;if(spk.ahead==="chapter"&&here!==ch){if(!next&&sum>=want||next&&here!==next)break;next=here}
  for(var q=0;q<more.length&&!full;q++){if(spk.ahead!=="chapter"&&sum>=want)full=true;else{ps.push(more[q]);sum+=more[q].text.length}}from={pieces:more}}
 spk.i=i;spk.s=s;spk.partsOf=null;
 var go=function(){if(k>=ps.length||run!==svcFillRun||!spk.on||eng!==svcSig())return Promise.resolve();return svcPiece(ps[k++]).then(go)},rest=function(){if(svcNext===mine)svcNext={at:Date.now()}};var hands=[];if(ps.length)for(var h=svcHands(ps[0]);h>0;h--)hands.push(go());Promise.all(hands).then(rest,rest)}
function svcStart(){var run=++spk.run,a=svcAudio();clearTimeout(spk.wait);if(spkSynth&&(spkSynth.speaking||spkSynth.pending))spkSynth.cancel();spkShow();
 // still inside the clip that's loaded: only move
 if(svcClip&&svcClip.key===svcSig()){var t=svcTimeOf(svcClip,spk.i,spk.s);if(t>=0){a.loop=false;a.playbackRate=spkRate;if(Math.abs(a.currentTime-t)>0.05||a.ended)a.currentTime=t;a.play().catch(svcBlocked);return}}
 if(freePrepStop)freePrepStop.abort();svcNext=null;svcClip=null;var plan=svcPlan(spk.i,spk.s);if(!plan.pieces.length){spkPause();return}
 // said only when there really is a wait
 var cont=spk.cont,shown=false,note="Generating audio…",tell=function(t){note=t;if(shown)spkMsg(t)},slow=setTimeout(function(){if(run===spk.run&&spk.on){shown=true;spkMsg(note)}},400),starve=setTimeout(function(){if(run===spk.run&&spk.on&&cont&&hasFree()){shown=false;spkStarved(d.hidden)}},8000);spk.cont=false;spkMsg("");if(!cont)svcFillRun++;
 // silence meanwhile: the tap's permission to play, and a locked phone's page, are kept
 a.loop=true;a.src=svcSilence();a.play().catch(function(){});if(svcStop)svcStop.abort();svcStop=new AbortController();var sig=svcStop.signal;
 svcBest(spk.i,spk.s,!cont).then(function(best){plan=best;return hasFree()&&svcSize(spk.i)==="sentence"?svcBegin(plan,run):plan}).then(function(best){plan=best;var count=function(n){tell("Generating audio… "+n+" of "+plan.pieces.length)};if(plan.pieces.length>1)count(0);
  return svcAll(plan.pieces,sig,function(n,all){if(run===spk.run&&all>1)count(n)})}).then(function(got){clearTimeout(slow);clearTimeout(starve);if(run!==spk.run||!spk.on)return;var z=svcJoin(svcGaps(plan.pieces,got));z.pieces=plan.pieces;z.last=plan.last;z.key=svcSig();z.swap=true;
  if(aud.dataset.url)URL.revokeObjectURL(aud.dataset.url);var url=URL.createObjectURL(z.blob);aud.dataset.url=url;svcClip=z;a.loop=false;a.src=url;a.playbackRate=spkRate;a.defaultPlaybackRate=spkRate;var t=Math.max(0,svcTimeOf(z,spk.i,spk.s));
  a.addEventListener("loadedmetadata",function(){if(t>0)a.currentTime=t},{once:true});
  if(navigator.mediaSession&&window.MediaMetadata)navigator.mediaSession.metadata=new MediaMetadata({title:sectionTitle(plan.pieces.length?spkItems()[plan.pieces[0].marks[0].i]:null)||d.title,album:d.title,artist:svcAuthor()});
  var ch=svcChapterOf(spk.i);if(cont&&svcCh&&svcCh!==ch)svcSweep(svcCh,ch);svcCh=ch;
  spkMsg("");return a.play().then(function(){z.swap=false},svcBlocked)}).catch(function(e){clearTimeout(slow);clearTimeout(starve);if(run!==spk.run||e.name==="AbortError")return;spkPause();spkMsg(e.message||String(e))})}
function svcBlocked(e){if(e&&e.name==="AbortError"&&(!spk.on||!aud||!aud.paused))return;spkPause();spkMsg("Press play to start.")}
function svcSig(){return [spk.size,spkMode,JSON.stringify(spkHow)].concat(spkReadLangs().map(function(l){var p=pickOf(l);return p?[l,p.s,p.m,p.v].join(":"):l})).join()}
function svcAuthor(){var x=d.querySelector(".titlepage .author");return x?x.textContent.trim():""}
function svcHalt(){if(svcStop){svcStop.abort();svcStop=null}if(aud){aud.loop=false;aud.pause()}}
// what playing on from here will cost: this chapter, and the book
function svcQuote(){var sp=svcSpan(svcChapterOf(spk.i)),ps=svcPieces(sp[0],sp[1],svcSize(spk.i)).filter(function(p){return p.marks[p.marks.length-1].i>=spk.i});return Promise.all([svcCount(ps),Promise.all(spkReadLangs().map(function(l){var p=pickOf(l),n=0;spkItems().forEach(function(y){if(spkWanted(y)&&vcCode(spkLang(y))===l)n+=spkSaid(spkText(y).text).length});return vcFresh(p).then(function(x){return x==null?null:n*x})}))]).then(function(r){return {left:r[0].left,cost:r[0].cost,book:r[1].reduce(function(a,x){return a==null||x==null?null:a+x},0)}})}
// another voice, or another way of making the sound
function svcChanged(){svcClip=null;svcNext=null;if(spk.on)spkPause();if(spk.el){spkMsg("");spkMenuFill()}}
// ---- free voices: Pocket, Kitten, Piper, eSpeak (packages/web/speech), or someone's own model
var FREE_AT=root.getAttribute("data-speech")||"https://anaxonda.github.io/bitextual-epub/lib/speech/speech.js";
var freeMod=null,freeOn=[];
// an extension's pages may not load code from a website: there the engine comes with the extension
var freeCan=root.hasAttribute("data-speech")||/^(https?|file):$/.test(location.protocol)||(location.protocol==="blob:"&&/^https?:/.test(location.origin));
function freeLib(){if(!freeMod){freeMod=import(FREE_AT);freeMod.catch(function(){freeMod=null})}return freeMod.catch(function(){throw new Error("Couldn’t load the voice engine. Check the connection.")})}
// the engine with a voice, ready; a phone keeps one in memory, a computer two
function freeEngine(f,progress){var l=f.l,key=l+"|"+f.v,on=freeOn.filter(function(x){return x.key===key})[0];if(on)return on.p;
 var room=navigator.maxTouchPoints>1&&Math.min(screen.width,screen.height)<900?1:2;while(freeOn.length>=room){var old=freeOn.shift();old.p.then(function(t){t.dispose()},function(){})}
 var p=freeLib().then(function(m){if(!f.own)return m.load({lang:l,source:{voice:f.v},onProgress:progress});if(f.own.repo)return m.load({lang:l,source:{repo:f.own.repo,onnx:f.own.onnx},onProgress:progress});
  return svcFile("get","own:"+l).then(function(files){if(!files)throw new Error("The voice’s files are gone from this browser. Add them again.");return m.load({lang:l,source:{files:files}})})});
 var rec={key:key,p:p};freeOn.push(rec);p.catch(function(){freeOn=freeOn.filter(function(x){return x!==rec})});return p}
function freeMp3(f,text,signal){return freeEngine(f).then(function(t){return t.mp3(text,{signal:signal,rate:spkRate})})}
function svcFile(op,k,v){return svcDb().then(function(db){if(!db)return undefined;return new Promise(function(ok,no){var t=db.transaction("files",op==="get"?"readonly":"readwrite"),r=op==="get"?t.objectStore("files").get(k):op==="put"?t.objectStore("files").put(v,k):t.objectStore("files").clear();t.oncomplete=function(){ok(op==="get"?r.result:true)};t.onerror=t.onabort=function(){no(new Error("There isn’t room in this browser to keep the voice."))}})})}
function freeWipe(){freeOn.forEach(function(x){x.p.then(function(t){t.dispose()},function(){})});freeOn=[];try{Object.keys(localStorage).forEach(function(k){if(k.indexOf(SPKP+"have:")===0||k.indexOf(SPKP+"own:")===0)localStorage.removeItem(k)})}catch(x){}return Promise.all([freeLib().then(function(m){return m.clearCache()}),svcFile("clear")])}
// a locked phone makes speech slower, some voices then slower than it's spoken: stopped, rather than in bits
function spkStarved(off){var l=vcCode(spkLang(spkItems()[spk.i])),other=function(){vcOpen(vcListView(l))};if(off)spkPause();spkMsg(off?"Paused: this voice can’t keep up with the screen off.":"This voice is slow on this device.","Prepare chapter",freePrepare,"Use a faster voice",other)}
// the whole chapter at once
function freePrepare(){if(freePrepStop){freePrepStop.abort();spkMsg("Stopping…");return}spkPause();svcClip=null;var stop=freePrepStop=new AbortController(),key=freePrepKey(spk.i),sp=svcSpan(svcChapterOf(spk.i)),ps=svcPieces(sp[0],sp[1],"chapter"),hold=null,tot=0;ps.forEach(function(p){tot+=p.text.length});
 if(navigator.wakeLock)navigator.wakeLock.request("screen").then(function(l){hold=l;if(freePrepStop!==stop)l.release()},function(){});
 var say=function(n){spkMsg("Preparing the chapter… "+n+"%","Stop",freePrepare)};say(0);
 svcAll(ps,stop.signal,function(n,all){say(Math.round(100*n/all))}).then(function(){freePrep[key]=true;return "Chapter ready."},function(e){return e.name==="AbortError"?"Stopped. What’s made is kept.":e.message||String(e)}).then(function(t){freePrepStop=null;if(hold)hold.release();spkMsg(t)})}
// someone's own: an address on Hugging Face, or the files
function freeAdd(l,repo,files){var say=function(t){var x=d.getElementById("vc-say");if(x)x.textContent=t},done=function(own){var v={s:"free",m:"free",v:"own:"+own.name,l:l,name:own.name,from:"Yours",price:0,own:own,langs:[l]};freeOn=freeOn.filter(function(x){if(x.key.indexOf(l+"|own:")===0){x.p.then(function(t){t.dispose()},function(){});return false}return true});say("Trying it…");
   return freeEngine(v,function(p){if(p.total)say("Downloading… "+Math.round(p.loaded/1e6)+" of "+Math.round(p.total/1e6)+" MB")}).then(function(t){return t.mp3("1, 2, 3.",{})}).then(function(){spkPut("own:"+l,JSON.stringify(own));toast(own.name+" added.");if(vc.at.length>1)vc.at.pop();vcUse(l,v)},function(e){say("That didn’t work: "+(e&&e.message||e))})};
 if(repo){var m=/^(?:hf:\/\/|https?:\/\/huggingface\.co\/)?([\w.-]+\/[\w.-]+?)(?:\/.*)?$/.exec(repo.trim());if(!m){say("That isn’t a Hugging Face address. It looks like owner/name.");return}say("Looking…");
  return fetch("https://huggingface.co/api/models/"+m[1]).then(function(r){if(!r.ok)throw new Error(r.status===401||r.status===404?"There’s no public model at that address.":"Hugging Face answered with an error ("+r.status+").");return r.json()}).then(function(j){if(j.gated)throw new Error("This model asks you to sign in to Hugging Face first. Download its files there, then choose them here.");
    var n=(j.siblings||[]).map(function(x){return x.rfilename}),miss=[],px=n.filter(function(f){return /\.onnx$/.test(f)&&n.indexOf(f+".json")>=0});if(px.length)return done({name:px[0].split("/").pop().replace(/\.onnx$/,""),repo:m[1],onnx:px[0]});if(n.indexOf("model.q8.gguf")<0&&n.indexOf("model.safetensors")<0)miss.push("model.q8.gguf");["config.json","tokenizer.json"].forEach(function(f){if(n.indexOf(f)<0)miss.push(f)});if(miss.length)throw new Error("This one won’t work here: it has no "+miss.join(" or ")+".");return done({name:m[1].split("/")[1],repo:m[1]})}).catch(function(e){say(e.message||String(e))})}
 say("Reading the files…");return freeLib().then(function(m2){return m2.filesOf(files)}).then(function(f){if(f.missing.length)throw new Error("Also needed: "+f.missing.join(" and ")+". Choose all the files together; they’re usually on the page the model came from.");
  return svcFile("put","own:"+l,f).then(function(){return done({name:f.onnx?f.onnx.name.replace(/\.onnx$/i,""):Object.keys(f.voices)[0]||"My model",files:true})})}).catch(function(e){say(e.message||String(e))})}
// ==== audiobooks
// chapters: [{name,from,to}] in seconds, for one file that holds several
function id3(tags,chapters){var enc=new TextEncoder(),fr=[];
 function frame(k,body){var n=body.length,f=new Uint8Array(10+n);for(var i=0;i<4;i++)f[i]=k.charCodeAt(i);f[4]=n>>21&127;f[5]=n>>14&127;f[6]=n>>7&127;f[7]=n&127;f.set(body,10);return f}
 function text(k,v){return frame(k,new Uint8Array([3].concat([].slice.call(enc.encode(String(v))))))}
 function u32(n){return [n>>>24&255,n>>>16&255,n>>>8&255,n&255]}
 Object.keys(tags).forEach(function(k){if(tags[k])fr.push(text(k,tags[k]))});
 // the list of chapters holds at most 255
 if(chapters&&chapters.length>1){var some=chapters.slice(0,255),ids=[];some.forEach(function(c,i){ids=ids.concat([].slice.call(enc.encode("c"+i)),[0])});fr.push(frame("CTOC",new Uint8Array([].concat([].slice.call(enc.encode("toc")),[0,3,some.length],ids))));
  some.forEach(function(c,i){fr.push(frame("CHAP",new Uint8Array([].concat([].slice.call(enc.encode("c"+i)),[0],u32(Math.round(c.from*1000)),u32(Math.round(c.to*1000)),u32(4294967295),u32(4294967295),[].slice.call(text("TIT2",c.name))))))})}
 var n=0;fr.forEach(function(f){n+=f.length});var o=new Uint8Array(10+n),at=10;o.set([73,68,51,4,0,0,n>>21&127,n>>14&127,n>>7&127,n&127]);fr.forEach(function(f){o.set(f,at);at+=f.length});return o}
var abStop=null,abAnchor=null;
// ---- what's made of each chapter, and in which voices
function svcMadeIds(){return svcStore("readonly",function(o){return o.getAllKeys()}).then(function(a){var s=new Set(a||[]);svcMem.forEach(function(v,k){s.add(k)});return s})}
function svcForget(ids){ids=Array.from(ids);if(!ids.length)return Promise.resolve();ids.forEach(function(k){svcMem.delete(k)});freePrep={};return svcStore("readwrite",function(o){ids.forEach(function(k){o.delete(k)})})}
// a chapter's pieces: a language that isn't all made in the chosen voice, but is in another, is taken from that one
function abChapter(i,keys){var sp=svcSpan(chapters[i]);if(!sp)return null;var cut=function(as){svcAs=as;try{return svcPieces(sp[0],sp[1],"chapter")}finally{svcAs=null}},ps=cut(null),made=vcJson("made")||{},as={},other=false,has=function(p){return keys.has(svcId(p))};if(!ps.length)return null;
 ps.map(function(p){return p.lang}).filter(function(l,n,a){return a.indexOf(l)===n}).forEach(function(l){var mine=function(p){return p.lang===l};if(ps.filter(mine).every(has))return;
  Object.keys(made).some(function(k){if(made[k].l!==l)return false;var one={};one[l]=made[k].p;var q=cut(one).filter(mine);if(!q.length||!q.every(has))return false;as[l]=made[k].p;other=true;return true})});
 if(other)ps=cut(as);var r={i:i,pieces:ps,all:0,have:0,other:other,names:[],voice:""};ps.forEach(function(p){r.all+=p.text.length;if(has(p))r.have+=p.text.length;if(r.names.indexOf(p.pick.name)<0)r.names.push(p.pick.name)});r.voice=ps.map(function(p){return [p.pick.s,p.pick.m,p.pick.v].join("|")}).filter(function(v,n,a){return a.indexOf(v)===n}).sort().join();r.ready=r.have===r.all;return r}
function abSize(letters){var n=letters/14*8/1000;return n<10?Math.max(0.1,n).toFixed(1)+" MB":Math.round(n)+" MB"}
// how long a free voice takes here: at the speed measured on this device, or a careful guess
function abTakes(pieces){var s=0;pieces.forEach(function(p){if(p.pick.s!=="free")return;var k=String(p.pick.v).split(":")[0],v=Number(spkGet("speed:"+k+":all"))||Number(spkGet("speed:"+k))||({espeak:30,piper:2,kitten:1.5}[k]||1.2);s+=p.text.length/SPEECH_CPS/v});return s/60}
// audiobooks begun and not finished: their audio isn't cleared away
function abHeld(set){if(set)spkPut("hold",JSON.stringify(set));return vcJson("hold")||[]}
function abHoldKey(i){return d.title+"|"+i}
// audio isn't kept, unless asked: once the voice has gone on to another chapter, what's behind it goes
function svcSweep(from,to){if(spkGet("keep")==="1")return;var held=abHeld(),a=chapters.indexOf(from),z=chapters.indexOf(to),ids=function(i){var sp=chapters[i]&&svcSpan(chapters[i]);return sp?svcPieces(sp[0],sp[1],"chapter").concat(spk.size==="chapter"||hasFree()?[]:svcPieces(sp[0],sp[1],spk.size)).map(svcId):[]};
 if(held.length){if(a>=0&&held.indexOf(abHoldKey(a))<0)svcForget(ids(a));return}
 var stay=new Set();for(var i=z;i<z+4;i++)ids(i).forEach(function(k){stay.add(k)});svcMadeIds().then(function(all){return svcForget(Array.from(all).filter(function(k){return !stay.has(k)}))})}
function abLeave(e){e.preventDefault();e.returnValue=""}
function openAudiobook(){if(!svcReady()){var l=spkReadLangs().filter(function(x){var p=pickOf(x);return !p||p.s==="device"})[0];if(pickOf(l))toast("System speech can’t be saved. Choose another voice.");vcAsk(l,function(){if(svcReady())openAudiobook()});return}
 var x=dialog("bt-audio","Make an audiobook"),fresh=!x.querySelector(".dlg-list");
 if(fresh){x.insertAdjacentHTML("beforeend",'<div class="ab-body"><div class="ab-opts"><label>Read<select data-ab-read><option value="src">Original</option><option value="tgt">Translation</option><option value="both">Both, paragraph by paragraph</option></select></label><label>Save as<select data-ab-as><option value="many">One MP3 per chapter</option><option value="one">One MP3, with chapter marks</option></select></label><label data-ab-splits>Split long chapters<select data-ab-split><option value="0">Never</option><option value="15">Every 15 min</option><option value="30">Every 30 min</option><option value="60">Every hour</option></select></label></div><p class="dlg-note ab-voice"></p><label class="ab-keep"><input type="checkbox" data-ab-keep> Keep a copy in this browser for Read aloud</label><div class="ab-head"><b>Chapters</b><button data-all="0">Clear</button><button data-all="1">Whole book</button></div><ul class="dlg-list" role="group" aria-label="Chapters"></ul></div><div class="ab-foot"><p class="total" aria-live="polite"></p><p class="dlg-note ab-slow" hidden></p><progress hidden max="1" value="0" aria-label="Audiobook progress"></progress><div class="dlg-row"><button class="primary" data-go>Make the audiobook</button><button data-stop hidden>Stop</button><button data-part hidden></button><button data-ready hidden></button><button data-del hidden></button><span class="dlg-note" role="status"></span></div></div>');
  x.querySelector("[data-ab-read]").closest("label").hidden=plainBook;x.querySelector("[data-ab-read]").value=spkMode;
  var list=x.querySelector(".dlg-list");chapters.forEach(function(c,i){var li=d.createElement("li");li.setAttribute("role","checkbox");li.tabIndex=0;li.setAttribute("aria-checked",i===currentChapter()?"true":"false");li.setAttribute("data-n",String(i));li.innerHTML='<span class="box" aria-hidden="true"></span><span class="ct"></span><span class="cm"></span>';li.querySelector(".ct").textContent=c.getAttribute("data-title")||"Part "+(i+1);list.appendChild(li)});abAnchor=currentChapter();
  var tick=function(li,shift){var n=Number(li.getAttribute("data-n"));if(shift&&abAnchor!=null){var on=list.children[abAnchor].getAttribute("aria-checked");for(var k=Math.min(n,abAnchor);k<=Math.max(n,abAnchor);k++)list.children[k].setAttribute("aria-checked",on)}else{li.setAttribute("aria-checked",li.getAttribute("aria-checked")==="true"?"false":"true");abAnchor=n}x.querySelector("[role=status]").textContent="";x.count()};
  list.addEventListener("click",function(e){var li=e.target.closest("li");if(li&&!abStop)tick(li,e.shiftKey)});
  list.addEventListener("keydown",function(e){var li=e.target.closest("li");if(!li||abStop)return;if(e.key===" "||e.key==="Enter"){e.preventDefault();tick(li,e.shiftKey)}else if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();var nx=e.key==="ArrowDown"?li.nextElementSibling:li.previousElementSibling;if(nx)nx.focus()}});
  x.querySelector("[data-ab-as]").onchange=function(){x.count()};
  x.querySelector("[data-ab-split]").onchange=function(){spkPut("split:"+(vcPicks().some(isPaid)?"paid":"free"),this.value)};
  x.querySelector("[data-ab-keep]").onchange=function(){spkPut("keep",this.checked?"1":"0")};
  // not kept: gone when the window closes, so that a download that failed can be done again
  new MutationObserver(function(){if(!x.hidden||abStop||!x.used)return;var used=x.used;x.used=null;if(spkGet("keep")!=="1"){svcForget(used);svcClip=null}}).observe(x,{attributes:true,attributeFilter:["hidden"]});
  x.querySelector("[data-ab-read]").onchange=function(){spkMode=this.value;spkPut("read",spkMode);svcChanged();x.count()};
  x.addEventListener("click",function(e){var y=e.target.closest("button");if(!y)return;if(y.hasAttribute("data-all")&&!abStop){[].forEach.call(list.children,function(li){li.setAttribute("aria-checked",y.getAttribute("data-all")==="1"?"true":"false")});x.count()}else if(y.hasAttribute("data-go"))abMake(x);else if(y.hasAttribute("data-ready"))abMake(x,true);else if(y.hasAttribute("data-part")){if(x.files)abSave(x.files.slice(),false)}
   else if(y.hasAttribute("data-del")){var gone=x.rows.filter(function(q){return q&&list.children[q.i].getAttribute("aria-checked")==="true"&&q.have});if(!abStop&&confirm("Delete the audio of "+(gone.length===1?"this chapter":gone.length+" chapters")+"?"+(gone.some(function(q){return q.pieces.some(function(p){return isPaid(p.pick)})})?" Making it again costs again.":""))){var ids=[];gone.forEach(function(q){q.pieces.forEach(function(p){ids.push(svcId(p))})});abHeld(abHeld().filter(function(k){return !gone.some(function(q){return abHoldKey(q.i)===k})}));svcClip=null;svcForget(ids).then(x.count)}}else if(y.hasAttribute("data-stop")&&abStop)abStop.abort();else if(y.hasAttribute("data-voice")){closeDialog(x);vcOpen(["settings"],openAudiobook)}});
  x.count=function(){var some=list.querySelectorAll("[aria-checked=true]").length,many=list.children.length;x.querySelector(".ab-head b").textContent=some===many?"All "+many+" chapters":some?some+" of "+many+" chapters":"Chapters";x.querySelector("[data-all=\"0\"]").hidden=!some;x.querySelector("[data-all=\"1\"]").hidden=some===many;
  var run=x.run=(x.run||0)+1,ready=svcReady(),picks=vcPicks(),pays=picks.some(isPaid);
   x.querySelector(".ab-voice").innerHTML="Voice: "+(ready?esc(picks.map(function(p){return p.name}).filter(function(n,i,a){return a.indexOf(n)===i}).join(" and ")):"none that can be saved")+'. <button class="link" data-voice>Change</button>';if(!ready){x.querySelector("[data-go]").disabled=true;x.querySelector(".total").textContent="";return}
   var split=x.querySelector("[data-ab-split]");split.value=spkGet("split:"+(pays?"paid":"free"))||(pays?"0":"15");x.querySelector("[data-ab-keep]").checked=spkGet("keep")==="1";
   Promise.all([Promise.all(picks.map(vcFresh)),svcMadeIds()]).then(function(got){if(run!==x.run)return;var by={},keys=got[1];picks.forEach(function(p,i){by[p.s+p.m]=got[0][i]});
    var rows=x.rows=[].map.call(list.children,function(li,i){return abChapter(i,keys)}),n={all:0,left:0,have:0,cost:0},todo=[],voices=[],picked=[],long=false;
    rows.forEach(function(q,i){var li=list.children[i],cm=li.querySelector(".cm"),cost=0,on=li.getAttribute("aria-checked")==="true";if(!q){cm.textContent="no text";return}if(q.all>SVC_PART*1.5)long=true;
     q.pieces.forEach(function(p){if(keys.has(svcId(p)))return;var y=isPaid(p.pick)?by[p.pick.s+p.pick.m]:0;cost=cost==null||y==null?null:cost+p.text.length*y;if(on)todo.push(p)});
     cm.textContent=q.ready?"Ready · "+(q.other?q.names.join(", ")+" · ":"")+abSize(q.all):(q.have?Math.max(1,Math.floor(100*q.have/q.all))+"% · ":"")+(pays&&cost!=null?svcMoney(cost)+" · ":"")+svcMins(q.all);
     if(on){picked.push(q);n.all+=q.all;n.have+=q.have;n.left+=q.all-q.have;n.cost=n.cost==null||cost==null?null:n.cost+cost;if(voices.indexOf(q.voice)<0)voices.push(q.voice)}});
    var as=x.querySelector("[data-ab-as]"),mixed=voices.length>1,busy=Boolean(abStop),ready=picked.filter(function(q){return q.ready}).length,mins=abTakes(todo),slow=x.querySelector(".ab-slow"),b=function(k){return x.querySelector("[data-"+k+"]")};
    // chapters in different voices don't go into one file
    if(mixed)as.value="many";as.disabled=busy||mixed;as.title=mixed?"The chapters are in different voices":"";x.querySelector("[data-ab-splits]").hidden=!long||as.value==="one";
    b("go").disabled=!n.all||busy;b("go").textContent=n.all&&!n.left?"Download":"Make the audiobook";b("ready").hidden=busy||!ready||ready===picked.length;b("ready").textContent="Download the "+ready+" ready";b("del").hidden=busy||!n.have;b("del").textContent="Delete audio ("+abSize(n.have)+")";
    x.querySelector(".total").textContent=n.all?(!n.left?"Already made":!pays?"Free":"Cost: "+svcMoney(n.cost)+(n.have?" (the rest is already made)":""))+". "+svcMins(n.all)+" of audio, about "+abSize(n.all)+".":"Choose the chapters to read.";
    slow.hidden=mins<1;slow.textContent=mins<1?"":"Takes about "+svcMins(mins*60*14)+" on this device."+(mins>30?" Better a few chapters at a time, or a paid voice.":"")+" Keep this page open and the screen on: leaving stops it. What’s made is kept."}).catch(function(e){x.querySelector(".total").textContent=e.message||String(e)})}}
 x.count();openDialog(x);if(fresh&&currentChapter()>2){var li0=x.querySelectorAll("li")[currentChapter()];if(li0)li0.scrollIntoView({block:"center"})}}
// what's made, as files: one with chapter marks, or one for each chapter (or part), together in a zip
function abSave(files,one){var tags=function(f){return id3({TIT2:f.title,TALB:d.title,TPE1:svcAuthor(),TRCK:f.track,TCON:"Audiobook"})};
 if(one){var t=0,parts=[id3({TIT2:d.title,TALB:d.title,TPE1:svcAuthor(),TCON:"Audiobook"},files.map(function(f){var c={name:f.title,from:t,to:t+f.sec};t=c.to;return c}))];files.forEach(function(f){parts=parts.concat(f.parts)});saveBlob(new Blob(parts,{type:"audio/mpeg"}),fileBase()+".audiobook.mp3");return Promise.resolve()}
 if(files.length===1){saveBlob(new Blob([tags(files[0])].concat(files[0].parts),{type:"audio/mpeg"}),fileBase()+"."+files[0].short+".mp3");return Promise.resolve()}
 return zipFiles(files.map(function(f){var all=[tags(f)].concat(f.parts),size=0,at=0;all.forEach(function(u){size+=u.length});var o=new Uint8Array(size);all.forEach(function(u){o.set(u,at);at+=u.length});return {name:f.name,data:o,store:true}})).then(function(z){saveBlob(new Blob([z],{type:"application/zip"}),fileBase()+".audiobook.zip")})}
function abMake(x,readyOnly){if(abStop||!x.rows)return;var q=function(k){return x.querySelector("[data-"+k+"]")},list=x.querySelector(".dlg-list"),st=x.querySelector("[role=status]"),bar=x.querySelector("progress"),as=q("ab-as"),one=as.value==="one",every=one||q("ab-splits").hidden?0:Number(q("ab-split").value),stop=abStop=new AbortController(),files=x.files=[];
 var jobs=x.rows.filter(function(r){return r&&list.children[r.i].getAttribute("aria-checked")==="true"&&(!readyOnly||r.ready)}),making=jobs.some(function(r){return !r.ready});
 ["go","ready","del","part"].forEach(function(k){q(k).hidden=true});q("stop").hidden=false;[q("ab-read"),as,q("ab-split")].forEach(function(y){y.disabled=true});bar.hidden=false;bar.value=0;st.textContent="Starting…";
 var hold=null;if(navigator.wakeLock)navigator.wakeLock.request("screen").then(function(l){hold=l;if(!abStop)l.release()},function(){});
 if(making)window.addEventListener("beforeunload",abLeave);var held=jobs.map(function(j){return abHoldKey(j.i)});abHeld(abHeld().filter(function(k){return held.indexOf(k)<0}).concat(held));
 // how far, by letters; the time left from the ones that had to be made
 var all=0,did=0,made=0,spent=0,last=Date.now(),steps=[];jobs.forEach(function(j,k){all+=j.all;var g={};j.pieces.forEach(function(p){var n=every?Math.floor(p.part*15/every):0;(g[n]=g[n]||[]).push(p)});var ks=Object.keys(g);ks.forEach(function(n,m){steps.push({j:j,k:k,pieces:g[n],part:m+1,of:ks.length})})});
 function step(z,len){did+=len;var now=Date.now(),took=now-last;last=now;if(took>60){made+=len;spent+=took}var f=did/Math.max(1,all),left=made>400&&spent>3000?(all-did)*spent/made/60000:0;bar.value=f;
  st.textContent=(jobs.length>1?"Chapter "+(z.k+1)+" of "+jobs.length+" · ":"")+(z.of>1?"Part "+z.part+" of "+z.of+" · ":"")+Math.round(100*f)+"%"+(left?left<1?" · less than a minute left":" · about "+svcMins(left*60*14)+" left":"")}
 var digits=String(chapters.length).length;
 steps.reduce(function(before,z){return before.then(function(){return svcAll(z.pieces,stop.signal,function(n,of,len){step(z,len)})}).then(function(got){got=svcGaps(z.pieces,got);var no=String(z.j.i+1).padStart(digits,"0"),name=chapters[z.j.i].getAttribute("data-title")||"Part "+(z.j.i+1),clean=name.replace(/[\\/:*?"<>|\n\r\t]+/g," ").replace(/\s+/g," ").trim().slice(0,80).trim().replace(/\.+$/,"")||"Part",pt=z.of>1?String(z.part).padStart(String(z.of).length,"0"):"";
   files.push({title:name+(pt?" ("+z.part+"/"+z.of+")":""),track:String(z.j.i+1),short:no+(pt?"-"+pt:""),name:no+(pt?"-"+pt:"")+" - "+clean+".mp3",parts:got.map(function(m){return m.data}),sec:got.reduce(function(n,m){return n+m.sec},0)});
   if(!one&&making&&files.length<steps.length){q("part").hidden=false;q("part").textContent="Download the "+(files.length===1?"first file":files.length+" files made")}})},Promise.resolve()).then(function(){return abSave(files,one)}).then(function(){st.textContent="Downloaded.";q("part").hidden=true;x.files=null;abHeld(abHeld().filter(function(k){return held.indexOf(k)<0}));x.used=(x.used||[]).concat.apply(x.used||[],jobs.map(function(j){return j.pieces.map(svcId)}))},function(e){st.textContent=e.name==="AbortError"?"Stopped. What’s made is kept.":e.message||String(e)}).then(function(){abStop=null;window.removeEventListener("beforeunload",abLeave);if(hold)hold.release();q("stop").hidden=true;q("go").hidden=false;bar.hidden=true;[q("ab-read"),as,q("ab-split")].forEach(function(y){y.disabled=false});x.count()})}
if(dlMenuEl){var ab=d.createElement("button");ab.setAttribute("role","menuitem");ab.setAttribute("data-audiobook","");dlMenuEl.appendChild(ab);
 var abLabel=function(){var ok=svcReady();ab.setAttribute("aria-disabled",ok?"false":"true");ab.innerHTML="Audiobook (MP3)…"+(ok?"":' <span class="dl-why">Choose a voice first</span>')};ab.textContent="Audiobook (MP3)…";
 d.getElementById("bt-dl-toggle").addEventListener("click",abLabel);
 ab.onclick=function(e){e.stopPropagation();dlMenuEl.hidden=true;d.getElementById("bt-dl-toggle").setAttribute("aria-expanded","false");openAudiobook()}}
`;
