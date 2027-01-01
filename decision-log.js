/* Shared by the browser and the daily publisher. Order and optimistic guards are identical. */
'use strict';
const ReviewLedger = (() => {
  const prefix = 'DST-WIKI-REVIEW/1\n';
  const owner = 56443591;
  const choices = new Set(['approve', 'amend', 'skip', 'reject', 'withdraw']);
  const outcomes = new Set(['published','already_published','already_public','needs_review','partial','error']);
  const locked = new Set(['claimed','published','already_published','already_public','partial']);
  const validId = value => typeof value==='string' && /^[\da-f-]{20,64}$/i.test(value);
  // An older client must never interpret a modified approval as approval of the original text.
  function validEdits(edits) {
    return Array.isArray(edits) && edits.length>0 && edits.every(e=>
      e && Object.keys(e).length===2 && typeof e.id==='string' && e.id.length>0 &&
      typeof e.after==='string' && !/[\0\r]/.test(e.after)) &&
      new Set(edits.map(e=>e.id)).size===edits.length && JSON.stringify(edits).length<=60000;
  }
  function fold(comments, previous) {
    const result = Object.assign(Object.create(null), previous?.states);
    const seen = new Set(previous?.seen);
    for(const c of [...comments].sort((a,b)=>a.id-b.id)){
      if(c.user?.id!==owner||c.created_at!==c.updated_at||!c.body?.startsWith(prefix))continue;
      let e;try {e=JSON.parse(c.body.slice(prefix.length));}catch{continue;}
      if(!e||!/^block-[a-f0-9]{24}$/.test(e.blockId)||!/^[a-f0-9]{64}$/.test(e.version)||!validId(e.nonce)||seen.has(e.nonce))continue;
      seen.add(e.nonce);
      const old=result[e.blockId];
      if(e.type==='choice'){
        if(!choices.has(e.choice)||typeof e.suggestion!=='string'||e.suggestion.length>5000||(e.choice!=='reject'&&e.suggestion))continue;
        if(e.choice==='amend' ? !validEdits(e.edits) : e.edits!==undefined)continue;
        if(old?.state==='claimed'||(old?.version===e.version&&locked.has(old.state)))continue;
        if(e.choice==='withdraw' && (old?.version!==e.version || old.state==='withdrawn'))continue;
        if((e.previous??null)!==(old?.nonce??null))continue;
        const rejections=old?.priorRejections||[];
        const priorRejections=old?.choice==='reject'?[...rejections,old.nonce]:rejections;
        result[e.blockId]={priorRejections,version:e.version,choice:e.choice,suggestion:e.suggestion,lastRejection:e.choice==='reject'?e.suggestion:(old?.version===e.version?old.lastRejection:undefined),nonce:e.nonce,state:e.choice==='withdraw'?'withdrawn':'decided',commentId:c.id};
        if(e.choice==='amend') {
          result[e.blockId].choice='approve';
          result[e.blockId].edits=e.edits;
        }
      }else if(e.type==='claim'){
        if(!validId(e.claimId)||old?.version!==e.version||old.choice!=='approve'||old.state!=='decided'||e.previous!==old.nonce)continue;
        result[e.blockId]={...old,state:'claimed',claimId:e.claimId,ledgerNonce:e.nonce};
      }else if(e.type==='finish'){
        if(!outcomes.has(e.status)||old?.version!==e.version||!validId(e.claimId)||e.claimId!==old.claimId)continue;
        const recovery=old.state==='needs_review' && old.choice==='approve' && e.status==='already_published' &&
          Array.isArray(e.receipt?.pages) && e.receipt.pages.length>0 && e.receipt.pages.every(p=>
            p?.status==='published' && Number.isSafeInteger(p.pageid) && p.pageid>0 &&
            Number.isSafeInteger(p.oldid) && (p.oldid>0 ||
              (p.oldid===0 && Number.isSafeInteger(p.source_pageid) && p.source_pageid<0 &&
                ['create_page','create_redirect'].includes(p.action))) &&
            Number.isSafeInteger(p.newid) && p.newid>p.oldid && Boolean(p.diff));
        if(old.state!=='claimed' && !recovery)continue;
        result[e.blockId]={...old,state:e.status,receipt:e.receipt,ledgerNonce:e.nonce};
      }
    }
    return {states:result,seen:[...seen]};
  }
  function reduce(comments) { return fold(comments).states; }
  // Flow definitions are private. The last definition for a current block wins.
  function reviewFlows(index) {
    const group=(id,title)=>({id,title,blocks:[],stale:0});
    const main=group('main','审阅'),join=group('join','加入模板');
    const groups=new Map([[main.id,main],[join.id,join]]);
    const byId=new Map(index.blocks.map(b=>[b.id,b]));
    const assignments=new Map();
    for(const def of index.reviewFlows||[]) {
      if(!/^[a-z][a-z0-9-]{0,63}$/.test(def.id) || groups.has(def.id)) throw Error('审阅流编号无效。');
      const flow=group(def.id,def.title);
      groups.set(def.id,flow);
      for(const m of def.blocks) {
        const b=byId.get(m.id);
        if(!b || b.version!==m.version || (m.previousVersion===m.version && !validId(m.previousNonce))) {
          flow.stale++;
          continue;
        }
        assignments.set(b.id,{...b,flow:def.id,reviewFor:m});
      }
    }
    for(const original of index.blocks) {
      const b=assignments.get(original.id)||original;
      const flow=groups.get(b.flow)||main;
      flow.blocks.push(b);
      byId.set(b.id,b);
    }
    return {groups,byId};
  }
  function selectedFor(block,state) {
    if(!state || state.version!==block.version || !['approve','amend','reject','skip'].includes(state.choice)) return false;
    const m=block.reviewFor;
    if(!m) return true;
    if(state.at && (state.flow!==block.flow || state.reviewVersion!==m.previousVersion || state.reviewNonce!==(m.previousNonce||null))) return false;
    if(m.previousVersion!==block.version) return true;
    // A different nonce alone could be an older receipt. Require an accepted
    // successor of the recorded rejection, or a local intent with that baseline.
    return state.nonce!==m.previousNonce && (state.at ? true : Boolean(state.priorRejections?.includes(m.previousNonce)));
  }
  function priorDeferral(block,entry,states) {
    const ref=block.deferFrom;
    if (entry || !ref || ref.targetVersion!==block.version) return null;
    const old=states[ref.id];
    return old?.choice==='skip' && old.version===ref.version ? old : null;
  }
  function flowComplete(blocks,states,flow,pending=[]) {
    const members=blocks.filter(b=>b.flow===flow);
    const ids=new Set(members.map(b=>b.id));
    return members.length>0 && !pending.some(j=>ids.has(j.blockId) || j.flow===flow) &&
      members.every(b=>selectedFor(b,states[b.id]));
  }
  function flowOpen(group,states,jobs=[]) {
    return group.stale>0 || (group.blocks.length>0 && (!states || !flowComplete(group.blocks,states,group.id,jobs)));
  }
  return {reduce,fold,validEdits,priorDeferral,flowComplete,reviewFlows,selectedFor,flowOpen,encode:event=>prefix+JSON.stringify(event)};
})();
if(typeof window!=='undefined')window.ReviewLedger=ReviewLedger;
if(typeof module!=='undefined')module.exports=ReviewLedger;
if(typeof require!=='undefined'&&require.main===module){
  let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>input+=s);
  process.stdin.on('end',()=>{
    const payload = JSON.parse(input);
    const result = Array.isArray(payload) ? ReviewLedger.reduce(payload) : ReviewLedger.fold(payload.rows,payload.previous);
    process.stdout.write(JSON.stringify(result));
  });
}
