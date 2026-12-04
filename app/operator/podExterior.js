// The detector erodes its mask by two analysis pixels. Protect a third pixel
// for sampling uncertainty, and use both axes to retain curled sheet tips.
// The separate geometric crop still applies its full 2% outward safety margin.
function protectedIntervals(starts, ends, width, height) {
  const bounds = new Int16Array(height * 2);
  for (let y = 0; y < height; y++) {
    let left = width, right = -1;
    for (let row = Math.max(0,y-3); row <= Math.min(height-1,y+3); row++) {
      left = Math.min(left,starts[row]); right = Math.max(right,ends[row]);
    }
    bounds[2*y] = right < left ? width : Math.max(0, left-3);
    bounds[2*y+1] = right < left ? -1 : Math.min(width-1, right+3);
  }
  return bounds;
}

// Whiten only native-resolution, edge-connected backdrop pixels. Paper,
// stamps, signatures and disconnected lookalike colors remain original.
export function cleanPodExterior(image, outline) {
  if (!outline || !image?.data || image.width !== outline.sourceWidth || image.height !== outline.sourceHeight) return image;
  const {width:w,height:h,leftByRow,rightByRow,topByColumn,bottomByColumn,paperR,paperG,threshold}=outline;
  if (!(w>=48 && h>=48 && w<=400 && h<=400 && threshold>0) ||
      leftByRow?.length!==h || rightByRow?.length!==h || topByColumn?.length!==w || bottomByColumn?.length!==w) return image;
  const {data,width,height}=image, rows=protectedIntervals(leftByRow,rightByRow,w,h), cols=protectedIntervals(topByColumn,bottomByColumn,h,w);
  // Every sheet component pixel falls within both spans. Their intersection
  // fills enclosed ink gaps while following the concave perimeter of curled paper.
  const inside=(x,y)=>(x>=rows[2*y] && x<=rows[2*y+1]) && (y>=cols[2*x] && y<=cols[2*x+1]);
  const minDistance=Math.max(.10,2.5*threshold), rim=[];
  let red=0,green=0,blue=0;
  function color(i, learn=false) {
    const sum=data[i]+data[i+1]+data[i+2];
    const chroma=Math.max(data[i],data[i+1],data[i+2])-Math.min(data[i],data[i+1],data[i+2]);
    if (sum < 38 || chroma < 18 || data[i+3] !== 255) return false;
    const r=data[i]/sum-paperR, g=data[i+1]/sum-paperG, b=-r-g;
    const length=Math.sqrt(r*r+g*g+b*b);
    if (!(length > minDistance)) return false;
    if (learn) { red+=r/length; green+=g/length; blue+=b/length; return true; }
    return r*red+g*green+b*blue >= .84*length;
  }
  // Use a backdrop color only when a majority of the exposed photo rim
  // actually supports it. Hues in folds may differ from the lit material.
  for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
    if ((x && x!==w-1 && y && y!==h-1) || inside(x,y)) continue;
    const i=4*(Math.floor((y+.5)*height/h)*width+Math.floor((x+.5)*width/w));
    rim.push(i); color(i,true);
  }
  const norm=Math.hypot(red,green,blue);
  if (!norm) return image;
  red/=norm; green/=norm; blue/=norm;
  if (rim.filter(i=>color(i)).length < Math.max(40,.55*rim.length)) return image;

  const mask=new Uint8Array(width*height), gridX=new Uint16Array(width);
  for (let x=0; x<width; x++) gridX[x]=Math.floor(x*w/width);
  for (let y=0; y<height; y++) {
    const gy=Math.floor(y*h/height), offset=y*width;
    for (let x=0; x<width; x++) {
      if (!inside(gridX[x],gy) && color(4*(offset+x))) mask[offset+x]=1;
    }
  }
  // Flood horizontal runs rather than storing one queue entry per pixel.
  // Only edge-connected runs are painted; the original RGBA buffer is never written.
  const stack=[], out=new Uint8ClampedArray(data);
  function seed(i) { if (mask[i]===1) stack.push(i); }
  for (let x=0; x<width; x++) { seed(x); seed((height-1)*width+x); }
  for (let y=1; y<height-1; y++) { seed(y*width); seed((y+1)*width-1); }
  while (stack.length) {
    const seed=stack.pop();
    if (mask[seed]!==1) continue;
    const start=seed-seed%width, end=start+width;
    let i=seed, above=false, below=false;
    while (i>start && mask[i-1]===1) i--;
    for (; i<end && mask[i]===1; i++) {
      mask[i]=2;
      const at=i*4;
      out[at]=out[at+1]=out[at+2]=255;
      const up=i>=width && mask[i-width]===1, down=i+width<mask.length && mask[i+width]===1;
      if (up && !above) stack.push(i-width);
      if (down && !below) stack.push(i+width);
      above=up; below=down;
    }
  }
  return {...image,width,height,data:out};
}
