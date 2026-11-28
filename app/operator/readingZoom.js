// Magnify around the point between the fingers without changing the layout or scroll position.
export function enableReadingZoom(root) {
  let gesture;
  function reset() {
    if (!gesture) return;
    gesture.surface.style.removeProperty('transform');
    gesture.surface.style.removeProperty('transform-origin');
    gesture = undefined;
  }

  function measure(touches) {
    const [first, second] = touches;
    return {
      x: (first.clientX + second.clientX) / 2,
      y: (first.clientY + second.clientY) / 2,
      span: Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY),
    };
  }

  function start(event) {
    reset();
    if (event.touches.length !== 2 || !event.cancelable) return;
    const [first, second] = event.touches;
    if (!root.contains(first.target) || !root.contains(second.target)) return;
    const surface = first.target.closest('[data-reading-surface]');
    if (!surface || surface !== second.target.closest('[data-reading-surface]')) return;
    // A modal is in the top layer. Only magnify it if it provides its own reading surface.
    if (surface.closest('dialog') !== first.target.closest('dialog')) return;
    const origin = measure(event.touches);
    if (!origin.span) return;
    event.preventDefault();
    const rect = surface.getBoundingClientRect();
    surface.style.transformOrigin = (origin.x - rect.left) + 'px ' + (origin.y - rect.top) + 'px';
    gesture = {surface, origin};
  }

  function move(event) {
    if (!gesture || event.touches.length !== 2) return;
    if (!event.cancelable) { reset(); return; }
    event.preventDefault();
    const current = measure(event.touches);
    const {surface, origin} = gesture;
    const scale = Math.max(1, Math.min(4, current.span / origin.span));
    surface.style.transform = 'translate(' + (current.x - origin.x) + 'px,' + (current.y - origin.y) + 'px) scale(' + scale + ')';
  }

  const listener = {passive: false, capture: true};
  root.addEventListener('touchstart', start, listener);
  root.addEventListener('touchmove', move, listener);
  root.addEventListener('touchend', reset, true);
  root.addEventListener('touchcancel', reset, true);
  window.addEventListener('blur', reset);
  return () => {
    reset();
    root.removeEventListener('touchstart', start, true);
    root.removeEventListener('touchmove', move, true);
    root.removeEventListener('touchend', reset, true);
    root.removeEventListener('touchcancel', reset, true);
    window.removeEventListener('blur', reset);
  };
}
