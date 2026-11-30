'use strict';
(function () {
  function followHash() {
    if (!location.hash) return;
    let id;
    try { id = decodeURIComponent(location.hash.slice(1)); } catch { return; }
    const item = document.getElementById(id);
    if (item && item.tagName === 'DETAILS') {
      item.open = true;
      item.scrollIntoView();
    }
  }
  followHash();
  window.addEventListener('hashchange', followHash);
  const list = document.getElementById('updates-list');
  if (!list) return;
  fetch('index.json', {cache: 'no-cache'}).then(r => {
    if (!r.ok) throw new Error('update index');
    return r.json();
  }).then(rows => {
    if (!Array.isArray(rows) || !rows.length) return;
    const fragment = document.createDocumentFragment();
    for (const row of rows) {
      if (!/^[a-z0-9][a-z0-9-]*\/$/.test(row.path) || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) continue;
      const li = document.createElement('li');
      const link = document.createElement('a');
      const inner = document.createElement('span');
      const title = document.createElement('strong');
      const date = document.createElement('small');
      link.href = row.path;
      title.textContent = row.title;
      date.textContent = row.date;
      inner.append(title, date);
      link.append(inner);
      li.append(link);
      fragment.append(li);
    }
    if (fragment.childNodes.length) list.replaceChildren(fragment);
  }).catch(() => {}); // The latest archived page remains available from static HTML.
})();
