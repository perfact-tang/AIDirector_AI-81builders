import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
export function mediaTool(command,args,timeout=30000,{signal,onStdout}={}){
 signal?.throwIfAborted();
 return new Promise((resolve,reject)=>{
  const child=spawn(command,args,{shell:false,stdio:['ignore','pipe','pipe']});let stdout='',stderr='',finished=false,failure,killTimer;
  const finish=e=>{if(finished)return;finished=true;clearTimeout(timer);clearTimeout(killTimer);signal?.removeEventListener('abort',abort);e?reject(e):resolve(stdout);};
  const stop=error=>{failure=error;child.kill('SIGTERM');killTimer??=setTimeout(()=>child.kill('SIGKILL'),2000);killTimer.unref();};
  const abort=()=>stop(signal.reason||new DOMException('Aborted','AbortError'));
  const timer=setTimeout(()=>stop(new Error('本地音视频处理超时。')),timeout);
  child.stdout.on('data',b=>{if(onStdout)onStdout(b);else stdout+=b;});
  child.stderr.on('data',b=>stderr=(stderr+b).slice(-3000));
  child.on('error',()=>finish(new Error('无法启动 FFmpeg / ffprobe，请检查本机安装与配置。')));
  child.on('close',code=>finish(failure||(code===0?null:new Error('本地音视频处理失败：'+stderr.slice(-500)))));
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 });
}
// Count decoded samples instead of MP3 packet padding. Used at both generation and video upload.
export async function decodedAudioDuration(file,{signal}={}){
 let bytes=0;
 await mediaTool(process.env.FFMPEG_BIN||'ffmpeg',['-v','error','-i',file,'-map','0:a:0','-vn','-ac','1','-ar','48000','-f','s16le','-'],60000,{signal,onStdout:chunk=>{bytes+=chunk.length;}});
 const duration=bytes/(48000*2);if(!Number.isFinite(duration)||duration<=0)throw new Error('无法识别配音文件，请重新生成配音。');return duration;
}
export async function durationOf(file){const raw=await mediaTool(process.env.FFPROBE_BIN||'ffprobe',['-v','error','-show_entries','format=duration','-of','json',file]);const duration=Number(JSON.parse(raw).format?.duration);if(!Number.isFinite(duration)||duration<=0)throw new Error('无法识别素材时长。');return duration;}
export async function imagePreview(bytes){
 const dir=await mkdtemp(path.join(tmpdir(),'director-preview-')),input=path.join(dir,'input'),output=path.join(dir,'preview.jpg');
 try{
  await writeFile(input,bytes);
  await mediaTool(process.env.FFMPEG_BIN||'ffmpeg',[
   '-v','error','-i',input,'-frames:v','1','-vf',"scale=w='min(480,iw)':h='min(480,ih)':force_original_aspect_ratio=decrease",'-q:v','5',output,
  ]);
  return await readFile(output);
 }finally{await rm(dir,{recursive:true,force:true});}
}
export async function extractVideoLastFrame(file){
 const dir=await mkdtemp(path.join(tmpdir(),'director-last-frame-')),output=path.join(dir,'frame.jpg');
 try{
  const probe=await mediaTool(process.env.FFPROBE_BIN||'ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=duration,start_time:format=duration:frame=best_effort_timestamp_time','-of','json',file]);
  const info=JSON.parse(probe),duration=Number(info.streams?.[0]?.duration??info.format?.duration);
  if(!Number.isFinite(duration)||duration<=0)throw new Error('上一镜头视频时长无效，无法提取尾帧。');
  const seek=Math.max(0,duration-1);
  await mediaTool(process.env.FFMPEG_BIN||'ffmpeg',[
   '-v','error','-ss',String(seek),'-i',file,'-map','0:v:0','-vf',"scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease",
   '-an','-q:v','2','-update','1',output,
  ]);
  const start=Number(info.streams?.[0]?.start_time)||0;
  const last=Number(info.frames?.at(-1)?.best_effort_timestamp_time)-start;
  const frameTime=Number.isFinite(last)?Math.max(0,Math.min(last,duration)):seek;
  return {image:'data:image/jpeg;base64,'+(await readFile(output)).toString('base64'),frameTime,sourceDuration:duration};
 }finally{await rm(dir,{recursive:true,force:true});}
}
export async function lockNarration(video,audio,output){
 const [videoDuration,audioDuration]=await Promise.all([durationOf(video),decodedAudioDuration(audio)]);
 if(audioDuration>videoDuration+0.02)throw new Error(`原配音 ${audioDuration.toFixed(2)} 秒超过视频 ${videoDuration.toFixed(2)} 秒，无法在不截断台词的情况下修复。`);
 const tmp=output+'.audio-lock.tmp.mp4';
 try{
  await mediaTool(process.env.FFMPEG_BIN||'ffmpeg',['-y','-v','error','-i',video,'-i',audio,'-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-b:a','192k','-af','apad','-t',String(videoDuration),'-movflags','+faststart',tmp],120000);
  await rename(tmp,output);return {audioLocked:true,audioDuration,videoDuration,audioPolicy:'original-narration-v2'};
 }finally{await rm(tmp,{force:true});}
}
