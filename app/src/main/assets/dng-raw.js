/* ============================================================
   myImage — DNG/TIFF RAW 디코더 (dng-raw.js)  v0.3.0 신규
   디코드 우선순위:
     1) 내장 JPEG 미리보기 (Compression 6/7 프리뷰 IFD, JPEGInterchangeFormat)
     2) 무압축 RGB 미리보기 (comp 1, Photometric 2, 8bit)
     3) 무압축 CFA RAW 직접 디모자이크 (comp 1, Photometric 32803/34892)
        black/white 레벨 → WB(AsShotNeutral) → 바이리니어 디모자이크
        → ColorMatrix(cam→sRGB, 행 정규화) → sRGB 감마
   실패 시 IFD 구조 진단(압축·포토메트릭·크기)을 로그로 남긴다.
   전 과정 기기 내 처리 — 외부 전송 없음 (요건 19).
   ============================================================ */
const DngRaw = (() => {

  /* ================= TIFF 파서 (모든 IFD·태그 일반 판독) ================= */
  const TYPE_SIZE = {1:1, 2:1, 3:2, 4:4, 5:8, 6:1, 7:1, 8:2, 9:4, 10:8, 11:4, 12:8, 13:4};

  function parse(buf){
    if(buf.length < 8) return null;
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const le = buf[0] === 0x49 && buf[1] === 0x49;
    if(!le && !(buf[0] === 0x4D && buf[1] === 0x4D)) return null;
    const U16 = o => dv.getUint16(o, le), U32 = o => dv.getUint32(o, le);
    const I16 = o => dv.getInt16(o, le),  I32 = o => dv.getInt32(o, le);
    if(U16(2) !== 42) return null;

    function readVal(type, vo, idx){
      switch(type){
        case 1: case 7: return buf[vo + idx];
        case 3: return U16(vo + idx*2);
        case 4: case 13: return U32(vo + idx*4);
        case 5: { const n = U32(vo + idx*8), d = U32(vo + idx*8 + 4); return d ? n/d : 0; }
        case 8: return I16(vo + idx*2);
        case 9: return I32(vo + idx*4);
        case 10:{ const n = I32(vo + idx*8), d = I32(vo + idx*8 + 4); return d ? n/d : 0; }
        case 11: return dv.getFloat32(vo + idx*4, le);
        case 12: return dv.getFloat64(vo + idx*8, le);
        default: return 0;
      }
    }

    const ifds = [], seen = new Set(), queue = [U32(4)];
    while(queue.length){
      const off = queue.shift();
      if(!off || off + 2 > buf.length || seen.has(off)) continue;
      seen.add(off);
      const n = U16(off);
      if(n === 0 || n > 4096 || off + 2 + n*12 + 4 > buf.length) continue;
      const tags = new Map();
      for(let i = 0; i < n; i++){
        const e = off + 2 + i*12, tag = U16(e), type = U16(e+2), cnt = U32(e+4);
        const unit = TYPE_SIZE[type] || 4;
        const total = unit * cnt;
        const vo = total <= 4 ? e + 8 : U32(e + 8);
        if(total > 4 && vo + total > buf.length) continue;
        if(cnt > 262144 && tag !== 0xC740 && tag !== 0xC741) continue;   // 비정상 방어(옵코드 리스트 예외)
        tags.set(tag, { type, cnt, vo, total, get: idx => readVal(type, vo, idx||0) });
        if(tag === 0x014A || tag === 0x8769){                       // SubIFDs / Exif IFD
          for(let k = 0; k < cnt; k++) queue.push(readVal(type, vo, k));
        }
      }
      ifds.push({ off, tags });
      const nxt = U32(off + 2 + n*12); if(nxt) queue.push(nxt);
    }
    return { le, ifds, dv };
  }

  const T   = (ifd, tag, def) => ifd.tags.has(tag) ? ifd.tags.get(tag).get(0) : def;
  const ARR = (ifd, tag) => { const t = ifd.tags.get(tag); if(!t) return null;
    const a = new Array(t.cnt); for(let i = 0; i < t.cnt; i++) a[i] = t.get(i); return a; };

  /* ================= 1) 내장 JPEG 미리보기 ================= */
  function jpegCandidates(tif, buf){
    const out = [];
    for(const ifd of tif.ifds){
      const comp = T(ifd, 0x0103, 0);
      const so = ARR(ifd, 0x0111), sc = ARR(ifd, 0x0117);
      if((comp === 6 || comp === 7) && so && sc && so.length)
        out.push({ so, sc, len: sc.reduce((a,b)=>a+b,0), w: T(ifd, 0x0100, 0) });
      const jif = T(ifd, 0x0201, 0), jifl = T(ifd, 0x0202, 0);
      if(jif && jifl) out.push({ so:[jif], sc:[jifl], len: jifl, w: T(ifd, 0x0100, 0) });
    }
    return out.filter(c => c.so[0] > 0 && c.so[0] + 2 <= buf.length &&
                           buf[c.so[0]] === 0xFF && buf[c.so[0]+1] === 0xD8)
              .sort((a, b) => b.len - a.len);
  }
  async function tryJpeg(cands, buf){
    for(const c of cands){
      try{
        let bytes;
        if(c.so.length > 1){
          bytes = new Uint8Array(c.len); let p = 0;
          for(let k = 0; k < c.so.length; k++){ bytes.set(buf.subarray(c.so[k], c.so[k]+c.sc[k]), p); p += c.sc[k]; }
        } else bytes = buf.subarray(c.so[0], c.so[0] + c.sc[0]);
        return await createImageBitmap(new Blob([bytes], { type:'image/jpeg' }));
      }catch(e){ /* 무손실 JPEG 등 디코드 불가 → 다음 후보 */ }
    }
    return null;
  }

  /* ================= 데이터 판독 (strip/tile, 비트팩) ================= */
  // 한 IFD의 이미지 샘플 전체를 Uint16Array(w*h*spp)로 읽는다. 행은 바이트 경계 정렬.
  function readSamples(ifd, buf, tif){
    const w = T(ifd, 0x0100, 0), h = T(ifd, 0x0101, 0);
    const bps = T(ifd, 0x0102, 16), spp = T(ifd, 0x0115, 1);
    if(!w || !h) throw new Error('이미지 크기 태그 없음');
    const out = new Uint16Array(w * h * spp);
    const rowSamples = w * spp;
    const dv = tif.dv, le = tif.le;

    function readRow(byteOff, dstOff, samples){
      if(bps === 16){
        for(let i = 0; i < samples; i++) out[dstOff + i] = dv.getUint16(byteOff + i*2, le);
      } else if(bps === 8){
        for(let i = 0; i < samples; i++) out[dstOff + i] = buf[byteOff + i];
      } else {                                          // 10/12/14bit MSB-first 팩
        let acc = 0, bits = 0, p = byteOff;
        for(let i = 0; i < samples; i++){
          while(bits < bps){ acc = (acc << 8) | buf[p++]; bits += 8; }
          bits -= bps;
          out[dstOff + i] = (acc >>> bits) & ((1 << bps) - 1);
        }
      }
    }
    const rowBytes = Math.ceil(rowSamples * bps / 8);

    const to = ARR(ifd, 0x0144), tc = ARR(ifd, 0x0145);
    if(to && tc){                                       // ── 타일 ──
      const tw = T(ifd, 0x0142, w), th = T(ifd, 0x0143, h);
      const tilesX = Math.ceil(w / tw);
      const tRowBytes = Math.ceil(tw * spp * bps / 8);
      for(let t = 0; t < to.length; t++){
        const tx = (t % tilesX) * tw, ty = Math.floor(t / tilesX) * th;
        for(let r = 0; r < th; r++){
          const y = ty + r; if(y >= h) break;
          const cols = Math.min(tw, w - tx);
          // 타일 행 전체(tw)를 읽되 필요한 부분만 복사
          const tmpOff = to[t] + r * tRowBytes;
          if(tmpOff + tRowBytes > buf.length) break;
          // 임시로 타일 행을 읽어 out의 부분에 복사
          const tmp = readRowToTemp(tmpOff, tw * spp);
          out.set(tmp.subarray(0, cols * spp), (y * w + tx) * spp);
        }
      }
      function readRowToTemp(byteOff, samples){
        const tmp = new Uint16Array(samples);
        if(bps === 16){ for(let i = 0; i < samples; i++) tmp[i] = dv.getUint16(byteOff + i*2, le); }
        else if(bps === 8){ for(let i = 0; i < samples; i++) tmp[i] = buf[byteOff + i]; }
        else { let acc = 0, bits = 0, p = byteOff;
          for(let i = 0; i < samples; i++){
            while(bits < bps){ acc = (acc << 8) | buf[p++]; bits += 8; }
            bits -= bps; tmp[i] = (acc >>> bits) & ((1 << bps) - 1); } }
        return tmp;
      }
    } else {                                            // ── 스트립 ──
      const so = ARR(ifd, 0x0111), sc = ARR(ifd, 0x0117);
      if(!so) throw new Error('StripOffsets 없음');
      const rps = T(ifd, 0x0116, h);
      let y = 0;
      for(let s = 0; s < so.length && y < h; s++){
        const rows = Math.min(rps, h - y);
        for(let r = 0; r < rows; r++){
          const off = so[s] + r * rowBytes;
          if(off + rowBytes > buf.length) break;
          readRow(off, (y + r) * rowSamples, rowSamples);
        }
        y += rows;
      }
    }
    return { data: out, w, h, bps, spp };
  }

  /* ================= 2) 무압축 RGB 미리보기 ================= */
  function rgbPreviewIfd(tif){
    let best = null;
    for(const ifd of tif.ifds){
      if(T(ifd, 0x0103, 0) !== 1) continue;
      if(T(ifd, 0x0106, -1) !== 2) continue;             // Photometric RGB
      if(T(ifd, 0x0115, 1) < 3) continue;
      const w = T(ifd, 0x0100, 0);
      if(!best || w > T(best, 0x0100, 0)) best = ifd;
    }
    return best;
  }
  async function decodeRgbPreview(ifd, buf, tif){
    const { data, w, h, bps, spp } = readSamples(ifd, buf, tif);
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(w, h), d = img.data;
    const max = (1 << Math.min(bps, 16)) - 1, sc = 255 / max;
    for(let i = 0, j = 0; i < w*h; i++, j += 4){
      const s = i * spp;
      d[j]   = data[s]   * sc;
      d[j+1] = data[s+1] * sc;
      d[j+2] = data[s+2] * sc;
      d[j+3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  /* ================= 3) CFA RAW 디모자이크 ================= */
  function rawIfd(tif){
    let best = null;
    for(const ifd of tif.ifds){
      const pm = T(ifd, 0x0106, -1);
      if(pm !== 32803 && pm !== 34892) continue;         // CFA / LinearRaw
      const w = T(ifd, 0x0100, 0);
      if(!best || w > T(best, 0x0100, 0)) best = ifd;
    }
    return best;
  }

  function inv3(m){
    const [a,b,c,d,e,f,g,h,i] = m;
    const det = a*(e*i - f*h) - b*(d*i - f*g) + c*(d*h - e*g);
    if(Math.abs(det) < 1e-12) return null;
    const s = 1/det;
    return [ (e*i-f*h)*s, (c*h-b*i)*s, (b*f-c*e)*s,
             (f*g-d*i)*s, (a*i-c*g)*s, (c*d-a*f)*s,
             (d*h-e*g)*s, (b*g-a*h)*s, (a*e-b*d)*s ];
  }
  function mul3(A, B){
    const R = new Array(9);
    for(let r = 0; r < 3; r++) for(let c = 0; c < 3; c++){
      R[r*3+c] = A[r*3]*B[c] + A[r*3+1]*B[3+c] + A[r*3+2]*B[6+c];
    }
    return R;
  }
  const SRGB_FROM_XYZ = [ 3.2404542,-1.5371385,-0.4985314,
                         -0.9692660, 1.8760108, 0.0415560,
                          0.0556434,-0.2040259, 1.0572252 ];

  /* ---------- GainMap 옵코드 (렌즈 비네팅/셰이딩 보정) ----------
     OpcodeList2(0xC741)‖OpcodeList1(0xC740). 옵코드 리스트는 파일 엔디언과 무관하게 빅엔디언. */
  function readGainMaps(ifd, ifd0, buf){
    const t = ifd.tags.get(0xC741) || ifd.tags.get(0xC740) ||
              ifd0.tags.get(0xC741) || ifd0.tags.get(0xC740);
    if(!t || !t.total || t.vo + t.total > buf.length) return [];
    const dv = new DataView(buf.buffer, buf.byteOffset + t.vo, t.total);
    const maps = [];
    try{
      const n = dv.getUint32(0); let p = 4;
      for(let i = 0; i < n && p + 16 <= t.total; i++){
        const id = dv.getUint32(p), len = dv.getUint32(p + 12); p += 16;
        if(id === 9 && p + 76 <= t.total){                 // GainMap
          let q = p;
          const top = dv.getUint32(q), left = dv.getUint32(q+4);
          const bottom = dv.getUint32(q+8), right = dv.getUint32(q+12);
          const plane = dv.getUint32(q+16), planes = dv.getUint32(q+20);
          const rowPitch = dv.getUint32(q+24)||1, colPitch = dv.getUint32(q+28)||1;
          const pv = dv.getUint32(q+32), ph = dv.getUint32(q+36);
          const spacingV = dv.getFloat64(q+40), spacingH = dv.getFloat64(q+48);
          const originV = dv.getFloat64(q+56), originH = dv.getFloat64(q+64);
          const mapPlanes = dv.getUint32(q+72); q += 76;
          const cntG = pv * ph * mapPlanes;
          if(pv > 1 && ph > 1 && cntG > 0 && cntG < 1e6 && q + cntG*4 <= t.total){
            const gains = new Float32Array(cntG);
            for(let g = 0; g < cntG; g++) gains[g] = dv.getFloat32(q + g*4);
            maps.push({ top, left, bottom, right, plane, planes, rowPitch, colPitch,
                        pv, ph, spacingV: spacingV||1, spacingH: spacingH||1,
                        originV, originH, mapPlanes, gains });
          }
        }
        p += len;
      }
    }catch(e){ return []; }
    return maps;
  }
  function makeGainSampler(maps, w, h){
    if(!maps.length) return null;
    return (x, y) => {
      for(const m of maps){
        if(y < m.top || y >= m.bottom || x < m.left || x >= m.right) continue;
        if(((y - m.top) % m.rowPitch) || ((x - m.left) % m.colPitch)) continue;
        let fv = (y / Math.max(1, h - 1) - m.originV) / m.spacingV;
        let fu = (x / Math.max(1, w - 1) - m.originH) / m.spacingH;
        fv = Math.min(m.pv - 1, Math.max(0, fv));
        fu = Math.min(m.ph - 1, Math.max(0, fu));
        const v0 = fv | 0, u0 = fu | 0;
        const v1 = Math.min(m.pv - 1, v0 + 1), u1 = Math.min(m.ph - 1, u0 + 1);
        const dv2 = fv - v0, du = fu - u0, P = m.mapPlanes, g = m.gains;
        const G = (vv, uu) => g[(vv * m.ph + uu) * P];
        return G(v0,u0)*(1-dv2)*(1-du) + G(v0,u1)*(1-dv2)*du + G(v1,u0)*dv2*(1-du) + G(v1,u1)*dv2*du;
      }
      return 1;
    };
  }

  async function demosaicCfa(ifd, buf, tif, log, opt){
    const pm = T(ifd, 0x0106, 32803);
    const comp = T(ifd, 0x0103, 1);
    if(comp !== 1) throw new Error(`RAW 압축 방식 ${comp} 미지원(무압축(1)만 직접 디코드 가능)`);
    const { data: raw0, w: w0, h: h0, bps, spp } = readSamples(ifd, buf, tif);
    if(spp !== 1 && pm === 32803) throw new Error('CFA인데 SamplesPerPixel≠1');

    // ActiveArea(top,left,bottom,right) 반영
    const aa = ARR(ifd, 0xC68D);
    let ax = 0, ay = 0, w = w0, h = h0;
    if(aa && aa.length === 4){
      ay = aa[0]; ax = aa[1]; h = Math.min(h0, aa[2]) - ay; w = Math.min(w0, aa[3]) - ax;
      if(w <= 0 || h <= 0){ ax = ay = 0; w = w0; h = h0; }
    }
    const at = (x, y) => raw0[(y + ay) * w0 + (x + ax)];

    // 블랙/화이트 레벨
    const blArr = ARR(ifd, 0xC61A);
    const black = blArr ? blArr.reduce((a,b)=>a+b,0) / blArr.length : 0;
    const white = T(ifd, 0xC61D, (1 << Math.min(bps,16)) - 1);
    const range = Math.max(1, white - black);
    // 정규화 LUT (0..white → 0..1)
    const lutN = new Float32Array(65536);
    for(let v = 0; v < 65536; v++) lutN[v] = Math.min(1, Math.max(0, (v - black) / range));

    // 화이트밸런스: AsShotNeutral (cam 중립값의 역수, G=1 정규화)
    let ifd0 = tif.ifds[0];
    const neutral = ARR(ifd, 0xC628) || ARR(ifd0, 0xC628) || [1,1,1];
    let gR = 1/(neutral[0]||1), gG = 1/(neutral[1]||1), gB = 1/(neutral[2]||1);
    const gN = gG; gR /= gN; gG = 1; gB /= gN;

    // 색행렬: cam→sRGB = sRGB_from_XYZ × inv(ColorMatrix2||1), 행 정규화(백색 보존)
    const cm = ARR(ifd, 0xC622) || ARR(ifd0, 0xC622) || ARR(ifd, 0xC621) || ARR(ifd0, 0xC621);
    let M = null;
    if(cm && cm.length === 9){
      const invCm = inv3(cm);
      if(invCm){
        M = mul3(SRGB_FROM_XYZ, invCm);
        for(let r = 0; r < 3; r++){
          const s = M[r*3] + M[r*3+1] + M[r*3+2];
          if(Math.abs(s) > 1e-6){ M[r*3] /= s; M[r*3+1] /= s; M[r*3+2] /= s; }
        }
      }
    }

    // CFA 패턴 (기본 RGGB)
    let pat = [0,1,1,2], pw = 2, ph = 2;
    const dim = ARR(ifd, 0x828D), cfap = ARR(ifd, 0x828E);
    if(dim && dim.length === 2 && cfap && cfap.length === dim[0]*dim[1]){ ph = dim[0]; pw = dim[1]; pat = cfap; }
    const colorAt = (x, y) => pat[((y % ph) * pw) + (x % pw)];

    // GainMap(비네팅/셰이딩 보정) — 정규화 직후 원시값에 곱한다
    const gmMaps = readGainMaps(ifd, ifd0, buf);
    const gmAt = makeGainSampler(gmMaps, w, h);
    const V = gmAt ? ((x, y) => lutN[at(x, y)] * gmAt(x, y))
                   : ((x, y) => lutN[at(x, y)]);

    // BaselineExposure + 자동 레벨/미드톤 (G채널 서브샘플 히스토그램)
    const bexp = T(ifd, 0xC62A, T(ifd0, 0xC62A, 0)) || 0;
    const baseGain = Math.pow(2, Math.max(-2, Math.min(4, bexp)));
    let expGain = baseGain, midGamma = 1;
    if(!opt || opt.autoTone !== false){
      const lum = [];
      // 패턴에서 G 사이트 오프셋을 찾아 샘플 (짝수 스텝이 전부 R/B만 짚는 문제 방지)
      let gx = 0, gy = 0;
      outer: for(let py = 0; py < ph; py++) for(let px = 0; px < pw; px++){
        if(pat[py*pw + px] === 1){ gy = py; gx = px; break outer; }
      }
      const step = Math.max(1, Math.round(Math.max(w, h) / 256)) * ph;   // CFA 주기 배수
      for(let y = gy; y < h; y += step) for(let x = gx; x < w; x += step){
        lum.push(V(x, y));
      }
      lum.sort((a, b) => a - b);
      if(lum.length > 200){
        const p50  = lum[(lum.length * 0.50) | 0];
        const p995 = lum[(lum.length * 0.995) | 0];
        // 하이라이트(99.5%) → 0.92 매핑 (문서 촬영 시 종이가 흰색이 되도록). 기준노출과 큰 쪽 채택.
        const autoGain = 0.92 / Math.max(p995, 1e-4);
        expGain = Math.min(8, Math.max(0.7, Math.max(baseGain, autoGain)));
        const m = Math.min(0.9, Math.max(1e-3, p50 * expGain));
        if(m < 0.18) midGamma = Math.max(0.45, Math.log(0.18) / Math.log(m));   // 어두운 미드톤 끌어올림
      }
    }

    // 최종 인코딩 LUT: v(0..1) → 노출·미드톤 감마·sRGB 감마 결합
    const lutG = new Uint8ClampedArray(4096);
    for(let i = 0; i < 4096; i++){
      let l = Math.min(1, (i / 4095) * expGain);
      if(midGamma !== 1) l = Math.pow(l, midGamma);
      lutG[i] = 255 * (l <= 0.0031308 ? 12.92*l : 1.055*Math.pow(l, 1/2.4) - 0.055);
    }
    const gamma = v => lutG[Math.min(4095, Math.max(0, (v*4095)|0))];

    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(w, h), out = img.data;

    const isLinear = (pm === 34892 && spp >= 3);
    const CL = (x, lo, hi) => x < lo ? lo : x > hi ? hi : x;

    for(let y = 0; y < h; y++){
      const ym = y > 0 ? y-1 : y+1, yp = y < h-1 ? y+1 : y-1;   // 반사 — CFA 패리티 유지
      for(let x = 0; x < w; x++){
        let r, g, b;
        if(isLinear){
          const s = ((y + ay) * w0 + (x + ax)) * spp;
          r = lutN[raw0[s]]; g = lutN[raw0[s+1]]; b = lutN[raw0[s+2]];
        } else {
          const xm = x > 0 ? x-1 : x+1, xp = x < w-1 ? x+1 : x-1;
          const c = colorAt(x, y), v = V(x, y);
          if(c === 1){                                    // G 픽셀
            g = v;
            const cL = colorAt(xm, y);                    // 좌우 이웃 색으로 행 종류 판별
            const hAvg = (V(xm,y) + V(xp,y)) / 2;
            const vAvg = (V(x,ym) + V(x,yp)) / 2;
            if(cL === 0){ r = hAvg; b = vAvg; } else { b = hAvg; r = vAvg; }
          } else {
            const same = v;
            g = (V(xm,y) + V(xp,y) + V(x,ym) + V(x,yp)) / 4;
            const diag = (V(xm,ym) + V(xp,ym) + V(xm,yp) + V(xp,yp)) / 4;
            if(c === 0){ r = same; b = diag; } else { b = same; r = diag; }
          }
        }
        // WB → 색행렬 → 감마
        r = CL(r*gR, 0, 1); g = CL(g*gG, 0, 1); b = CL(b*gB, 0, 1);
        let R = r, G = g, B = b;
        if(M){
          R = CL(M[0]*r + M[1]*g + M[2]*b, 0, 1);
          G = CL(M[3]*r + M[4]*g + M[5]*b, 0, 1);
          B = CL(M[6]*r + M[7]*g + M[8]*b, 0, 1);
        }
        const j = (y*w + x) * 4;
        out[j] = gamma(R); out[j+1] = gamma(G); out[j+2] = gamma(B); out[j+3] = 255;
      }
      if((y & 255) === 255) await new Promise(res => setTimeout(res, 0));   // UI 양보
    }
    ctx.putImageData(img, 0, 0);

    // DefaultCrop (마스크 영역 제거)
    const co = ARR(ifd, 0xC61F), cs = ARR(ifd, 0xC620);
    let final = canvas;
    if(co && cs && cs[0] > 0 && cs[1] > 0 && (co[0] || co[1] || cs[0] < w || cs[1] < h)){
      const c2 = document.createElement('canvas');
      c2.width = Math.min(cs[0], w - co[0]); c2.height = Math.min(cs[1], h - co[1]);
      c2.getContext('2d').drawImage(canvas, co[0], co[1], c2.width, c2.height, 0, 0, c2.width, c2.height);
      final = c2;
    }

    // Orientation (1/3/6/8)
    const ori = T(ifd, 0x0112, T(ifd0, 0x0112, 1));
    if(ori === 3 || ori === 6 || ori === 8){
      const rot = document.createElement('canvas');
      const fw = final.width, fh = final.height;
      if(ori === 3){ rot.width = fw; rot.height = fh; }
      else { rot.width = fh; rot.height = fw; }
      const rc = rot.getContext('2d');
      if(ori === 3){ rc.translate(fw, fh); rc.rotate(Math.PI); }
      else if(ori === 6){ rc.translate(fh, 0); rc.rotate(Math.PI/2); }
      else { rc.translate(0, fw); rc.rotate(-Math.PI/2); }
      rc.drawImage(final, 0, 0);
      final = rot;
    }
    if(log) log(`RAW 디모자이크 완료 ${final.width}×${final.height} (bps ${bps}, black ${Math.round(black)}, white ${white}${M?', 색행렬':''}${gmMaps.length?`, 비네팅보정 ${gmMaps.length}맵`:''}, 노출 ×${expGain.toFixed(2)}${midGamma!==1?`, 미드톤 γ${midGamma.toFixed(2)}`:''})`);
    return final;
  }

  /* ================= 진단 (실패 시 원인 파악용) ================= */
  function diagnose(tif){
    return tif.ifds.map((ifd, i) =>
      `IFD${i}: ${T(ifd,0x0100,'?')}×${T(ifd,0x0101,'?')} comp=${T(ifd,0x0103,'?')} pm=${T(ifd,0x0106,'?')} bps=${T(ifd,0x0102,'?')} spp=${T(ifd,0x0115,'?')}`
    ).join(' | ');
  }

  /* ================= 진입점 ================= */
  async function decode(file, log, opt){
    const buf = new Uint8Array(await file.arrayBuffer());
    const tif = parse(buf);
    if(!tif || !tif.ifds.length) throw new Error('TIFF/DNG 구조를 읽을 수 없습니다');

    // 1) 내장 JPEG 미리보기 (가장 빠르고 화질 좋음)
    const jc = jpegCandidates(tif, buf);
    if(jc.length){
      const bmp = await tryJpeg(jc, buf);
      if(bmp){ if(log) log(`RAW 내장 미리보기 사용: ${file.name} → ${bmp.width}×${bmp.height}`); return bmp; }
    }
    // 2) 무압축 RGB 미리보기
    const rp = rgbPreviewIfd(tif);
    if(rp && T(rp, 0x0100, 0) >= 512){
      try{
        const c = await decodeRgbPreview(rp, buf, tif);
        if(log) log(`RAW RGB 미리보기 사용: ${file.name} → ${c.width}×${c.height}`);
        return c;
      }catch(e){ if(log) log('RGB 미리보기 실패: ' + e.message); }
    }
    // 3) CFA RAW 직접 디모자이크
    const ri = rawIfd(tif);
    if(ri){
      try{ return await demosaicCfa(ri, buf, tif, log, opt); }
      catch(e){ throw new Error(`RAW 디코드 실패(${e.message}) · 구조: ${diagnose(tif)}`); }
    }
    throw new Error('디코드 가능한 IFD 없음 · 구조: ' + diagnose(tif));
  }

  return { decode, parse, diagnose };
})();
window.DngRaw = DngRaw;
