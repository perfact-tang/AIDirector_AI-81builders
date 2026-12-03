import React,{useEffect,useState} from 'react';
import {useAuth} from './AuthProvider.jsx';
import {apiJSON} from './cloud-projects.js';
import {useI18n} from './LanguageProvider.jsx';
export default function CloudProjects({onOpen}){
 const {enabled}=useAuth(),{t}=useI18n(),[items,setItems]=useState([]),[error,setError]=useState('');
 async function refresh(){setError('');try{setItems((await apiJSON('/api/projects')).projects);}catch(e){setError(e.message);}}
 useEffect(()=>{if(enabled)refresh();},[enabled]);
 if(!enabled)return null;
 return <section className="cloud-projects"><div className="section-heading"><h2>{t('我的云端项目')}</h2><button className="small-button" onClick={refresh}>{t('刷新')}</button></div>{items.length?items.map(item=><button className="cloud-project-row" key={item.id} onClick={()=>onOpen(item.id)}><strong>{item.name}</strong><span>{item.characters} 人物 · {item.shots} 镜头 · {new Date(item.updatedAt).toLocaleString()}</span></button>):<p>{t('生成方案后，项目会保存到云端。')}</p>}{error&&<p role="alert" className="feedback error">{t(error)}</p>}</section>;
}
