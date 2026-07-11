/* ============================================================
   myImage — 이미지 변환 코어 (converter.js)
   선명도 유지 리사이즈 + 형식 변환 (PNG / JPEG / WebP)
   - 고품질 단계 축소(절반씩 다운스케일 → 최종 목표 크기) + 언샤프 마스크
   - EXIF 방향 자동 보정, JPEG는 흰색 배경으로 평탄화
   - 모든 처리는 기기 내(Canvas)에서만 수행 — 외부 전송 없음 (요건 19)
   - 일괄 변환은 App.TaskQueue 로 등록 → 종료 확인 팝업에 건수 반영 (요건 15·9)
   - 저장 전 Storage.quotaGuard/register (요건 16·17)
   ============================================================ */
const ImageConv = (() => {
  const { LS, Log, toast, fmtNum } = App;

  /* ---------- 옵션 (localStorage 유지) ---------- */
  const DEF = { format:'png', mode:'maxdim', maxDim:1280, percent:50, quality:90, sharpen:true, rawAutoTone:true };
  const opts = Object.assign({}, DEF, LS.get('conv.opts', {}));
  const saveOpts = () => LS.set('conv.opts', opts);

  let selected = [];   // 선택된 File[]
  let results  = [];   // {name, blob, url, ow, oh, w, h, origSize, newSize}
  let running  = false;

  /* ---------- 디코드 (EXIF 방향 보정) ---------- */
  async function decode(file){
    // DNG/TIFF(RAW 계열): 브라우저 직접 디코드 불가 → 내장 JPEG 미리보기 추출
    if(/\.(dng|tiff?)$/i.test(file.name) || /dng|tiff/i.test(file.type||'')){
      return decodeRawPreview(file);
    }
    try { return await createImageBitmap(file, { imageOrientation:'from-image' }); }
    catch(e){
      // 일반 디코드 실패 시에도 내장 미리보기 추출을 한 번 더 시도(RAW 계열 대비)
      try { return await decodeRawPreview(file); } catch(_){}
      return htmlImgDecode(file);
    }
  }
  function htmlImgDecode(file){
    return new Promise((res, rej)=>{
      const img = new Image();
      img.onload  = () => res(img);
      img.onerror = () => rej(new Error('이미지 디코드 실패'));
      img.src = URL.createObjectURL(file);
    });
  }

  /* ---------- DNG/TIFF 디코드 → dng-raw.js 위임 ----------
     1) 내장 JPEG 미리보기 → 2) 무압축 RGB 미리보기 → 3) CFA RAW 직접 디모자이크
     실패 시 IFD 구조 진단이 오류 메시지에 포함된다. */
  async function decodeRawPreview(file){
    return DngRaw.decode(file, msg => Log.info(msg), { autoTone: opts.rawAutoTone !== false });
  }

  /* ---------- 목표 크기 계산 ---------- */
  function targetSize(w, h){
    if(opts.mode === 'percent'){
      const s = Math.max(1, Math.min(100, Number(opts.percent)||DEF.percent)) / 100;
      return [Math.max(1, Math.round(w*s)), Math.max(1, Math.round(h*s))];
    }
    if(opts.mode === 'maxdim'){
      const m = Math.max(16, Number(opts.maxDim)||DEF.maxDim);
      if(Math.max(w, h) <= m) return [w, h];        // 확대는 하지 않음(선명도 보호)
      const s = m / Math.max(w, h);
      return [Math.max(1, Math.round(w*s)), Math.max(1, Math.round(h*s))];
    }
    return [w, h];                                   // original: 형식만 변환
  }

  /* ---------- 고품질 단계 축소 (선명도 유지 핵심) ----------
     한 번에 크게 줄이면 디테일이 뭉개지므로, 목표의 2배 크기까지
     절반씩 줄인 뒤(각 단계 bicubic 'high') 마지막 1회로 목표 크기에 안착. */
  function stepDownscale(src, sw, sh, tw, th){
    let cw = sw, ch = sh, cur = src;
    while(cw * 0.5 > tw && ch * 0.5 > th){
      const nw = Math.max(tw, Math.round(cw/2)), nh = Math.max(th, Math.round(ch/2));
      const c = document.createElement('canvas'); c.width = nw; c.height = nh;
      const x = c.getContext('2d');
      x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
      x.drawImage(cur, 0, 0, cw, ch, 0, 0, nw, nh);
      cur = c; cw = nw; ch = nh;
    }
    const out = document.createElement('canvas'); out.width = tw; out.height = th;
    const x = out.getContext('2d');
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(cur, 0, 0, cw, ch, 0, 0, tw, th);
    return out;
  }

  /* ---------- 라이트 언샤프 마스크 (축소 후 미세 선명화) ---------- */
  function unsharp(canvas, amount = 0.35){
    const w = canvas.width, h = canvas.height;
    if(w < 3 || h < 3 || w*h > 16_777_216) return canvas;   // 초대형은 건너뜀(메모리 보호)
    const x = canvas.getContext('2d');
    const img = x.getImageData(0, 0, w, h), d = img.data;
    const src = new Uint8ClampedArray(d);                    // 원본 스냅샷
    const rowBytes = w * 4;
    for(let y = 1; y < h - 1; y++){
      let i = (y*w + 1) * 4;
      for(let xx = 1; xx < w - 1; xx++, i += 4){
        for(let c = 0; c < 3; c++){
          const p = i + c;
          const lap = 4*src[p] - src[p-4] - src[p+4] - src[p-rowBytes] - src[p+rowBytes];
          d[p] = src[p] + amount * lap;                       // Uint8Clamped가 0~255 클램프
        }
      }
    }
    x.putImageData(img, 0, 0);
    return canvas;
  }

  /* ---------- 인코딩 ---------- */
  function mime(){ return opts.format==='png' ? 'image/png' : opts.format==='webp' ? 'image/webp' : 'image/jpeg'; }
  function ext(){ return opts.format==='jpeg' ? 'jpg' : opts.format; }
  function encode(canvas){
    const q = Math.max(1, Math.min(100, Number(opts.quality)||DEF.quality)) / 100;
    return new Promise((res, rej)=>canvas.toBlob(
      b => b ? res(b) : rej(new Error('인코딩 실패: '+mime())), mime(), q));
  }

  /* ---------- 1장 변환 ---------- */
  async function convertOne(file){
    const bmp = await decode(file);
    const ow = bmp.width || bmp.naturalWidth, oh = bmp.height || bmp.naturalHeight;
    const [tw, th] = targetSize(ow, oh);
    let canvas = stepDownscale(bmp, ow, oh, tw, th);
    if(bmp.close) bmp.close();
    if(opts.sharpen && (tw < ow || th < oh)) canvas = unsharp(canvas);
    if(opts.format === 'jpeg'){                                // 투명 → 흰색 평탄화
      const f = document.createElement('canvas'); f.width = tw; f.height = th;
      const x = f.getContext('2d'); x.fillStyle = '#FFFFFF'; x.fillRect(0, 0, tw, th);
      x.drawImage(canvas, 0, 0); canvas = f;
    }
    const blob = await encode(canvas);
    const base = file.name.replace(/\.[^.]+$/, '');
    const name = `${base}_${tw}x${th}.${ext()}`;
    return { name, blob, url: URL.createObjectURL(blob),
             ow, oh, w: tw, h: th, origSize: file.size, newSize: blob.size };
  }

  /* ---------- 일괄 변환 (요건 15: TaskQueue 등록) ---------- */
  function startBatch(){
    if(running){ toast('이미 변환이 진행 중입니다', 'warn'); return; }
    if(!selected.length){ toast('먼저 이미지를 선택하세요', 'warn'); return; }
    const files = selected.slice();
    running = true; setProgress(0, files.length, '준비 중…');
    App.TaskQueue.add(async ()=>{
      let ok = 0, fail = 0;
      for(let i = 0; i < files.length; i++){
        const f = files[i];
        setProgress(i, files.length, `변환 중: ${f.name}`);
        try{
          const r = await convertOne(f);
          results.push(r); renderResultItem(r); ok++;
          Log.info(`변환 완료 ${f.name} → ${r.name} (${fmtNum(Math.round(f.size/1024))}KB→${fmtNum(Math.round(r.newSize/1024))}KB)`);
        }catch(e){
          fail++; Log.error(`변환 실패 ${f.name}: ${e.message}`);
        }
        await new Promise(r=>setTimeout(r, 0));               // UI 양보
      }
      running = false;
      setProgress(files.length, files.length, `완료 — 성공 ${fmtNum(ok)}장 · 실패 ${fmtNum(fail)}장`);
      toast(fail ? `변환 완료(실패 ${fmtNum(fail)}장 포함)` : `${fmtNum(ok)}장 변환 완료`, fail ? 'warn' : 'ok');
      document.getElementById('resultCard').hidden = results.length === 0;
    }, { label: `이미지 변환 ${files.length}장` });
  }

  /* ---------- 저장 (폴더/파일명 지정 가능, 요건 5·17) ---------- */
  async function saveAs(blob, suggestedName, mimeType){
    if(window.Storage && !(await Storage.register({ name: suggestedName, size: blob.size }))) return false; // 요건 16
    const ok = await App.saveBlobNative(blob, suggestedName, mimeType);
    if(!ok) toast('저장하지 못했습니다: ' + suggestedName, 'err');
    return ok;
  }

  /* ---------- ZIP(무압축 store — 이미지가 이미 압축됨) ---------- */
  const crcTable = (()=>{ const t = new Uint32Array(256);
    for(let n = 0; n < 256; n++){ let c = n;
      for(let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c; } return t; })();
  function crc32(u8){ let c = ~0;
    for(let i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (~c) >>> 0; }
  function dosDT(d){ return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: (((d.getFullYear() - 1980) & 0x7F) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() }; }
  async function buildZip(items){
    const enc = new TextEncoder(); const parts = [], central = [];
    let offset = 0; const dt = dosDT(new Date());
    for(const it of items){
      const data = new Uint8Array(await it.blob.arrayBuffer());
      const nm = enc.encode(it.name); const crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
      lh.setUint16(8, 0, true); lh.setUint16(10, dt.time, true); lh.setUint16(12, dt.date, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
      lh.setUint16(26, nm.length, true); lh.setUint16(28, 0, true);
      parts.push(lh.buffer, nm, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
      ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
      ch.setUint16(12, dt.time, true); ch.setUint16(14, dt.date, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
      ch.setUint16(28, nm.length, true); ch.setUint32(42, offset, true);
      central.push(ch.buffer, nm);
      offset += 30 + nm.length + data.length;
    }
    let cdSize = 0; central.forEach(b => cdSize += b.byteLength);
    const eocd = new DataView(new ArrayBuffer(22));
    eocd.setUint32(0, 0x06054b50, true);
    eocd.setUint16(8, items.length, true); eocd.setUint16(10, items.length, true);
    eocd.setUint32(12, cdSize, true); eocd.setUint32(16, offset, true);
    return new Blob([...parts, ...central, eocd.buffer], { type: 'application/zip' });
  }

  async function saveAllZip(){
    if(!results.length){ toast('저장할 결과가 없습니다', 'warn'); return; }
    toast('ZIP 생성 중…', 'ok');
    try{
      const zip = await buildZip(results);
      const name = window.ExportImport ? ExportImport.tsName('zip') : `myImage_0.3.0.zip`;
      if(await saveAs(zip, name, 'application/zip')){
        Log.info(`전체 ZIP 저장 ${name} (${fmtNum(Math.round(zip.size/1024))}KB, ${fmtNum(results.length)}장)`);
        toast(`ZIP 저장 완료 (${fmtNum(results.length)}장)`, 'ok');
      }
    }catch(e){ Log.error('ZIP 저장 실패: ' + e.message); toast('ZIP 저장 실패: ' + e.message, 'err'); }
  }

  /* ---------- UI ---------- */
  const $ = id => document.getElementById(id);
  function setProgress(done, total, msg){
    const wrap = $('convProgress'), bar = $('convBar'), st = $('convStatus');
    if(!wrap) return;
    wrap.hidden = false;
    bar.style.width = total ? Math.round(done / total * 100) + '%' : '0%';
    st.textContent = `${msg}  (${fmtNum(done)}/${fmtNum(total)})`;
  }
  function kb(n){ return fmtNum(Math.max(1, Math.round(n/1024))); }

  function renderResultItem(r){
    $('resultCard').hidden = false;
    const li = document.createElement('div'); li.className = 'result-item';
    const savePct = r.origSize > 0 ? Math.round((1 - r.newSize / r.origSize) * 100) : 0;
    const pctTxt = savePct >= 0 ? `${fmtNum(savePct)}% 절감` : `${fmtNum(-savePct)}% 증가`;
    li.innerHTML =
      `<img class="result-item__thumb" alt="">
       <div class="result-item__meta">
         <div class="result-item__name"></div>
         <div class="hint">${fmtNum(r.ow)}×${fmtNum(r.oh)} → ${fmtNum(r.w)}×${fmtNum(r.h)} · ${kb(r.origSize)}KB → ${kb(r.newSize)}KB (${pctTxt})</div>
       </div>
       <button class="btn btn--icon" aria-label="저장">
         <svg class="icon" viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>
       </button>`;
    li.querySelector('img').src = r.url;
    li.querySelector('.result-item__name').textContent = r.name;
    li.querySelector('button').onclick = async ()=>{
      if(await saveAs(r.blob, r.name, mime())) toast('저장 완료: ' + r.name, 'ok');
    };
    $('resultList').appendChild(li);
  }

  function clearResults(){
    results.forEach(r => URL.revokeObjectURL(r.url));
    results = []; $('resultList').innerHTML = '';
    $('resultCard').hidden = true;
    $('convProgress').hidden = true; $('convStatus').textContent = '';
    Log.info('결과 목록 비움'); toast('결과를 비웠습니다', 'ok');
  }

  function onFilesPicked(list){
    const files = Array.from(list || []).filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|bmp|avif|dng|tiff?)$/i.test(f.name));
    if(!files.length){ toast('이미지 파일이 아닙니다', 'warn'); return; }
    selected = files;
    const total = files.reduce((s, f)=>s + f.size, 0);
    $('pickInfo').textContent = `${fmtNum(files.length)}장 선택됨 · 총 ${kb(total)}KB`;
    Log.info(`이미지 선택 ${files.length}장 (${kb(total)}KB)`);
  }

  function syncOptionUI(){
    $('optMaxDimRow').hidden  = opts.mode !== 'maxdim';
    $('optPercentRow').hidden = opts.mode !== 'percent';
    $('optQualityRow').hidden = opts.format === 'png';
  }

  function bind(){
    const drop = $('dropZone'), input = $('fileInput');
    if(!drop) return;
    drop.onclick = ()=>input.click();
    input.onchange = ()=>onFilesPicked(input.files);
    drop.ondragover = e=>{ e.preventDefault(); drop.classList.add('is-over'); };
    drop.ondragleave = ()=>drop.classList.remove('is-over');
    drop.ondrop = e=>{ e.preventDefault(); drop.classList.remove('is-over'); onFilesPicked(e.dataTransfer.files); };

    const fmt = $('optFormat'); fmt.value = opts.format;
    fmt.onchange = ()=>{ opts.format = fmt.value; saveOpts(); syncOptionUI(); };
    const mode = $('optMode'); mode.value = opts.mode;
    mode.onchange = ()=>{ opts.mode = mode.value; saveOpts(); syncOptionUI(); };

    const md = $('optMaxDim'); md.value = fmtNum(opts.maxDim); App.attachNumberComma(md);
    md.onchange = ()=>{ opts.maxDim = Number(App.unfmt(md.value)) || DEF.maxDim; saveOpts(); };
    const pc = $('optPercent'); pc.value = fmtNum(opts.percent); App.attachNumberComma(pc);
    pc.onchange = ()=>{ opts.percent = Number(App.unfmt(pc.value)) || DEF.percent; saveOpts(); };
    const q = $('optQuality'); q.value = fmtNum(opts.quality); App.attachNumberComma(q);
    q.onchange = ()=>{ opts.quality = Number(App.unfmt(q.value)) || DEF.quality; saveOpts(); };
    const sh = $('optSharpen'); sh.checked = !!opts.sharpen;
    sh.onchange = ()=>{ opts.sharpen = sh.checked; saveOpts(); };
    const rt = $('optRawTone'); rt.checked = opts.rawAutoTone !== false;
    rt.onchange = ()=>{ opts.rawAutoTone = rt.checked; saveOpts(); };

    $('btnConvert').onclick = startBatch;
    $('btnSaveAll').onclick = saveAllZip;
    $('btnClear').onclick = clearResults;
    syncOptionUI();
  }
  window.addEventListener('DOMContentLoaded', bind);

  return { startBatch, saveAllZip, clearResults, opts };
})();
window.ImageConv = ImageConv;
