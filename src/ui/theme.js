function createTheme(state) {
  // Prefer X's rendered canvas (including its dim palette), then the browser preference.
  function pageTheme(){
    for(const el of [document.body,document.documentElement,document.querySelector('main')]){
      if(!el)continue;
      const c=getComputedStyle(el).backgroundColor;
      if(!c.startsWith('rgb'))continue;
      const [r,g,b,a=1]=c.match(/[\d.]+/g).map(Number);
      if(a<0.5)continue;
      return 0.2126*r+0.7152*g+0.0722*b>145?'light':'dark';
    }
    const scheme=getComputedStyle(document.documentElement).colorScheme;
    if(scheme==='light'||scheme==='dark')return scheme;
    return matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';
  }
  function syncTheme(){
    const mode=document.querySelector('#xtf-panel input[name="xtf-theme"]:checked')?.value||state.settings.theme;
    const resolved=mode==='auto'?pageTheme():mode;
    if(document.documentElement.dataset.xtfTheme!==resolved)document.documentElement.dataset.xtfTheme=resolved;
  }
  function trackTheme(){
    const observer=new MutationObserver(syncTheme);
    for(const el of [document.documentElement,document.body]){
      observer.observe(el,{attributes:true,attributeFilter:['class','style','data-theme','data-color-mode']});
    }
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change',syncTheme);
    syncTheme();
  }
  return { syncTheme, trackTheme };
}

export { createTheme };
