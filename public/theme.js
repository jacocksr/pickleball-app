(function(){
var KEY='pickle-theme';
function get(){try{return localStorage.getItem(KEY)||'light';}catch(e){return 'light';}}
// The standalone iOS status bar can draw white system text over the page.
var iosStandalone=window.navigator.standalone===true;
document.documentElement.toggleAttribute('data-ios-standalone',iosStandalone);
function apply(t){
 var dark=t==='dark'||(t==='auto'&&window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches);
 document.documentElement.setAttribute('data-theme',dark?'dark':'light');
 var m=document.querySelector('meta[name=theme-color]');if(m)m.setAttribute('content',(dark||iosStandalone)?'#102018':'#f3f9f4');
}
window.PickleTheme={get:get,set:function(t){try{localStorage.setItem(KEY,t);}catch(e){}apply(t);},apply:apply};
apply(get());
if(window.matchMedia)matchMedia('(prefers-color-scheme: dark)').addEventListener('change',function(){if(get()==='auto')apply('auto');});
})();
