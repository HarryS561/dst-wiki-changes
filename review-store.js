'use strict';
(() => {
  const apiHost = 'https://api.github.com';
  const repo = '/repos/HarryS561/dst-wiki';
  const queueRoot = repo + '/contents/maintenance/review-portal/queue/';
  const discussion = repo + '/issues/1';
  const ownerId = 56443591;
  const repositoryId = 1402806173;
  const storageKey = 'dst-wiki-review:github-fine-token';
  const tokenPattern = /^github_pat_[A-Za-z0-9_]{22,255}$/;
  let token = '';
  let commit = '';
  let index = null;
  const shards = new Map();
  const evidenceFiles = new Map();
  let decisionCache = null;
  let pendingRead = Promise.resolve();

  function reset() {
    token = '';
    decisionCache = null;
    commit = '';
    index = null;
    shards.clear();
    evidenceFiles.clear();
    try { sessionStorage.removeItem(storageKey); } catch { /* storage is optional */ }
  }

  function apiError(status) {
    const message = {
      401:'GitHub 登录已过期，请重新登录。',
      403:'GitHub 未允许此操作。请核对所选仓库、Contents 读取和 Issues 写入权限；请求过多时稍后再试。',
      404:'没有读到指定私仓或审阅记录，请核对所选仓库。',
      409:'审阅记录发生冲突，请重新读取。',
      422:'GitHub 没有接受此项变更，请重新读取。'
    }[status] || 'GitHub 暂时无法响应，请稍后再试。';
    const e = new Error(message);
    e.status = status;
    return e;
  }

  async function request(path, {method='GET', body, raw=false} = {}) {
    if (!token || !path.startsWith('/') || path.startsWith('//')) throw new Error('需要登录 GitHub。');
    const activeToken = token;
    const controller = new AbortController();
    const timeout = setTimeout(()=>controller.abort(),20000);
    try {
      let response;
      try {
        response = await fetch(apiHost + path, {
          method, signal:controller.signal, redirect:'error', credentials:'omit', cache:'no-store', referrerPolicy:'no-referrer',
          headers:{'Authorization':'Bearer '+activeToken, 'X-GitHub-Api-Version':'2022-11-28',
            'Accept':raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
            ...(body===undefined?{}:{'Content-Type':'application/json'})},
          ...(body===undefined?{}:{body:JSON.stringify(body)})
        });
      } catch { throw new Error('无法连接 GitHub，已选内容仍保留在当前页面。'); }
      if (token !== activeToken) throw new Error('登录已切换。');
      if (!response.ok) {
        if (response.status===401) reset();
        throw apiError(response.status);
      }
      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  async function identity() {
    const [user, repository, issue] = await Promise.all([request('/user'),request(repo),request(discussion)]);
    if (user.id !== ownerId || repository.id !== repositoryId || repository.owner?.id !== ownerId ||
        repository.private !== true || repository.full_name?.toLowerCase() !== 'harrys561/dst-wiki' ||
        issue.number !== 1 || issue.pull_request || issue.repository_url?.toLowerCase() !== (apiHost + repo).toLowerCase()) {
      reset();
      throw new Error('此账号或仓库不属于这个私人审阅站。');
    }
    return {authenticated:true};
  }

  async function session() {
    if (!token) {
      try { token = sessionStorage.getItem(storageKey) || ''; } catch { /* tab storage unavailable */ }
    }
    if (!tokenPattern.test(token)) { reset(); return null; }
    try { return await identity(); }
    catch (e) {
      if (e.status===401 || !token) return null;
      throw e;
    }
  }

  function signIn(useCurrent = false) {
    return new Promise((resolve,reject) => {
      const dialog = document.createElement('dialog');
      dialog.className = 'login-dialog';
      dialog.setAttribute('aria-labelledby','github-login-title');
      const form = document.createElement('form');
      const h = document.createElement('h2');
      h.id='github-login-title'; h.textContent=useCurrent?'使用系统密码管理器':'连接 GitHub';
      const p = document.createElement('p');
      const generate = document.createElement('a');
      generate.href='https://github.com/settings/personal-access-tokens/new?name=DST+Wiki+Review&target_name=HarryS561&contents=read&issues=write';
      generate.target='_blank';generate.rel='noopener noreferrer';generate.textContent='创建细粒度令牌';
      if (useCurrent) p.textContent='已填入当前令牌。点「连接」时，若系统询问是否保存，可选择「存储密码」。';
      else p.append('可使用已有令牌或用「密码」自动填充。首次连接可',generate,'，仅选择 dst-wiki，授予 Contents 读取和 Issues 读写。');
      const username=document.createElement('input');username.type='hidden';username.name='username';username.autocomplete='username';username.value='HarryS561';
      const label=document.createElement('label');label.htmlFor='github-credential';label.textContent='GitHub 令牌';
      const field=document.createElement('input');field.id='github-credential';field.type='password';field.name='password';field.required=true;field.autocomplete='current-password';field.spellcheck=false;field.setAttribute('autocapitalize','none');
      if (useCurrent) field.value=token;
      const persistence=document.createElement('p');persistence.className='muted';persistence.textContent='登录会在此标签页保留。';
      const actions=document.createElement('div');actions.className='actions';
      const enter=document.createElement('button');enter.type='submit';enter.className='action primary';enter.textContent='连接';
      const cancel=document.createElement('button');cancel.type='button';cancel.className='action';cancel.textContent='取消';
      const error=document.createElement('p');error.className='status error';error.setAttribute('role','alert');
      let connecting=false;
      function close(value) { dialog.close();dialog.remove();field.value='';resolve(value); }
      cancel.addEventListener('click',()=>{if(!connecting) close(false);});
      dialog.addEventListener('cancel',e=>{e.preventDefault();if(!connecting) close(false);});
      form.addEventListener('submit',async e=>{
        e.preventDefault();
        if(connecting) return;
        const input=field.value.trim();
        if(!tokenPattern.test(input)){error.textContent='请输入以 github_pat_ 开头的细粒度令牌。';return;}
        if (useCurrent && input!==token) { error.textContent='请使用已填入的当前令牌。要更换令牌，请先退出。'; return; }
        token=input;connecting=true;enter.disabled=cancel.disabled=true;error.textContent='正在核对账号与私仓…';
        try {
          await identity();
          try { sessionStorage.setItem(storageKey,token); } catch { /* browser permits only this page session */ }
          close(true);
        } catch (e) {
          if (!useCurrent || e.status===401) reset();
          error.textContent=e.message;enter.disabled=cancel.disabled=false;field.focus();
        } finally {connecting=false;}
      });
      actions.append(enter,cancel);form.append(h,p,username,label,field,persistence,actions,error);dialog.append(form);document.body.append(dialog);
      if(!dialog.showModal){dialog.remove();reject(new Error('此浏览器不支持登录窗口，请使用较新的浏览器。'));return;}
      dialog.showModal();if (useCurrent) enter.focus(); else field.focus();
    });
  }

  function passwordManagerButton() {
    const b=document.createElement('button');
    b.type='button';b.className='textbtn';b.textContent='保存到「密码」';
    b.addEventListener('click', async () => {
      if (b.disabled) return;
      b.disabled=true;
      try { await signIn(true); } finally { b.disabled=false; }
    });
    return b;
  }

  async function latestCommit() {
    const ref=await request(repo+'/git/ref/heads/main');
    if(ref.ref!=='refs/heads/main'||ref.object?.type!=='commit'||!/^[a-f0-9]{40}$/.test(ref.object.sha)) throw new Error('读取私仓版本失败。');
    return ref.object.sha;
  }

  function file(path, sha) {
    return request(queueRoot+path+'?ref='+sha,{raw:true});
  }

  async function loadQueue() {
    const sha=await latestCommit();
    if(index && commit===sha) return index;
    const next=await file('index.json',sha);
    if(!Array.isArray(next.blocks)) throw new Error('没有可读的审阅清单。');
    commit=sha;shards.clear();evidenceFiles.clear();index=next;
    return index;
  }

  async function loadBlock(block) {
    const ref=commit, part=String(block.part||'');
    if(!ref||!/^[-A-Za-z0-9_]+(?:\.json)?$/.test(part)) throw new Error('分组位置无效，请重新读取。');
    let task=shards.get(part);
    if(!task) {
      const name=part.endsWith('.json') ? part : part+'.json';
      task=file('parts/'+name,ref);
      if(shards.size>=4) shards.delete(shards.keys().next().value);
      shards.set(part,task);
    }
    let data;
    try { data=await task; }
    catch(e) { if(shards.get(part)===task) shards.delete(part); throw e; }
    if(ref!==commit) throw apiError(409);
    const row=data?.[block.id];
    if(!row||row.version!==block.version||row.id!==block.id||!Array.isArray(row.items)) throw apiError(409);
    return row;
  }

  async function evidenceFile(block, part = null) {
    const ref = commit;
    if (!ref || !/^block-[0-9a-f]{24}$/.test(block.id) ||
        (part !== null && (!Number.isInteger(part) || part < 0))) throw apiError(409);
    const key = block.id + (part === null ? '' : '-'+part);
    let pending = evidenceFiles.get(key);
    if (!pending) {
      if (evidenceFiles.size >= 6) evidenceFiles.delete(evidenceFiles.keys().next().value);
      pending = file('evidence/'+key+'.json',ref);
      evidenceFiles.set(key,pending);
    }
    try {
      const payload = await pending;
      if (commit !== ref || payload.id !== block.id || payload.version !== block.version ||
          (part !== null && payload.part !== part)) throw apiError(409);
      return payload;
    } catch (error) {
      if (evidenceFiles.get(key) === pending) evidenceFiles.delete(key);
      throw error;
    }
  }

  async function loadSources(block,item) {
    const manifest = await evidenceFile(block);
    const entry = manifest.items?.[item.id];
    if (!entry || !Array.isArray(entry.links) || !Array.isArray(entry.sources)) throw apiError(409);
    const links = entry.links.map(link => {
      const url = new URL(link.url);
      if (url.username || url.password) throw apiError(409);
      if (url.origin === 'https://github.com') {
        if (url.pathname.startsWith('/HarryS561/dst-wiki/blob/main/')) {
          url.pathname=url.pathname.replace('/blob/main/','/blob/'+commit+'/');
        } else if (!/^\/HarryS561\/dst-wiki\/blob\/[0-9a-f]{40}\/maintenance\//.test(url.pathname)) {
          throw apiError(409);
        }
      } else if (url.origin !== 'https://dontstarve.huijiwiki.com') {
        throw apiError(409);
      }
      return {label:link.label,url:url.href};
    });
    return {links,sources:entry.sources.map(i=>manifest.sources[i])};
  }

  async function loadSourceText(block,source) {
    const chunk = await evidenceFile(block,source.part);
    const code = chunk.code?.[source.offset];
    if (typeof code !== 'string') throw apiError(409);
    return code;
  }

  async function loadTodos() { return file('todo.json', await latestCommit()); }

  async function commentRows(since) {
    const rows = new Map();
    for (let page=1;;page++) {
      const params = new URLSearchParams({per_page:100,page});
      if (since) params.set('since',since);
      const batch = await request(discussion+'/comments?'+params);
      if (!Array.isArray(batch)) throw new Error('审阅决定无法读取。');
      for (const row of batch) {
        if (!Number.isSafeInteger(row.id) || rows.has(row.id)) return null;
        rows.set(row.id,row);
      }
      if (batch.length < 100) return rows;
    }
  }

  function sameComment(a,b) {
    return a.body===b.body && a.created_at===b.created_at && a.updated_at===b.updated_at &&
      a.user?.id===b.user?.id && a.issue_url===b.issue_url;
  }
  async function refreshComments() {
    const activeToken=token;
    const cached=decisionCache;
    for (const since of cached?.since ? [cached.since,null,null] : [null,null]) {
      const before=await request(discussion);
      if (!Number.isSafeInteger(before.comments) || before.comments<0) throw new Error('无法验证审阅记录条数。');
      let batch;
      try { batch=await commentRows(since); }
      catch(e) { if(since && e.status===422) continue; throw e; }
      const after=await request(discussion);
      if (!batch || before.comments!==after.comments || before.updated_at!==after.updated_at) continue;
      const rows=since ? new Map(cached.rows) : new Map();
      const append=[];
      let replay=!since, high=since ? cached.high : 0, last=since ? cached.last : 0;
      for (const [id,row] of batch) {
        const updated=Date.parse(row.updated_at);
        if (!Number.isFinite(updated)) throw new Error('审阅记录的更新时间无效。');
        last=Math.max(last,updated);
        const old=rows.get(id);
        if (!old || !sameComment(old,row)) {
          if (old || (since && id<=cached.high)) replay=true;
          append.push(row);
          rows.set(id,row);
        }
        high=Math.max(high,id);
      }
      if (rows.size!==after.comments) continue; // A deletion or a moving pagination boundary requires a full read.
      const projection = replay ? ledger().fold([...rows.values()]) :
        (append.length ? ledger().fold(append,cached.projection) : cached.projection);
      if (token!==activeToken) throw new Error('登录已切换。');
      decisionCache={rows,projection,high,last,since:last ? new Date(last-1000).toISOString() : null};
      return decisionCache;
    }
    decisionCache=null;
    throw new Error('审阅记录正在变化，请重试。');
  }
  function currentComments() {
    // Serialize reads: a late response from before a POST must not replace its receipt.
    const result=pendingRead.then(refreshComments);
    pendingRead=result.catch(()=>{});
    return result;
  }

  function ledger() {
    if (!window.ReviewLedger) throw new Error('无法读取决定记录。');
    return window.ReviewLedger;
  }

  async function loadDecisions() { return {...(await currentComments()).projection.states}; }

  async function decide(job) {
    const {blockId,version,choice,suggestion,previous,nonce,edits}=job;
    if(!['approve','amend','reject','skip','withdraw'].includes(choice) || typeof suggestion!=='string' ||
       (choice==='amend' ? !ledger().validEdits(edits) : edits!==undefined) ||
       (choice!=='reject' && suggestion) || suggestion.length>2000 || !/^[a-f0-9-]{36}$/.test(nonce))
      throw new Error('选择或建议无效。');
    const [latest,old]=await Promise.all([loadQueue(),loadDecisions()]);
    const prior=old[blockId];
    const matches=state=>state?.nonce===nonce && state.version===version &&
      state.choice===(choice==='amend'?'approve':choice) && state.suggestion===suggestion &&
      JSON.stringify(state.edits)===JSON.stringify(edits);
    if(matches(prior)) return prior;
    const row=ledger().reviewFlows(latest).byId.get(blockId);
    const member=row?.reviewFor;
    if((row?.flow||'main')!==(job.flow||'main') ||
       (member && (job.reviewVersion!==member.previousVersion || job.reviewNonce!==(member.previousNonce||null))) ||
       (member?.previousVersion===version && prior?.nonce!==member.previousNonce &&
         !prior?.priorRejections?.includes(member.previousNonce))) throw apiError(409);
    if((choice==='withdraw' && (prior?.version!==version || prior.state==='withdrawn')) || !latest.blocks.some(b=>b.id===blockId && b.version===version) ||
       (prior?.nonce ?? null)!==previous || prior?.state==='claimed' ||
       (prior?.version===version && ['published','already_published','already_public','partial'].includes(prior.state))) throw apiError(409);
    if(edits) {
      const block=await loadBlock(row);
      if(edits.some(e=>!block.items.some(i=>i.id===e.id && i.before!==e.after && i.after!==e.after))) throw apiError(409);
    }
    const body=ledger().encode({type:'choice',blockId,version,choice,suggestion,previous,nonce,edits});
    const created=await request(discussion+'/comments',{method:'POST',body:{body}});
    if(!Number.isSafeInteger(created.id) || created.id<1) throw new Error('GitHub 尚未返回审阅编号。');
    const snapshot=await currentComments();
    const readback=snapshot.rows.get(created.id);
    if(!readback || readback.body!==body || readback.user?.id!==ownerId || readback.created_at!==readback.updated_at ||
       readback.issue_url?.toLowerCase()!==(apiHost+discussion).toLowerCase()) throw new Error('GitHub 保存结果待重新读取。');
    const applied=snapshot.projection.states[blockId];
    if(!matches(applied)) throw apiError(409);
    return applied;
  }

  window.reviewStore=Object.freeze({session,signIn,passwordManagerButton,signOut:async()=>reset(),loadQueue,loadBlock,loadSources,loadSourceText,loadTodos,loadDecisions,decide});
})();
