import React,{useState} from 'react';
import {useI18n} from './LanguageProvider.jsx';
import {Modal} from './GenerationDialog.jsx';
import {controlAnimationTask,useAnimationTasks} from './animation-api.js';
import {videoFailureLabel,videoFinished} from './animation-status.js';

const taskLabels={queued:'等待生成',running:'后台正在运行',paused:'已暂停',stopped:'已终止',completed:'生成完成',failed:'处理结束，部分镜头未完成'};
const providerNote='已提交给 ai& 的镜头会继续处理，完成后会保留结果。';

export default function AnimationTasks({onBack}){
 const {t,locale}=useI18n(),{tasks,error,remember,refresh}=useAnimationTasks();
 const [pending,setPending]=useState({}),[errors,setErrors]=useState({}),[stop,setStop]=useState(null),[preview,setPreview]=useState(null);
 async function control(id,action){
  setPending(previous=>({...previous,[id]:true}));setErrors(previous=>({...previous,[id]:null}));
  try{remember(await controlAnimationTask(id,action));}
  catch(e){setErrors(previous=>({...previous,[id]:e.message}));}
  finally{setPending(previous=>({...previous,[id]:false}));refresh();}
 }
 return <section className="animation-tasks" aria-labelledby="animation-tasks-heading">
  <div className="section-heading"><h1 id="animation-tasks-heading">{t('任务清单')}</h1><div className="speech-actions">
   <button className="small-button" onClick={refresh}>{t('刷新')}</button><button className="small-button" onClick={onBack}>{t('返回导演台')}</button>
  </div></div>
  {error&&<p className="tts-error" role="alert">{t(error)}</p>}
  {!tasks&&!error&&<p role="status">{t('正在读取动画任务…')}</p>}
  {tasks?.length===0&&<p>{t('还没有动画任务。')}</p>}
  {tasks?.map(task=>{
   const processed=task.items.filter(videoFinished).length,done=task.items.filter(item=>item.url).length;
   const active=task.current===null?null:task.items[task.current];
   const stoppable=['queued','running','paused'].includes(task.status);
   return <article key={task.id} className="project-article animation-task">
    <div className="dialogue-heading"><div><h2>{task.title||t('动画任务')}</h2><time dateTime={new Date(task.createdAt).toISOString()}>{new Date(task.createdAt).toLocaleString(locale)}</time></div>
     <div className="speech-actions">
      {['queued','running'].includes(task.status)&&<button className="small-button" disabled={pending[task.id]} onClick={()=>control(task.id,'pause')}>{t('暂停')}</button>}
      {(task.status==='paused'||task.pollingPaused)&&<button className="small-button" disabled={pending[task.id]} onClick={()=>control(task.id,'resume')}>{t(task.pollingPaused?'继续查询':'继续')}</button>}
      {stoppable&&<button className="small-button generation-stop" disabled={pending[task.id]} onClick={()=>setStop(task.id)}>{t('终止')}</button>}
     </div>
    </div>
    <p className="speech-status"><strong>{t(taskLabels[task.status])}</strong> · {t(`已处理 ${processed} / ${task.items.length} 条`)} · {t(`${done} 条可观看`)}</p>
    <progress className="generation-progress" value={processed} max={task.items.length} aria-label={t('生成进度')}/>
    {active&&['paused','stopped'].includes(task.status)&&!task.pollingPaused&&<p className="image-hint">{t(providerNote)}</p>}
    {(errors[task.id]||task.error)&&<p className="tts-error" role="alert">{t(errors[task.id]||task.error)}</p>}
    <ol className="animation-task-shots">{task.items.map((shot,index)=><li key={shot.id}>
     <div><strong>{shot.shotId||t(`镜头 ${shot.index+1}`)}</strong><p>{t(shot.status==='canceled'?'已终止':videoFailureLabel(shot)||'正在处理视频任务')}{index===task.current&&shot.pollError?` · ${t(shot.pollError)}`:''}</p>
      {(shot.error||shot.downloadError)&&<p className="tts-error">{t(shot.error||shot.downloadError)}</p>}</div>
     {shot.url&&<div className="speech-actions"><button className="small-button" onClick={()=>setPreview(shot)}>{t('查看动画')}</button><a className="small-button" href={shot.url} download={`${shot.shotId||`shot-${shot.index+1}`}.mp4`}>{t('下载 MP4')}</a></div>}
    </li>)}</ol>
   </article>;
  })}
  {stop&&<Modal title="终止动画任务？" onCancel={()=>setStop(null)} footer={<><button className="small-button" onClick={()=>setStop(null)}>{t('取消')}</button><button className="small-button generation-stop" onClick={()=>{const id=stop;setStop(null);control(id,'stop');}}>{t('终止')}</button></>}>
   <p className="generation-note">{t('终止后会取消排队中的镜头。')}{t(providerNote)}</p>
  </Modal>}
  {preview&&<Modal title={preview.shotId||'查看动画'} className="animation-task-preview" onCancel={()=>setPreview(null)} footer={<button className="small-button" onClick={()=>setPreview(null)}>{t('关闭播放器')}</button>}>
   <video controls autoPlay playsInline src={preview.url}/>
  </Modal>}
 </section>;
}
