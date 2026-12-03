import {useI18n} from './LanguageProvider.jsx';
import {createPortal} from 'react-dom';
import MediaPlaylist,{generatedPlaylist} from './MediaPlaylist.jsx';
import React,{useState,useEffect,useMemo,useRef} from 'react';
import {Modal} from './GenerationDialog.jsx';
import {imageStore,readImage} from './character-images.js';
import {characterSources,currentVoice,fingerprint,referenceFingerprint,referencePlan} from './video-references.js';
import {compileVideoPrompt} from './compiled-video-prompt.js';
import {restoreVideo} from './project-file.js';
import {PENDING_FRAME,previousVideo,continuityImage,selectVideoShots} from './video-continuity.js';
import {downloadZip} from './download-zip.js';
import {fetchMediaData} from './cloud-projects.js';
import {animationTasksPath,submitAnimationTask,useAnimationTasks} from './animation-api.js';
import {animationTaskActive,mergeAnimationJobs,videoStatusLabels as labels,videoFinished as terminal} from './animation-status.js';
export default function VideoStudio({playbackTarget,data,voiceData,characterImages,imagesReady,visible,onChange,onOpenTasks,projectId,cloud=false}){
 const {t}=useI18n();
 const {tasks,error:taskError,remember,refresh}=useAnimationTasks(projectId,visible);
 const [playlist,setPlaylist]=useState(null),[playing,setPlaying]=useState(null);
 useEffect(()=>{if(!visible){setPlaylist(null);setPlaying(null);}},[visible]);
 const shots=useMemo(()=>data.project.storyboard.flatMap(s=>s.mvinfo),[data]);
 const defaults=useMemo(()=>shots.map(s=>({prompt:s.video_prompt||'',firstPrompt:s.image_prompt||'',seconds:s.generation_plan?.duration_seconds||s.audio_plan?.duration_seconds||5,image:'',useAudio:false,revision:'initial'})),[shots]);
 const key=useMemo(()=>JSON.stringify(['video-studio',data.exported_at,data.project.direction_name,defaults.map(d=>[d.prompt,d.firstPrompt]),data._cloudId||data._localId]),[data,defaults]);
 const [state,setState]=useState(()=>restoreVideo(data));
 const [repairing,setRepairing]=useState(null);
 const [confirmAll,setConfirmAll]=useState(false),[submission,setSubmission]=useState(null);
 const request=useRef(null),submitting=useRef(false);
 const [ready,setReady]=useState(false),[config,setConfig]=useState(null),[message,setMessage]=useState(''),[search,setSearch]=useState(''),[packing,setPacking]=useState(false),[uploading,setUploading]=useState(false);
 const mounted=useRef(true),players=useRef([]),stateRef=useRef(state),tasksRef=useRef(tasks);stateRef.current=state;tasksRef.current=tasks;
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{if(!visible)players.current.forEach(v=>v?.pause());},[visible]);
 useEffect(()=>{
  let active=true;
  imageStore(key).then(saved=>{
   if(!active||cloud||saved?.drafts?.length!==defaults.length)return;
   const legacy=(saved.queue||[]).filter(q=>q.body?.requestId);
   const jobs={...saved.jobs};
   for(const q of legacy){
    if(Array.isArray(q.body.characters)&&q.body.audio||jobs[q.index]?.id===q.body.requestId)continue;
    jobs[q.index]={id:q.body.requestId,status:'submitting',revision:q.revision,aspect:q.body.aspect,previous:jobs[q.index]?.url?jobs[q.index]:jobs[q.index]?.previous};
   }
   setState({...saved,jobs,queue:legacy.filter(q=>Array.isArray(q.body.characters)&&q.body.audio),paused:false});
  }).catch(e=>{if(active)setMessage(e.message);}).finally(()=>{if(active)setReady(true);});
  return()=>{active=false;};
 },[key,defaults,cloud]);
 async function loadConfig(){try{const r=await fetch('/api/videos/config'),c=await r.json();if(!r.ok)throw new Error(c.error);if(mounted.current)setConfig(c);}catch(e){if(mounted.current)setMessage(e.message);}}
 useEffect(()=>{if(visible&&!config)loadConfig();},[visible,config]);
 useEffect(()=>{if(!ready)return;onChange(state);if(!cloud)imageStore(key,state).catch(e=>{if(mounted.current)setMessage('本地保存失败：'+e.message);});},[ready,state,key,onChange,cloud]);
 useEffect(()=>{
  if(ready&&tasks?.length)setState(s=>mergeAnimationJobs(s,tasks));
 },[ready,tasks]);
 useEffect(()=>{
  if(!ready||!visible)return;
  const controller=new AbortController();let timer;
  async function recover(){
   for(const [index,saved] of Object.entries(stateRef.current.jobs)){
    if(controller.signal.aborted)break;
    const managed=saved.taskId&&(!tasksRef.current||tasksRef.current.some(task=>task.id===saved.taskId));
    if(!saved.id||managed||terminal(saved)||stateRef.current.queue.some(q=>q.index===Number(index)))continue;
    try{
     const response=await fetch(`/api/videos/${encodeURIComponent(saved.id)}`,{signal:controller.signal});const remote=await response.json();
     if(response.status===404){setState(s=>s.jobs[index]?.id!==saved.id?s:({...s,jobs:{...s.jobs,[index]:{...s.jobs[index],status:'failed',error:'本地任务记录不存在。已保留编号与路径，请检查原电脑的 .local/videos 文件。'}}}));continue;}
     if(!response.ok)continue;
     setState(s=>s.jobs[index]?.id!==saved.id?s:({...s,jobs:{...s.jobs,[index]:{...s.jobs[index],...remote,revision:saved.revision,aspect:saved.aspect,audioKey:saved.audioKey,referenceKey:saved.referenceKey}}}));
    }catch(e){if(e.name==='AbortError')break;}
   }
   if(!controller.signal.aborted)timer=setTimeout(recover,15000);
  }
  recover();return()=>{controller.abort();clearTimeout(timer);};
 },[ready,visible]);
 function running(i){const j=state.jobs[i];return j?.id&&!terminal(j);}
 const active=tasks?.some(animationTaskActive);
 const busy=!!active||submission?.status==='uploading';
 function edit(index,values){setState(s=>({...s,drafts:s.drafts.map((d,i)=>i===index?{...d,...values,revision:crypto.randomUUID()}:d)}));}
 const sources=useMemo(()=>characterSources(data,characterImages),[data,characterImages]);
 const plans=useMemo(()=>state.drafts.map((d,i)=>referencePlan(d.prompt,data.project.characters,sources,currentVoice(voiceData,i,d.seconds),d.usePreviousFrame?PENDING_FRAME:d.image,shots[i].character_refs)),[state.drafts,data,sources,voiceData,shots]);
 function voiceFor(i){return currentVoice(voiceData,i,state.drafts[i]?.seconds);}
 function baseValid(i){const d=state.drafts[i];return imagesReady&&d.prompt.trim()&&d.prompt.length<=6000&&d.firstPrompt.length<=800&&Number.isInteger(d.seconds)&&d.seconds>=4&&d.seconds<=15&&!plans[i].problems.length;}
 function valid(i){return baseValid(i)&&(!state.drafts[i].usePreviousFrame||!!previousVideo(state.jobs,i));}
 function stale(i){
  const job=state.jobs[i],draft=state.drafts[i];
  if(!job)return false;
  const referenceKey=job.inputReferenceKey||job.referenceKey;
  const legacyScene=draft.usePreviousFrame&&!job.inputReferenceKey&&continuityImage(draft,state.jobs,i);
  const currentKey=legacyScene?referencePlan(draft.prompt,data.project.characters,sources,voiceFor(i),legacyScene,shots[i].character_refs).key:plans[i].key;
  const newerMedia=plans[i].matched.some(({index})=>sources[index].modifiedAt>job.createdAt)||voiceFor(i)?.updatedAt>job.createdAt;
  return !!(job.previous||job.revision!==draft.revision||job.aspect!==state.aspect||currentKey&&referenceKey!==currentKey||newerMedia||draft.usePreviousFrame&&job.continuity?.sourceKey!==previousVideo(state.jobs,i)?.key);
 }
 const sourceId=entry=>entry?.url?.split('/')[3];
 async function submit(task){
  if(submitting.current)return;
  submitting.current=true;request.current=task;
  setConfirmAll(false);setSubmission({status:'uploading',count:0,total:task.entries.length});setMessage('');
  try{
   if(!cloud){
    for(const entry of task.entries){
     const body=entry.body;
     if(body.audio?.startsWith('/api/audio/')){
      body.audio=await fetchMediaData(body.audio);
      const refs=body.characters.map(c=>({name:c.name,key:fingerprint(c.image)}));
      const still=entry.sourceId?PENDING_FRAME:body.image;
      if(still)refs.push({name:'场景参考',key:fingerprint(still)});
      body.referenceKey=referenceFingerprint(body.characterRefs,body.audio,refs);
     }
    }
   }
   const saved=await submitAnimationTask(task,count=>{if(mounted.current)setSubmission({status:'uploading',count,total:task.entries.length});});
   if(!mounted.current)return;
   setState(s=>({...mergeAnimationJobs(s,[saved]),queue:task.legacy?[]:s.queue}));
   setSubmission({status:'accepted'});request.current=null;remember(saved);refresh();
  }catch(e){if(mounted.current){
   if(!e.startAttempted&&!task.startAttempted)request.current=null;
   if(e.startAttempted)task.startAttempted=true;
   setSubmission({status:'error',error:e.message});refresh();
  }}
  finally{submitting.current=false;}
 }
 function enqueue(indices){
  if(!tasks||busy||request.current||repairing!==null||!config?.accepted||!indices.length)return;
  const entryIds=new Map(indices.map(i=>[i,crypto.randomUUID()]));
  const entries=indices.map(index=>{
   const d=state.drafts[index],clip=voiceFor(index),plan=plans[index];
   return {index,sourceId:d.usePreviousFrame?(entryIds.get(index-1)||sourceId(previousVideo(state.jobs,index))):undefined,
    body:{requestId:entryIds.get(index),shotId:shots[index].shot_id||`镜头 ${index+1}`,revision:d.revision,prompt:d.prompt,firstPrompt:d.firstPrompt,seconds:d.seconds,aspect:state.aspect,
     characters:plan.matched.map(c=>({character_id:data.project.characters[c.index].character_id,name:c.name,image:sources[c.index].image})),image:d.usePreviousFrame?undefined:d.image||undefined,audio:clip.dataUrl||clip.url,referenceKey:plan.key,characterRefs:shots[index].character_refs}};
  });
  submit({id:crypto.randomUUID(),projectId,title:data.project.direction_name,entries});
 }
 function migrateQueue(){
  if(!tasks||busy||request.current||!state.queue.length)return;
  const ids=new Map(state.queue.map(q=>[q.index,q.body.requestId]));
  const entries=state.queue.map(q=>({...q,sourceId:q.usePreviousFrame&&!q.prepared?(ids.get(q.index-1)||sourceId(previousVideo(state.jobs,q.index))):undefined}));
  if(entries.some(q=>q.usePreviousFrame&&!q.prepared&&!q.sourceId)){setMessage('上一镜头尚未生成成功。请先生成上一镜头，再重新提交当前镜头。');return;}
  submit({id:entries[0].body.requestId,projectId,title:data.project.direction_name,entries,legacy:true});
 }
 async function upload(i,event){const file=event.target.files[0];event.target.value='';if(!file)return;setUploading(true);try{const image=await readImage(file);if(mounted.current)edit(i,{image});}catch(e){setMessage(e.message);}finally{if(mounted.current)setUploading(false);}}
 async function repairAudio(i,url){setRepairing(i);try{const id=url.split('/')[3];const res=await fetch(`/api/videos/${encodeURIComponent(id)}/restore-narration`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({projectId,audio:voiceFor(i).dataUrl||(cloud?voiceFor(i).url:await fetchMediaData(voiceFor(i).url))})});const result=await res.json();if(!res.ok)throw new Error(result.error);setState(s=>{const old=s.jobs[i];return {...s,jobs:{...s.jobs,[i]:old.url?{...old,...result}: {...old,previous:{...old.previous,...result}}}};});setMessage('已使用当前配音修复最终音轨，画面未重新生成，不产生视频生成费用。');}catch(e){setMessage(e.message);}finally{if(mounted.current)setRepairing(null);}}
 const pending=selectVideoShots(state.drafts,state.jobs,{valid:baseValid,stale,pendingOnly:true});
 const eligible=selectVideoShots(state.drafts,state.jobs,{valid:baseValid});
 const generated=Object.entries(state.jobs).flatMap(([i,j])=>{const done=j.url?j:j.previous;return done?.url?[[i,done]]:[];});
 const price=config?.pricing?.find(p=>p.resolution==='768p');
 async function zip(){setPacking(true);try{await downloadZip(generated.map(([i,j])=>({name:(shots[i].shot_id||'shot-'+(Number(i)+1))+'.mp4',url:j.url})),'director-videos.zip',setMessage);}catch(e){setMessage(e.message);}finally{if(mounted.current)setPacking(false);}}
 if(!visible)return null;
 return <div className="video-studio">{playlist&&<MediaPlaylist items={playlist} type="video" onClose={()=>setPlaylist(null)}/>}{visible&&playbackTarget&&createPortal(<div className="studio-playback-row"><button type="button" className="small-button" disabled={!ready||busy||!generated.length} onClick={()=>{setPlaying(null);players.current.forEach(v=>v?.pause());setPlaylist(generatedPlaylist(shots,state,'video'));}}>{t("▶ 播放全部生成的动画")}</button></div>,playbackTarget)}{confirmAll&&<Modal title={t("如何生成全部动画？")} onCancel={()=>setConfirmAll(false)} footer={<button className="small-button" onClick={()=>setConfirmAll(false)}>{t("取消")}</button>}><p className="generation-note">{t("请选择本次生成方式。旧动画会保留至新版本生成成功。")}</p><div className="generation-choices"><button className="generation-choice" disabled={!pending.length} onClick={()=>enqueue(pending)}><strong>{t("继续生成")}</strong><span>{t("保留以往内容，生成未完成或已修改的 ")}{pending.length}{t(" 条镜头。")}</span></button><button className="generation-choice" disabled={!eligible.length} onClick={()=>enqueue(eligible)}><strong>{t("从头重新生成")}</strong><span>{t("重新生成全部 ")}{eligible.length}{t(" 条可生成镜头，将产生新的生成费用。")}{t(price?`预计 ${(eligible.reduce((sum,i)=>sum+state.drafts[i].seconds,0)*Number(price.per_second)).toFixed(2)} ${price.currency}。`:'')}</span></button></div></Modal>}{submission&&(visible||submission.status==='uploading')&&<Modal title={submission.status==='accepted'?'后台正在运行':submission.status==='error'?'动画任务提交遇到问题':'正在上传动画素材…'} onCancel={submission.status==='uploading'?undefined:()=>setSubmission(null)} footer={<>
  {submission.status!=='uploading'&&<button className="small-button" onClick={()=>setSubmission(null)}>{t('关闭')}</button>}
  {submission.status==='error'&&request.current&&<button className="small-button" onClick={()=>submit(request.current)}>{t('重试提交')}</button>}
  {submission.status!=='uploading'&&<button className="small-button save-image" onClick={()=>{setSubmission(null);onOpenTasks();}}>{t('查看任务清单')}</button>}
 </>}><p className="generation-note" role={submission.status==='error'?'alert':'status'}>{t(submission.status==='accepted'?'你可以关闭页面或离开，稍后在任务清单中查看进度和结果。':submission.status==='error'?submission.error:'素材上传完成后，任务便可在后台运行。')}</p>{submission.status==='uploading'&&<progress className="generation-progress" value={submission.count} max={submission.total} aria-label={t('素材上传进度')}/>}{submission.status==='accepted'&&!cloud&&<p className="generation-note">{t('请保持本地服务运行。')}</p>}</Modal>}<div className="tts-toolbar"><div><h3>{t("动画工作台")}</h3><p>{t("MiniMax H3 · 配音优先 · 人物自动匹配 · 768p")}</p></div><div className="speech-actions"><select aria-label={t("动画画幅")} value={state.aspect} disabled={busy||!ready} onChange={e=>setState(s=>({...s,aspect:e.target.value}))}>{['Auto','21:9','16:9','4:3','1:1','3:4','9:16'].map(a=><option key={a} value={a}>{t(a)}</option>)}</select><button className="small-button save-image" disabled={!tasks||busy||!!request.current||repairing!==null||!ready||!config?.accepted||!eligible.length||uploading} onClick={()=>setConfirmAll(true)}>{t(busy?'正在生成动画…':'生成全部动画')}</button><button className="small-button" disabled={!generated.length||packing} onClick={zip}>{t(packing?'正在打包…':'下载已生成动画（ZIP）')}</button></div></div><p className="tts-note">{t(price?`当前报价 ${price.per_second} ${price.currency} / 秒；待生成 ${pending.length} 条，预计 ${(pending.reduce((sum,i)=>sum+state.drafts[i].seconds,0)*Number(price.per_second)).toFixed(2)} ${price.currency}。`:'正在读取账户视频报价。')}{t(" 仅为配音与所需人物图片齐全的镜头生成。继续生成时会跳过已完成且未修改的镜头。")}{t(generated.some(([i])=>stale(Number(i)))?' ZIP 同时包含仍保留的旧版本动画。':'')}</p>{config&&!config.accepted&&<p className="tts-error" role="alert">{t("请先在 ai& 控制台 Playground 接受视频服务条款，然后")}<button className="small-button" onClick={loadConfig}>{t("重新检查权限")}</button>。</p>}<div className="speech-actions"><button className="small-button" onClick={onOpenTasks}>{t('查看任务清单')}</button>{request.current&&submission?.status!=='uploading'&&<button className="small-button" onClick={()=>submit(request.current)}>{t('重试提交')}</button>}{state.queue.length>0&&<button className="small-button" disabled={!tasks||busy||!!request.current} onClick={migrateQueue}>{t('继续旧版队列')}</button>}</div>{(message||taskError)&&<p className="speech-status" role="status">{t(message||taskError)}</p>}<input className="shot-search" type="search" placeholder={t("搜索镜头、人物或提示词…")} aria-label={t("搜索分镜")} value={search} onChange={e=>setSearch(e.target.value)}/>{shots.map((shot,i)=>{
  const d=state.drafts[i],job=state.jobs[i],plan=plans[i],prior=previousVideo(state.jobs,i),frame=job?.hasFrame&&job.continuity?.sourceKey===prior?.key?job.continuity:d.previousFrame,scene=job?.hasFrame&&job.continuity&&frame===job.continuity?`${animationTasksPath}/${job.taskId}/frame/${job.taskPosition}`:continuityImage(d,state.jobs,i),videoUrl=job?.url||job?.previous?.url;if(search&&!JSON.stringify([shot.shot_id,d.prompt,d.firstPrompt]).toLowerCase().includes(search.toLowerCase()))return null;
  return <article className="project-article" key={i}><div className="dialogue-heading"><h3>{t(shot.shot_id||`镜头 ${i+1}`)} <small>{shot.timestamp}</small></h3><div className="speech-actions"><select aria-label={t(`${shot.shot_id||i}动画时长`)} disabled={busy||!ready} value={d.seconds} onChange={e=>edit(i,{seconds:Number(e.target.value)})}>{Array.from({length:12},(_,n)=>n+4).map(n=><option key={n} value={n}>{n}{t(" 秒")}</option>)}</select><button className="small-button" disabled={!tasks||busy||!!request.current||repairing!==null||!ready||!valid(i)||running(i)||!config?.accepted||uploading} onClick={()=>enqueue([i])}>{t(job?.url?'重新生成动画':'生成动画')}</button></div></div><div className="storyboard-layout"><div><label className="voice-label" htmlFor={`video-prompt-${i}`}>{t("分镜提示词 ")}<span>{d.prompt.length} / 6,000</span></label><textarea id={`video-prompt-${i}`} className="voice-textarea video-prompt" maxLength={6000} disabled={busy||!ready} value={d.prompt} onChange={e=>edit(i,{prompt:e.target.value})}/><label className="voice-label" htmlFor={`first-prompt-${i}`}>{t("首帧提示词 ")}<span>{d.firstPrompt.length} / 800</span></label><textarea id={`first-prompt-${i}`} className="voice-textarea" maxLength={800} disabled={busy||!ready} value={d.firstPrompt} onChange={e=>edit(i,{firstPrompt:e.target.value})}/>{d.firstPrompt.length>800&&<p className="tts-error">{t("请将首帧提示词缩短至 800 字以内。")}</p>}<div className="continuity-control"><label><input type="checkbox" checked={d.usePreviousFrame===true} disabled={i===0||busy||!ready} onChange={e=>edit(i,{usePreviousFrame:e.target.checked})}/>{t('使用上一镜头尾帧作为场景参考')}</label><p>{t(i===0?'首个镜头没有上一镜头，请上传参考图。':d.usePreviousFrame?'批量生成时自动等待上一镜头完成，再抽取尾帧；人物图片与配音仍照常使用。':'开启后用上一镜头尾帧替代手动场景参考图。')}</p>{d.usePreviousFrame&&<>{scene?<div className="continuity-preview"><img src={scene} loading="lazy" decoding="async" alt={t('上一镜头尾帧参考图')}/><span>{t(`已提取：${shots[i-1]?.shot_id||i} · ${frame.frameTime.toFixed(3)} 秒`)}</span></div>:<p className="image-hint">{t(prior?'上一镜头已就绪，轮到当前镜头时自动提取。':'请先生成上一镜头，或使用“生成全部动画”按顺序处理。')}</p>}</>}</div>{!d.usePreviousFrame&&<div className="video-reference"><label className="small-button upload-button">{t(uploading?'正在读取…':d.image?'更换场景参考图':'上传场景参考图（可选）')}<input type="file" accept="image/png,image/jpeg,image/webp" aria-label={t(`上传${shot.shot_id||i}场景参考图`)} disabled={busy||!ready||uploading} onChange={e=>upload(i,e)}/></label>{d.image&&<><img src={d.image} loading="lazy" decoding="async" alt={t(`${shot.shot_id||i}首帧参考`)}/><button className="small-button" disabled={busy} onClick={()=>edit(i,{image:'',useAudio:false})}>{t("移除图片")}</button></>}</div>}<div className="reference-summary"><strong>{t("本次生成参考")}</strong><p>{t((voiceFor(i)?.dataUrl||voiceFor(i)?.url)?'✓ 当前镜头配音已就绪（主要参考）':'○ 请先生成当前镜头配音')}</p><p>{t("人物：")}{t(plan.matched.length?plan.matched.map(c=>c.name).join('、'):'未在分镜提示词中识别到人物')}</p><div className="matched-characters">{plan.matched.map(c=><div key={c.index}>{sources[c.index]?.image?<img src={sources[c.index].preview} loading="lazy" decoding="async" alt={t(`${c.name} 自动匹配参考图`)}/>:<span>{t("缺少图片")}</span>}<small>{c.name}</small></div>)}</div>{plan.problems.map((problem,n)=><p key={n} className="tts-error">{t(problem)}</p>)}</div><details className="project-detail"><summary>{t("生成时使用的有效提示词（图片优先）")}</summary><pre>{compileVideoPrompt({prompt:d.prompt,firstPrompt:d.firstPrompt,characterRefs:shots[i].character_refs,characters:plan.matched.map(c=>({name:c.name})),image:d.usePreviousFrame?PENDING_FRAME:d.image,continuity:d.usePreviousFrame?{}:undefined})}</pre></details><p className="image-hint">{t("先使用已生成的配音，再附上提示词中人物的已保存图片。无人物镜头需上传场景参考图；画面、口型和动作节奏以配音为主。")}</p></div><div className="video-preview-column"><div className="video-preview">{videoUrl?playing===i?<video controls autoPlay playsInline onError={()=>setMessage('动画路径暂不可用，请检查原电脑的 .local/videos 文件；导入不会自动重新生成。')} preload="none" ref={v=>players.current[i]=v} src={`${videoUrl}?audio=${encodeURIComponent(job.audioPolicy||job.previous?.audioPolicy||'provider')}`}/>:<button type="button" className="small-button" onClick={()=>setPlaying(i)}>{t('查看动画')}</button>:<div><span>▶</span><p>{t(job?labels[job.status]||'正在处理视频任务':'生成后的动画将在这里展示')}</p><small>768p · MP4 + AUDIO</small></div>}</div>{job&&<><p className="speech-status" role="status">{t(labels[job.status]||'正在处理视频任务')}{job.cost?` · ${job.cost} ${job.currency}`:''}</p>{job.error&&<p className="tts-error" role="alert">{t(job.error)}</p>}{job.pollError&&<p className="tts-error">{t("查询暂时失败，将继续查询：")}{t(job.pollError)}</p>}{job.downloadError&&<p className="tts-error">{t(job.downloadError)}</p>}{stale(i)&&<p className="tts-error">{t("提示词、素材或设置已修改，当前为上次生成结果。")}</p>}{videoUrl&&<><p className="image-hint">{t(job.audioLocked||job.previous?.audioLocked?'✓ 最终音轨已锁定原始配音':'此旧动画尚未锁定原始配音')}</p><button className="small-button" disabled={busy||repairing!==null||!voiceFor(i)} onClick={()=>repairAudio(i,videoUrl)}>{t(repairing===i?'正在修复音轨…':'使用当前配音修复音轨（免费）')}</button></>}{job.inputManifest&&<details className="project-detail"><summary>{t("实际提交的素材记录")}</summary><pre>{JSON.stringify(job.inputManifest,null,2)}</pre></details>}{videoUrl&&<a className="small-button" href={videoUrl} download={`${shot.shot_id||'shot-'+i}.mp4`}>{t("下载 MP4")}</a>}</>}</div></div></article>;
 })}{!shots.length&&<p>{t("当前项目没有分镜。")}</p>}</div>;
}
