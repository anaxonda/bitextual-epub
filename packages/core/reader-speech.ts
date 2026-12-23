// Read aloud in the web reader: a headphones button opens a small player at
// the bottom that reads from the top of the screen (or the selected text), a
// sentence at a time, marking the sentence it is on. The voices are the
// device's own (speechSynthesis): free, and offline where the voice is. They
// stop when a phone's screen locks, so the screen is kept on while reading.
//
// Part of the reader's main script (see reader-assets.ts): it uses that
// script's d, b, store, toast, popups and page turning.

export { SPEECH_CSS, SPEECH_SCRIPT };

const SPEECH_CSS = String.raw`
::highlight(bt-speech){background-color:color-mix(in srgb,var(--accent) 32%,transparent)}
.spk-now{outline:2px solid color-mix(in srgb,var(--accent) 55%,transparent);outline-offset:3px;border-radius:3px}
#bt-listen svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;vertical-align:-3px}
#bt-player{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(var(--spk-up,0px) + max(8px,env(safe-area-inset-bottom)));z-index:30;width:min(34em,calc(100vw - 16px));box-sizing:border-box;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:12px;box-shadow:0 6px 28px rgba(0,0,0,.4);font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;padding:6px 8px}
#bt-player[hidden],#bt-player [hidden]{display:none}
.spk-row{display:flex;align-items:center;gap:2px}
.spk-row button{flex:none;min-width:40px;min-height:40px;background:transparent;border:0;border-radius:8px;color:var(--text);cursor:pointer;font:inherit}
.spk-row button:hover{background:var(--hover)}
.spk-row svg{width:20px;height:20px;fill:currentColor;vertical-align:middle}
.spk-row .spk-where{flex:1;min-width:0;text-align:left;color:var(--muted);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 8px}
.spk-set{border-top:1px solid var(--line);margin-top:6px;padding:8px 6px 4px;max-height:45vh;overflow:auto}
.spk-set label{display:flex;align-items:center;gap:8px;margin:6px 0}.spk-set label span{flex:0 0 8.5em;color:var(--muted)}
.spk-set select{flex:1;min-width:0;background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px 8px;font:inherit;font-size:16px}
.spk-note{color:var(--muted);font-size:12px;margin:6px 0}.spk-msg{font-size:13px;margin:4px 8px}
@media screen{body.speaking:not(.paged){padding-bottom:110px}}
@media print{#bt-player{display:none}}
`;

const SPEECH_SCRIPT = String.raw`
// ==== read aloud
var spk={items:null,i:0,s:0,on:false,open:false,run:0,follow:true,lock:null,wait:null,el:null,parts:null,partsOf:null};
var SPKP="bitextual-reader:speech:";
function spkGet(k){try{return localStorage.getItem(SPKP+k)}catch(e){return null}}
function spkPut(k,v){try{localStorage.setItem(SPKP+k,v)}catch(e){}}
var spkSynth=window.speechSynthesis&&window.SpeechSynthesisUtterance?window.speechSynthesis:null;
var spkMode=spkGet("read"),spkRate=Number(spkGet("rate"))||1;
if(["src","tgt","both"].indexOf(spkMode)<0||plainBook)spkMode="src";
// what can be read, in reading order; the book's own notes are left out
function spkItems(){if(spk.items)return spk.items;spk.items=[].filter.call(d.querySelectorAll("main .chapter .src,main .chapter .tgt:not(.none),main .chapter .solo"),function(x){return !x.classList.contains("fn")&&!x.closest(".fn")&&!x.parentNode.closest(".solo,.src,.tgt")});return spk.items}
function spkWanted(x){return x.classList.contains("tgt")?spkMode!=="src":spkMode!=="tgt"}
function spkLang(x){var l=x.closest("[lang]"),c=(l&&l.getAttribute("lang")||"").replace("_","-");return !c||c==="und"?navigator.language||"en":c}
// a paragraph's text as it should be heard, with where each piece came from
function spkText(x){var text="",at=[];(function walk(n){for(var c=n.firstChild;c;c=c.nextSibling){
  if(c.nodeType===3){if(c.nodeValue){at.push([text.length,c]);text+=c.nodeValue}}
  else if(c.nodeType===1){if(c.matches("button,script,style,.fnref,.fnback,.lnum,.ctgt,.rvm,math annotation"))continue;
   if(c.matches("br,.pb")){text+=" ";continue}walk(c);if(c.matches("p,div,li,td,th,tr,h1,h2,h3,h4,h5,h6"))text+="\n"}}})(x);return {text:text,at:at}}
var SPK_ABBR=/(?:^|[\s(«“"])(?:MM?|Mr|Mrs|Ms|Dr|St|Ste|Sr|Sra|Prof|[A-ZÀ-Þ])\.\s*$/;
// sentences as [start,end]; one too long for some voices is cut at a comma or space
function spkSentences(text,lang){var out=[],m,last;
 if(window.Intl&&Intl.Segmenter){var sg;try{sg=new Intl.Segmenter(lang,{granularity:"sentence"})}catch(e){sg=new Intl.Segmenter("en",{granularity:"sentence"})}for(var g of sg.segment(text))out.push([g.index,g.index+g.segment.length])}
 else{var re=/[^.!?…。！？\n]+[.!?…。！？]*[»”"')\]]*\s*|\s+|[.!?…]+/g;while(m=re.exec(text))out.push([m.index,re.lastIndex])}
 var joined=[];out.forEach(function(r){last=joined[joined.length-1];if(last&&SPK_ABBR.test(text.slice(last[0],last[1])))last[1]=r[1];else joined.push(r.slice())});
 var cut=[];joined.forEach(function(r){var a=r[0];while(r[1]-a>240){var t=text.slice(a,a+240),k=Math.max(t.lastIndexOf(", "),t.lastIndexOf("; "),t.lastIndexOf(": "),t.lastIndexOf("、"),t.lastIndexOf("，"));if(k<60)k=t.lastIndexOf(" ");if(k<60)k=239;cut.push([a,a+k+1]);a+=k+1}cut.push([a,r[1]])});
 return cut.map(function(r){var t=text.slice(r[0],r[1]);return [r[0]+t.length-t.trimStart().length,r[1]-t.length+t.trimEnd().length]}).filter(function(r){return r[1]>r[0]&&/[\p{L}\p{N}]/u.test(text.slice(r[0],r[1]))})}
function spkParts(){var x=spkItems()[spk.i];if(!x)return null;if(spk.partsOf!==x){var t=spkText(x);spk.partsOf=x;spk.parts={text:t.text,sents:spkSentences(t.text,spkLang(x))}}return spk.parts}
// the sentence as a range of the page (found afresh: a search may have split the text)
function spkRange(){var x=spkItems()[spk.i],p=spkParts(),s=p&&p.sents[spk.s];if(!s)return null;var at=spkText(x).at,r=d.createRange(),a=null,z=null;
 at.forEach(function(q){var len=q[1].nodeValue.length;if(!a&&s[0]<q[0]+len&&s[1]>q[0])a=[q[1],Math.max(0,s[0]-q[0])];if(s[1]>q[0])z=[q[1],Math.min(len,s[1]-q[0])]});
 if(!a||!z)return null;try{r.setStart(a[0],a[1]);r.setEnd(z[0],z[1])}catch(e){return null}return r}
var spkMarks=window.CSS&&CSS.highlights&&window.Highlight;
function spkUnmark(){if(spkMarks)CSS.highlights.delete("bt-speech");d.querySelectorAll(".spk-now").forEach(function(x){x.classList.remove("spk-now")})}
function spkBox(r){var q=r&&r.getBoundingClientRect();return q&&(q.width||q.height)?q:null}
function spkSeen(q){var top=b.classList.contains("bar-off")||!hdr?0:hdr.getBoundingClientRect().bottom,low=innerHeight-(spk.el?spk.el.offsetHeight+16:0);return q&&q.bottom>top&&q.top<low&&(q.top>=top||q.bottom<=low)}
function spkShow(){spkUnmark();var x=spkItems()[spk.i],r=spkRange();if(!r)return;if(spkMarks)CSS.highlights.set("bt-speech",new Highlight(r));else x.classList.add("spk-now");
 var item=pgLocateItem(x),shown=!pgOn||item&&item.classList.contains("pg"),q=shown?spkBox(r):null;
 if(pgOn){var pg=pgSeg(pgSec,pgG).pages[pgPage],cutAt=null,off=0,here=false;
  if(q&&pg&&item){var y=q.top-item.getBoundingClientRect().top+(item.classList.contains("pgtop")?parseFloat(item.style.getPropertyValue("--off"))||0:0),k=pgItems[pgSec].indexOf(item);if(k===pg.e)cutAt=pg.c;if(k===pg.s)off=pg.o||0;here=pg.oL!==undefined||(y>=off-2&&(cutAt==null||y<cutAt))}
  if(here)spk.follow=true;else if(spk.follow&&item){pgGoto(item);q=spkBox(spkRange());if(q&&!facingNow()){var y2=q.top-item.getBoundingClientRect().top+(item.classList.contains("pgtop")?parseFloat(item.style.getPropertyValue("--off"))||0:0);if(y2>0)pgGoto(item,y2)}}}
 else if(spkSeen(q))spk.follow=true;
 else if(spk.follow){if(!q)x.scrollIntoView({block:"center"});q=spkBox(spkRange());if(q)scrollBy(0,q.top-innerHeight*0.3)}
 spkWhere()}
function facingNow(){return b.classList.contains("layout-facing")}
function pgLocateItem(x){if(!pgOn)return null;var at=pgLocate(x);return at&&at.item}
function spkWhere(){if(!spk.el)return;var x=spkItems()[spk.i];spk.el.querySelector(".spk-where").textContent=x?sectionTitle(x)||d.title:""}
// ---- moving about
function spkNextItem(dir){var L=spkItems(),i=spk.i;do{i+=dir}while(L[i]&&!spkWanted(L[i]));if(!L[i])return false;spk.i=i;var p=spkParts();spk.s=dir>0?0:Math.max(0,p.sents.length-1);return p.sents.length?true:spkNextItem(dir)}
function spkMove(dir){var p=spkParts();if(p&&p.sents[spk.s+dir]){spk.s+=dir;return true}return spkNextItem(dir)}
// where to begin: the selected text, or the first paragraph on the screen
function spkFrom(){var L=spkItems(),s=getSelection(),n=null,x=null,off=-1;if(s&&!s.isCollapsed&&s.rangeCount&&String(s).trim()){var r=s.getRangeAt(0);n=r.startContainer;x=(n.nodeType===3?n.parentElement:n);x=x&&x.closest("main .src,main .tgt,main .solo");
  if(x&&L.indexOf(x)>=0){spkText(x).at.forEach(function(q){if(q[1]===n)off=q[0]+r.startOffset})}else x=null}
 var i=x?L.indexOf(x):-1;
 if(i<0){var a=pgOn?pgAnchor:null,top=hdr&&!b.classList.contains("bar-off")?hdr.getBoundingClientRect().bottom:0;
  i=L.findIndex(function(y){if(a&&a.nodeType)return y===a||a.contains(y)||Boolean(a.compareDocumentPosition(y)&4);var q=y.getBoundingClientRect();return q.height>0&&q.bottom>top+12});if(i<0)i=0;
  // one cut off by the top of the screen is passed over when the next begins near the top (after a jump to a chapter)
  if(!a&&L[i].getBoundingClientRect().top<top-4){var j=i+1;while(L[j]&&!spkWanted(L[j]))j++;if(L[j]&&L[j].getBoundingClientRect().top<top+innerHeight*0.35)i=j}}
 while(L[i]&&!spkWanted(L[i])&&!(x&&off>=0))i++;if(!L[i])return false;spk.i=i;spk.s=0;var p=spkParts();if(off>=0)p.sents.forEach(function(q,k){if(q[0]<=off)spk.s=k});return p.sents.length?true:spkNextItem(1)}
// ---- the device's voices
var SPK_NOVELTY=/^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Fred|Junior|Kathy|Ralph|Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley)\b/;
function spkVoices(lang){if(!spkSynth)return [];var c=lang.toLowerCase().split("-")[0];return spkSynth.getVoices().filter(function(v){return v.lang.toLowerCase().split(/[-_]/)[0]===c})}
function spkVoice(lang){var all=spkVoices(lang),c=lang.toLowerCase().split("-")[0],want=spkGet("voice:"+c),found=all.filter(function(v){return v.voiceURI===want})[0];if(found)return found;
 var score=function(v){return (SPK_NOVELTY.test(v.name)?-8:0)+(v.default?4:0)+(/premium|enhanced|natural|neural|siri/i.test(v.name)?3:0)+(v.lang.replace("_","-").toLowerCase()===lang.toLowerCase()||v.lang.replace("_","-").toLowerCase()===(navigator.language||"").toLowerCase()?2:0)+(v.localService?1:0)};
 return all.slice().sort(function(p,q){return score(q)-score(p)})[0]||null}
function spkSay(){if(SVC[spk.engine]){svcStart();return}var run=++spk.run,p=spkParts(),s=p&&p.sents[spk.s];clearTimeout(spk.wait);if(!s){spkPause();return}
 var x=spkItems()[spk.i],u=new SpeechSynthesisUtterance(p.text.slice(s[0],s[1]).replace(/\s+/g," ")),lang=spkLang(x),v=spkVoice(lang);if(v){u.voice=v;u.lang=v.lang.replace("_","-")}else u.lang=lang;u.rate=spkRate;
 spk.said=u;// kept: some browsers drop an utterance nothing refers to, and its end is never heard of
 u.onstart=function(){if(run===spk.run){clearTimeout(spk.wait);spkMsg("")}};
 u.onend=function(){if(run!==spk.run||!spk.on)return;if(spkMove(1))spkSay();else{spkPause();spkMsg("The end.")}};
 u.onerror=function(e){if(run!==spk.run||e.error==="canceled"||e.error==="interrupted")return;spkPause();spkMsg(e.error==="not-allowed"?"Press play to start.":spkNone(lang))};
 spkShow();var busy=spkSynth.speaking||spkSynth.pending;if(busy)spkSynth.cancel();
 // straight away when nothing was playing: phones only allow speech inside the tap itself
 if(busy)setTimeout(function(){if(run===spk.run&&spk.on)spkSynth.speak(u)},60);else spkSynth.speak(u);
 spk.wait=setTimeout(function(){if(run===spk.run&&spk.on&&!spkSynth.speaking)spkMsg(spkNone(lang))},6000)}
function spkNone(lang){return "No "+spkLangName(lang.split("-")[0])+" voice answered. Add one in your device’s text-to-speech settings, then restart the browser."}
function spkMsg(t){if(!spk.el)return;var m=spk.el.querySelector(".spk-msg");m.textContent=t;m.hidden=!t}
function spkAwake(on){if(on){if(navigator.wakeLock&&!spk.lock)navigator.wakeLock.request("screen").then(function(l){if(!spk.on){l.release();return}spk.lock=l;l.addEventListener("release",function(){if(spk.lock===l)spk.lock=null})},function(){})}else if(spk.lock){spk.lock.release();spk.lock=null}}
d.addEventListener("visibilitychange",function(){if(d.visibilityState==="visible"&&spk.on&&!SVC[spk.engine])spkAwake(true)});
function spkPlay(){if(SVC[spk.engine]&&!svcKey(spk.engine)){spkSet(true);spkMsg("Paste your "+SVC[spk.engine].name+" key to use its voices.");return}if(!spkSynth&&!SVC[spk.engine]){spkMsg("This browser can’t read aloud.");return}if(!spk.items&&!spkFrom()){spkMsg("Nothing to read here.");return}spk.on=true;spk.follow=true;spkBtn();if(!SVC[spk.engine])spkAwake(true);spkSay()}
// pausing stops the voice, and playing starts the sentence again: a real pause doesn't work on Android
function spkPause(){spk.on=false;spk.run++;clearTimeout(spk.wait);if(spkSynth)spkSynth.cancel();svcHalt();spkAwake(false);spkBtn()}
function spkSkip(dir){if(!spk.items)return;if(!spkMove(dir))return;spk.follow=true;if(spk.on)spkSay();else spkShow()}
var SPK_PLAY='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z"/></svg>',SPK_STOP='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';
function spkBtn(){if(!spk.el)return;var x=spk.el.querySelector("[data-spk=play]");x.innerHTML=spk.on?SPK_STOP:SPK_PLAY;x.setAttribute("aria-label",spk.on?"Pause":"Play")}
function spkLangName(l){try{return new Intl.DisplayNames(["en"],{type:"language"}).of(l)||l}catch(e){return l}}
// the original's language, then the translation's
function spkLangs(){var out=[],one=function(sel){var x=spkItems().filter(function(y){return y.matches(sel)})[0],l=x&&spkLang(x).split("-")[0].toLowerCase();if(l&&out.indexOf(l)<0)out.push(l)};one(".src,.solo");if(!plainBook)one(".tgt");return out}
function spkFill(){if(!spk.el)return;var rows=spk.el.querySelector(".spk-voices");
 rows.innerHTML="";spkLangs().forEach(function(l){var vs=spkVoices(l),lab=d.createElement("label"),sp=d.createElement("span"),se=d.createElement("select");
  sp.textContent=spkLangName(l)+" voice";if(!vs.length){se.disabled=true;se.add(new Option("None found","") )}else{vs.forEach(function(v){se.add(new Option(v.name+(v.localService?"":" (online)"),v.voiceURI))});var now=spkVoice(l);if(now)se.value=now.voiceURI}
  se.onchange=function(){spkPut("voice:"+l,se.value);if(spk.on)spkSay()};lab.append(sp,se);rows.appendChild(lab)})}
function spkSet(on){spk.el.querySelector(".spk-set").hidden=!on;spk.el.querySelector('[data-spk="set"]').setAttribute("aria-expanded",on?"true":"false");if(on)svcRefresh()}
function spkEngine(s){spkPause();spk.engine=s;spkPut("engine",s);svcClip=null;svcNext=null;svcRefresh()}
// quiet: open without starting to read
function spkOpen(quiet){if(!spk.el){var e=d.createElement("div");e.id="bt-player";e.setAttribute("role","region");e.setAttribute("aria-label","Read aloud");
  e.innerHTML='<p class="spk-msg" role="status" hidden></p><div class="spk-row"><button data-spk="back" aria-label="Previous sentence" title="Previous sentence"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2.5v14H6zM19 5v14L9.5 12z"/></svg></button><button data-spk="play" title="Play or pause (L)"></button><button data-spk="next" aria-label="Next sentence" title="Next sentence"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 5H18v14h-2.5zM5 5v14l9.5-7z"/></svg></button><button class="spk-where" data-spk="here" title="Go to the sentence being read"></button><button data-spk="set" aria-label="Read-aloud settings" aria-expanded="false" title="Voices, speed, what to read">Voice</button><button data-spk="close" aria-label="Close the player" title="Close">×</button></div>'+
  '<p class="spk-est" aria-live="polite" hidden></p><div class="spk-set" hidden><label><span>Voices from</span><select data-spk-engine>'+(spkSynth?'<option value="device">This device (free)</option>':"")+Object.keys(SVC).map(function(k){return '<option value="'+k+'">'+SVC[k].name+' (your key)</option>'}).join("")+'</select></label><label class="spk-readrow"><span>Read</span><select data-spk-read><option value="src">Original</option><option value="tgt">Translation</option><option value="both">Both, paragraph by paragraph</option></select></label><label><span>Speed</span><select data-spk-rate>'+[0.6,0.75,0.9,1,1.15,1.3,1.5,1.75,2].map(function(r){return '<option value="'+r+'">'+r+'×</option>'}).join("")+'</select></label><div class="spk-voices"></div><div class="spk-svc" hidden><label class="spk-model"><span>Model</span><select></select></label><label><span>Make audio by</span><select data-spk-size><option value="chapter">Chapter: plays on with the screen locked</option><option value="paragraph">Paragraph: starts sooner</option><option value="sentence">Sentence: starts soonest</option></select></label><label class="spk-key"><span>Key</span><input type="password" autocomplete="off" spellcheck="false" aria-label="Speech key"></label><label><input type="checkbox" data-spk-keep checked> Remember the key in this browser</label><p class="spk-note">The text goes straight from this page to the service, and it charges your account. Audio is kept here, so hearing it again is free. <button class="link" data-spk-forget>Forget the key</button></p><p class="spk-kept spk-note" hidden> <button class="link" data-spk-clear>Delete it</button></p></div><p class="spk-note">These are your device’s own voices, free to use. They stop when a phone’s screen locks, so the screen stays on while reading.</p></div>';
  b.appendChild(e);spk.el=e;var set=e.querySelector(".spk-set"),rd=e.querySelector("[data-spk-read]"),rt=e.querySelector("[data-spk-rate]");rd.value=spkMode;rt.value=String(spkRate);if(!rt.value)rt.value="1";e.querySelector(".spk-readrow").hidden=plainBook;
  e.querySelector("[data-spk-engine]").onchange=function(){spkEngine(this.value);spkMsg("")};e.querySelector("[data-spk-size]").onchange=function(){spk.size=this.value;spkPut("size",spk.size);svcChanged()};
  e.querySelector(".spk-model select").onchange=function(){spkPut("model:"+spk.engine,this.value);svcChanged()};
  e.querySelector(".spk-key input").onchange=function(){var v=this.value.trim(),s=spk.engine;this.value="";if(!v)return;svcMemKey[s]=v;delete svcLists[s];try{if(e.querySelector("[data-spk-keep]").checked)localStorage.setItem("bitextual-epub:key:"+s,v)}catch(x){}spkMsg("");svcRefresh()};
  e.querySelector("[data-spk-forget]").onclick=function(){delete svcMemKey[spk.engine];try{localStorage.removeItem("bitextual-epub:key:"+spk.engine)}catch(x){}delete svcLists[spk.engine];if(spk.on)spkPause();svcRefresh()};
  e.querySelector("[data-spk-clear]").onclick=function(){svcMem.clear();svcClip=null;svcStore("readwrite",function(o){return o.clear()}).then(svcRefresh)};
  rd.onchange=function(){spkMode=rd.value;spkPut("read",spkMode);if(!spk.items)return;var x=spkItems()[spk.i];if(!spkWanted(x)){
    // the same paragraph on the other side
    var p=x.closest(".pair"),o=p&&p.querySelector(spkMode==="tgt"?":scope>.tgt:not(.none)":":scope>.src");var k=o?spkItems().indexOf(o):-1;if(k>=0){spk.i=k;spk.s=0}else spkNextItem(1)}svcClip=null;svcNext=null;if(SVC[spk.engine]){spkPause();svcEstimate()}else if(spk.on)spkSay();spkShow()};
  rt.onchange=function(){spkRate=Number(rt.value)||1;spkPut("rate",String(spkRate));if(SVC[spk.engine]){if(aud)aud.playbackRate=spkRate}else if(spk.on)spkSay()};
  e.addEventListener("click",function(ev){ev.stopPropagation();var x=ev.target.closest("[data-spk]");if(!x)return;var a=x.getAttribute("data-spk");
   if(a==="play"){if(spk.on)spkPause();else spkPlay()}else if(a==="back")spkSkip(-1);else if(a==="next")spkSkip(1);else if(a==="here"){spk.follow=true;if(spk.items)spkShow()}
   else if(a==="set")spkSet(set.hidden);else spkClose()});
  if(spkSynth&&spkSynth.addEventListener)spkSynth.addEventListener("voiceschanged",function(){if(!set.hidden&&!SVC[spk.engine])spkFill()})}
 spk.open=true;spk.el.hidden=false;b.classList.add("speaking");spk.items=null;spk.partsOf=null;spkLift();if(lBtn)lBtn.setAttribute("aria-pressed","true");spkMsg("");
 // a service charges: it starts at a second tap, with the price in view
 if(SVC[spk.engine]||quiet===true){spkBtn();spkFrom();if(spk.items&&spkItems()[spk.i])spkShow();if(SVC[spk.engine]){if(svcKey(spk.engine))svcRefresh();else{spkSet(true);spkMsg("Paste your "+SVC[spk.engine].name+" key to use its voices.")}}}else spkPlay();spkWhere()}
function spkClose(){spkPause();spkUnmark();spk.open=false;spk.items=null;spk.el.hidden=true;b.classList.remove("speaking");spkLift();if(lBtn){lBtn.setAttribute("aria-pressed","false");lBtn.focus({preventScroll:true})}}
// in pages, above the page number, and the page made shorter to fit
function spkLift(){if(spk.el)spk.el.style.setProperty("--spk-up",pgOn&&pgStat?pgStat.offsetHeight+"px":"0px");if(pgOn)pgRelayout()}
function spkRoom(){return spk.open&&spk.el?spk.el.querySelector(".spk-row").offsetHeight+28:0}
// scrolling or turning pages by hand lets go of the place, until it is on the screen again
["wheel","touchmove"].forEach(function(t){d.addEventListener(t,function(e){if(spk.open&&!(e.target.closest&&e.target.closest("#bt-player")))spk.follow=false},{passive:true})});
function spkKey(){if(!spk.open)spkOpen();else if(spk.on)spkPause();else spkPlay()}
var lBtn=null;if(hdr&&(spkSynth||window.Audio)){lBtn=d.createElement("button");lBtn.id="bt-listen";lBtn.title="Read aloud (L)";lBtn.setAttribute("aria-label","Read aloud");lBtn.setAttribute("aria-pressed","false");
 lBtn.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>';
 hdr.insertBefore(lBtn,d.getElementById("define")||d.getElementById("more-btn"));lBtn.onclick=function(e){e.stopPropagation();if(spk.open)spkClose();else spkOpen()};
 // voices arrive late in some browsers: ask early
 if(spkSynth){spkSynth.getVoices();addEventListener("pagehide",function(){spkSynth.cancel()})}}
`;
