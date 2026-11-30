/* Shared by the browser and the daily publisher. Order and optimistic guards are identical. */
'use strict';
const ReviewLedger = (() => {
  const prefix = 'DST-WIKI-REVIEW/1\n';
  const owner = 56443591;
  const choices = new Set(['approve', 'skip', 'reject', 'withdraw']);
  const outcomes = new Set(['published','already_published','already_public','needs_review','partial','error']);
  const locked = new Set(['claimed','published','already_published','already_public','partial']);
  const validId = value => typeof value==='string' && /^[\da-f-]{20,64}$/i.test(value);
  function reduce(comments) {
    const result = Object.create(null);
    const seen = new Set();
    for(const c of [...comments].sort((a,b)=>a.id-b.id)){
      if(c.user?.id!==owner||c.created_at!==c.updated_at||!c.body?.startsWith(prefix))continue;
      let e;try {e=JSON.parse(c.body.slice(prefix.length));}catch{continue;}
      if(!e||!/^block-[a-f0-9]{24}$/.test(e.blockId)||!/^[a-f0-9]{64}$/.test(e.version)||!validId(e.nonce)||seen.has(e.nonce))continue;
      seen.add(e.nonce);
      const old=result[e.blockId];
      if(e.type==='choice'){
        if(!choices.has(e.choice)||typeof e.suggestion!=='string'||e.suggestion.length>5000||(e.choice!=='reject'&&e.suggestion))continue;
        if(old?.state==='claimed'||(old?.version===e.version&&locked.has(old.state)))continue;
        if(e.choice==='withdraw' && (old?.version!==e.version || old.state==='withdrawn'))continue;
        if((e.previous??null)!==(old?.nonce??null))continue;
        result[e.blockId]={version:e.version,choice:e.choice,suggestion:e.suggestion,lastRejection:e.choice==='reject'?e.suggestion:(old?.version===e.version?old.lastRejection:undefined),nonce:e.nonce,state:e.choice==='withdraw'?'withdrawn':'decided',commentId:c.id};
      }else if(e.type==='claim'){
        if(!validId(e.claimId)||old?.version!==e.version||old.choice!=='approve'||old.state!=='decided'||e.previous!==old.nonce)continue;
        result[e.blockId]={...old,state:'claimed',claimId:e.claimId,ledgerNonce:e.nonce};
      }else if(e.type==='finish'){
        if(!outcomes.has(e.status)||old?.version!==e.version||old.state!=='claimed'||e.claimId!==old.claimId)continue;
        result[e.blockId]={...old,state:e.status,receipt:e.receipt,ledgerNonce:e.nonce};
      }
    }
    return result;
  }
  function flowComplete(blocks,states,flow,pending=[]) {
    const members=blocks.filter(b=>b.flow===flow);
    const ids=new Set(members.map(b=>b.id));
    return members.length>0 && !pending.some(j=>ids.has(j.blockId) || j.flow===flow) &&
      members.every(b=>states[b.id]?.version===b.version && ['approve','reject','skip'].includes(states[b.id].choice));
  }
  return {reduce,flowComplete,encode:event=>prefix+JSON.stringify(event)};
})();
if(typeof window!=='undefined')window.ReviewLedger=ReviewLedger;
if(typeof module!=='undefined')module.exports=ReviewLedger;
if(typeof require!=='undefined'&&require.main===module){
  let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>input+=s);
  process.stdin.on('end',()=>process.stdout.write(JSON.stringify(ReviewLedger.reduce(JSON.parse(input)))));
}
