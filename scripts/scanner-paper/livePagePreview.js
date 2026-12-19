import {detailWidth,detailHeight,inkMap,changedField} from './pageChange.js';

// The video and shutter use the same unmirrored, upright pixels. Keep only one
// inference in flight, and invalidate it as soon as the phone or page moves.
const cadence = 130;
const confirmationCadence = 65;
const clearPageHoldMs = 300;
const clearPageWarmupMs = 455;
const minimumSettleMs = 90;
const repeatedFrameSettleMs = 225;
const maxAge = 850;
const briefMissMs = 400;
const probeWidth = 24;
const probeHeight = 32;

function sceneChanged(a, b) {
  if (!a || !b || a.length !== b.length) return true;
  let sum = 0, changed = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = Math.abs(a[i] - b[i]);
    sum += diff;
    if (diff > 25) changed++;
  }
  return sum / a.length > 12 || changed / a.length > .13;
}

// Compare print on the paper, independent of where the phone put it in view.
// The coarse scene probe is suitable for motion, but two successive BOLs
// can have the same brightness and margins and entirely different barcodes.
const printWidth = 128, printHeight = 160;
function samplePrint(image, corners, detail=false) {
  const columns=detail?detailWidth:printWidth,rows=detail?detailHeight:printHeight;
  const {width, height, data} = image;
  const [tl, tr, br, bl] = corners;
  const values = new Uint8Array(columns*rows);
  // Map the unit square back onto the perspective of the observed paper.
  const ax = tr.x - br.x, ay = tr.y - br.y;
  const bx = bl.x - br.x, by = bl.y - br.y;
  const cx = tl.x - tr.x + br.x - bl.x, cy = tl.y - tr.y + br.y - bl.y;
  const determinant = ax*by - ay*bx;
  const g = (cx*by - cy*bx)/determinant, h = (ax*cy - ay*cx)/determinant;
  const ux = tr.x*(1+g) - tl.x, uy = tr.y*(1+g) - tl.y;
  const vx = bl.x*(1+h) - tl.x, vy = bl.y*(1+h) - tl.y;
  for (let y = 0; y < rows; y++) {
    const v = .04 + .92*(y+.5)/rows;
    for (let x = 0; x < columns; x++) {
      const u = .04 + .92*(x+.5)/columns;
      const divisor = 1 + g*u + h*v;
      const sx=(tl.x+ux*u+vx*v)*(width-1)/divisor,sy=(tl.y+uy*u+vy*v)*(height-1)/divisor;
      if(detail){
        const ix=Math.min(width-2,Math.max(0,Math.floor(sx))),iy=Math.min(height-2,Math.max(0,Math.floor(sy)));
        const k=(iy*width+ix)*4, l=k+width*4, dx=sx-ix,dy=sy-iy;
        // Bilinear green samples keep small digits legible without aliasing.
        values[y*columns+x]=(data[k+1]*(1-dx)+data[k+5]*dx)*(1-dy)+(data[l+1]*(1-dx)+data[l+5]*dx)*dy;
        continue;
      }
      const px=Math.min(width-2, Math.max(1,Math.round(sx)));
      const py=Math.min(height-2, Math.max(1,Math.round(sy)));
      let light = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const index = 4*((py+j)*width+px+i);
        light += data[index] + 2*data[index+1] + data[index+2];
      }
      values[y*printWidth+x] = light/36;
    }
  }
  return values;
}

// Hand movement can shift letters inside a tile while the broad pattern of
// printed and blank areas remains the same. Use that pattern only when the
// fine-print comparison has too little registration to identify local edits.
function samePrintLayout(before,after) {
  let count=0, sumA=0, sumB=0, squareA=0, squareB=0, cross=0;
  for (let y=0; y<printHeight; y+=8) for (let x=0; x<printWidth; x+=8) {
    let oldSum=0, newSum=0, oldSquares=0, newSquares=0;
    for (let j=0; j<8; j++) for (let i=0; i<8; i++) {
      const pos=(y+j)*printWidth+x+i, old=before[pos], current=after[pos];
      oldSum+=old; newSum+=current;
      oldSquares+=old*old; newSquares+=current*current;
    }
    const a=Math.sqrt(Math.max(0,oldSquares/64-(oldSum/64)**2));
    const b=Math.sqrt(Math.max(0,newSquares/64-(newSum/64)**2));
    count++; sumA+=a; sumB+=b; squareA+=a*a; squareB+=b*b; cross+=a*b;
  }
  const covariance=cross-sumA*sumB/count;
  const norm=Math.sqrt(Math.max(0,squareA-sumA**2/count)*Math.max(0,squareB-sumB**2/count));
  return norm>0 && covariance>=.74*norm;
}

const matchOffsets = [0, -1, 1, -2, 2];
function printChanged(before, after) {
  // Permit small registration errors and exposure shifts in each print patch.
  // Sparse edits (e.g. a signature) need matching texture elsewhere on the sheet.
  let changed = 0, edited = 0, textured = 0, aligned = 0;
  let registered = 0, localEdits = 0;
  for (let y = 3; y < printHeight - 9; y += 8) {
    for (let x = 3; x < printWidth - 9; x += 8) {
      let total = 0, squares = 0;
      for (let j = 0; j < 8; j += 2) for (let i = 0; i < 8; i += 2) {
        const value=after[(y+j)*printWidth+x+i];
        total += value;
        squares += value*value;
      }
      const variance = Math.max(0, squares/16 - (total/16)**2);
      const matchLimit = Math.max(9, .14**2*variance);
      let best = Infinity;
      for (const dy of matchOffsets) {
        for (const dx of matchOffsets) {
          let totalDiff = 0, squareDiff = 0;
          for (let j = 0; j < 8; j += 2) for (let i = 0; i < 8; i += 2) {
            const pos = (y+j)*printWidth+x+i;
            const diff = after[pos]-before[pos+dy*printWidth+dx];
            totalDiff += diff;
            squareDiff += diff*diff;
          }
          const difference = squareDiff/16 - (totalDiff/16)**2;
          if (dx === 0 && dy === 0 && variance >= 144) {
            if (difference <= 4) registered++;
            if (difference > 225) localEdits++;
          }
          best = Math.min(best, difference);
          if (best <= matchLimit) break;
        }
        if (best <= matchLimit) break;
      }
      if (best > Math.max(225, .65**2*variance)) changed++;
      if (best > Math.max(100, .45**2*variance)) edited++;
      if (variance >= 144) {
        textured++;
        if (best <= matchLimit) aligned++;
      }
    }
  }
  // An exactly registered form can have a tiny barcode whose new bars match
  // neighboring old bars. Trust the unshifted location when the print across
  // nearly the whole page agrees within two gray levels.
  if (registered >= 20 && registered >= textured*.88 && localEdits >= 4) return true;
  if (edited >= 4 && aligned >= 8 && aligned >= textured*.30) return true;
  if (changed<5) return false;
  return aligned>=Math.max(8,textured*.22) || !samePrintLayout(before,after);
}

function smooth(current, previous) {
  if (!previous || current.some((p, i) => Math.hypot(p.x - previous[i].x, p.y - previous[i].y) > .018)) return current;
  return current.map((p, i) => ({x:p.x * .72 + previous[i].x * .28, y:p.y * .72 + previous[i].y * .28}));
}

export function guidedPageIsSharp(assessDocumentQuality, image, corners, focus) {
  const {metrics} = assessDocumentQuality(image, {corners});
  // Reuse this same paper-interior measurement. The faster shutter requires
  // distributed, high-contrast print, not merely a sharp outline.
  if (focus) focus.clearPrint = metrics.mean >= 82 && metrics.sharpness >= 210 &&
    metrics.textTileCount >= 6 && metrics.textSharpness >= 165 && metrics.edgeRatio >= .008;
  // Use the paper interior, especially text-bearing tiles. A crisp page edge
  // or the pattern on a seat can otherwise mask blurred print.
  return metrics.mean >= 64 && metrics.sharpness >= 115 && metrics.textTileCount >= 3 &&
    metrics.textSharpness >= 95 && metrics.edgeRatio >= .003;
}

const cornerDrift = (a,b) => Math.max(...a.map((p,i) => Math.hypot(p.x-b[i].x,p.y-b[i].y)));
const pageArea = corners => Math.abs(corners.reduce((area,p,i) => {
  const q = corners[(i+1)%4];
  return area + p.x*q.y - q.x*p.y;
}, 0))/2;

// A hand tremor moves the four corners together. Measure that translation
// separately from a changing crop, tilt or zoom. Reject a sustained pan
// even when its individual steps are small.
function handheldMatch(steady, frame, corners, size, sample) {
  if (Math.abs(size/steady.size-1) > .035 || cornerDrift(steady.prev,corners) > .04) return false;
  let dx = 0, dy = 0;
  for (let i=0;i<4;i++) {
    dx += (corners[i].x-steady.corners[i].x)/4;
    dy += (corners[i].y-steady.corners[i].y)/4;
  }
  const distance = Math.hypot(dx,dy);
  if (distance > .035 || corners.some((p,i) =>
    Math.hypot(p.x-steady.corners[i].x-dx,p.y-steady.corners[i].y-dy) > .022)) return false;
  const vx = dx-steady.dx, vy = dy-steady.dy;
  const aligned = vx*steady.panX+vy*steady.panY >
    .84*Math.hypot(vx,vy)*Math.hypot(steady.panX,steady.panY);
  // A short shake can include two steps in one direction before reversing.
  // Require continued movement before classifying it as a deliberate pan.
  steady.panSteps = aligned ? steady.panSteps+1 : 1;
  steady.panX = aligned ? steady.panX+vx : vx;
  steady.panY = aligned ? steady.panY+vy : vy;
  steady.dx = dx;
  steady.dy = dy;
  if (steady.panSteps>=3 && Math.hypot(steady.panX,steady.panY)>.016) return false;
  // With a dark background the page edge crossing one probe cell can
  // change the scene signature. Confirm the print in page coordinates.
  if (!sceneChanged(steady.signature,frame.signature)) return true;
  steady.print ??= samplePrint(steady.sample,steady.corners);
  const current = samplePrint(sample,corners);
  // Fine table lines can cross probe cells even on sub-percent movement.
  // Require a matching page layout, not just similar brightness, in that case.
  if (distance < .008 && !samePrintLayout(steady.print,current)) return false;
  return !printChanged(steady.print,current);
}

export function watchLivePage(video, predict, onOutline, {isSharp, onAutoCapture, previousCameraScene, assistCapture = false, holdDurationMs} = {}) {
  const small = document.createElement('canvas'), probe = document.createElement('canvas');
  probe.width = probeWidth; probe.height = probeHeight;
  const probeContext = probe.getContext('2d', {alpha:false, willReadFrequently:true});
  const smallContext = small.getContext('2d', {alpha:false, willReadFrequently:true});
  let stopped = false, timer, displayed = null, pending = null;
  let steady = null, triggered = false, comparison=null, detailCanvas;
  let previousPage = previousCameraScene, awaySince = null;
  let firstVideoAt, lastExposure;
  const requestedHold = Number(holdDurationMs);
  const customHold = Number.isFinite(requestedHold) && requestedHold > 0;
  const handheld = assistCapture && customHold && requestedHold < 700;
  const holdMs = customHold ? Math.max(handheld ? 450 : 700, Math.min(2400, requestedHold)) : previousCameraScene ? 700 : 900;
  // Fast MyLoad paperwork still requires three fresh, sharp, stable frames.
  // Only the explicitly requested short hold gets a shorter startup floor.
  const quickPaperwork = customHold && requestedHold <= 800;
  const firstHoldMs = handheld ? Math.max(700,holdMs+250) : Math.max(1100,holdMs+350);
  const warmupMs = quickPaperwork
    ? (previousCameraScene ? holdMs : firstHoldMs)
    : Math.max(previousCameraScene ? 650 : 1600, customHold ? holdMs + 800 : 0);
  let presented = 0, frameCallback;
  if (video.requestVideoFrameCallback) {
    const advanceFrame = () => {
      if (stopped) return;
      presented++;
      frameCallback = video.requestVideoFrameCallback(advanceFrame);
    };
    frameCallback = video.requestVideoFrameCallback(advanceFrame);
  }

  function signature(source) {
    probeContext.drawImage(source, 0, 0, probeWidth, probeHeight);
    const bytes = probeContext.getImageData(0, 0, probeWidth, probeHeight).data;
    const result = new Uint8Array(probeWidth * probeHeight);
    for (let i = 0; i < result.length; i++) result[i] = (bytes[i*4] + bytes[i*4+1]*2 + bytes[i*4+2]) / 4;
    // Average neighboring samples. Tiny hand movement across carpet or fine
    // print otherwise looks like a different scene even with a steady outline.
    const averaged = new Uint8Array(result.length);
    for (let y=0; y<probeHeight; y++) for (let x=0; x<probeWidth; x++) {
      const i=y*probeWidth+x;
      averaged[i]=(4*result[i] + result[y*probeWidth+Math.max(0,x-1)] +
        result[y*probeWidth+Math.min(probeWidth-1,x+1)] + result[Math.max(0,y-1)*probeWidth+x] +
        result[Math.min(probeHeight-1,y+1)*probeWidth+x])/8;
    }
    return averaged;
  }

  // Take a finer reading only at the shutter and on stable, look-alike
  // forms. The reference follows the previous scene in memory, never a draft.
  function details(corners){
    if(!handheld || Math.min(video.videoWidth,video.videoHeight)<480)return null;
    try{
      detailCanvas??=document.createElement('canvas');
      const scale=Math.min(1,1024/Math.max(video.videoWidth,video.videoHeight));
      const width=Math.round(video.videoWidth*scale),height=Math.round(video.videoHeight*scale);
      if(detailCanvas.width!==width || detailCanvas.height!==height){
        detailCanvas.width=width;detailCanvas.height=height;
      }
      const ctx=detailCanvas.getContext('2d',{alpha:false,willReadFrequently:true});
      ctx.drawImage(video,0,0,width,height);
      return inkMap(samplePrint(ctx.getImageData(0,0,width,height),corners,true));
    }catch{return null;}
  }

  // A timeout may offer confirmation, never authorize the shutter. A small
  // edit needs two sharp, fresh exposures agreeing about the same field.
  function compareSimilar(frame,corners,sharp){
    const exposure=frame.serial??frame.time;
    if(!sharp || !Number.isFinite(exposure) || comparison?.exposure===exposure){
      comparison=null;return;
    }
    if(!comparison || frame.at-comparison.last>400 ||
        cornerDrift(comparison.corners,corners)>.025 ||
        sceneChanged(comparison.signature,frame.signature)){
      comparison={corners,signature:frame.signature,start:frame.at,last:frame.at,exposure};
      steady=null;
      return;
    }
    comparison.last=frame.at;
    comparison.exposure=exposure;
    if(previousPage.detail && !comparison.edit && frame.at>=(comparison.next??0)){
      comparison.edit=changedField(previousPage.detail,details(corners));
      comparison.next=frame.at+300;
    }
  }

  function hideOutline() {
    if (displayed) { displayed = null; onOutline(null); }
  }

  function clear() {
    comparison=null;
    steady = null;
    hideOutline();
  }

  function invalidate() {
    if (pending) pending.invalid = true;
    firstVideoAt = lastExposure = undefined;
    clear();
  }

  function matches(frame, width, height, sig) {
    return frame.width === width && frame.height === height && !sceneChanged(frame.signature, sig);
  }

  // The driver's first steady hold overlaps camera startup. Compare both
  // recent corners and the initial shape so a slow zoom restarts the hold.
  function assistedShutter(frame, corners, sharp, sample, clearPrint) {
    const exposure = frame.serial ?? frame.time;
    if (!sharp || !Number.isFinite(exposure)) { steady = null; return false; }
    if (lastExposure === exposure) {
      if (steady && frame.at-steady.last > maxAge+cadence) steady = null;
      return false;
    }
    lastExposure = exposure;
    const size = pageArea(corners);
    // Only the short BOL/POD mode can accelerate. Keep the normal hold for
    // model-only corners, close edges, small pages, or less confident focus.
    const fast = handheld && requestedHold === 450 && clearPrint && size >= .30 &&
      corners.every(p => Math.min(p.x,p.y,1-p.x,1-p.y) > .035);
    if (!steady || frame.at-steady.last > maxAge+cadence ||
        (handheld ? !handheldMatch(steady,frame,corners,size,sample) :
          sceneChanged(steady.signature,frame.signature) || cornerDrift(steady.corners,corners) > .024 ||
          cornerDrift(steady.prev,corners) > .017 || Math.abs(size/steady.size-1) > .05)) {
      steady = {corners, prev:corners, size, signature:frame.signature, start:frame.at, last:frame.at, count:1};
      if (handheld) Object.assign(steady,{sample,fast,dx:0,dy:0,panX:0,panY:0,panSteps:0});
    } else {
      if (steady.fast) steady.fast = fast && frame.at-steady.last <= 145 &&
        cornerDrift(steady.corners,corners) <= .014 && Math.abs(size/steady.size-1) <= .018;
      steady.prev = corners;
      steady.last = frame.at;
      steady.count++;
    }
    const elapsed = Math.min(frame.at-steady.start, frame.at-firstVideoAt-warmupMs+holdMs);
    steady.progress = Math.max(0, Math.min(1, elapsed/holdMs, (steady.count-1)/2));
    steady.accelerated = false;
    if (steady.fast && steady.progress < 1) {
      // Four intervals between distinct measurements. Frozen exposures,
      // intermittent detections and directional motion never skip the wait.
      const qualified = Math.min((frame.at-steady.start)/clearPageHoldMs,
        (frame.at-firstVideoAt)/(previousCameraScene ? clearPageHoldMs : clearPageWarmupMs),
        (steady.count-1)/4);
      steady.progress = Math.max(steady.progress, Math.min(1,qualified));
      steady.accelerated = steady.progress === 1;
    }
    return steady.progress === 1;
  }

  function readyForShutter(frame, corners, sharp) {
    if (!sharp) { steady = null; return false; }
    if (!steady || frame.at - steady.at > maxAge+cadence || sceneChanged(steady.signature,frame.signature) ||
        corners.some((p,i) => Math.hypot(p.x-steady.corners[i].x, p.y-steady.corners[i].y) > .038)) {
      steady = {corners, signature:frame.signature, at:frame.at, time:frame.time, serial:frame.serial};
      return false;
    }
    // When a camera freezes, timers may continue evaluating the same frame.
    if (Number.isFinite(frame.serial) ? frame.serial === steady.serial :
        Number.isFinite(frame.time) && frame.time === steady.time) return false;
    // A video source can present repeated copies of an exposure during a
    // mode change. Span a short settle window as well as distinct frames so
    // two copies of a smeared swing do not qualify as a steady document.
    const elapsed=frame.at-steady.at;
    if (elapsed<minimumSettleMs) return false;
    let freshSamples=0;
    for (let i=0; i<frame.signature.length; i++) {
      if (Math.abs(frame.signature[i]-steady.signature[i])>=2 && ++freshSamples>=12) return true;
    }
    return elapsed>=repeatedFrameSettleMs;
  }

  async function detect(sample, frame) {
    try {
      const result = await predict(sample);
      if (stopped || frame.invalid) return;
      if (document.hidden || performance.now() - frame.at > maxAge) { clear(); return; }
      const sig = signature(video);
      if (!matches(frame, video.videoWidth, video.videoHeight, sig)) { clear(); return; }
      if (result?.multipleSheets) {
        clear();
        onOutline(null, false, false, false, true);
        return;
      }
      if (!result?.corners) {
        comparison=null;
        if (steady?.fast) steady.fast = false;
        if (!assistCapture || !steady || frame.at-steady.last > 245 || sceneChanged(steady.signature,sig)) steady = null;
        if (previousPage && !(assistCapture && previousPage.print) && sceneChanged(previousPage.scene || previousPage, sig)) {
          if (awaySince === null) awaySince = frame.at;
          else if (frame.at-awaySince >= 180) previousPage = null;
        } else awaySince = null;
        // One missed reading on an unchanged page should not flash the line
        // off. A miss never extends the lifetime of the last actual detection.
        if (assistCapture && !steady) clear();
        if (!displayed) onOutline(null);
        else if (performance.now() - displayed.at > briefMissMs ||
            !matches(displayed, video.videoWidth, video.videoHeight, sig)) clear();
        return;
      }
      const corners = smooth(result.corners, displayed?.corners);
      awaySince = null;
      displayed = {...frame, corners, sample, clipped:!!result.clipped};
      if (result.clipped || (assistCapture && result.corners.some(p => p.x<=.018 || p.x>=.982 || p.y<=.018 || p.y>=.982))) {
        comparison=null;steady = null;
        onOutline(corners, false, false, true);
        return;
      }
      const samePage = previousPage && (previousPage.print
        ? !printChanged(previousPage.print, samplePrint(sample, corners))
        : !sceneChanged(previousPage.scene || previousPage, sig));
      if(!samePage && comparison){steady=null;comparison=null;}
      let sharp = false;
      const focus = {};
      try { sharp = isSharp?.(sample, corners, focus); } catch { /* Keep the outline and manual shutter available. */ }
      if(samePage){
        if(handheld && onAutoCapture && !triggered)compareSimilar(frame,corners,sharp);
        if(!comparison?.edit){
          steady=null;
          const prompt=Boolean(comparison && frame.at-comparison.start>=780);
          onOutline(corners,undefined,true,false,false,0,prompt);
          return;
        }
      }
      let ready = false;
      if (!triggered && onAutoCapture) {
        ready = assistCapture ? assistedShutter(frame,result.corners,sharp,sample,
          result.method==='paper-contour' && focus.clearPrint) : readyForShutter(frame,result.corners,sharp);
        if (assistCapture && ready) {
          // A slow prediction can finish after focus was lost. Verify the
          // current video pixels once more just before freezing the shutter.
          smallContext.drawImage(video,0,0,small.width,small.height);
          const latest = smallContext.getImageData(0,0,small.width,small.height);
          const finalFocus = {};
          sharp = isSharp(latest,corners,finalFocus);
          if (sharp && steady.accelerated) {
            // Compare the print at the instant of capture. Different forms
            // can have the same perimeter and coarse scene signature.
            steady.print ??= samplePrint(steady.sample,steady.corners);
            const print = samplePrint(latest,corners);
            if (!finalFocus.clearPrint || printChanged(steady.print,print) ||
                (!samePage && previousPage?.print && !printChanged(previousPage.print,print))) sharp = false;
          }
          if(sharp && samePage){
            const edit=changedField(previousPage.detail,details(corners));
            if(!edit || Math.hypot(edit.x-comparison.edit.x,edit.y-comparison.edit.y)>24){
              comparison=null;sharp=false;
            }
          }
          if (!sharp) { steady = null; ready = false; }
        }
      }
      if (assistCapture) onOutline(corners,sharp,false,false,false,steady?.progress ?? 0);
      else onOutline(corners, sharp);
      // Confirm a sharp candidate on fresh exposures during the settle window.
      // Resample sooner in this state; blank and unfocused scenes keep the
      // lower polling rate so the phone does not burn CPU between pages.
      if (!triggered && onAutoCapture && !ready) {
        if (sharp) {
          clearTimeout(timer);
          timer = setTimeout(tick, Math.max(0,frame.at + confirmationCadence - performance.now()));
        }
        return;
      }
      if (!triggered && onAutoCapture) {
        triggered = true;
        try {
          if (await onAutoCapture() === false) { triggered = false; steady = null; }
        } catch { triggered = false; steady = null; }
      }
    } catch { if (!stopped) clear(); }
    finally { if (pending === frame) pending = null; }
  }

  function tick() {
    if (stopped) return;
    try {
      const width = video.videoWidth, height = video.videoHeight;
      if (document.hidden || !width || !height || video.readyState < 2 || video.paused) { invalidate(); return; }
      const at = performance.now(), sig = signature(video);
      firstVideoAt ??= at;
      if (displayed && !matches(displayed, width, height, sig)) {
        // Avoid flashing the outline off for each small shake. Give one
        // measurement a chance to verify the page. The shutter independently
        // rejects mismatched pixels even during this short visual grace.
        if (!handheld || !steady || displayed.width!==width || displayed.height!==height) clear();
        else if (pending || at-displayed.at > cadence*2) hideOutline();
      }
      // The old outline can expire while a slow inference is processing. A
      // matching fresh observation still belongs to the same stability window.
      if (displayed && at - displayed.at > maxAge) hideOutline();
      if (pending) {
        if (!matches(pending, width, height, sig)) {
          pending.invalid = true;
          if (handheld) clear();
        }
        return;
      }
      const scale = Math.min(1, 448 / Math.max(width, height));
      const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
      if (small.width !== w || small.height !== h) { small.width = w; small.height = h; }
      smallContext.drawImage(video, 0, 0, w, h);
      const sample = smallContext.getImageData(0, 0, w, h);
      pending = {at, width, height, signature:sig, time:video.currentTime, serial:frameCallback !== undefined ? presented : video.webkitDecodedFrameCount || undefined};
      void detect(sample, pending);
    } catch { invalidate(); }
    finally { if (!stopped) timer = setTimeout(tick, cadence); }
  }

  document.addEventListener('visibilitychange', invalidate);
  video.addEventListener('resize', invalidate);
  tick();
  return {
    shutterSignature() {
      if (stopped || document.hidden) return null;
      const scene = signature(video);
      const usable = displayed && !displayed.clipped && performance.now()-displayed.at <= maxAge &&
        matches(displayed,video.videoWidth,video.videoHeight,scene);
      const fingerprint={scene,print:usable ? samplePrint(displayed.sample,displayed.corners) : null};
      if(usable && handheld)fingerprint.detail=details(displayed.corners);
      return fingerprint;
    },
    cornersFor(canvas) {
      if (!displayed || displayed.clipped || document.hidden || performance.now() - displayed.at > maxAge) return null;
      if (Math.abs((canvas.width / canvas.height) / (displayed.width / displayed.height) - 1) > .005) return null;
      // The shutter freezes video synchronously just before this probe. Use the
      // same video resampler here: canvas-to-canvas downsampling of dense print
      // can look like motion. The independent JPEG reading confirms the crop.
      try { return sceneChanged(displayed.signature, signature(video)) ? null : displayed.corners; }
      catch { return null; }
    },
    stop() {
      stopped = true; clearTimeout(timer); displayed = null;
      if (frameCallback !== undefined) video.cancelVideoFrameCallback?.(frameCallback);
      document.removeEventListener('visibilitychange', invalidate);
      video.removeEventListener('resize', invalidate);
      if(detailCanvas)detailCanvas.width=detailCanvas.height=1;
      small.width = small.height = probe.width = probe.height = 1;
    },
  };
}
