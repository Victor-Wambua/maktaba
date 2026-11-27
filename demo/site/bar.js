/* Demo additions to the app's pages: keeps the in-browser server awake and drives the scanner simulator. */
(function () {
  'use strict';
  var meta = document.querySelector('meta[name="demo-base"]');
  var base = meta ? meta.content : '';

  // A service worker is stopped by the browser after a short idle spell, and the desk keeps its current member
  // in memory. A light request while this page is visible keeps it running, as a server would be.
  function ping() {
    if (document.visibilityState !== 'visible') return;
    fetch(base + '/__demo/ping', { cache: 'no-store' }).catch(function () {
      /* offline or restarting: nothing to do */
    });
  }
  window.setInterval(ping, 10000);

  var input = document.getElementById('scan');
  var form = document.getElementById('scan-form');
  if (!input || !form) return;

  // On a phone the open simulator would push the desk itself off the screen.
  var sim = document.querySelector('.demo-sim');
  if (sim && window.matchMedia('(max-width: 700px)').matches) sim.removeAttribute('open');

  var busy = false;
  function setBusy(on) {
    busy = on;
    var buttons = document.querySelectorAll('.demo-sim button');
    for (var i = 0; i < buttons.length; i++) buttons[i].disabled = on;
  }

  function pause(ms) {
    return new Promise(function (resolve) {
      window.setTimeout(resolve, ms);
    });
  }

  /** Types the code into the scan box a few milliseconds per character, like a USB wedge scanner, then submits. */
  function scan(code) {
    return new Promise(function (resolve) {
      input.focus();
      input.value = '';
      var i = 0;
      (function next() {
        if (i < code.length) {
          input.value += code.charAt(i++);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          window.setTimeout(next, 4);
          return;
        }
        var finished = false;
        function done() {
          if (finished) return;
          finished = true;
          document.body.removeEventListener('htmx:afterSettle', done);
          // The result appears under the scan box; make sure it is in view, not hidden below this panel.
          var fb = document.getElementById('feedback');
          if (fb && fb.scrollIntoView) {
            var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            fb.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
          }
          resolve();
        }
        document.body.addEventListener('htmx:afterSettle', done);
        window.setTimeout(done, 4000);
        if (form.requestSubmit) form.requestSubmit();
        else form.submit();
      })();
    });
  }

  async function sequence(codes) {
    if (busy) return;
    setBusy(true);
    try {
      for (var i = 0; i < codes.length; i++) {
        await scan(codes[i]);
        await pause(700);
      }
    } finally {
      setBusy(false);
      // Fold the list away so the result and the member panel are in view; the summary reopens it.
      if (sim) sim.removeAttribute('open');
      input.focus();
    }
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var one = t.closest('[data-scan]');
    if (one) return void sequence([one.getAttribute('data-scan')]);
    var seq = t.closest('[data-scan-seq]');
    if (seq) sequence(seq.getAttribute('data-scan-seq').split(','));
  });

  var sendForm = document.querySelector('[data-scan-form]');
  if (sendForm) {
    sendForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var field = sendForm.querySelector('input');
      var code = field.value.trim();
      if (!code) return;
      field.value = '';
      sequence([code]);
    });
  }
})();
