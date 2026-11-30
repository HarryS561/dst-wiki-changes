(function () {
  const old = window.location.hash;
  if (old === '#directory') location.replace('directory/');
  if (old === '#changes') location.replace('updates/2026-11-29-review/');
  if (/^#change-(?:[0-9]+|补[1-5]|%E8%A1%A5[1-5])$/.test(old)) location.replace('updates/2026-11-29-review/' + old);
})();
