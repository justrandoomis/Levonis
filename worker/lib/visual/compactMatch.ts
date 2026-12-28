/** Bounded, classical comparison of a confirmed crop to catalogue pixels.
 * These signatures provide similarity candidates only, never SKU evidence.
 * v1 packs 8x8 contrast-normalised luminance, 4x4 red/blue differences,
 * mean and contrast into 98 printable characters per view. */
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const unpack = new Int16Array(128).fill(-1);
for (let i=0; i<alphabet.length; i++) unpack[alphabet.charCodeAt(i)] = i;
const bin = (v:number) => alphabet[Math.min(63, Math.max(0, Math.round(v)))];
const VIEW = 98;
const N = 96;
export const MAX_DISTANCE = 0.32;
export const RELATIVE_MARGIN = 0.075;

/** Ignore uniform framing only when three or more corners agree.
 * Keep the full view alongside it, including for white or black objects. */
function bounds(rgb: Uint8Array) {
  const corners = [0,N-1,N*(N-1),N*N-1].map(i=>i*3);
  const delta = (a:number,b:number) => Math.max(Math.abs(rgb[a]-rgb[b]),
    Math.abs(rgb[a+1]-rgb[b+1]), Math.abs(rgb[a+2]-rgb[b+2]));
  const bg = corners.find(a=>corners.filter(b=>delta(a,b)<=12).length>=3);
  if (bg === undefined) return null;
  let x0=N, y0=N, x1=0, y1=0;
  for (let y=0; y<N; y++) for (let x=0; x<N; x++) {
    if (delta((y*N+x)*3,bg)<28) continue;
    x0=Math.min(x,x0); y0=Math.min(y,y0); x1=Math.max(x+1,x1); y1=Math.max(y+1,y1);
  }
  if (Math.min(x1-x0,y1-y0)<12 || (x1-x0)*(y1-y0)>N*N*0.93) return null;
  return {x0,y0,x1,y1};
}

function view(rgb:Uint8Array,x0:number,y0:number,x1:number,y1:number) {
  const luma = new Float64Array(64);
  const chroma = new Float64Array(32);
  let mean=0, square=0;
  for (let y=0; y<8; y++) for (let x=0; x<8; x++) {
    const left=x0+Math.floor(x*(x1-x0)/8), right=x0+Math.floor((x+1)*(x1-x0)/8);
    const top=y0+Math.floor(y*(y1-y0)/8), bottom=y0+Math.floor((y+1)*(y1-y0)/8);
    let r=0, g=0, b=0;
    for (let j=top; j<bottom; j++) for (let i=(j*N+left)*3; i<(j*N+right)*3; i+=3) {
      r+=rgb[i]; g+=rgb[i+1]; b+=rgb[i+2];
    }
    const area=(right-left)*(bottom-top);
    const light=(0.299*r+0.587*g+0.114*b)/area;
    luma[8*y+x]=light;
    mean+=light/64; square+=light*light/64;
    const c=(y>>1)*8+(x>>1)*2;
    chroma[c]+=(r/area-light)/4;
    chroma[c+1]+=(b/area-light)/4;
  }
  const sd=Math.sqrt(Math.max(0,square-mean*mean));
  if (sd<4) return '';
  let code=bin(mean/4)+bin(sd/2);
  for (const value of luma) code+=bin(32+(value-mean)*12/Math.max(12,sd));
  for (const value of chroma) code+=bin(32+value/5);
  return code;
}

export function fingerprint(image:{data:Uint8ClampedArray|Uint8Array; width:number; height:number}):string {
  const {data, width, height}=image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || Math.min(width,height)<8 ||
      width*height*4!==data.length) return '';
  // Bound sampling independently of the decoder's input dimensions. Composite
  // each pixel before averaging so invisible RGB cannot alter the signature.
  const rgb=new Uint8Array(N*N*3);
  const w=width/(N*3), h=height/(N*3);
  for (let y=0; y<N; y++) for (let x=0; x<N; x++) {
    let r=0,g=0,b=0;
    for (let j=0; j<3; j++) for (let i=0; i<3; i++) {
      const p=(Math.floor((3*y+j+0.5)*h)*width+Math.floor((3*x+i+0.5)*w))*4;
      const alpha=data[p+3]/255, white=255-data[p+3];
      r+=white+data[p]*alpha; g+=white+data[p+1]*alpha; b+=white+data[p+2]*alpha;
    }
    const p=(y*N+x)*3;
    rgb[p]=Math.round(r/9); rgb[p+1]=Math.round(g/9); rgb[p+2]=Math.round(b/9);
  }
  const full=view(rgb,0,0,N,N);
  if (!full) return '';
  const crop=bounds(rgb);
  const trimmed=crop ? view(rgb,crop.x0,crop.y0,crop.x1,crop.y1) : '';
  return '1'+full+(trimmed || full)+view(rgb,16,16,N-16,N-16);
}

// A tiny crop displacement moves all luminance edges together. Estimate
// a single bounded translation from the mean spatial gradient. Only apply
// it to close candidates, and never allow independent motion per tile.
function alignedError(a:string, i:number, b:string, j:number, error:number) {
  const mean=(k:number)=>(unpack[a.charCodeAt(i+k)]+unpack[b.charCodeAt(j+k)])/2;
  let xx=1, yy=1, xy=0, dx=0, dy=0;
  for (let n=0; n<64; n++) {
    const k=n+2;
    const d=unpack[a.charCodeAt(i+k)]-unpack[b.charCodeAt(j+k)];
    const x=(mean(n%8===7?k:k+1)-mean(n%8===0?k:k-1))/2;
    const y=(mean(n>=56?k:k+8)-mean(n<8?k:k-8))/2;
    xx+=x*x; yy+=y*y; xy+=x*y;
    dx+=d*x; dy+=d*y;
  }
  const det=xx*yy-xy*xy;
  const clamp=(t:number)=>Math.max(-0.28,Math.min(0.28,t));
  const x=clamp((dx*yy-dy*xy)/det), y=clamp((dy*xx-dx*xy)/det);
  return Math.max(error*0.4,error-2*(dx*x+dy*y)+xx*x*x+yy*y*y+2*xy*x*y);
}

function compare(a:string, i:number, b:string, j:number) {
  const delta=(k:number)=>unpack[a.charCodeAt(i+k)]-unpack[b.charCodeAt(j+k)];
  let light=0, colour=0;
  for (let k=2; k<66; k++) light+=delta(k)**2;
  for (let k=66; k<VIEW; k++) colour+=delta(k)**2;
  if (light>100 && light<64*144*MAX_DISTANCE**2/0.4) light=alignedError(a,i,b,j,light);
  return Math.sqrt(light/(64*144) + colour/(32*100) + (delta(0)/40)**2 + (delta(1)/32)**2);
}

function valid(s:string) {
  return (s.length===1+2*VIEW || s.length===1+3*VIEW) && s[0]==='1' && !/[^a-zA-Z0-9_-]/.test(s);
}

export function distance(query:string, reference:string):number {
  if (!valid(query) || !valid(reference)) return Infinity;
  const trim=1+VIEW, center=1+2*VIEW;
  // Do not compare two small centre patches. A repeated part or logo
  // surrounded by different products must not dominate the full image.
  return Math.min(compare(query,1,reference,1),compare(query,trim,reference,trim),
    reference.length>center ? compare(query,1,reference,center)+0.01 : Infinity,
    query.length>center ? compare(query,center,reference,1)+0.01 : Infinity);
}
