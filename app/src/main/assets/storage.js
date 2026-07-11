/* ============================================================
   myImage — 저장/용량/정렬 (storage.js)  요건 16·17·18
   - 기본 경로 Download/<브랜드명>/ (설정 변경 가능)
   - 최대 용량 설정 · 초과 시 오래된 파일부터 삭제(확인 팝업 후)
   - 불러오기 목록: 최근 저장 맨 위(기본) + 이름/기타 정렬
   웹앱에서는 파일 메타 레지스트리로 관리(실 파일은 다운로드 폴더/디렉터리 핸들).
   ============================================================ */
const Storage = (() => {
  const { LS, Log, toast, fmtNum, confirm, modal } = App;

  const cfg = Object.assign({ basePath:"Download/myImage", maxSizeMB:1024, evictOldest:true },
                            LS.get('storage.cfg',{}));
  const saveCfg=()=>LS.set('storage.cfg',cfg);

  // 파일 메타 레지스트리 [{name,size,mtime}]
  let registry = LS.get('storage.reg', []);
  const saveReg=()=>LS.set('storage.reg', registry);
  const totalBytes=()=>registry.reduce((s,f)=>s+(f.size||0),0);
  const maxBytes=()=>cfg.maxSizeMB*1024*1024;

  // 용량 가드 (요건 16): 추가 전 호출. 초과면 확인 팝업 → 오래된 것부터 삭제/중단.
  async function quotaGuard(incomingSize){
    if(totalBytes()+incomingSize <= maxBytes()) return true;
    if(!cfg.evictOldest){
      const go=await modal({ title:'용량 초과',
        body:`최대 용량(${fmtNum(cfg.maxSizeMB)}MB)을 초과합니다. 설정을 수정할까요?`,
        actions:[{label:'중단',value:false},{label:'설정 수정',value:true,primary:true}]});
      if(go && window.App.pushView) App.pushView('view-settings'); return false;
    }
    // 삭제 후보 계산(오래된 순)
    const sorted=[...registry].sort((a,b)=>a.mtime-b.mtime); const toDelete=[]; let freed=0;
    for(const f of sorted){ if(totalBytes()-freed+incomingSize<=maxBytes()) break; toDelete.push(f); freed+=f.size; }
    const ok=await modal({ title:'오래된 파일 삭제',
      body:`용량 확보를 위해 가장 오래된 파일 ${fmtNum(toDelete.length)}개(${fmtNum(Math.round(freed/1024/1024))}MB)를 삭제합니다. 진행할까요?`,
      actions:[{label:'거절',value:'reject'},{label:'설정 수정',value:'edit'},{label:'삭제 진행',value:'ok',danger:true,primary:true}]});
    if(ok==='ok'){ const names=new Set(toDelete.map(f=>f.name));
      registry=registry.filter(f=>!names.has(f.name)); saveReg();
      Log.info(`용량 확보: ${toDelete.length}개 삭제`); toast(`${fmtNum(toDelete.length)}개 삭제됨`,'ok'); return true; }
    if(ok==='edit'){ App.pushView('view-settings'); return false; }
    toast('삭제 거절 — 저장 중단','warn'); return false;   // 거절 → 처리 중단(요건 16)
  }

  // 파일 등록(실제 저장은 saveBlob 등에서). incoming: {name,size}
  async function register(meta){
    if(!(await quotaGuard(meta.size||0))) return false;
    registry.push({ name:meta.name, size:meta.size||0, mtime:Date.now() }); saveReg();
    return true;
  }

  // 불러오기 정렬 (요건 18): 'recent'(기본, mtime desc) | 'name' | 'size'
  function sortFiles(mode='recent'){
    const r=[...registry];
    if(mode==='name') r.sort((a,b)=>a.name.localeCompare(b.name));
    else if(mode==='size') r.sort((a,b)=>b.size-a.size);
    else r.sort((a,b)=>b.mtime-a.mtime);   // 최근 저장 맨 위
    return r;
  }

  // 설정 카드 (요건 16·17)
  function settingsCard(){
    const c=document.createElement('div'); c.className='card';
    c.innerHTML=`<div class="section-title">저장</div>`;
    // 경로 (요건 17)
    const pRow=document.createElement('div'); pRow.className='row';
    pRow.innerHTML=`<div class="row__label">저장 경로</div>`;
    const pIn=document.createElement('input'); pIn.className='input'; pIn.value=cfg.basePath; pIn.style.maxWidth='220px';
    pIn.onchange=()=>{ cfg.basePath=pIn.value; saveCfg(); toast('저장 경로 변경됨','ok'); };
    pRow.appendChild(pIn); c.appendChild(pRow);
    // 최대 용량 (요건 16) — 천단위 콤마 입력(요건 14)
    const qRow=document.createElement('div'); qRow.className='row';
    qRow.innerHTML=`<div class="row__label">최대 용량 (MB)</div>`;
    const qIn=document.createElement('input'); qIn.className='input'; qIn.style.maxWidth='160px';
    qIn.value=fmtNum(cfg.maxSizeMB); App.attachNumberComma(qIn);
    qIn.onchange=()=>{ cfg.maxSizeMB=Number(App.unfmt(qIn.value))||cfg.maxSizeMB; saveCfg(); toast('최대 용량 변경됨','ok'); };
    qRow.appendChild(qIn); c.appendChild(qRow);
    // 오래된 삭제 토글
    const eRow=document.createElement('div'); eRow.className='row';
    eRow.innerHTML=`<div class="row__label">초과 시 오래된 파일 자동 삭제(확인 후)</div>`;
    const eIn=document.createElement('input'); eIn.type='checkbox'; eIn.checked=cfg.evictOldest;
    eIn.onchange=()=>{ cfg.evictOldest=eIn.checked; saveCfg(); }; eRow.appendChild(eIn); c.appendChild(eRow);
    c.insertAdjacentHTML('beforeend',
      `<div class="hint">현재 사용량 ${fmtNum(Math.round(totalBytes()/1024/1024))}MB / ${fmtNum(cfg.maxSizeMB)}MB · 파일 ${fmtNum(registry.length)}개</div>`);
    return c;
  }

  return { cfg, register, quotaGuard, sortFiles, settingsCard, registry:()=>registry };
})();
window.Storage = Storage;
