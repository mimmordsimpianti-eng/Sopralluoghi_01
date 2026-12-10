(function () {
  'use strict';
  var m = document.getElementById('m'), barra = document.getElementById('barra'), bIn = barra.querySelector('.in'), DATI = null;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function codice() { try { return localStorage.getItem('rds_uff') || ''; } catch (e) { return ''; } }
  function api(azione, extra) {
    var corpo = Object.assign({ azione: azione, codice: codice() }, extra || {});
    return fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(corpo), redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (j) { if (!j.ok) { var e = new Error(j.errore || 'Errore del server'); e.auth = !!j.auth; throw e; } return j; });
  }
  function dialogo(testo, si, no) {
    return new Promise(function (res) {
      var d = document.createElement('div'); d.className = 'dl';
      d.innerHTML = '<div><p>' + esc(testo) + '</p><div class="r"><button class="sec" id="dn">' + esc(no || 'Annulla') + '</button><button class="pri" id="ds">' + esc(si) + '</button></div></div>';
      document.body.appendChild(d);
      d.querySelector('#dn').onclick = function () { d.remove(); res(false); };
      d.querySelector('#ds').onclick = function () { d.remove(); res(true); };
    });
  }
  function login(msg) {
    barra.style.display = 'none';
    m.innerHTML = '<div class="card"><h2>Codice ufficio</h2><div class="muto">Inserisci il codice per vedere e confermare i giri.</div>' + (msg ? '<div class="err">' + esc(msg) + '</div>' : '') +
      '<input type="password" id="cod" placeholder="Codice" autocomplete="current-password"><button class="pri" id="entra">Entra</button></div>';
    document.getElementById('entra').onclick = function () { try { localStorage.setItem('rds_uff', document.getElementById('cod').value.trim()); } catch (e) { /* ignora */ } carica(); };
  }
  function carica(okMsg) {
    m.innerHTML = '<div class="card muto">Carico la proposta…</div>'; barra.style.display = 'none';
    api('ufficioGiri').then(function (j) { DATI = j; mostra(okMsg); }).catch(function (e) { if (e.auth || /Codice/.test(e.message)) login(e.message); else { m.innerHTML = '<div class="err">' + esc(e.message) + '</div><button class="sec" id="ag">Riprova</button>'; document.getElementById('ag').onclick = function () { carica(); }; } });
  }
  function mostra(okMsg) {
    var h = (okMsg ? '<div class="okm">' + esc(okMsg) + '</div>' : '') + '<div class="card"><h2>Giri del ' + esc(DATI.giorno) + '</h2><div class="muto">Proposta nel foglio. Spunta i tecnici da confermare.</div></div>';
    if (!DATI.tecnici.length) h += '<div class="card muto">Nessuna tappa nella proposta.</div>';
    DATI.tecnici.forEach(function (t, i) {
      var tutte = t.confermate === t.tappe.length;
      h += '<div class="card"><label class="tec"><input type="checkbox" data-i="' + i + '"' + (tutte ? '' : ' checked') + '><div style="flex:1"><h2>' + esc(t.nome) + '</h2><span class="muto">' + t.tappe.length + ' tappe</span></div>' +
        '<span class="badge' + (tutte ? ' ok' : '') + '">' + (tutte ? 'confermato' : t.confermate ? t.confermate + '/' + t.tappe.length + ' conf.' : 'da confermare') + '</span></label>' +
        '<details><summary>Vedi tappe</summary>' + t.tappe.map(function (x) { return '<div class="t"><b>' + x.n + '</b><span>' + esc(x.olo) + ' · ' + esc(x.comune) + ' · ' + esc(x.societa) + (x.confermata ? ' ✓' : '') + '</span></div>'; }).join('') + '</details>' +
        (t.confermate ? '<button class="peri" data-ann="' + i + '" style="margin-top:10px">Annulla il giro di ' + esc(t.nome) + '</button>' : '') + '</div>';
    });
    var sg = DATI.suggerimenti || [];
    if (sg.length) {
      h += '<div class="card"><h2>Nuovi OLO da inserire (' + sg.length + ')</h2><div class="muto">Stanno bene in un giro già confermato. Spunta quelli da inserire.</div>';
      sg.forEach(function (x, i) {
        h += '<label class="tec" style="padding:8px 0;border-top:1px solid #eef0f4"><input type="checkbox" data-s="' + i + '" checked><div style="flex:1"><b>' + esc(x.olo) + '</b> · ' + esc(x.comune) + ' · ' + esc(x.societa) + '<br><span class="muto">giro di ' + esc(x.tecnico) + ' del ' + esc(x.giorno) + ', tappa ' + esc(x.tappa) + ' (+' + esc(x.min) + ' min)</span></div></label>';
      });
      h += '<button class="pri" id="sapp" style="margin-top:10px">Inserisci i selezionati</button><button class="sec" id="ssc" style="margin-top:8px">Scarta i selezionati</button></div>';
    }
    h += '<button class="sec" id="agg">↻ Aggiorna</button><button class="sec" id="esci" style="margin-top:10px">Esci</button>';
    m.innerHTML = h;
    if (DATI.tecnici.length) { barra.style.display = 'block'; bIn.innerHTML = '<button class="pri" id="conf">Conferma giri selezionati</button>'; document.getElementById('conf').onclick = conferma; } else barra.style.display = 'none';
    if (sg.length) { document.getElementById('sapp').onclick = function () { suggerimenti(false); }; document.getElementById('ssc').onclick = function () { suggerimenti(true); }; }
    document.getElementById('agg').onclick = function () { carica(); };
    document.getElementById('esci').onclick = function () { try { localStorage.removeItem('rds_uff'); } catch (e) { /* ignora */ } login(); };
    Array.prototype.forEach.call(m.querySelectorAll('[data-ann]'), function (b) { b.onclick = function () { annulla(+b.getAttribute('data-ann')); }; });
  }
  function conferma() {
    var sel = Array.prototype.filter.call(m.querySelectorAll('input[type=checkbox]'), function (c) { return c.checked; }).map(function (c) { return DATI.tecnici[+c.getAttribute('data-i')]; });
    if (!sel.length) { alert('Seleziona almeno un tecnico.'); return; }
    var tot = sel.reduce(function (a, t) { return a + t.tappe.length; }, 0);
    dialogo('Confermare i giri del ' + DATI.giorno + '?\n\n' + sel.map(function (t) { return t.nome + ': ' + t.tappe.length + ' tappe'; }).join('\n') + '\n\nI tecnici li vedranno in app.', 'Sì, conferma').then(function (ok) {
      if (!ok) return;
      var b = document.getElementById('conf'); b.disabled = true; b.textContent = 'Confermo…';
      api('ufficioConferma', { giorno: DATI.giorno, tecnici: sel.map(function (t) { return t.nome; }) })
        .then(function (r) { carica('Giri confermati: ' + r.n + ' tappe.'); })
        .catch(function (e) { b.disabled = false; b.textContent = 'Conferma giri selezionati'; m.insertAdjacentHTML('afterbegin', '<div class="err">' + esc(e.message) + '</div>'); window.scrollTo(0, 0); });
    });
  }
  function suggerimenti(scarta) {
    var sel = Array.prototype.filter.call(m.querySelectorAll('input[data-s]'), function (c) { return c.checked; }).map(function (c) { var x = DATI.suggerimenti[+c.getAttribute('data-s')]; return { riga: x.riga, id: x.id }; });
    if (!sel.length) { alert('Seleziona almeno un OLO.'); return; }
    dialogo((scarta ? 'Scartare ' : 'Inserire ') + sel.length + ' OLO' + (scarta ? '?' : ' nei giri?\n\nI tecnici li vedranno in app alla prossima sincronizzazione.'), scarta ? 'Sì, scarta' : 'Sì, inserisci').then(function (ok) {
      if (!ok) return;
      api(scarta ? 'ufficioScartaSugg' : 'ufficioApplicaSugg', { suggerimenti: sel }).then(function (r) { carica((scarta ? 'Scartati: ' : 'Inseriti: ') + r.n + (r.ko && r.ko.length ? '. Non riusciti: ' + r.ko.join('; ') : '') + '.'); })
        .catch(function (e) { m.insertAdjacentHTML('afterbegin', '<div class="err">' + esc(e.message) + '</div>'); window.scrollTo(0, 0); });
    });
  }
  function annulla(i) {
    var t = DATI.tecnici[i];
    dialogo('Annullare il giro di ' + t.nome + ' del ' + DATI.giorno + '?\n\nLe tappe tornano "Da Fare" e spariscono dalla sua app.', 'Sì, annulla').then(function (ok) {
      if (!ok) return;
      api('ufficioAnnulla', { giorno: DATI.giorno, tecnico: t.nome }).then(function (r) { carica('Giro annullato: ' + r.n + ' tappe tornate "Da Fare".'); })
        .catch(function (e) { m.insertAdjacentHTML('afterbegin', '<div class="err">' + esc(e.message) + '</div>'); });
    });
  }
  if (typeof API_URL !== 'string') { m.innerHTML = '<div class="err">config.js mancante.</div>'; } else if (codice()) carica(); else login();
})();
