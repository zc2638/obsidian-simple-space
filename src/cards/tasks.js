import {Component,MarkdownRenderer} from 'obsidian';
import capture from './capture.cjs';
import captureFiles from '../core/capture-files.cjs';
import {readTaskSource,ensureFolder} from '../core/files.js';
import {changeTaskStatus,removeTaskContent,sameTaskContent,taskEditFields,updateTaskContent} from '../core/tasks.js';
import {TASK_HEADER,taskStorageConfig,formatTaskEntry} from '../core/task-content.js';

async function appendQuickTask(vault,config,text){
 const storage=taskStorageConfig(config),date=new Date(),content=formatTaskEntry({title:text});
 let target=null;
 for(let attempt=0;attempt<100;attempt++){
  target=await captureFiles.selectTargetPath(vault,storage,date,content,target,TASK_HEADER);
  await ensureFolder(vault,target.includes('/')?target.slice(0,target.lastIndexOf('/')):'.');
  let file=vault.getAbstractFileByPath(target);
  if(!file){try{file=await vault.create(target,TASK_HEADER);}catch(error){file=vault.getAbstractFileByPath(target);if(!file)throw error;}}
  if(Array.isArray(file.children))throw new Error('待办保存路径被目录占用');
  try{
   await vault.process(file,current=>{
    if(captureFiles.needsRollover(current,content,storage,TASK_HEADER)){const error=new Error('当前文件已满');error.code='TASK_ROLLOVER';throw error;}
    return current+(current&&!current.endsWith('\n')?'\n':'')+content;
   });return target;
  }catch(error){if(error.code!=='TASK_ROLLOVER')throw error;}
 }
 throw new Error('待办文件持续变化，请稍后重试');
}

function fitTaskEditor(body,editor){
 const card=body.closest('.hp-card-kanban'),grid=card?.parentElement,win=body.ownerDocument.defaultView;
 if(!grid||!win?.ResizeObserver)return null;
 const rowsProperty='--desk-task-editor-rows';
 let frame=null;
 const fit=()=>{
  const layout=win.getComputedStyle(grid),rowHeight=Number.parseFloat(layout.gridAutoRows);
  if(layout.display!=='grid'||!(rowHeight>0)){card.style.removeProperty(rowsProperty);return;}
  const gap=Number.parseFloat(layout.rowGap)||0;
  const savedRows=Number.parseInt(card.style.getPropertyValue('--desk-card-height'),10)||1;
  const surroundingHeight=card.getBoundingClientRect().height-body.getBoundingClientRect().height;
  // 编辑区是自然高度，按网格行取整，让下方卡片跟随布局移动。
  const rows=String(Math.max(savedRows,Math.ceil((editor.getBoundingClientRect().height+surroundingHeight+gap)/(rowHeight+gap))));
  if(card.style.getPropertyValue(rowsProperty)!==rows)card.style.setProperty(rowsProperty,rows);
 };
 card.setAttribute('data-task-editor-open','');
 const observer=new win.ResizeObserver(()=>{
  if(frame===null)frame=win.requestAnimationFrame(()=>{frame=null;fit();});
 });
 observer.observe(editor);observer.observe(body);fit();
 return ()=>{
  observer.disconnect();if(frame!==null)win.cancelAnimationFrame(frame);
  card.removeAttribute('data-task-editor-open');card.style.removeProperty(rowsProperty);
 };
}

export const tasksCard={
 async render(body,ctx){
  let token=0,dragged=null,saving=false,editing=false,disposed=false,controller=null,activeEdit=null,restoreEditorSize=null;
  const taskConfig=taskStorageConfig(ctx.config),draftOwner=(ctx.widget?.id||'tasks')+'-task';
  const composer={editorOnly:true,taskFields:true,noun:'待办',noteHeader:TASK_HEADER,formatContent:formatTaskEntry};
  const showDoing=ctx.config.showDoing!==false;
  const components=new Set(),labels=showDoing?{todo:'待办',doing:'进行中',done:'完成'}:{todo:'待办',done:'完成'};
  const create=ctx.addHeaderAction('plus','创建待办',()=>showEditor());create.addClass('ws-capture-header-action','ws-capture-create');create.createSpan({text:'创建'});
  const back=ctx.addHeaderAction('arrow-left','返回待办列表',()=>returnBoard());back.addClass('ws-capture-header-action');back.createSpan({text:'返回'});back.hidden=true;
  const remove=ctx.addHeaderAction('trash-2','删除待办',()=>confirmDelete());
  remove.addClass('ws-capture-header-action');remove.createSpan({text:'删除'});remove.hidden=true;
  const list=body.createDiv({cls:'desk-task-list'}),editor=body.createDiv({cls:'desk-task-editor'});editor.hidden=true;
  const form=list.createEl('form',{cls:'desk-task-form'});
  const input=form.createEl('input',{attr:{type:'text',placeholder:'快速添加待办标题…','aria-label':'新任务标题',required:'',maxlength:'1000'}});
  const add=form.createEl('button',{text:'添加',attr:{type:'submit'}});
  const board=list.createDiv({cls:'hp-kanban desk-task-board'}),status=list.createDiv({cls:'desk-status',attr:{role:'status'}});
  board.style.setProperty('--desk-task-columns',String(Object.keys(labels).length));
  const say=text=>{if(!disposed&&ctx.isAlive())status.setText(text);};
  const stopMedia=element=>{for(const media of element.querySelectorAll('audio,video'))media.pause();};
  const clearDetails=()=>{stopMedia(board);for(const component of components)component.unload();components.clear();};
  ctx.registerBusyGuard(()=>saving||Boolean(input.value.trim())||Boolean(activeEdit?.busy?.()));
  ctx.registerCleanup(()=>{disposed=true;token++;restoreEditorSize?.();clearDetails();if(activeEdit)return closeEdit(activeEdit);});
  const unexpectedHeader=()=>{throw new Error('待办编辑器不能创建重复标题操作');};
  function showEditor(){
   if(disposed||saving||editing||!controller||ctx.isEditing())return;
   editing=true;stopMedia(board);list.hidden=true;editor.hidden=false;create.hidden=true;back.hidden=false;
   restoreEditorSize=fitTaskEditor(body,editor);controller.focus();
  }
  async function openTaskEditor(task,tasks,state){
   if(disposed||saving||editing||!controller||ctx.isEditing())return;
   const previousLines=tasks.filter(item=>sameTaskContent(item,task)).map(item=>item.line);
   const session={task,previousLines,element:body.createDiv({cls:'desk-task-editor'}),cleanups:[]};
   activeEdit=session;editing=true;stopMedia(board);list.hidden=true;create.hidden=true;back.hidden=false;back.disabled=true;
   restoreEditorSize=fitTaskEditor(body,session.element);
   try{
    const fields=taskEditFields(task);
    const occurrence=previousLines.indexOf(task.line);
    // 用待办内容定位本机草稿，插入无关行或切换任务状态后仍可以继续编辑。
    const key=new TextEncoder().encode(JSON.stringify([task.path,task.prefix,task.text,task.detail,occurrence]));
    const hash=await globalThis.crypto.subtle.digest('SHA-256',key);
    const owner=draftOwner+'-edit-'+Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
    if(disposed)return;
    session.controller=await capture.render(session.element,{...ctx,widget:{id:owner},config:taskConfig,
     composer:{...composer,editTask:{path:task.path,fields,update:(text,values)=>updateTaskContent(text,task,values,previousLines)},
      onSaved:()=>leaveEditor(session)},
     registerBusyGuard:guard=>{session.busy=guard;},registerCleanup:fn=>session.cleanups.push(fn),addHeaderAction:unexpectedHeader});
    if(disposed)return;
    const move=session.element.createEl('select',{cls:'desk-task-move',attr:{'aria-label':'移动到'}});
    move.createEl('option',{text:'移动到…',attr:{value:'',disabled:''}});
    for(const [value,name] of Object.entries(labels))if(value!==state)move.createEl('option',{text:name,attr:{value}});
    move.value='';move.onchange=()=>moveEditedTask(session,move);
    if(fields.links.length){
     const existing=session.element.createDiv({cls:'desk-task-existing desk-task-detail-content markdown-rendered'});
     existing.createDiv({cls:'ws-hint',text:'已有附件'});
     const content=existing.createDiv(),component=new Component();component.load();
     session.cleanups.push(()=>{stopMedia(content);component.unload();});
     try{await MarkdownRenderer.render(ctx.app,fields.links.join('\n\n'),content,task.path,component);}
     catch(error){if(!disposed)content.setText(fields.links.join('\n'));}
    }
    if(!disposed){remove.hidden=false;session.controller.focus();}
   }catch(error){if(!disposed){await leaveEditor(session);say('打开待办失败：'+error.message);}}
   finally{if(!disposed)back.disabled=false;}
  }
  function closeEdit(session){
   activeEdit=null;remove.hidden=true;session.deleteModal?.close();session.element.remove();
   return Promise.allSettled(session.cleanups.splice(0).map(cleanup=>Promise.resolve().then(cleanup)));
  }
  async function leaveEditor(session=null){
   if(disposed||!editing||session!==activeEdit)return;
   restoreEditorSize?.();restoreEditorSize=null;
   if(session)await closeEdit(session);
   if(disposed)return;
   editing=false;editor.hidden=true;list.hidden=false;create.hidden=false;back.hidden=true;await refresh();
  }
  async function returnBoard(){
   const session=activeEdit,current=session?session.controller:controller;
   if(disposed||saving||back.disabled||session?.deleteModal||!current)return;
   back.disabled=true;
   try{await current.suspend();await leaveEditor(session);}
   catch(error){(session?.element??editor).querySelector('.ws-capture-status')?.setText('返回失败：'+error.message);}
   finally{if(!disposed)back.disabled=false;}
  }
  function confirmDelete(){
   const session=activeEdit;
   if(disposed||saving||back.disabled||!session?.controller||session.deleteModal)return;
   const {task}=session,modal=ctx.createDeleteTaskModal(taskEditFields(task).title,task.path,()=>deleteTask(session));
   session.deleteModal=modal;modal.onClose=()=>{session.deleteModal=null;};modal.open();
  }
  async function deleteTask(session){
   if(disposed||activeEdit!==session||saving)throw new Error('待办编辑器暂不可用，请重试。');
   const {task,previousLines}=session,vault=ctx.app.vault;
   saving=true;back.disabled=true;remove.disabled=true;
   try{
    await session.controller.suspend({discardDraft:true,onSuspended:async()=>{
     const file=vault.getAbstractFileByPath(task.path);
     if(!file||Array.isArray(file.children))throw new Error('原待办笔记暂时不可用。');
     let result;
     try{
      await vault.process(file,current=>{
       if(vault.getAbstractFileByPath(task.path)!==file)throw new Error('原待办笔记位置已改变。');
       result=removeTaskContent(current,task,previousLines);return result;
      });
     }catch(error){
      if(result===undefined||await vault.read(file).catch(()=>null)!==result)throw error;
     }
    }});
    await leaveEditor(session);say('已删除待办。');
   }finally{saving=false;if(!disposed){back.disabled=false;remove.disabled=false;}}
  }
  async function writeTaskStatus(task,next){
   const vault=ctx.app.vault,file=vault.getAbstractFileByPath(task.path);
   if(!file||Array.isArray(file.children))throw new Error('来源笔记暂时不可用');
   await vault.process(file,text=>changeTaskStatus(text,task,next));
  }
  async function moveEditedTask(session,select){
   const next=select.value;select.value='';
   if(disposed||activeEdit!==session||saving||back.disabled||session.deleteModal||!Object.hasOwn(labels,next))return;
   saving=true;back.disabled=true;remove.disabled=true;select.disabled=true;
   try{
    await session.controller.suspend({onSuspended:()=>writeTaskStatus(session.task,next)});
    await leaveEditor(session);say('');
   }catch(error){session.element.querySelector('.ws-capture-status')?.setText('移动失败：'+error.message);}
   finally{saving=false;if(!disposed){back.disabled=false;remove.disabled=false;select.disabled=false;}}
  }
  const change=async(task,next)=>{
   if(saving)return;saving=true;
   try{await writeTaskStatus(task,next);say('');await refresh();}
   catch(error){say(error.message);}finally{saving=false;}
  };
  const refresh=async()=>{
   const generation=++token;
   try{
    const tasks=await readTaskSource(ctx.app.vault,ctx.config);
    if(disposed||!ctx.isAlive()||generation!==token)return;clearDetails();board.empty();
    for(const [state,label] of Object.entries(labels)){
     // 两状态视图合并未完成任务，仅在用户操作状态时回写原笔记。
     const column=board.createDiv({cls:'hp-kanban-column desk-task-column',attr:{'data-state':state}}),current=tasks.filter(task=>(!showDoing&&task.status==='doing'?'todo':task.status)===state);
     column.createDiv({cls:'desk-task-heading',text:`${label} ${current.length}`});
     if(!current.length)column.createDiv({cls:'desk-empty',text:'暂无任务'});
     column.ondragover=event=>{if(dragged&&!ctx.isEditing())event.preventDefault();};
     column.ondrop=event=>{if(!dragged||ctx.isEditing())return;event.preventDefault();void change(dragged,state);dragged=null;};
     for(const task of current){
      const row=column.createDiv({cls:'desk-task-row'});row.draggable=!ctx.isEditing();
      row.ondragstart=event=>{if(ctx.isEditing()||event.target?.closest?.('details')){event.preventDefault();return;}dragged=task;event.dataTransfer?.setData('text/plain','任务');};
      row.ondragend=()=>{dragged=null;};
      const title=row.createEl('button',{cls:'desk-note-link',text:task.text,attr:{type:'button',title:'编辑待办'}});title.onclick=()=>openTaskEditor(task,tasks,state);
      if(task.detail){
       const detail=row.createEl('details',{cls:'desk-task-details'});detail.createEl('summary',{text:'查看详情与附件'});
       const content=detail.createDiv({cls:'desk-task-detail-content markdown-rendered'});let rendered=false;
       detail.ontoggle=async()=>{
        if(!detail.open){stopMedia(content);return;}
        if(rendered||disposed||!row.isConnected)return;rendered=true;
        const component=new Component();components.add(component);component.load();
        try{await MarkdownRenderer.render(ctx.app,task.detail,content,task.path,component);if(disposed||generation!==token){stopMedia(content);component.unload();components.delete(component);}}
        catch(error){if(!disposed&&generation===token)content.setText('详情加载失败：'+error.message);component.unload();components.delete(component);rendered=false;}
       };
      }
     }
    }
   }catch(error){say('读取待办失败：'+error.message);}
  };
  form.onsubmit=async event=>{
   event.preventDefault();const submitted=input.value,text=submitted.trim();if(!text||saving||editing)return;saving=true;add.disabled=true;create.disabled=true;
   try{await appendQuickTask(ctx.app.vault,ctx.config,text);if(ctx.isAlive()&&input.value===submitted)input.value='';say('');await refresh();}
   catch(error){say('保存失败：'+error.message);}finally{saving=false;if(ctx.isAlive()){add.disabled=false;create.disabled=false;}}
  };
  ctx.registerDataRefresh(refresh);create.disabled=true;
  controller=await capture.render(editor,{...ctx,widget:{id:draftOwner},config:taskConfig,composer:{...composer,onSaved:()=>leaveEditor()},addHeaderAction:unexpectedHeader});
  if(!disposed){create.disabled=false;await refresh();}
 }
};
