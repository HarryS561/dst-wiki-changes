'use strict';
// Only unsynced choices and drafts are kept on this device. GitHub owns saved choices.
(() => {
  const prefix = 'dst-wiki-review:v2:';
  const pending = prefix + 'pending:';
  const draft = prefix + 'draft:';
  const editDraft = prefix + 'edits:';
  const listeners = new Set();
  let sequence = 0;
  function notify(remoteRemoval=false) { for (const fn of listeners) fn(remoteRemoval); }
  function jobs() {
    const records = [];
    for (let i=0; i<localStorage.length; i++) {
      const key=localStorage.key(i);
      if (key?.startsWith(pending)) {
        const raw=localStorage.getItem(key);
        if (raw) records.push(JSON.parse(raw));
      }
    }
    return records.sort((a,b)=>a.at-b.at || a.nonce.localeCompare(b.nonce));
  }
  function store(job) {
    localStorage.setItem(pending+job.nonce,JSON.stringify(job));
  }
  function remove(ids) {
    for (const id of ids) localStorage.removeItem(pending+id);
  }
  function enqueue(block,choice,suggestion,previous,replaced=[],edits) {
    const at=Math.max(Date.now(),sequence+1,...jobs().map(j=>j.at+1));
    const job={blockId:block.id,version:block.version,flow:block.flow||'main',choice,suggestion,previous,
      nonce:crypto.randomUUID(),at,state:'waiting'};
    if(choice==='amend') {
      if(!window.ReviewLedger.validEdits(edits)) throw Error('改文格式或长度无效。');
      job.edits=edits;
    }
    if(block.reviewFor) {
      job.reviewVersion=block.reviewFor.previousVersion;
      job.reviewNonce=block.reviewFor.previousNonce||null;
    }
    // Put the new intent on disk before cleaning up an older conflict.
    store(job);
    if(choice==='approve'||choice==='amend') {
      const key=editDraft+block.id+':'+block.version;
      if(localStorage.getItem(key)===JSON.stringify(edits||[])) localStorage.removeItem(key);
    }
    remove(replaced);
    sequence=at;
    notify();
    return job;
  }
  function mark(job,state,message) {
    if (localStorage.getItem(pending+job.nonce)) store({...job,state,message});
    notify();
  }
  function acknowledge(job) {
    remove([job.nonce]);
    if (job.choice==='reject' && getDraft(job.blockId,job.version)===job.suggestion) {
      localStorage.removeItem(draft+job.blockId+':'+job.version);
    }
    notify();
  }
  function discard(items) {
    remove(items.map(j=>j.nonce));
    notify();
  }
  function getDraft(id,version) { return localStorage.getItem(draft+id+':'+version); }
  function setDraft(id,version,text) { localStorage.setItem(draft+id+':'+version,text); }
  function getEdits(block) {
    return JSON.parse(localStorage.getItem(editDraft+block.id+':'+block.version));
  }
  function setEdits(block,edits) {
    const key=editDraft+block.id+':'+block.version;
    if(edits===null) localStorage.removeItem(key);
    else localStorage.setItem(key,JSON.stringify(edits));
  }
  function next(records) {
    // Decisions for the same block form an immutable previous-nonce chain.
    // A failed or conflicting predecessor must be reconciled before its successors.
    const blocked=new Set();
    for (const j of records) {
      if (!blocked.has(j.blockId) && j.state==='waiting') return j;
      blocked.add(j.blockId);
    }
    return null;
  }
  function retry() {
    for (const j of jobs()) if (j.state==='error') store({...j,state:'waiting',message:''});
    notify();
  }
  window.addEventListener('storage',e=>{
    if(!e.key || e.key.startsWith(pending)) notify(Boolean(e.oldValue && !e.newValue));
  });
  window.reviewOutbox=Object.freeze({jobs,enqueue,mark,acknowledge,discard,next,retry,getDraft,setDraft,getEdits,setEdits,
    changed:fn=>listeners.add(fn)});
})();
