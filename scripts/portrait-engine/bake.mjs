// Dedicated offline process. It accepts local files only and never rewrites a portrait.
import {createHash} from 'node:crypto';
import {mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import * as ort from 'onnxruntime-node';

const weights=await readFile(new URL('./depth.onnx',import.meta.url));
if(createHash('sha256').update(weights).digest('hex')!=='fcf51f1b230362b28690bb9d1809bf0431f29cad20534e3f589bd7285547f20d')
  throw Error('Depth Anything V2 Small model checksum mismatch');
const model=await ort.InferenceSession.create(weights,{intraOpNumThreads:4,interOpNumThreads:1,executionMode:'sequential'});
const clamp=x=>Math.min(1,Math.max(0,x));

async function estimate(pixels,raw) {
  const {width:w,height:h}=raw;
  const scale=756/Math.max(w,h);
  const width=Math.max(168,14*Math.round(w*scale/14)),height=Math.max(168,14*Math.round(h*scale/14));
  const input=await sharp(pixels,{raw}).flatten({background:'#fff'}).resize(width,height,{fit:'fill'}).removeAlpha().raw().toBuffer();
  const n=width*height,data=new Float32Array(n*3);
  for(let i=0;i<n;i++){
    data[i]=(input[3*i]/255-.485)/.229;
    data[i+n]=(input[3*i+1]/255-.456)/.224;
    data[i+2*n]=(input[3*i+2]/255-.406)/.225;
  }
  const result=await model.run({pixel_values:new ort.Tensor('float32',data,[1,3,height,width])});
  const depth=result.predicted_depth.data;
  const sorted=depth.slice().sort(),low=sorted[Math.floor(n*.002)],high=sorted[Math.floor(n*.999)];
  if(!Number.isFinite(high)||high<=low)throw Error('Invalid depth map');
  const normalized=Buffer.from(depth.map(x=>Math.round(255*clamp((x-low)/(high-low)))));
  return sharp(normalized,{raw:{width,height,channels:1}}).resize(w,h,{fit:'fill'}).greyscale().raw().toBuffer();
}

// Remove only the near-white paper connected to an edge or to a distant hole.
// A light shirt inside the ink outline remains opaque. Always respect native transparency.
function matte(pixels,depth,w,h){
  const n=w*h, paper=new Uint8Array(n),seen=new Uint8Array(n),queue=new Int32Array(n);
  let clear=0,edge=0,light=0;
  for(let i=0;i<n;i++){
    if(pixels[4*i+3]<240)clear++;
    const v=paper[i]=Math.min(pixels[4*i],pixels[4*i+1],pixels[4*i+2]);
    if(i<w||i>=n-w||!(i%w)||(i+1)%w===0){edge++;if(v>245)light++;}
  }
  if(clear>n*.005||light/edge<.53)return;
  for(let i=0;i<n;i++){
    if(seen[i]||paper[i]<244)continue;
    let head=0,end=1,border=false,z=0;
    queue[0]=i;seen[i]=1;
    const visit=j=>{if(!seen[j]&&paper[j]>=244){seen[j]=1;queue[end++]=j;}};
    while(head<end){
      const j=queue[head++];z+=depth[j];
      if(j<w||j>=n-w||!(j%w)||(j+1)%w===0)border=true;
      if(j>=w)visit(j-w);if(j<n-w)visit(j+w);
      if(j%w)visit(j-1);if((j+1)%w)visit(j+1);
    }
    if(!border&&(end<n*.00009||z/end>85))continue;
    for(let j=0;j<end;j++)pixels[4*queue[j]+3]=0;
  }
  // Feather only the hairline adjoining paper. Do not key the entire picture by luminance.
  const adjacent=j=>pixels[4*j+3]===0;
  for(let j=w+1;j<n-w-1;j++){
    if(!pixels[4*j+3]||!(adjacent(j-1)||adjacent(j+1)||adjacent(j-w)||adjacent(j+w)))continue;
    const alpha=clamp((248-paper[j])/100);
    if(alpha>=1)continue;
    for(let c=0;c<3;c++)pixels[4*j+c]=Math.max(0,255-(255-pixels[4*j+c])/alpha);
    pixels[4*j+3]=Math.round(255*alpha);
  }
}

async function bake(source,directory){
  const {data,info}=await sharp(source,{limitInputPixels:40000000}).autoOrient().resize({width:1152,height:2048,fit:'inside',withoutEnlargement:true}).toColourspace('srgb').ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const {width:w,height:h,channels}=info,raw={width:w,height:h,channels};
  const depth=await estimate(data,raw);
  matte(data,depth,w,h);
  const bins=new Uint32Array(256);let count=0;
  for(let i=0;i<w*h;i++)if(data[4*i+3]>224){bins[depth[i]]++;count++;}
  if(count<w*h*.005)throw Error('Empty matte');
  function quantile(q){let total=0;for(let i=0;i<256;i++){total+=bins[i];if(total>count*q)return i;}return 255;}
  const near=quantile(.99),far=quantile(.045);
  for(let i=0;i<w*h;i++)depth[i]=Math.round(255*clamp((depth[i]-far)/Math.max(near-far,32)));
  await mkdir(directory,{recursive:true});
  await sharp(data,{raw}).webp({quality:96,alphaQuality:100,smartSubsample:true}).toFile(path.join(directory,'art.webp'));
  await sharp(depth,{raw:{width:w,height:h,channels:1}}).resize({height:648,width:648,fit:'inside'}).greyscale().blur(2.1).png().toFile(path.join(directory,'depth.png'));
  console.log(path.basename(directory),{width:w,height:h,far,near,coverage:Math.round(100*count/(w*h))});
}

try {
  const args=process.argv.slice(2);
  for(let i=0;i<args.length;i+=2)await bake(args[i],args[i+1]);
} finally {await model.release();}

