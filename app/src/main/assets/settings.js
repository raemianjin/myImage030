/* ============================================================
   myImage — 설정 화면 (settings.js)  요건 10·8·12·13
   별도 설정 화면. 섹션: 테마 / AI 키(요건7) / 내보내기·가져오기 / 저장 / 미디어 / 로그 / 크레딧
   최하단: 만든이 영찬영하 Daddy + 버전 + copyright
   ============================================================ */
const Settings = (() => {
  const { LS, Log, toast, fmtNum } = App;

  function el(tag, cls, html){ const e=document.createElement(tag); if(cls)e.className=cls; if(html!=null)e.innerHTML=html; return e; }
  function sectionTitle(t){ return el('div','section-title',t); }
  function card(){ return el('div','card'); }

  // ── 테마 (요건 8) ──
  function themeSection(){
    const c=card(); c.appendChild(sectionTitle('테마'));
    const row=el('div','row'); row.appendChild(el('div','row__label','다크/라이트 모드'));
    const sel=el('select'); ['system','light','dark'].forEach(v=>{
      const o=el('option',null, v==='system'?'시스템 따름':v==='light'?'라이트':'다크'); o.value=v;
      if(LS.get('theme','system')===v)o.selected=true; sel.appendChild(o); });
    sel.onchange=()=>{ App.applyTheme(sel.value); toast('테마 적용됨','ok'); };
    sel.style.maxWidth='160px'; row.appendChild(sel); c.appendChild(row);
    c.appendChild(el('div','hint','다크모드는 딥네이비 배경 + 밝은 잉크로 가독성을 최우선합니다.'));
    return c;
  }

  // ── AI 키 관리 (요건 7·6) ──  (ai-providers.js 존재 시)
  function aiSection(){
    if(!window.AI) return null;
    const c=card(); c.appendChild(sectionTitle('AI 프로바이더 (Groq 기본)'));
    AI.PROVIDERS.forEach(p=>{
      const box=el('div'); box.style.marginBottom='14px';
      const head=el('div','row');
      head.appendChild(el('div','row__label',`<strong>${p.name}</strong>`));
      const badge=el('span','badge badge--idle'); badge.dataset.badge=p.id; badge.textContent='미테스트'; head.appendChild(badge);
      const link=el('a',null,'발급 ↗'); link.href=p.keyUrl; link.target='_blank'; link.rel='noopener';
      link.style.cssText='margin-left:8px;color:var(--brand-ink);font-size:12.5px'; head.appendChild(link);
      box.appendChild(head);

      // 키 입력 (요건 6 마스킹) — 표시는 마스킹, 실제값은 dataset.raw
      const keyInput=el('input','input input--mono'); keyInput.type='text'; keyInput.placeholder='API 키 입력';
      keyInput.value = AI.cfg[p.id].key? AI.maskKeyStored(AI.cfg[p.id].key) : '';
      keyInput.dataset.raw = AI.cfg[p.id].key||'';
      keyInput.addEventListener('focus',()=>{ keyInput.value=''; }); // 재입력 시작
      keyInput.addEventListener('input',()=>{ keyInput.dataset.raw=keyInput.value.replace(/[*…]/g,'')||keyInput.dataset.raw;
        keyInput.dataset.raw = keyInput.value; keyInput.value = AI.maskKeyInput(keyInput.value); // 입력 중 마스킹
        keyInput.setSelectionRange(keyInput.value.length,keyInput.value.length); });
      keyInput.addEventListener('blur',()=>{ if(keyInput.dataset.raw) keyInput.value=AI.maskKeyStored(keyInput.dataset.raw); });
      box.appendChild(keyInput);

      // Cloudflare 등 account 필요 시 확장 지점(생략)

      // 모델 셀렉트 (요건 7: 성공 모델만 활성화)
      const modelSel=el('select'); modelSel.dataset.model=p.id; modelSel.style.marginTop='8px'; box.appendChild(modelSel);

      // 버튼: 저장 / 테스트
      const btns=el('div','row'); btns.style.marginTop='8px';
      const bSave=el('button','btn','저장'); bSave.onclick=()=>AI.saveKey(p.id, keyInput.dataset.raw||'');
      const bTest=el('button','btn btn--primary','호출 테스트'); bTest.onclick=async ()=>{ AI.saveKey(p.id, keyInput.dataset.raw||''); await AI.testProvider(p.id); };
      btns.appendChild(bSave); btns.appendChild(bTest); box.appendChild(btns);
      c.appendChild(box); c.appendChild(el('hr','divider'));
    });
    c.appendChild(el('div','hint','성공(초록) 프로바이더의 성공 모델만 선택·사용됩니다. 마지막 선택 모델이 다음 실행에 복원됩니다.'));
    return c;
  }

  // ── 내보내기/가져오기 (요건 5) ──
  function backupSection(){
    if(!window.ExportImport) return null;
    const c=card(); c.appendChild(sectionTitle('설정·데이터 백업'));
    const row=el('div','row');
    const bExp=el('button','btn btn--primary','내보내기'); bExp.onclick=()=>ExportImport.exportData();
    const bImp=el('button','btn','가져오기'); bImp.onclick=()=>ExportImport.importData();
    row.appendChild(bExp); row.appendChild(bImp); c.appendChild(row);
    c.appendChild(el('div','hint','JSON(대용량은 zip)으로 저장. 비밀정보 포함 여부를 물어봅니다. 저장 시 폴더·파일명 지정 가능.'));
    return c;
  }

  // ── 저장 설정 (요건 16·17) ──
  function storageSection(){
    if(!window.Storage) return null; return Storage.settingsCard();
  }
  // ── 미디어 우선순위 (요건 20) ──
  function mediaSection(){ if(!window.MediaLocal) return null; return MediaLocal.settingsCard(); }

  // ── 로그 뷰어 (요건 12) ──
  function logSection(){
    const c=card(); c.appendChild(sectionTitle('로그'));
    const row=el('div','row');
    const b=el('button','btn','로그 보기 (최근 1,000줄)'); b.onclick=openLogViewer;
    row.appendChild(b); c.appendChild(row);
    return c;
  }
  function openLogViewer(){
    const body=el('div');
    const ta=el('textarea'); ta.readOnly=true; ta.style.cssText='width:100%;height:44vh;font-family:ui-monospace,monospace;font-size:12px';
    ta.value=Log.text(); body.appendChild(ta);
    App.modal({ title:`로그 (${fmtNum(Log.lines().length)}줄)`, body,
      actions:[
        {label:'닫기',value:'close'},
        {label:'선택복사',value:'copysel'},
        {label:'전체복사',value:'copyall'},
        {label:'전체저장',value:'save',primary:true},
      ]}).then(async v=>{
        if(v==='copyall'){ await navigator.clipboard.writeText(Log.text()); toast('전체 복사됨','ok'); }
        else if(v==='copysel'){ const s=ta.value.substring(ta.selectionStart,ta.selectionEnd)||ta.value;
          await navigator.clipboard.writeText(s); toast('선택 복사됨','ok'); }
        else if(v==='save'){ saveLog(); }
      });
  }
  async function saveLog(){
    const name=window.ExportImport? ExportImport.tsName('log') : `myImage_0.3.0_log.log`;
    const blob=new Blob([Log.text()],{type:'text/plain'});
    const ok=await App.saveBlobNative(blob, name, 'text/plain');
    if(ok){ Log.info('로그 저장'); toast('로그를 저장했습니다','ok'); }
  }

  // ── 렌더 ──
  function render(){
    const root=document.getElementById('settingsRoot'); if(!root) return; root.innerHTML='';
    [themeSection(), aiSection(), backupSection(), storageSection(), mediaSection(), logSection()]
      .filter(Boolean).forEach(s=>root.appendChild(s));
    // 크레딧 (요건 10)
    root.insertAdjacentHTML('beforeend', App.creditHtml());
    if(window.AI?.renderAll) AI.renderAll();
  }

  return { render, openLogViewer };
})();
window.Settings = Settings;
