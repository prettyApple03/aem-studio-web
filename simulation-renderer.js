import {springStiffness} from './spring-model.js';
import {elementStresses, supportReactions, STRESS_COMPONENTS} from './stress.js';

// Geometry follows routeb_aem.assemble: three DOFs per cell, x increasing first
// in each row, and zero initial separation between the two face attachments.
const colors = {
  ink: '#1c4248', edge: '#477d78', green: '#24786e', orange: '#ee5a22',
  gold: '#bc8030', purple: '#725e9a', paper: '#fafaf7', faint: '#a2b3ae',
  tension: '#a84013', compression: '#3449b8', shear: '#257967', zero: '#a0ada9',
  reaction: '#27506f'
};
const hitRegions = new WeakMap();
const springHitRegions = new WeakMap();
const fitCache = new WeakMap();
const caseFitCache = new WeakMap();
const forceRangeCache = new WeakMap();
const stressCache = new WeakMap();
const reactionCache = new WeakMap();
const stressRangeCache = new WeakMap();

function modelField(scene) {
  const {data, caseType, model, nu, comparisonCases = [caseType]} = scene;
  return {
    n: data.n, width: data.width_m, height: data.height_m,
    springsPerFace: data.springs_per_face, thickness: data.thickness_m,
    elasticModulus: data.e_gpa * 1e9, caseType, model, nu,
    dofs: scene.field || data.fields[caseType][model][String(nu)],
    // Edge sums of the support reactions (N) at full load, and the applied load.
    reactions: scene.reactions ?? data.reactions?.[caseType]?.[model]?.[String(nu)],
    appliedLoad: data.traction_mpa * 1e6 * data.thickness_m * data.height_m,
    tractionPa: data.traction_mpa * 1e6,
    comparisonCases: [...new Set([...comparisonCases, caseType])],
    comparisonSets: [...new Set([...comparisonCases, caseType])]
      .filter(key => data.fields[key]).map(key => ({caseType: key, fields: data.fields[key]})),
    caseFields: data.fields[caseType],
    comparisonFields: [...new Set([...comparisonCases, caseType])]
      .map(key => data.fields[key]).filter(Boolean)
  };
}

function center(field, cell) {
  return [(cell % field.n + 0.5) * field.width / field.n,
    (Math.floor(cell / field.n) + 0.5) * field.height / field.n];
}

function pose(field, cell, factor) {
  const [x, y] = center(field, cell);
  const k = cell * 3;
  const angle = field.dofs[k + 2] * factor;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const cx = x + field.dofs[k] * factor, cy = y + field.dofs[k + 1] * factor;
  return {
    center: [cx, cy], cos, sin,
    point(rx, ry) { return [cx + cos * rx - sin * ry, cy + sin * rx + cos * ry]; }
  };
}

function corners(field, frame) {
  const x = field.width / (2 * field.n), y = field.height / (2 * field.n);
  return [frame.point(-x,-y), frame.point(x,-y), frame.point(x,y), frame.point(-x,y)];
}

function interfaceOf(field, selected, requested) {
  const n = field.n, i = selected % n, j = Math.floor(selected / n);
  const vertical = requested !== 'top' && requested !== 'bottom';
  const step = vertical ? 1 : n;
  const coordinate = vertical ? i : j;
  const preferBefore = requested === 'left' || requested === 'bottom';
  const before = coordinate === n - 1 || (preferBefore && coordinate > 0);
  const adjacent = selected + (before ? -step : step);
  const a = Math.min(selected, adjacent), b = Math.max(selected, adjacent);
  const normal = vertical ? [1, 0] : [0, 1];
  const tangent = vertical ? [0, 1] : [1, 0];
  return {a, b, adjacent, vertical, normal, tangent,
    direction: vertical ? (before ? 'left' : 'right') : (before ? 'bottom' : 'top')};
}

function faceOffsets(field, face, fraction) {
  const dx = field.width / field.n, dy = field.height / field.n;
  const s = fraction - 0.5;
  return face.vertical
    ? [[dx/2, s*dy], [-dx/2, s*dy]]
    : [[s*dx, dy/2], [s*dx, -dy/2]];
}

function pointMotion(field, cell, offset) {
  const k = 3 * cell;
  return [field.dofs[k] - field.dofs[k+2] * offset[1],
    field.dofs[k+1] + field.dofs[k+2] * offset[0]];
}

function faceMotion(field, face, fraction) {
  const [offsetA, offsetB] = faceOffsets(field, face, fraction);
  const a = pointMotion(field, face.a, offsetA);
  const b = pointMotion(field, face.b, offsetB);
  const dx = b[0] - a[0], dy = b[1] - a[1];
  return face.vertical ? {normal: dx, shear: dy} : {normal: dy, shear: dx};
}

// The stiffness coefficients come from spring-model.js. A spring's displacement
// is projected from the solver DOFs in the original face axes, independently
// of the enlarged and rigidly rotated drawing.

function diagonalMotion(field, first, second, dx, dy) {
  const a = pointMotion(field, first, [dx / 2, dy / 2]);
  const b = pointMotion(field, second, [-dx / 2, -dy / 2]);
  return ((b[0] - a[0]) * dx + (b[1] - a[1]) * dy) / Math.hypot(dx, dy);
}

function diagonalSpring(field, cell) {
  if(field.model!=='diagonal')return null;
  const directionX=cell%field.n===field.n-1?-1:1;
  const directionY=Math.floor(cell/field.n)===field.n-1?-1:1;
  const neighbor=cell+directionX+field.n*directionY;
  const dx=directionX*field.width/field.n,dy=directionY*field.height/field.n;
  return {neighbor,extension:diagonalMotion(field,cell,neighbor,dx,dy)};
}

function chosenSpringIndex(field, index) {
  return Number.isInteger(index) && index >= 0 && index < field.springsPerFace
    ? index : Math.floor((field.springsPerFace - 1) / 2);
}

// Published numbers use the solver's linear spring vector, prior to any
// display amplification. Positive opening is separation. Positive slip is
// +y on a vertical face or +x on a horizontal face, looking from cell a to b.
export function cellReadout(field, selected, progress, options={}) {
  const i = selected % field.n, j = Math.floor(selected / field.n);
  const face = interfaceOf(field, selected, options.interfaceDirection || 'right');
  const midpoint = faceMotion(field, face, 0.5);
  const springIndex = chosenSpringIndex(field, options.springIndex);
  const attachment = faceMotion(field, face, (springIndex + .5) / field.springsPerFace);
  const stiffness = springStiffness(field);
  const faceStiffness = face.vertical ? stiffness.vertical : stiffness.horizontal;
  const k = 3 * selected;
  const diagonal=diagonalSpring(field,selected);
  return {i, j, ix:i+1, iy:j+1, neighborIndex:face.adjacent, interfaceDirection:face.direction,
    springIndex, normalExtensionMm:attachment.normal*progress*1000,
    shearExtensionMm:attachment.shear*progress*1000,
    normalForceN:faceStiffness.normal*attachment.normal*progress,
    shearForceN:faceStiffness.shear*attachment.shear*progress,
    diagonalForceN:diagonal?stiffness.diagonal*diagonal.extension*progress:null,
    diagonalNeighborIndex:diagonal?.neighbor??null,
    diagonalExtensionMm:diagonal?diagonal.extension*progress*1000:null,
    uxMm:field.dofs[k]*progress*1000, uyMm:field.dofs[k+1]*progress*1000,
    thetaMrad:field.dofs[k+2]*progress*1000, openingMm:midpoint.normal*progress*1000,
    slipMm:midpoint.shear*progress*1000};
}

function setupCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const w = Math.round(rect.width), h = Math.round(rect.height);
  if (!w || !h) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const physicalW = Math.round(w*dpr), physicalH = Math.round(h*dpr);
  if (canvas.width !== physicalW) canvas.width = physicalW;
  if (canvas.height !== physicalH) canvas.height = physicalH;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(physicalW/w, 0, 0, physicalH/h, 0, 0);
  ctx.clearRect(0,0,w,h);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  return {ctx,w,h};
}

function line(ctx, a, b, color, width=1) {
  ctx.strokeStyle = color; ctx.lineWidth = width;
  ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke();
}

function polygon(ctx, vertices, fill, stroke, width=1) {
  ctx.beginPath(); ctx.moveTo(...vertices[0]);
  for (let k=1;k<vertices.length;k++) ctx.lineTo(...vertices[k]);
  ctx.closePath();
  if (fill) {ctx.fillStyle=fill; ctx.fill();}
  if (stroke) {ctx.strokeStyle=stroke; ctx.lineWidth=width; ctx.stroke();}
}

function dot(ctx, p, r, fill) {
  ctx.fillStyle=fill; ctx.beginPath(); ctx.arc(...p,r,0,Math.PI*2); ctx.fill();
}

function label(ctx, text, x, y, {color=colors.ink,size=12,align='left',bold=false}={}) {
  ctx.textAlign=align; ctx.textBaseline='middle';
  ctx.font=(bold?'600 ':'')+size+'px "Noto Sans KR", "Malgun Gothic", sans-serif';
  ctx.fillStyle=color; ctx.fillText(text,x,y);
}

function arrow(ctx,a,b,color,width=1.5) {
  const dx=b[0]-a[0], dy=b[1]-a[1], d=Math.hypot(dx,dy);
  if(d<1) return;
  const ux=dx/d, uy=dy/d, size=Math.min(5,d*.35);
  line(ctx,a,b,color,width);
  polygon(ctx,[b,[b[0]-size*ux+size*.55*uy,b[1]-size*uy-size*.55*ux],
    [b[0]-size*ux-size*.55*uy,b[1]-size*uy+size*.55*ux]],color,null);
}

function background(ctx,w,h) {
  ctx.fillStyle=colors.paper; ctx.fillRect(0,0,w,h);
  ctx.fillStyle='#cbd8d230';
  for(let y=10;y<h;y+=16)for(let x=10;x<w;x+=16)ctx.fillRect(x,y,1.4,1.4);
}

function projection(bounds,rect) {
  const [x0,y0,x1,y1]=bounds, [left,top,right,bottom]=rect;
  const scale=Math.min((right-left)/Math.max(x1-x0,1e-12),(bottom-top)/Math.max(y1-y0,1e-12));
  const ox=(left+right)/2-(x0+x1)*scale/2, oy=(top+bottom)/2+(y0+y1)*scale/2;
  return p=>[ox+p[0]*scale,oy-p[1]*scale];
}

function fullBounds(field,scale) {
  const old=fitCache.get(field.dofs);
  if(old && old.scale===scale) return old;
  let xmin=0, ymin=0, xmax=field.width, ymax=field.height, maxMotion=0;
  for(let id=0;id<field.n*field.n;id++) {
    for(const [x,y] of corners(field,pose(field,id,scale))) {
      xmin=Math.min(x,xmin); ymin=Math.min(y,ymin);
      xmax=Math.max(x,xmax); ymax=Math.max(y,ymax);
    }
    maxMotion=Math.max(maxMotion,Math.hypot(field.dofs[id*3],field.dofs[id*3+1]));
  }
  const value={scale,bounds:[xmin,ymin,xmax,ymax],maxMotion};
  fitCache.set(field.dofs,value); return value;
}

function caseBounds(field, caseFields, scale) {
  const saved=caseFitCache.get(caseFields);
  if(saved?.scale===scale)return saved;
  const fields=Object.values(caseFields).flatMap(Object.values);
  const fits=fields.map(dofs=>fullBounds({...field,dofs},scale));
  const fit=mergeBounds(fits,scale);
  caseFitCache.set(caseFields,fit);
  return fit;
}

function mergeBounds(fits,scale) {
  const bounds=[
    Math.min(...fits.map(f=>f.bounds[0])),Math.min(...fits.map(f=>f.bounds[1])),
    Math.max(...fits.map(f=>f.bounds[2])),Math.max(...fits.map(f=>f.bounds[3]))
  ];
  return {scale,bounds,maxMotion:Math.max(...fits.map(f=>f.maxMotion))};
}

// Use common limits across both spring laws, Poisson ratios and compared cases.
function comparisonBounds(field,scale) {
  const cases=field.comparisonFields ?? (field.caseFields ? [field.caseFields] : []);
  return cases.length
    ? mergeBounds(cases.map(caseFields=>caseBounds(field,caseFields,scale)),scale)
    : fullBounds(field,scale);
}

function peakSpringForce(field) {
  const {n,springsPerFace:count}=field;
  const stiffness=springStiffness(field);
  const dx=field.width/n, dy=field.height/n;
  let peak=0;
  for(let row=0;row<n;row++)for(let col=0;col<n;col++){
    const a=row*n+col;
    for(const vertical of [true,false]){
      if(vertical?col===n-1:row===n-1)continue;
      const face={a,b:a+(vertical?1:n),vertical};
      const faceStiffness=vertical?stiffness.vertical:stiffness.horizontal;
      // The linearized relative displacement is affine along a face.
      // Checking the first and last attachment therefore finds its maximum.
      for(const fraction of [.5/count,1-.5/count]){
        const {normal,shear}=faceMotion(field,face,fraction);
        peak=Math.max(peak,Math.abs(faceStiffness.normal*normal),Math.abs(faceStiffness.shear*shear));
      }
    }
    if(field.model==='diagonal'&&col<n-1&&row<n-1){
      peak=Math.max(peak,Math.abs(stiffness.diagonal*diagonalMotion(field,a,a+n+1,dx,dy)),
        Math.abs(stiffness.diagonal*diagonalMotion(field,a+1,a+n,-dx,dy)));
    }
  }
  return Number.isFinite(peak)?peak:0;
}

function comparisonForceLimit(field) {
  const cases=field.comparisonFields ?? (field.caseFields ? [field.caseFields] : []);
  if(!cases.length)return peakSpringForce(field);
  return Math.max(...cases.map(caseFields=>{
    if(!forceRangeCache.has(caseFields)){
      let max=0;
      for(const [model,byNu] of Object.entries(caseFields)){
        for(const [nu,dofs] of Object.entries(byNu)){
          max=Math.max(max,peakSpringForce({...field,model,nu:Number(nu),dofs}));
        }
      }
      forceRangeCache.set(caseFields,max);
    }
    return forceRangeCache.get(caseFields);
  }));
}

function forceStyle(force, limit, shear=false) {
  const ratio=limit>0 ? Math.min(1,Math.abs(force)/limit) : 0;
  if(!Number.isFinite(ratio)||ratio<1e-7)return {color:colors.zero,width:.7,visible:false};
  return {color:shear?colors.shear:force>0?colors.tension:colors.compression,
    width:.85+3.25*ratio,visible:true};
}

function forceMarker(ctx, center, direction, force, limit, shear=false) {
  const style=forceStyle(force,limit,shear);
  if(!style.visible)return;
  const len=shear?2.4:3.6;
  const length=Math.hypot(...direction);
  const dx=direction[0]*len/length,dy=-direction[1]*len/length;
  line(ctx,[center[0]-dx,center[1]-dy],[center[0]+dx,center[1]+dy],style.color,style.width);
}

// On a dense grid the individual spring markers overlap into noise. Below
// DENSE_CELL_PIXELS per element the overview colours each shared face by the
// normal spring force at its midpoint instead; shear and diagonal forces stay
// available in the face detail and its readout.
const DENSE_CELL_PIXELS=20;
const MARKER_SPACING_PIXELS=6;

// Below FINE_CELL_PIXELS per element (80 x 80 on most screens)
// single elements and springs are no longer resolved. The overview then draws
// the elements in a few batched paths and leaves out the spring links, so that
// tens of thousands of elements still play back smoothly.
const FINE_CELL_PIXELS=7;
const FILL_LEVELS=64;
const FORCE_LEVELS=16;

// Dense-grid face forces are grouped by sign and strength and stroked as one
// path per group; a separate stroke per face is too slow on fine grids.
function forceEdgeGroups() {
  return {tension:Array.from({length:FORCE_LEVELS+1},()=>[]),compression:Array.from({length:FORCE_LEVELS+1},()=>[])};
}

function forceEdge(groups, a, b, force, limit, minimumRatio) {
  const ratio=limit>0 ? Math.min(1,Math.abs(force)/limit) : 0;
  if(!Number.isFinite(ratio)||ratio<minimumRatio)return;
  groups[force>0?'tension':'compression'][Math.round(ratio*FORCE_LEVELS)].push(a,b);
}

function strokeForceEdges(ctx, groups, cellPixels) {
  ctx.save();
  ctx.lineCap='butt';
  ctx.lineWidth=Math.max(1,Math.min(3.2,cellPixels*.3));
  for(const sign of ['tension','compression'])groups[sign].forEach((points,level)=>{
    if(!points.length)return;
    ctx.globalAlpha=.1+.9*(level/FORCE_LEVELS)**.6;
    ctx.strokeStyle=colors[sign];
    ctx.beginPath();
    for(let k=0;k<points.length;k+=2){ctx.moveTo(points[k][0],points[k][1]);ctx.lineTo(points[k+1][0],points[k+1][1]);}
    ctx.stroke();
  });
  ctx.restore();
}

// Face forces of a fine grid, straight from the element rectangles. At the
// middle of a face the rotations of the two elements do not contribute, so the
// normal extension is the difference of the two centre displacements along
// the face normal (compare faceMotion at fraction 0.5).
function drawFineFaceForces(ctx, field, rects, stiffness, progress, limit, cellPixels) {
  const n=field.n, d=field.dofs, width=Math.max(1,Math.min(3.2,cellPixels*.3));
  const groups={tension:Array.from({length:FORCE_LEVELS+1},()=>[]),compression:Array.from({length:FORCE_LEVELS+1},()=>[])};
  const add=(force,x,y,w,h)=>{
    const ratio=limit>0?Math.min(1,Math.abs(force)/limit):0;
    if(Number.isFinite(ratio)&&ratio>=.03)groups[force>0?'tension':'compression'][Math.round(ratio*FORCE_LEVELS)].push(x,y,w,h);
  };
  for(let j=0;j<n;j++)for(let i=0;i<n;i++){
    const a=j*n+i, k=4*a;
    if(i<n-1){
      const b=a+1, x=(rects[k]+rects[k+2]+rects[4*b])/2;
      add((d[3*b]-d[3*a])*stiffness.vertical.normal*progress,x-width/2,rects[k+1],width,rects[k+3]);
    }
    if(j<n-1){
      const b=a+n, y=(rects[k+1]+rects[4*b+1]+rects[4*b+3])/2;
      add((d[3*b+1]-d[3*a+1])*stiffness.horizontal.normal*progress,rects[k],y-width/2,rects[k+2],width);
    }
  }
  ctx.save();
  for(const sign of ['tension','compression'])groups[sign].forEach((values,level)=>{
    if(!values.length)return;
    ctx.globalAlpha=.1+.9*(level/FORCE_LEVELS)**.6;
    ctx.fillStyle=colors[sign];
    for(let k=0;k<values.length;k+=4)ctx.fillRect(values[k],values[k+1],values[k+2],values[k+3]);
  });
  ctx.restore();
}

// Outline of each element rectangle [x, y, width, height]. The corners are
// joined with lineTo: rect() and closePath() become very slow in Chrome once a
// path holds thousands of sub-paths.
function traceRects(ctx, rects) {
  ctx.beginPath();
  for(let k=0;k<rects.length;k+=4){
    const x=rects[k], y=rects[k+1], right=x+rects[k+2], bottom=y+rects[k+3];
    ctx.moveTo(x,y);ctx.lineTo(right,y);ctx.lineTo(right,bottom);ctx.lineTo(x,bottom);ctx.lineTo(x,y);
  }
}

function drawForceLegend(ctx,y,dense=false) {
  let left=16;
  const entries=[['인장',colors.tension],['압축',colors.compression]];
  if(!dense)entries.push(['전단',colors.shear]);
  for(const [name,color] of entries){
    line(ctx,[left,y],[left+15,y],color,2.2);
    label(ctx,name,left+20,y,{size:11});
    left+=50;
  }
  if(dense)label(ctx,'조밀 격자: 면 중앙 법선력만 표시',left,y,{size:11,color:'#5f7970'});
}

// ----- Element stress shading -----
// Element stresses at full load, see stress.js; kept per displacement field.
function stressesOf(field) {
  if(!stressCache.has(field.dofs))stressCache.set(field.dofs,elementStresses(field));
  return stressCache.get(field.dofs);
}

// Colour limit of a stress component [Pa]: common to both models, every
// Poisson ratio and the compared cases, like the displacement shading. The
// fixed corners of the wall concentrate stress more and more as the mesh is
// refined, so the limit is the STRESS_LIMIT_QUANTILE quantile of |stress| on
// each field rather than the peak; larger values take the end colour.
const STRESS_LIMIT_QUANTILE=.98;
function stressLimit(field, component) {
  let limit=0;
  for(const {caseType,fields} of field.comparisonSets){
    if(!stressRangeCache.has(fields)){
      const limits=[0,0,0];
      for(const [model,byNu] of Object.entries(fields))for(const [nu,dofs] of Object.entries(byNu)){
        const values=stressesOf({...field,caseType,model,nu:Number(nu),dofs});
        const size=values.length/3, magnitudes=new Float64Array(size);
        for(let c=0;c<3;c++){
          for(let k=0;k<size;k++)magnitudes[k]=Math.abs(values[3*k+c]);
          magnitudes.sort();
          limits[c]=Math.max(limits[c],magnitudes[Math.ceil(STRESS_LIMIT_QUANTILE*size)-1]);
        }
      }
      stressRangeCache.set(fields,limits);
    }
    limit=Math.max(limit,stressRangeCache.get(fields)[component]);
  }
  // A component that is zero up to rounding (shear in the standard panel) stays neutral.
  return Math.max(limit,1e-3*field.tractionPa);
}

// Diverging: compression (blue) - neutral - tension (rust), value in [-1, 1].
const STRESS_NEUTRAL=[233,238,236], STRESS_TENSION=[190,84,36], STRESS_COMPRESSION=[62,88,200];
function stressColor(value) {
  const f=Math.max(-1,Math.min(1,value)), end=f<0?STRESS_COMPRESSION:STRESS_TENSION, t=Math.abs(f);
  return 'rgb('+STRESS_NEUTRAL.map((v,k)=>Math.round(v+(end[k]-v)*t)).join(',')+')';
}

export const SHADES={u:'|u|',sxx:'σx',syy:'σy',txy:'τxy'};

function cellColor(fraction) {
  const f=Math.max(0,Math.min(1,fraction));
  const a=[224,238,233], b=[49,132,118];
  return 'rgb('+a.map((v,k)=>Math.round(v+(b[k]-v)*f)).join(',')+')';
}

function drawReference(ctx,field,toScreen,fine) {
  ctx.setLineDash([3,4]);
  for (let k=0;k<=field.n;k+=fine?field.n:1){
    const x=k*field.width/field.n, y=k*field.height/field.n;
    line(ctx,toScreen([x,0]),toScreen([x,field.height]),'#627b7885',0.8);
    line(ctx,toScreen([0,y]),toScreen([field.width,y]),'#627b7885',0.8);
  }
  ctx.setLineDash([]);
}

function drawSupports(ctx,field,toScreen,poses,cellPixels) {
  const cellW=field.width/field.n, cellH=field.height/field.n;
  const every=Math.max(1,Math.ceil(7/cellPixels));
  const triangle=(x,y,edge)=>{
    const d=3.2;
    const v=edge==='left'?[[x-2,y],[x-2-d,y-d],[x-2-d,y+d]]:
      edge==='top'?[[x,y-2],[x-d,y-2-d],[x+d,y-2-d]]:
      [[x,y+2],[x-d,y+2+d],[x+d,y+2+d]];
    polygon(ctx,v,'#7e9790',null);
  };
  for(let k=0;k<field.n;k++){
    if(field.caseType==='wall'){
      const a=toScreen(poses[k].point(-cellW/2,-cellH/2));
      const b=toScreen(poses[k].point(cellW/2,-cellH/2));
      line(ctx,[a[0],a[1]+3],[b[0],b[1]+3],'#688680',2);
      if(k%every===0)line(ctx,[a[0]+4,a[1]+3],[a[0],a[1]+8],'#8fa8a1');
    } else if(k%every===0 || k===field.n-1) {
      // ux is fixed on the left column. The confined panel also fixes uy on the
      // bottom and top rows; free tension only pins uy of the bottom-left element.
      triangle(...toScreen(poses[k*field.n].point(-cellW/2,0)),'left');
      if(field.caseType==='panel' || k===0)triangle(...toScreen(poses[k].point(0,-cellH/2)),'bottom');
      if(field.caseType==='panel')triangle(...toScreen(poses[field.n*(field.n-1)+k].point(0,cellH/2)),'top');
    }
  }
}

// Load arrows are LOAD_ARROW_PIXELS long at full load. The vertical reactions
// of the confined panel are a fraction (about nu) of that load, so their arrows
// use a REACTION_ARROW_GAIN times larger scale to stay visible; the canvas says so.
const LOAD_ARROW_PIXELS=23;
const REACTION_ARROW_GAIN=3;
const REACTION_ROOM_PIXELS=26;

const ARROW_SPACING_PIXELS=9;

// Which of n elements along an edge carry an arrow: every one while they are
// ARROW_SPACING_PIXELS apart, otherwise evenly thinned with both ends kept.
function arrowIndices(n,cellPixels) {
  const every=Math.max(1,Math.ceil(ARROW_SPACING_PIXELS/cellPixels));
  const count=Math.min(n,Math.max(2,Math.floor((n-1)/every)+1));
  return Array.from({length:count},(_,k)=>Math.round(k*(n-1)/Math.max(1,count-1)));
}

// A distributed force the way structural drawings show it: a faint band along
// the whole stretch it acts on, closed by a line, with the arrows inside. The
// band says the force is spread over the edge; the arrows only give direction.
// near and far are the two long sides of the band, in the same order.
function forceBand(ctx,near,far,color) {
  polygon(ctx,[...near,...far.slice().reverse()],color+'26',null);
  ctx.beginPath();
  far.forEach(([x,y],k)=>k?ctx.lineTo(x,y):ctx.moveTo(x,y));
  ctx.strokeStyle=color+'b0';ctx.lineWidth=1;ctx.lineJoin='round';ctx.stroke();
}

// The traction acts on every element of the right column (q·t·dy each).
function drawEdgeLoad(ctx,field,toScreen,poses,progress,cellPixels) {
  const n=field.n, halfW=field.width/n/2, halfH=field.height/n/2, length=LOAD_ARROW_PIXELS*progress;
  if(length<1)return;
  // The band runs through the middle of each loaded face and ends at the outer
  // corners; following every corner would make it jagged where elements turn.
  const near=[],far=[];
  const through=(j,ry)=>{
    const [x,y]=toScreen(poses[j*n+n-1].point(halfW,ry));
    near.push([x+3,y]);far.push([x+4+length,y]);
  };
  through(0,-halfH);
  for(let j=0;j<n;j++)through(j,0);
  through(n-1,halfH);
  forceBand(ctx,near,far,colors.orange);
  for(const j of arrowIndices(n,cellPixels)){
    const [x,y]=toScreen(poses[j*n+n-1].point(halfW,0));
    arrow(ctx,[x+3,y],[x+4+length,y],colors.orange,1.6);
  }
}

// Support reactions at full load per element, see stress.js; kept per displacement field.
function reactionsOf(field) {
  if(!reactionCache.has(field.dofs))reactionCache.set(field.dofs,supportReactions(field));
  return reactionCache.get(field.dofs);
}

// Vertical reactions of the confined panel: every element of the top and of
// the bottom row is held, and each gets its own reaction. The band is stepped,
// one step per element, as long as that element's reaction arrow; the arrows
// point the way the support pushes or pulls the panel (+y is up). An arrow of
// the load stands for the load on one element, q·t·dy, and so does the scale here.
function drawPanelReactions(ctx,field,toScreen,poses,progress,cellPixels) {
  if(field.caseType!=='panel' || !(field.appliedLoad>0) || !(progress>0))return;
  const n=field.n, halfW=field.width/n/2, halfH=field.height/n/2, values=reactionsOf(field);
  const pixels=value=>LOAD_ARROW_PIXELS*REACTION_ARROW_GAIN*progress*value*n/field.appliedLoad;
  const shown=new Set(arrowIndices(n,cellPixels));
  for(const [row,edge,outward] of [[n-1,halfH,-1],[0,-halfH,1]]){
    const near=[],far=[],arrows=[];
    let longest=0;
    for(let i=0;i<n;i++){
      const id=row*n+i, length=pixels(values[2*id+1]);   // + means the force acts upward
      longest=Math.max(longest,Math.abs(length));
      for(const rx of [-halfW,halfW]){
        const [x,y]=toScreen(poses[id].point(rx,edge));
        near.push([x,y+outward*8]);far.push([x,y+outward*(8+Math.abs(length))]);
      }
      if(shown.has(i)){
        const [x,y]=toScreen(poses[id].point(0,edge));
        const from=y+outward*8, to=from+outward*Math.abs(length);
        // Screen y grows downward: an upward force points to smaller y.
        const headAtFar=(outward<0)===(length>0);
        arrows.push(headAtFar?[[x,from],[x,to]]:[[x,to],[x,from]]);
      }
    }
    if(longest<1)continue;
    forceBand(ctx,near,far,colors.reaction);
    for(const [a,b] of arrows)arrow(ctx,a,b,colors.reaction,1.6);
  }
}

function drawOverviewConnections(ctx,field,frames,toScreen,face,options) {
  // All colored segments connect the two moved images of the SAME shared
  // attachment. Single pixels in the rest configuration coincide by design.
  const n=field.n, count=field.springsPerFace;
  const {selected,showForces,progress,forceLimit,cellPixels,denseForces,fine,rects}=options;
  const stiffness=showForces?springStiffness(field):null;
  const hx=field.width/n/2, hy=field.height/n/2;
  const fineForces=denseForces&&fine&&Boolean(rects);
  if(fineForces)drawFineFaceForces(ctx,field,rects,stiffness,progress,forceLimit,cellPixels);
  const edges=denseForces&&!fineForces?forceEdgeGroups():null;
  // On fine grids only the links around the selected element are drawn; the
  // face forces of a fine grid were drawn above.
  const linksNearSelectionOnly=fine&&!showForces, si=selected%n, sj=Math.floor(selected/n);
  const inspectedDiagonal=diagonalSpring(field,selected)?.neighbor;
  // Dense grids cannot resolve every attachment on the overview. Keep the
  // selected face complete and sample the other faces to keep playback smooth.
  const sampledCount=Math.min(count,Math.max(1,Math.floor(6500/(2*n*(n-1)))));
  // Force markers also need a few pixels between neighbours to stay legible.
  const markerCount=showForces?Math.min(sampledCount,Math.max(1,Math.floor(cellPixels/MARKER_SPACING_PIXELS))):sampledCount;
  for(let j=0;j<n;j++)for(let i=0;i<n;i++){
    if((linksNearSelectionOnly||fineForces)&&(Math.abs(i-si)>1||Math.abs(j-sj)>1))continue;
    const a=j*n+i;
    for(const vertical of [true,false]){
      if(vertical?i===n-1:j===n-1)continue;
      const b=a+(vertical?1:n), active=a===face.a&&b===face.b;
      if(fineForces)continue;
      if(denseForces){
        // Ends of the shared edge, averaged between the two moved bodies.
        const ends=vertical?[[hx,-hy],[hx,hy]]:[[-hx,hy],[hx,hy]];
        const [p,q]=ends.map(([rx,ry])=>{
          const onA=toScreen(frames[a].point(rx,ry));
          const onB=toScreen(frames[b].point(vertical?-rx:rx,vertical?ry:-ry));
          return [(onA[0]+onB[0])/2,(onA[1]+onB[1])/2];
        });
        const faceStiffness=vertical?stiffness.vertical:stiffness.horizontal;
        forceEdge(edges,p,q,faceMotion(field,{a,b,vertical},.5).normal*faceStiffness.normal*progress,forceLimit,1e-7);
        continue;
      }
      if(linksNearSelectionOnly&&!active)continue;
      const contactCount=active?count:markerCount;
      for(let index=0;index<contactCount;index++){
        const s=Math.floor((index+.5)*count/contactCount);
        const fraction=(s+.5)/count;
        const [ra,rb]=faceOffsets(field,{vertical},fraction);
        const pa=toScreen(frames[a].point(...ra)), pb=toScreen(frames[b].point(...rb));
        if(showForces){
          const motion=faceMotion(field,{a,b,vertical},fraction);
          const faceStiffness=vertical?stiffness.vertical:stiffness.horizontal;
          const position=[(pa[0]+pb[0])/2,(pa[1]+pb[1])/2];
          forceMarker(ctx,position,vertical?[1,0]:[0,1],motion.normal*faceStiffness.normal*progress,forceLimit);
          forceMarker(ctx,position,vertical?[0,1]:[1,0],motion.shear*faceStiffness.shear*progress,forceLimit,true);
        } else if (active || Math.hypot(pa[0]-pb[0],pa[1]-pb[1])>.85){
          line(ctx,pa,pb,active?colors.gold:'#355f614f',active?1.5:.8);
        }
        if(active&&(!showForces||s===chosenSpringIndex(field,options.springIndex)))dot(ctx,pa,1.5,colors.gold);
      }
    }
    if(field.model!=='diagonal'||i===n-1||j===n-1)continue;
    for(const [first,second,rx] of [[a,a+n+1,hx],[a+1,a+n,-hx]]){
      const p=toScreen(frames[first].point(rx,hy)), q=toScreen(frames[second].point(-rx,-hy));
      const active=first===selected||second===selected;
      if(linksNearSelectionOnly&&!active)continue;
      const inspected=active&&(first===inspectedDiagonal||second===inspectedDiagonal);
      if(denseForces){
        // Omitted on dense grids; see DENSE_CELL_PIXELS.
      } else if(showForces){
        const extension=diagonalMotion(field,first,second,2*rx,2*hy);
        forceMarker(ctx,[(p[0]+q[0])/2,(p[1]+q[1])/2],[rx,hy],extension*stiffness.diagonal*progress,forceLimit);
      } else {
        line(ctx,p,q,active?colors.purple:'#8a76a84d',inspected?2.6:active?1.5:0.8);
      }
      if(active){
        ctx.setLineDash([2,3]);
        line(ctx,toScreen(frames[first].center),p,colors.purple,inspected?1.8:0.8);
        line(ctx,q,toScreen(frames[second].center),colors.purple,inspected?1.8:0.8);
        ctx.setLineDash([]); dot(ctx,p,2,colors.purple);dot(ctx,q,2,colors.purple);
        if(inspected) {
          ctx.strokeStyle=colors.purple;ctx.lineWidth=1.2;
          ctx.beginPath();ctx.arc((p[0]+q[0])/2,(p[1]+q[1])/2,4.2,0,2*Math.PI);ctx.stroke();
        }
      }
    }
  }
  if(edges)strokeForceEdges(ctx,edges,cellPixels);
}

function drawOverview(canvas,field,options,face) {
  const surface=setupCanvas(canvas);if(!surface)return;
  const {ctx,w,h}=surface, {selected,progress,amplification}=options;
  background(ctx,w,h);
  const fit=comparisonBounds(field,amplification);
  // Views that include the confined panel keep room above and below the grid
  // for its reaction arrows; both canvases of a comparison use the same room.
  const reactionRoom=field.comparisonCases.includes('panel')?REACTION_ROOM_PIXELS:0;
  const screen=projection(fit.bounds,[33,(options.showForces?54:36)+reactionRoom,w-46,h-32-reactionRoom]);
  const cellPixels=Math.abs(screen([field.width/field.n,0])[0]-screen([0,0])[0]);
  const denseForces=options.showForces&&cellPixels<DENSE_CELL_PIXELS;
  // Under the face colours the |u| shading is kept, but paler.
  const fillGain=denseForces?.3:1;
  const fine=cellPixels<FINE_CELL_PIXELS;
  const frames=[],shapes=[];
  // Fine grids: elements this small are drawn as their bounding rectangles,
  // kept as [x, y, width, height] per element. fillRect is far cheaper than
  // filling paths with thousands of quadrilaterals, and the rotation of an
  // element a few pixels wide is not visible.
  const rects=fine?new Float32Array(4*field.n*field.n):null;
  const levels=fine?Array.from({length:FILL_LEVELS+1},()=>[]):null;
  const origin=screen([0,0]), pixelsPerMetre=cellPixels*field.n/field.width;
  const halfW=field.width/field.n/2, halfH=field.height/field.n/2;
  // Fill: displacement magnitude (0 to 1), or a stress component (-1 to 1) of
  // the current load step against its colour limit.
  const component=STRESS_COMPONENTS[options.shade];
  const stress=component===undefined?null:{values:stressesOf(field),limit:stressLimit(field,component)};
  const fillOf=stress?value=>stressColor(fillGain*value):value=>cellColor(fillGain*value);
  const levelOf=stress?value=>Math.round((value+1)/2*FILL_LEVELS):value=>Math.round(value*FILL_LEVELS);
  const valueOfLevel=stress?level=>2*level/FILL_LEVELS-1:level=>level/FILL_LEVELS;
  for(let id=0;id<field.n*field.n;id++){
    const frame=pose(field,id,progress*amplification);
    let fraction;
    if(stress)fraction=Math.max(-1,Math.min(1,stress.values[3*id+component]*progress/stress.limit));
    else{
      const u=Math.hypot(field.dofs[3*id],field.dofs[3*id+1])*progress;
      fraction=fit.maxMotion?Math.min(1,u/fit.maxMotion):0;
    }
    frames.push(frame);
    if(fine){
      const ex=(Math.abs(frame.cos)*halfW+Math.abs(frame.sin)*halfH)*pixelsPerMetre;
      const ey=(Math.abs(frame.sin)*halfW+Math.abs(frame.cos)*halfH)*pixelsPerMetre;
      rects[4*id]=origin[0]+frame.center[0]*pixelsPerMetre-ex;
      rects[4*id+1]=origin[1]-frame.center[1]*pixelsPerMetre-ey;
      rects[4*id+2]=2*ex; rects[4*id+3]=2*ey;
      levels[levelOf(fraction)].push(id);
      continue;
    }
    const vertices=corners(field,frame).map(screen);
    polygon(ctx,vertices,fillOf(fraction),denseForces?'#56857c55':'#56857c',.85);
    shapes.push(vertices);
  }
  const shapeOf=id=>shapes[id]??corners(field,frames[id]).map(screen);
  if(fine){
    // One shade at a time. The rectangles overlap by a fraction of a pixel so
    // that antialiasing leaves no gaps between neighbours.
    levels.forEach((group,level)=>{
      if(!group.length)return;
      ctx.fillStyle=fillOf(valueOfLevel(level));
      for(const id of group)ctx.fillRect(rects[4*id]-.35,rects[4*id+1]-.35,rects[4*id+2]+.7,rects[4*id+3]+.7);
    });
    // Element outlines while they are still a few pixels wide.
    if(cellPixels>=4){
      traceRects(ctx,rects);
      ctx.strokeStyle=denseForces?'#56857c2e':'#56857c66';ctx.lineWidth=.5;ctx.stroke();
    }
  }
  if(options.showReference)drawReference(ctx,field,screen,fine);
  if(options.showSprings||options.showForces)drawOverviewConnections(ctx,field,frames,screen,face,{...options,cellPixels,denseForces,fine,rects});
  drawSupports(ctx,field,screen,frames,cellPixels);
  drawPanelReactions(ctx,field,screen,frames,progress,cellPixels);
  drawEdgeLoad(ctx,field,screen,frames,progress,cellPixels);
  ctx.setLineDash([4,3]); polygon(ctx,shapeOf(face.adjacent),null,'#4c715f',1.5);ctx.setLineDash([]);
  polygon(ctx,shapeOf(selected),null,'#fff',4);
  polygon(ctx,shapeOf(selected),null,colors.ink,2.2);
  const p=screen(frames[selected].center);dot(ctx,p,3.2,'#fff');dot(ctx,p,1.7,colors.ink);
  hitRegions.set(canvas,fine?{rects}:shapes);
  const bx=16, by=16;
  let shadeEnd;                 // right end of the shade legend, the load legend stays clear of it
  label(ctx,SHADES[stress?options.shade:'u'],bx,by,{bold:true});
  if(stress){
    // Compression on the left, tension on the right; beyond the limit the end colour.
    const ramp=ctx.createLinearGradient(bx+28,0,bx+88,0);
    ramp.addColorStop(0,stressColor(-fillGain));ramp.addColorStop(.5,stressColor(0));ramp.addColorStop(1,stressColor(fillGain));
    ctx.fillStyle=ramp;ctx.fillRect(bx+28,by-3,60,6);
    ctx.fillStyle='#5f797088';ctx.fillRect(bx+57.5,by-5,1,10);
    const limit=(stress.limit/1e6).toPrecision(3);
    label(ctx,'−'+limit+' … +'+limit+' MPa',bx+95,by,{size:11});
    shadeEnd=bx+95+ctx.measureText('−'+limit+' … +'+limit+' MPa').width;
  } else {
    const ramp=ctx.createLinearGradient(bx+24,0,bx+65,0);
    ramp.addColorStop(0,cellColor(0));ramp.addColorStop(1,cellColor(fillGain));
    ctx.fillStyle=ramp;ctx.fillRect(bx+24,by-3,42,6);
    label(ctx,'0 – '+(fit.maxMotion*1000).toFixed(3)+' mm',bx+73,by,{size:11});
    shadeEnd=bx+73+ctx.measureText('0 – '+(fit.maxMotion*1000).toFixed(3)+' mm').width;
  }
  if(options.showForces)drawForceLegend(ctx,by+20,denseForces);
  const axis=[18,h-12];
  arrow(ctx,axis,[axis[0]+19,axis[1]],colors.ink,1);
  arrow(ctx,axis,[axis[0],axis[1]-19],colors.ink,1);
  label(ctx,'x',axis[0]+24,axis[1],{size:11});label(ctx,'y',axis[0],axis[1]-25,{size:11,align:'center'});
  // What the arrows stand for. Both forces are spread over a whole edge, and
  // the legends say so, in the longest wording that fits beside what is already there.
  const legend=(wordings,y,color,vertical,left)=>{
    const right=w-12;
    ctx.font='11px "Noto Sans KR", "Malgun Gothic", sans-serif';
    const chosen=wordings.find(text=>right-ctx.measureText(text).width-26>=left);
    if(!chosen)return;
    label(ctx,chosen,right,y,{size:11,align:'right',color});
    const x=right-ctx.measureText(chosen).width-9;
    if(vertical)arrow(ctx,[x,y+6],[x,y-7],color,1.6);else arrow(ctx,[x-9,y],[x+4,y],color,1.6);
  };
  legend(['분포하중 · 오른쪽 변 전체에 고르게 작용','분포하중 · 오른쪽 변 전체','분포하중 · 변 전체'],by,colors.orange,false,shadeEnd+10);
  if(field.caseType==='panel')legend(['수직 반력 · 윗변과 아랫변 전체, 요소마다 (하중 화살표의 '+REACTION_ARROW_GAIN+'배 축척)',
    '수직 반력 · 윗변·아랫변 전체 ('+REACTION_ARROW_GAIN+'배 축척)','수직 반력 · 변 전체 ('+REACTION_ARROW_GAIN+'배)'],h-12,colors.reaction,true,52);
}

// The detail is an exploded view. A constant visual separation is added on
// either side of the interface, so a zero-length pair remains legible at 0%.
function drawCoil(ctx,a,b,color,width=1.3) {
  const dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
  if(length<3){line(ctx,a,b,color,width);return;}
  const amplitude=Math.min(2.5,length*.1);
  ctx.beginPath();ctx.moveTo(...a);
  for(let k=0;k<=8;k++){
    const t=.15+.7*k/8,offset=k===0||k===8?0:(k%2===0?-1:1)*amplitude;
    ctx.lineTo(a[0]+dx*t-offset*dy/length,a[1]+dy*t+offset*dx/length);
  }
  ctx.lineTo(...b);ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke();
}

function drawDetail(canvas,field,options,face) {
  const surface=setupCanvas(canvas);if(!surface)return;
  const {ctx,w,h}=surface;
  background(ctx,w,h);
  const dx=field.width/field.n,dy=field.height/field.n;
  const gap=(face.vertical?dx:dy)*.23;
  const midpoint=(u,v)=>[(u[0]+v[0])/2,(u[1]+v[1])/2];
  const factor=options.amplification*options.progress;
  const a=pose(field,face.a,factor),b=pose(field,face.b,factor);
  const mid=midpoint(a.center,b.center);
  const zeroMid=midpoint(center(field,face.a),center(field,face.b));
  const fullA=pose(field,face.a,options.amplification),fullB=pose(field,face.b,options.amplification);
  const fullMid=midpoint(fullA.center,fullB.center);
  const shifted=(point,id,refMid=mid)=>{
    const offset=(id===face.a?-1:1)*gap;
    return [point[0]-refMid[0]+offset*face.normal[0],point[1]-refMid[1]+offset*face.normal[1]];
  };
  const group=[];
  for(const [id,full] of [[face.a,fullA],[face.b,fullB]]){
    group.push(...corners(field,full).map(p=>shifted(p,id,fullMid)));
    group.push(...corners(field,pose(field,id,0)).map(p=>shifted(p,id,zeroMid)));
  }
  const xs=group.map(p=>p[0]),ys=group.map(p=>p[1]);
  const screen=projection([Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)],[18,35,w-18,h-36]);
  for(const [id,frame] of [[face.a,a],[face.b,b]]){
    const active=id===options.selected;
    const pixels=corners(field,frame).map(p=>screen(shifted(p,id)));
    polygon(ctx,pixels,active?'#c4ddd3':'#e0ebe5',active?colors.green:'#73968a',active?2:1);
    if(options.showReference){
      const initial=corners(field,pose(field,id,0)).map(p=>screen(shifted(p,id,zeroMid)));
      ctx.setLineDash([3,3]);polygon(ctx,initial,null,'#6f8985a6',.9);ctx.setLineDash([]);
    }
    const [x,y]=screen(shifted(frame.center,id));
    label(ctx,(id%field.n+1)+', '+(Math.floor(id/field.n)+1),x,y,{align:'center',bold:active,color:colors.ink});
  }
  const regions=[];
  const showLinks=options.showSprings||options.showForces;
  if(showLinks){
    const stiffness=springStiffness(field);
    const faceStiffness=face.vertical?stiffness.vertical:stiffness.horizontal;
    const marked=chosenSpringIndex(field,options.springIndex);
    for(let s=0;s<field.springsPerFace;s++){
      const fraction=(s+.5)/field.springsPerFace;
      const [ra,rb]=faceOffsets(field,face,fraction);
      const pa=screen(shifted(a.point(...ra),face.a));
      const pb=screen(shifted(b.point(...rb),face.b));
      // Draw the normal and shear projections between the same two pins.
      const elbow=face.vertical?[pb[0],pa[1]]:[pa[0],pb[1]];
      const motion=options.showForces?faceMotion(field,face,fraction):null;
      const normal=motion?forceStyle(motion.normal*faceStiffness.normal*options.progress,options.forceLimit)
        :{color:colors.gold,width:1.3};
      const shear=motion?forceStyle(motion.shear*faceStiffness.shear*options.progress,options.forceLimit,true)
        :{color:colors.purple,width:2};
      drawCoil(ctx,pa,elbow,normal.color,normal.width);
      line(ctx,elbow,pb,shear.color,shear.width);
      dot(ctx,pa,1.8,normal.color);dot(ctx,pb,2.1,shear.color);
      if(s===marked){
        for(const pin of [pa,pb]){
          ctx.strokeStyle=colors.ink;ctx.lineWidth=1.1;
          ctx.beginPath();ctx.arc(...pin,3.7,0,2*Math.PI);ctx.stroke();
        }
      }
      regions.push({index:s,polyline:[pa,elbow,pb]});
    }
  }
  springHitRegions.set(canvas,regions);
  label(ctx,'공유 면 분리도',12,15,{bold:true});
  const contact=showLinks?`접점 ${chosenSpringIndex(field,options.springIndex)+1} / ${field.springsPerFace}`:`접점 ${field.springsPerFace}쌍`;
  label(ctx,contact,w-12,15,{align:'right',size:11,color:'#5f7970'});
  if(options.showForces)drawForceLegend(ctx,h-18);
  else if(options.showSprings){
    line(ctx,[13,h-18],[28,h-18],colors.gold,2);label(ctx,'법선',32,h-18,{size:11});
    line(ctx,[69,h-18],[84,h-18],colors.purple,2);label(ctx,'전단',88,h-18,{size:11});
  }
  if(w>230||!options.showForces)label(ctx,'표시 간격 확대',w-12,h-18,{align:'right',size:11,color:'#607970'});
}

export function drawSimulation(mainCanvas,detailCanvas,field,options) {
  const face=interfaceOf(field,options.selected,options.interfaceDirection || 'right');
  const forceLimit=options.showForces?comparisonForceLimit(field):0;
  const drawing={...options,forceLimit};
  drawOverview(mainCanvas,field,drawing,face);
  if(detailCanvas&&options.showDetail!==false)drawDetail(detailCanvas,field,drawing,face);
  const stresses=stressesOf(field), k=3*options.selected, toMPa=options.progress/1e6;
  return {...cellReadout(field,options.selected,options.progress,options),maxForceN:forceLimit,
    stressXMPa:stresses[k]*toMPa,stressYMPa:stresses[k+1]*toMPa,stressXYMPa:stresses[k+2]*toMPa};
}

export function hitTestCell(canvas,clientX,clientY) {
  const rect=canvas.getBoundingClientRect(),regions=hitRegions.get(canvas)||[];
  const x=clientX-rect.left,y=clientY-rect.top;
  if(regions.rects){
    // Fine grids keep one rectangle per element.
    const {rects}=regions;
    for(let k=rects.length-4;k>=0;k-=4){
      if(x>=rects[k]&&x<=rects[k]+rects[k+2]&&y>=rects[k+1]&&y<=rects[k+1]+rects[k+3])return k/4;
    }
    return null;
  }
  const shapes=regions;
  // Reverse paint order resolves the overlapping bodies in amplified
  // compression consistently with what is visible to the user.
  for(let id=shapes.length-1;id>=0;id--){
    const points=shapes[id];let inside=false;
    for(let i=0,j=points.length-1;i<points.length;j=i++){
      const a=points[i],b=points[j];
      if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])inside=!inside;
    }
    if(inside)return id;
  }
  return null;
}

function pointToSegmentDistance(x,y,a,b) {
  const dx=b[0]-a[0],dy=b[1]-a[1];
  const denominator=dx*dx+dy*dy;
  const projection=denominator?((x-a[0])*dx+(y-a[1])*dy)/denominator:0;
  const fraction=Math.max(0,Math.min(1,projection));
  return Math.hypot(x-a[0]-fraction*dx,y-a[1]-fraction*dy);
}

function hitTestSpring(canvas,clientX,clientY) {
  const rect=canvas.getBoundingClientRect();
  const x=clientX-rect.left,y=clientY-rect.top;
  let nearest=null, threshold=12;
  for(const {index,polyline:[a,elbow,b]} of springHitRegions.get(canvas)??[]){
    const distance=Math.min(pointToSegmentDistance(x,y,a,elbow),pointToSegmentDistance(x,y,elbow,b));
    if(distance<threshold){nearest=index;threshold=distance;}
  }
  return nearest;
}

export function createRenderer({overviewCanvas,detailCanvas,onSelect,onSpringSelect}) {
  const click=event=>{
    const cell=hitTestCell(overviewCanvas,event.clientX,event.clientY);
    if(cell!==null)onSelect?.(cell);
  };
  const springClick=event=>{
    const index=hitTestSpring(detailCanvas,event.clientX,event.clientY);
    if(index!==null)onSpringSelect(index);
  };
  overviewCanvas.addEventListener('click',click);
  if(onSpringSelect)detailCanvas?.addEventListener('click',springClick);
  return {
    draw(scene) {
      return drawSimulation(overviewCanvas,detailCanvas,modelField(scene),{
        progress:scene.progress,amplification:scene.scale,selected:scene.selected,
        showReference:scene.showOriginal!==false,showSprings:scene.showSprings!==false,
        showForces:scene.showForces===true,showDetail:scene.showDetail!==false,
        springIndex:scene.springIndex,shade:scene.shade,
        interfaceDirection:scene.interfaceDirection||'right'
      });
    },
    destroy(){
      overviewCanvas.removeEventListener('click',click);hitRegions.delete(overviewCanvas);
      if(detailCanvas&&onSpringSelect){
        detailCanvas.removeEventListener('click',springClick);springHitRegions.delete(detailCanvas);
      }
    }
  };
}
