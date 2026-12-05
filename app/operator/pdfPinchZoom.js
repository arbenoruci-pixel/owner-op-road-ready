// Resize the pages inside the scroll viewport so one finger can pan the enlarged PDF.
export function enablePdfPinchZoom(pages, setScale) {
  const viewport = pages.parentElement;
  let pinch;
  const distance = (a,b) => Math.hypot(a.clientX-b.clientX, a.clientY-b.clientY);
  function start(event) {
    pinch = null;
    if (!event.cancelable || event.touches.length !== 2) return;
    const [a,b] = event.touches;
    const span = distance(a,b);
    if (!span || !pages.contains(a.target) || !pages.contains(b.target)) return;
    const x = (a.clientX+b.clientX)/2, y = (a.clientY+b.clientY)/2;
    const hit = pages.ownerDocument.elementFromPoint(x,y);
    const anchor = hit?.closest('canvas') || a.target.closest('canvas') || pages;
    const rect = anchor.getBoundingClientRect();
    if (!pages.contains(anchor) || !rect.width || !rect.height) return;
    event.preventDefault();
    pinch = {span, anchor, scale:parseFloat(pages.style.width)/100 || 1,
      x:(x-rect.left)/rect.width, y:(y-rect.top)/rect.height};
  }
  function move(event) {
    if (!pinch || event.touches.length !== 2 || !event.cancelable) return;
    event.preventDefault();
    const [a,b] = event.touches;
    const scale = Math.max(1, Math.min(4, pinch.scale*distance(a,b)/pinch.span));
    pages.style.width = (scale*100)+'%';
    const rect = pinch.anchor.getBoundingClientRect();
    viewport.scrollLeft += rect.left + pinch.x*rect.width - (a.clientX+b.clientX)/2;
    viewport.scrollTop += rect.top + pinch.y*rect.height - (a.clientY+b.clientY)/2;
    setScale(scale);
  }
  function end() { pinch = null; }
  const options = {passive:false};
  viewport.addEventListener('touchstart',start,options);
  viewport.addEventListener('touchmove',move,options);
  viewport.addEventListener('touchend',end);
  viewport.addEventListener('touchcancel',end);
  return () => {
    viewport.removeEventListener('touchstart',start);
    viewport.removeEventListener('touchmove',move);
    viewport.removeEventListener('touchend',end);
    viewport.removeEventListener('touchcancel',end);
  };
}
