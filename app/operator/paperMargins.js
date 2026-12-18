// Only for an already detected and rectified page. Require corroborating curved
// borders on adjacent sides. A single dark header or printed rule isn't evidence
// of the camera background. Work on the original colors before enhancement.
export function cleanPaperMargins(image) {
  const { width, height, data } = image ?? {};
  const size = Math.min(width, height);
  if (!Number.isInteger(width) || !Number.isInteger(height) || size < 400 ||
      data?.length !== 4 * width * height) return image;

  const maxDepth = Math.floor(size * .046);
  const clearRun = Math.ceil(size * .014);
  const bins = 120;
  const tolerance = Math.max(2, Math.round(size * .0015));

  // Find the first continuous strip of blank paper. Small reflections on a
  // dashboard are often white too, so isolated light pixels don't qualify.
  function trace(origin, along, inward, length) {
    const depth = new Int32Array(length);
    const first = new Int32Array(length).fill(-1);
    const profile = [];
    let dark = 0;
    for (let x = 0; x < length; x++) {
      let run = 0;
      let p = origin + x * along;
      if (Math.min(data[p], data[p+1], data[p+2]) < 145) dark++;
      for (let y = 0; y < maxDepth + clearRun; y++, p += inward) {
        if (data[p+3] !== 255) return null;
        const r = data[p], g = data[p+1], b = data[p+2];
        const low = Math.min(r, g, b);
        run = low > 182 && Math.max(r, g, b) - low < 37 ? run + 1 : 0;
        if (run === 1 && first[x] < 0) first[x] = y;
        if (run === clearRun) {
          depth[x] = y - clearRun + 1;
          break;
        }
      }
    }
    if (dark < length * .45) return null;

    // Estimate curvature at page scale, independent of the camera resolution.
    // Isolated dark marks cannot pull a median contour inward.
    for (let i = 0; i < bins; i++) {
      const samples = depth.slice(i * length / bins, (i+1) * length / bins).sort();
      profile.push(samples[samples.length >> 1]);
    }
    const ordered = [...profile].sort((a,b) => a-b);
    const quantile = fraction => ordered[Math.floor(bins * fraction)];
    if (quantile(.55) < tolerance || quantile(.85) - quantile(.15) < size * .003) return null;
    let supported = 0;
    for (let i = 1; i < bins - 1; i++) {
      const here = profile[i];
      if (here && Math.abs(here - (profile[i-1] + profile[i+1])/2) <= tolerance) supported++;
    }
    if (supported < bins * .48) return null;
    return { origin, along, inward, length, depth, profile, first, strong: supported > bins * .67 };
  }

  const row = width * 4;
  const edges = [
    trace(0, 4, row, width),
    trace(row - 4, row, -4, height),
    trace(row * (height - 1), 4, -row, width),
    trace(0, row, 4, height),
  ];
  if (!(edges[0]?.strong || edges[2]?.strong) || !(edges[1]?.strong || edges[3]?.strong)) return image;

  for (const edge of edges) {
    if (!edge) continue;
    const { origin, along, inward, length, depth, profile, first } = edge;
    for (let x = 0; x < length; x++) {
      const i = Math.floor(x * bins / length);
      const left = profile[Math.max(0, i-1)], right = profile[Math.min(bins-1, i+1)];
      if (!profile[i] || (!left && !right) || first[x] < 0) continue;
      // Respect short gaps in front of marginal ink as well as the sustained
      // paper run. Reject inward spikes rising above both neighboring bins
      // (a pen stroke may actually touch the border).
      const expected = left && right ? Math.ceil((left + right)/2) : left || right;
      let limit = Math.min(depth[x] || first[x], profile[i] + tolerance, expected + tolerance);
      if (first[x] >= limit - 2 * tolerance) limit = Math.min(limit, first[x]);
      if (left && right && limit > Math.max(left, right)) {
        limit = Math.max(left, right);
      }
      let p = origin + along*x;
      for (let y = 0; y < limit; y++, p += inward) {
        data[p] = data[p+1] = data[p+2] = 255;
      }
    }
  }
  return image;
}
