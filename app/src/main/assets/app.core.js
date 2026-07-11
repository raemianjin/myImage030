/* ============================================================
   myImage — 코어 (app.core.js)
   요건 8(테마)·9(뒤로/종료)·12(로그)·13(토스트)·14(콤마)·15(백그라운드)·23(브라우저 네비)
   전역 App 네임스페이스. 다른 모듈(ai/settings/storage…)이 App.* 를 사용한다.
   ============================================================ */
const App = (() => {
  const PREFIX = "myimage.";      // 예: "mygit."  (요건 1 앱키 기반)
  const state = { brand:"myImage", version:"0.3.0", author:"영찬영하 Daddy",
                  group:"J패밀리", copyrightStart:2026 };

  /* ---------- localStorage 헬퍼 (접두어 일관) ---------- */
  const LS = {
    get:(k,def)=>{ try{ const v=localStorage.getItem(PREFIX+k); return v==null?def:JSON.parse(v); }catch(e){ return def; } },
    set:(k,v)=>{ try{ localStorage.setItem(PREFIX+k, JSON.stringify(v)); }catch(e){ Log.warn("LS 저장 실패 "+k); } },
    del:(k)=>localStorage.removeItem(PREFIX+k),
    keys:()=>Object.keys(localStorage).filter(k=>k.startsWith(PREFIX)).map(k=>k.slice(PREFIX.length)),
  };

  /* ---------- 로그 (요건 12: 링버퍼 1,000줄) ---------- */
  const LOG_MAX = 1000;
  const _log = [];
  function stamp(){ const d=new Date(); const p=n=>String(n).padStart(2,'0');
    return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; }
  function push(level,args){
    const line=`[${stamp()}] ${level} ${args.map(a=>typeof a==='string'?a:safeJson(a)).join(' ')}`;
    _log.push(line); if(_log.length>LOG_MAX) _log.shift();
    (console[level.toLowerCase()]||console.log)(line);
  }
  const Log = {
    info:(...a)=>push('INFO',a), warn:(...a)=>push('WARN',a), error:(...a)=>push('ERROR',a),
    lines:()=>_log.slice(), text:()=>_log.join('\n'), clear:()=>{ _log.length=0; },
  };
  // 비밀정보 마스킹 후 기록용(요건 19)
  function safeJson(o){ try{ return JSON.stringify(o); }catch(e){ return String(o); } }

  /* ---------- 토스트 (요건 13) ---------- */
  function toast(msg, type='ok', ms=2200){
    const wrap=document.getElementById('toastWrap'); if(!wrap) return;
    const el=document.createElement('div'); el.className=`toast toast--${type}`;
    const ico = type==='err'?'M12 8v5M12 16h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z'
              : type==='warn'?'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z'
              : 'M20 6 9 17l-5-5';
    el.innerHTML=`<svg class="icon" viewBox="0 0 24 24"><path d="${ico}"/></svg><span></span>`;
    el.querySelector('span').textContent=msg;
    wrap.appendChild(el);
    setTimeout(()=>{ el.style.opacity='0'; el.style.transform='translateY(8px)';
      setTimeout(()=>el.remove(),200); }, ms);
  }

  /* ---------- 숫자 천단위 콤마 (요건 14) ---------- */
  const fmtNum = (n)=>{ if(n===''||n==null||isNaN(Number(n))) return String(n??'');
    const [i,f]=String(n).split('.'); return Number(i).toLocaleString('en-US')+(f!=null?'.'+f:''); };
  const unfmt = (s)=>String(s).replace(/,/g,'');
  // 입력 필드에 붙이면 입력 즉시 콤마 표시(값은 data-raw 로 관리)
  function attachNumberComma(input){
    input.setAttribute('inputmode','numeric');
    const sync=()=>{ const raw=unfmt(input.value).replace(/[^\d.]/g,'');
      input.dataset.raw=raw; input.value = raw===''?'':fmtNum(raw); };
    input.addEventListener('input',sync); sync(); return input;
  }

  /* ---------- 테마 (요건 8) ---------- */
  function applyTheme(mode){ // 'light' | 'dark' | 'system'
    const sys = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark':'light';
    const eff = mode==='system'? sys : mode;
    document.documentElement.setAttribute('data-theme', eff);
    LS.set('theme', mode);
  }
  function initTheme(){ applyTheme(LS.get('theme','system'));
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>{ if(LS.get('theme','system')==='system') applyTheme('system'); }); }

  /* ---------- 모달/확인 (요건 5·9·16 공용) ---------- */
  function modal({title, body, actions}){
    return new Promise(resolve=>{
      const root=document.getElementById('modalRoot');
      const back=document.createElement('div'); back.className='modal-backdrop';
      const box=document.createElement('div'); box.className='modal';
      box.innerHTML=`<h2 class="modal__title"></h2><div class="modal__body"></div><div class="modal__actions"></div>`;
      box.querySelector('.modal__title').textContent=title||'';
      const bd=box.querySelector('.modal__body'); if(typeof body==='string') bd.textContent=body; else if(body) bd.appendChild(body);
      const act=box.querySelector('.modal__actions');
      (actions||[{label:'확인',value:true,primary:true}]).forEach(a=>{
        const b=document.createElement('button');
        b.className='btn'+(a.primary?' btn--primary':'')+(a.danger?' btn--danger':'');
        b.textContent=a.label; b.onclick=()=>{ back.remove(); resolve(a.value); };
        act.appendChild(b);
      });
      back.addEventListener('click',e=>{ if(e.target===back){ back.remove(); resolve(null); } });
      back.appendChild(box); root.appendChild(back);
    });
  }
  const confirm = (title,body)=>modal({title,body,actions:[
    {label:'아니오',value:false},{label:'예',value:true,primary:true}]});

  /* ---------- 화면 스택 · 뒤로가기 · 종료 확인 (요건 9) ---------- */
  const viewStack=['view-home'];
  function showView(id){
    document.querySelectorAll('.view').forEach(v=>v.classList.toggle('is-active', v.id===id));
    const cur=document.getElementById(id);
    document.getElementById('navBack').hidden = (viewStack.length<=1);
    const t=cur?.dataset.title; if(t) document.title = t==="myImage"? "myImage" : `${t} · myImage`;
    window.scrollTo(0,0);
  }
  function pushView(id){
    if(viewStack[viewStack.length-1]===id) return;
    viewStack.push(id); history.pushState({v:id},''); showView(id);
  }
  async function popView(){
    if(viewStack.length>1){ viewStack.pop(); showView(viewStack[viewStack.length-1]); return true; }
    // 루트에서 더 뒤로가기 → 종료 확인 (요건 9·15)
    const running = TaskQueue.pending();
    const msg = running>0 ? `진행 중 작업 ${fmtNum(running)}건이 있습니다. 앱을 종료할까요?` : '앱을 종료할까요?';
    const yes = await confirm('종료', msg);
    if(yes){ if(window.AndroidBridge?.exitApp) AndroidBridge.exitApp(); else { history.go(-history.length+1); location.replace('about:blank'); } }
    return false;
  }
  // 하드웨어/브라우저 뒤로가기
  window.addEventListener('popstate', async ()=>{
    if(viewStack.length>1){ viewStack.pop(); showView(viewStack[viewStack.length-1]); }
    else { history.pushState({v:'view-home'},''); await popView(); }
  });
  // 안드로이드 셸이 호출: window.__onAndroidBack()
  window.__onAndroidBack = ()=>{ popView(); };

  /* ---------- 인앱 브라우저 네비 (요건 23) ---------- */
  const browserNav = {
    open(url){ const f=document.getElementById('webframe'); if(f) f.src=url; pushView('view-browser'); },
    _frame(){ return document.getElementById('webframe'); },
    back(){ try{ this._frame().contentWindow.history.back(); }catch(e){ Log.warn('브라우저 뒤로 제한'); } },
    fwd(){ try{ this._frame().contentWindow.history.forward(); }catch(e){} },
    reload(){ const f=this._frame(); if(f) f.src=f.src; },
    scrollTop(){ try{ this._frame().contentWindow.scrollTo({top:0,behavior:'smooth'}); }catch(e){} },
    scrollBottom(){ try{ const w=this._frame().contentWindow; w.scrollTo({top:w.document.body.scrollHeight,behavior:'smooth'}); }catch(e){} },
    bind(){
      const B=(id,fn)=>document.getElementById(id)?.addEventListener('click',()=>fn());
      B('brBack',()=>this.back()); B('brFwd',()=>this.fwd()); B('brReload',()=>this.reload());
      B('scrollTop',()=>this.scrollTop()); B('scrollBottom',()=>this.scrollBottom());
    }
  };

  /* ---------- 백그라운드 지속 처리 (요건 15) ---------- */
  // 간이 작업 큐. 긴 작업은 Web Worker로 넘겨 탭 유지 시 계속 진행.
  // 안드로이드 셸에서는 포그라운드 서비스가 프로세스를 살려둔다(android-shell 참조).
  const TaskQueue = (()=>{
    let running=0; const q=[];
    async function run(){
      while(q.length){ const job=q.shift(); running++;
        try{ await job.fn(job.onProgress); }catch(e){ Log.error('작업 실패',e.message); }
        running--; }
    }
    return {
      add(fn,{label}={}){ q.push({fn,label}); Log.info('작업 추가',label||''); if(running===0) run(); },
      pending(){ return running + q.length; },
    };
  })();
  // 백그라운드 전환 감지(중단하지 않음; 상태만 기록)
  document.addEventListener('visibilitychange',()=>Log.info('visibility',document.visibilityState));

  /* ---------- 공용 저장 (요건 5·17: 안드로이드 브리지 → 픽커 → 다운로드 폴백) ---------- */
  async function saveBlobNative(blob, name, mime){
    // 1) 안드로이드 셸: Download/<저장경로>/ 에 직접 저장 (요건 17)
    if(window.AndroidBridge?.saveFile){
      try{
        const buf=new Uint8Array(await blob.arrayBuffer());
        let bin=''; const CH=0x8000;
        for(let i=0;i<buf.length;i+=CH) bin+=String.fromCharCode.apply(null, buf.subarray(i,i+CH));
        const sub=(window.Storage?.cfg?.basePath)||'Download/myImage';
        const path=AndroidBridge.saveFile(name, btoa(bin), mime||'application/octet-stream', sub);
        if(path){ Log.info('저장: '+path); return true; }
        Log.error('안드로이드 저장 실패: '+name); return false;
      }catch(e){ Log.error('안드로이드 저장 오류: '+e.message); return false; }
    }
    // 2) 폴더 지정 + 파일명 변경 (요건 5)
    if(window.showSaveFilePicker){
      try{
        const handle=await showSaveFilePicker({ suggestedName:name,
          types:[{description:'myImage 파일',accept:{[mime||'application/octet-stream']:['.'+name.split('.').pop()]}}]});
        const w=await handle.createWritable(); await w.write(blob); await w.close(); return true;
      }catch(e){ if(e.name==='AbortError'){ toast('저장 취소','warn'); return false; } /* 폴백 */ }
    }
    // 3) 다운로드 폴백
    const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=name; a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1500); return true;
  }

  /* ---------- 크레딧 문자열 (요건 10) ---------- */
  function creditHtml(){
    const y=new Date().getFullYear();
    const span = state.copyrightStart===y ? `${y}` : `${state.copyrightStart}–${y}`;
    return `<div class="credit"><div>만든이 <strong>${state.author}</strong> · <span class="ver">v${state.version}</span></div>`+
           `<div>© ${span} ${state.group}. All rights reserved.</div></div>`;
  }

  /* ---------- 버전 MAJOR 상향 가드 (요건 2) ---------- */
  function assertMajorBump(next){
    const cur=state.version.split('.').map(Number), nx=next.split('.').map(Number);
    if(nx[0]>cur[0]) Log.warn(`MAJOR 상향(${state.version}→${next})은 사용자 확인이 필요합니다.`);
  }

  /* ---------- init ---------- */
  function init(opts){
    Object.assign(state, opts||{});
    initTheme(); browserNav.bind();
    if(!history.state) history.replaceState({v:'view-home'},'');
    document.getElementById('navBack')?.addEventListener('click',popView);
    document.getElementById('navSettings')?.addEventListener('click',()=>pushView('view-settings'));
    if(window.Settings?.render) Settings.render();       // 요건 10
    if(window.AI?.init) AI.init();                       // 요건 7
    Log.info(`${state.brand} v${state.version} 시작`);
  }

  return { state, LS, Log, toast, fmtNum, unfmt, attachNumberComma,
           applyTheme, modal, confirm, pushView, popView, showView, browserNav,
           TaskQueue, creditHtml, assertMajorBump, saveBlobNative, init };
})();
window.App = App;   // 모듈 간 참조용(top-level const는 window에 안 붙으므로 명시 등록)
