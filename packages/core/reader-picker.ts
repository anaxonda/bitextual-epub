// Android shows a page's drop-down lists as a large dialog of its own. This
// puts a compact menu in the page's own style in its place. Elsewhere (iPhones,
// computers) the browser's list is used, and also for screen readers, which
// open it without the press this listens for. Plain script text with no
// dependencies: the reader and epub-tools both use it.
export const PICKER_CSS = String.raw`
.pickmenu{position:fixed;z-index:200;box-sizing:border-box;overflow:hidden auto;overscroll-behavior:contain;background:var(--panel,Canvas);color:var(--text,CanvasText);border:1px solid var(--line,GrayText);border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.35);padding:4px;font:15px/1.3 system-ui,sans-serif}
.pickmenu button{display:block;width:100%;box-sizing:border-box;min-height:40px;padding:8px 12px 8px 30px;margin:0;border:0;border-radius:7px;background:none;color:inherit;font:inherit;text-align:left;position:relative;cursor:pointer}
.pickmenu button[aria-selected=true]{font-weight:600;background:var(--hover,rgba(128,128,128,.18))}
.pickmenu button[aria-selected=true]::before{content:"✓";position:absolute;left:10px;color:var(--accent,inherit)}
.pickmenu button:disabled{opacity:.45}
.pickmenu div{padding:8px 12px 2px;font-size:12px;color:var(--muted,GrayText)}
@media print{.pickmenu{display:none}}
`;

export const PICKER_SCRIPT = String.raw`(function(){
if(!/Android/.test(navigator.userAgent)||!/Chrome\//.test(navigator.userAgent))return;
var d=document,box=null,from=null,watch=null,shut=0,eat=0;
function close(){if(!box)return;var s=from,w=watch,had=box.contains(d.activeElement);box.remove();box=from=watch=null;s.removeAttribute("aria-expanded");if(w)try{w.destroy()}catch(e){}if(had&&s.isConnected)s.focus({preventScroll:true})}
function open(s){close();from=s;box=d.createElement("div");box.className="pickmenu";box.setAttribute("role","listbox");
 var name=s.getAttribute("aria-label")||(s.labels&&s.labels[0]?s.labels[0].textContent.replace(s.textContent,"").trim():"");if(name)box.setAttribute("aria-label",name);
 var group=null;[].forEach.call(s.options,function(o,i){if(o.hidden)return;var g=o.parentNode!==s?o.parentNode:null;if(g&&g!==group){var h=d.createElement("div");h.textContent=g.label;box.appendChild(h)}group=g;
  var y=d.createElement("button");y.type="button";y.setAttribute("role","option");y.setAttribute("aria-selected",String(i===s.selectedIndex));y.textContent=o.label;y.disabled=o.disabled||Boolean(g&&g.disabled);y.dataset.i=i;box.appendChild(y)});
 // inside a modal dialog, or it would lie under it
 (s.closest("dialog[open]")||d.body).appendChild(box);s.setAttribute("aria-expanded","true");
 var r=s.getBoundingClientRect(),w=innerWidth,h=innerHeight,below=h-r.bottom-12,above=r.top-12;box.style.minWidth=Math.min(r.width,w-16)+"px";box.style.maxWidth=(w-16)+"px";var tall=box.offsetHeight,up=tall>below&&above>below;box.style.maxHeight=Math.max(120,up?above:below)+"px";
 box.style.left=Math.max(8,Math.min(r.left,w-8-box.offsetWidth))+"px";if(up)box.style.bottom=(h-r.top+4)+"px";else box.style.top=(r.bottom+4)+"px";
 var on=box.querySelector("[aria-selected=true]");if(on){box.scrollTop=on.offsetTop-box.clientHeight/2+on.offsetHeight/2;on.focus({preventScroll:true})}
 // the phone's back button closes the list, not the page
 if(window.CloseWatcher)try{watch=new CloseWatcher();watch.onclose=function(){watch=null;close()}}catch(e){watch=null}}
function pickable(t){var s=t&&t.closest&&t.closest("select");return s&&!s.multiple&&s.size<2&&!s.disabled?s:null}
// on the window, before anything on the page: a press in the list isn't a press outside the dialog it belongs to
["pointerdown","touchstart","mousedown","click"].forEach(function(k){window.addEventListener(k,function(e){
 if(box&&box.contains(e.target)){e.stopPropagation();if(k==="click"){var y=e.target.closest("button");if(y&&!y.disabled){var s=from,i=Number(y.dataset.i),new_=s.selectedIndex!==i;close();if(new_){s.selectedIndex=i;s.dispatchEvent(new Event("input",{bubbles:true}));s.dispatchEvent(new Event("change",{bubbles:true}))}}}return}
 var s=pickable(e.target);if(box&&k==="pointerdown"){var same=s===from;close();if(s){shut=same?Date.now():0;return}eat=Date.now();e.stopPropagation();return}
 // a press beside the list only closes it
 if(k!=="pointerdown"&&Date.now()-eat<600){e.stopPropagation();if(k!=="touchstart")e.preventDefault();return}
 if(k==="mousedown"&&s&&e.button===0){e.preventDefault();if(Date.now()-shut>600)open(s)}},{capture:true,passive:k==="touchstart"})});
window.addEventListener("keydown",function(e){if(!box)return;if(e.key==="Escape"){e.stopPropagation();e.preventDefault();close();return}
 if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.stopPropagation();e.preventDefault();var L=[].slice.call(box.querySelectorAll("button:not(:disabled)")),i=L.indexOf(d.activeElement)+(e.key==="ArrowDown"?1:-1);if(L[i])L[i].focus()}},true);
window.addEventListener("scroll",function(e){if(box&&!box.contains(e.target))close()},{capture:true,passive:true});
window.addEventListener("resize",close);
})();`;
