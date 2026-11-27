/* Landing page: installs the in-browser server (a service worker) and says when it is ready. */
(function () {
  'use strict';
  var status = document.getElementById('status');
  function say(text) {
    if (status) status.textContent = text;
  }

  if (!('serviceWorker' in navigator)) {
    say('This browser cannot run the demo: it needs service workers.');
    return;
  }

  var links = document.querySelectorAll('a[data-start]');
  var ready = false;

  // A click before the worker is active would ask the web host for a page that only the worker can make.
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[data-start]') : null;
    if (!a || ready || e.defaultPrevented) return;
    e.preventDefault();
    say('Almost ready. Opening ' + a.textContent.trim().toLowerCase() + ' as soon as it is…');
    var href = a.href;
    navigator.serviceWorker.ready.then(function () {
      window.location.href = href;
    });
  });

  navigator.serviceWorker
    .register('sw.js', { scope: './' })
    .then(function () {
      return navigator.serviceWorker.ready;
    })
    .then(function () {
      ready = true;
      say('Ready. The sample library is loaded in this browser, and the demo now works offline.');
      for (var i = 0; i < links.length; i++) links[i].removeAttribute('aria-disabled');
    })
    .catch(function () {
      say(
        'The demo could not start. Private windows often block service workers; try a normal window.',
      );
    });
})();
