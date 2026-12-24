// Read aloud in the web reader: a headphones button opens a small player at
// the bottom that reads from the top of the screen (or the selected text), a
// sentence at a time, marking the sentence it is on. While it is open, a
// headphones button beside each paragraph reads from there. This file is the
// player and the device's own voices (speechSynthesis), which stop when a
// phone's screen locks, so the screen is kept on. The choice of voices is in
// reader-speech-voices.ts, sound files in reader-speech-services.ts.
//
// Part of the reader's main script (see reader-assets.ts): it uses that
// script's d, b, store, toast, popups and page turning.

export { SPEECH_CSS, SPEECH_SCRIPT };

const SPEECH_CSS = String.raw`
::highlight(bt-speech-line){text-decoration:underline;text-decoration-color:var(--accent);text-decoration-thickness:2px;text-underline-offset:3px}.spk-now.line{outline:0;text-decoration:underline;text-decoration-color:var(--accent);text-decoration-thickness:2px}
.spk-back{position:absolute;right:0;bottom:calc(100% + 8px);font:inherit;font-size:.9rem;padding:9px 14px;border-radius:20px;border:0;background:var(--accent);color:var(--bg);box-shadow:0 2px 10px rgba(0,0,0,.25);cursor:pointer}.spk-back[hidden]{display:none}
.spk-on{position:relative;isolation:isolate}.spk-boxes i{position:absolute;z-index:-1;pointer-events:none;border-radius:2px;background:color-mix(in srgb,var(--accent) 32%,transparent)}.spk-boxes i.line{background:none;border-radius:0;box-sizing:border-box;border-bottom:2px solid var(--accent)}
::highlight(bt-speech){background-color:color-mix(in srgb,var(--accent) 32%,transparent)}
.spk-now{outline:2px solid color-mix(in srgb,var(--accent) 55%,transparent);outline-offset:3px;border-radius:3px}
#bt-listen svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;vertical-align:-3px}
#bt-player{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(var(--spk-up,0px) + max(8px,env(safe-area-inset-bottom)));z-index:30;width:min(34em,calc(100vw - 16px));box-sizing:border-box;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:12px;box-shadow:0 6px 28px rgba(0,0,0,.4);font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;padding:6px 8px}
#bt-player[hidden],#bt-player [hidden]{display:none}
body.speaking #bt-toast{bottom:calc(120px + env(safe-area-inset-bottom))}
.spk-row{display:flex;align-items:center;gap:2px}
.spk-row button{flex:none;min-width:40px;min-height:40px;background:transparent;border:0;border-radius:8px;color:var(--text);cursor:pointer;font:inherit}
.spk-row button:hover{background:var(--hover)}
.spk-row svg{width:20px;height:20px;fill:currentColor;vertical-align:middle}
.spk-row .spk-where{flex:1;min-width:0;text-align:left;color:var(--muted);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 8px}
.spk-row select{flex:none;background:transparent;border:0;border-radius:8px;color:var(--text);font:inherit;min-height:40px;padding:0 2px;cursor:pointer;appearance:none;text-align:center;text-align-last:center;width:3.6em}.spk-row select option{background:var(--panel)}
.spk-msg{display:flex;flex-wrap:wrap;align-items:center;gap:10px;font-size:14px;margin:2px 6px 4px}.spk-msg span{flex:1 1 180px;min-width:0}.spk-msg button{flex:none;background:var(--accent);color:var(--bg);border:0;border-radius:8px;padding:6px 14px;min-height:34px;font:inherit;cursor:pointer}
.spk-menu{position:absolute;right:6px;bottom:calc(100% + 6px);width:min(19em,calc(100vw - 28px));box-sizing:border-box;background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:0 6px 28px rgba(0,0,0,.4);padding:8px;overflow:hidden auto;overscroll-behavior:contain;touch-action:pan-y;max-height:calc(100vh - 84px - var(--spk-up,0px) - env(safe-area-inset-top) - env(safe-area-inset-bottom));max-height:calc(100dvh - 84px - var(--spk-up,0px) - env(safe-area-inset-top) - env(safe-area-inset-bottom))}
.spk-msg:not([hidden])~.spk-menu{max-height:calc(100vh - 150px - var(--spk-up,0px) - env(safe-area-inset-top) - env(safe-area-inset-bottom))}
.spk-menu>button{display:flex;gap:12px;justify-content:space-between;width:100%;text-align:left;background:none;border:0;border-radius:8px;padding:9px 8px;color:var(--text);font:inherit;cursor:pointer}.spk-menu>button:hover{background:var(--hover)}.spk-menu>button span{color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.spk-guess{font-size:13px;color:var(--muted);margin:-2px 8px 6px}.spk-h{font-size:13px;color:var(--muted);padding:4px 8px 2px}.spk-read{display:flex;margin:2px 4px 6px}.spk-read button{flex:1;background:none;border:1px solid var(--line);margin-left:-1px;padding:6px 4px;color:var(--text);font:inherit;cursor:pointer}.spk-read button:first-child{border-radius:8px 0 0 8px;margin:0}.spk-read button:last-child{border-radius:0 8px 8px 0}.spk-read button[aria-pressed=true]{background:var(--accent);border-color:var(--accent);color:var(--bg)}
#bt-go{position:absolute;left:0;top:0;width:0;height:0;z-index:4}#bt-go button,.lk-go{display:grid;place-items:center;border:0;border-radius:50%;background:none;color:var(--accent);cursor:pointer;padding:0}#bt-go button{position:absolute;width:30px;height:30px;opacity:.65}#bt-go button:hover,#bt-go button:focus-visible{opacity:1;background:var(--hover)}#bt-go svg,.lk-go svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.lk-go{float:right;width:30px;height:30px;margin:2px 0 0 4px}.lk-go:hover{background:var(--hover)}.lk-go.wait{animation:lkwait 1s ease-in-out infinite alternate}@keyframes lkwait{to{opacity:.25}}@media (pointer:coarse){.lk-go{width:40px;height:40px;margin:6px 0 0 4px}}
@media screen and (max-width:920px){body.speaking main{padding-left:max(38px,env(safe-area-inset-left))}}
@media screen{body.speaking:not(.paged){padding-bottom:110px}}
/* hidden while it reads, on phones: a line stays, which brings it back */
.spk-line{display:none}
body.play-off #bt-player{background:none;border:0;box-shadow:none;padding:0;pointer-events:none;bottom:var(--spk-up,0px);width:100vw}
body.paged.play-off .spk-line{height:14px}
body.play-off .spk-row{display:none}
body.play-off .spk-back{pointer-events:auto;right:12px}
body.play-off .spk-line{display:block;pointer-events:auto;width:100%;height:calc(14px + env(safe-area-inset-bottom));padding:0;border:0;background:none;cursor:pointer;position:relative}
.spk-line i{position:absolute;left:0;bottom:0;height:3px;width:100%;background:var(--line)}.spk-line i+i{background:var(--accent);transform-origin:0 0;transform:scaleX(var(--at,0))}
@media print{#bt-player,#bt-go{display:none}}
`;

const SPEECH_SCRIPT = String.raw`
// ==== read aloud
var spk={items:null,i:0,s:0,on:false,open:false,run:0,follow:true,lock:null,wait:null,el:null,parts:null,partsOf:null,placed:false,ok:""};
var SPKP="bitextual-reader:speech:";
function spkGet(k){try{return localStorage.getItem(SPKP+k)}catch(e){return null}}
function spkPut(k,v){try{localStorage.setItem(SPKP+k,v)}catch(e){}}
var spkSynth=window.speechSynthesis&&window.SpeechSynthesisUtterance?window.speechSynthesis:null;
var spkMode=spkGet("read"),spkRate=Number(spkGet("rate"))||1;
if(["src","tgt","both"].indexOf(spkMode)<0||plainBook)spkMode="src";
// pauses in seconds (0: as the voice does it), and what is passed over
var SPK_HOW={sent:0,para:0.5,head:1,notes:1,code:1,urls:1,refs:1,tables:0},spkHow=Object.assign({},SPK_HOW);
try{var spkHad=JSON.parse(spkGet("how")||"{}");for(var spkK in SPK_HOW)if(typeof spkHad[spkK]==="number")spkHow[spkK]=spkHad[spkK]}catch(e){}
function spkSetHow(k,v){var L=spkItems(),x=L[spk.i],on=spk.on;if(on)spkPause();spkHow[k]=v;spkPut("how",JSON.stringify(spkHow));spk.items=spk.partsOf=spk.gapOf=null;goRows=null;freePrep={};svcChanged();L=spkItems();
 if(spk.placed){var i=L.indexOf(x);if(i<0)i=L.findIndex(function(y){return x.compareDocumentPosition(y)&4});spk.i=Math.max(0,i);spk.s=0;if(!spkParts()||!spkParts().sents.length)spk.placed=spkNextItem(1);if(spk.placed)spkShow()}}
var SPK_URL=/\b(?:https?:\/\/|www\.)[^\s<>«»“”]*[^\s<>«»“”.,;:!?)\]'"’]/gi;
// what is said for this text: a web address by its site's name, no [12]
function spkSaid(t){if(spkHow.urls)t=t.replace(SPK_URL,function(u){return u.replace(/^https?:\/\//i,"").replace(/^www\./i,"").split(/[\/?#]/)[0]});if(spkHow.refs)t=t.replace(/\s?\[\d{1,3}(?:\s?[,–-]\s?\d{1,3})*\]/g,"");return t.replace(/[^\S\n\u2029]+/g," ").replace(/ ?[\n\u2029]\s*/g,"\n").trim()}
// the pause after a sentence, in seconds
function spkGap(x,s){var p=spk.gapOf===x?spk.gapParts:null;if(!p){var t=spkText(x).text;p=spk.gapParts={text:t,sents:spkSentences(t,spkLang(x))};spk.gapOf=x}var a=p.sents[s],n=p.sents[s+1];if(!a)return 0;
 if(!n)return x.closest("h1,h2,h3,h4,h5,h6")||x.querySelector("h1,h2,h3,h4,h5,h6")?spkHow.head:spkHow.para;
 var mid=p.text.slice(a[1],n[0]);return mid.indexOf("\u2029")>=0?spkHow.para:mid.indexOf("\n")>=0?Math.max(spkHow.sent,spkHow.para/2):/[.!?…。！？]["'»”’)\]]*$/.test(p.text.slice(a[0],a[1]))?spkHow.sent:0}
// what can be read, in reading order
function spkItems(){if(spk.items)return spk.items;spk.items=[].filter.call(d.querySelectorAll("main .chapter .src,main .chapter .tgt:not(.none),main .chapter .solo"),function(x){return !(spkHow.notes&&x.closest(".fn"))&&!(spkHow.tables&&x.closest("table"))&&!x.parentNode.closest(".solo,.src,.tgt")});return spk.items}
function spkWanted(x){return x.classList.contains("tgt")?spkMode!=="src":spkMode!=="tgt"}
function spkLang(x){var l=x.closest("[lang]"),c=(l&&l.getAttribute("lang")||"").replace("_","-");return !c||c==="und"?navigator.language||"en":c}
// a paragraph's text as it should be heard, with where each piece came from
function spkText(x){var text="",at=[];if(spkHow.code&&x.closest("pre"))return {text:text,at:at};(function walk(n){for(var c=n.firstChild;c;c=c.nextSibling){
  if(c.nodeType===3){if(c.nodeValue){at.push([text.length,c]);text+=c.parentNode.closest("pre")?c.nodeValue:c.nodeValue.replace(/[\n\r\t]/g," ")}}
  else if(c.nodeType===1){if(c.matches("button,script,style,.fnref,.fnback,.lnum,.ctgt,.rvm,math annotation"))continue;
   if(spkHow.code&&c.matches("pre")||spkHow.tables&&c.matches("table"))continue;
   if(c.matches("br")){text+="\n";continue}if(c.matches(".pb")){text+="\u2029";continue}walk(c);if(c.matches("p,div,li,td,th,tr,h1,h2,h3,h4,h5,h6"))text+="\n"}}})(x);return {text:text,at:at}}
var SPK_ABBR=/(?:^|[\s(«“"])(?:MM?|Mr|Mrs|Ms|Dr|St|Ste|Sr|Sra|Prof|[A-ZÀ-Þ])\.\s*$/;
// sentences as [start,end]; one too long for some voices is cut at a comma or space
function spkSentences(text,lang){var out=[],m,last;
 if(window.Intl&&Intl.Segmenter){var sg;try{sg=new Intl.Segmenter(lang,{granularity:"sentence"})}catch(e){sg=new Intl.Segmenter("en",{granularity:"sentence"})}for(var g of sg.segment(text))out.push([g.index,g.index+g.segment.length])}
 else{var re=/[^.!?…。！？\n]+[.!?…。！？]*[»”"')\]]*\s*|\s+|[.!?…]+/g;while(m=re.exec(text))out.push([m.index,re.lastIndex])}
 var urls=[];text.replace(SPK_URL,function(u,at){urls.push([at,at+u.length]);return u});
 var joined=[];out.forEach(function(r){last=joined[joined.length-1];if(last&&(SPK_ABBR.test(text.slice(last[0],last[1]))||urls.some(function(u){return u[0]<r[0]&&u[1]>r[0]})))last[1]=r[1];else joined.push(r.slice())});
 var cut=[];joined.forEach(function(r){var a=r[0];while(r[1]-a>240){var t=text.slice(a,a+240),k=Math.max(t.lastIndexOf(", "),t.lastIndexOf("; "),t.lastIndexOf(": "),t.lastIndexOf("、"),t.lastIndexOf("，"));if(k<60)k=t.lastIndexOf(" ");if(k<60)k=239;cut.push([a,a+k+1]);a+=k+1}cut.push([a,r[1]])});
 return cut.map(function(r){var t=text.slice(r[0],r[1]);return [r[0]+t.length-t.trimStart().length,r[1]-t.length+t.trimEnd().length]}).filter(function(r){return r[1]>r[0]&&/[\p{L}\p{N}]/u.test(spkSaid(text.slice(r[0],r[1])))})}
function spkParts(){var x=spkItems()[spk.i];if(!x)return null;if(spk.partsOf!==x){var t=spkText(x);spk.partsOf=x;spk.parts={text:t.text,sents:spkSentences(t.text,spkLang(x))}}return spk.parts}
// the sentence as a range of the page (found afresh: a search may have split the text)
function spkRange(){var x=spkItems()[spk.i],p=spkParts(),s=p&&p.sents[spk.s];return s?spkRangeOf(spkText(x),s[0],s[1]):null}
function spkRangeOf(T,from,to){var r=d.createRange(),a=null,z=null;
 T.at.forEach(function(q){var len=q[1].nodeValue.length;if(!a&&from<q[0]+len&&to>q[0])a=[q[1],Math.max(0,from-q[0])];if(to>q[0])z=[q[1],Math.min(len,to-q[0])]});
 if(!a||!z)return null;try{r.setStart(a[0],a[1]);r.setEnd(z[0],z[1])}catch(e){return null}return r}
var spkMarks=window.CSS&&CSS.highlights&&window.Highlight;
// Safari doesn't reliably paint a mark that moves (it leaves the old one, or draws none), so there
// the marks are boxes of our own, behind the words, in the paragraph they belong to
var spkOwn=/^Apple/.test(navigator.vendor||""),spkBoxed=[],spkFit=null;
function spkRects(x,r){var o=x.getBoundingClientRect(),out=[],w=d.createTreeWalker(x,4),n,q=d.createRange();while(n=w.nextNode()){if(!r.intersectsNode(n)||!n.nodeValue.trim())continue;q.selectNodeContents(n);if(n===r.startContainer)q.setStart(n,r.startOffset);if(n===r.endContainer)q.setEnd(n,r.endOffset);
  [].forEach.call(q.getClientRects(),function(c){if(c.width<1||!c.height)return;var l=c.left-o.left-x.clientLeft,t=c.top-o.top-x.clientTop,z=out[out.length-1];
   // the pieces of one line are one box
   if(z&&Math.abs(z.t+z.h/2-t-c.height/2)<c.height/2){var e=Math.max(z.l+z.w,l+c.width),f=Math.max(z.t+z.h,t+c.height);z.l=Math.min(z.l,l);z.t=Math.min(z.t,t);z.w=e-z.l;z.h=f-z.t}else out.push({l:l,t:t,w:c.width,h:c.height})})}return out}
function spkBoxes(x,r){var g=x.querySelector(":scope>.spk-boxes");if(!g){g=d.createElement("span");g.className="spk-boxes";g.setAttribute("aria-hidden","true");x.appendChild(g)}g.textContent="";x.classList.add("spk-on");
 spkRects(x,r).forEach(function(q){var y=d.createElement("i");if(spkMark.by==="line")y.className="line";y.style.left=q.l+"px";y.style.top=q.t+"px";y.style.width=q.w+"px";y.style.height=q.h+"px";g.appendChild(y)})}
function spkUnbox(){spkBoxed.forEach(function(y){y[0].classList.remove("spk-on");var g=y[0].querySelector(":scope>.spk-boxes");if(g)g.remove();if(spkFit)spkFit.unobserve(y[0])});spkBoxed=[]}
// again when the lines break differently: another width, text size or layout
function spkRefit(){spkBoxed.forEach(function(y){spkBoxes(y[0],y[1])})}
if(spkOwn&&window.ResizeObserver)spkFit=new ResizeObserver(spkRefit);
function spkUnmark(){spkUnbox();if(spkMarks){CSS.highlights.delete("bt-speech");CSS.highlights.delete("bt-speech-line")}d.querySelectorAll(".spk-now").forEach(function(x){x.classList.remove("spk-now","line")})}
// how the text is marked while it's read: by bg, line or no; on what's said, its translation, or both
var spkMark=Object.assign({by:"bg",on:"both"},vcJson("mark"));if(["src","tgt","both"].indexOf(spkMark.on)<0)spkMark.on="both";
// how it's marked is chosen under Aa or in the player's menu, which text only in the menu
function spkMarkShow(){if(panel)panel.querySelectorAll("button[data-mk]").forEach(function(x){x.classList.toggle("on",x.dataset.mk===spkMark.by)})}
spkMarkShow();
function spkSetMark(k,v){spkMark[k]=v;spkPut("mark",JSON.stringify(spkMark));spkMarkShow();if(spk.el&&!spk.el.hidden&&spk.placed)spkShow()}
function spkPaint(x,r){if(spkMark.by==="no")return;var list=[],here=x.classList.contains("tgt")?"tgt":"src";if(plainBook||spkMark.on==="both"||spkMark.on===here)list.push([x,r]);if(!plainBook&&spkMark.on!==here){var o=spkOther(x);if(o)list.push(o);else if(!list.length)list.push([x,r])}
 if(spkOwn){spkBoxed=list;list.forEach(function(y){spkBoxes(y[0],y[1]);if(spkFit)spkFit.observe(y[0])})}else if(spkMarks){var h=new Highlight();list.forEach(function(y){h.add(y[1])});CSS.highlights.set(spkMark.by==="line"?"bt-speech-line":"bt-speech",h)}else list.forEach(function(y){y[0].classList.add("spk-now");if(spkMark.by==="line")y[0].classList.add("line")})}
// Which sentences match inside a paragraph and its translation: [from,to,from,to] in letters.
// Matches keep their order; a good one has pieces of like length that share names, numbers
// and look-alike words (cultiver, cultivate). Long sentences are taken apart at ; and :,
// where a translator often begins a new one.
function matchStems(t){var o={};(t.toLowerCase().normalize("NFD").replace(/\p{M}/gu,"").match(/\p{L}{4,}|\d+/gu)||[]).forEach(function(w){o[/\d/.test(w)?w:w.slice(0,5)]=1});return o}
function matchCut(text,lang){var out=[];spkSentences(text,lang).forEach(function(r){var a=r[0],re=/[;:]["»”’]?\s+/g,m,t=text.slice(r[0],r[1]);while(m=re.exec(t)){var z=r[0]+re.lastIndex;if(r[1]-z<12)break;out.push([a,z]);a=z}out.push([a,r[1]])});return out.filter(function(r){return text.slice(r[0],r[1]).trim()})}
var matchLast=null,MATCH=[[1,1],[1,2],[2,1],[1,3],[3,1],[2,2],[1,4],[4,1],[1,0],[0,1]];
function matchText(s,sl,t,tl){if(matchLast&&matchLast.s===s&&matchLast.t===t)return matchLast.out;var A=matchCut(s,sl),B=matchCut(t,tl),n=A.length,m=B.length,out=[];matchLast={s:s,t:t,out:out};if(!n||!m||n>1500||m>1500)return out;
 var sa=A.map(function(r){return matchStems(s.slice(r[0],r[1]))}),sb=B.map(function(r){return matchStems(t.slice(r[0],r[1]))}),c=t.length/s.length,W=m+1,best=new Float64Array((n+1)*W).fill(1e9),from=new Uint8Array(best.length);best[0]=0;
 // only places at about the same depth in both are compared: a long paragraph would take seconds
 var room=Math.max(12,Math.ceil(m*0.08)),cost=function(i,x,j,y){var p=x?(A[i+x-1][1]-A[i][0])*c:0,q=y?B[j+y-1][1]-B[j][0]:0,shared=0,k,h,seen=x*y>1?{}:null;if(!x||!y)return 4+0.02*(p+q);for(k=j;k<j+y;k++)for(var w in sb[k]){if(seen&&seen[w])continue;for(h=i;h<i+x;h++)if(sa[h][w]){shared++;if(seen)seen[w]=1;break}}var e=(q-p)/Math.sqrt(3.4*Math.max(2,p+q));return Math.min(e*e/2,25)+(x+y-2)*1.6-shared*8};
 for(var i=0;i<=n;i++)for(var mid=Math.round(i*m/n),j=Math.max(0,mid-room);j<=Math.min(m,mid+room);j++){var h=best[i*W+j];if(h>=1e9)continue;for(var q=0;q<MATCH.length;q++){var x=MATCH[q][0],y=MATCH[q][1];if(i+x>n||j+y>m)continue;var v=h+cost(i,x,j,y),z=(i+x)*W+j+y;if(v<best[z]){best[z]=v;from[z]=q}}}
 if(best[n*W+m]>=1e9)return out;
 for(i=n,j=m;i||j;){var g=MATCH[from[i*W+j]];i-=g[0];j-=g[1];if(g[0]&&g[1])out.unshift([A[i][0],A[i+g[0]-1][1],B[j][0],B[j+g[1]-1][1]])}return out}
// what matches the letters a to b of one side (src: they are the original's), or null
function matchSpan(s,sl,t,tl,a,b,src){var hit=matchText(s,sl,t,tl).filter(function(g){return src?g[0]<b&&g[1]>a:g[2]<b&&g[3]>a});if(!hit.length)return null;var z=hit[hit.length-1];return src?{start:hit[0][2],end:z[3]}:{start:hit[0][0],end:z[1]}}
if(window.bitextualReader)window.bitextualReader.match=matchSpan;
// the matching text on the other side; all of the paragraph where nothing matches
function spkOther(x){var p=x.closest(".pair"),src=!x.classList.contains("tgt"),o=p&&p.querySelector(src?":scope>.tgt:not(.none)":":scope>.src"),ps=spkParts(),s=ps&&ps.sents[spk.s];if(!o||!s)return null;var A=spkText(x),B=spkText(o),e=Math.min(3,(s[1]-s[0])/4),z0=s[0]+e,z1=s[1]-e,g=src?matchSpan(A.text,spkLang(x),B.text,spkLang(o),z0,z1,true):matchSpan(B.text,spkLang(o),A.text,spkLang(x),z0,z1,false),r=spkRangeOf(B,g?g.start:0,g?g.end:B.text.length);return r?[o,r]:null}
function spkBox(r){var q=r&&r.getBoundingClientRect();return q&&(q.width||q.height)?q:null}
// the part of the screen between the top bar and the player
function spkView(){var top=b.classList.contains("bar-off")||!hdr?0:Math.max(0,hdr.getBoundingClientRect().bottom),p=spk.el&&!spk.el.hidden?spk.el.getBoundingClientRect().top:innerHeight;return {top:top,low:Math.max(top+60,Math.min(innerHeight,p)-12)}}
// all of it is in view, or, when it's too long for that, its beginning is near the top
function spkSeen(q){var v=spkView(),room=v.low-v.top;return !!q&&q.top>=v.top&&(q.height<=room*0.85?q.bottom<=v.low:q.top<=v.top+room*0.4)}
// with the matching sentence below it, if both fit
function spkBoth(q,o){var v=spkView(),z=o&&spkBox(o);if(!q||!z||z.top<q.top)return q;var h=Math.max(q.bottom,z.bottom)-q.top;return h<=(v.low-v.top)*0.85?{top:q.top,bottom:q.top+h,height:h}:q}
// scrolled away from the voice: a button that goes back
function spkAway(){if(!spk.el)return;var go=spk.el.querySelector(".spk-back"),show=spk.placed&&!spk.follow,q=show&&!pgOn?spkBox(spkRange()):null;if(show&&!pgOn&&spkSeen(q)){spk.follow=true;show=false}
 go.hidden=!show;if(show)go.textContent=(q&&q.top<0?"↑":q?"↓":"")+" Back to the voice"}
function spkShow(){spkUnmark();var x=spkItems()[spk.i],r=spkRange();if(!r)return;spkPaint(x,r);
 var item=pgLocateItem(x),shown=!pgOn||item&&item.classList.contains("pg"),q=shown?spkBox(r):null;
 if(pgOn){var pg=pgSeg(pgSec,pgG).pages[pgPage],cutAt=null,off=0,here=false;
  if(q&&pg&&item){var y=q.top-item.getBoundingClientRect().top+(item.classList.contains("pgtop")?parseFloat(item.style.getPropertyValue("--off"))||0:0),k=pgItems[pgSec].indexOf(item);if(k===pg.e)cutAt=pg.c;if(k===pg.s)off=pg.o||0;here=pg.oL!==undefined||(y>=off-2&&(cutAt==null||y<cutAt))}
  if(here)spk.follow=true;else if(spk.follow&&item){pgGoto(item);q=spkBox(spkRange());if(q&&!facingNow()){var y2=q.top-item.getBoundingClientRect().top+(item.classList.contains("pgtop")?parseFloat(item.style.getPropertyValue("--off"))||0:0);if(y2>0)pgGoto(item,y2)}}}
 else{var oth=spkMark.by!=="no"&&spkMark.on!=="src"&&!plainBook?spkOther(x):null;oth=oth&&oth[1];
  if(spkSeen(spkBoth(q,oth)))spk.follow=true;
  // twice: what's scrolled near only then gets its real height
  else if(spk.follow)for(var n=0;n<2;n++){if(!q)x.scrollIntoView({block:"center"});q=spkBox(spkRange());if(!q||spkSeen(spkBoth(q,oth)))break;var v=spkView();scrollBy(0,q.top-v.top-(v.low-v.top)*0.12)}}
 spkAway();spkWhere();spkLine();goSoon()}
function facingNow(){return b.classList.contains("layout-facing")}
function pgLocateItem(x){if(!pgOn)return null;var at=pgLocate(x);return at&&at.item}
function spkWhere(){if(!spk.el)return;var x=spk.placed&&spkItems()[spk.i];spk.el.querySelector(".spk-where").textContent=x?sectionTitle(x)||d.title:""}
// ---- moving about
function spkNextItem(dir){var L=spkItems(),i=spk.i;do{i+=dir}while(L[i]&&!spkWanted(L[i]));if(!L[i])return false;spk.i=i;var p=spkParts();spk.s=dir>0?0:Math.max(0,p.sents.length-1);return p.sents.length?true:spkNextItem(dir)}
function spkMove(dir){var p=spkParts();if(p&&p.sents[spk.s+dir]){spk.s+=dir;return true}return spkNextItem(dir)}
// at a place in the text: its sentence, or, where that side isn't being read, the paragraph on the other
function spkAt(node,off){var L=spkItems(),e=node&&(node.nodeType===3?node.parentElement:node),x=e&&e.closest("main .src,main .tgt,main .solo"),i=x?L.indexOf(x):-1,at=-1;if(i<0)return false;
 if(!spkWanted(x)){var p=x.closest(".pair"),o=p&&p.querySelector(x.classList.contains("tgt")?":scope>.src":":scope>.tgt:not(.none)");i=o?L.indexOf(o):-1;if(i<0)return false}
 else if(node.nodeType===3)spkText(x).at.forEach(function(q){if(q[1]===node)at=q[0]+(off||0)});
 spk.i=i;spk.s=0;var ps=spkParts();if(at>=0)ps.sents.forEach(function(q,k){if(q[0]<=at)spk.s=k});spk.placed=ps.sents.length?true:spkNextItem(1);return spk.placed}
// where to begin: the selected text, or the first paragraph on the screen
function spkFrom(){var L=spkItems(),s=getSelection();if(s&&!s.isCollapsed&&s.rangeCount&&String(s).trim()){var r=s.getRangeAt(0);if(spkAt(r.startContainer,r.startOffset))return true}
 var a=pgOn?pgAnchor:null,top=hdr&&!b.classList.contains("bar-off")?hdr.getBoundingClientRect().bottom:0;
 var i=L.findIndex(function(y){if(a&&a.nodeType)return y===a||a.contains(y)||Boolean(a.compareDocumentPosition(y)&4);var q=y.getBoundingClientRect();return q.height>0&&q.bottom>top+12});if(i<0)i=0;if(!L[i])return false;
 // one cut off by the top of the screen is passed over when the next begins near the top (after a jump to a chapter)
 if(!a&&L[i].getBoundingClientRect().top<top-4){var j=i+1;while(L[j]&&!spkWanted(L[j]))j++;if(L[j]&&L[j].getBoundingClientRect().top<top+innerHeight*0.35)i=j}
 while(L[i]&&!spkWanted(L[i]))i++;if(!L[i])return false;spk.i=i;spk.s=0;spk.placed=spkParts().sents.length?true:spkNextItem(1);return spk.placed}
// ---- a headphones button beside each paragraph on the screen, while the player is open
var goBox=null,goRows=null,goWait=null,SPK_HP='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>';
function goRect(x){var q=x.getBoundingClientRect();if(q.height)return q;var k=x.querySelector(".src,.tgt");return k?k.getBoundingClientRect():q}
function goDraw(){clearTimeout(goWait);goWait=null;if(!spk.open){if(goBox)goBox.hidden=true;return}
 if(!goBox){goBox=d.createElement("div");goBox.id="bt-go";goBox.setAttribute("role","group");goBox.setAttribute("aria-label","Read from a paragraph");b.appendChild(goBox);goBox.addEventListener("click",function(e){var y=e.target.closest("button");if(!y)return;e.stopPropagation();spkGo(y.goTo,0)})}
 if(!goRows){goRows=[];spkItems().forEach(function(x){var r=x.closest(".pair")||x;if(goRows[goRows.length-1]!==r)goRows.push(r)})}
 var show=[],low=pgOn?d.querySelector("main").getBoundingClientRect():{top:-innerHeight/2,bottom:innerHeight*1.5};
 if(pgOn)show=goRows.filter(function(r){return r.closest(".pgnow .pg")});
 else{var lo=0,hi=goRows.length;while(lo<hi){var mid=(lo+hi)>>1;if(goRect(goRows[mid]).bottom<low.top)lo=mid+1;else hi=mid}for(var k=lo;k<goRows.length&&show.length<120;k++){if(goRect(goRows[k]).top>low.bottom)break;show.push(goRows[k])}}
 goBox.hidden=false;var n=0,ox=goBox.getBoundingClientRect();show.forEach(function(r){var q=goRect(r);if(!q.height||q.top<low.top-8||q.top>low.bottom-20)return;var y=goBox.children[n];if(!y){y=d.createElement("button");y.type="button";y.title="Read from here";y.setAttribute("aria-label","Read from here");y.innerHTML=SPK_HP;goBox.appendChild(y)}n++;
  y.hidden=false;y.goTo=r.matches(".pair")?r.querySelector(spkMode==="tgt"?":scope>.tgt:not(.none)":":scope>.src")||r.querySelector(".src,.tgt"):r;y.style.left=Math.max(3,q.left-31)-ox.left+"px";y.style.top=q.top-ox.top+(r.matches(".pair")?5:-1)+"px"});
 for(;n<goBox.children.length;n++)goBox.children[n].hidden=true}
function goSoon(){if(spk.open&&!goWait)goWait=setTimeout(goDraw,120)}
addEventListener("scroll",goSoon,{passive:true});addEventListener("resize",goSoon);
// read from a place in the text, opening the player if needed
function spkGo(node,off){if(!spk.open)spkOpen(true);else if(spk.on)spkPause();if(!spkAt(node,off)){spkMsg("Nothing to read there.");return}spk.follow=true;spkShow();spkPlay()}
if(window.bitextualReader){window.bitextualReader.say=vcSay;window.bitextualReader.sayIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 19V5L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/></svg>'}
// ---- the device's voices
var SPK_NOVELTY=/^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Fred|Junior|Kathy|Ralph|Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley)\b/;
function spkVoices(lang){if(!spkSynth)return [];var c=lang.toLowerCase().split("-")[0];var all=spkSynth.getVoices(),own=all.filter(function(v){return v.lang.toLowerCase().split(/[-_]/)[0]===c});
 // some voices speak many languages but are listed under one: Edge's "Multilingual" ones, and services reached through a speech app
 return own.concat(all.filter(function(v){return own.indexOf(v)<0&&SPK_MANY.test(v.name)}))}
var SPK_MANY=/multilingual|\b(grok|elevenlabs|openai|gemini)\b/i;
// the language to name: the voice's own kind of it, or the text's for a voice of many
function spkSays(v,lang){var l=v.lang.replace("_","-");return l.toLowerCase().split("-")[0]===lang.toLowerCase().split("-")[0]?l:lang}
function spkVoice(lang){var all=spkVoices(lang),c=lang.toLowerCase().split("-")[0],want=(vcJson("pick:"+c)||{}).v,found=all.filter(function(v){return v.voiceURI===want})[0];if(found)return found;
 var score=function(v){return (v.lang.toLowerCase().split(/[-_]/)[0]===c?0:-6)+(SPK_NOVELTY.test(v.name)?-8:0)+(v.default?4:0)+(/premium|enhanced|natural|neural|siri/i.test(v.name)?3:0)+(v.lang.replace("_","-").toLowerCase()===lang.toLowerCase()||v.lang.replace("_","-").toLowerCase()===(navigator.language||"").toLowerCase()?2:0)+(v.localService?1:0)};
 return all.slice().sort(function(p,q){return score(q)-score(p)})[0]||null}
function spkSay(){var y=spkItems()[spk.i];if(y&&pickFor(spkLang(y)).s!=="device"){svcStart();return}var run=++spk.run,p=spkParts(),s=p&&p.sents[spk.s];clearTimeout(spk.wait);if(!s){spkPause();return}
 if(!spkSynth){spkPause();spkMsg("This browser can’t read this part.");return}
 // a clip before this one, or the silence that waits for one, stops here
 svcClip=null;if(aud&&!aud.paused){aud.loop=false;aud.pause()}
 var x=spkItems()[spk.i],u=new SpeechSynthesisUtterance(spkSaid(p.text.slice(s[0],s[1]))),lang=spkLang(x),v=spkVoice(lang);if(v){u.voice=v;u.lang=spkSays(v,lang)}else u.lang=lang;u.rate=spkRate;
 spk.said=u;// kept: some browsers drop an utterance nothing refers to, and its end is never heard of
 u.onstart=function(){if(run===spk.run){clearTimeout(spk.wait);spkMsg("")}};
 u.onend=function(){if(run!==spk.run||!spk.on)return;var gap=spkGap(x,spk.s);if(spkMove(1)){if(!gap){spkSay();return}clearTimeout(spk.wait);spk.wait=setTimeout(function(){if(run===spk.run&&spk.on)spkSay()},gap*1000/spkRate)}else{spkPause();spkMsg("The end.")}};
 u.onerror=function(e){if(run!==spk.run||e.error==="canceled"||e.error==="interrupted")return;spkPause();spkMsg(e.error==="not-allowed"?"Press play to start.":spkNone(lang))};
 spkShow();var busy=spkSynth.speaking||spkSynth.pending;if(busy)spkSynth.cancel();
 // straight away when nothing was playing: phones only allow speech inside the tap itself
 if(busy)setTimeout(function(){if(run===spk.run&&spk.on)spkSynth.speak(u)},60);else spkSynth.speak(u);
 spk.wait=setTimeout(function(){if(run===spk.run&&spk.on&&!spkSynth.speaking)spkMsg(spkNone(lang))},6000)}
function spkNone(lang){return "No "+spkLangName(lang.split("-")[0])+" voice answered. Add one in your device’s text-to-speech settings, then restart the browser."}
// a line above the buttons, with something to press if need be
function spkMsg(t,label,act,label2,act2){if(!spk.el)return;var m=spk.el.querySelector(".spk-msg"),ys=m.querySelectorAll("button"),y=ys[0];m.querySelector("span").textContent=t;ys[1].hidden=!label2;ys[1].textContent=label2||"";ys[1].onclick=act2||null;m.hidden=!t;y.hidden=!label;y.textContent=label||"";y.onclick=act||null;spkBar(true)}
// ---- on a phone the player hides while it reads, like the toolbar: scrolling up, a tap or the line at the
// bottom brings it back. It stays while paused, while it has something to say, and something is open. Pages leave room for it until it first hides, and again when paused
var spkHide=spkGet("hide")!=="0",spkBarWait=null,spkFree=false,spkFreeWait=null,spkSmall=matchMedia("(max-width:760px),(pointer:coarse)");
function spkBar(on){if(!spk||!spk.el)return;clearTimeout(spkBarWait);var e=spk.el,busy=!spk.open||!spk.on||!spkHide||!spkSmall.matches||!e.querySelector(".spk-msg").hidden||!e.querySelector(".spk-menu").hidden||barBusy()||Boolean(e.querySelector(":focus-visible"));
 spkFreed(spk.on&&spkHide&&(spkFree||!on&&!busy));var off=!on&&!busy;if(b.classList.contains("play-off")!==off){b.classList.toggle("play-off",off);if(off)spkLine()}if(!off&&spk.on)spkBarWait=setTimeout(function(){spkBar(false)},4000)}
// pages use the player's room while it's hidden; coming up for a moment it lies over the text, so that nothing moves
function spkFreed(on){clearTimeout(spkFreeWait);if(on===spkFree)return;if(on){spkFree=true;if(pgOn)pgRelayout()}else spkFreeWait=setTimeout(function(){if(spk.on)return;spkFree=false;if(pgOn)pgRelayout()},400)}
// how far through the chapter
function spkLine(){if(!b.classList.contains("play-off")||!spk.placed)return;var sp=svcSpan(svcChapterOf(spk.i));if(sp)spk.el.querySelector(".spk-line").style.setProperty("--at",((spk.i-sp[0]+0.5)/(sp[1]-sp[0]+1)).toFixed(3))}
function spkAwake(on){if(on){if(navigator.wakeLock&&!spk.lock)navigator.wakeLock.request("screen").then(function(l){if(!spk.on){l.release();return}spk.lock=l;l.addEventListener("release",function(){if(spk.lock===l)spk.lock=null})},function(){})}else if(spk.lock){spk.lock.release();spk.lock=null}}
d.addEventListener("visibilitychange",function(){if(d.visibilityState==="visible"&&spk.on&&spkBright())spkAwake(true)});
// the screen is kept on for the voices that need it: the device's own stop without it, and
// Pocket (or someone's own voice) falls behind on a phone. How the others do on a locked iPhone isn't known
var spkApple=/iPhone|iPad/.test(navigator.userAgent)||/Mac/.test(navigator.platform)&&navigator.maxTouchPoints>1;
function spkBright(){return !vcPicks().every(function(p){return isPaid(p)||p.s==="free"&&!spkApple&&/^(kitten|piper|espeak):/.test(p.v)})}
function spkPlay(){if(!spk.placed&&!spkFrom()){spkMsg("Nothing to read here.");return}var miss=vcMissing();if(miss){vcAsk(miss,spkPlay);return}
 spk.on=true;spk.follow=true;spkBtn();if(spkBright())spkAwake(true);spkSay()}
// pausing stops the voice, and playing starts the sentence again: a real pause doesn't work on Android
function spkPause(){spk.on=false;spk.run++;clearTimeout(spk.wait);if(spkSynth)spkSynth.cancel();svcHalt();spkAwake(false);spkBtn()}
function spkSkip(dir){if(!spk.placed)return;if(!spkMove(dir))return;spk.follow=true;if(spk.on)spkSay();else spkShow()}
var SPK_PLAY='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z"/></svg>',SPK_STOP='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';
function spkBtn(){if(!spk.el)return;var x=spk.el.querySelector("[data-spk=play]");x.innerHTML=spk.on?SPK_STOP:SPK_PLAY;x.setAttribute("aria-label",spk.on?"Pause":"Play");spkBar(true)}
function spkLangName(l){try{return new Intl.DisplayNames(["en"],{type:"language"}).of(l)||l}catch(e){return l}}
// the original's language, then the translation's
function spkLangs(){var out=[],one=function(sel){var x=spkItems().filter(function(y){return y.matches(sel)})[0],l=x&&spkLang(x).split("-")[0].toLowerCase();if(l&&out.indexOf(l)<0)out.push(l)};one(".src,.solo");if(!plainBook)one(".tgt");return out}
// ---- the menu: what to read, the voice, and files
function spkMenu(on){if(!spk.el)return;var m=spk.el.querySelector(".spk-menu");if(on)spkMenuFill();m.hidden=!on;spk.el.querySelector('[data-spk="menu"]').setAttribute("aria-expanded",on?"true":"false");if(on){var f=m.querySelector("button");if(f)f.focus({preventScroll:true})}spkBar(true)}
function spkMenuFill(){var m=spk.el.querySelector(".spk-menu"),ls=spkReadLangs(),
  three=function(k,name,now,set){return '<div class="spk-h" aria-hidden="true">'+name+'</div><div class="spk-read" role="group" aria-label="'+name+'">'+(set||[["src","Original"],["tgt","Translation"],["both","Both"]]).map(function(r){return '<button type="button" data-'+k+'="'+r[0]+'" aria-pressed="'+(now===r[0])+'">'+r[1]+'</button>'}).join("")+'</div>'};
 m.innerHTML=(plainBook?"":three("read","Read aloud",spkMode))+three("markby","Marking style",spkMark.by,[["bg","Highlight"],["line","Underline"],["no","None"]])+(plainBook?"":(spkMark.by==="no"?"":three("markon","Mark while reading",spkMark.on)+(spkMark.on==="both"||spkMark.on!==spkMode?'<p class="spk-guess">The matching sentence is a best guess.</p>':"")))+
  (ls.length?ls:[""]).map(function(l,k){var p=l&&pickOf(l);return '<button type="button" data-spk="voices" data-l="'+esc(l)+'">'+(ls.length>1?(k?"Translation voice":"Original voice"):"Voice")+' <span>'+esc(p?p.name.replace(/ [·(].*$/,""):"none")+' ›</span></button>'}).join("")+(d.querySelector("main .chapter .fn")?'<button type="button" data-spk="notes" aria-pressed="'+!spkHow.notes+'">Read footnotes <span>'+(spkHow.notes?"Off":"On")+"</span></button>":"")+(spkSmall.matches?'<button type="button" data-spk="hide" aria-pressed="'+spkHide+'">Hide the player while reading <span>'+(spkHide?"On":"Off")+"</span></button>":"")+(dlMenuEl?'<button type="button" data-spk="book">Make an audiobook…</button>':"")}
function spkRead(mode){spkMode=mode;spkPut("read",mode);svcClip=null;svcNext=null;var on=spk.on;if(on)spkPause();spkMsg("");if(spk.placed){var x=spkItems()[spk.i];if(!spkWanted(x)){
  // the same paragraph on the other side
  var p=x.closest(".pair"),o=p&&p.querySelector(mode==="tgt"?":scope>.tgt:not(.none)":":scope>.src"),k=o?spkItems().indexOf(o):-1;if(k>=0){spk.i=k;spk.s=0}else spkNextItem(1)}spkShow()}spkMenuFill();if(on)spkPlay()}
// quiet: open without starting to read
function spkOpen(quiet){if(!spk.el){var e=d.createElement("div");e.id="bt-player";e.setAttribute("role","region");e.setAttribute("aria-label","Read aloud");
  e.innerHTML='<p class="spk-msg" role="status" hidden><span></span><button type="button" hidden></button><button type="button" hidden></button></p><button type="button" class="spk-back" data-spk="here" hidden></button><div class="spk-row"><button data-spk="back" aria-label="Previous sentence" title="Previous sentence"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2.5v14H6zM19 5v14L9.5 12z"/></svg></button><button data-spk="play" title="Play or pause (L)"></button><button data-spk="next" aria-label="Next sentence" title="Next sentence"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 5H18v14h-2.5zM5 5v14l9.5-7z"/></svg></button><button class="spk-where" data-spk="here" title="Go to the sentence being read"></button><select data-spk-rate aria-label="Speed" title="Speed">'+[0.6,0.75,0.9,1,1.15,1.3,1.5,1.75,2].map(function(r){return '<option value="'+r+'">'+r+'×</option>'}).join("")+'</select><button data-spk="menu" aria-label="More" aria-expanded="false" title="More">⋯</button><button data-spk="close" aria-label="Close the player" title="Close">×</button></div><div class="spk-menu" hidden></div><button type="button" class="spk-line" data-spk="show" aria-label="Show the player"><i></i><i></i></button>';
  b.appendChild(e);spk.el=e;var rt=e.querySelector("[data-spk-rate]"),menu=e.querySelector(".spk-menu");rt.value=String(spkRate);if(!rt.value)rt.value="1";
  rt.onchange=function(){spkRate=Number(rt.value)||1;spkPut("rate",String(spkRate));if(svcClip){aud.playbackRate=spkRate}else if(spk.on)spkSay()};
  e.addEventListener("click",function(ev){ev.stopPropagation();var mk=ev.target.closest("[data-markon]");if(mk){spkSetMark("on",mk.getAttribute("data-markon"));spkMenuFill();menu.querySelector("[data-markon][aria-pressed=true]").focus();return}mk=ev.target.closest("[data-markby]");if(mk){spkSetMark("by",mk.getAttribute("data-markby"));spkMenuFill();menu.querySelector("[data-markby][aria-pressed=true]").focus();return}var r=ev.target.closest("[data-read]");if(r){spkMenu(false);spkRead(r.getAttribute("data-read"));return}var x=ev.target.closest("[data-spk]");if(!x)return;var a=x.getAttribute("data-spk");if(a!=="menu")spkMenu(false);
   if(a==="play"){if(spk.on)spkPause();else spkPlay()}else if(a==="back")spkSkip(-1);else if(a==="next")spkSkip(1);else if(a==="here"){spk.follow=true;if(spk.placed)spkShow()}
   else if(a==="show")showBar(true);else if(a==="hide"){spkHide=!spkHide;spkPut("hide",spkHide?"1":"0");spkBar(true)}else if(a==="menu")spkMenu(menu.hidden);else if(a==="voices"){vcOpenPart("settings");if(x.getAttribute("data-l")){vc.at[vc.at.length-1][1]=x.getAttribute("data-l");vcDraw(true)}}else if(a==="notes"){spkSetHow("notes",spkHow.notes?0:1);toast(spkHow.notes?"Footnotes are skipped.":"Footnotes are read.")}else if(a==="book")openAudiobook();else spkClose()});
  e.addEventListener("pointerdown",function(ev){if(!ev.target.closest(".spk-line"))spkBar(true)},true);
  e.addEventListener("keydown",function(ev){if(ev.key==="Escape"&&!menu.hidden){ev.stopPropagation();spkMenu(false);e.querySelector('[data-spk="menu"]').focus()}});
  d.addEventListener("pointerdown",function(ev){if(!menu.hidden&&!ev.target.closest(".spk-menu,[data-spk=menu]"))spkMenu(false)},true)}
 spk.open=true;spk.el.hidden=false;keepPlace(function(){b.classList.add("speaking")});spk.items=null;spk.partsOf=null;spk.placed=false;goRows=null;spkLift();if(lBtn)lBtn.setAttribute("aria-pressed","true");spkMsg("");spkBtn();
 if(quiet!==true){spkPlay();if(spk.placed&&!spk.on)spkShow()}spkWhere();goDraw()}
function spkClose(){spkPause();spkUnmark();spk.open=false;spk.items=null;spk.placed=false;spkMenu(false);spk.el.hidden=true;b.classList.remove("play-off");keepPlace(function(){b.classList.remove("speaking")});spkLift();goDraw();if(lBtn){lBtn.setAttribute("aria-pressed","false");lBtn.focus({preventScroll:true})}}
// in pages, above the page number, and the page made shorter to fit
function spkLift(){if(spk.el)spk.el.style.setProperty("--spk-up",pgOn&&pgStat?pgStat.offsetHeight+"px":"0px");if(pgOn)pgRelayout()}
function spkRoom(){return spk.open&&spk.el?spkFree?6:spk.el.querySelector(".spk-row").offsetHeight+28:0}
// scrolling or turning pages by hand lets go of the place, until it is on the screen again
["wheel","touchmove"].forEach(function(t){d.addEventListener(t,function(e){if(spk.open&&!(e.target.closest&&e.target.closest("#bt-player,[role=dialog]"))){spk.follow=false;spkSettle()}},{passive:true})});
// judged when the page has come to rest: it glides on after the finger is lifted
var spkAwayWait=null;function spkSettle(){if(!spk.open||spk.follow)return;clearTimeout(spkAwayWait);spkAwayWait=setTimeout(spkAway,250)}addEventListener("scroll",spkSettle,{passive:true});
function spkKey(){if(!spk.open)spkOpen();else if(spk.on)spkPause();else spkPlay()}
var lBtn=null;if(hdr&&(spkSynth||window.Audio)){lBtn=d.createElement("button");lBtn.id="bt-listen";lBtn.title="Read aloud (L)";lBtn.setAttribute("aria-label","Read aloud");lBtn.setAttribute("aria-pressed","false");
 lBtn.innerHTML=SPK_HP;
 // a free voice takes some seconds to load: begun when the pointer gets here
 lBtn.addEventListener("pointerenter",function(){var l=spkReadLangs()[0],p=l&&pickOf(l);if(!spk.open&&p&&p.s==="free")freeEngine(p).catch(function(){})},{once:true});
 hdr.insertBefore(lBtn,d.getElementById("define")||d.getElementById("more-btn"));lBtn.onclick=function(e){e.stopPropagation();if(spk.open)spkClose();else spkOpen()};
 // voices arrive late in some browsers: ask early
 if(spkSynth){spkSynth.getVoices();addEventListener("pagehide",function(){spkSynth.cancel()})}}
`;
