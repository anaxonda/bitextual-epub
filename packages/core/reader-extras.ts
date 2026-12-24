// More of the web reader's script and style (see reader-assets.ts, whose
// main script this runs inside, sharing its variables):
// - downloads: the menu asks the page showing the reader, or, opened on its
//   own (a saved .html file, offline too), makes the EPUB here from the
//   page's own paragraphs: either bilingual layout, the original alone or
//   the translation alone, all chapters or the ones ticked;
// - the toolbar hiding while reading, full screen, safe areas;
// - highlights and notes, and the words looked up, kept per book, listed,
//   exported (Markdown, CSV);
// - tap to reveal: all of a chapter at once, remembered;
// - the keyboard shortcuts (?).
//
// Plain JavaScript in a string, inlined into the reader. String.raw keeps
// regex escapes; the code avoids backticks and "${".

export { EXTRAS_CSS, EXTRAS_SCRIPT };

const EXTRAS_CSS = String.raw`
.bar{transition:transform .2s ease;padding-top:max(10px,env(safe-area-inset-top));padding-left:max(16px,env(safe-area-inset-left));padding-right:max(16px,env(safe-area-inset-right))}
body.bar-off .bar{transform:translateY(-115%)}
@media (max-width:760px){.bar{padding-top:max(8px,env(safe-area-inset-top));padding-left:max(12px,env(safe-area-inset-left));padding-right:max(12px,env(safe-area-inset-right))}}
main{padding-left:max(24px,env(safe-area-inset-left));padding-right:max(24px,env(safe-area-inset-right))}
@media (max-width:760px){main{padding-left:max(16px,env(safe-area-inset-left));padding-right:max(16px,env(safe-area-inset-right))}}
#progress{height:3px}
@media screen{html:not([data-autohide="0"]) body.paged .bar{position:fixed;left:0;right:0;top:0}html:not([data-autohide="0"]) body.paged main{padding-top:calc(20px + env(safe-area-inset-top))}}
#more-btn{font-weight:700}
#bt-chap,#bt-notes,#bt-keys,#hlpop{position:fixed;z-index:50;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:12px;box-shadow:0 10px 40px rgba(0,0,0,.45);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
#bt-chap,#bt-notes,#bt-keys{left:50%;top:max(4vh,env(safe-area-inset-top));transform:translateX(-50%);width:min(40em,calc(100vw - 16px));max-height:calc(92vh - env(safe-area-inset-top));display:flex;flex-direction:column;padding:14px 16px}
#bt-chap[hidden],#bt-notes[hidden],#bt-keys[hidden],#hlpop[hidden]{display:none}
.dlg-head{display:flex;align-items:center;gap:8px;margin-bottom:8px}.dlg-head h2{flex:1;margin:0;font-size:16px}
.dlg-x{background:none;border:0;color:var(--muted);font-size:20px;cursor:pointer;padding:2px 8px;border-radius:6px}.dlg-x:hover{background:var(--hover)}
.dlg-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:6px 0}
.dlg-row button,.dlg-row select,#hlpop button{background:transparent;border:1px solid var(--line);border-radius:8px;padding:6px 10px;cursor:pointer;color:var(--text);font:inherit}
.dlg-row button.primary{background:var(--accent);border-color:var(--accent);color:var(--bg)}
.dlg-row select{background:var(--bg)}
.dlg-row input[type=search]{flex:1;min-width:8em;background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px 10px;font:inherit}
.dlg-list{overflow:auto;flex:1;margin:4px 0;padding:0;list-style:none;border-top:1px solid var(--line)}
#bt-chap li{display:flex;gap:8px;align-items:center;padding:6px 4px;border-bottom:1px solid var(--line);cursor:pointer;user-select:none;-webkit-user-select:none}
#bt-chap li:focus{outline:2px solid var(--accent);outline-offset:-2px}
#bt-chap .box{flex:none;width:1.1em;height:1.1em;border:1.5px solid var(--muted);border-radius:4px}
#bt-chap li[aria-checked=true] .box{background:var(--accent);border-color:var(--accent)}
#bt-chap .ct{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#bt-chap .cm{color:var(--muted);font-size:12px}
.dlg-note{color:var(--muted);font-size:12px;margin:4px 0}
.tabs{display:flex;gap:4px;border-bottom:1px solid var(--line);margin-bottom:6px}.tabs button{background:none;border:0;border-bottom:2px solid transparent;padding:6px 10px;cursor:pointer;color:var(--muted);font:inherit}
.tabs button[aria-selected=true]{color:var(--accent);border-bottom-color:var(--accent)}
#bt-notes li{padding:8px 4px;border-bottom:1px solid var(--line);display:flex;gap:8px;align-items:flex-start}
#bt-notes li .it{flex:1;min-width:0;cursor:pointer}#bt-notes li .it:hover .q{text-decoration:underline}
#bt-notes .q{font-family:var(--font);font-size:15px}#bt-notes .w{font-weight:600;font-family:var(--font);font-size:16px}
#bt-notes .d{margin-top:2px}#bt-notes .m{color:var(--muted);font-size:12px;margin-top:2px}#bt-notes .n{margin-top:3px;padding-left:8px;border-left:2px solid var(--accent)}
#bt-notes li button{flex:none;background:none;border:0;color:var(--muted);font-size:16px;cursor:pointer;border-radius:6px;padding:0 6px}#bt-notes li button:hover{background:var(--hover);color:var(--text)}
.empty{color:var(--muted);padding:12px 4px}
#bt-keys table{border-collapse:collapse;width:100%}#bt-keys td{padding:4px 6px;border-bottom:1px solid var(--line);vertical-align:top}#bt-keys kbd{font:12px ui-monospace,monospace;border:1px solid var(--line);border-bottom-width:2px;border-radius:4px;padding:1px 5px;background:var(--bg);white-space:nowrap}
#bt-keys .dlg-list{border-top:0}
mark.hl{background:color-mix(in srgb,#f2c94c 45%,transparent);color:inherit;border-radius:2px;cursor:pointer}
:root[data-theme=dark] mark.hl,:root[data-theme=auto] mark.hl{background:color-mix(in srgb,#c9a227 45%,transparent)}
@media (prefers-color-scheme:light){:root[data-theme=auto] mark.hl{background:color-mix(in srgb,#f2c94c 55%,transparent)}}
:root[data-theme=light] mark.hl,:root[data-theme=sepia] mark.hl{background:color-mix(in srgb,#f2c94c 55%,transparent)}
mark.hl.has-note{border-bottom:2px dotted var(--accent)}
.hlrow{display:flex;gap:6px;margin:0 0 .5em;flex-wrap:wrap}.hlrow button{background:transparent;border:1px solid var(--line);border-radius:8px;padding:4px 9px;cursor:pointer;color:var(--text);font:13px system-ui,sans-serif}
.hlrow button:hover,#hlpop button:hover,.dlg-row button:hover{background:var(--hover)}
.hlrow textarea,#hlpop textarea{width:100%;min-height:4.5em;box-sizing:border-box;background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px 8px;font:14px/1.4 system-ui,sans-serif}
#hlpop{width:min(24em,calc(100vw - 16px));padding:10px 12px}#hlpop .q{font:italic 15px/1.45 var(--font);margin-bottom:6px;max-height:8em;overflow:auto}#hlpop .row{display:flex;gap:6px;margin-top:6px;flex-wrap:wrap}
body:not(.layout-reveal) .reveal-row{display:none}
#moreset .item{display:block;width:100%;text-align:left;background:none;border:0;border-radius:8px;padding:8px 6px;color:var(--text);cursor:pointer;font:inherit}#moreset .item:hover{background:var(--hover)}
#toc .toc-more{border-top:1px solid var(--line);margin-top:10px;padding-top:8px}#toc .toc-more button{display:block;width:100%;text-align:left;background:none;border:0;padding:6px 20px;color:var(--text);cursor:pointer;font:15px/1.35 system-ui,sans-serif}#toc .toc-more button:hover{background:var(--hover)}
#bt-toast{position:fixed;left:50%;bottom:calc(24px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:60;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:999px;padding:8px 16px;font:14px system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.35);max-width:calc(100vw - 32px)}
@media print{.chapter.noprint{display:none!important}#bt-chap,#bt-notes,#bt-keys,#hlpop,#bt-toast,#bt-fs{display:none}mark.hl{background:none;text-decoration:underline}}
`;

const EXTRAS_SCRIPT = String.raw`
// ==== the toolbar: hidden while reading, back on scrolling up, a tap in the middle, the pointer at the top
var morePanel=null,hdr=d.querySelector(".bar"),autoHide=root.getAttribute("data-autohide")!=="0"&&store.get("autohide")!=="0";
function barBusy(){var a=d.activeElement;return b.classList.contains("toc-open")||pops.some(function(p){return !p.hidden})||(dlMenuEl&&!dlMenuEl.hidden)||Boolean(d.querySelector("#bt-chap:not([hidden]),#bt-notes:not([hidden]),#bt-keys:not([hidden]),#bt-voice:not([hidden]),#bt-audio:not([hidden])"))||Boolean(a&&a!==b&&a.closest&&a.closest(".bar")&&a.matches(":focus-visible"))}
function showBar(on,voice){if(!voice)spkBar(on);if(!autoHide||!hdr)on=true;if(!on&&barBusy())return;b.classList.toggle("bar-off",!on)}
function barAfterTurn(){showBar(false)}
var lastY=scrollY,upBy=0,downBy=0;
addEventListener("scroll",function(){if(pgOn)return;var y=scrollY,dy=y-lastY;lastY=y;
 // the voice scrolls too: that brings nothing back
 if(dy<0&&spk.on&&spk.follow&&y>=40){upBy=downBy=0;return}if(y<40){showBar(true);upBy=downBy=0;return}
 if(dy>0){downBy+=dy;upBy=0;if(downBy>30)showBar(false,spk.on&&spk.follow)}else if(dy<0){upBy-=dy;downBy=0;if(upBy>50)showBar(true)}},{passive:true});
function tapToggles(e){if(!autoHide||e.defaultPrevented||e.button)return false;var t=e.target;if(!t.closest||!(t===b||t.closest("main"))||t.closest("a,button,input,select,textarea,label,mark.hl,video,audio,.chapter-nav"))return false;
 var s=getSelection();if(s&&!s.isCollapsed&&String(s).trim())return false;if(rvTaps()&&t.closest(".pair"))return false;
 if(b.classList.contains("define-on")&&!matchMedia("(hover:hover) and (pointer:fine)").matches)return false;var w=innerWidth;return e.clientX>w/3&&e.clientX<2*w/3}
d.addEventListener("click",function(e){if(pgNoTurn&&pgOn)return;if(tapToggles(e))showBar(b.classList.contains("bar-off")||b.classList.contains("play-off"))});
d.addEventListener("mousemove",function(e){if(e.clientY<12&&b.classList.contains("bar-off"))showBar(true)},{passive:true});
if(hdr)hdr.addEventListener("focusin",function(){showBar(true)});
// ==== full screen, where the browser allows it (not on iPhones)
var fsBtn=null,fsOK=root.getAttribute("data-fullscreen")!=="0"&&Boolean(d.fullscreenEnabled||d.webkitFullscreenEnabled);
function fsNow(){return d.fullscreenElement||d.webkitFullscreenElement}
function fsToggle(){if(!fsOK)return;try{if(fsNow()){(d.exitFullscreen||d.webkitExitFullscreen).call(d)}else{var rq=root.requestFullscreen||root.webkitRequestFullscreen,p=rq.call(root,{navigationUI:"hide"});if(p&&p.catch)p.catch(function(){})}}catch(x){}}
if(fsOK&&hdr){fsBtn=d.createElement("button");fsBtn.id="bt-fs";fsBtn.className="item";fsBtn.textContent="⛶ Full screen (F)";fsBtn.setAttribute("aria-pressed","false");fsBtn.onclick=function(e){e.stopPropagation();if(morePanel)morePanel.show(false);fsToggle()};
 var fsChange=function(){var on=Boolean(fsNow());fsBtn.setAttribute("aria-pressed",on?"true":"false");fsBtn.textContent=on?"⛶ Leave full screen (F)":"⛶ Full screen (F)";if(on)setTimeout(function(){showBar(false)},600)};d.addEventListener("fullscreenchange",fsChange);d.addEventListener("webkitfullscreenchange",fsChange)}
// ==== small helpers: a message at the bottom, a file saved, a dialog
var toastEl=null,toastTimer=null;
function toast(text){if(!toastEl){toastEl=d.createElement("div");toastEl.id="bt-toast";toastEl.setAttribute("role","status");b.appendChild(toastEl)}toastEl.textContent=text;toastEl.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(function(){toastEl.hidden=true},3500)}
function saveBlob(blob,name){var u=URL.createObjectURL(blob),a=d.createElement("a");a.href=u;a.download=name;a.rel="noopener";b.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(u)},30000)}
function fileBase(){return (d.title||"book").normalize("NFKD").replace(/[\u0300-\u036f]/g,"").replace(/[^\w\s-]/g,"").trim().replace(/\s+/g,"-").slice(0,80)||"book"}
function esc(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}
var lastFocus=null;
function dialog(id,title){var x=d.getElementById(id);if(x)return x;x=d.createElement("div");x.id=id;x.hidden=true;x.setAttribute("role","dialog");x.setAttribute("aria-modal","true");x.setAttribute("aria-label",title);
 x.innerHTML='<div class="dlg-head"><h2></h2><button class="dlg-x" aria-label="Close" title="Close (Esc)">×</button></div>';x.querySelector("h2").textContent=title;x.querySelector(".dlg-x").onclick=function(){closeDialog(x)};b.appendChild(x);return x}
function openDialog(x){if(x.hidden){lastFocus=d.activeElement;x.hidden=false;showBar(true);var f=x.querySelector("input,button:not(.dlg-x),li[tabindex],.dlg-x");if(f)f.focus({preventScroll:true})}}
function closeDialog(x){if(!x||x.hidden)return;x.hidden=true;if(lastFocus&&lastFocus.focus&&d.contains(lastFocus))lastFocus.focus({preventScroll:true});lastFocus=null;var on=d.activeElement;if(on&&x.contains(on))on.blur()}
d.addEventListener("keydown",function(e){if(e.key!=="Escape")return;var open=d.querySelector("#bt-chap:not([hidden]),#bt-notes:not([hidden]),#bt-keys:not([hidden]),#bt-audio:not([hidden]),#bt-voice:not([hidden]),#hlpop:not([hidden])");if(open){if(open.id==="bt-voice")vcClose();else closeDialog(open);e.stopPropagation();e.preventDefault()}},true);
d.addEventListener("pointerdown",function(e){var open=d.querySelector("#bt-chap:not([hidden]),#bt-notes:not([hidden]),#bt-keys:not([hidden]),#bt-audio:not([hidden]),#bt-voice:not([hidden]),#hlpop:not([hidden])");if(open&&!e.target.closest("#bt-chap,#bt-notes,#bt-keys,#bt-audio,#bt-voice,#hlpop,#bt-dl-menu,#bt-player,.bt-pop,#lkset,#toc,#bt-go,#bt-toast")){if(open.id==="bt-voice")vcClose();else closeDialog(open)}},true);
function sectionTitle(el){var s=el&&el.closest&&el.closest(".chapter");return s?(s.getAttribute("data-title")||""):""}
function jumpTo(id){var t=d.getElementById(id);if(!t)return;var p=t.closest(".pair");if(p&&b.classList.contains("layout-reveal")&&!p.classList.contains("shown")){rvShow(p,true);pgDirty(p)}toggleToc(false);reveal(t,{block:"center"});flash(t)}

// ==== downloads
var dlWrap=d.getElementById("bt-download"),dlMenuEl=null,pristine=null;
var DL_LABELS={footnote:"EPUB, translations as popup notes",inline:"EPUB, translation under each paragraph",plain:"EPUB, original only",translation:"EPUB, translation only","reader-html":"Web page (.html)",pdf:"PDF (print)",original:"Original file"};
var plainBook=root.hasAttribute("data-plain")||!root.getAttribute("data-target-code");
var EPUB_FORMATS=plainBook?["plain"]:["footnote","inline","plain","translation"];
function dlLabel(f){return plainBook&&f==="plain"?"EPUB":DL_LABELS[f]}
// a heading per file type (EPUB, PDF, Other) once a type comes in several styles; the type stays in each button's name
function dlGroup(menu){var all=[].slice.call(menu.querySelectorAll("button[data-format]"));if(all.length<4||menu.querySelector(".dl-group"))return;
 var last="";all.forEach(function(b){var m=/^(EPUB|PDF), (.+)$/.exec(b.textContent),type=m?m[1]:"Other";
  if(type!==last){var h=d.createElement("div");h.className="dl-group";h.setAttribute("role","presentation");h.textContent=type;b.before(h);last=type}
  if(m){b.textContent="";var t=d.createElement("span"),s=d.createElement("span");t.className="dl-type";t.textContent=m[1]+", ";s.className="dl-style";s.textContent=m[2];b.append(t,s)}})}
function dlSetup(){var formats,chap=false;
 if(inFrame){if(!dlWrap)return;chap=dlWrap.hasAttribute("data-chapters")}
 else{// on its own: the reader makes the files itself
  var had=dlWrap?[].map.call(dlWrap.querySelectorAll("[data-format]"),function(x){return x.getAttribute("data-format")}):[];
  formats=EPUB_FORMATS.concat(had.indexOf("reader-html")>=0?["reader-html"]:[],["pdf"]);chap=chapters.length>1;
  if(had.indexOf("reader-html")>=0)pristine=PRISTINE;
  if(!dlWrap&&hdr){dlWrap=d.createElement("div");dlWrap.id="bt-download";hdr.insertBefore(dlWrap,d.getElementById("more-btn"))}
  dlWrap.innerHTML='<button id="bt-dl-toggle" title="Download" aria-label="Download" aria-haspopup="menu" aria-expanded="false"><span class="dl-icon" aria-hidden="true">⤓</span><span class="dl-label">Download</span> ▾</button><div id="bt-dl-menu" role="menu" hidden>'+formats.map(function(f){return '<button role="menuitem" data-format="'+f+'">'+esc(dlLabel(f))+'</button>'}).join("")+'</div>'}
 var dlBtn=d.getElementById("bt-dl-toggle");dlMenuEl=d.getElementById("bt-dl-menu");if(!dlBtn||!dlMenuEl)return;
 if(chap&&!dlMenuEl.querySelector("[data-chapters]")){var cb=d.createElement("button");cb.setAttribute("role","menuitem");cb.setAttribute("data-chapters","");cb.textContent="Only some chapters…";dlMenuEl.appendChild(cb)}
 dlGroup(dlMenuEl);
 var dlShow=function(on){dlMenuEl.hidden=!on;dlBtn.setAttribute("aria-expanded",on?"true":"false");if(on){showBar(true);var f=dlMenuEl.querySelector("button");if(f)f.focus({preventScroll:true})}};
 dlBtn.onclick=function(e){e.stopPropagation();dlShow(dlMenuEl.hidden)};
 dlMenuEl.addEventListener("click",function(e){var x=e.target.closest("button");if(!x)return;e.stopPropagation();dlShow(false);if(x.hasAttribute("data-chapters"))openChapters();else dlRequest(x.getAttribute("data-format"),null)});
 dlMenuEl.addEventListener("keydown",function(e){var items=[].slice.call(dlMenuEl.querySelectorAll("button")),i=items.indexOf(d.activeElement);if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();var n=items[(i+(e.key==="ArrowDown"?1:-1)+items.length)%items.length];if(n)n.focus()}});
 d.addEventListener("click",function(e){if(!dlMenuEl.hidden&&!e.target.closest("#bt-download"))dlShow(false)});
 d.addEventListener("keydown",function(e){if(e.key==="Escape"&&!dlMenuEl.hidden){dlShow(false);dlBtn.focus();e.stopPropagation()}},true)}
var EPUB_SUFFIX={footnote:"",inline:".inline",plain:".original",translation:".translation"};
function dlRequest(format,chosen){var msg={type:"download",format:format,paragraphBreaks:breaks==="auto"?"lines":breaks};if(chosen)msg.chapters=chosen;
 if(inFrame){parent.postMessage(msg,"*");return}
 if(format==="pdf"){toggleToc(false);chapters.forEach(function(c,i){c.classList.toggle("noprint",Boolean(chosen)&&chosen.indexOf(i+1)<0)});
  addEventListener("afterprint",function(){chapters.forEach(function(c){c.classList.remove("noprint")})},{once:true});setTimeout(function(){print()},50);return}
 if(format==="reader-html"){if(pristine)saveBlob(new Blob([pristine],{type:"text/html"}),fileBase()+".html");return}
 toast("Making the EPUB…");
 makeEpub(format,chosen,breaks==="auto"?"lines":breaks).then(function(bytes){saveBlob(new Blob([bytes],{type:"application/epub+zip"}),fileBase()+(plainBook&&format==="plain"?"":EPUB_SUFFIX[format]||"")+".epub");toast("EPUB saved.")})
 .catch(function(err){toast("Couldn’t make the EPUB: "+(err&&err.message||err))})}
// the chapters to download: a list to tick (Shift-click for a range)
var chapAnchor=null;
function openChapters(){var x=dialog("bt-chap","Download some chapters");
 if(!x.querySelector(".dlg-list")){var formats=inFrame?[].map.call(dlMenuEl.querySelectorAll("[data-format]"),function(y){return y.getAttribute("data-format")}).filter(function(f){return f!=="original"}):EPUB_FORMATS.concat(["pdf"]);
  // named as in the menu, which knows every style of PDF
  var named=function(f){var y=dlMenuEl&&dlMenuEl.querySelector('[data-format="'+f+'"]');return y&&y.textContent.trim()||dlLabel(f)};
  x.insertAdjacentHTML("beforeend",'<div class="dlg-row"><button data-all="1">All</button><button data-all="0">None</button><span class="dlg-note" aria-live="polite"></span></div><ul class="dlg-list" role="group" aria-label="Chapters"></ul><p class="dlg-note">Click to tick a chapter; Shift-click ticks or clears a range.</p><div class="dlg-row"><select aria-label="Format">'+formats.map(function(f){return '<option value="'+f+'">'+esc(named(f))+'</option>'}).join("")+'</select><button class="primary" data-go>Download</button></div>');
  var list=x.querySelector(".dlg-list");
  chapters.forEach(function(c,i){var li=d.createElement("li");li.setAttribute("role","checkbox");li.tabIndex=0;li.setAttribute("aria-checked","false");li.setAttribute("data-n",String(i+1));
   li.innerHTML='<span class="box" aria-hidden="true"></span><span class="ct"></span><span class="cm"></span>';li.querySelector(".ct").textContent=c.getAttribute("data-title")||("Part "+(i+1));li.querySelector(".cm").textContent=c.querySelectorAll(".pair,.solo").length+" ¶";list.appendChild(li)});
  var count=function(){var n=list.querySelectorAll("li[aria-checked=true]").length;x.querySelector(".dlg-note").textContent=n+" of "+chapters.length+" chosen";x.querySelector("[data-go]").disabled=n===0};
  var tick=function(li,shift){var n=Number(li.getAttribute("data-n"));if(shift&&chapAnchor){var on=list.querySelector('li[data-n="'+chapAnchor+'"]').getAttribute("aria-checked")==="true";var lo=Math.min(n,chapAnchor),hi=Math.max(n,chapAnchor);
    [].forEach.call(list.children,function(y){var k=Number(y.getAttribute("data-n"));if(k>=lo&&k<=hi)y.setAttribute("aria-checked",on?"true":"false")})}else{li.setAttribute("aria-checked",li.getAttribute("aria-checked")==="true"?"false":"true");chapAnchor=n}count()};
  list.addEventListener("click",function(e){var li=e.target.closest("li[data-n]");if(li)tick(li,e.shiftKey)});
  list.addEventListener("keydown",function(e){var li=e.target.closest("li[data-n]");if(!li)return;if(e.key===" "||e.key==="Enter"){e.preventDefault();tick(li,e.shiftKey)}else if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();var nx=e.key==="ArrowDown"?li.nextElementSibling:li.previousElementSibling;if(nx){nx.focus();if(e.shiftKey)tick(nx,true)}}});
  x.addEventListener("click",function(e){var y=e.target.closest("button");if(!y)return;if(y.hasAttribute("data-all")){[].forEach.call(list.children,function(li){li.setAttribute("aria-checked",y.getAttribute("data-all")==="1"?"true":"false")});count()}
   else if(y.hasAttribute("data-go")){var chosen=[].filter.call(list.children,function(li){return li.getAttribute("aria-checked")==="true"}).map(function(li){return Number(li.getAttribute("data-n"))});if(!chosen.length)return;closeDialog(x);dlRequest(x.querySelector("select").value,chosen)}});
  var here=list.querySelector('li[data-n="'+(currentChapter()+1)+'"]');if(here){here.setAttribute("aria-checked","true");chapAnchor=currentChapter()+1}count()}
 openDialog(x)}

// ==== the EPUB, made from the page: a small zip writer (deflated where the browser can), and the book's files
var CRC=null;
function crc32(u){if(!CRC){CRC=new Uint32Array(256);for(var n=0;n<256;n++){var c=n;for(var k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;CRC[n]=c>>>0}}var x=-1;for(var i=0;i<u.length;i++)x=CRC[(x^u[i])&255]^(x>>>8);return (x^-1)>>>0}
function deflate(u){try{if(typeof CompressionStream==="undefined")return Promise.resolve(null);return new Response(new Blob([u]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer().then(function(a){return new Uint8Array(a)},function(){return null})}catch(e){return Promise.resolve(null)}}
function zipFiles(files){var enc=new TextEncoder();return Promise.all(files.map(function(f){return f.store?Promise.resolve(null):deflate(f.data)})).then(function(packed){var parts=[],central=[],off=0;
 files.forEach(function(f,i){var name=enc.encode(f.name),crc=crc32(f.data),p=packed[i],z=p&&p.length<f.data.length,body=z?p:f.data,h=new DataView(new ArrayBuffer(30)),e=new DataView(new ArrayBuffer(46));
  h.setUint32(0,0x04034b50,true);h.setUint16(4,20,true);h.setUint16(6,0x0800,true);h.setUint16(8,z?8:0,true);h.setUint16(12,0x21,true);h.setUint32(14,crc,true);h.setUint32(18,body.length,true);h.setUint32(22,f.data.length,true);h.setUint16(26,name.length,true);
  e.setUint32(0,0x02014b50,true);e.setUint16(4,20,true);e.setUint16(6,20,true);e.setUint16(8,0x0800,true);e.setUint16(10,z?8:0,true);e.setUint16(14,0x21,true);e.setUint32(16,crc,true);e.setUint32(20,body.length,true);e.setUint32(24,f.data.length,true);e.setUint16(28,name.length,true);e.setUint32(42,off,true);
  parts.push(new Uint8Array(h.buffer),name,body);central.push(new Uint8Array(e.buffer),name);off+=30+name.length+body.length});
 var size=0;central.forEach(function(c){size+=c.length});var end=new DataView(new ArrayBuffer(22));end.setUint32(0,0x06054b50,true);end.setUint16(8,files.length,true);end.setUint16(10,files.length,true);end.setUint32(12,size,true);end.setUint32(16,off,true);
 var all=parts.concat(central,[new Uint8Array(end.buffer)]),n=0;all.forEach(function(a){n+=a.length});var out=new Uint8Array(n),o=0;all.forEach(function(a){out.set(a,o);o+=a.length});return out})}
var KEEP_ATTR={lang:1,dir:1,title:1,alt:1,src:1,href:1,colspan:1,rowspan:1,start:1,type:1,width:1,height:1};
var IMG_EXT={"image/png":"png","image/jpeg":"jpg","image/gif":"gif","image/webp":"webp","image/svg+xml":"svg","image/avif":"avif"};
var FN_CSS=".bitextual-note-ref { -cr-hint: noteref; font-size: 0.8em; vertical-align: super; text-decoration: none; }.bitextual-footnotes { margin: 0; padding: 0; }.bitextual-translation-note { -cr-hint: footnote; margin: 0 0 0.6em; font-size: 0.9em; line-height: 1.25; }.bitextual-translation-note p { margin: 0 0 0.3em; font-size: inherit; }.bitextual-backlink { text-decoration: none; font-size: 0.9em; }";
var IN_CSS=".bitextual-inline-translation { margin: 0.15em 0 0.75em 1.1em; padding: 0; text-indent: 0 !important; font-size: 0.9em; line-height: 1.25; color: #444; }.bitextual-inline-content { display: inline; font-style: italic; }span.bitextual-inline-translation { display: block; }.bitextual-inline-in { margin-left: 0; }";
// The book as an EPUB: style footnote, inline, plain (the original) or
// translation; chosen: 1-based chapters, or all; brk: how a translation's
// own paragraph breaks are written (lines, slash, none).
function makeEpub(style,chosen,brk,opts){opts=opts||{};var XS=new XMLSerializer(),enc=new TextEncoder(),imgs=[],imgMap={};
function code3(c){c=String(c).split(/[-_]/)[0].toLowerCase();return {eng:"en",fra:"fr",fre:"fr",spa:"es",deu:"de",ger:"de",ita:"it",por:"pt",rus:"ru",nld:"nl",dut:"nl",jpn:"ja",zho:"zh",chi:"zh",tur:"tr",pol:"pl",swe:"sv",lat:"la",ell:"el",gre:"el"}[c]||c}
 var sl=code3(root.getAttribute("data-source-code")||root.getAttribute("lang")||"und"),tl=code3(root.getAttribute("data-target-code")||""),title=d.title||"Book",au=d.querySelector(".titlepage .author"),author=au?au.textContent.trim():"";
 var allMt=Boolean(d.querySelector(".titlepage .mt-note"))&&!d.querySelector(".titlepage .mt-tag");
 var lang=style==="translation"?tl:sl;
 function imgPath(src){if(imgMap[src])return imgMap[src];var m=/^data:([^;,]+)(;base64)?,([\s\S]*)$/.exec(src||""),type=m&&m[1].toLowerCase(),ext=type&&IMG_EXT[type];if(!ext)return null;var bytes;
  if(m[2]){var bin=atob(m[3]);bytes=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i)}else bytes=enc.encode(decodeURIComponent(m[3]));
  var p="images/i"+(imgs.length+1)+"."+ext;imgs.push({path:p,type:type,data:bytes});imgMap[src]=p;return p}
 function strip(e){[].slice.call(e.attributes).forEach(function(a){if(!KEEP_ATTR[a.name]&&a.name.indexOf("xmlns")!==0)e.removeAttribute(a.name)})}
 // an element's content as EPUB markup (the reader's own parts left out)
 function clean(el,cells){var c=el.cloneNode(true);c.querySelectorAll(".spk-boxes").forEach(function(x){x.remove()});
  (function walk(n){var ch=n.firstChild;while(ch){var nx=ch.nextSibling;if(ch.nodeType===8)n.removeChild(ch);else if(ch.nodeType===1){var t=ch.tagName.toLowerCase(),cl=ch.classList;
   if(cl.contains("fnback")||cl.contains("lnum")||t==="script"||t==="style"||t==="button")n.removeChild(ch);
   else if(cl.contains("ctgt")){if(cells==="both"){var sp=d.createElement("span");sp.className="bitextual-inline-translation bitextual-inline-in";if(ch.getAttribute("lang"))sp.setAttribute("lang",ch.getAttribute("lang"));while(ch.firstChild)sp.appendChild(ch.firstChild);walk(sp);n.replaceChild(sp,ch)}else n.removeChild(ch)}
   else if(cl.contains("pb")){var s=d.createElement("span");s.className="bitextual-paragraph-break";if(brk==="slash")s.textContent=" / ";else if(brk==="none")s.textContent=" ";else s.appendChild(d.createElement("br"));n.replaceChild(s,ch)}
   else if(t==="mark"||(t==="a"&&!/^(https?:|mailto:)/i.test(ch.getAttribute("href")||""))){walk(ch);while(ch.firstChild)n.insertBefore(ch.firstChild,ch);n.removeChild(ch)}
   else if(t==="img"){var p=imgPath(ch.getAttribute("src"));if(!p)n.removeChild(ch);else{strip(ch);ch.setAttribute("src",p);if(!ch.hasAttribute("alt"))ch.setAttribute("alt","")}}
   else{var keepCls=ch.className==="bitextual-paragraph-break"||/bitextual-inline/.test(ch.className);if(!keepCls)strip(ch);walk(ch)}}ch=nx}})(c);
  return [].map.call(c.childNodes,function(x){return XS.serializeToString(x)}).join("").replace(/ xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/g,"").trim()}
 // a table's cells in the translation: each cell's translation where it has one
 function tableIn(el,mode){var t=el.querySelector("table");if(!t)return "";var c=t.cloneNode(true);if(mode==="tgt")[].forEach.call(c.querySelectorAll("td,th,caption"),function(cell){var g=cell.querySelector(".ctgt");if(g){while(cell.firstChild)cell.removeChild(cell.firstChild);while(g.firstChild)cell.appendChild(g.firstChild)}});return "<table>"+clean(c,mode==="both"?"both":"src")+"</table>"}
 var secs=[].slice.call(d.querySelectorAll("section.chapter")),files=[],manifest=[],spine=[],toc=[],note=0,prevTr=null;
 secs.forEach(function(sec,si){if(chosen&&chosen.indexOf(si+1)<0)return;var n=toc.length+1,name="c"+n+".xhtml",nname="c"+n+".bitextual-notes.xhtml",asides=[],out=[],label=sec.getAttribute("data-title")||("Part "+(si+1)),labelTr="";
  var items=[];[].forEach.call(sec.children,function(x){if(x.classList.contains("blk"))items.push.apply(items,x.children);else items.push(x)});
  items.forEach(function(it){var cl=it.classList,tag=it.tagName.toLowerCase();
   if(cl.contains("pair")){var src=it.querySelector(":scope>.src"),tgt=it.querySelector(":scope>.tgt:not(.none)");if(!src)return;var h=["h1","h2","h3","h4","h5","h6"].filter(function(x){return cl.contains(x)})[0]||"p";
    var lst=function(box){return box&&box.children.length===1&&box.firstElementChild.classList.contains("lst")?box.firstElementChild:null},ls=lst(src),lt=lst(tgt);
    var sh=clean(ls?ls.firstElementChild:src),th=tgt?clean(lt?lt.firstElementChild:tgt):"",mt=allMt||Boolean(tgt&&tgt.classList.contains("mt"));
    var wrap=function(inner,extra,l){var la=l?' lang="'+esc(l)+'" xml:lang="'+esc(l)+'"':"";if(ls){var lt2=ls.tagName.toLowerCase(),st=lt2==="ol"&&ls.getAttribute("start")?' start="'+esc(ls.getAttribute("start"))+'"':"";return "<"+lt2+st+"><li"+la+">"+inner+"</li>"+(extra||"")+"</"+lt2+">"}return "<"+h+la+">"+inner+"</"+h+">"+(extra||"")};
    if(style==="translation"){var said=tgt?tgt.textContent.replace(/\s+/g," ").trim():"";if(th&&said!==prevTr){prevTr=said;if(h!=="p"&&!labelTr)labelTr=said;
      if(brk==="lines"&&h==="p"&&!ls)th.split(/<span class="bitextual-paragraph-break"><br\s*\/><\/span>/).forEach(function(piece){if(piece.trim())out.push(wrap(piece,"",tl))});else out.push(wrap(th,"",tl))}
     else if(opts.keepUntranslated&&!th)out.push(wrap(sh,"",sl));return}
    if(style==="plain"||!th){out.push(wrap(sh));return}
    if(style==="inline"){var la=' lang="'+esc(tl)+'" xml:lang="'+esc(tl)+'"',cls="bitextual-inline-translation"+(mt?" bitextual-machine-translation":"");out.push(wrap(sh,ls?'<li class="'+cls+'"'+la+'><span class="bitextual-inline-content">'+th+"</span></li>":'<p class="'+cls+'"'+la+'><span class="bitextual-inline-content">'+th+"</span></p>"));return}
    note++;var nid="bitextual-note-"+note,rid="bitextual-ref-"+note;out.push(wrap(sh+' <a href="'+nname+"#"+nid+'" id="'+rid+'" epub:type="noteref" role="doc-noteref" class="bitextual-note-ref">↔</a>'));
    asides.push('<aside id="'+nid+'" epub:type="footnote" role="doc-footnote" class="bitextual-translation-note'+(mt?" bitextual-machine-translation":"")+'"><p lang="'+esc(tl)+'" xml:lang="'+esc(tl)+'">'+th+'</p><a href="'+name+"#"+rid+'" class="bitextual-backlink">Back</a></aside>');return}
   if(tag==="figure"&&cl.contains("img")){var im=it.querySelector("img"),p=im&&imgPath(im.getAttribute("src"));if(!p)return;var cap=it.querySelector("figcaption");out.push('<figure><img src="'+p+'" alt="'+esc(im.getAttribute("alt")||"")+'"/>'+(cap&&style!=="translation"?"<figcaption>"+clean(cap)+"</figcaption>":"")+"</figure>");return}
   if(tag==="hr"){out.push("<hr/>");return}
   if(cl.contains("tbl")){out.push(tableIn(it,style==="translation"?"tgt":style==="inline"?"both":"src"));return}
   if(cl.contains("solo")||cl.contains("fn")){if(style==="translation"&&!opts.keepUntranslated)return;var html=clean(it);if(!html)return;var t2=/^h[1-6]$/.test(tag)?tag:"p";out.push("<"+t2+(style==="translation"?' lang="'+esc(sl)+'" xml:lang="'+esc(sl)+'"':"")+">"+html+"</"+t2+">")}});
  if(!out.length)return;
  toc.push({file:name,label:style==="translation"&&labelTr?labelTr:label});
  files.push({name:"OEBPS/"+name,text:'<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="'+esc(lang)+'" xml:lang="'+esc(lang)+'"><head><title>'+esc(label)+"</title>"+(style==="footnote"&&asides.length?"<sty"+"le>"+FN_CSS+"</sty"+"le>":style==="inline"&&/bitextual-inline-translation/.test(out.join(""))?"<sty"+"le>"+IN_CSS+"</sty"+"le>":"")+'</head><body><section epub:type="chapter">\n'+out.join("\n")+"\n</section></body></html>"});
  manifest.push('<item id="c'+n+'" href="'+name+'" media-type="application/xhtml+xml"/>');spine.push('<itemref idref="c'+n+'"/>');
  if(asides.length){files.push({name:"OEBPS/"+nname,text:'<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Translations</title><sty'+'le>'+FN_CSS+'</sty'+'le></head><body><section class="bitextual-footnotes" epub:type="footnotes">'+asides.join("")+"</section></body></html>"});
   manifest.push('<item id="n'+n+'" href="'+nname+'" media-type="application/xhtml+xml"/>');spine.push('<itemref idref="n'+n+'" linear="no"/>')}});
 if(!toc.length)return Promise.reject(new Error("nothing to put in it"));
 var id="urn:uuid:"+(crypto.randomUUID?crypto.randomUUID():Date.now().toString(16)+"-"+Math.random().toString(16).slice(2)),bookTitle=style==="translation"?(root.getAttribute("data-target-title")||title+" ("+(root.getAttribute("data-target-language")||tl)+")"):title;
 imgs.forEach(function(im,i){manifest.push('<item id="img'+(i+1)+'" href="'+im.path+'" media-type="'+im.type+'"'+(i===0&&/^<figure><img src="images\/i1\./.test((files[0]&&files[0].text.split('<section epub:type="chapter">\n')[1])||"")?' properties="cover-image"':"")+"/>")});
 files.push({name:"OEBPS/nav.xhtml",text:'<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="'+esc(lang)+'" xml:lang="'+esc(lang)+'"><head><title>'+esc(bookTitle)+'</title></head><body><nav epub:type="toc" id="toc"><h1>Contents</h1><ol>'+toc.map(function(t){return '<li><a href="'+t.file+'">'+esc(t.label)+"</a></li>"}).join("")+"</ol></nav></body></html>"});
 files.push({name:"OEBPS/toc.ncx",text:'<?xml version="1.0" encoding="UTF-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="'+id+'"/></head><docTitle><text>'+esc(bookTitle)+"</text></docTitle><navMap>"+toc.map(function(t,i){return '<navPoint id="np'+(i+1)+'" playOrder="'+(i+1)+'"><navLabel><text>'+esc(t.label)+'</text></navLabel><content src="'+t.file+'"/></navPoint>'}).join("")+"</navMap></ncx>"});
 var tt=root.getAttribute("data-target-title");
 files.push({name:"OEBPS/content.opf",text:'<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="'+esc(lang)+'"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">'+id+"</dc:identifier><dc:title>"+esc(bookTitle)+"</dc:title>"+(author?"<dc:creator>"+esc(author)+"</dc:creator>":"")+"<dc:language>"+esc(lang||"und")+'</dc:language><meta property="dcterms:modified">'+new Date().toISOString().replace(/\.\d+Z$/,"Z")+"</meta>"+(tt&&style!=="translation"&&style!=="plain"?'<meta name="bitextual:translation-title" content="'+esc(tt)+'"/>':"")+'</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'+manifest.join("")+'</manifest><spine toc="ncx">'+spine.join("")+"</spine></package>"});
 var z=[{name:"mimetype",data:enc.encode("application/epub+zip"),store:true},{name:"META-INF/container.xml",data:enc.encode('<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')}];
 files.forEach(function(f){z.push({name:f.name,data:enc.encode(f.text)})});imgs.forEach(function(im){z.push({name:"OEBPS/"+im.path,data:im.data,store:/png|jpe?g|gif|webp|avif/.test(im.type)})});
 return zipFiles(z)}

// ==== highlights and notes, and words looked up: kept per book
function loadList(k){try{var v=JSON.parse(store.get(k)||"[]");return Array.isArray(v)?v:[]}catch(e){return []}}
function saveList(k,v){store.set(k,JSON.stringify(v))}
var hls=loadList("hl"),words=loadList("words");
function boxOf(node){var e=node&&(node.nodeType===3?node.parentElement:node);return e&&e.closest?e.closest(".src,.tgt,.solo"):null}
function boxPlace(box){var pr=box.closest(".pair");return {at:pr?pr.id:box.id,side:pr?(box.classList.contains("tgt")?"tgt":"src"):"solo"}}
function boxFor(at,side){var e=d.getElementById(at);if(!e)return null;return side==="solo"?e:e.querySelector(":scope>."+side)}
function textOffset(box,node,off){var w=d.createTreeWalker(box,NodeFilter.SHOW_TEXT),n,sum=0;if(node.nodeType!==3){var r=d.createRange();r.selectNodeContents(box);r.setEnd(node,off);return r.toString().length}while(n=w.nextNode()){if(n===node)return sum+off;sum+=n.nodeValue.length}return sum}
function wrapRange(box,start,end,make){var w=d.createTreeWalker(box,NodeFilter.SHOW_TEXT),n,sum=0,parts=[];while(n=w.nextNode()){var len=n.nodeValue.length,a=Math.max(start,sum),z=Math.min(end,sum+len);if(z>a&&!(n.parentElement&&n.parentElement.closest(".pb,.lnum")))parts.push([n,a-sum,z-sum]);sum+=len;if(sum>=end)break}
 parts.forEach(function(p){var node=p[0];if(p[2]<node.nodeValue.length)node.splitText(p[2]);if(p[1]>0)node=node.splitText(p[1]);var m=make();node.parentNode.insertBefore(m,node);m.appendChild(node)});return parts.length>0}
function paintHl(h){var box=boxFor(h.at,h.side);if(!box)return false;if(box.textContent.slice(h.start,h.end)!==h.text)return false;
 return wrapRange(box,h.start,h.end,function(){var m=d.createElement("mark");m.className="hl"+(h.note?" has-note":"");m.setAttribute("data-hl",h.id);if(h.note)m.title=h.note;return m})}
function unpaintHl(id){[].forEach.call(d.querySelectorAll('mark.hl[data-hl="'+id+'"]'),function(m){var p=m.parentNode;while(m.firstChild)p.insertBefore(m.firstChild,m);p.removeChild(m);p.normalize()})}
hls.forEach(paintHl);
// a selection over several paragraphs is a highlight in each, on the side it began on; a note goes with the first
function addHighlight(range,note){var first=boxOf(range.startContainer);if(!first)return null;var tgt=first.classList.contains("tgt"),made=[];
 [].filter.call(d.querySelectorAll(".src,.tgt,.solo"),function(box){return box===first||range.intersectsNode(box)&&(box.classList.contains("solo")||box.classList.contains("tgt")===tgt)}).forEach(function(box){
  var start=box.contains(range.startContainer)?textOffset(box,range.startContainer,range.startOffset):0,end=box.contains(range.endContainer)?textOffset(box,range.endContainer,range.endOffset):box.textContent.length,text=box.textContent.slice(start,end);if(!text.trim())return;
  var pl=boxPlace(box),h={id:Date.now().toString(36)+Math.random().toString(36).slice(2,6),at:pl.at,side:pl.side,start:start,end:end,text:text,note:made.length?"":note||"",chapter:sectionTitle(box),t:Date.now()};hls.push(h);made.push([h,box])});
 if(!made.length)return null;saveList("hl",hls);made.forEach(function(m){paintHl(m[0]);pgDirty(m[1])});var s=getSelection();if(s)s.removeAllRanges();refreshNotes();return made[0][0]}
function setNote(id,note){hls.forEach(function(h){if(h.id===id){h.note=note;unpaintHl(id);paintHl(h)}});saveList("hl",hls);refreshNotes()}
function removeHighlight(id){hls=hls.filter(function(h){return h.id!==id});saveList("hl",hls);unpaintHl(id);refreshNotes()}
// what the selection popup offers (the lookups script asks for it)
function selectionActions(pop,range,onDone,copy){var row=d.createElement("div");row.className="hlrow";row.innerHTML='<button data-a="hl">Highlight</button><button data-a="note">Note…</button>'+(copy?'<button data-a="copy">Copy</button>'+(copy.both?'<button data-a="both" title="The text you selected and its translation">Copy both</button>':""):"");
 row.addEventListener("mousedown",function(e){e.stopPropagation()});
 row.addEventListener("click",function(e){var x=e.target.closest("button");if(!x)return;e.stopPropagation();var a=x.getAttribute("data-a");
  if(a==="hl"){if(addHighlight(range)){toast("Highlighted.");if(onDone)onDone()}}
  else if(a==="note"){row.innerHTML='<textarea aria-label="Note" placeholder="Your note"></textarea><button data-a="save">Save note</button><button data-a="cancel">Cancel</button>';var ta=row.querySelector("textarea");ta.focus();ta.addEventListener("keydown",function(k){k.stopPropagation();if(k.key==="Enter"&&(k.ctrlKey||k.metaKey))row.querySelector('[data-a="save"]').click()})}
  else if(a==="save"){var t=row.querySelector("textarea").value.trim();if(addHighlight(range,t)){toast("Note kept.");if(onDone)onDone()}}
  else if(a==="copy"||a==="both"){copy.copy(a==="both"?copy.both():copy.own());toast(a==="both"?"Copied, with the translation.":"Copied.")}
  else if(a==="cancel"){if(onDone)onDone()}});
 var cx=pop.querySelector(".lkx");pop.insertBefore(row,cx?cx.nextSibling:pop.firstChild)}
// a highlight tapped: its note, to change or delete
var hlPop=null;
d.addEventListener("click",function(e){var m=e.target.closest&&e.target.closest("mark.hl");if(!m||e.defaultPrevented)return;var s=getSelection();if(s&&!s.isCollapsed)return;
 if(b.classList.contains("define-on"))return;var h=hls.filter(function(x){return x.id===m.getAttribute("data-hl")})[0];if(!h)return;e.stopPropagation();
 if(!hlPop){hlPop=d.createElement("div");hlPop.id="hlpop";hlPop.setAttribute("role","dialog");hlPop.setAttribute("aria-label","Highlight");b.appendChild(hlPop)}
 hlPop.innerHTML='<div class="q"></div><textarea aria-label="Note" placeholder="Add a note"></textarea><div class="row"><button data-a="save">Save</button><button data-a="del">Delete highlight</button><button data-a="close">Close</button></div>';
 hlPop.querySelector(".q").textContent="“"+h.text+"”";hlPop.querySelector("textarea").value=h.note||"";
 hlPop.onclick=function(ev){var x=ev.target.closest("button");if(!x)return;var a=x.getAttribute("data-a");if(a==="save")setNote(h.id,hlPop.querySelector("textarea").value.trim());else if(a==="del")removeHighlight(h.id);closeDialog(hlPop)};
 hlPop.querySelector("textarea").addEventListener("keydown",function(k){k.stopPropagation()});
 var r=m.getBoundingClientRect();hlPop.hidden=false;var w=hlPop.offsetWidth,hh=hlPop.offsetHeight;hlPop.style.left=Math.max(8,Math.min(r.left,innerWidth-w-8))+"px";hlPop.style.top=(r.bottom+hh+12>innerHeight&&r.top>hh+20?r.top-hh-6:r.bottom+6)+"px"},true);
// a word or passage looked up (the lookups script tells us): kept with where it was read
function saveWord(entry){if(!entry||!entry.word)return;var box=entry.box,pl=box?boxPlace(box):{at:"",side:""},other="";
 if(box&&box.closest(".pair")){var o=box.closest(".pair").querySelector(pl.side==="tgt"?":scope>.src":":scope>.tgt:not(.none)");if(o)other=o.textContent.replace(/\s+/g," ").trim()}
 var w=entry.word.replace(/\s+/g," ").trim(),k=(entry.lang||"")+"|"+w.toLowerCase()+"|"+pl.at,found=words.filter(function(x){return x.k===k})[0];
 if(!found){found={k:k,word:w,lang:entry.lang||"",def:"",tr:"",ctx:"",sentence:"",pub:"",chapter:box?sectionTitle(box):"",at:pl.at,book:d.title,t:Date.now()};words.push(found)}
 ["def","tr","ctx","sentence"].forEach(function(f){if(entry[f])found[f]=String(entry[f]).trim()});if(other&&!found.pub)found.pub=other.slice(0,1200);found.t=Date.now();
 if(words.length>5000)words=words.slice(-5000);saveList("words",words);refreshNotes()}
function removeWord(k){words=words.filter(function(x){return x.k!==k});saveList("words",words);refreshNotes()}
window.bitextualReader={saveWord:saveWord,selectionActions:selectionActions,openWords:function(){openNotes("words")}};
// ---- the list of highlights and words, with exports
function csvCell(v){v=String(v==null?"":v);return /[",\n\r]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v}
function csv(rows){return "\ufeff"+rows.map(function(r){return r.map(csvCell).join(",")}).join("\r\n")+"\r\n"}
function day(t){try{return new Date(t).toISOString().slice(0,10)}catch(e){return ""}}
function hlMarkdown(){var out="# "+d.title+"\n\nHighlights and notes\n",last=null;hls.slice().sort(byPlace).forEach(function(h){if(h.chapter!==last){out+="\n## "+(h.chapter||"—")+"\n\n";last=h.chapter}out+="> "+h.text.replace(/\s+/g," ").trim()+"\n"+(h.note?"\n"+h.note+"\n":"")+"\n"});return out}
function hlCsv(){return csv([["text","note","chapter","side","anchor","date","book"]].concat(hls.slice().sort(byPlace).map(function(h){return [h.text,h.note,h.chapter,h.side,h.at,day(h.t),d.title]})))}
function wordsCsv(list){return csv([["word","language","definition","translation","in_context","sentence","published_translation","book","chapter","anchor","date"]].concat(list.map(function(w){return [w.word,w.lang,w.def,w.tr,w.ctx,w.sentence,w.pub,w.book,w.chapter,w.at,day(w.t)]})))}
var order=null;function placeOf(id){if(!order){order={};[].forEach.call(d.querySelectorAll("main [id]"),function(e,i){order[e.id]=i})}return order[id]==null?1e9:order[id]}
function byPlace(a,c){return placeOf(a.at)-placeOf(c.at)||a.start-c.start}
var notesTab="hl";
function openNotes(tab){var x=dialog("bt-notes","Highlights and words");if(tab)notesTab=tab;
 if(!x.querySelector(".tabs")){x.insertAdjacentHTML("beforeend",'<div class="tabs" role="tablist"><button role="tab" data-tab="hl"></button><button role="tab" data-tab="words"></button></div><div class="dlg-row"><input type="search" placeholder="Search" aria-label="Search the list"><button data-x="md">Markdown</button><button data-x="csv">CSV</button><button data-x="apkg" hidden>Anki deck</button></div><ul class="dlg-list"></ul>');
  x.querySelector(".tabs").addEventListener("click",function(e){var t=e.target.closest("[data-tab]");if(t){notesTab=t.getAttribute("data-tab");refreshNotes()}});
  x.querySelector("input").addEventListener("input",refreshNotes);x.querySelector("input").addEventListener("keydown",function(e){e.stopPropagation();if(e.key==="Escape")closeDialog(x)});
  x.querySelector(".dlg-row").addEventListener("click",function(e){var y=e.target.closest("[data-x]");if(!y)return;var f=y.getAttribute("data-x");
   if(notesTab==="hl"){if(f==="md")saveBlob(new Blob([hlMarkdown()],{type:"text/markdown"}),fileBase()+".highlights.md");else if(f==="csv")saveBlob(new Blob([hlCsv()],{type:"text/csv"}),fileBase()+".highlights.csv")}
   else{if(f==="csv")saveBlob(new Blob([wordsCsv(words)],{type:"text/csv"}),fileBase()+".words.csv");else if(f==="apkg")parent.postMessage({type:"export-words",format:"apkg"},"*")}});
  x.querySelector(".dlg-list").addEventListener("click",function(e){var li=e.target.closest("li[data-id]");if(!li)return;var id=li.getAttribute("data-id");
   if(e.target.closest("button")){if(notesTab==="hl")removeHighlight(id);else removeWord(id);return}var at=li.getAttribute("data-at");if(at){closeDialog(x);jumpTo(at)}})}
 refreshNotes();openDialog(x)}
function refreshNotes(){order=null;var x=d.getElementById("bt-notes"),tl=d.getElementById("toc-hl"),tw=d.getElementById("toc-words");if(tl)tl.textContent="Highlights and notes ("+hls.length+")";if(tw)tw.textContent="Looked-up words ("+words.length+")";
 if(!x||x.hidden&&!x.querySelector(".tabs"))return;var q=(x.querySelector("input").value||"").toLowerCase().trim(),list=x.querySelector(".dlg-list");
 x.querySelectorAll("[data-tab]").forEach(function(t){var on=t.getAttribute("data-tab")===notesTab;t.setAttribute("aria-selected",on?"true":"false");t.textContent=t.getAttribute("data-tab")==="hl"?"Highlights ("+hls.length+")":"Words ("+words.length+")"});
 x.querySelector('[data-x="md"]').hidden=notesTab!=="hl";x.querySelector('[data-x="apkg"]').hidden=!(notesTab==="words"&&inFrame&&dlWrap&&dlWrap.hasAttribute("data-anki"));
 var html="";if(notesTab==="hl"){var hs=hls.slice().sort(byPlace).filter(function(h){return !q||(h.text+" "+h.note+" "+h.chapter).toLowerCase().indexOf(q)>=0});
  html=hs.map(function(h){return '<li data-id="'+esc(h.id)+'" data-at="'+esc(h.at)+'"><div class="it"><div class="q">“'+esc(h.text)+'”</div>'+(h.note?'<div class="n">'+esc(h.note)+"</div>":"")+'<div class="m">'+esc(h.chapter)+'</div></div><button aria-label="Delete highlight" title="Delete">×</button></li>'}).join("")||'<li class="empty">No highlights yet. Select text, then Highlight or Note….</li>'}
 else{var ws=words.slice().sort(function(a,c){return c.t-a.t}).filter(function(w){return !q||(w.word+" "+w.def+" "+w.tr+" "+w.sentence).toLowerCase().indexOf(q)>=0});
  html=ws.map(function(w){return '<li data-id="'+esc(w.k)+'" data-at="'+esc(w.at)+'"><div class="it"><div class="w">'+esc(w.word)+'</div><div class="d">'+esc(w.def||w.tr||w.ctx)+"</div>"+(w.def&&w.tr?'<div class="d">'+esc(w.tr)+"</div>":"")+(w.sentence?'<div class="m">'+esc(w.sentence)+"</div>":"")+'<div class="m">'+esc(w.chapter)+" · "+esc(day(w.t))+'</div></div><button aria-label="Delete word" title="Delete">×</button></li>'}).join("")||'<li class="empty">No words yet. Turn on definitions (文A), then rest the pointer on a word or tap it, or select a passage.</li>'}
 list.innerHTML=html}
// the contents drawer leads to them
var tocEl=d.getElementById("toc");if(tocEl){var more=d.createElement("div");more.className="toc-more";more.innerHTML='<button id="toc-hl"></button><button id="toc-words"></button>';tocEl.appendChild(more);
 more.addEventListener("click",function(e){var y=e.target.closest("button");if(!y)return;e.stopPropagation();toggleToc(false);openNotes(y.id==="toc-hl"?"hl":"words")})}
refreshNotes();

// ==== tap to reveal: all of a chapter, or none; remembered
var shownIds=(store.get("shown")||"").split(",").filter(Boolean);
shownIds.forEach(function(id){var p=d.getElementById(id);if(p&&p.classList.contains("pair"))rvShow(p,true)});
function saveShown(){var ids=[].map.call(d.querySelectorAll(".pair.shown"),function(p){return p.id});store.set("shown",ids.join(","))}
function revealChapter(on){var c=chapters[currentChapter()];if(on&&c){[].forEach.call(c.querySelectorAll(".pair"),function(p){rvShow(p,true)})}else if(!on){[].forEach.call(d.querySelectorAll(".pair.shown"),function(p){rvShow(p,false)})}saveShown();if(pgOn){pgCache={};pgGoto(pgAnchor,pgAnchorY)}}
// More: the toolbar, full screen, the keys (highlights and words are in Contents)
if(hdr){var mb=d.createElement("button");mb.id="more-btn";mb.textContent="⋯";mb.title="More";mb.setAttribute("aria-label","More");hdr.appendChild(mb);
 morePanel=popPanel(mb,"moreset","More",'<div class="row bar-row"><span>Toolbar</span><div class="opts"><button data-ah="1" title="Hide the toolbar while reading; scroll up, tap the middle or, in pages, Menu brings it back">Auto-hide</button><button data-ah="0" title="Keep the toolbar in view">Always</button></div></div><button class="item" data-open="keys">Keyboard shortcuts (?)</button>');
 if(fsBtn)morePanel.insertBefore(fsBtn,morePanel.firstChild);
 morePanel.addEventListener("click",function(e){var x=e.target.closest("button");if(!x)return;if(x.dataset.ah){autoHide=x.dataset.ah==="1"&&root.getAttribute("data-autohide")!=="0";store.set("autohide",x.dataset.ah);syncAh();if(!autoHide)showBar(true)}else if(x.dataset.open){e.stopPropagation();morePanel.show(false);openKeys()}});
 var syncAh=function(){morePanel.querySelectorAll("button[data-ah]").forEach(function(y){y.classList.toggle("on",(y.dataset.ah==="1")===autoHide)});b.classList.toggle("bar-always",!autoHide)};syncAh()}

// ==== keyboard shortcuts
function openKeys(){var x=dialog("bt-keys","Keyboard shortcuts");if(!x.querySelector("table")){var rows=[[["→","←"],"Next / previous chapter; in pages, next / previous page"],[["Space","Shift+Space"],"Next / previous page (pages)"],[["Home","End"],"First / last page of the chapter (pages)"],[["G"],"Pages or scrolling"],[["T"],"Contents"],[["/"],"Search both languages (Enter: next, Shift+Enter: previous)"],[["R"],"Tap to reveal translations, or side by side"],[["P"],"Paragraph breaks in translations"],[["D"],"Definitions on or off"],[["+","−"],"Larger / smaller text"],[["L"],"Read aloud, or pause"],[["F"],"Full screen"],[["H"],"Highlights and notes"],[["W"],"Looked-up words"],[["?"],"This list"],[["Esc"],"Close a panel"]];
  x.insertAdjacentHTML("beforeend",'<div class="dlg-list"><table>'+rows.filter(function(r){return r[0][0]!=="F"||fsOK}).map(function(r){return "<tr><td>"+r[0].map(function(k){return "<kbd>"+esc(k)+"</kbd>"}).join(" ")+"</td><td>"+esc(r[1])+"</td></tr>"}).join("")+"</table></div>")}
 openDialog(x)}
dlSetup();
`;
