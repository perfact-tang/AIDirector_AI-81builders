import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {createApp} from './app.js';
import {createAnimationTasks} from './animation-tasks.js';
import {localAnimationStore} from './local-animation-store.js';
import {extractVideoLastFrame,mediaTool} from './media-tools.js';
import {fakeBucket} from './test-support/fake-bucket.js';

const image='data:image/png;base64,aGk=',audio='data:audio/mpeg;base64,aGk=';
const projectId='animation-project-001',taskId='animation-batch-001';
const shots=[0,1,2].map(index=>({id:`animation-shot-00${index}`,index,shotId:`SHOT-${index}`}));
const body=shot=>({requestId:shot.id,revision:'initial',prompt:'测试画面',firstPrompt:'',seconds:5,aspect:'16:9',characters:[{name:'导演',image}],audio,referenceKey:'original-input'});
function provider(folder){
 const jobs=new Map(),submitted=[];
 return {jobs,submitted,folder,
  async peek(id){return jobs.get(id)||null;},
  async get(id){const job=jobs.get(id);if(!job)return null;return Object.assign(job,{status:'completed',url:`/api/videos/${id}/content`});},
  async submit(input){
   assert.equal(jobs.has(input.requestId),false,'a video has at most one provider submission');
   submitted.push(input);
   const job={id:input.requestId,status:'in_progress',revision:input.revision,aspect:input.aspect,referenceKey:input.referenceKey,continuity:input.continuity};
   jobs.set(job.id,job);return job;
  },
  async content(){return path.join(folder,'sample.mp4');},
 };
}

test('Cloud Run commits the whole batch before dispatch, then pauses, resumes and stops with completed results preserved',async t=>{
 const folder=await mkdtemp(path.join(tmpdir(),'director-cloud-animation-'));
 t.after(()=>rm(folder,{recursive:true,force:true}));
 await writeFile(path.join(folder,'sample.mp4'),'test video');
 const worker='worker@example.test',pending=new Map(),video=provider(folder);
 const original=process.env.TASK_SERVICE_ACCOUNT;process.env.TASK_SERVICE_ACCOUNT=worker;
 t.after(()=>{if(original===undefined)delete process.env.TASK_SERVICE_ACCOUNT;else process.env.TASK_SERVICE_ACCOUNT=original;});
 const auth={verifySessionCookie:async uid=>({uid})};
 const app=createApp(undefined,{cloud:true,webConfig:{},firebase:{auth,bucket:fakeBucket()},cloudVideo:()=>video,
  taskQueue:{async enqueue(message){pending.set(message.attempt,message);}},
  taskVerifier:{async verifyIdToken({idToken}){return {getPayload:()=>({email:idToken==='worker'?worker:'other',email_verified:true})};}},
 });
 const server=createServer(app);
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base=`http://127.0.0.1:${server.address().port}`;
 const prefix='/api/animation-tasks';
 const request=(route,{json,uid='alice',token,post=false}={})=>fetch(base+route,{
  method:json||post?'POST':'GET',headers:{Cookie:`__session=${uid}`,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:json?JSON.stringify(json):undefined,
 });
 const getTasks=async(uid='alice')=>(await (await request(prefix,{uid})).json()).tasks;
 const work=(message,token='worker')=>request('/internal/tasks',{json:message,token});
 const action=async name=>(await request(`${prefix}/${taskId}/${name}`,{post:true})).json();
 assert.equal((await request(prefix,{json:{id:taskId,projectId,title:'后台测试',shots}})).status,204);
 assert.equal((await request(`${prefix}/${taskId}/start`,{post:true})).status,409);
 for(const [index,shot] of shots.entries()) assert.equal((await request(`${prefix}/${taskId}/shots/${index}`,{json:body(shot)})).status,204);
 assert.deepEqual(await getTasks(),[]);
 assert.equal((await request(`${prefix}/${taskId}/start`,{post:true})).status,202);
 assert.equal(video.submitted.length,0);
 assert.equal((await work(pending.get(0),'wrong')).status,401);
 assert.equal((await work(pending.get(0))).status,204);
 assert.equal(video.submitted.length,1);
 assert.equal((await action('pause')).status,'paused');
 assert.equal((await work(pending.get(1))).status,204);
 let [task]=await getTasks();
 assert.deepEqual(task.items.map(item=>item.status),['completed','waiting','waiting']);
 assert.equal(task.status,'paused');
 assert.equal((await action('resume')).status,'queued');
 assert.equal((await work(pending.get(3))).status,204);
 assert.equal((await work(pending.get(3))).status,204);
 assert.equal(video.submitted.length,2);
 assert.equal((await action('stop')).status,'stopped');
 assert.equal((await work(pending.get(4))).status,204);
 [task]=await getTasks();
 assert.equal(task.status,'stopped');
 assert.deepEqual(task.items.map(item=>item.status),['completed','completed','canceled']);
 assert.equal(await (await request(task.items[0].url)).text(),'test video');
 assert.deepEqual(await getTasks('bob'),[]);
 assert.equal((await request(`${prefix}/${taskId}/stop`,{post:true,uid:'bob'})).status,404);
});

test('local worker resumes a committed batch from disk and prepares continuity without a browser',async t=>{
 const folder=await mkdtemp(path.join(tmpdir(),'director-local-animation-'));
 t.after(()=>rm(folder,{recursive:true,force:true}));
 const video=provider(folder),store=localAnimationStore(folder);
 const staging=createAnimationTasks({store,video,enqueue:async()=>{}});
 await staging.create({id:taskId,projectId,title:'本地测试',shots:[shots[0],{...shots[1],sourceId:shots[0].id}]});
 await staging.upload(taskId,0,body(shots[0]));
 await staging.upload(taskId,1,body(shots[1]));
 await staging.start(taskId);
 const restarted=createAnimationTasks({store:localAnimationStore(folder),video,local:true,pollDelay:0,
  extractFrame:async()=>({image:'data:image/jpeg;base64,aGk=',frameTime:4.95,sourceDuration:5}),
 });
 await restarted.restore();
 let task;
 for(let attempt=0;attempt<100;attempt++){
  [task]=await restarted.list(projectId);
  if(task.status==='completed')break;
  await wait(10);
 }
 assert.equal(task.status,'completed');
 assert.deepEqual(video.submitted.map(job=>job.requestId),shots.slice(0,2).map(shot=>shot.id));
 assert.equal(video.submitted[1].continuity.sourceUrl,task.items[0].url);
 assert.equal(task.items[1].inputReferenceKey,'original-input');
 assert.equal(await restarted.readFrame(taskId,1),video.submitted[1].image);
});

test('FFmpeg captures the last decoded video frame',async t=>{
 try{await mediaTool('ffmpeg',['-version']);await mediaTool('ffprobe',['-version']);}catch{t.skip('FFmpeg or ffprobe not installed');return;}
 const folder=await mkdtemp(path.join(tmpdir(),'director-last-frame-test-'));
 t.after(()=>rm(folder,{recursive:true,force:true}));
 const clip=path.join(folder,'clip.mp4'),jpg=path.join(folder,'last.jpg');
 await mediaTool('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s=32x32:d=1','-f','lavfi','-i','color=blue:s=32x32:d=1','-filter_complex','[0:v][1:v]concat=n=2:v=1[out]','-map','[out]','-c:v','libx264',clip]);
 const result=await extractVideoLastFrame(clip);
 assert.ok(result.frameTime>1.9&&result.frameTime<=result.sourceDuration);
 await writeFile(jpg,Buffer.from(result.image.split(',')[1],'base64'));
 let pixel;
 await mediaTool('ffmpeg',['-v','error','-i',jpg,'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-'],30000,{onStdout:bytes=>{pixel=bytes;}});
 assert.ok(pixel[2]>200&&pixel[0]<40,'the final video frame is blue');
});
