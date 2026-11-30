'use strict';
(function () {
  const work = document.getElementById('work');
  const account = document.getElementById('account');
  const view = document.body.dataset.view;
  const skippedMode = new URLSearchParams(location.search).get('queue') === 'skipped';
  const requested = new URLSearchParams(location.search).get('block');
  let targetId = /^block-[0-9a-f]{24}$/.test(requested || '') ? requested : null;
  const title = view === 'todo' ? '管理员待办' : '审阅';
  let queue = null;
  let decisions = Object.create(null);
  let stagedSkipped = null;
  let rejectedDraft = null;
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

  function activeDecision(block) {
    const entry = decisions[block.id];
    return entry && entry.version === block.version && ['approve', 'skip', 'reject'].includes(entry.choice) ? entry : null;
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

  function firstAvailable() {
    if (targetId) return queue.blocks.find(b=>b.id===targetId);
    if (!skippedMode) return queue.blocks.find(b => !activeDecision(b));
    if (!stagedSkipped) stagedSkipped = queue.blocks.filter(b => activeDecision(b)?.choice === 'skip').map(b => b.id);
    const byId = new Map(queue.blocks.map(b => [b.id, b]));
    for (const id of stagedSkipped) {
      const block = byId.get(id);
      if (block && activeDecision(block)?.choice === 'skip') return block;
    }
    return null;
  }

  function displayLogin() {
    clearWork();
    account.replaceChildren();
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
        queue = current = stagedSkipped = rejectedDraft = null;
        notice = '';
        displayLogin();
      } catch (e) {
        work.prepend(status(reasonText(e), true));
      } finally {
        busy = false;
      }
    }, 'textbtn'));
  }

  function offerRetry(e) {
    clearWork();
    work.append(element('h1', title), status(reasonText(e), true), button('重新读取', start));
  }

  async function start() {
    const version = ++generation;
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
      showAccount();
      const readContent = view === 'todo' && typeof store.loadTodos === 'function' ? store.loadTodos() : store.loadQueue();
      const [data, saved] = await Promise.all([readContent, view === 'review' ? store.loadDecisions() : {}]);
      if (version !== generation) return;
      if (!data || (view === 'review' && !Array.isArray(data.blocks))) throw new Error('审阅清单暂时无法读取。');
      queue = data;
      decisions = saved || Object.create(null);
      if (view === 'todo') showTodo();
      else await showReview();
    } catch (e) {
      if (version === generation) offerRetry(e);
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

  function showItem(item, block) {
    const article = element('article', null, 'diff-item');
    const heading = element('h3', item.title || block.title);
    if (item.number != null) heading.append(element('span', '#' + item.number, 'diff-number'));
    const [left, right] = segments(item);
    const pair = element('div', null, 'pair');
    pair.append(diffSide('原文', left, false), diffSide('建议改为', right, true));
    article.append(heading, pair);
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

  async function showReview(move = false) {
    clearWork();
    const {total,deferred} = countState();
    let block = firstAvailable();
    current = block || null;
    if (block && !Array.isArray(block.items)) {
      const stamp = generation;
      work.append(element('h1', block.title), status('正在读取这一块…'));
      work.setAttribute('aria-busy','true');
      try {
        const data = await window.reviewStore.loadBlock(block);
        if (stamp !== generation) return;
        if (!data || data.id !== block.id || data.version !== block.version || !Array.isArray(data.items)) throw new Error('这块审阅内容已有更新，请重新读取。');
        block = data;
        current = block;
        clearWork();
      } catch (e) {
        if (stamp === generation) offerRetry(e);
        return;
      }
    }
    if (!block) {
      work.append(element('h1', targetId ? '这块已移出待审清单' : skippedMode ? '已看完本轮跳过项' : '当前审阅已完成'));
      if (notice) work.append(status(notice));
      const links = element('div',null,'topic-links');
      if (!skippedMode && deferred) links.append(link('再看跳过的 '+deferred+' 块','?queue=skipped','button'));
      if (skippedMode || targetId) links.append(link('继续审阅','./','button'));
      links.append(link('返回导航','../'));
      work.append(links);
    } else {
      const bar = element('div',null,'navline');
      bar.append(element('span', skippedMode ? '稍后再审' : '已选择 '+total+' / '+queue.blocks.length+' 块', 'meta'));
      if (targetId) bar.append(link('返回未选项','./','meta'));
      else if (skippedMode) bar.append(link('返回待审','./','meta'));
      else if (deferred) bar.append(link('跳过的 '+deferred+' 块','?queue=skipped','meta'));
      const meter = element('progress');
      meter.max = Math.max(queue.blocks.length,1);
      meter.value = total;
      meter.setAttribute('aria-label','已选择的审阅块');
      const heading = element('h1', block.title);
      work.append(bar,meter,heading);
      if (notice) work.append(status(notice));
      const existing=activeDecision(block);
      if (targetId && existing) work.append(element('p','已选择：'+({approve:'同意',skip:'跳过',reject:'反对'}[existing.choice]),'meta'));
      for (const item of block.items) work.append(showItem(item,block));
      if (targetId && ['claimed','published','already_published','already_public','partial'].includes(existing?.state)) {
        work.append(link('继续审阅','./','button'));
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
      const feedActions = element('div',null,'actions');
      const rejectConfirm = button('确认反对', () => save('reject',input.value), 'action reject');
      const cancel = button('取消',() => { feedback.hidden=true; actions.hidden=false; rejectedDraft=null; reject.focus(); });
      feedActions.append(rejectConfirm,cancel);
      feedback.append(label,input,feedActions);
      feedback.addEventListener('submit',e=>e.preventDefault());
      input.addEventListener('input',()=>{ rejectedDraft={id:block.id,version:block.version,text:input.value}; });
      const actions = element('div',null,'actions sticky');
      const approve = button('同意',()=>save('approve',''),'action primary');
      const skip = button('跳过',()=>save('skip',''));
      const reject = button('反对',()=>{
        rejectedDraft = {id:block.id,version:block.version,text:input.value};
        actions.hidden=true;feedback.hidden=false;input.focus();
      },'action reject');
      actions.append(approve,skip,reject);
      const result = status('');
      work.append(feedback,result,actions);
      if (rejectedDraft?.id === block.id && rejectedDraft.version === block.version) {
        input.value=rejectedDraft.text;feedback.hidden=false;actions.hidden=true;
      }

      async function save(choice, suggestion) {
        if (busy || !current || current.id !== block.id) return;
        const before=decisions[block.id] || null;
        busy=true;
        const controls=[approve,skip,reject,rejectConfirm,cancel];
        controls.forEach(b=>b.disabled=true);
        input.disabled=true;
        result.textContent='正在保存…';
        try {
          const receipt = await window.reviewStore.decide(block,choice,suggestion.trim(),before);
          if (!receipt || receipt.choice !== choice || receipt.version !== block.version) throw new Error('尚未确认保存结果，请重新读取。');
          decisions[block.id]=receipt;
          if (skippedMode && stagedSkipped) stagedSkipped=stagedSkipped.filter(id=>id!==block.id);
          if (targetId) {
            targetId=null;
            const nextUrl=new URL(location.href);nextUrl.searchParams.delete('block');
            history.replaceState(null,'',nextUrl);
          }
          rejectedDraft=null;
          notice=choice==='skip' ? '已跳过。' : choice==='reject' ? '已记入重新核对。' : '已同意。';
          await showReview(true);
        } catch (e) {
          const conflict = [409,412].includes(Number(e?.status)) || /conflict|stale|已被.*选择|已被.*处理|版本已|冲突|其他设备已/i.test(String(e?.code || '') + ' ' + String(e?.message || ''));
          if (conflict) {
            rejectedDraft = null;
            notice = '此块已在别处更新，正在接续最新进度。';
            await start();
            focusTitle();
            return;
          }
          result.textContent = reasonText(e);
          result.classList.add('error');
          if (!result.querySelector('button')) {
            result.append(' ',button('重新读取',start,'textbtn'));
          }
        } finally {
          busy=false; controls.forEach(b=>b.disabled=false);input.disabled=false;
        }
      }
    }
    if (move) focusTitle();
  }

  function renderJoinAudit(audit) {
    const section=element('section');
    section.append(element('h2','加入模板'));
    if (audit.summary) section.append(element('p',audit.summary,'muted'));
    const groups=Array.isArray(audit.groups) ? audit.groups : [];
    for (const group of groups) {
      const entries=Array.isArray(group.items) ? group.items : [];
      if (!entries.length) continue;
      const details=element('details');
      details.append(element('summary',group.label+'（'+entries.length+'）'));
      let drawn=false;
      details.addEventListener('toggle',()=>{
        if (!details.open || drawn) return;
        drawn=true;
        const list=element('ul');
        const more=button('再显示 40 页',draw,'textbtn');
        let cursor=0;
        function draw() {
          const end=Math.min(cursor+40,entries.length);
          for (;cursor<end;cursor++) {
            const item=entries[cursor];
            const li=element('li');
            const url=safeUrl(item.url);
            li.append(url ? link(item.title,url) : document.createTextNode(item.title));
            if (item.note) li.append('　',element('small',item.note));
            if (/^block-[0-9a-f]{24}$/.test(item.blockId || '')) li.append('　',link('审阅此项','../review/?block='+encodeURIComponent(item.blockId)));
            list.append(li);
          }
          more.hidden=cursor>=entries.length;
        }
        details.append(list,more);
        draw();
      });
      section.append(details);
    }
    const source = safeUrl(audit.existingUrl);
    if (audit.existingUrl && source) section.append(link('查看现有正文中的用法',source,'meta'));
    return section;
  }

  function showTodo() {
    clearWork();
    work.append(element('h1','管理员待办'));
    if (queue.joinAudit) work.append(renderJoinAudit(queue.joinAudit));
    const entries=Array.isArray(queue.todos) ? queue.todos : [];
    if (entries.length) {
      work.append(element('h2','待处理事项'));
      for (const entry of entries) {
        const article=element('article',null,'todo-row');
        const h=element('h3');
        const url=safeUrl(entry.url);
        h.append(url ? link(entry.title,url) : document.createTextNode(entry.title));
        article.append(h);
        if (entry.summary) article.append(element('p',entry.summary));
        if (entry.status) article.append(element('small',entry.status));
        work.append(article);
      }
    }
    if (!entries.length && !queue.joinAudit) work.append(element('p','当前没有待办。','muted'));
  }

  // Refresh the authoritative state when returning from another tab or device;
  // keep an unfinished rejection note visible until it is submitted or cancelled.
  document.addEventListener('visibilitychange',()=>{
    if (document.visibilityState==='visible' && !busy && !rejectedDraft) start();
  });
  window.addEventListener('pageshow',e=>{if (e.persisted && !busy && !rejectedDraft) start();});
  start();
})();
