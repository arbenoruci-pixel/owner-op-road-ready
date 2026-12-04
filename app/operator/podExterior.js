// The detector's row and column spans both contain the sheet. Their intersection
// follows curved edges without filling the open space between two curled corners.
export function cleanPodExterior(image, outline) {
  if (!outline || !image?.data || image.width !== outline.sourceWidth || image.height !== outline.sourceHeight) return image;
  const {width, height, data} = image;
  const {width: cols, height: rows, leftByRow, rightByRow, topByColumn, bottomByColumn, paperR, paperG, threshold} = outline;
  if (!(cols >= 48 && cols <= 400 && rows >= 48 && rows <= 400 && threshold > 0) ||
      leftByRow?.length !== rows || rightByRow?.length !== rows || topByColumn?.length !== cols || bottomByColumn?.length !== cols) return image;

  const size = rows * cols, scaleX = width / cols, scaleY = height / rows;
  const protectedSheet = new Uint8Array(size), palePaper = new Uint8Array(size);
  const samples = new Int32Array(size), queue = new Int32Array(size);
  const rim = [];
  let exposed = 0, rimR = 0, rimG = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const cell = y * cols + x;
      const offset = 4 * (Math.floor((y + .5) * scaleY) * width + Math.floor((x + .5) * scaleX));
      samples[cell] = offset;
      if (data[offset + 3] !== 255) return image;
      const sum = data[offset] + data[offset + 1] + data[offset + 2];
      const r = data[offset] / Math.max(sum, 1) - paperR;
      const g = data[offset + 1] / Math.max(sum, 1) - paperG;
      const distance = Math.sqrt(r*r + g*g + (r+g)*(r+g));
      protectedSheet[cell] = x >= leftByRow[y] && x <= rightByRow[y] && y >= topByColumn[x] && y <= bottomByColumn[x];
      if (sum > 170 && distance < Math.min(.065, threshold * 1.3)) {
        palePaper[cell] = sum > 300 && distance < .025 ? 2 : 1;
      }
      if (protectedSheet[cell] || (x > 0 && x < cols - 1 && y > 0 && y < rows - 1)) continue;
      exposed++;
      if (sum > 60 && distance > Math.max(.12, threshold * 2.5)) {
        rim.push([r / distance, g / distance]);
        rimR += r / distance;
        rimG += g / distance;
      }
    }
  }
  const rimB = -rimR - rimG, norm = Math.hypot(rimR, rimG, rimB);
  if (rim.length < 40 || !norm) return image;
  const votes = rim.filter(([r, g]) => r*rimR + g*rimG - (r+g)*rimB >= .9 * norm).length;
  if (votes < .55 * exposed) return image;

  // Warm shadows and marginal printing can interrupt the detected left/right
  // edge for many rows. Bridge inward gaps using the wider verified paper
  // positions above and below. Only the top and bottom retain the curved trace.
  let firstRow = rows, lastRow = -1, leftEdge = cols, rightEdge = -1;
  for (let y = 0; y < rows; y++) {
    if (rightByRow[y] <= leftByRow[y]) continue;
    leftEdge = Math.min(leftEdge, leftByRow[y]);
    rightEdge = Math.max(rightEdge, rightByRow[y]);
    firstRow = Math.min(firstRow, y);
    lastRow = Math.max(lastRow, y);
  }
  if (lastRow <= firstRow) return image;
  const sheetHeight = lastRow - firstRow;
  const bodyStart = firstRow + Math.floor(.12 * sheetHeight);
  const bodyEnd = lastRow - Math.floor(.12 * sheetHeight);
  const rowRadius = Math.ceil(.10 * sheetHeight);
  const sheetWidth = rightEdge - leftEdge;
  const sideWidth = Math.ceil(.13 * sheetWidth);
  const edgePadding = Math.ceil(.015 * sheetWidth);
  const topLimit = Math.max(0, firstRow - Math.ceil(.02 * sheetHeight));
  const bottomLimit = Math.min(rows - 1, lastRow + Math.ceil(.02 * sheetHeight));
  // Protect both complete lateral ribbons, including the footer and top corners.
  // Otherwise a side shadow can appear as a bite below the last confident row.
  for (let y = firstRow; y <= lastRow; y++) {
    protectedSheet.fill(1, y*cols + Math.max(0, leftEdge-edgePadding), y*cols + leftEdge+sideWidth);
    protectedSheet.fill(1, y*cols + rightEdge-sideWidth, y*cols + Math.min(cols, rightEdge+edgePadding+1));
  }
  for (let y = bodyStart; y <= bodyEnd; y++) {
    let left = cols, right = -1;
    for (let near = Math.max(firstRow, y-rowRadius); near <= Math.min(lastRow, y+rowRadius); near++) {
      if (leftByRow[near] > rightByRow[near]) continue;
      left = Math.min(left, leftByRow[near]);
      right = Math.max(right, rightByRow[near]);
    }
    if (left <= right) protectedSheet.fill(1, y*cols+left, y*cols+right+1);
  }

  function clothAt(offset) {
    const red = data[offset], green = data[offset+1], blue = data[offset+2], sum = red+green+blue;
    if (sum < 38 || Math.max(red,green,blue)-Math.min(red,green,blue) < 18) return false;
    const r = red / sum - paperR, g = green / sum - paperG, b = -r-g;
    const dist = Math.hypot(r,g,b);
    return dist > Math.max(.10, threshold * 2.5) && r*rimR+g*rimG+b*rimB >= .84*norm*dist;
  }
  // A source pixel agreeing with the cloth can only be removed where the
  // surrounding native samples corroborate it. A different-color pixel
  // requires cloth around all four quadrants, keeping clipped edge text intact.
  const support = new Uint8Array(size);
  const stride = cols+1;
  const integral = new Uint32Array(stride*(rows+1));
  for (let y=0; y<rows; y++) {
    let n=0;
    for (let x=0; x<cols; x++) {
      n += clothAt(samples[y*cols+x]);
      integral[(y+1)*stride+x+1] = n + integral[y*stride+x+1];
    }
  }
  function density(x0,y0,x1,y1) {
    x0=Math.max(0,x0); y0=Math.max(0,y0); x1=Math.min(cols,x1); y1=Math.min(rows,y1);
    if (x1<=x0 || y1<=y0) return 1;
    return (integral[y1*stride+x1]-integral[y0*stride+x1]-integral[y1*stride+x0]+integral[y0*stride+x0])/((x1-x0)*(y1-y0));
  }
  for (let y=0;y<rows;y++) for(let x=0;x<cols;x++) {
    const weak=density(x-2,y-2,x+3,y+3) >= .38;
    if (!weak) continue;
    const enclosed = density(x-4,y-4,x,y) >= .8 && density(x+1,y-4,x+5,y) >= .8 &&
      density(x-4,y+1,x,y+5) >= .8 && density(x+1,y+1,x+5,y+5) >= .8;
    support[y*cols+x] = enclosed ? 2 : 1;
  }

  // Recover pale corners and other sheets on the desk. Also protect connected
  // off-outline marks whose color differs from the learned backdrop, including
  // neutral dark tabs attached to the page. A shaded patch of the same cloth
  // can then be replaced along with its surroundings.
  const unusualInk = new Uint8Array(size);
  for (let cell = 0; cell < size; cell++) {
    if (protectedSheet[cell] || palePaper[cell]) continue;
    const i = samples[cell], sum = data[i] + data[i + 1] + data[i + 2];
    const r = data[i] / Math.max(sum, 1) - paperR, g = data[i + 1] / Math.max(sum, 1) - paperG;
    const distance = Math.sqrt(r*r + g*g + (r+g)*(r+g));
    const neutralDark = sum < 185 && Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) <= 10;
    const otherHue = sum >= 45 && distance > .095 && r*rimR + g*rimG - (r+g)*rimB < .5 * norm * distance;
    unusualInk[cell] = neutralDark || otherHue;
  }

  function protectComponents(mask, allowSeparate) {
    for (let seed = 0; seed < size; seed++) {
      if (!mask[seed]) continue;
      let head = 0, tail = 0, strongPaper = 0, touchesSheet = false;
      function visit(cell) {
        if (protectedSheet[cell]) touchesSheet = true;
        if (mask[cell]) {
          if (mask[cell] === 2) strongPaper++;
          mask[cell] = 0;
          queue[tail++] = cell;
        }
      }
      visit(seed);
      while (head < tail) {
        const cell = queue[head++], x = cell % cols;
        if (x > 0) visit(cell - 1);
        if (x + 1 < cols) visit(cell + 1);
        if (cell >= cols) visit(cell - cols);
        if (cell + cols < size) visit(cell + cols);
      }
      if (touchesSheet || (allowSeparate && strongPaper >= 5 && tail >= Math.max(14, Math.ceil(size * .00025)))) {
        for (let k = 0; k < tail; k++) protectedSheet[queue[k]] = 1;
      }
    }
  }
  protectComponents(palePaper, true);
  protectComponents(unusualInk, false);

  // Restore the two grid cells removed by the detector's erosion.
  const mask = new Uint8Array(protectedSheet);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (!protectedSheet[y * cols + x]) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (dx*dx + dy*dy <= 5 && y+dy >= 0 && y+dy < rows && x+dx >= 0 && x+dx < cols) mask[(y+dy)*cols+x+dx] = 1;
        }
      }
    }
  }
  // Flood the exterior as one surface. Marks enclosed by a paper island
  // remain original even when they match the backdrop exactly.
  let head = 0, tail = 0;
  function exterior(cell) {
    if (mask[cell] === 0) {
      mask[cell] = 2;
      queue[tail++] = cell;
    }
  }
  for (let x = 0; x < cols; x++) {
    exterior(x);
    exterior((rows - 1) * cols + x);
  }
  for (let y = 1; y < rows - 1; y++) {
    exterior(y * cols);
    exterior((y + 1) * cols - 1);
  }
  while (head < tail) {
    const cell = queue[head++], x = cell % cols;
    if (x > 0) exterior(cell - 1);
    if (x + 1 < cols) exterior(cell + 1);
    if (cell >= cols) exterior(cell - cols);
    if (cell + cols < size) exterior(cell + cols);
  }
  if (!tail) return image;

  // Interpolate the silhouette only. This leaves native-resolution document
  // pixels untouched and avoids colored flecks and square analysis-grid edges.
  const out = new Uint8ClampedArray(data);
  for (let y = 0; y < height; y++) {
    const sy = Math.max(0, Math.min(rows - 1, (y + .5) / scaleY - .5));
    const y0 = Math.floor(sy), y1 = Math.min(rows - 1, y0 + 1), fy = sy - y0;
    const lateralMargin = sy >= bodyStart && sy <= bodyEnd;
    for (let x = 0; x < width; x++) {
      const sx = Math.max(0, Math.min(cols - 1, (x + .5) / scaleX - .5));
      const x0 = Math.floor(sx), x1 = Math.min(cols - 1, x0 + 1), fx = sx - x0;
      const above = (mask[y0*cols+x0] === 2)*(1-fx) + (mask[y0*cols+x1] === 2)*fx;
      const below = (mask[y1*cols+x0] === 2)*(1-fx) + (mask[y1*cols+x1] === 2)*fx;
      const blend = Math.max(0, Math.min(1, (above*(1-fy) + below*fy - .45) * 3.3));
      if (!blend) continue;
      const offset = 4 * (y * width + x);
      if (lateralMargin || (sy >= topLimit && sy <= bottomLimit &&
          (sx <= leftEdge + sideWidth || sx >= rightEdge - sideWidth))) {
        // Outside the conservative side outline, independent evidence from
        // this original pixel must still confirm the learned backdrop. Faint
        // paper, printed tabs and red form labels retain their native pixels.
        const sum = data[offset] + data[offset+1] + data[offset+2];
        if (sum < 48) continue;
        const r = data[offset]/sum-paperR, g = data[offset+1]/sum-paperG;
        const distance = Math.sqrt(r*r + g*g + (r+g)*(r+g));
        if (distance < Math.max(.14, 3*threshold) || r*rimR + g*rimG - (r+g)*rimB < .94*norm*distance) continue;
      }
      if (sy >= topLimit && sy <= bottomLimit) {
        const local = support[Math.round(sy)*cols+Math.round(sx)];
        if (!local || (local !== 2 && !clothAt(offset))) continue;
      }
      for (let channel = offset; channel < offset + 3; channel++) out[channel] += blend * (255 - data[channel]);
    }
  }
  return {width, height, data: out};
}
