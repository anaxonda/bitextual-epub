// Styles and script of the HTML reader (see reader.ts). Kept as constants so
// the script's hash is fixed: the website allows exactly this inline script.

import { LOOKUP_CSS, LOOKUP_SCRIPT } from "./reader-lookup.ts";

export { READER_CSS, READER_SCRIPT };

const READER_CSS = `
:root{--bg:#15171a;--panel:#1c1f23;--text:#e6e2da;--muted:#9a958c;--line:#2c3036;--accent:#d9a55b;--mark:#5c4a1e;--hover:#20242a;--fs:20px}
@media (prefers-color-scheme: light){:root[data-theme=auto]{--bg:#fbfaf7;--panel:#f3f1ec;--text:#22201c;--muted:#6f6a61;--line:#e2ded6;--accent:#9a5d12;--mark:#f6e3a8;--hover:#f2efe8}}
:root[data-theme=light]{--bg:#fbfaf7;--panel:#f3f1ec;--text:#22201c;--muted:#6f6a61;--line:#e2ded6;--accent:#9a5d12;--mark:#f6e3a8;--hover:#f2efe8}
*{box-sizing:border-box}
html{scroll-padding-top:64px}
body{margin:0;background:var(--bg);color:var(--text);font:var(--fs)/1.6 "Iowan Old Style","Palatino Linotype",Palatino,Georgia,"Noto Serif","Liberation Serif","DejaVu Serif",serif;-webkit-font-smoothing:antialiased}
button,input{font:14px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--text)}
#progress{position:fixed;top:0;left:0;right:0;height:3px;z-index:30}
#progress div{height:100%;width:0;background:var(--accent);transition:width .2s}
.bar{position:sticky;top:0;z-index:20;display:flex;align-items:center;gap:8px;padding:10px 16px;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
.bar button{background:transparent;border:1px solid var(--line);border-radius:8px;padding:6px 10px;cursor:pointer}
.bar button:hover{background:var(--hover)}
.bar-title{flex:1;min-width:0;font:600 14px system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--muted)}
#search{width:180px;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:6px 10px}
#search-count{font:12px system-ui,sans-serif;color:var(--muted);min-width:3em}
.seg{display:flex}
.breaks-lines .pb{display:block;height:.55em}
.breaks-none .pb span,.breaks-lines .pb span{display:none}
#breaks.lines,#breaks.slash{color:var(--accent)}
.seg button{border-radius:0;margin-left:-1px}
.seg button:first-child{border-radius:8px 0 0 8px}
.seg button:last-child{border-radius:0 8px 8px 0}
.seg button.on{background:var(--panel);color:var(--accent)}
#toc{position:fixed;top:0;bottom:0;left:0;width:300px;max-width:85vw;z-index:40;background:var(--panel);border-right:1px solid var(--line);overflow:auto;transform:translateX(-100%);transition:transform .2s;padding:16px 0}
body.toc-open #toc{transform:none}
.toc-head{font:600 13px system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);padding:0 20px 8px}
#toc ol{list-style:none;margin:0;padding:0}
#toc a{display:block;padding:6px 20px;color:var(--text);text-decoration:none;font:15px/1.35 system-ui,sans-serif}
#toc li.d1 a{padding-left:36px;font-size:14px;color:var(--muted)}
#toc a:hover{background:var(--hover)}
#toc a.here{color:var(--accent);box-shadow:inset 3px 0 var(--accent)}
main{max-width:1180px;margin:0 auto;padding:24px 24px 80px}
.titlepage{text-align:center;padding:56px 0 40px;border-bottom:1px solid var(--line);margin-bottom:32px}
.made-with{font-size:.8em;color:var(--muted);margin-top:1.4em}.made-with a{color:inherit}
.banner{display:block;text-align:center;padding:10px 16px;background:var(--panel);color:var(--accent);border-bottom:1px solid var(--line);text-decoration:none;font-family:system-ui,sans-serif;font-size:15px}
.banner:hover{text-decoration:underline}
@media print{.banner,.made-with{display:none}}
.titlepage h1{font-size:2.2em;line-height:1.15;margin:0 0 .3em;font-weight:500}
.author{font-size:1.15em;margin:0;color:var(--muted)}
.langs{font:13px system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin-top:1.4em}
.tgt.mt::before,.mt-tag{content:"MT";display:inline-block;font:600 10px system-ui,sans-serif;letter-spacing:.06em;color:var(--accent);border:1px solid var(--line);border-radius:4px;padding:0 4px;margin-right:.5em;vertical-align:.15em;font-style:normal}
.mt-note{display:inline-block;font:13px system-ui,sans-serif;color:var(--accent);border:1px solid var(--line);border-radius:999px;padding:4px 12px}
.chapter{padding-top:8px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:40px;padding:6px 12px;margin:0 -12px;border-radius:8px}
.pair:hover{background:var(--hover)}
.src,.tgt{margin:0 0 .6em}
.tgt{font-style:italic;color:var(--muted)}
.tgt em,.tgt i{font-style:normal}
.pair.heading{margin-top:1.6em}
.pair.heading .src,.pair.heading .tgt{font-weight:600;font-size:1.15em;font-style:normal}
.solo{max-width:48em;margin:.4em auto}
h1.solo,h2.solo,h3.solo{font-weight:500;text-align:center;margin:1.6em auto .8em}
.fn{font-size:.82em;line-height:1.5;color:var(--muted);border-left:2px solid var(--line);padding-left:.9em;margin:.2em auto 1.3em}
aside.fn{display:block;max-width:48em}
.pair.fn .src,.pair.fn .tgt{font-size:inherit}
.src a.fnref,.solo a.fnref,.tgt a.fnref,a.fnref{font:600 .68em system-ui,sans-serif;vertical-align:super;line-height:0;color:var(--accent);text-decoration:none;padding:0 .15em;border:0}
.src a.fnref:hover,.solo a.fnref:hover,a.fnref:hover{text-decoration:underline}
.src a.fnback,.solo a.fnback,a.fnback{color:var(--muted);text-decoration:none;border:0;margin-left:.3em}
#fnpop{position:absolute;z-index:40;width:max-content;max-width:min(34em,calc(100vw - 16px));background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:10px;box-shadow:0 10px 32px rgba(0,0,0,.35);padding:.8em 1em .7em;font-size:.88em;line-height:1.5}
#fnpop .tgt{display:block!important;margin-top:.5em;padding-left:.8em;border-left:2px solid var(--line);font-style:italic;color:var(--muted)}
#fnpop .tgt.none{display:none!important}
#fnpop .go{display:inline-block;margin-top:.5em;font:13px system-ui,sans-serif;color:var(--accent);text-decoration:none;border:0}
@media (max-width:600px){#fnpop{position:fixed;left:8px!important;right:8px;bottom:8px;top:auto!important;width:auto;max-width:none;max-height:45vh;overflow:auto}}
@media print{#fnpop,a.fnback{display:none}}
.img{text-align:center;margin:1.2em 0}
.img img{max-width:100%;max-height:70vh;height:auto;border-radius:4px}
mark{background:var(--mark);color:inherit;border-radius:2px}
mark.cur{outline:2px solid var(--accent)}
body.layout-alt .pair,body.layout-reveal .pair{grid-template-columns:1fr;gap:0;max-width:44em;margin-left:auto;margin-right:auto}
body.layout-alt .tgt{margin-top:-.2em;padding-left:1em;border-left:2px solid var(--line)}
body.layout-reveal .tgt{display:none}
body.layout-reveal .pair{cursor:pointer}
body.layout-reveal .pair.shown .tgt{display:block;padding-left:1em;border-left:2px solid var(--accent)}
.chapter-nav{display:flex;justify-content:space-between;gap:12px;margin:48px 0 24px}
.chapter-nav button{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:10px 16px;cursor:pointer}
footer{text-align:center;font:12px system-ui,sans-serif;color:var(--muted);margin-top:40px}
footer a{color:var(--muted)}
.src a,.solo a,.tgt a{color:var(--accent);text-decoration:none;border-bottom:1px solid color-mix(in srgb,var(--accent) 40%,transparent)}
.src a:hover,.solo a:hover{border-bottom-color:var(--accent)}
:target{animation:flash 1.6s ease-out}@keyframes flash{from{background:var(--mark)}to{background:transparent}}
@media (max-width:1100px){.bar-title{visibility:hidden}}
@media (max-width:760px){
 .pair{grid-template-columns:1fr;gap:0}
 body.layout-side .tgt{padding-left:1em;border-left:2px solid var(--line)}
 html{scroll-padding-top:100px}.bar{flex-wrap:wrap;row-gap:6px;padding:8px 12px}#search{flex:1 1 120px;width:auto}.bar-title{display:none}
 .seg button{padding:6px 7px}.bar button{padding:6px 8px}.seg button[data-layout=side]{display:none}.seg button[data-layout=alt]{border-radius:8px 0 0 8px}
 main{padding:16px 16px 80px}
}
@media print{
 .bar,#toc,#progress,.chapter-nav,footer{display:none}
 body{background:#fff;color:#000;font-size:11pt}
 body.layout-reveal .tgt{display:block}
 .tgt{color:#444}.pair{break-inside:avoid}
}
${LOOKUP_CSS}`;

const READER_SCRIPT = `(function(){
var d=document,b=d.body,root=d.documentElement;
var bookId=root.getAttribute("data-book-id"),key=bookId?"bt:lib:"+bookId:"bt:"+location.pathname.split("/").pop()+":"+d.title;
var pairs=null,store={get:function(k){try{return localStorage.getItem(key+":"+k)}catch(e){return null}},set:function(k,v){try{localStorage.setItem(key+":"+k,v)}catch(e){}}};
function topPair(){if(!pairs)return null;var lo=0,hi=pairs.length-1,best=null;while(lo<=hi){var mid=(lo+hi)>>1;if(pairs[mid].getBoundingClientRect().top<=90){best=pairs[mid];lo=mid+1}else hi=mid-1}return best||pairs[0]||null}
function setLayout(name){var a=topPair(),r,ratio=0;if(a){r=a.getBoundingClientRect();ratio=r.height>0?Math.min(1,Math.max(0,(90-r.top)/r.height)):0}
 b.classList.remove("layout-side","layout-alt","layout-reveal");b.classList.add("layout-"+name);
 if(a){r=a.getBoundingClientRect();var y=scrollY+r.top+ratio*r.height-90;scrollTo(0,y);requestAnimationFrame(function(){var r2=a.getBoundingClientRect();scrollTo(0,scrollY+r2.top+ratio*r2.height-90)})}
 d.querySelectorAll(".seg button").forEach(function(x){x.classList.toggle("on",x.dataset.layout===name)});store.set("layout",name)}
setLayout(store.get("layout")||(innerWidth<760?"alt":"side"));
d.querySelectorAll(".seg button").forEach(function(x){x.onclick=function(){setLayout(x.dataset.layout)}});
var fs=Number(store.get("fs"))||20;function setFs(v){fs=Math.max(14,Math.min(30,v));root.style.setProperty("--fs",fs+"px");store.set("fs",fs)}setFs(fs);
d.getElementById("font-down").onclick=function(){setFs(fs-1)};d.getElementById("font-up").onclick=function(){setFs(fs+1)};
var themes=["auto","dark","light"],theme=store.get("theme")||"auto";function setTheme(t){theme=t;root.dataset.theme=t;store.set("theme",t);d.getElementById("theme").title="Theme: "+t}setTheme(theme);
d.getElementById("theme").onclick=function(){setTheme(themes[(themes.indexOf(theme)+1)%3])};
var breakModes=["lines","slash","none"],breakNames={lines:"new lines",slash:"shown as /",none:"hidden"},breaks=store.get("breaks");if(breakModes.indexOf(breaks)<0)breaks="lines";
function setBreaks(m){breakModes.forEach(function(x){b.classList.toggle("breaks-"+x,x===m)});breaks=m;var e=d.getElementById("breaks");e.className=m;e.textContent=m==="slash"?"¶/":"¶";e.title="Paragraph breaks in translations: "+breakNames[m]+" (P)";store.set("breaks",m)}
setBreaks(breaks);
d.getElementById("breaks").onclick=function(){var a=topPair(),r=a&&a.getBoundingClientRect(),top=r?r.top:0;setBreaks(breakModes[(breakModes.indexOf(breaks)+1)%3]);if(a){scrollBy(0,a.getBoundingClientRect().top-top)}};
function toggleToc(force){b.classList.toggle("toc-open",force)}
d.getElementById("toc-toggle").onclick=function(e){e.stopPropagation();toggleToc()};
d.getElementById("toc").addEventListener("click",function(e){if(e.target.tagName==="A")toggleToc(false)});
d.querySelector("main").addEventListener("click",function(e){toggleToc(false);
 if(b.classList.contains("layout-reveal")){var p=e.target.closest(".pair");if(p&&!e.target.closest("a"))p.classList.toggle("shown")}});
var chapters=[].slice.call(d.querySelectorAll(".chapter")),links=[].slice.call(d.querySelectorAll("#toc a"));
function currentChapter(){var y=scrollY+90,c=0;for(var i=0;i<chapters.length;i++){if(chapters[i].offsetTop<=y)c=i}return c}
function go(i){if(chapters[i])chapters[i].scrollIntoView()}
d.getElementById("prev-ch").onclick=function(){go(currentChapter()-1)};d.getElementById("next-ch").onclick=function(){go(currentChapter()+1)};
var bar=d.querySelector("#progress div"),ticking=false;pairs=[].slice.call(d.querySelectorAll(".pair"));
function onScroll(){ticking=false;var h=root.scrollHeight-innerHeight;bar.style.width=(h>0?100*scrollY/h:0)+"%";
 var c=currentChapter();links.forEach(function(a,i){a.classList.toggle("here",i===c)});
 var y=scrollY+90,lo=0,hi=pairs.length-1,best=null;while(lo<=hi){var mid=(lo+hi)>>1;if(pairs[mid].offsetTop<=y){best=pairs[mid];lo=mid+1}else hi=mid-1}
 if(best)store.set("pos",best.id);
 if(bookId)store.set("where",JSON.stringify({chapter:links[c]?links[c].textContent:"",percent:h>0?Math.round(100*scrollY/h):0}))}
addEventListener("scroll",function(){if(!ticking){ticking=true;requestAnimationFrame(onScroll)}},{passive:true});
var saved=store.get("pos");if(saved&&!location.hash){var el=d.getElementById(saved);if(el)setTimeout(function(){el.scrollIntoView()},0)}
var input=d.getElementById("search"),count=d.getElementById("search-count"),marks=[],cur=-1,timer;
function clearMarks(){marks.forEach(function(m){var t=d.createTextNode(m.textContent);m.parentNode.replaceChild(t,m);t.parentNode.normalize()});marks=[];cur=-1;count.textContent=""}
function search(q){clearMarks();if(q.length<2)return;var needle=q.toLowerCase();
 d.querySelectorAll(".src,.tgt,.solo").forEach(function(box){var w=d.createTreeWalker(box,NodeFilter.SHOW_TEXT),nodes=[],n;while(n=w.nextNode())nodes.push(n);
  nodes.forEach(function(node){var text=node.nodeValue,low=text.toLowerCase(),i=low.indexOf(needle);if(i<0)return;var frag=d.createDocumentFragment(),last=0;
   while(i>=0){frag.appendChild(d.createTextNode(text.slice(last,i)));var m=d.createElement("mark");m.textContent=text.slice(i,i+q.length);frag.appendChild(m);marks.push(m);last=i+q.length;i=low.indexOf(needle,last)}
   frag.appendChild(d.createTextNode(text.slice(last)));node.parentNode.replaceChild(frag,node)})});
 count.textContent=marks.length?"0/"+marks.length:"none";if(marks.length)step(1)}
function step(dir){if(!marks.length)return;if(marks[cur])marks[cur].classList.remove("cur");cur=(cur+dir+marks.length)%marks.length;var m=marks[cur];m.classList.add("cur");
 var p=m.closest(".pair");if(p&&b.classList.contains("layout-reveal"))p.classList.add("shown");m.scrollIntoView({block:"center"});count.textContent=(cur+1)+"/"+marks.length}
input.addEventListener("input",function(){clearTimeout(timer);timer=setTimeout(function(){search(input.value.trim())},250)});
input.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();step(e.shiftKey?-1:1)}if(e.key==="Escape"){input.value="";clearMarks();input.blur()}});
d.addEventListener("keydown",function(e){if(e.target===input||e.ctrlKey||e.metaKey||e.altKey)return;
 if(e.key==="ArrowRight"){go(currentChapter()+1)}else if(e.key==="ArrowLeft"){go(currentChapter()-1)}
 else if(e.key==="t"||e.key==="T"){toggleToc()}else if(e.key==="r"||e.key==="R"){setLayout(b.classList.contains("layout-reveal")?"side":"reveal")}else if(e.key==="p"||e.key==="P"){d.getElementById("breaks").click()}
 else if(e.key==="/"){e.preventDefault();input.focus()}else if(e.key==="Escape"){toggleToc(false)}});
var pop=null;function closePop(){if(pop){pop.remove();pop=null}}
function openPop(a){closePop();var t=d.getElementById(a.getAttribute("href").slice(1));if(!t)return;
 pop=d.createElement("div");pop.id="fnpop";pop.setAttribute("role","dialog");pop.setAttribute("aria-label","Note");pop.setAttribute("data-for",a.id);
 var c=t.cloneNode(true);c.removeAttribute("id");c.removeAttribute("class");c.querySelectorAll("[id]").forEach(function(x){x.removeAttribute("id")});c.querySelectorAll(".fnback").forEach(function(x){x.remove()});
 pop.appendChild(c);var go=d.createElement("a");go.className="go";go.href="#"+t.id;go.textContent="Go to the note";go.onclick=closePop;pop.appendChild(go);b.appendChild(pop);
 var r=a.getBoundingClientRect(),w=pop.offsetWidth;pop.style.left=Math.max(scrollX+8,Math.min(r.left+scrollX-24,scrollX+innerWidth-w-8))+"px";
 var below=r.bottom+scrollY+6,h=pop.offsetHeight;pop.style.top=(r.bottom+h+12>innerHeight&&r.top>h+70?r.top+scrollY-h-6:below)+"px";go.focus({preventScroll:true})}
d.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a.fnref");
 if(a){e.preventDefault();e.stopPropagation();if(pop&&pop.getAttribute("data-for")===a.id){closePop()}else{openPop(a)}return}
 if(pop&&!e.target.closest("#fnpop"))closePop()},true);
d.addEventListener("keydown",function(e){if(e.key==="Escape"&&pop){closePop();e.stopPropagation()}},true);
onScroll();
})();
${LOOKUP_SCRIPT}`;
