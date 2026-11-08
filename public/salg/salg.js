/*
 * Salgssiden (v1.57). Flyttet fra det frittstående nettstedet; tekstene står nå
 * i locales/salg/<språk>.json og kommer inn som window.SALG fra malen.
 *
 * Alt utenom skjemaet er pynt — siden virker uten.
 */
(function () {
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // tynn strek under toppen når man har rullet
  var header = document.querySelector('header');
  var onScroll = function () { header.classList.toggle('stuck', window.scrollY > 8); };
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  // seksjonene tones inn når de kommer til syne
  var items = document.querySelectorAll('.reveal');
  if (reduce || !('IntersectionObserver' in window)) {
    items.forEach(function (el) { el.classList.add('in'); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    items.forEach(function (el) { io.observe(el); });
  }

  // eksempelskjermene teller ned, slik de ekte gjør
  if (!reduce) {
    var left = 11 * 60 + 42;
    var clock = new Date(2026, 7, 23, 11, 15, 6);
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    setInterval(function () {
      left = left > 0 ? left - 1 : 18 * 60;
      var t = pad(Math.floor(left / 60)) + ':' + pad(left % 60);
      document.querySelectorAll('[data-countdown]').forEach(function (el) { el.textContent = t; });
      clock.setSeconds(clock.getSeconds() + 1);
      var c = document.querySelector('[data-clock]');
      if (c) c.textContent = pad(clock.getHours()) + ':' + pad(clock.getMinutes()) + ':' + pad(clock.getSeconds());
    }, 1000);
  }

  var y = document.querySelector('[data-year]');
  if (y) y.textContent = new Date().getFullYear();

  // ---- demoskjemaet ------------------------------------------------------
  // Sender til /api/contact (src/routes/salg.js). Går det ikke, åpnes
  // besøkerens e-postprogram med forespørselen ferdig utfylt, så ingen
  // forespørsel går tapt.
  //
  // Robotvern, billigst først, uten tredjepartsskript og uten CAPTCHA:
  //   1. to honningkrukker — usynlige felt; fylles de ut, stopper det
  //   2. en tidsfelle      — utfylt på under fire sekunder = ikke et menneske
  //   3. et token          — en robot som poster rett mot adressen har det ikke
  //   4. takstgrense       — tre forespørsler i timen fra én nettleser
  //   5. lenketest         — en melding full av adresser må gjennom kontrollen
  //   6. en regnekontroll  — vises bare når 2, 5 eller en gjentakelse slår til
  // 1–4 sjekkes også på serveren, der en robot ikke kan hoppe over dem.
  var SALG = window.SALG || { tekst: {}, epost: '' };
  var T = SALG.tekst;
  var MAIL_TO = SALG.epost;
  var fyll = function (mal, verdier) {
    return String(mal || '').replace(/\{(\w+)\}/g, function (_, k) { return verdier[k] != null ? verdier[k] : ''; });
  };

  var form = document.getElementById('demoForm');
  if (!form) return;

  var status = document.getElementById('formStatus');
  var check = document.getElementById('humanCheck');
  var checkQ = document.getElementById('checkQ');
  var checkI = document.getElementById('f-check');
  var button = form.querySelector('button[type=submit]');
  var opened = Date.now();
  var answer = null;

  var say = function (text, bad) {
    status.textContent = text;
    status.className = 'formstatus on' + (bad ? ' bad' : '');
  };

  var ask = function (message) {
    var a = 2 + Math.floor(Math.random() * 7);
    var b = 1 + Math.floor(Math.random() * 5);
    answer = a + b;
    checkQ.textContent = fyll(T.sporsmal, { a: T.tall[a], b: T.tall[b] });
    checkI.value = '';
    check.classList.add('on');
    say(message || T.bekreftPerson);
    checkI.focus();
  };

  // et enkelt token: bevis på at skriptet kjørte
  var token = function () {
    var t = Date.now().toString(36) + '.' + Math.random().toString(36).slice(2, 10);
    var sum = 0;
    for (var i = 0; i < t.length; i++) { sum = (sum * 31 + t.charCodeAt(i)) >>> 0; }
    return t + '.' + sum.toString(36);
  };

  var recent = function () {
    try { return JSON.parse(localStorage.getItem('sf_sent') || '[]'); } catch (e) { return []; }
  };
  var remember = function (fingerprint) {
    try {
      var list = recent().filter(function (r) { return Date.now() - r.at < 864e5; });
      list.push({ at: Date.now(), fp: fingerprint });
      localStorage.setItem('sf_sent', JSON.stringify(list.slice(-10)));
    } catch (e) { /* privat modus: serveren har uansett takstgrensen */ }
  };

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!form.reportValidity()) return;

    var d = new FormData(form);

    if (d.get('website') || d.get('_gotcha')) {
      say(T.takk);
      form.reset();
      return;
    }

    var elapsed = Date.now() - opened;
    var message = (d.get('message') || '').toString();
    var links = (message.match(/https?:\/\/|www\./gi) || []).length;
    var fp = (d.get('email') + '|' + d.get('church')).toLowerCase();
    var history = recent().filter(function (r) { return Date.now() - r.at < 36e5; });

    if (history.length >= 3) {
      say(fyll(T.forMange, { epost: MAIL_TO }), true);
      return;
    }

    var needsCheck = elapsed < 4000 || links > 2 ||
      recent().some(function (r) { return r.fp === fp; });

    if (needsCheck && !check.classList.contains('on')) {
      ask(elapsed < 4000 ? T.forFort : T.enKontroll);
      return;
    }
    if (check.classList.contains('on')) {
      if (parseInt(checkI.value, 10) !== answer) {
        ask(T.feilSvar);
        return;
      }
      check.classList.remove('on');
    }

    d.set('elapsed', String(elapsed));
    d.set('token', token());
    d.set('lang', document.documentElement.lang);

    var L = T.linjer || {};
    var lines = [
      L.navn + ': ' + d.get('name'),
      L.kirke + ': ' + d.get('church'),
      L.epost + ': ' + d.get('email'),
      L.telefon + ': ' + (d.get('phone') || '—'),
      L.storrelse + ': ' + d.get('size'),
      '',
      message || L.ingenMelding
    ].join('\n');
    var subject = fyll(T.emne, { kirke: d.get('church') });

    var toMailClient = function (note) {
      window.location.href = 'mailto:' + MAIL_TO +
        '?subject=' + encodeURIComponent(subject) +
        '&body=' + encodeURIComponent(lines);
      say(note);
    };

    button.disabled = true;
    say(T.sender);

    fetch(form.getAttribute('action'), {
      method: 'POST',
      body: new URLSearchParams(d),
      headers: { Accept: 'application/json' }
    })
      .then(function (r) {
        if (r.status === 429) throw new Error('rate');
        if (!r.ok) throw new Error(String(r.status));
        return r.json().catch(function () { return {}; });
      })
      .then(function (svar) {
        remember(fp);
        form.reset();
        opened = Date.now();
        // Gikk lenken til prøveperioden ut (v1.73), sier siden at den ligger i innboksen deres.
        say(svar && svar.prove ? T.sendtProve : T.sendt);
      })
      .catch(function (err) {
        if (err && err.message === 'rate') {
          say(fyll(T.takstgrense, { epost: MAIL_TO }), true);
          return;
        }
        toMailClient(err && err.message === '503' ? T.epostApp : T.ikkeSendt);
      })
      .then(function () { button.disabled = false; });
  });
})();
