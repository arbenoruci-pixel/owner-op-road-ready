// Owned by a single BOL/POD scanner. During short review we keep the device
// open, with no video element, frame callbacks, or document analysis.
const REVIEW_MS = 12_000;

function reusable(stream) {
  const track = stream?.getVideoTracks?.()[0];
  return !document.hidden && stream?.active !== false &&
    track?.readyState === 'live' && track.enabled !== false && !track.muted;
}

export function createScanCameraSession() {
  let requested = false, parked = null;

  function detach() {
    const held = parked;
    parked = null;
    requested = false;
    if (held) {
      clearTimeout(held.timer);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', release);
      held.track.removeEventListener?.('ended', release);
      held.track.removeEventListener?.('mute', release);
    }
    return held;
  }
  function release() {
    const held = detach();
    if (held) held.stop(held.stream);
  }
  function visibility() {
    if (document.hidden) release();
  }

  return {
    release,
    // Only a completed capture can request handoff on adapter unmount.
    prepareReview() {
      release();
      requested = !document.hidden;
    },
    park(stream, stop) {
      if (!requested) return false;
      requested = false;
      if (!reusable(stream)) return false;
      const track = stream.getVideoTracks()[0];
      parked = {stream, track, stop, expires: Date.now() + REVIEW_MS, timer: setTimeout(release, REVIEW_MS)};
      document.addEventListener('visibilitychange', visibility);
      window.addEventListener('pagehide', release);
      track.addEventListener?.('ended', release);
      track.addEventListener?.('mute', release);
      return true;
    },
    take() {
      const held = detach();
      if (!held) return null;
      if (Date.now() < held.expires && reusable(held.stream)) return held.stream;
      held.stop(held.stream);
      return null;
    },
  };
}
