/* Small site-wide helpers. Everything works without JavaScript; this only adds convenience. */
(function () {
  'use strict';
  // Print buttons (CSP forbids inline onclick handlers).
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (t && t.closest) {
      var btn = t.closest('[data-print]');
      if (btn) window.print();
    }
  });
  // Disable a submit button after one click so a slow connection cannot double-submit a payment or waiver.
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || !form.matches || !form.matches('form[data-once]')) return;
    var btn = form.querySelector('button[type="submit"]');
    if (btn)
      window.setTimeout(function () {
        btn.disabled = true;
      }, 0);
  });
})();
