import express from 'express';
import {randomUUID} from 'node:crypto';
import {rm} from 'node:fs/promises';
import path from 'node:path';
import {PENDING_FRAME,previousVideo} from '../src/video-continuity.js';
import {fingerprint,referenceFingerprint} from '../src/video-references.js';
import {videoFinished} from '../src/animation-status.js';
import {extractVideoLastFrame} from './media-tools.js';
import {validateVideo} from './videos.js';

const validId=id=>typeof id==='string'&&/^[\w-]{16,80}$/.test(id);
const record=id=>`animation-tasks/${id}.json`;
const input=(id,index)=>`animation-inputs/${id}/${index}.json`;
const frame=(id,index)=>`animation-inputs/${id}/${index}.frame.json`;
const finished=status=>['completed','failed','stopped'].includes(status);
const runnable=task=>['queued','running'].includes(task.status)||(task.current!==null&&!task.pollingPaused);
const failure=(message,status=400)=>Object.assign(new Error(message),{status});
const missing=()=>failure('任务不存在。',404);
const labels={schedule:'无法调度动画任务，请重试。',dependency:'上一镜头尚未生成成功。请先生成上一镜头，再重新提交当前镜头。',poll:'自动查询已暂停，请继续查询以获取结果。'};
const publicTask=({lease,sequence,nextAt,...task})=>({...task,items:task.items.map(({uploaded,sourceId,polls,...shot})=>shot)});

export function createAnimationTasks({store,video,enqueue,resolveMedia,local=false,pollDelay=30,extractFrame=extractVideoLastFrame}){
 const timers=new Map(),workerId=randomUUID();
 async function update(id,change){
  for(;;){
   const current=await store.readVersion(record(id));
   if(!current)throw missing();
   const task=current.value;
   if(!change(task))return task;
   task.updatedAt=Date.now();
   try{await store.write(record(id),task,{version:current.version});return task;}
   catch(error){if(error.code!==412)throw error;}
  }
 }
 async function schedule(task){
  if(!runnable(task))return;
  const {id,sequence,nextAt}=task,delay=Math.max(0,nextAt-Date.now());
  if(!local){await enqueue({id,attempt:sequence},Math.ceil(delay/1000));return;}
  const key=`${id}:${sequence}`;
  if(timers.has(key))return;
  const timer=setTimeout(async()=>{
   try{await run(id,sequence);}
   catch(error){
    console.error('Animation worker retry',id,error.code||error.name);
    timers.delete(key);
    await schedule({...task,nextAt:Date.now()+5000});
    return;
   }
   timers.delete(key);
  },delay);
  timer.unref();timers.set(key,timer);
 }
 async function dispatch(task){
  try{await schedule(task);}
  catch(error){
   console.error('Animation scheduling failed',task.id,error.code||error.name);
   await update(task.id,job=>{
    if(job.sequence!==task.sequence||job.lease||!['queued','running'].includes(job.status))return false;
    job.status='paused';job.error=labels.schedule;return true;
   });
   throw failure(labels.schedule,503);
  }
  return publicTask(task);
 }
 async function list(projectId){
  const keys=(await store.list('animation-tasks/',{all:true})).filter(key=>key.endsWith('.json'));
  const items=[];
  for(let i=0;i<keys.length;i+=20){
   const tasks=await Promise.all(keys.slice(i,i+20).map(key=>store.read(key)));
   items.push(...tasks.filter(task=>task&&task.status!=='draft'&&(!projectId||task.projectId===projectId)).map(publicTask));
  }
  return items.sort((a,b)=>b.createdAt-a.createdAt);
 }
 async function create({id,projectId,title,shots}={}){
  if(!validId(id)||!validId(projectId)||typeof title!=='string'||!Array.isArray(shots)||!shots.length||shots.length>2000)throw failure('动画任务参数无效。');
  const seen=new Set();
  const items=shots.map((shot,position)=>{
   if(!shot||!validId(shot.id)||seen.has(shot.id)||!Number.isInteger(shot.index)||shot.index<0||shot.index>=2000||position>0&&shot.index<=shots[position-1].index||typeof shot.shotId!=='string'||shot.shotId.length>200||shot.sourceId&&(!validId(shot.sourceId)||shot.sourceId===shot.id||shot.index===0))throw failure('动画镜头参数无效。');
   seen.add(shot.id);
   return {id:shot.id,index:shot.index,shotId:shot.shotId,sourceId:shot.sourceId||null,status:'waiting'};
  });
  const task={id,projectId,title:title.slice(0,200),items,status:'draft',current:null,createdAt:Date.now(),sequence:0,nextAt:0};
  try{await store.write(record(id),task,{create:true});}
  catch(error){if(error.code!==412)throw error;}
 }
 async function upload(id,position,body){
  const task=await store.read(record(id));
  if(!task)throw missing();
  if(task.status!=='draft')return;
  const shot=task.items[position];
  if(!shot||body?.requestId!==shot.id)throw failure('动画镜头参数无效。');
  if(shot.uploaded)return;
  const clean={...body,projectId:task.projectId,shotId:shot.shotId};
  try{
   if(resolveMedia&&Array.isArray(clean.characters)&&clean.characters.length<=9){
    clean.audio=await resolveMedia(task.projectId,clean.audio,'audio');
    clean.characters=await Promise.all(clean.characters.map(async c=>({...c,image:await resolveMedia(task.projectId,c?.image,'image')})));
    if(clean.image)clean.image=await resolveMedia(task.projectId,clean.image,'image');
    const refs=clean.characters.map(c=>({name:c.name,key:fingerprint(c.image)}));
    const scene=shot.sourceId?PENDING_FRAME:clean.image;
    if(scene)refs.push({name:'场景参考',key:fingerprint(scene)});
    clean.referenceKey=referenceFingerprint(clean.characterRefs,clean.audio,refs);
   }
   validateVideo(shot.sourceId?{...clean,image:PENDING_FRAME,continuity:undefined}:clean);
  }
  catch(error){throw failure(error.message);}
  try{await store.write(input(id,position),clean,{create:true});}
  catch(error){if(error.code!==412)throw error;}
  await update(id,current=>{
   if(current.status!=='draft'||current.items[position].uploaded)return false;
   current.items[position].uploaded=true;
   return true;
  });
 }
 async function start(id){
  const task=await update(id,job=>{
   if(job.status==='paused'&&job.error===labels.schedule){
    job.status=job.current===null?'queued':'running';job.error=null;job.sequence++;job.nextAt=0;return true;
   }
   if(job.status!=='draft')return false;
   if(job.items.some(shot=>!shot.uploaded))throw failure('素材尚未上传完成。',409);
   job.status='queued';job.createdAt=Date.now();
   return true;
  });
  return dispatch(task);
 }
 async function control(id,action){
  const task=await update(id,job=>{
   if(job.status==='draft')throw missing();
   if(job.status==='stopped'&&action==='resume'&&job.pollingPaused){
    job.items[job.current].polls=0;job.pollingPaused=false;job.error=null;job.sequence++;job.nextAt=0;
    return true;
   }
   if(finished(job.status))return false;
   if(action==='pause'&&job.status!=='paused'){job.status='paused';return true;}
   if(action==='resume'&&job.status==='paused'){
    job.status=job.current===null?'queued':'running';
    job.error=null;
    if(job.current===null||job.pollingPaused){job.sequence++;job.nextAt=0;}
    if(job.pollingPaused){job.items[job.current].polls=0;job.pollingPaused=false;}
    return true;
   }
   if(action==='stop'){
    job.status='stopped';job.error=null;
    job.items.forEach((item,index)=>{if(index!==job.current&&item.status==='waiting')item.status='canceled';});
    if(job.pollingPaused){job.items[job.current].polls=0;job.pollingPaused=false;job.sequence++;job.nextAt=0;}
    return true;
   }
   return false;
  });
  return dispatch(task);
 }
 async function prepare(id,index,item,body){
  const cached=await store.read(frame(id,index));
  if(cached)return cached;
  const previous=await video.peek(item.sourceId);
  const source=previousVideo({[item.index-1]:previous},item.index);
  if(!source)throw new Error(labels.dependency);
  const file=await video.content(item.sourceId);
  try{
   const image=await extractFrame(file);
   const refs=body.characters.map(c=>({name:c.name,key:fingerprint(c.image)}));
   refs.push({name:'场景参考',key:fingerprint(image.image)});
   const prepared={...image,referenceKey:referenceFingerprint(body.characterRefs,body.audio,refs),
   sourceUrl:source.url,sourceKey:source.key,sourceIndex:source.index};
   await store.write(frame(id,index),prepared);
   return prepared;
  }finally{if(video.cloud)await rm(path.dirname(file),{recursive:true,force:true});}
 }
 async function run(id,sequence){
  const token=randomUUID();
  const claimed=await update(id,job=>{
   if(job.sequence!==sequence||!runnable(job))return false;
   if(job.lease?.until>Date.now()&&(!local||job.lease.workerId===workerId))return false;
   if(job.current===null){
    job.current=job.items.findIndex(shot=>shot.status==='waiting');
    if(job.current===-1){job.current=null;job.status=job.items.every(shot=>shot.status==='completed')?'completed':'failed';return true;}
    job.status='running';
    const item=job.items[job.current];item.status=item.sourceId?'preparing_frame':'submitting';
   }
   job.lease={token,workerId,until:Date.now()+1800000};
   return true;
  });
  if(claimed.lease?.token!==token){
   if(claimed.sequence>sequence)await schedule(claimed);
   else if(!local&&claimed.lease&&runnable(claimed)){
    // A retried delivery can outlive the revision that claimed it. Recheck after the lease expires.
    const {until}=claimed.lease;
    await enqueue({id,attempt:sequence,recovery:until},Math.max(1,Math.ceil((until-Date.now())/1000)+1));
   }
   return;
  }
  const position=claimed.current,item=claimed.items[position];
  async function transition(change){
   return update(id,job=>{
    if(job.lease?.token!==token)return false;
    change(job,job.items[position]);return true;
   });
  }
  async function finishStep(change,delay=0){
   const task=await transition((job,shot)=>{
    change(job,shot);
    delete job.lease;job.sequence++;job.nextAt=Date.now()+delay*1000;
    if(job.current===null&&['queued','running'].includes(job.status)){
     job.status=job.items.some(i=>i.status==='waiting')?'queued':job.items.every(i=>i.status==='completed')?'completed':'failed';
    }
   });
   await schedule(task);
  }
  try{
   let remote=await video.peek(item.id);
   if(!remote){
    let body=await store.read(input(id,position));
    const inputReferenceKey=body.referenceKey;
    let previousFrame;
    if(item.sourceId){
     try{previousFrame=await prepare(id,position,item,body);}
     catch(error){
      await finishStep((job,shot)=>{
       shot.status='failed';shot.error=error.message;job.current=null;
       if(job.status!=='stopped'){job.status='paused';job.error=error.message;}
      });
      return;
     }
     const {image,referenceKey,...continuity}=previousFrame;
     body={...body,image,referenceKey,continuity};
    }
    const updated=await transition((job,shot)=>{
     shot.inputReferenceKey=inputReferenceKey;shot.status='submitting';
     if(previousFrame){shot.hasFrame=true;shot.continuity=body.continuity;}
    });
    if(updated.status==='paused'||updated.status==='stopped'||updated.lease?.token!==token){
     await finishStep((job,shot)=>{shot.status=job.status==='stopped'?'canceled':'waiting';job.current=null;});
     return;
    }
    remote=await video.submit(body);
   }else if(!videoFinished(remote)){
    remote=await video.get(item.id);
   }
   await finishStep((job,shot)=>{
    const {url,revision,aspect,referenceKey,continuity,audioLocked,audioPolicy,cost,currency,error,errorCode,errorStage,pollError,downloadError,inputManifest}=remote;
    Object.assign(shot,{status:remote.status==='completed'&&!url?'saving':remote.status,url,revision,aspect,referenceKey,continuity,audioLocked,audioPolicy,cost,currency,error,errorCode,errorStage,pollError,downloadError,inputManifest});
    if(videoFinished(remote)){
     job.current=null;
     if(remote.status==='submission_unknown'&&job.status!=='stopped'){
      job.status='paused';job.error=error||'提交状态待确认，请先检查 ai& 控制台';
     }
    }else if((shot.polls=(shot.polls||0)+1)>=240){
     if(job.status!=='stopped')job.status='paused';
     job.pollingPaused=true;job.error=labels.poll;
    }
   },videoFinished(remote)?0:pollDelay);
  }catch(error){
   await transition(job=>{delete job.lease;});
   throw error;
  }
 }
 async function restore(){
  for(const task of await list())if(runnable(task))await schedule(await store.read(record(task.id)));
 }
 return {create,upload,start,control,list,run,restore,async readFrame(id,index){
  const task=await store.read(record(id));
  if(!task?.items[index]?.hasFrame)throw missing();
  return (await store.read(frame(id,index)))?.image;
 }};
}

export function animationRouter(getTasks){
 const router=express.Router();
 const route=handler=>async(req,res,next)=>{
  try{await handler(getTasks(req),req,res);}catch(error){
   if(!error.status)return next(error);
   res.status(error.status).json({error:error.message});
  }
 };
 router.param('id',(_req,res,next,id)=>validId(id)?next():res.status(404).json({error:'任务不存在。'}));
 router.get('/',route(async(tasks,req,res)=>{
  if(req.query.projectId!==undefined&&!validId(req.query.projectId))throw failure('动画任务参数无效。');
  res.set('Cache-Control','private, no-store').json({tasks:await tasks.list(req.query.projectId)});
 }));
 router.post('/',route(async(tasks,req,res)=>{await tasks.create(req.body);res.sendStatus(204);}));
 router.post('/:id/shots/:index',route(async(tasks,req,res)=>{
  if(!/^\d{1,4}$/.test(req.params.index))throw missing();
  await tasks.upload(req.params.id,Number(req.params.index),req.body);res.sendStatus(204);
 }));
 router.post('/:id/start',route(async(tasks,req,res)=>res.status(202).json(await tasks.start(req.params.id))));
 router.get('/:id/frame/:index',route(async(tasks,req,res)=>{
  if(!/^\d{1,4}$/.test(req.params.index))throw missing();
  const image=await tasks.readFrame(req.params.id,Number(req.params.index));
  if(!image)throw missing();
  res.set('Cache-Control','private, no-store').type('jpeg').send(Buffer.from(image.split(',')[1],'base64'));
 }));
 router.post('/:id/:action',route(async(tasks,req,res)=>{
  if(!['pause','resume','stop'].includes(req.params.action))throw missing();
  res.json(await tasks.control(req.params.id,req.params.action));
 }));
 return router;
}
