import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {lstat,readFile,mkdir,mkdtemp,rename,rm} from 'node:fs/promises';
import path from 'node:path';

const run=promisify(execFile);
const pending=new Map<string,Promise<{art:string;depth:string}>>();
let serial=Promise.resolve();

// The renderer can ask only for a portrait already in its asset store. No arbitrary file paths
// or network access are passed to the model. One short-lived CPU job at a time, on cache miss.
export async function portraitRelief(data:string,helper:string,node:string,file:unknown){
  if(typeof file!=='string'||!/^[a-f0-9-]{8,64}\.(png|jpe?g|webp)$/i.test(file))throw Error('无效的立绘文件');
  const source=path.join(data,'assets',file);
  const stat=await lstat(source);
  if(!stat.isFile()||stat.size>8*1024*1024)throw Error('此立绘无法计算深度');
  const key=createHash('sha256').update('relief-1').update(await readFile(source)).digest('hex');
  const cache=path.join(data,'portrait-cache'),folder=path.join(cache,key);
  const read=async()=>({
    art:'data:image/webp;base64,'+await readFile(path.join(folder,'art.webp'),'base64'),
    depth:'data:image/png;base64,'+await readFile(path.join(folder,'depth.png'),'base64')
  });
  const existing=pending.get(folder);
  if(existing)return existing;
  const result=serial.then(async()=>{
    try{return await read();}catch{/* incomplete or uncached */}
    await mkdir(cache,{recursive:true,mode:0o700});
    const tmp=await mkdtemp(path.join(cache,'baking-'));
    try{
      await run(node,[path.join(helper,'bake.mjs'),source,tmp],{
        timeout:45000,windowsHide:true,cwd:helper,
        env:{ELECTRON_RUN_AS_NODE:'1',PATH:'/usr/bin:/bin',UV_THREADPOOL_SIZE:'2',VIPS_CONCURRENCY:'2'}
      });
      await rm(folder,{recursive:true,force:true});
      await rename(tmp,folder);
      return await read();
    }catch{throw Error('立绘深度生成失败，保留原画。');}
    finally{await rm(tmp,{recursive:true,force:true});}
  });
  serial=result.then(()=>{},()=>{});
  pending.set(folder,result);
  try{return await result;}finally{pending.delete(folder);}
}
