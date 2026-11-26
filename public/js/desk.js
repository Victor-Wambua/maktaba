/* Desk ergonomics: keep the scan box focused, clear it on submit, play a tone for each result. */
(function () {
  'use strict';
  var input = document.getElementById('scan');
  var form = document.getElementById('scan-form');
  if (!input || !form) return;

  var soundBtn = document.getElementById('sound-btn');
  var soundOn = true;
  try {
    soundOn = window.localStorage.getItem('maktaba.sound') !== 'off';
  } catch (e) {
    /* storage can be blocked; sound stays on */
  }
  var audio = null;

  function syncSoundButton() {
    if (soundBtn) soundBtn.setAttribute('aria-pressed', soundOn ? 'true' : 'false');
  }

  function tone(freq, start, dur, type) {
    var osc = audio.createOscillator();
    var gain = audio.createGain();
    osc.type = type || 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, audio.currentTime + start);
    gain.gain.exponentialRampToValueAtTime(0.25, audio.currentTime + start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + start + dur);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(audio.currentTime + start);
    osc.stop(audio.currentTime + start + dur + 0.02);
  }

  function beep(kind) {
    if (!soundOn || !kind) return;
    try {
      var Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return;
      if (!audio) audio = new Ctor();
      if (audio.state === 'suspended') audio.resume();
      if (kind === 'ok') {
        tone(880, 0, 0.09);
        tone(1318, 0.09, 0.12);
      } else if (kind === 'warn') {
        tone(520, 0, 0.12);
        tone(520, 0.18, 0.12);
      } else {
        tone(160, 0, 0.35, 'sawtooth');
      }
    } catch (e) {
      /* audio is a bonus, never a blocker */
    }
  }

  // Never select() the text here: a scanner may already be typing the next code while the last response
  // arrives, and selecting would let its next character overwrite what has been typed so far.
  function focusScan() {
    if (document.activeElement !== input) input.focus();
  }

  if (soundBtn) {
    syncSoundButton();
    soundBtn.addEventListener('click', function () {
      soundOn = !soundOn;
      try {
        window.localStorage.setItem('maktaba.sound', soundOn ? 'on' : 'off');
      } catch (e) {
        /* ignore */
      }
      syncSoundButton();
      if (soundOn) beep('ok');
      focusScan();
    });
  }

  // The request has already collected the value, so the box can be emptied for the next scan straight away.
  form.addEventListener('htmx:configRequest', function () {
    input.value = '';
  });

  function announce() {
    var fb = document.getElementById('feedback');
    if (fb && fb.dataset.tone) beep(fb.dataset.tone);
  }

  document.body.addEventListener('htmx:afterSettle', function () {
    announce();
    focusScan();
  });

  function networkProblem() {
    var panel = document.getElementById('desk-panel');
    if (!panel) return;
    var old = document.getElementById('feedback');
    var el = document.createElement('div');
    el.id = 'feedback';
    el.className = 'feedback error flash';
    el.setAttribute('role', 'alert');
    el.dataset.tone = 'error';
    el.innerHTML = '<div><div class="msg"></div><div class="detail"></div></div>';
    el.querySelector('.msg').textContent = 'Cannot reach the library server';
    el.querySelector('.detail').textContent =
      'That scan was NOT recorded. Check the network, then scan again.';
    if (old) old.replaceWith(el);
    else panel.prepend(el);
    beep('error');
    focusScan();
  }
  document.body.addEventListener('htmx:sendError', networkProblem);
  document.body.addEventListener('htmx:timeout', networkProblem);
  document.body.addEventListener('htmx:responseError', networkProblem);

  // Esc = next member. Only the desk has a member to clear; the shelf-check page has no such button.
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (document.getElementById('clear-btn') && window.htmx) {
      window.htmx.ajax('POST', '/desk/clear', { target: '#desk-panel', swap: 'outerHTML' });
    }
    focusScan();
  });

  // A scanner types into whatever has focus, so never leave focus lost on blank page areas.
  input.addEventListener('blur', function (e) {
    if (e.relatedTarget === null) window.setTimeout(focusScan, 0);
  });

  announce();
  focusScan();
})();
