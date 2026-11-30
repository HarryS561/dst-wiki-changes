'use strict';
(() => {
  const work = document.getElementById('work');
  const account = document.getElementById('account');
  const store = window.reviewStore;
  let hasSession=false;
  let loading=false;

  function node(tag, text) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function link(label, href) {
    const el = node('a', label);
    el.href = href;
    return el;
  }
  function action(label, handler) {
    const button = node('button', label);
    button.type = 'button';
    button.className = 'action';
    button.onclick = handler;
    return button;
  }
  function group(title, id) {
    const details = node('details');
    details.id = id;
    details.append(node('summary', title));
    return details;
  }
  function blockList(blocks) {
    const ul = node('ul');
    for (const block of blocks) {
      const li = node('li');
      li.append(link(block.title, '../review/?block=' + encodeURIComponent(block.id)));
      ul.append(li);
    }
    return ul;
  }
  function openAnchor() {
    const el = document.getElementById(location.hash.slice(1));
    if (el?.tagName === 'DETAILS') {
      el.open = true;
      el.scrollIntoView();
    }
  }
  function signedOut() {
    hasSession=false;
    account.replaceChildren();
    work.replaceChildren(node('h1','审阅分册目录'),
      action('连接 GitHub', async () => {
        try { if (await store.signIn()) await start(); } catch (e) { failure(e); }
      }));
  }
  function failure(e) {
    work.replaceChildren(node('h1','审阅分册目录'), node('p', e.message), action('重试', start));
  }
  async function render() {
    const [directory,index,choices]=await Promise.all([
      store.loadDirectory(),store.loadQueue(),store.loadDecisions().catch(error=>{
        if(error.status===401) throw error;
        return null;
      })
    ]);
    const fragments = document.createDocumentFragment();
    fragments.append(node('h1', '审阅分册目录'));
    const {groups,byId}=window.ReviewLedger.reviewFlows(index);
    const jobs=window.reviewOutbox.jobs();
    const active=[...groups.values()].filter(g=>g.id!=='main' && window.ReviewLedger.flowOpen(g,choices,jobs));
    for(const g of active) {
      const p=node('p');
      p.append(link(g.id==='join'?'单独审阅「加入」模板':g.title,'../review/?flow='+encodeURIComponent(g.id)));
      fragments.append(p);
    }
    if(active.length && !choices) {
      const message=node('p','暂时读不到审阅进度。');
      message.append(action('重试',start)); fragments.append(message);
    }
    for (const book of directory.books) {
      const d = group('审阅 ' + book.number + ' · ' + book.title + '（' + book.blocks.length + ' 块）', 'book-' + book.number);
      d.addEventListener('toggle', () => {
        if (d.open && !d.querySelector('ul')) d.append(blockList(book.blocks));
      });
      fragments.append(d);
    }
    const regularExtra = (directory.extra || []).filter(b => !byId.get(b.id)?.flow);
    if (regularExtra.length) {
      const d = group('其他改动', 'extra');
      d.append(blockList(regularExtra)); fragments.append(d);
    }
    if (directory.appendices.length) {
      const d = group('图片和资料附录', 'appendices');
      for (const entry of directory.appendices) {
        d.append(node('h3', entry.title));
        for (const paragraph of entry.paragraphs) d.append(node('p', paragraph));
        const list = node('ul');
        for (const ref of entry.links) {
          const url = new URL(ref.url);
          if (!['https://github.com','https://dontstarve.huijiwiki.com'].includes(url.origin) || url.username || url.password) continue;
          const li = node('li'); li.append(link(ref.label, url.href)); list.append(li);
        }
        if (list.childElementCount) d.append(list);
      }
      fragments.append(d);
    }
    if (directory.unmappedNotes?.length) {
      const d = group('旧审阅批注', 'notes');
      for (const n of directory.unmappedNotes) d.append(node('p', n.text));
      fragments.append(d);
    }
    account.replaceChildren(action('退出', async () => { await store.signOut(); signedOut(); }));
    const passwords = store.passwordManagerButton?.();
    if (passwords) account.prepend(passwords);
    work.replaceChildren(fragments);
    openAnchor();
  }
  async function start() {
    if(loading) return;
    loading=true;
    work.setAttribute('aria-busy','true');
    try {
      hasSession=Boolean(await store.session());
      if (hasSession) await render(); else signedOut();
    }
    catch (e) { failure(e); }
    finally { loading=false;work.setAttribute('aria-busy','false'); }
  }
  window.addEventListener('hashchange', openAnchor);
  window.addEventListener('pageshow',e=>{if(e.persisted) start();});
  document.addEventListener('visibilitychange',()=>{if(hasSession && document.visibilityState==='visible') start();});
  start();
})();
