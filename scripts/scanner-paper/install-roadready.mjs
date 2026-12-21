import assert from 'node:assert/strict';
import fs from 'node:fs';
const root = 'source/src/modules/scan/';

function patch(file, before, after) {
  const path = root + file;
  const source = fs.readFileSync(path, 'utf8');
  if (source.includes(after)) return;
  assert.equal(source.split(before).length, 2, 'RoadReady scanner anchor: '+file+' '+before.slice(0,70));
  fs.writeFileSync(path,source.replace(before,after));
}

// Both intakes own their document type, destination, reader and original assets.
// Only a successful camera capture closes the camera and opens page review.
for (const file of ['ScanIntakeV110328.jsx','AttachmentIntakeV110427.jsx']) {
  patch(file, "import CameraAdapterV3", "import {findLiveDocumentCorners, warmLivePageCorners} from '../../../../app/operator/liveDocCorners.js';\nimport CameraAdapterV3");
  patch(file, '  async function rotateCrop(){', `  async function findEdges() {
    if (busyRef.current) return;
    const token = start('Looking for page edges…');
    try {
      const {findPodEdges} = await import('../../../../app/operator/podPageClient.js');
      const corners = await findPodEdges(crop.session,'document');
      if (token !== generation.current) return;
      if (!corners) throw new Error('Could not find four edges. Drag the handles around the paper.');
      setCrop({...crop,session:{...crop.session,corners}});
    } catch (cause) {
      if (token === generation.current) setError(cause.message || 'Could not find the page edges.');
    } finally { finish(token); }
  }
  async function rotateCrop(editorCorners){`);
  patch(file, 'scannerEngineV3.rotate(crop.session)', 'scannerEngineV3.rotate({...crop.session,corners:editorCorners || crop.session.corners})');
  patch(file, 'onRotate={rotateCrop}', 'onFindEdges={findEdges} onRotate={rotateCrop}');
  // Smart Scan reviews one exposure at a time. Only an explicit Add more
  // starts another capture, even for forms with identical printed layouts.
  const smartScan = file === 'ScanIntakeV110328.jsx';
  const cameraState = smartScan ? "const [captureMode,setCaptureMode] = useState('auto');" : 'const lastCapture = useRef(null);';
  patch(file, "  async function addFiles(selection,fromCamera=false,capture=null)", `  ${cameraState}
  function openCamera() {
    void warmLivePageCorners();
    setMode('camera');
  }
  async function addFiles(selection,fromCamera=false,capture=null${smartScan ? '' : ',scene=null'})`);
  if (smartScan) {
    patch(file, "setPdfCount(0);if(!fromCamera)setMode('pages');", "setPdfCount(0);setMode('pages');");
    patch(file, "<CameraAdapterV3 ", `<div data-roadready-capture><CameraAdapterV3 profile="document" findLivePageCorners={findLiveDocumentCorners}
      assistCapture paperBurst showCaptureMode holdDurationMs={450}
      initialCaptureMode={captureMode} onCaptureModeChange={setCaptureMode} `);
    patch(file, "onCapture={(file,capture)=>addFiles([file],true,capture)}/>", "onCapture={(file,capture)=>addFiles([file],true,capture)}/></div>");
  } else {
    patch(file, "setPdfCount(0);if(!fromCamera)setMode('pages');", `setPdfCount(0);
      if (fromCamera) lastCapture.current = {id:added[0].id,scene};
      setMode('pages');`);
    patch(file, "<CameraAdapterV3 ", `<CameraAdapterV3 profile="document" findLivePageCorners={findLiveDocumentCorners}
    previousCameraScene={pages.some(page=>page.id===lastCapture.current?.id) ? lastCapture.current.scene : null} `);
    patch(file, "onCapture={(file,capture)=>addFiles([file],true,capture)}", "onCapture={(file,capture,scene)=>addFiles([file],true,capture,scene)}");
  }
  const cameraClick = "onClick={()=>setMode('camera')}";
  const path = root+file;
  const source = fs.readFileSync(path,'utf8');
  if (source.includes(cameraClick)) {
    assert.equal(source.split(cameraClick).length,3,'Two camera entry points: '+file);
    fs.writeFileSync(path,source.replaceAll(cameraClick,'onClick={openCamera}'));
  }
  patch(file, '<Glyph name="camera"/>Camera</button>', '<Glyph name="camera"/>Add more</button>');
  patch(file, 'session.corners=current.corners||FULL_PAGE;\n      setCrop', 'session.corners=current.result?.metadata?.captureManifest?.boundary?.suggestedCorners || current.corners || FULL_PAGE;\n      setCrop');
  // Preserve actual paper proportions when rotating/editing a guided scan,
  // including long thermal receipts. Imported pages retain their own policy.
  patch(file, 'added.push({id:crypto.randomUUID(),file,preview,result,corners,rotation', 'added.push({id:crypto.randomUUID(),file,preview,result,corners,rotation,measuredPage:capture?.method===\'live-page-frame\'');
  patch(file, "finalize(session,session.corners,{preserveOrientation:true})", "finalize(session,session.corners,{preserveOrientation:true,measuredPage:current.measuredPage})");
  patch(file, "finalize(crop.session,corners,{preserveOrientation:true})", "finalize(crop.session,corners,{preserveOrientation:true,measuredPage:current.measuredPage})");
}
patch('v3/cameraRecoveryV1104117.css', '\n.scan-camera-recovery-v1104117{', `
[data-roadready-capture] [data-alignment-outline] {
  position:absolute;inset:0;width:100%;height:100%;pointer-events:none;color:#449eff;
}
[data-roadready-capture] [data-alignment-outline="align"] {color:#ffbd48}
[data-roadready-capture] [data-capture-hint="hold"] {overflow:hidden;color:#63efbd}
[data-roadready-capture] [data-capture-hint="hold"] > span {
  position:absolute;inset:auto 0 0;height:4px;transform-origin:left;background:currentColor;
}
.scan-camera-recovery-v1104117{`);
const engine='v3/ScannerEngineV3.js';
patch(engine, "import {grayscalePaperV110323}", "import {cleanupDocumentPaper} from './paperQualityV110345.js';\nimport {grayscalePaperV110323}");
patch(engine, 'const detection = detectDocumentEdgesV3(workingImage,{maxSide:640});', `const detection = options.liveBoundary
      ? {found:Boolean(options.liveBoundary.confirmed), method:'live-frame', corners:options.liveBoundary.confirmed || [{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}]}
      : detectDocumentEdgesV3(workingImage,{maxSide:640});`);
patch(engine, 'let corrected = warpPerspectiveV10934(', 'let corrected = options.preserveExposure ? finalSource : warpPerspectiveV10934(');
patch(engine, 'maxDimension:this.maxOutputDimension,\n        maxUpscale:1,', `maxDimension:options.measuredPage ? this.maxFinalInputDimension : this.maxOutputDimension,
        maxPixels:options.measuredPage ? 12_000_000 : undefined,
        aspectFromEdges:options.measuredPage,
        maxUpscale:1,`);
patch(engine, 'snapToStandard:true,', 'snapToStandard:!options.measuredPage,');
patch(engine, 'const normalizedDisplay = normalizePaperLighting(corrected);', `const normalizedDisplay = options.preserveExposure ? corrected : options.measuredPage
      ? cleanupDocumentPaper(corrected,{interpolateGains:true}) : normalizePaperLighting(corrected);`);
patch(engine, 'outputLimit:this.maxOutputDimension,', 'outputLimit:options.measuredPage ? this.maxFinalInputDimension : this.maxOutputDimension,');
patch(engine, 'maxDimension:this.maxOutputDimension,\n            primaryFile:', 'maxDimension:options.measuredPage ? this.maxFinalInputDimension : this.maxOutputDimension,\n            primaryFile:');
// Workers can produce 12MP display scans too. Keep their distinct OCR layer
// bounded to the same size as a main-thread render and release both canvases.
patch(engine, "if (maximum <= maxDimension || typeof document === 'undefined') return image;", "if (maximum <= maxDimension || (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined')) return image;");
patch(engine, "const source = document.createElement('canvas');", `const canvas = () => typeof document === 'undefined' ? new OffscreenCanvas(1,1) : document.createElement('canvas');
  const source = canvas();`);
patch(engine, "const output = document.createElement('canvas');", "const output = canvas();");
patch(engine, 'return context.getImageData(0, 0, width, height);', `const pixels = context.getImageData(0, 0, width, height);
  source.width = source.height = output.width = output.height = 1;
  return pixels;`);
console.log('PASS — RoadReady Smart Scan and load attachments share on-device page capture and keep their original filing paths');
