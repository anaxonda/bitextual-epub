// Read aloud with a speech service and the reader's own key (xAI, ElevenLabs,
// OpenRouter), and audiobooks made the same way. A chapter's text is cut into
// pieces of a few paragraphs, always at the same places; each piece is made
// once and kept in this browser, so listening again, or a stopped audiobook
// started again, costs nothing. A chapter's pieces are joined into one MP3,
// which keeps playing when a phone's screen locks.
//
// Part of the reader's main script, after reader-speech.ts, whose spk* it uses.

export { SERVICES_CSS, SERVICES_SCRIPT };

const SERVICES_CSS = String.raw`
.spk-set input{flex:1;min-width:0;background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px 8px;font:inherit;font-size:16px}
.spk-set input[type=checkbox]{flex:none}.spk-set button.link,#bt-audio button.link{background:none;border:0;color:var(--accent);cursor:pointer;padding:0;font:inherit;text-decoration:underline}
.spk-est{font-size:13px;margin:2px 8px 4px;font-variant-numeric:tabular-nums}
#bt-audio{position:fixed;z-index:50;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:12px;box-shadow:0 10px 40px rgba(0,0,0,.45);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;left:50%;top:max(4vh,env(safe-area-inset-top));transform:translateX(-50%);width:min(40em,calc(100vw - 16px));box-sizing:border-box;max-height:calc(92vh - env(safe-area-inset-top));display:flex;flex-direction:column;padding:14px 16px}
#bt-audio[hidden],#bt-audio [hidden]{display:none}
#bt-audio li{display:flex;gap:8px;align-items:center;padding:6px 4px;border-bottom:1px solid var(--line);cursor:pointer;user-select:none;-webkit-user-select:none}
#bt-audio li:focus{outline:2px solid var(--accent);outline-offset:-2px}
#bt-audio .box{flex:none;width:1.1em;height:1.1em;border:1.5px solid var(--muted);border-radius:4px}
#bt-audio li[aria-checked=true] .box{background:var(--accent);border-color:var(--accent)}
#bt-audio .ct{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#bt-audio .cm{color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}
#bt-audio .dlg-row label{display:flex;align-items:center;gap:6px}
#bt-audio .total{margin:6px 0;font-variant-numeric:tabular-nums}
#bt-dl-menu button[aria-disabled=true]{color:var(--muted)}#bt-dl-menu .dl-why{display:block;font-size:12px;color:var(--muted)}
`;

const SERVICES_SCRIPT = String.raw`
// ==== speech services
var SVC={xai:{name:"xAI",base:"https://api.x.ai/v1"},elevenlabs:{name:"ElevenLabs",base:"https://api.elevenlabs.io"},openrouter:{name:"OpenRouter",base:"https://openrouter.ai/api/v1"}};
var svcMemKey={},svcLists={},SVC_PIECE=1200;
spk.engine=spkGet("engine")||"device";if(!SVC[spk.engine])spk.engine="device";
if(!spkSynth&&spk.engine==="device")spk.engine="xai";
spk.size=spkGet("size");if(["chapter","paragraph","sentence"].indexOf(spk.size)<0)spk.size="chapter";
function svcKey(s){if(svcMemKey[s])return svcMemKey[s];try{return localStorage.getItem("bitextual-epub:key:"+s)||""}catch(e){return ""}}
function svcAny(){if(SVC[spk.engine]&&svcKey(spk.engine))return spk.engine;return Object.keys(SVC).filter(svcKey)[0]||null}
function svcJson(url,headers){return fetch(url,{headers:headers||{}}).then(function(r){if(!r.ok)throw svcError(r.status,"");return r.json()})}
function svcError(status,text){var e=new Error(status===401||status===403?"The key wasn’t accepted.":status===402||/quota|credit|insufficient/i.test(text)?"The account is out of credit.":status===429?"The service is busy. Try again in a minute.":"The service answered with an error ("+status+")."+(text?" "+text.slice(0,160):""));e.status=status;return e}
// a service's models (price per character, longest text) and voices, asked for once
function svcList(s){if(svcLists[s])return svcLists[s];var k=svcKey(s),p;
 if(s==="xai")p=svcJson(SVC.xai.base+"/tts/voices",{Authorization:"Bearer "+k}).then(function(v){return {models:[{id:"grok-tts",name:"Grok voice",price:15e-6,max:15000}],voices:v.voices.map(function(x){return {id:x.voice_id,name:x.name}})}});
 else if(s==="elevenlabs")p=Promise.all([svcJson(SVC.elevenlabs.base+"/v1/models",{"xi-api-key":k}),svcJson(SVC.elevenlabs.base+"/v2/voices?page_size=100",{"xi-api-key":k})]).then(function(r){
   // the pay-as-you-go price, halved for the fast models
   return {models:r[0].filter(function(m){return m.can_do_text_to_speech}).map(function(m){return {id:m.model_id,name:m.name,price:8e-5*((m.model_rates||{}).character_cost_multiplier||1),max:m.maximum_text_length_per_request||5000}}),voices:r[1].voices.map(function(v){return {id:v.voice_id,name:v.name,lang:(v.labels||{}).language}})}});
 else p=Promise.all([svcJson(SVC.openrouter.base+"/models?output_modalities=speech"),svcJson(SVC.openrouter.base+"/audio/speech/models")]).then(function(r){var price={};r[0].data.forEach(function(m){price[m.id]=m.pricing||{}});
   var models=r[1].data.map(function(m){var o=(m.output_modalities||[]).filter(function(x){return x.type==="speech"})[0]||{},q=o.supported_parameters||{},pr=price[m.id],inp=(m.input_modalities||[]).filter(function(x){return x.type==="text"})[0]||{};
     return {id:m.id,name:m.name,price:pr?Number(pr.prompt):NaN,other:pr?Number(pr.completion)||0:1,mp3:((q.response_format||{}).values||[]).indexOf("mp3")>=0,max:inp.max_characters||3000,langs:o.languages||[],voices:((q.voice||{}).values||[]).map(function(v){return {id:v,name:v.replace(/:.*$/,"").replace(/_/g," "),lang:svcVoiceLang(m.id,v)}})}});
   // only models priced by the character, so the estimate is right, and able to give MP3
   return {models:models.filter(function(m){return m.mp3&&m.price>=0&&!m.other}).sort(function(x,y){return x.price-y.price}),voices:null}});
 svcLists[s]=p;p.catch(function(){delete svcLists[s]});return p}
var KOKORO={a:"en",b:"en",e:"es",f:"fr",h:"hi",i:"it",j:"ja",p:"pt",z:"zh"},VNAMES={english:"en",french:"fr",spanish:"es",german:"de",italian:"it",portuguese:"pt",dutch:"nl",russian:"ru",japanese:"ja",korean:"ko",chinese:"zh",arabic:"ar",polish:"pl",turkish:"tr"};
function svcVoiceLang(model,v){var m;if(/kokoro/.test(model))return KOKORO[v[0]];if(/deepgram/.test(model))return (m=/-([a-z]{2})$/.exec(v))?m[1]:"";if(m=/^([a-z]{2})[-_][A-Z]{2}\b/.exec(v))return m[1];if(m=/^([a-z]{2})_/.exec(v))return m[1];if(m=/^([A-Z][a-z]+)[_ ]/.exec(v))return VNAMES[m[1].toLowerCase()]||"";return ""}
var SVC_DEFAULT={xai:"grok-tts",elevenlabs:"eleven_flash_v2_5",openrouter:"resembleai/chatterbox-multilingual"};
function svcModel(s,list){var want=spkGet("model:"+s)||SVC_DEFAULT[s];return list.models.filter(function(m){return m.id===want})[0]||list.models[0]}
function svcVoiceList(m,list){return m.voices||list.voices||[]}
function svcVoice(s,m,list,lang){var all=svcVoiceList(m,list),l=lang.split("-")[0].toLowerCase(),want=spkGet("voice:"+s+":"+m.id+":"+l);return all.filter(function(v){return v.id===want})[0]||all.filter(function(v){return v.lang===l})[0]||(s==="xai"&&all.filter(function(v){return v.id==="ara"})[0])||all.filter(function(v){return !v.lang})[0]||all[0]||{id:"",name:"Default"}}
// ---- the pieces of a chapter: [{lang,text,marks:[{i,s,a,b}]}], cut the same way every time
function svcChapterOf(i){var x=spkItems()[i];return x&&x.closest(".chapter")}
function svcPieces(first,last,size){var L=spkItems(),out=[],cur=null;for(var i=first;i<=last;i++){if(!spkWanted(L[i]))continue;var lang=spkLang(L[i]).split("-")[0].toLowerCase(),t=spkText(L[i]).text,ss=spkSentences(t,lang),fresh=true;
  for(var s=0;s<ss.length;s++){var say=t.slice(ss[s][0],ss[s][1]).replace(/\s+/g," ");
   if(!cur||cur.lang!==lang||cur.text.length+say.length+2>SVC_PIECE||(size==="paragraph"&&fresh)||size==="sentence"){cur={lang:lang,text:"",marks:[]};out.push(cur)}
   if(cur.text)cur.text+=fresh?"\n\n":" ";fresh=false;cur.marks.push({i:i,s:s,a:cur.text.length,b:cur.text.length+say.length});cur.text+=say}}return out}
function svcSpan(ch){var L=spkItems(),a=-1,z=-1;L.forEach(function(x,i){if(ch.contains(x)){if(a<0)a=i;z=i}});return a<0?null:[a,z]}
// ---- made pieces, kept in this browser (in memory where it can't)
var svcDbP=null,svcMem=new Map();
function svcDb(){if(!svcDbP)svcDbP=new Promise(function(ok){try{var q=indexedDB.open("bitextual-speech",1);q.onupgradeneeded=function(){q.result.createObjectStore("pieces")};q.onsuccess=function(){ok(q.result)};q.onerror=function(){ok(null)};q.onblocked=function(){ok(null)}}catch(e){ok(null)}});return svcDbP}
function svcStore(mode,fn){return svcDb().then(function(db){if(!db)return undefined;return new Promise(function(ok){try{var t=db.transaction("pieces",mode),r=fn(t.objectStore("pieces"));t.oncomplete=function(){ok(r&&r.result)};t.onerror=t.onabort=function(){ok(undefined)}}catch(e){ok(undefined)}})})}
function svcId(c,p){return [c.s,c.m.id,c.voice(p.lang).id,p.lang,p.text].join("|")}
function svcHas(c,p){var id=svcId(c,p);if(svcMem.has(id))return Promise.resolve(true);return svcStore("readonly",function(o){return o.count(id)}).then(Boolean)}
function svcGot(c,p){var id=svcId(c,p);if(svcMem.has(id))return Promise.resolve(svcMem.get(id));return svcStore("readonly",function(o){return o.get(id)})}
function svcKeep(c,p,data){var id=svcId(c,p);return svcStore("readwrite",function(o){return o.put(data,id)}).then(function(r){if(r===undefined)svcMem.set(id,data)})}
function svcSaved(){return svcStore("readonly",function(o){return o.getAll()}).then(function(a){var n=0;(a||[]).forEach(function(x){n+=x.data.length});svcMem.forEach(function(x){n+=x.data.length});return n})}
// ---- an MP3's own frames (tags and the length header left out), and how long they last: joined, they are one MP3
var MP3_BR={1:[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320],2:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160]},MP3_SR=[44100,48000,32000];
function mp3Frames(u){var at=0,first=-1,end=0,sec=0,n=0;if(u[0]===73&&u[1]===68&&u[2]===51)at=10+((u[6]&127)<<21|(u[7]&127)<<14|(u[8]&127)<<7|u[9]&127);
 while(at+4<=u.length){if(u[at]!==255||(u[at+1]&224)!==224){at++;continue}var ver=u[at+1]>>3&3,layer=u[at+1]>>1&3,br=u[at+2]>>4,sr=u[at+2]>>2&3;if(layer!==1||ver===1||br===0||br===15||sr===3){at++;continue}
  var one=ver===3,rate=MP3_SR[sr]/(one?1:ver===2?2:4),len=Math.floor((one?144:72)*MP3_BR[one?1:2][br]*1000/rate)+(u[at+2]>>1&1);if(at+len>u.length&&n)break;
  if(!n++){var mono=u[at+3]>>6===3,h=at+4+(one?(mono?17:32):(mono?9:17)),tag=String.fromCharCode(u[h],u[h+1],u[h+2],u[h+3]);if(tag==="Xing"||tag==="Info"){at+=len;continue}}
  if(first<0)first=at;at+=len;end=Math.min(at,u.length);sec+=(one?1152:576)/rate}
 if(first<0)throw new Error("The service didn’t send an MP3.");return {data:u.slice(first,end),sec:sec}}
// ---- asking for a piece; a busy service is asked again a few times
function svcAsk(c,p,signal){var v=c.voice(p.lang).id,k=svcKey(c.s),url,h={"Content-Type":"application/json"},body;
 if(c.s==="xai"){url=SVC.xai.base+"/tts";h.Authorization="Bearer "+k;body={text:p.text,voice_id:v,language:p.lang,output_format:{codec:"mp3",sample_rate:24000,bit_rate:64000}}}
 else if(c.s==="elevenlabs"){url=SVC.elevenlabs.base+"/v1/text-to-speech/"+encodeURIComponent(v)+"?output_format=mp3_44100_64";h["xi-api-key"]=k;body={text:p.text,model_id:c.m.id};if(/v2_5/.test(c.m.id))body.language_code=p.lang}
 else{url=SVC.openrouter.base+"/audio/speech";h.Authorization="Bearer "+k;body={model:c.m.id,input:p.text,response_format:"mp3"};if(v)body.voice=v}
 var tries=0;return (function go(){return fetch(url,{method:"POST",headers:h,body:JSON.stringify(body),signal:signal}).catch(function(e){if(e.name==="AbortError")throw e;throw new Error("Couldn’t reach "+SVC[c.s].name+". Check the connection.")}).then(function(r){
  if(r.ok)return r.arrayBuffer().then(function(a){return mp3Frames(new Uint8Array(a))});
  return r.text().then(function(t){var msg="";try{var j=JSON.parse(t),q=j.error||j.detail||j;msg=typeof q==="string"?q:q.message||""}catch(e){}var err=svcError(r.status,msg);
   if((r.status===429||r.status>=500)&&!/quota|credit/i.test(msg)&&tries++<4)return new Promise(function(ok){setTimeout(ok,Math.min(20000,(Number(r.headers.get("retry-after"))||Math.pow(2,tries))*1000))}).then(function(){if(signal&&signal.aborted)throw new DOMException("Stopped","AbortError");return go()});throw err})})})()}
var svcFlying=new Map();
function svcPiece(c,p,signal){return svcGot(c,p).then(function(g){if(g)return g;var id=svcId(c,p);if(svcFlying.has(id))return svcFlying.get(id);var q=svcAsk(c,p,signal).then(function(m){return svcKeep(c,p,m).then(function(){return m})});svcFlying.set(id,q);var gone=function(){svcFlying.delete(id)};q.then(gone,gone);return q})}
// all of these pieces, three at a time, in order
function svcAll(c,pieces,signal,step){var out=[],next=0,done=0;function work(){if(next>=pieces.length)return Promise.resolve();if(signal&&signal.aborted)return Promise.reject(new DOMException("Stopped","AbortError"));var k=next++;return svcPiece(c,pieces[k],signal).then(function(m){out[k]=m;if(step)step(++done,pieces.length);return work()})}
 return Promise.all([work(),work(),work()]).then(function(){return out})}
// what the player uses now: service, model, the voice for each language
function svcNow(s){s=s||spk.engine;return svcList(s).then(function(list){var m=svcModel(s,list);if(!m)throw new Error("No speech models found.");return {s:s,m:m,list:list,voice:function(lang){return svcVoice(s,m,list,lang)}}})}
// ---- money and time
function svcMoney(x){return x===0?"free":x<0.01?"under $0.01":"about $"+(x<10?x.toFixed(2):x.toFixed(1))}
function svcMins(chars){var m=Math.max(1,Math.round(chars/14/60));return m<60?m+" min":Math.floor(m/60)+" h "+(m%60)+" min"}
function svcCount(c,pieces){return Promise.all(pieces.map(function(p){return svcHas(c,p)})).then(function(has){var all=0,left=0;pieces.forEach(function(p,k){all+=p.text.length;if(!has[k])left+=p.text.length});return {all:all,left:left,cost:left*c.m.price}})}
// ---- playing: one sound element, unlocked by the tap that starts it
var aud=null,svcClip=null,svcNext=null,svcStop=null,svcQuiet=null;
function svcSilence(){if(svcQuiet)return svcQuiet;var n=8000,u=new Uint8Array(44+n),v=new DataView(u.buffer),w=function(o,t){for(var i=0;i<t.length;i++)u[o+i]=t.charCodeAt(i)};w(0,"RIFF");v.setUint32(4,36+n,true);w(8,"WAVEfmt ");v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,8000,true);v.setUint32(28,8000,true);v.setUint16(32,1,true);v.setUint16(34,8,true);w(36,"data");v.setUint32(40,n,true);u.fill(128,44);svcQuiet=URL.createObjectURL(new Blob([u],{type:"audio/wav"}));return svcQuiet}
function svcAudio(){if(aud)return aud;aud=new Audio();aud.preload="auto";aud.addEventListener("timeupdate",svcTick);
 aud.addEventListener("ended",function(){if(!spk.on||!svcClip||aud.loop)return;var z=svcClip;spk.i=z.last;spk.s=1e9;if(spkNextItemFrom(z))svcStart();else{spkPause();spkMsg("The end.")}});
 aud.addEventListener("pause",function(){if(spk.on&&svcClip&&!aud.loop&&!aud.ended&&!svcClip.swap)spkPause()});
 if(navigator.mediaSession){var set=function(n,f){try{navigator.mediaSession.setActionHandler(n,f)}catch(e){}};set("play",function(){if(!spk.on)spkPlay()});set("pause",function(){if(spk.on)spkPause()});set("previoustrack",function(){spkSkip(-1)});set("nexttrack",function(){spkSkip(1)});set("seekbackward",function(){aud.currentTime=Math.max(0,aud.currentTime-10)});set("seekforward",function(){aud.currentTime+=10})}return aud}
// after a clip: its last sentence's successor
function spkNextItemFrom(z){var m=z.pieces[z.pieces.length-1].marks,l=m[m.length-1];spk.i=l.i;spk.s=l.s;return spkMove(1)}
// the pieces to play from here, as one clip: to the end of the chapter, or one paragraph or sentence
function svcPlan(i,s){var size=spk.size,ch=svcChapterOf(i),sp=svcSpan(ch),ps=svcPieces(size==="chapter"?sp[0]:i,size==="chapter"?sp[1]:i,size),k=ps.findIndex(function(p){return p.marks.some(function(m){return m.i===i&&m.s===s})});if(k<0)k=0;
 ps=size==="sentence"?ps.slice(k,k+1):ps.slice(k);return {ch:ch,pieces:ps,last:ps.length?ps[ps.length-1].marks.slice(-1)[0].i:i}}
function svcJoin(got){var at=[],t=0;got.forEach(function(m){at.push(t);t+=m.sec});return {at:at,sec:t,blob:new Blob(got.map(function(m){return m.data}),{type:"audio/mpeg"})}}
function svcTimeOf(z,i,s){for(var k=0;k<z.pieces.length;k++){var p=z.pieces[k];for(var q=0;q<p.marks.length;q++){var m=p.marks[q];if(m.i===i&&m.s===s)return z.at[k]+(z.at.concat(z.sec)[k+1]-z.at[k])*m.a/Math.max(1,p.text.length)}}return -1}
function svcTick(){if(!svcClip||aud.loop||!spk.on)return;var z=svcClip,t=aud.currentTime+0.05,k=0;while(k+1<z.at.length&&z.at[k+1]<=t)k++;var p=z.pieces[k],len=(z.at.concat(z.sec)[k+1]-z.at[k])||1,c=(t-z.at[k])/len*p.text.length,m=p.marks[0];p.marks.forEach(function(x){if(x.a<=c)m=x});
 if(m.i!==spk.i||m.s!==spk.s){spk.i=m.i;spk.s=m.s;spkShow()}
 // the next one is made shortly before it's needed
 if(!svcNext&&z.sec-aud.currentTime<(spk.size==="chapter"?60:20))svcAhead(z)}
function svcAhead(z){var i=spk.i,s=spk.s,ok=spkNextItemFrom(z),plan=ok?svcPlan(spk.i,spk.s):null;spk.i=i;spk.s=s;spk.partsOf=null;svcNext={plan:plan};if(!plan)return;var run=spk.run;svcNow().then(function(c){if(run===spk.run)return svcAll(c,plan.pieces)}).catch(function(){})}
function svcStart(){var run=++spk.run,a=svcAudio();spkShow();
 // still inside the clip that's loaded: only move
 if(svcClip&&svcClip.key===svcSig()){var t=svcTimeOf(svcClip,spk.i,spk.s);if(t>=0){a.loop=false;a.playbackRate=spkRate;if(Math.abs(a.currentTime-t)>0.05||a.ended)a.currentTime=t;a.play().catch(svcBlocked);return}}
 svcNext=null;svcClip=null;var plan=svcPlan(spk.i,spk.s);if(!plan.pieces.length){spkPause();return}
 spkMsg("Making the audio…");
 // silence meanwhile: the tap's permission to play, and a locked phone's page, are kept
 a.loop=true;a.src=svcSilence();a.play().catch(function(){});if(svcStop)svcStop.abort();svcStop=new AbortController();var sig=svcStop.signal;
 svcNow().then(function(c){if(plan.pieces.length>1)spkMsg("Making the audio… 0 of "+plan.pieces.length);
  return svcAll(c,plan.pieces,sig,function(n,all){if(run===spk.run&&all>1)spkMsg("Making the audio… "+n+" of "+all)})}).then(function(got){if(run!==spk.run||!spk.on)return;var z=svcJoin(got);z.pieces=plan.pieces;z.last=plan.last;z.key=svcSig();z.swap=true;
  if(aud.dataset.url)URL.revokeObjectURL(aud.dataset.url);var url=URL.createObjectURL(z.blob);aud.dataset.url=url;svcClip=z;a.loop=false;a.src=url;a.playbackRate=spkRate;a.defaultPlaybackRate=spkRate;var t=Math.max(0,svcTimeOf(z,spk.i,spk.s));
  a.addEventListener("loadedmetadata",function(){if(t>0)a.currentTime=t},{once:true});
  if(navigator.mediaSession&&window.MediaMetadata)navigator.mediaSession.metadata=new MediaMetadata({title:sectionTitle(plan.pieces.length?spkItems()[plan.pieces[0].marks[0].i]:null)||d.title,album:d.title,artist:svcAuthor()});
  spkMsg("");return a.play().then(function(){z.swap=false},svcBlocked)}).catch(function(e){if(run!==spk.run||e.name==="AbortError")return;spkPause();spkMsg(e.message||String(e))})}
function svcBlocked(e){if(e&&e.name==="AbortError")return;spkPause();spkMsg("Press play to start.")}
function svcSig(){return [spk.engine,spk.size,spkMode,spkGet("model:"+spk.engine),spk.voices||0].join()}
function svcAuthor(){var x=d.querySelector(".titlepage .author");return x?x.textContent.trim():""}
function svcHalt(){if(svcStop){svcStop.abort();svcStop=null}if(aud){aud.loop=false;aud.pause()}}
// ---- the player's settings for a service
function svcRefresh(){if(!spk.el)return;var e=spk.el,s=spk.engine,on=Boolean(SVC[s]),q=function(x){return e.querySelector(x)};
 q("[data-spk-engine]").value=s;q(".spk-svc").hidden=!on;q(".spk-note").hidden=on;if(!on){q(".spk-est").hidden=true;spkFill();return}
 var k=svcKey(s);q(".spk-key input").placeholder=k?"Key saved (…"+k.slice(-4)+")":"Paste your "+SVC[s].name+" key";q("[data-spk-size]").value=spk.size;q(".spk-model").hidden=true;q(".spk-voices").innerHTML="";q(".spk-est").hidden=!k;
 q("[data-spk-forget]").hidden=!k;
 svcSaved().then(function(n){var x=q(".spk-kept");x.hidden=!n;x.firstChild.textContent="Audio kept in this browser: "+(n/1e6).toFixed(n<1e7?1:0)+" MB. "});
 if(!k)return;
 svcList(s).then(function(list){if(spk.engine!==s)return;var m=svcModel(s,list),ms=q(".spk-model select");q(".spk-model").hidden=list.models.length<2;ms.innerHTML="";list.models.forEach(function(x){ms.add(new Option(x.name+(s==="openrouter"?" · "+(x.price?"$"+(+(x.price*1e6).toFixed(2))+" per million characters":"free"):""),x.id))});ms.value=m.id;
  var rows=q(".spk-voices");rows.innerHTML="";spkLangs().forEach(function(l){var vs=svcVoiceList(m,list);if(!vs.length)return;var lab=d.createElement("label"),sp=d.createElement("span"),se=d.createElement("select"),mine=vs.filter(function(v){return v.lang===l}),rest=vs.filter(function(v){return v.lang!==l});sp.textContent=spkLangName(l)+" voice";
   mine.concat(rest).forEach(function(v){se.add(new Option(v.name+(v.lang&&v.lang!==l?" ("+spkLangName(v.lang)+")":""),v.id))});se.value=svcVoice(s,m,list,l).id;se.onchange=function(){spkPut("voice:"+s+":"+m.id+":"+l,se.value);svcChanged()};lab.append(sp,se);rows.appendChild(lab)});
  svcEstimate()}).catch(function(err){var x=q(".spk-est");x.hidden=false;x.textContent=err.status?err.message:"Couldn’t reach "+SVC[s].name+"."})}
function svcEstimate(){var x=spk.el&&spk.el.querySelector(".spk-est"),s=spk.engine;if(!x||!SVC[s]||!svcKey(s)||!spk.items)return;var ch=svcChapterOf(spk.i),sp=ch&&svcSpan(ch);if(!sp)return;
 svcNow().then(function(c){var one=svcPieces(sp[0],sp[1],spk.size),book=0;return svcCount(c,one).then(function(n){spkItems().forEach(function(y){if(spkWanted(y))book+=spkText(y).text.trim().length});if(spk.engine!==s)return;
  x.hidden=false;x.textContent="This chapter: "+(n.left?svcMoney(n.cost)+" ("+n.left.toLocaleString("en")+" characters, "+svcMins(n.all)+")":"already made, nothing to pay")+". The whole book: "+svcMoney(book*c.m.price)+"."})}).catch(function(){})}
// a different voice, model or size: what's playing starts again with it
function svcChanged(){spk.voices=(spk.voices||0)+1;svcClip=null;svcNext=null;svcRefresh();if(spk.on)spkPause()}
// ==== audiobooks
function id3(tags){var enc=new TextEncoder(),fr=[];Object.keys(tags).forEach(function(k){if(!tags[k])return;var t=enc.encode(String(tags[k])),n=t.length+1,f=new Uint8Array(10+n);for(var i=0;i<4;i++)f[i]=k.charCodeAt(i);f[4]=n>>21&127;f[5]=n>>14&127;f[6]=n>>7&127;f[7]=n&127;f[10]=3;f.set(t,11);fr.push(f)});
 var n=0;fr.forEach(function(f){n+=f.length});var o=new Uint8Array(10+n),at=10;o.set([73,68,51,4,0,0,n>>21&127,n>>14&127,n>>7&127,n&127]);fr.forEach(function(f){o.set(f,at);at+=f.length});return o}
var abStop=null,abAnchor=null;
function openAudiobook(){var s=svcAny();if(!s){if(!spk.open)spkOpen(true);spk.el.querySelector(".spk-set").hidden=false;if(!SVC[spk.engine])spkEngine("xai");svcRefresh();spkMsg("Audiobooks need a speech key. Choose a service and paste yours here.");return}
 spk.items=null;spkItems();var x=dialog("bt-audio","Make an audiobook"),fresh=!x.querySelector(".dlg-list");
 if(fresh){x.insertAdjacentHTML("beforeend",'<div class="dlg-row"><button data-all="1">All</button><button data-all="0">None</button><label>Read<select data-ab-read><option value="src">Original</option><option value="tgt">Translation</option><option value="both">Both, paragraph by paragraph</option></select></label></div><ul class="dlg-list" role="group" aria-label="Chapters"></ul><p class="total" aria-live="polite"></p><p class="dlg-note ab-voice"></p><p class="dlg-note">One MP3 for each chapter, in a .zip when there are several. If it stops, start it again: what’s already made isn’t paid for twice.</p><div class="dlg-row"><button class="primary" data-go>Make the audiobook</button><button data-stop hidden>Stop</button><span class="dlg-note" role="status"></span></div>');
  x.querySelector("[data-ab-read]").closest("label").hidden=plainBook;x.querySelector("[data-ab-read]").value=spkMode;
  var list=x.querySelector(".dlg-list");chapters.forEach(function(c,i){var li=d.createElement("li");li.setAttribute("role","checkbox");li.tabIndex=0;li.setAttribute("aria-checked",i===currentChapter()?"true":"false");li.setAttribute("data-n",String(i));li.innerHTML='<span class="box" aria-hidden="true"></span><span class="ct"></span><span class="cm"></span>';li.querySelector(".ct").textContent=c.getAttribute("data-title")||"Part "+(i+1);list.appendChild(li)});abAnchor=currentChapter();
  var tick=function(li,shift){var n=Number(li.getAttribute("data-n"));if(shift&&abAnchor!=null){var on=list.children[abAnchor].getAttribute("aria-checked");for(var k=Math.min(n,abAnchor);k<=Math.max(n,abAnchor);k++)list.children[k].setAttribute("aria-checked",on)}else{li.setAttribute("aria-checked",li.getAttribute("aria-checked")==="true"?"false":"true");abAnchor=n}x.count()};
  list.addEventListener("click",function(e){var li=e.target.closest("li");if(li&&!abStop)tick(li,e.shiftKey)});
  list.addEventListener("keydown",function(e){var li=e.target.closest("li");if(!li||abStop)return;if(e.key===" "||e.key==="Enter"){e.preventDefault();tick(li,e.shiftKey)}else if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();var nx=e.key==="ArrowDown"?li.nextElementSibling:li.previousElementSibling;if(nx)nx.focus()}});
  x.querySelector("[data-ab-read]").onchange=function(){spkMode=this.value;spkPut("read",spkMode);if(spk.el)spk.el.querySelector("[data-spk-read]").value=spkMode;if(spk.on)spkPause();svcClip=null;x.count()};
  x.addEventListener("click",function(e){var y=e.target.closest("button");if(!y)return;if(y.hasAttribute("data-all")&&!abStop){[].forEach.call(list.children,function(li){li.setAttribute("aria-checked",y.getAttribute("data-all")==="1"?"true":"false")});x.count()}else if(y.hasAttribute("data-go"))abMake(x);else if(y.hasAttribute("data-stop")&&abStop)abStop.abort();else if(y.hasAttribute("data-voice")){closeDialog(x);if(!spk.open)spkOpen(true);spk.el.querySelector(".spk-set").hidden=false;svcRefresh()}});
  x.count=function(){var run=x.run=(x.run||0)+1,svc=svcAny();svcNow(svc).then(function(c){var picked=[],plans=[].map.call(list.children,function(li,i){var sp=svcSpan(chapters[i]),ps=sp?svcPieces(sp[0],sp[1],"chapter"):[];if(li.getAttribute("aria-checked")==="true")picked=picked.concat(ps);var n=0;ps.forEach(function(p){n+=p.text.length});li.querySelector(".cm").textContent=n?svcMoney(n*c.m.price)+" · "+svcMins(n):"no text";return ps});
    x.querySelector(".ab-voice").innerHTML="Voice: "+esc(spkLangs().filter(function(l,k){return spkMode==="both"||k===(spkMode==="tgt"?1:0)}).map(function(l){return c.voice(l).name}).join(" and "))+", "+esc(c.m.name)+" ("+SVC[svc].name+'). <button class="link" data-voice>Change</button>';
    return svcCount(c,picked).then(function(n){if(run!==x.run)return;x.querySelector("[data-go]").disabled=!n.all||Boolean(abStop);x.querySelector(".total").textContent=n.all?(n.left?"Cost: "+svcMoney(n.cost)+" for "+n.left.toLocaleString("en")+" characters"+(n.left<n.all?" (the rest is already made)":""):"Already made: nothing to pay")+". "+svcMins(n.all)+" of audio, about "+Math.max(1,Math.round(n.all/14*8/1000))+" MB.":"Choose the chapters to read."})}).catch(function(e){x.querySelector(".total").textContent=e.message||String(e)})}}
 x.count();openDialog(x)}
function abMake(x){if(abStop)return;var picked=[].filter.call(x.querySelectorAll("li"),function(li){return li.getAttribute("aria-checked")==="true"}).map(function(li){return Number(li.getAttribute("data-n"))}),st=x.querySelector("[role=status]"),files=[],stop=abStop=new AbortController(),go=x.querySelector("[data-go]"),sb=x.querySelector("[data-stop]"),sel=x.querySelector("[data-ab-read]");go.disabled=true;sb.hidden=false;sel.disabled=true;
 var hold=null;if(navigator.wakeLock)navigator.wakeLock.request("screen").then(function(l){hold=l;if(!abStop)l.release()},function(){});
 var jobs=picked.map(function(i){var sp=svcSpan(chapters[i]);return {i:i,pieces:sp?svcPieces(sp[0],sp[1],"chapter"):[]}}).filter(function(j){return j.pieces.length});
 svcNow(svcAny()).then(function(c){return jobs.reduce(function(before,j,k){return before.then(function(){var name=chapters[j.i].getAttribute("data-title")||"Part "+(j.i+1);return svcAll(c,j.pieces,stop.signal,function(n,all){st.textContent=(jobs.length>1?"Chapter "+(k+1)+" of "+jobs.length+": ":"")+Math.round(100*n/all)+"%"}).then(function(got){var size=0,at,tag=id3({TIT2:name,TALB:d.title,TPE1:svcAuthor(),TRCK:String(j.i+1),TCON:"Audiobook"});size=tag.length;got.forEach(function(m){size+=m.data.length});var o=new Uint8Array(size);o.set(tag);at=tag.length;got.forEach(function(m){o.set(m.data,at);at+=m.data.length});
   files.push({name:String(j.i+1).padStart(String(chapters.length).length,"0")+" - "+(name.replace(/[\\/:*?"<>|\n\r\t]+/g," ").replace(/\s+/g," ").trim().slice(0,80).trim().replace(/\.+$/,"")||"Part")+".mp3",data:o,store:true})})})},Promise.resolve())}).then(function(){
  if(files.length===1){saveBlob(new Blob([files[0].data],{type:"audio/mpeg"}),fileBase()+"."+files[0].name.replace(/ - .*$/,"")+".mp3");return}
  return zipFiles(files).then(function(z){saveBlob(new Blob([z],{type:"application/zip"}),fileBase()+".audiobook.zip")})}).then(function(){st.textContent="Saved."},function(e){st.textContent=e.name==="AbortError"?"Stopped. What’s made is kept.":e.message||String(e)}).then(function(){abStop=null;if(hold)hold.release();sb.hidden=true;sel.disabled=false;x.count();if(spk.el)svcRefresh()})}
if(dlMenuEl){var ab=d.createElement("button");ab.setAttribute("role","menuitem");ab.setAttribute("data-audiobook","");dlMenuEl.appendChild(ab);
 var abLabel=function(){var ok=Boolean(svcAny());ab.setAttribute("aria-disabled",ok?"false":"true");ab.innerHTML="Audiobook (MP3)…"+(ok?"":' <span class="dl-why">Needs a speech key</span>')};abLabel();
 d.getElementById("bt-dl-toggle").addEventListener("click",abLabel);
 ab.onclick=function(e){e.stopPropagation();dlMenuEl.hidden=true;d.getElementById("bt-dl-toggle").setAttribute("aria-expanded","false");openAudiobook()}}
`;
