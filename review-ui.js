'use strict';
(function () {
  const work = document.getElementById('work');
  const account = document.getElementById('account');
  const view = document.body.dataset.view;
  const retiredTopics=new Set(['characters','creatures','combat','craft','world','sea','plants','survival','events','ruins']);
  const dedicated=new Map([['updates','近期更新'],['solo','单机版'],['code','代码']]);
  let flow=new URLSearchParams(location.search).get('flow')||'main';
  let flows=null,group=null;
  const skippedMode = new URLSearchParams(location.search).get('queue') === 'skipped';
  const requested = new URLSearchParams(location.search).get('block');
  let targetId = /^block-[0-9a-f]{24}$/.test(requested || '') ? requested : null;
  const title = view === 'todo' ? '管理员待办' : '审阅';
  let queue = null;
  let decisions = Object.create(null);
  let stagedSkipped = null;
  let editingNote = false;
  let editingItem = null;
  const box = window.reviewOutbox;
  // A dashboard may finish choices pending on arrival, without taking new work from another tab.
  let todoPending = new Set();
  const syncPanel= document.createElement('aside');
  syncPanel.className='sync-panel';syncPanel.hidden=true;syncPanel.setAttribute('aria-live','polite');
  if (box) work.before(syncPanel);
  let authenticated=false, pumping=false, inFlight=null, receiptClock=0, renderSerial=0;
  let localJobs=[], localByBlock=new Map();
  let trail=[],cursor=-1,historyReady=false;
  let conflictReview=null;
  let recentSync=false;
  let busy = false;
  let generation = 0;
  let current = null;
  let notice = '';

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== null && text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(label, onClick, style = 'action') {
    const node = element('button', label, style);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }

  function link(label, url, style = '') {
    const node = element('a', label, style);
    node.href = url;
    if (node.origin !== location.origin) {
      node.target = '_blank';
      node.rel = 'noopener noreferrer';
    }
    return node;
  }

  function safeUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
    } catch {
      return '';
    }
  }

  function status(text, error = false) {
    const p = element('p', text, error ? 'status error' : 'status');
    p.setAttribute('role', error ? 'alert' : 'status');
    return p;
  }

  function clearWork() {
    work.replaceChildren();
    work.removeAttribute('aria-busy');
  }

  function reasonText(error) {
    return typeof error?.message === 'string' && error.message.trim() ? error.message : '连接暂时中断，请重试。';
  }

  function activeDecision(block, jobs=localByBlock) {
    const pending=jobs.get(block.id);
    const entry = pending?.version===block.version ? pending : decisions[block.id];
    if (window.ReviewLedger.selectedFor(block,entry)) return entry;
    return window.ReviewLedger.priorDeferral(block,entry,decisions);
  }

  function refreshJobs() {
    localJobs=window.reviewOutbox.jobs();
    localByBlock=new Map(localJobs.map(j=>[j.blockId,j]));
  }

  function recordVisit(id) {
    if (cursor>=0 && trail[cursor]===id) return;
    trail.splice(cursor+1);
    trail.push(id);
    cursor=trail.length-1;
  }

  // Change the visible queue only. Choices still belong to the original block and review.
  function addCategories(index) {
    const byBlock=new Map();
    for(const {id,title,blocks,codeItems} of index.categories||[]) {
      if(retiredTopics.has(id)) continue;
      if(!dedicated.has(id) || flows.groups.has(id)) throw Error('审阅流编号无效。');
      const members=blocks.map(key=>flows.byId.get(key)).filter(Boolean);
      for(const block of members) byBlock.set(block.id,id);
      if(members.length) flows.groups.set(id,{id,title,category:true,blocks:members,ids:new Set(blocks),
        codeItems:id==='code' ? new Set(codeItems) : null});
    }
    if(dedicated.has(flow) && !flows.groups.has(flow)) {
      flows.groups.set(flow,{id:flow,title:dedicated.get(flow),category:true,blocks:[],ids:new Set()});
    }
    // A technical block keeps its original feedback and decision identity, even in a recheck.
    for(const entry of flows.groups.values()) {
      if(entry.category) continue;
      entry.blocks=entry.blocks.filter(b=>entry.id==='main' ? !byBlock.has(b.id) : byBlock.get(b.id)!=='code');
    }
    return byBlock;
  }

  function resolveFlow(byBlock) {
    if(byBlock.get(targetId)==='code') return 'code';
    const dest=retiredTopics.has(flow)?'main':flow;
    const block=flows.byId.get(targetId);
    if(!block || flows.groups.get(dest)?.ids?.has(targetId)) return dest;
    if(dest==='main' || dedicated.has(dest)) return byBlock.get(targetId)||block.flow||'main';
    return block.reviewFor ? block.flow : dest;
  }

  function showCategoryPicker() {
    const crumb=document.querySelector('.crumb');
    const categories=[...flows.groups.values()].filter(g=>g.category);
    crumb.textContent=group.title;
    if(!categories.length) return;
    const picker=element('select',null,'category-picker');
    picker.setAttribute('aria-label','切换审阅流');
    if(!group.category && flow!=='main') picker.add(new Option(group.title,flow));
    picker.add(new Option('主审阅流','main'));
    for(const topic of categories) picker.add(new Option(topic.title,topic.id));
    picker.value=flow;
    picker.addEventListener('change',()=>{
      location.assign(picker.value==='main'?'./':'./?flow='+encodeURIComponent(picker.value));
    });
    crumb.replaceChildren(picker);
  }

  function flowUrl(skipped=false) {
    const q=new URLSearchParams();
    if(flow!=='main') q.set('flow',flow);
    if(skipped) q.set('queue','skipped');
    return q.size?'./?'+q:'./';
  }

  function follow(id) {
    targetId=id;
    const url=new URL(location.href);
    if(flow!=='main') url.searchParams.set('flow',flow);
    else url.searchParams.delete('flow');
    if(id) url.searchParams.set('block',id);
    else url.searchParams.delete('block');
    history.replaceState(null,'',url);
  }

  function walk(step) {
    const pos=cursor+step;
    if(pos<0 || pos>=trail.length) return;
    cursor=pos;
    editingNote=false;
    conflictReview=null;
    follow(trail[pos]);
    showReview(true);
  }

  function navButtons() {
    const bar=element('div',null,'review-trail');
    if(cursor>0) bar.append(button('上一块',()=>walk(-1),'textbtn'));
    if(cursor<trail.length-1) bar.append(button('下一块',()=>walk(1),'textbtn'));
    return bar;
  }

  function visibleJobs() {
    if(view==='todo') return localJobs;
    if(group?.category) return localJobs.filter(j=>group.ids.has(j.blockId));
    const code=flows?.groups.get('code');
    return localJobs.filter(j=>!code?.ids.has(j.blockId) &&
      (flows?.byId.get(j.blockId)?.flow || (!flows?.byId.has(j.blockId) && j.flow) || 'main')===flow);
  }

  function showSync() {
    const jobs=visibleJobs();
    const end=work.querySelector('[data-flow-end]');
    if(end && queue) end.textContent=flowEndTitle(jobs);
    syncPanel.hidden=!authenticated || !box || (!jobs.length && !recentSync);
    if(syncPanel.hidden) return;
    syncPanel.replaceChildren();
    const bad=jobs.find(j=>j.state==='conflict');
    const failed=jobs.find(j=>j.state==='error');
    const label = bad ? '有选择需要核对' : failed ? '待重试 · '+(failed.message || '选择已保存在本机') :
      jobs.length ? (end ? '已保存在本机，可以直接返回待办。' : jobs.length+' 项待同步') : '已同步';
    syncPanel.append(element('span',label,bad||failed?'error':'meta'));
    if(failed) syncPanel.append(button('重试',retryPending,'textbtn'));
    if(bad && view==='todo') {
      syncPanel.append(link('查看冲突','../review/?block='+encodeURIComponent(bad.blockId)));
      return;
    }
    if(bad) syncPanel.append(button('查看冲突',async()=>{
      conflictReview=bad.blockId;
      editingNote=false;
      follow(bad.blockId);
      await start();
    },'textbtn'));
  }

  let pendingRemoteRead=false;
  let readingRemote=false;
  async function reconcileOtherTab() {
    pendingRemoteRead=true;
    if(readingRemote) return;
    readingRemote=true;
    try {
      while(authenticated && pendingRemoteRead) {
        pendingRemoteRead=false;
        const clock=receiptClock;
        const fresh=await window.reviewStore.loadDecisions();
        if(!authenticated) return;
        if(clock!==receiptClock) { pendingRemoteRead=true; continue; }
        decisions=fresh;
        // A tab that still shows a decision acknowledged by its sibling resumes
        // the first unselected item. Open feedback and historical views stay put.
        if(view==='todo' && queue) {refreshJobs();showTodoFlows();showSync();}
        else if(queue && !targetId && !editingNote && !editingItem && ((!current && firstAvailable()) ||
            (current && activeDecision(current) && !skippedMode))) await showReview();
        else showSync();
      }
    } catch { /* The next refresh also reads the authoritative GitHub record. */ }
    finally { readingRemote=false; }
  }

  function changed(remoteRemoval=false) {
    if(!authenticated || !box) return;
    refreshJobs();
    showSync();
    if(view==='todo' && !remoteRemoval) showTodoFlows();
    if(remoteRemoval) reconcileOtherTab();
    if(view==='review' && !pumping && navigator.onLine && box.next(localJobs)) queueMicrotask(pump);
  }

  function retryPending() {
    if(view==='todo') todoPending=new Set(box.jobs().map(j=>j.nonce));
    box.retry();
    pump();
  }

  async function pump() {
    if(!authenticated || !box || pumping || !navigator.onLine) return;
    pumping=true;
    try {
      async function drain() {
        while(authenticated && navigator.onLine) {
          const records=box.jobs();
          const job=box.next(view==='todo' ? records.filter(j=>todoPending.has(j.nonce)) : records);
          if(!job) break;
          inFlight=job;
          try {
            const receipt=await window.reviewStore.decide(job);
            if(receipt.nonce!==job.nonce || receipt.version!==job.version) throw new Error('保存结果待核对。');
            decisions[job.blockId]=receipt;
            receiptClock++;
            if(view==='todo' || queue?.blocks.some(b=>b.id===job.blockId)) recentSync=true;
            box.acknowledge(job);
          } catch(error) {
            const conflict=Number(error.status)===409 || Number(error.status)===412;
            box.mark(job,conflict?'conflict':'error',reasonText(error));
            if(!conflict) break;
          } finally { inFlight=null; }
        }
      }
      if(navigator.locks) await navigator.locks.request('dst-wiki-review:send',drain);
      else await drain();
    } finally {
      pumping=false;
      if(authenticated) { refreshJobs(); showSync(); if(view==='todo') showTodoFlows(); }
    }
  }
  if(box) {
    box.changed(changed);
    window.addEventListener('online',()=>{
      if(authenticated && (view==='review' || box.jobs().some(j=>todoPending.has(j.nonce)))) retryPending();
    });
  }

  function countState() {
    let total = 0, deferred = 0;
    for (const block of queue.blocks) {
      const entry = activeDecision(block);
      if (entry) total++;
      if (entry?.choice === 'skip') deferred++;
    }
    return {total, deferred};
  }

  function nextUndecided(previousId='') {
    const candidates=queue.blocks.filter(b=>b.id!==previousId && !activeDecision(b));
    const topic=flows.byId.get(previousId)?.related;
    const companion=topic && candidates.find(b=>b.related===topic);
    if(companion) return companion;
    return candidates.find(b=>decisions[b.id]?.choice!=='reject') || candidates[0];
  }

  function firstAvailable(previousId, restore) {
    if (targetId) return queue.blocks.find(b=>b.id===targetId);
    if (!skippedMode) return restore && !activeDecision(restore) ? restore : nextUndecided(previousId);
    if (!stagedSkipped) stagedSkipped = queue.blocks.filter(b => activeDecision(b)?.choice === 'skip').map(b => b.id);
    if (restore && stagedSkipped.includes(restore.id) && activeDecision(restore)?.choice==='skip') return restore;
    const byId = new Map(queue.blocks.map(b => [b.id, b]));
    for (const id of stagedSkipped) {
      const block = byId.get(id);
      if (block && activeDecision(block)?.choice === 'skip') return block;
    }
    return null;
  }

  function displayLogin() {
    authenticated=false;syncPanel.hidden=true;
    editingItem=null;
    clearWork();
    account.replaceChildren();
    document.querySelector('.crumb').textContent=title;
    work.append(element('h1', title), element('p', '登录后可查看私人审阅记录。', 'muted'));
    const msg = status('');
    const b = button('登录', async () => {
      if (busy) return;
      busy = true;
      b.disabled = true;
      msg.textContent = '正在登录…';
      try {
        await window.reviewStore.signIn();
        await start();
      } catch (e) {
        msg.textContent = reasonText(e);
        msg.classList.add('error');
      } finally {
        busy = false;
        b.disabled = false;
      }
    }, 'action primary');
    work.append(b, msg);
  }

  function showAccount() {
    account.replaceChildren(button('退出', async () => {
      if (busy) return;
      busy = true;
      try {
        await window.reviewStore.signOut();
        generation++;
        decisions = Object.create(null);
        queue = current = stagedSkipped = null;
        trail=[];cursor=-1;historyReady=false;editingNote=false;conflictReview=null;recentSync=false;
        notice = '';
        displayLogin();
      } catch (e) {
        work.prepend(status(reasonText(e), true));
      } finally {
        busy = false;
      }
    }, 'textbtn'));
    const passwords = window.reviewStore.passwordManagerButton?.();
    if (passwords) account.prepend(passwords);
  }

  function offerRetry(e) {
    clearWork();
    work.append(element('h1', title), status(reasonText(e), true), button('重新读取', start));
  }

  async function start(resume = false) {
    const version = ++generation;
    const visible = resume === true ? current : null;
    const serial = renderSerial;
    const prior = visible && activeDecision(visible);
    work.setAttribute('aria-busy', 'true');
    try {
      const store = window.reviewStore;
      if (!store) throw new Error('暂时无法连接审阅服务。');
      const session = await store.session();
      if (version !== generation) return;
      if (!session || session.authenticated === false) {
        queue = null;
        displayLogin();
        return;
      }
      authenticated=true;
      showAccount();
      const clock=receiptClock;
      const readContent = view === 'todo' && typeof store.loadTodos === 'function' ? store.loadTodos() : store.loadQueue();
      const [data,saved,todoIndex]=await Promise.all([readContent,store.loadDecisions(),view==='todo'?store.loadQueue():null]);
      if (version !== generation) return;
      if (visible && (serial !== renderSerial || editingNote || editingItem)) {
        work.removeAttribute('aria-busy');
        return;
      }
      if (!data || (view === 'review' && !Array.isArray(data.blocks))) throw new Error('审阅清单暂时无法读取。');
      const index=view==='review'?data:todoIndex;
      flows=window.ReviewLedger.reviewFlows(index);
      const byBlock=addCategories(index);
      if(view==='review') {
        const originalId=targetId;
        if(targetId && !flows.byId.has(targetId)) targetId=data.blockAliases?.[targetId] || targetId;
        const dest=resolveFlow(byBlock);
        if(dest!==flow || targetId!==originalId) {
          flow=dest;
          follow(targetId);
        }
        group=flows.groups.get(flow)||{id:flow,title:'临时审阅',blocks:[],stale:0};
        queue={...data,blocks:group.blocks};
        showCategoryPicker();
        document.title=group.title+' · 饥荒维基审阅';
      } else queue=data;
      if(clock===receiptClock) decisions=saved || Object.create(null);
      else for (const [id,row] of Object.entries(saved||{})) {
        if(!decisions[id] || decisions[id].commentId<=row.commentId) decisions[id]=row;
      }
      if (view === 'todo') {
        refreshJobs();
        showTodo();
        showSync();
        if(localJobs.length) retryPending();
      }
      else {
        refreshJobs();
        const valid=new Map(queue.blocks.map(b=>[b.id,b]));
        if(!historyReady) {
          const cloud=Object.entries(decisions).sort((a,b)=>a[1].commentId-b[1].commentId)
            .filter(([id,r])=>valid.has(id) && window.ReviewLedger.selectedFor(valid.get(id),r)).map(([id])=>id);
          trail=[...new Set([...cloud,...localJobs.filter(j=>valid.has(j.blockId) && window.ReviewLedger.selectedFor(valid.get(j.blockId),j)).map(j=>j.blockId)])];
          cursor=trail.length-1;historyReady=true;
          box.retry();
        }
        showSync();
        // A visible block is still being read. Only a choice advances the trail.
        const back=performance.getEntriesByType('navigation')[0]?.type==='back_forward';
        const pinned=valid.get(current?.id || (back && history.state?.reviewBlock));
        const decision=pinned && activeDecision(pinned);
        if (visible && pinned?.version===visible.version &&
            prior?.nonce===decision?.nonce && prior?.state===decision?.state &&
            pinned.reviewFor?.previousNonce===visible.reviewFor?.previousNonce) {
          work.removeAttribute('aria-busy');
          return;
        }
        const previous=valid.get(trail[cursor]);
        await showReview(false,previous && activeDecision(previous) ? previous.id : undefined,pinned);
        pump();
      }
    } catch (e) {
      if (version !== generation) return;
      if (visible && authenticated && e.status!==401) {
        if (serial!==renderSerial) return;
        work.removeAttribute('aria-busy');
        syncPanel.hidden=false;
        syncPanel.replaceChildren(element('span','未能刷新，仍显示上次读取的内容。','error'),
          button('重新读取',()=>start(true),'textbtn'));
      } else offerRetry(e);
    }
  }

  // Exported character-level segments are authoritative. When absent, use the
  // longest common substrings to retain context even across multiple edits.
  function calculatedSegments(before, after) {
    const left = Array.from(before), right = Array.from(after);
    const a = [], b = [];
    function emit(list, chars, changed) {
      if (!chars.length) return;
      const text = chars.join('');
      if (list.length && list[list.length-1].changed === changed) list[list.length-1].text += text;
      else list.push({text, changed});
    }
    function region(i, end, j, stop, depth) {
      let from = i;
      while (i < end && j < stop && left[i] === right[j]) { i++; j++; }
      emit(a, left.slice(from, i), false);
      emit(b, left.slice(from, i), false);
      let tail = 0;
      while (i < end-tail && j < stop-tail && left[end-tail-1] === right[stop-tail-1]) tail++;
      const e = end-tail, f = stop-tail;
      let best=0, ai=0, bj=0;
      if (i < e && j < f && depth < 18 && (e-i)*(f-j) <= 1500000) {
        const lengths = new Uint32Array(f-j+1);
        for (let x=i; x<e; ++x) {
          for (let z=f-j; z>0; --z) {
            lengths[z] = left[x] === right[j+z-1] ? lengths[z-1]+1 : 0;
            if (lengths[z] > best) { best=lengths[z]; ai=x-best+1; bj=j+z-best; }
          }
        }
      }
      if (best) {
        region(i,ai,j,bj,depth+1);
        emit(a,left.slice(ai,ai+best),false);emit(b,right.slice(bj,bj+best),false);
        region(ai+best,e,bj+best,f,depth+1);
      } else {
        emit(a,left.slice(i,e),true);emit(b,right.slice(j,f),true);
      }
      emit(a,left.slice(e,end),false);emit(b,right.slice(f,stop),false);
    }
    region(0,left.length,0,right.length,0);
    return [a,b];
  }

  function segments(item) {
    const before = item.before ?? '', after = item.after ?? '';
    const pair = [item.beforeSegments, item.afterSegments];
    if (pair.every((s,i) => Array.isArray(s) && s.every(v => typeof v.text === 'string') && s.map(v=>v.text).join('') === [before,after][i])) return pair;
    return calculatedSegments(before, after);
  }

  function diffSide(label, segs, added) {
    const wrap = element('div');
    wrap.append(element('div', label, 'label'));
    const body = element('div', null, 'diff');
    if (!segs.length) {
      body.textContent = '（空）';
      body.classList.add('empty');
    }
    for (const part of segs) {
      if (part.changed) body.append(element(added ? 'ins' : 'del', part.text));
      else body.append(document.createTextNode(part.text));
    }
    wrap.append(body);
    return wrap;
  }

  function sourceExcerpt(block,source) {
    const section = element('details',null,'source-code');
    section.append(element('summary',source.label));
    let busy = false;
    let loaded = false;
    const result = element('div');
    async function read() {
      if (!section.open || busy || loaded) return;
      busy = true;
      result.replaceChildren(status('正在读取源码…'));
      try {
        const code = await window.reviewStore.loadSourceText(block,source);
        result.replaceChildren(element('pre',code));
        loaded = true;
      } catch (error) {
        result.replaceChildren(status(reasonText(error),true),button('重试',read,'textbtn'));
      } finally { busy=false; }
    }
    section.addEventListener('toggle',read);
    section.append(result);
    return section;
  }

  function addSources(details,block,item) {
    const result = element('div',null,'sources');
    const open = button('查看来源',async()=>{
      open.disabled=true;
      result.replaceChildren(status('正在读取来源…'));
      try {
        const data=await window.reviewStore.loadSources(block,item);
        result.replaceChildren();
        for (const ref of data.links) result.append(link(ref.label,ref.url,'source-link'));
        let shown=0;
        const more=button('更多源码',draw,'textbtn');
        function draw() {
          const end=Math.min(shown+8,data.sources.length);
          for(;shown<end;shown++) result.insertBefore(sourceExcerpt(block,data.sources[shown]),more);
          more.hidden=shown>=data.sources.length;
        }
        result.append(more);
        draw();
        open.remove();
      } catch (error) {
        result.replaceChildren(status(reasonText(error),true));
        open.disabled=false;
        open.textContent='重试读取来源';
      }
    },'textbtn');
    details.append(open,result);
  }

  function itemEditor(block, selection, locked, onApprove) {
    const submitted=selection?.version===block.version ? selection.edits || [] : [];
    const draft=locked ? null : box.getEdits(block);
    const changes=new Map((draft ?? submitted).map(e=>[e.id,e.after]));
    const edits=()=>block.items.filter(item=>changes.has(item.id)).map(({id})=>({id,after:changes.get(id)}));
    const isDraft=next=>JSON.stringify(next)!==JSON.stringify(submitted);
    const hint=status('');
    const approve=button('同意',onApprove,'action primary');
    function refresh() {
      approve.textContent=changes.size ? '同意修改' : '同意';
      hint.textContent=!isDraft(edits()) ? '' : changes.size ?
        '本机草稿已修改 '+changes.size+' 条，点「同意修改」提交整块。' : '已恢复原建议，点「同意」提交整块。';
    }
    function update(item,after) {
      if(after===item.before) return '修改后与原文相同，请调整文字或取消编辑。';
      const previous=changes.get(item.id);
      if(after===item.after) changes.delete(item.id);
      else changes.set(item.id,after);
      const next=edits();
      const invalid=next.length && !window.ReviewLedger.validEdits(next);
      try {
        if(invalid) throw Error();
        box.setEdits(block,isDraft(next) ? next : null);
      } catch {
        if(previous===undefined) changes.delete(item.id);
        else changes.set(item.id,previous);
        return invalid ? '请检查改文内容及长度，整块修改过长时请缩短。' : '本机无法保存修改，请保留本页后重试。';
      }
      refresh();
      return '';
    }
    refresh();
    return {changes,edits,locked,update,hint,approve};
  }

  function setEditingItem(field) {
    editingItem=field;
    for(const b of work.querySelectorAll('.item-action,.actions.sticky button,.withdraw,.review-trail button,.feedback button')) {
      b.disabled=Boolean(field);
    }
  }

  function showItem(item, block, editor) {
    const article = element('article', null, 'diff-item');
    const heading = element('h3', item.title || block.title);
    if (item.number != null) heading.append(element('span', '#' + item.number, 'diff-number'));
    const head=element('div',null,'item-head');
    head.append(heading);
    if (Number.isSafeInteger(item.base_revision) && item.base_revision>0) {
      const url='https://dontstarve.huijiwiki.com/index.php?oldid='+item.base_revision;
      const original=link('查看原始页面',url,'original-page');
      original.title='在新标签页查看修订 '+item.base_revision;
      head.append(original);
    }
    const pair = element('div', null, 'pair');
    function draw() {
      const changed=editor.changes.has(item.id);
      const after=changed ? editor.changes.get(item.id) : item.after;
      const [left,right]=changed ? calculatedSegments(item.before,after) : segments(item);
      const suggestion=diffSide(changed?'修改后':'建议改为',right,true);
      pair.replaceChildren(diffSide('原文',left,false),suggestion);
      if (editor.locked) return;
      const tools=suggestion.firstElementChild;
      tools.classList.add('item-tools');
      const edit=button('编辑',open,'textbtn item-action');
      const error=status('',true);
      tools.append(edit);
      if (changed) tools.append(button('恢复原建议',()=>commit(item.after),'textbtn item-action'));
      suggestion.append(error);
      function finish() {
        setEditingItem(null);
        draw();
        pair.querySelector('.item-action').focus({preventScroll:true});
      }
      function commit(value) {
        error.textContent=editor.update(item,value);
        if (!error.textContent) finish();
      }
      function open() {
        if(editingItem) {editingItem.focus();return;}
        const field=element('textarea');
        field.setAttribute('aria-label','编辑建议改文 '+(item.number ?? item.title));
        field.value=after;
        field.rows=Math.min(16,Math.max(3,Math.ceil(suggestion.querySelector('.diff').offsetHeight/26)+1));
        field.spellcheck=false;
        const actions=element('div',null,'actions');
        actions.append(button('保存修改',()=>commit(field.value),'action primary'),button('取消',finish));
        suggestion.replaceChildren(element('div','编辑建议改文','label'),field,actions,
          element('p','保存到本机，整块同意后才会提交。','meta'),error);
        setEditingItem(field);
        field.addEventListener('keydown',event=>{
          if(event.isComposing) return;
          if(event.key==='Escape') finish();
          if(event.key==='Enter' && (event.ctrlKey||event.metaKey)) commit(field.value);
        });
        field.focus();
      }
    }
    draw();
    article.append(head, pair);
    const details = element('details', null, 'note');
    details.append(element('summary','说明'));
    if (item.reason) details.append(element('p',item.reason));
    addSources(details,block,item);
    article.append(details);
    return article;
  }

  function focusTitle() {
    const heading = work.querySelector('h1');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({preventScroll: true});
    window.scrollTo(0,0);
  }

  function flowEndTitle(jobs) {
    if(group.category) return group.title+(jobs.some(j=>group.ids.has(j.blockId))?'已选完':'已审完');
    if(group.stale) return group.stale+' 块需要更新复审版本';
    const complete=!queue.blocks.length || window.ReviewLedger.flowComplete(queue.blocks,decisions,flow,jobs);
    return group.title+(complete?'临时审阅已结束':'已选完');
  }

  async function showReview(move = false, previousId, restore = null) {
    const serial=++renderSerial;
    editingItem=null;
    clearWork();
    const {total,deferred} = countState();
    let block = firstAvailable(previousId,restore);
    current = block || null;
    if (!targetId) history.replaceState(block ? {reviewBlock:block.id} : null,'');
    recordVisit(block?.id || targetId || null);
    if (block && !Array.isArray(block.items)) {
      const stamp = generation;
      work.append(element('h1', block.title), status('正在读取这一块…'));
      work.setAttribute('aria-busy','true');
      try {
        const data = await window.reviewStore.loadBlock(block);
        if (stamp !== generation || serial!==renderSerial) return;
        if (!data || data.id !== block.id || data.version !== block.version || !Array.isArray(data.items)) throw new Error('这块审阅内容已有更新，请重新读取。');
        block = {...block,...data,flow:block.flow,reviewFor:block.reviewFor};
        current = block;
        clearWork();
      } catch (e) {
        if (stamp === generation && serial===renderSerial) offerRetry(e);
        return;
      }
    }
    if (!block) {
      const end=element('h1',targetId?'这块已移出待审清单':skippedMode?'已看完本轮跳过项':
        flow!=='main'?flowEndTitle(visibleJobs()):'当前审阅已完成');
      if(flow!=='main' && !targetId && !skippedMode) end.dataset.flowEnd='';
      work.append(end);
      work.append(navButtons());
      if(conflictReview===targetId && targetId) addConflict(null);
      if (notice) work.append(status(notice));
      const links = element('div',null,'topic-links');
      if (!skippedMode && deferred) links.append(link('再看跳过的 '+deferred+' 块',flowUrl(true),'button'));
      if (skippedMode || targetId) links.append(link('继续审阅',flowUrl(),'button'));
      if(flow!=='main') {
        links.append(link('返回管理员待办','../todo/','button primary'),link('继续主审阅','./'));
      } else links.append(link('返回导航','../'));
      work.append(links);
      showSync();
    } else {
      const bar = element('div',null,'navline');
      bar.append(element('span', skippedMode ? '稍后再审' : '已选择 '+total+' / '+queue.blocks.length+' 块', 'meta'));
      if (targetId) bar.append(link('返回未选项',flowUrl(),'meta'));
      else if (skippedMode) bar.append(link('返回待审',flowUrl(),'meta'));
      else if (deferred) bar.append(link('跳过的 '+deferred+' 块',flowUrl(true),'meta'));
      if(flow!=='main') bar.append(link('返回管理员待办','../todo/','meta'));
      const meter = element('progress');
      meter.max = Math.max(queue.blocks.length,1);
      meter.value = total;
      meter.setAttribute('aria-label','已选择的审阅块');
      const heading = element('h1', block.title);
      work.append(bar,navButtons(),meter,heading);
      if(block.reviewFor && (typeof block.reviewFor.feedback==='string' || block.reviewFor.previousNonce)) {
        const note=element('aside',null,'review-note');
        note.append(element('strong','上次反对'),element('p',block.reviewFor.feedback?.trim() || '未留批注'));
        work.append(note);
      }
      if(Array.isArray(block.joinStatements)) {
        for(const text of block.joinStatements) if(typeof text==='string' && text.trim())
          work.append(element('p',text,'review-note'));
      }
      if (notice) work.append(status(notice));
      const existing=activeDecision(block);
      const saved=decisions[block.id];
      const correcting=conflictReview===block.id;
      const choiceLabel={approve:existing?.edits?'同意修改':'同意',amend:'同意修改',skip:'跳过',reject:'反对'};
      if (targetId && existing && !correcting) work.append(element('p','已选'+choiceLabel[existing.choice],'meta'));
      if (correcting) addConflict(block);
      const legacy=block.legacyNotes||[];
      for (const note of legacy) if(typeof note?.text==='string' && note.text.trim()) {
        const ref = note.number == null ? '' : ' #'+note.number;
        work.append(element('p','原审阅批注'+ref+'　'+note.text,'review-note'));
      }
      const pending=localByBlock.get(block.id);
      const seenNonce=(pending?.nonce ?? saved?.nonce) ?? null;
      const seenCloudNonce=saved?.nonce ?? null;
      const remembered=box.getDraft(block.id,block.version) ??
        (pending?.version===block.version && pending.choice==='reject' ? pending.suggestion : null) ??
        (saved?.version===block.version ? saved.lastRejection ?? (saved.choice==='reject'?saved.suggestion:'') : '');
      if (targetId && saved?.version===block.version && saved.choice==='reject' && saved.suggestion &&
          (!block.reviewFor || saved.nonce!==block.reviewFor.previousNonce)) {
        work.append(element('p','反对批注　'+saved.suggestion,'review-note'));
      } else if(targetId && existing?.choice==='reject' && remembered) {
        work.append(element('p','反对批注　'+remembered,'review-note'));
      }
      const locked=saved && (saved.state==='claimed' || (saved.version===block.version &&
          ['published','already_published','already_public','partial'].includes(saved.state)));
      const editor=itemEditor(block,locked ? saved : pending ?? saved,locked,()=>save('approve',''));
      // Show code first, including whitespace-only template changes. Keep the full decision intact.
      const spaceEdits = [], prose = [];
      for (const item of block.items) {
        if (group.codeItems?.has(item.id)) work.append(showItem(item,block,editor));
        else if (item.before.replace(/ /g,'') === item.after.replace(/ /g,'')) spaceEdits.push(item);
        else prose.push(item);
      }
      for (const item of prose) work.append(showItem(item,block,editor));
      if (spaceEdits.length === block.items.length) {
        for (const item of spaceEdits) work.append(showItem(item,block,editor));
      } else if (spaceEdits.length) {
        const spacingSummary = element('details',null,'note');
        spacingSummary.append(element('summary','同意本块将同时修正 '+spaceEdits.length+' 处排版差异，展开查看'));
        let built = false;
        spacingSummary.addEventListener('toggle',() => {
          if (!spacingSummary.open || built) return;
          built = true;
          for (const item of spaceEdits) spacingSummary.append(showItem(item,block,editor));
        });
        if(spaceEdits.some(item=>editor.changes.has(item.id))) spacingSummary.open=true;
        work.append(spacingSummary);
      }
      const forward=cursor+1<trail.length ? queue.blocks.find(b=>b.id===trail[cursor+1]) : null;
      const next=forward || (skippedMode ? queue.blocks.find(b=>b.id!==block.id && activeDecision(b)?.choice==='skip') :
        nextUndecided(block.id));
      if(next) window.reviewStore.loadBlock(next).catch(()=>{});
      if (locked) {
        work.append(link('继续审阅',flowUrl(),'button'));
        if(move) focusTitle();
        return;
      }
      const feedback = element('form',null,'feedback');
      feedback.hidden = true;
      const label = element('label','修改建议（可选）');
      label.htmlFor = 'suggestion';
      const input = element('textarea');
      input.id = 'suggestion';
      input.maxLength = 2000;
      input.value=remembered;
      const feedActions = element('div',null,'actions');
      const rejectConfirm = button('确认反对', () => save('reject',input.value), 'action reject');
      const cancel = button('取消',() => { feedback.hidden=true; actions.hidden=false; editingNote=false; reject.focus(); });
      feedActions.append(rejectConfirm,cancel);
      feedback.append(label,input,feedActions);
      feedback.addEventListener('submit',e=>e.preventDefault());
      input.addEventListener('input',()=>{
        try { box.setDraft(block.id,block.version,input.value); }
        catch(e) { result.textContent='批注尚未保存在本机，请保留本页。'; }
      });
      const actions = element('div',null,'actions sticky');
      const skip = button('跳过',()=>save('skip',''));
      const reject = button('反对',()=>{
        editingNote=true;
        actions.hidden=true;feedback.hidden=false;input.focus();
      },'action reject');
      actions.append(editor.approve,skip,reject);
      const result = status('');
      work.append(editor.hint,feedback,result,actions);
      if(existing && !correcting) work.append(button('撤回选择',()=>save('withdraw',''),'textbtn withdraw'));
      if(editingNote) {feedback.hidden=false;actions.hidden=true;}
      function save(choice,suggestion) {
        if(busy || editingItem || !current || current.id!==block.id || serial!==renderSerial) return;
        const related=box.jobs().filter(j=>j.blockId===block.id);
        const conflicted=related.some(j=>j.state==='conflict');
        if(conflicted && !correcting) {
          result.textContent='请先查看同步冲突，再确认选择。';
          return;
        }
        const previous=conflicted ? seenCloudNonce : seenNonce;
        try {
          const edits=choice==='approve' && editor.changes.size ? editor.edits() : undefined;
          box.enqueue(block,edits?'amend':choice,suggestion.trim(),previous,conflicted?related.map(j=>j.nonce):[],edits);
        } catch(error) {
          result.textContent='本机未能保存这个选择，请保留本页后重试。';
          return;
        }
        editingNote=false;conflictReview=null;
        if(skippedMode && stagedSkipped) stagedSkipped=stagedSkipped.filter(id=>id!==block.id);
        if(choice==='withdraw') follow(block.id);
        else if(cursor<trail.length-1) {cursor++; follow(trail[cursor]);}
        else follow(null);
        notice='';
        showReview(true,choice==='withdraw' ? undefined : block.id);
        pump();
      }
    }
    if (move) focusTitle();
  }

  function addConflict(block) {
    const related=localJobs.filter(j=>j.blockId===conflictReview);
    if(!related.length) return;
    const last=related.at(-1);
    const remote=decisions[conflictReview];
    const labels={approve:'同意',amend:'同意修改',skip:'跳过',reject:'反对',withdraw:'撤回'};
    const p=element('div',null,'conflict-note');
    p.append(element('p', '本机待发：'+labels[last.choice]+(last.suggestion?'　'+last.suggestion:'')));
    for(const edit of last.edits||[]) p.append(element('p',edit.id+'　'+edit.after));
    if(remote) p.append(element('p','云端选择：'+labels[remote.choice]+(remote.suggestion?'　'+remote.suggestion:'')));
    for(const edit of remote?.edits||[]) p.append(element('p',edit.id+'　'+edit.after));
    if(block && block.version!==last.version) p.append(element('p','本页已换版，请核对当前改文。'));
    p.append(button('撤回本机待发选择',async()=>{
      for(const j of related) if(j.choice==='reject' && j.suggestion) box.setDraft(j.blockId,j.version,j.suggestion);
      box.discard(related);conflictReview=null;follow(null);await start();
    },'textbtn'));
    work.append(p);
  }

  function showTodoFlows() {
    const section=document.getElementById('temporary-flows');
    if(!section) return;
    const list=element('ul',null,'flow-list');
    const categories=document.getElementById('review-categories');
    const featured=element('ul',null,'flow-list');
    const jobs=new Map();
    for(const job of localJobs) {
      const block=flows.byId.get(job.blockId), review=block?.reviewFor;
      if(!block || block.version!==job.version || (block.flow||'main')!==job.flow ||
        (review && (job.reviewVersion!==review.previousVersion || job.reviewNonce!==(review.previousNonce||null)))) continue;
      jobs.set(block.id,job);
    }
    for(const group of flows.groups.values()) {
      if(group.id==='main' || !group.blocks.length) continue;
      let selected=0,pending=0,attention=false;
      for(const block of group.blocks) {
        const job=jobs.get(block.id);
        if(job) {
          pending++;
          if(job.state==='error' || job.state==='conflict') attention=true;
        }
        if(activeDecision(block,jobs)) selected++;
      }
      const total=group.blocks.length;
      if(selected===total && !pending && !group.category) continue;
      const row=element('li');
      // Resolve the next block from current decisions when opening the flow, also
      // when the same reviewer used another device after this list was rendered.
      const entry=link(group.title,'../review/?flow='+encodeURIComponent(group.id));
      const progress=['已选 '+selected+'/'+total];
      if(pending) progress.push(attention?'有选择需核对':pending+' 块待同步');
      if(group.stale) progress.push(group.stale+' 块待更新');
      row.append(entry,element('span',progress.join(' · '),'meta'));
      (group.category ? featured : list).append(row);
    }
    categories.hidden=!featured.childElementCount;
    categories.replaceChildren(featured);
    section.replaceChildren();
    section.hidden=!list.childElementCount;
    if(!section.hidden) section.append(element('h2','临时审阅流'),list);
  }

  function showTodo() {
    clearWork();
    work.append(element('h1','管理员待办'));
    const section=element('section');
    section.id='temporary-flows';
    section.setAttribute('aria-label','临时审阅流');
    const categories=element('section');
    categories.id='review-categories';
    categories.setAttribute('aria-label','审阅流');
    work.append(categories,section);
    showTodoFlows();
    const entries=queue.questions || [];
    if (!entries.length) {
      work.append(element('p','当前没有待决定的站务问题。','muted'));
      return;
    }
    work.append(element('h2','需要你决定'),element('p','在当前聊天回复问题名称和你的选择即可。','muted'));
    for (const entry of entries) {
      const article=element('article',null,'todo-row');
      article.append(element('h3',entry.title),element('p',entry.summary));
      const url=safeUrl(entry.url);
      if (url) article.append(link('来源',url,'meta'));
      work.append(article);
    }
  }

  function resume() {
    if (document.visibilityState==='visible' && !busy && !editingNote && !editingItem && !pumping &&
        !work.hasAttribute('aria-busy')) start(true);
  }
  document.addEventListener('visibilitychange',resume);
  window.addEventListener('pageshow',e=>{if(e.persisted) resume();});
  start();
})();
