import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,copyFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {aiRequest,createVideoService,validateVideo,videoPrompt,inspectAudio} from './videos.js';
import {durationOf,mediaTool} from './media-tools.js';
const image='data:image/png;base64,aGk=',audio='data:audio/mpeg;base64,aGk=';
const input={requestId:'test-video-job-12345',prompt:'小明在树林中说话',firstPrompt:'树林晨光',seconds:5,aspect:'16:9',characters:[{name:'小明',image}],audio,referenceKey:'test-reference-v1'};
const json=data=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
const options={audioInspector:async()=>3,audioReference:async()=>Buffer.from('wav'),preflight:async()=>{},muxer:async(raw,audio,out)=>{await copyFile(raw,out);return {audioLocked:true,audioPolicy:'original-narration-v2'};}};
test('video generation requires narration and an image anchor; prompt prioritizes narration',()=>{
 validateVideo(input);for(const change of [{audio:undefined},{characters:[]},{seconds:20},{prompt:'x'.repeat(6001)},{characters:Array.from({length:10},()=>({name:'小明',image}))}])assert.throws(()=>validateVideo({...input,...change}));
 const text=videoPrompt(input);assert.match(text,/唯一主配音/);assert.match(text,/<Picture 1> = 小明/);assert.match(text,/小明在树林中说话/);assert.match(text,/不另编对白、不替换说话人/);assert.match(text,/唯一依据/);
});
test('video submit is idempotent, polls completion, caches MP4, survives service restart',async()=>{
 const folder=await mkdtemp(path.join(tmpdir(),'video-test-'));let posts=0,polls=0;
 const request=async(route,options={})=>{if(route==='files')return json({id:'file_'+options.body.get('purpose')});if(route==='videos'){posts++;await new Promise(r=>setTimeout(r,5));const body=JSON.parse(options.body);assert.equal(body.model,'minimaxai/minimax-h3-fast');assert.equal(body.seconds,5);return json({id:'video_mock123',status:'queued',cost:'10',currency:'jpy'});}if(route.endsWith('/content'))return new Response(Buffer.from('mp4-test'));polls++;return json({status:'completed'});};
 try{
  const service=createVideoService(request,folder,options);const [a,b]=await Promise.all([service.submit(input),service.submit(input)]);assert.equal(posts,1);assert.equal(a.id,b.id);assert.equal(a.audioDuration,3);assert.deepEqual(a.referenceNames,['小明']);
  const fresh=createVideoService(request,folder,options);const done=await fresh.get(a.id);assert.equal(done.status,'completed');assert.ok(done.url);assert.equal((await readFile(path.join(folder,a.id+'.mp4'))).toString(),'mp4-test');await fresh.get(a.id);assert.equal(polls,1);await fresh.submit(input);assert.equal(posts,1);
 }finally{await rm(folder,{recursive:true,force:true});}
});
test('all matched character images and narration upload in order using references, never frames',async()=>{
 const folder=await mkdtemp(path.join(tmpdir(),'video-media-'));const bodies=[],purposes=[];
 const request=async(route,options)=>{if(route==='files'){const purpose=options.body.get('purpose');purposes.push(purpose);return json({id:'file-'+purposes.length});}bodies.push(JSON.parse(options.body));return json({id:'video_media',status:'moderating'});};
 try{const service=createVideoService(request,folder,options);await service.submit({...input,characters:[{name:'小明',image},{name:'小红',image}],image,requestId:'test-image-job-12345'});assert.ok(!bodies[0].image_reference);assert.deepEqual(purposes,['vision','vision','vision','audio']);assert.deepEqual(bodies[0].references,{images:[{file_id:'file-1'},{file_id:'file-2'},{file_id:'file-3'}],audio:[{file_id:'file-4'}]});assert.match(bodies[0].prompt,/<Picture 2> = 小红/);}finally{await rm(folder,{recursive:true,force:true});}
});
test('audio longer than the shot fails before uploading or creating a billed job',async()=>{
 const folder=await mkdtemp(path.join(tmpdir(),'video-duration-'));let calls=0;
 try{const service=createVideoService(async()=>{calls++;},folder,{audioInspector:async()=>5.01});const job=await service.submit(input);assert.equal(job.status,'failed');assert.match(job.error,/超过镜头 5 秒/);assert.equal(calls,0);}finally{await rm(folder,{recursive:true,force:true});}
});
test('H3 Fast uploads a PCM reference with a valid whole-file duration and retains the original MP3',async t=>{
 try{await mediaTool('ffmpeg',['-version']);await mediaTool('ffprobe',['-version']);}catch{t.skip('FFmpeg or ffprobe not installed');return;}
 const folder=await mkdtemp(path.join(tmpdir(),'video-wav-reference-'));
 t.after(()=>rm(folder,{recursive:true,force:true}));
 for(const [duration,expected] of [[10,10],[1.25,2]]){
  const source=path.join(folder,`${duration}.mp3`),reference=path.join(folder,`${duration}.wav`);
  await mediaTool('ffmpeg',['-v','error','-f','lavfi','-i',`sine=frequency=440:sample_rate=48000:duration=${duration}`,'-c:a','libmp3lame','-b:a','192k',source]);
  const original=await readFile(source),voice=`data:audio/mpeg;base64,${original.toString('base64')}`;
  assert.equal(await inspectAudio(voice),duration);
  let uploaded;
  const request=async (route,opts)=>{
   if(route==='files'){
    if(opts.body.get('purpose')==='vision')return json({id:'file-image'});
    uploaded=opts.body.get('file');
    return json({id:'file-audio'});
   }
   assert.equal(route,'videos');
   const payload=JSON.parse(opts.body);
   assert.equal(payload.model,'minimaxai/minimax-h3-fast');
   assert.deepEqual(payload.references,{images:[{file_id:'file-image'}],audio:[{file_id:'file-audio'}]});
   return json({id:'video_normalized',status:'queued'});
  };
  const job=await createVideoService(request,folder).submit({...input,requestId:`wave-reference-${expected}`,seconds:10,audio:voice});
  assert.equal(job.status,'queued',job.error);
  assert.equal(uploaded.type,'audio/wav');
  assert.equal(uploaded.name,'voice-reference.wav');
  const bytes=Buffer.from(await uploaded.arrayBuffer());
  await writeFile(reference,bytes);
  assert.equal(await durationOf(reference),expected);
  const hash=value=>createHash('sha256').update(value).digest('hex');
  assert.equal(job.inputManifest.audio.sha256,hash(bytes));
  assert.equal(job.inputManifest.audio.source_sha256,hash(original));
  assert.deepEqual(await readFile(path.join(folder,job.narrationFile)),original);
 }
});
test('video config offers available MV models and keeps Fast as the default',async()=>{
 const pricing=[{resolution:'768p',per_second:'2.000000',currency:'jpy'}];
 const fast={id:'minimaxai/minimax-h3-fast',input_modes:['text','frames','references'],pricing};
 const quality={...fast,id:'minimaxai/minimax-h3',pricing:[{...pricing[0],per_second:'9.000000'}]};
 let models=[quality];
 const service=createVideoService(async route=>{
  if(route==='videos/acceptance')return json({accepted:true});
  assert.equal(route,'videos/models');
  return json({data:models});
 });
 await assert.rejects(service.config(),/未提供 MiniMax H3 Fast/);
 assert.deepEqual(await service.config({includeChoices:true}),{
  accepted:true,defaultModel:fast.id,choices:[
   {id:fast.id,label:'MiniMax H3 Fast',requiresConfirmation:false,rate:undefined,error:'ai& 当前未提供 MiniMax H3 Fast。'},
   {id:quality.id,label:'MiniMax H3 Quality',requiresConfirmation:true,rate:quality.pricing[0],error:undefined},
  ],
 });
 models=[quality,{...fast,input_modes:['text','frames']}];
 await assert.rejects(service.config(),/暂不支持音频和图片参考/);
 models=[quality,{...fast,pricing:[]}];
 await assert.rejects(service.config(),/未提供所选视频模型的 768p 报价/);
 models=[quality,fast];
 assert.deepEqual(await service.config(),{accepted:true,model:fast.id,pricing});
});
test('Quality submits only after confirmation at the current price',async t=>{
 const folder=await mkdtemp(path.join(tmpdir(),'video-quality-confirmed-'));
 t.after(()=>rm(folder,{recursive:true,force:true}));
 const model='minimaxai/minimax-h3';
 const confirmedRate={resolution:'768p',per_second:'9.000000',currency:'jpy'};
 let rate={...confirmedRate,per_second:'12.000000'};
 const calls=[];
 const service=createVideoService(async(route,options)=>{
  calls.push(route);
  if(route==='videos/models')return json({data:[{id:model,input_modes:['references'],pricing:[rate]}]});
  if(route==='files')return json({id:'file_'+options.body.get('purpose')});
  assert.equal(route,'videos');
  assert.equal(JSON.parse(options.body).model,model);
  return json({id:'video_quality',status:'queued',cost:'45',currency:'jpy'});
 },folder,options);
 await assert.rejects(service.submit({...input,model}),/先确认 MiniMax H3 Quality 的报价/);
 assert.deepEqual(calls,[]);
 const stale=await service.submit({...input,model,confirmedRate});
 assert.equal(stale.status,'failed');
 assert.equal(stale.errorCode,'video_quote_changed');
 assert.deepEqual(calls,['videos/models']);
 rate=confirmedRate;
 const confirmed={...input,requestId:'test-confirmed-quality-job',model,confirmedRate,characters:[{name:'小明',image,character_id:'CHAR-001'}],characterRefs:['CHAR-001']};
 const job=await service.submit(confirmed);
 assert.equal(job.status,'queued');
 assert.equal(job.model,model);
 assert.equal(job.cost,'45');
 assert.deepEqual(calls,['videos/models','videos/models','files','files','videos']);
 assert.deepEqual(await service.submit(confirmed),job);
 assert.equal(calls.length,5);
});
test('ai& validation errors preserve the field and provider explanation',async t=>{
 const oldKey=process.env.AIAND_API_KEY;
 process.env.AIAND_API_KEY='fixture-key';
 t.after(()=>{if(oldKey===undefined)delete process.env.AIAND_API_KEY;else process.env.AIAND_API_KEY=oldKey;});
 t.mock.method(globalThis,'fetch',async()=>Response.json({error:{code:'invalid_value',param:'references.audio.0',message:'Audio reference exceeds 10 seconds.'}},{status:400}));
 await assert.rejects(aiRequest('videos'),{httpStatus:400,message:'ai& 请求失败（400 / invalid_value）。 参数：references.audio.0。 Audio reference exceeds 10 seconds.'});
});
test('an ai& video submit rejection preserves the provider code and Retry-After for the MV queue',async t=>{
 const oldKey=process.env.AIAND_API_KEY;
 process.env.AIAND_API_KEY='fixture-key';
 t.after(()=>{if(oldKey===undefined)delete process.env.AIAND_API_KEY;else process.env.AIAND_API_KEY=oldKey;});
 t.mock.method(globalThis,'fetch',async url=>url.endsWith('/files')?json({id:'file_mock'}):Response.json({error:{code:'rate_limit_exceeded'}},{status:429,headers:{'Retry-After':'7'}}));
 const folder=await mkdtemp(path.join(tmpdir(),'video-throttled-'));
 try{
  const job=await createVideoService(aiRequest,folder,options).submit(input);
  assert.equal(job.status,'failed');
  assert.equal(job.errorCode,'rate_limit_exceeded');
  assert.equal(job.errorStage,'provider_submit');
  assert.equal(job.retryAfterSeconds,7);
  assert.equal(job.upstreamId,undefined);
 }finally{await rm(folder,{recursive:true,force:true});}
});
test('uncertain submit is persisted without automatically resubmitting a paid request',async()=>{
 const folder=await mkdtemp(path.join(tmpdir(),'video-unknown-'));let posts=0;
 const request=async route=>{if(route==='files')return json({id:'file_mock'});posts++;throw new Error('fetch failed');};
 try{const service=createVideoService(request,folder,options);assert.equal((await service.submit(input)).status,'submission_unknown');await service.submit(input);assert.equal(posts,1);assert.equal((await service.get(input.requestId)).status,'submission_unknown');}finally{await rm(folder,{recursive:true,force:true});}
});
test('last-frame continuity is sent as an image reference while retaining narration and character references',async()=>{
 const folder=await mkdtemp(path.join(tmpdir(),'video-continuity-')),bodies=[],purposes=[];
 const continuity={sourceUrl:'/api/videos/source-video-shot-001/content',sourceKey:'source-key',sourceIndex:0,frameTime:4.999,sourceDuration:5,width:1280,height:720};
 const request=async(route,opts)=>{if(route==='files'){purposes.push(opts.body.get('purpose'));return json({id:'file-'+purposes.length});}bodies.push(JSON.parse(opts.body));return json({id:'video_continuity',status:'queued'});};
 try{
  const service=createVideoService(request,folder,options),job=await service.submit({...input,image,continuity,requestId:'continuity-job-12345'});
  assert.deepEqual(purposes,['vision','vision','audio']);assert.deepEqual(bodies[0].references,{images:[{file_id:'file-1'},{file_id:'file-2'}],audio:[{file_id:'file-3'}]});assert.match(bodies[0].prompt,/<Picture 2> = 上一镜头尾帧/);assert.match(bodies[0].prompt,/唯一主配音/);assert.equal(job.inputManifest.images[1].name,'上一镜头尾帧');assert.deepEqual(job.inputManifest.continuity,continuity);
  for(const change of [{image:undefined},{continuity:{...continuity,sourceUrl:'https://evil.test/video.mp4'}},{continuity:{...continuity,frameTime:6}}])assert.throws(()=>validateVideo({...input,image,continuity,...change}),/尾帧/);
 }finally{await rm(folder,{recursive:true,force:true});}
});
