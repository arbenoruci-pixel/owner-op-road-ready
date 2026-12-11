// A native modal inside a closed disclosure can make the whole page inert while
// rendering at 0 × 0. Recheck the source after lazy imports and before showModal.
export function scannerLaunchVisible(source) {
  if (!source?.isConnected || source.ownerDocument?.visibilityState === 'hidden') return false;
  const view=source.ownerDocument?.defaultView;
  if (!view) return false;
  for (let node=source; node; node=node.parentElement) {
    if (node.hidden || node.inert || (node.tagName === 'DETAILS' && !node.open)) return false;
    const style=view.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
  }
  return [...source.getClientRects()].some(rect=>rect.width>0 && rect.height>0);
}
