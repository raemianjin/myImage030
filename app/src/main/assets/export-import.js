/* ============================================================
   myImage — 내보내기/가져오기 (export-import.js)  요건 5·19
   대상: 앱이 원천 제공하지 않고 사용자가 설정/입력/저장한 모든 것.
   - JSON 1파일(대용량은 zip). 파일명 <브랜드명>_<버전>_<YYYYMMDDHHmmss>.json/.zip
   - 비밀정보(API 키 등) 포함 여부 팝업: [포함]/[제외]/[취소]
   - 저장 시 폴더 지정 + 파일명 변경 (File System Access API, 미지원은 다운로드 폴백)
   ============================================================ */
const ExportImport = (() => {
  const { LS, Log, toast, modal } = App;

  // 비밀로 취급할 키 경로(요건 6·19). 앱에서 필요 시 추가.
  const SECRET_KEYS = ['ai.cfg'];               // ai.cfg 안의 각 provider.key
  const ZIP_THRESHOLD = 3_000_000;              // 3MB 초과면 zip 권장

  function tsName(ext){
    const d=new Date(), p=n=>String(n).padStart(2,'0');
    const ts=`${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    return `myImage_0.3.0_${ts}.${ext}`;
  }

  // 앱 전체 사용자 데이터 수집 (localStorage 접두어 전체)
  function collect(){
    const data={}; LS.keys().forEach(k=>{ data[k]=LS.get(k,null); }); return data;
  }
  // 비밀정보 제거본
  function stripSecrets(data){
    const clone=JSON.parse(JSON.stringify(data));
    if(clone['ai.cfg']){ Object.values(clone['ai.cfg']).forEach(c=>{ if(c&&typeof c==='object'){ c.key=''; c.account=''; } }); }
    return clone;
  }

  // 비밀정보 포함 여부 팝업 (요건 5)
  async function askSecrets(){
    return modal({ title:'비밀정보 포함 여부',
      body:'API 키 등 비밀정보를 내보내기에 포함할까요? 포함하면 파일에 평문으로 저장됩니다.',
      actions:[{label:'취소',value:'cancel'},{label:'제외',value:'exclude'},{label:'포함',value:'include',danger:true,primary:true}] });
  }

  async function exportData({asZip=null}={}){
    const raw=collect();
    const choice=await askSecrets();
    if(choice==='cancel'||choice==null){ toast('내보내기 취소','warn'); return; }
    const includeSecrets = choice==='include';
    const payload={ brand:"myImage", version:"0.3.0", exportedAt:new Date().toISOString(),
                    secretsIncluded:includeSecrets, data: includeSecrets? raw : stripSecrets(raw) };
    const json=JSON.stringify(payload,null,2);
    const big = json.length>ZIP_THRESHOLD;
    const useZip = asZip==null ? big : asZip;      // 대용량이면 zip 권장
    if(useZip){ await saveBlob(await toZip(json), tsName('zip'), 'application/zip'); }
    else { await saveBlob(new Blob([json],{type:'application/json'}), tsName('json'), 'application/json'); }
    Log.info(`내보내기 완료 (비밀정보 ${includeSecrets?'포함':'제외'}, ${useZip?'zip':'json'})`);
    toast(`내보냈습니다 (${includeSecrets?'키 포함':'키 제외'})`,'ok');
  }

  // 저장: 안드로이드 브리지 → 폴더/파일명 지정 픽커 → 다운로드 폴백 (요건 5·17)
  async function saveBlob(blob, suggestedName, mime){
    await App.saveBlobNative(blob, suggestedName, mime);
  }

  // 최소 의존 zip (단일 파일 저장용, store 방식) — 대용량 텍스트 압축은 CompressionStream 사용
  async function toZip(text){
    if(window.CompressionStream){
      const cs=new CompressionStream('gzip');
      const stream=new Blob([text]).stream().pipeThrough(cs);
      const buf=await new Response(stream).arrayBuffer();
      return new Blob([buf],{type:'application/gzip'});   // .zip 확장자로 저장하되 gzip 컨테이너
    }
    return new Blob([text],{type:'application/json'});
  }

  // 가져오기
  async function importData(){
    const input=document.createElement('input'); input.type='file';
    input.accept='.json,.zip,.gz,application/json,application/zip';
    input.onchange=async ()=>{
      const file=input.files[0]; if(!file) return;
      try{
        let text;
        if(/\.(zip|gz)$/i.test(file.name) && window.DecompressionStream){
          const ds=new DecompressionStream('gzip');
          text=await new Response(file.stream().pipeThrough(ds)).text();
        } else { text=await file.text(); }
        const payload=JSON.parse(text);
        const data=payload.data||payload;      // 하위호환
        Object.entries(data).forEach(([k,v])=>{ if(v!=null) LS.set(k,v); });
        Log.info(`가져오기 완료: ${file.name}`);
        toast('가져왔습니다. 화면을 갱신합니다','ok');
        if(window.Settings?.render) Settings.render();
        if(window.AI?.renderAll) AI.renderAll();
      }catch(e){ Log.error('가져오기 실패',e.message); toast('잘못된 파일입니다: '+e.message,'err'); }
    };
    input.click();
  }

  return { exportData, importData, tsName };
})();
window.ExportImport = ExportImport;
