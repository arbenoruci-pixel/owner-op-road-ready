const CAPTURE_MODE_KEY = 'rr:stop-scanner:capture-mode';

export function readScannerCaptureMode(storage) {
  try { return (storage || globalThis.localStorage)?.getItem(CAPTURE_MODE_KEY) === 'manual' ? 'manual' : 'auto'; }
  catch { return 'auto'; }
}

export function rememberScannerCaptureMode(mode, storage) {
  const value = mode === 'manual' ? 'manual' : 'auto';
  try { (storage || globalThis.localStorage)?.setItem(CAPTURE_MODE_KEY, value); } catch { /* Capture still works without preferences. */ }
  return value;
}

export function scannerPageWarnings(page = {}) {
  const messages = [];
  if (page.partialPage) messages.push('Include all four corners. Part of the page may be outside the photo.');
  else if (page.hasSuggestedCrop || page.needsReview) messages.push('Check every edge before saving.');
  if (page.smallPrintReview) messages.push('Zoom in and check the small print.');
  if (page.issue) messages.push(String(page.issue));
  return [...new Set(messages)];
}

// Keep the next review within PDF and source-byte limits. Never skip an
// oversized first original. Let validation show the exact photo to retry.
export function podImportBatch(files,pages,maxPages,maxBytes) {
  let bytes=pages.reduce((total,page)=>total+page.original.size,0);
  let count=0;
  for(const file of files){
    if(pages.length+count>=maxPages||bytes+file.size>maxBytes)break;
    bytes+=file.size;
    count++;
  }
  return files.slice(0,count||(!pages.length?1:0));
}

// A retake consumes exactly one photo, even at the page limit. Keep any
// overflow behind it until the original page has actually been replaced.
export function scannerIntake(files,{pages,waiting,failedIndex,replaceIndex,importing,continuousPod,pageLimit,maxBytes}) {
  if (replaceIndex !== null) {
    const remaining = failedIndex === null ? waiting : waiting.slice(1);
    return {batch:[files[0]],pending:[files[0],...remaining],remaining};
  }
  const batch = !importing ? files : continuousPod ? podImportBatch(files,pages,pageLimit,maxBytes)
    : files.slice(0,pageLimit-pages.length);
  return {batch,pending:files,remaining:files.slice(batch.length)};
}

export function restoredScannerDraft(value) {
  const validFile = file => typeof Blob !== 'undefined' && file instanceof Blob && file.size > 0;
  if (value == null) return null;
  if (!Array.isArray(value.pages) || !Array.isArray(value.waiting)) throw Error('The saved scan could not be fully recovered. Keep this copy and ask the office to help before starting over.');
  // A partial/corrupt recovery copy must never silently discard an original page.
  if (value.pages.some(page => !validFile(page?.original) || !validFile(page?.preview)) || value.waiting.some(file => !validFile(file))) {
    throw Error('The saved scan could not be fully recovered. Keep this copy and ask the office to help before starting over.');
  }
  const batch=value.uploadBatch;
  if (batch && (!Array.isArray(batch.parts) || !batch.parts.length || batch.parts.some(part=>!part.id || !validFile(part.file) || !Number.isInteger(part.count) || part.count<1) || batch.parts.reduce((count,part)=>count+part.count,0)!==value.pages.length)) {
    throw Error('The saved upload needs review. Its original pages remain on this phone.');
  }
  const failedIndex = value.waiting.length && !(value.pages.length && value.failedIndex===null) ? Math.max(0, Math.min(Number(value.failedIndex) || 0, value.waiting.length - 1)) : null;
  return {
    uploadBatch:batch || null,
    pages: value.pages,
    waiting: value.waiting,
    selected: Math.max(0, Math.min(Number(value.selected) || 0, value.pages.length - 1)),
    replaceIndex: failedIndex===0 && Number.isInteger(value.replaceIndex) && value.replaceIndex>=0 && value.replaceIndex<value.pages.length ? value.replaceIndex : null,
    failedIndex,
  };
}
