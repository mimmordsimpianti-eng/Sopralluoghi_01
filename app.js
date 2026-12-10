/* App tecnici RDS Sopralluoghi: login, giro del giorno, scheda con foto, invio con coda offline. */
(function () {
  'use strict';

  /* ---------- utilità ---------- */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  // più numeri nello stesso campo (separati da ; , / | a capo, " e ", "-" o spazio): ciascuno ha il suo pulsante
  function numeriTel(raw) {
    var parti = String(raw || '').split(/[;,\/|\n\r]+|\s+e\s+|\s+-\s+|\s{2,}/i), out = [];
    parti.forEach(function (p) {
      var cifre = p.replace(/[^\d+]/g, '');
      if (cifre.replace(/\D/g, '').length >= 16) {                       // due numeri attaccati da un solo spazio
        p.trim().split(/\s+/).reduce(function (acc, w) {
          var l = acc.length ? acc[acc.length - 1] : null;
          if (l !== null && (l.replace(/\D/g, '').length < 8)) acc[acc.length - 1] = l + w; else acc.push(w);
          return acc;
        }, []).forEach(function (w) { var c = w.replace(/[^\d+]/g, ''); if (c.replace(/\D/g, '').length >= 6) out.push(c); });
      } else if (cifre.replace(/\D/g, '').length >= 6) out.push(cifre);
    });
    return out.filter(function (n, i) { return out.indexOf(n) === i; });
  }
  function tastiChiama(raw, classe) {
    var n = numeriTel(raw);
    if (!n.length) return '<span class="btn sec flex off" title="Nel registro non c\'è un numero valido">📵 Nessun telefono</span>';
    return n.map(function (num, i) {
      return '<a class="' + classe + '" href="tel:' + esc(num) + '">📞 Chiama' + (n.length > 1 ? ' ' + (i + 1) + ' · ' + esc(num.slice(-4)) : '') + '</a>';
    }).join('');
  }
  function esc(s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pad(n) { return ('0' + n).slice(-2); }
  function isoData(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function daIso(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function giorniDopo(s, n) { var d = daIso(s); d.setDate(d.getDate() + n); return isoData(d); }
  var GIORNI = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
  function etichettaData(s) {
    var d = daIso(s), oggi = isoData(new Date());
    var base = GIORNI[d.getDay()] + ' ' + d.getDate() + '/' + pad(d.getMonth() + 1);
    return s === oggi ? 'Oggi · ' + base : base;
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }
  function toast(msg) {
    var t = $('#toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.remove('on'); }, 2600);
  }
  function blobToB64(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(String(r.result).split(',')[1]); };
      r.onerror = rej; r.readAsDataURL(blob);
    });
  }

  /* ---------- archivio locale (IndexedDB) ---------- */
  var dbP = null;
  function db() {
    if (dbP) return dbP;
    dbP = new Promise(function (res, rej) {
      var r = indexedDB.open('rds-sopralluoghi', 2);
      r.onupgradeneeded = function () { var d = r.result; if (!d.objectStoreNames.contains('coda')) d.createObjectStore('coda', { keyPath: 'codice' }); if (!d.objectStoreNames.contains('bozze')) d.createObjectStore('bozze', { keyPath: 'id' }); if (!d.objectStoreNames.contains('esiti')) d.createObjectStore('esiti', { keyPath: 'codice' }); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
    return dbP;
  }
  function dbOp(store, mode, fn) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction(store, mode), req = fn(t.objectStore(store));
        t.oncomplete = function () { res(req ? req.result : undefined); };
        t.onerror = function () { rej(t.error); };
      });
    });
  }
  var dbPut = function (s, o) { return dbOp(s, 'readwrite', function (st) { return st.put(o); }); };
  var dbGet = function (s, k) { return dbOp(s, 'readonly', function (st) { return st.get(k); }); };
  var dbDel = function (s, k) { return dbOp(s, 'readwrite', function (st) { return st.delete(k); }); };
  var dbAll = function (s) { return dbOp(s, 'readonly', function (st) { return st.getAll(); }); };

  /* ---------- stato ---------- */
  var S = {
    sess: null, data: isoData(new Date()), giro: null, offline: false,
    stop: null, bozza: null, inCoda: {}, esiti: {}, sync: false, urls: [], errore: '', ris: null
  };
  function leggiSess() { try { return JSON.parse(localStorage.getItem('rds_sess')); } catch (e) { return null; } }
  function chiaveGiro(d) { return 'rds_giro_' + d; }

  /* ---------- API ---------- */
  function api(azione, payload) {
    var corpo = Object.assign({ azione: azione, token: S.sess ? S.sess.token : '' }, payload || {});
    return fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(corpo), redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j.ok) { var e = new Error(j.errore || 'Errore del server'); e.auth = !!j.auth; throw e; }
        return j;
      });
  }
  function configurata() { return typeof API_URL === 'string' && /^https:\/\//.test(API_URL); }

  /* ---------- schermate ---------- */
  var app = $('#app');

  function mostraLogin(msg, emailPrec) {
    S.stop = null;
    app.innerHTML =
      '<div class="login"><h1>RDS Sopralluoghi</h1><div class="muto">Accedi con la tua email Gmail e il codice personale.</div>' +
      (configurata() ? '' : '<div class="errore">App non configurata: manca l\'indirizzo del server in config.js.</div>') +
      (msg ? '<div class="errore">' + esc(msg) + '</div>' : '') +
      '<label class="etic">Email</label><input id="em" type="email" autocomplete="username" inputmode="email" autocapitalize="off" value="' + esc(emailPrec || localStorage.getItem('rds_email') || '') + '">' +
      '<label class="etic">Codice</label><input id="co" type="password" autocomplete="current-password" inputmode="numeric">' +
      '<div style="height:16px"></div><button class="btn grande" id="entra">Accedi</button>' +
      '<div class="info" style="margin-top:18px">Per installare l\'app sul telefono: dal menu del browser scegli “Aggiungi a schermata Home”.</div></div>';
    $('#entra').onclick = function () {
      var em = $('#em').value.trim(), co = $('#co').value.trim();
      if (!em || !co) { toast('Inserisci email e codice'); return; }
      var b = $('#entra'); b.disabled = true; b.textContent = 'Accesso…';
      api('login', { email: em, codice: co }).then(function (r) {
        S.sess = { token: r.token, nome: r.nome, email: em, esterno: !!r.esterno, impresa: r.impresa || '' };
        localStorage.setItem('rds_sess', JSON.stringify(S.sess)); localStorage.setItem('rds_email', em);
        avvia();
      }).catch(function (e) {
        mostraLogin(navigator.onLine ? e.message : 'Nessuna connessione: serve la rete per il primo accesso.', em);
      });
    };
  }

  function esci() {
    localStorage.removeItem('rds_sess'); S.sess = null; S.giro = null; mostraLogin();
  }

  function ext() { return !!(S.sess && S.sess.esterno); }          // impresa esterna (es. AGS): solo schede, niente timbratura/GPS/ferie
  function htmlInfo(t) {                                           // informazioni date dal cliente, inserite dall'ufficio
    if (!t.info || !t.info.length) return '';
    return '<div class="info" style="margin-top:8px"><b>ℹ Informazioni dal cliente</b>' + t.info.map(function (x) { return '<div>' + esc(x.l) + ': <b>' + esc(x.v) + '</b></div>'; }).join('') + '</div>';
  }
  function stopChiusa(t) {
    if (S.bozza && S.bozza.modifica && S.bozza.id === t.id) return false;       // scheda chiusa riaperta in modifica
    return !!(t.inviata || t.stato === 'Completato' || t.stato === 'Annullato' || S.inCoda[t.id]);
  }

  function urlNavigaTappa(t) {
    var dest = (t.lat !== null && t.lon !== null) ? t.lat + ',' + t.lon : encodeURIComponent([t.indirizzo, t.comune, t.prov, 'Italia'].join(', '));
    return 'https://www.google.com/maps/dir/?api=1&travelmode=driving&avoid=ferries&destination=' + dest;
  }
  function urlNavigaGiro(tappe) {
    var rimaste = tappe.filter(function (t) { return !stopChiusa(t); }).slice(0, 10);
    if (!rimaste.length) return null;
    function pt(t) { return (t.lat !== null && t.lon !== null) ? t.lat + ',' + t.lon : [t.indirizzo, t.comune, t.prov, 'Italia'].join(', '); }
    var dest = rimaste[rimaste.length - 1], way = rimaste.slice(0, -1).map(pt).join('|');
    return 'https://www.google.com/maps/dir/?api=1&travelmode=driving&avoid=ferries&destination=' + encodeURIComponent(pt(dest)) + (way ? '&waypoints=' + encodeURIComponent(way) : '');
  }

  function mostraGiro() {
    S.stop = null; clearInterval(S.timer);
    var g = S.giro, tappe = g ? g.tappe : [];
    var fatte = tappe.filter(stopChiusa).length;
    var nCoda = Object.keys(S.inCoda).length;
    var html =
      '<div class="barra"><div style="flex:1"><h1>' + (ext() ? 'Sopralluoghi ' + esc(S.sess.impresa) : 'Il mio giro') + '</h1><div class="sotto">' + esc(S.sess.nome) +  + (S.offline ? ' · offline' : '') + '</div></div>' +
      (nCoda ? '<span class="chip attenzione">' + nCoda + ' da inviare</span>' : '') +
      '<button class="btn-icona" id="agg" aria-label="Aggiorna">⟳</button>' + (ext() ? '' : '<button class="btn-icona" id="assenze">Ferie</button>') + '<button class="btn-icona" id="esci">Esci</button></div>' +
      '<div class="contenuto">' + (ext() ? '' : '<div class="data-nav"><button class="btn sec" id="prec">◀</button><div class="d">' + esc(etichettaData(S.data)) + '</div><button class="btn sec" id="succ">▶</button></div>');
    if (S.errore) html += '<div class="errore">' + esc(S.errore) + '</div>';
    var oggiOk = !ext() && S.data === isoData(new Date()), gg = giornata();
    if (S.aperta && !ext()) html += htmlAperta();
    if (oggiOk && gg.inizio) html += htmlGiornata();
    if (oggiOk && !gg.inizio) html += htmlGiornata();                       // prima si timbra l'entrata, poi compare il giro
    else if (!g) html += '<div class="vuoto">Caricamento…</div>';
    else if (!tappe.length) html += '<div class="vuoto">Nessun sopralluogo in programma per ' + esc(etichettaData(S.data)) + '.<br><span class="muto">Se l\'ufficio ti ha confermato il giro, premi ⟳ in alto o cambia giorno con ◀ ▶. Controlla anche di aver fatto l\'accesso con la tua email.</span></div>';
    else if (ext()) html += htmlEsterno(tappe);
    else {
      html += '<div class="info"><b>' + fatte + ' fatti su ' + tappe.length + '</b><span id="aggora" class="muto" style="float:right">' + (S.agg ? 'Aggiornato alle ' + oraTxt(S.agg) : '') + '</span></div>';
      var nav = urlNavigaGiro(tappe);
      if (nav) html += '<a class="btn grande sec" style="margin-bottom:10px" target="_blank" rel="noopener" href="' + nav + '">🧭 Naviga le tappe rimaste</a>';
      var ordinate = tappe.map(function (t, i) { return { t: t, i: i, c: stopChiusa(t) ? 1 : 0 }; })
        .sort(function (a, b) { return a.c - b.c || a.i - b.i; });                  // le schede fatte scendono in fondo alla lista
      ordinate.forEach(function (o) {
        var t = o.t, i = o.i;
        var chiusa = stopChiusa(t), inCoda = !!S.inCoda[t.id];
        html += '<div class="card' + (chiusa ? ' fatta' : '') + '"><div class="riga"><div class="num">' + (chiusa ? '✓' : (t.ordine < 900 ? t.ordine : i + 1)) + '</div>' +
          '<div style="flex:1;min-width:0"><div class="titolo">' + esc(t.comune) + ' · ' + esc(t.indirizzo) + '</div>' +
          '<div class="muto">' + esc(t.soc) + ' · ' + esc(t.olo) + '</div></div></div>' +
          '<div style="margin-top:6px">' +
          (t.fascia && t.fascia !== 'Libera' ? '<span class="tag giallo">' + esc(t.fascia) + '</span>' : '') +
          (t.prio === 'SCADUTO' ? '<span class="tag scaduto">Scaduto</span>' : t.prio === 'URGENTE' ? '<span class="tag urgente">Urgente</span>' : '') +
          (inCoda ? '<span class="tag giallo">In invio</span>' : (chiusa ? '<span class="tag verde">' + esc(t.inviata || t.stato) + '</span>' : '')) + '</div>' +
          (t.noteUfficio ? '<div class="muto" style="margin-top:6px">📝 ' + esc(t.noteUfficio) + '</div>' : '') + htmlInfo(t) +
          '<div class="azioni"><a class="btn sec flex" target="_blank" rel="noopener" href="' + urlNavigaTappa(t) + '">🧭 Naviga</a>' +
          tastiChiama(t.tel, 'btn sec flex') +
          '<button class="btn flex' + (chiusa ? ' sec' : '') + '" data-id="' + esc(t.id) + '">' + (chiusa ? (S.esiti[t.id] ? '💬 Reinvia / Rivedi' : 'Rivedi') : 'Compila scheda') + '</button></div></div>';
      });
    }
    html += '</div>';
    app.innerHTML = html;
    var ggI = $('#gg-inizio'), ggF = $('#gg-fine'), apI = $('#ap-invia');
    if (ggI) ggI.onclick = timbraEntrata;
    if (ggF) ggF.onclick = timbraUscita;
    if (apI) apI.onclick = correggiUscita;
    trkRiprendi(); if (ext()) bindEsterno();
    if ($('#assenze')) $('#assenze').onclick = mostraAssenze;
    $('#esci').onclick = function () { if (confirm('Uscire dall\'app? Le schede non ancora inviate restano salvate.')) esci(); };
    $('#agg').onclick = function () { caricaGiro(true); };
    if ($('#prec')) { $('#prec').onclick = function () { S.data = giorniDopo(S.data, -1); caricaGiro(); }; $('#succ').onclick = function () { S.data = giorniDopo(S.data, 1); caricaGiro(); }; }
    app.querySelectorAll('button[data-id]').forEach(function (b) { b.onclick = function () { var id = b.getAttribute('data-id'); if (S.esiti[id]) mostraRisultato(S.esiti[id]); else apriScheda(id); }; });
  }

  function caricaGiro(forza) {
    S.giro = null; S.errore = ''; mostraGiro();
    var cache = null; try { cache = JSON.parse(localStorage.getItem(chiaveGiro(S.data))); } catch (e) { cache = null; }
    return aggiornaCoda().then(function () {
      if (!navigator.onLine) { S.offline = true; S.giro = cache || { tappe: [], campi: leggiCampiCache() }; if (!cache) S.errore = 'Sei offline e questo giorno non è stato ancora scaricato.'; mostraGiro(); return; }
      return api('giro', { data: S.data }).then(function (g) {
        S.offline = false; S.giro = g; S.agg = new Date(); localStorage.setItem(chiaveGiro(S.data), JSON.stringify(g)); localStorage.setItem('rds_campi', JSON.stringify(g.campi || [])); if (g.cfg) localStorage.setItem('rds_cfg', JSON.stringify(g.cfg));
        mostraGiro(); sincronizza(); sincTimbratura();
      }).catch(function (e) {
        if (e.auth) { esci(); return; }
        S.offline = true; S.giro = cache || { tappe: [], campi: leggiCampiCache() };
        S.errore = cache ? 'Server non raggiungibile: mostro i dati salvati.' : 'Impossibile caricare il giro: ' + e.message;
        mostraGiro();
      });
    });
  }
  /* Aggiornamento silenzioso: se l'ufficio conferma il giro quando l'app è già aperta, il tecnico lo vede da solo (ogni 3 minuti e ogni volta che torna sull'app) */
  function aggiornaGiroSilenzioso() {
    if (!S.sess || S.stop || !navigator.onLine || document.hidden || !configurata() || S.aggInCorso) return;
    S.aggInCorso = true;
    api('giro', { data: S.data }).then(function (g) {
      var firma = function (x) { return JSON.stringify((x && x.tappe || []).map(function (t) { return [t.id, t.stato, t.ordine, t.tel, t.presa && t.presa.da]; })); };
      var cambiato = firma(g) !== firma(S.giro);
      S.agg = new Date(); S.offline = false;
      if (cambiato) {
        S.giro = g; try { localStorage.setItem(chiaveGiro(S.data), JSON.stringify(g)); } catch (e) { /* ignora */ }
        if (!S.stop && $('#agg')) { mostraGiro(); toast('Giro aggiornato'); }
      } else if (!S.stop && $('#agg')) { var el = $('#aggora'); if (el) el.textContent = 'Aggiornato alle ' + oraTxt(S.agg); }
    }).catch(function (e) { if (e && e.auth) esci(); }).then(function () { S.aggInCorso = false; });
  }
  function oraTxt(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  setInterval(aggiornaGiroSilenzioso, 180000);
  function leggiCampiCache() { try { return JSON.parse(localStorage.getItem('rds_campi')) || []; } catch (e) { return []; } }

  /* ---------- scheda ---------- */
  var CFG_DEF = { minSol: 2, posizioni: ['Palifica', 'Facciata edificio', 'Pozzetto', 'Locali tecnici'], esiti: ['Fattibile', 'Fattibile con opere civili', 'Non fattibile'],
    tipologie: ['Scavo', 'IRU', 'Scavo + IRU', 'OL Espletabile', 'OL non espletabile', 'Rinuncia Cliente'], minFotoSol: 3 };
  function cfg() {
    var c = null; try { c = JSON.parse(localStorage.getItem('rds_cfg')); } catch (e) { c = null; }
    return Object.assign({}, CFG_DEF, c || {}, (S.giro && S.giro.cfg) || {});
  }
  function campiCfg() { return S.giro && S.giro.campi && S.giro.campi.length ? S.giro.campi : leggiCampiCache(); }
  /* "Tipo di intervento" e "Scavi in proprietà privata" ora si compilano dentro ogni soluzione: nella prima parte della scheda non compaiono più
     (restano nel foglio Campi scheda solo per la colonna del registro, che l'app riempie con i valori delle soluzioni). Aggiunto il numero di UI. */
  var CAMPI_NELLE_SOL = { tipo_intervento: 1, scavi_pp: 1 };
  function campiPrima() {
    var l = campiCfg().filter(function (cf) { return !CAMPI_NELLE_SOL[cf.k]; });
    if (!l.some(function (cf) { return cf.k === 'ui'; })) {
      var ks = l.map(function (cf) { return cf.k; }), i = ks.indexOf('civico_reale'); if (i < 0) i = ks.indexOf('civico_diverso');
      l.splice(i + 1, 0, { k: 'ui', label: 'Numero di unità immobiliari (UI)', tipo: 'numero', obb: true, colonna: '', mostraSe: '', opzioni: [] });
    }
    return l;
  }
  function solCompilata(s) { return !!(s.tipo || s.iruDi || s.pos || s.fea || s.roe || s.cno || s.scavoPP || s.roeDiv || s.scavoPrev || s.int); }
  function effPP(s) { return s.scavoPP || ''; }
  function sincScavi() {            // "scavi in proprietà privata" della scheda = Sì se almeno una soluzione lo prevede
    var b = S.bozza, att = b.sol.filter(solCompilata);
    b.risposte.scavi_pp = att.some(function (s) { return effPP(s) === 'Sì'; }) ? 'Sì' : (att.length && att.every(function (s) { return effPP(s) === 'No'; }) ? 'No' : '');
  }

  function apriScheda(id) {
    var t = S.giro.tappe.filter(function (x) { return x.id === id; })[0];
    if (!t) return;
    S.stop = t; S.ppVerbale = false;
    (function () { var k = 'rds_posap_' + t.id + '_' + isoData(new Date()); if (!localStorage.getItem(k)) { try { localStorage.setItem(k, '1'); } catch (e) { /* ignora */ } registraPos('Apertura tappa', t); } })();
    if (!S.ppAgg) { S.ppAgg = true; api('ppTesti').then(function (j) { if (j.testi) Dich.salvaTesti(j.testi); }).catch(function () { /* usa i testi già presenti */ }); }
    dbGet('bozze', id).then(function (b) {
      S.bozza = b || { id: id, esito: 'Completato', risposte: {}, sol: [], foto: [], video: [] };
      if (!S.bozza.video) S.bozza.video = [];
      S.bozza.sol = S.bozza.sol || [];
      if (!stopChiusa(t)) { while (S.bozza.sol.length < minSolEff(S.bozza)) nuovaSol(); }
      sincScavi();
      mostraScheda();
    });
  }
  function puoModificare(t) { var e = S.esiti[t.id]; return !!(e && e.bozza && !S.inCoda[t.id] && !(S.bozza && S.bozza.modifica)); }
  function modificaChiusa() {
    var t = S.stop, e = S.esiti[t.id]; if (!e || !e.bozza) return;
    dialogo2('Modificare la scheda?', 'La scheda è già stata inviata. Se la modifichi, l\'ufficio riceverà una nuova scheda segnata come MODIFICATA e la precedente risulterà sostituita.', 'Sì, modifica', 'Annulla').then(function (r) {
      if (r !== 0) return;
      var z = e.bozza, b = { id: t.id, esito: z.esito, risposte: z.risposte || {}, sol: z.sol || [], foto: z.foto || [], video: [], coord: z.coord || {}, np: z.np || {}, pp: z.pp || null, noSol2: !!z.noSol2, fotoNonMod: !!z.fotoNonMod, motivo: z.motivo || '',
        modifica: { rev: (e.rev || 0) + 1, precedente: e.creato, codicePrec: e.codice } };
      S.bozza = b; dbPut('bozze', b).then(function () { sincScavi(); mostraScheda(); });
    });
  }
  function nuovaSol() {
    var n = S.bozza.sol.reduce(function (m, x) { return Math.max(m, x.id); }, 0) + 1;
    S.bozza.sol.push({ id: n, tipo: '', pos: '', roe: '', roeDiv: '', cno: '', fea: '', scavoPrev: '', scavo: '', scavoPP: '', iru: '', iruDi: '', cestello: '', scala: '', multi: '', vicini: '', lavCli: '', int: '', note: '' });
  }
  var salvaBozzaDebounced = (function () { var tm; return function () { clearTimeout(tm); tm = setTimeout(function () { if (S.bozza) dbPut('bozze', S.bozza); }, 400); }; })();

  function campoVisibile(cf) {
    if (!cf.mostraSe) return true;
    var m = cf.mostraSe.split('='); if (m.length !== 2) return true;
    return String(S.bozza.risposte[m[0].trim()] || '') === m[1].trim();
  }

  function htmlCampo(cf) {
    var v = S.bozza.risposte[cf.k];
    var h = '<div data-campo="' + esc(cf.k) + '"><label class="etic">' + esc(cf.label) + (cf.obb ? ' <span class="obb">*</span>' : '') + '</label>';
    if (cf.tipo === 'sino' || cf.tipo === 'sinona') {
      var opz = cf.tipo === 'sino' ? ['Sì', 'No'] : ['Sì', 'No', 'N.A.'];
      h += '<div class="seg">' + opz.map(function (o) { return '<button type="button" data-k="' + esc(cf.k) + '" data-v="' + o + '" class="' + (v === o ? 'on' : '') + '">' + o + '</button>'; }).join('') + '</div>';
    } else if (cf.tipo === 'scelta') {
      h += '<select data-k="' + esc(cf.k) + '"><option value="">— scegli —</option>' + cf.opzioni.map(function (o) { return '<option' + (v === o ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('') + '</select>';
    } else if (cf.tipo === 'testolungo') {
      h += '<textarea data-k="' + esc(cf.k) + '">' + esc(v || '') + '</textarea>';
    } else if (cf.tipo === 'numero') {
      h += '<input type="number" inputmode="decimal" data-k="' + esc(cf.k) + '" value="' + esc(v === undefined ? '' : v) + '">';
    } else {
      h += '<input type="text" data-k="' + esc(cf.k) + '" value="' + esc(v || '') + '">';
    }
    return h + '</div>';
  }

  function aggiornaVisibilita() {
    if (typeof disegnaPP === 'function' && app.querySelector('#blocco-pp')) { var gia = !app.querySelector('#blocco-pp').classList.contains('nascosto'); if (gia !== ppVisibile()) disegnaPP(); }
    campiPrima().forEach(function (cf) {
      var el = app.querySelector('[data-campo="' + cf.k + '"]');
      if (el) el.classList.toggle('nascosto', !campoVisibile(cf));
    });
  }



  /* ---- posizione registrata solo in momenti precisi (inizio/fine giornata, apertura e chiusura di una tappa) ---- */
  var POS_KEY = 'rds_pos';
  function posCoda() { try { return JSON.parse(localStorage.getItem(POS_KEY)) || []; } catch (e) { return []; } }
  function posSalva(c) { try { localStorage.setItem(POS_KEY, JSON.stringify(c.slice(-300))); } catch (e) { /* ignora */ } }
  function inviaPos() {
    var c = posCoda();
    if (!c.length || !navigator.onLine || !S.sess || !configurata() || S.posInvio) return Promise.resolve();
    S.posInvio = true;
    var lotto = c.slice(0, 40);
    return api('pos', { eventi: lotto }).then(function () {
      var fatti = {}; lotto.forEach(function (x) { fatti[x.id] = 1; });
      posSalva(posCoda().filter(function (x) { return !fatti[x.id]; }));
    }).catch(function () { /* riprova al prossimo invio */ }).then(function () { S.posInvio = false; });
  }
  function registraPos(ev, t, ts) {
    if (ext()) return;
    var e = { id: uuid(), ev: ev, sopr: t ? t.id : '', ts: ts || new Date().toISOString() };
    Dich.gps().then(function (g) { if (g) { e.lat = g.lat; e.lon = g.lon; e.acc = g.acc; } }).catch(function () { /* senza posizione */ })
      .then(function () { var c = posCoda(); c.push(e); posSalva(c); return inviaPos(); });
  }
  function giornata() { try { return JSON.parse(localStorage.getItem('rds_gg_' + isoData(new Date()))) || {}; } catch (e) { return {}; } }
  function oraBreve(iso) { var d = new Date(iso); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function avvisoServer() {
    var n = posCoda().length;
    return (S.srvVecchio ? '<div class="errore" style="margin-top:8px">Il server non è aggiornato: la timbratura NON arriva al foglio ore. Avvisa l\'ufficio.</div>' : '') +
      (n ? '<div class="muto" style="margin-top:6px;color:var(--arancio)">⏳ ' + n + (n === 1 ? ' timbratura/evento' : ' timbrature/eventi') + ' da inviare: partono appena c\'è connessione.</div>' : '');
  }
  function htmlGiornata() {
    var g = giornata();
    if (!g.inizio) return '<div class="card"><h2 style="margin:0 0 6px">Timbratura</h2><button type="button" class="btn verde grande" id="gg-inizio">▶ Timbra entrata</button>' +
      '<div class="muto" style="margin-top:8px">Dopo la timbratura vedi il giro. Da quel momento, e fino alla timbratura di uscita, l\'app registra la tua posizione ogni pochi minuti finché è aperta. ' +
      'Fuori dall\'orario timbrato non viene registrato nulla. Informativa completa in ufficio.</div>' + avvisoServer() + '</div>';
    if (!g.fine) {
      var n = trkCoda().length;
      return '<div class="card"><div class="riga"><div style="flex:1"><b>Entrata timbrata alle ' + oraBreve(g.inizio) + '</b>' +
        '<div class="muto">📍 Tracciamento attivo' + (S.trkOk === false ? ' · <b style="color:var(--rosso)">posizione non disponibile: controlla i permessi</b>' : '') + (n ? ' · ' + n + ' punti da inviare' : '') + '</div></div>' +
        '<button type="button" class="btn rosso" id="gg-fine">■ Timbra uscita</button></div>' + avvisoServer() + '</div>';
    }
    return '<div class="card fatta"><b>Giornata conclusa</b> · dalle ' + oraBreve(g.inizio) + ' alle ' + oraBreve(g.fine) + avvisoServer() + '</div>';
  }
  function salvaGiornata(g) { try { localStorage.setItem('rds_gg_' + isoData(new Date()), JSON.stringify(g)); } catch (e) { /* ignora */ } }
  function timbraEntrata() {
    var g = giornata(); if (g.inizio) return;
    g.inizio = new Date().toISOString(); salvaGiornata(g);
    registraPos('Inizio giornata'); trkAvvia(); mostraGiro(); toast('Entrata timbrata. Buon lavoro!');
  }
  function timbraUscita() {
    var g = giornata(); if (!g.inizio || g.fine) return;
    var aperte = S.giro ? S.giro.tappe.filter(function (t) { return !stopChiusa(t); }).length : 0;
    var msg = aperte ? 'Hai ancora ' + aperte + (aperte === 1 ? ' scheda' : ' schede') + ' non chiusa/e. Timbrare comunque l\'uscita?' : 'Timbrare l\'uscita e concludere la giornata?';
    dialogo2('Timbrare l\'uscita?', msg, 'Sì, timbra uscita', 'Annulla').then(function (r) {
      if (r !== 0) return;
      var g2 = giornata(); if (!g2.inizio || g2.fine) return;
      try { trkCampiona(); } catch (e) { /* ignora */ }
      g2.fine = new Date().toISOString(); salvaGiornata(g2);
      try { registraPos('Fine giornata'); } catch (e) { /* ignora */ }
      try { trkFerma(); } catch (e) { /* ignora */ }
      setTimeout(inviaTraccia, 1500); mostraGiro(); toast('Uscita timbrata. A domani!');
    });
  }

  /* ---- tracciamento GPS tra entrata e uscita: un punto ogni pochi minuti, solo con l'app aperta ---- */
  var TRK_KEY = 'rds_trk', TRK_MS = 3 * 60000;
  function trkCoda() { try { return JSON.parse(localStorage.getItem(TRK_KEY)) || []; } catch (e) { return []; } }
  function trkSalva(c) { try { localStorage.setItem(TRK_KEY, JSON.stringify(c.slice(-600))); } catch (e) { /* ignora */ } }
  function trkAttivo() { var g = giornata(); return !ext() && !!g.inizio && !g.fine && !!S.sess; }
  function trkCampiona() {
    if (!trkAttivo() || S.trkBusy || !navigator.geolocation) return;
    S.trkBusy = true;
    navigator.geolocation.getCurrentPosition(function (p) {
      S.trkBusy = false; S.trkOk = true; S.trkUlt = Date.now();
      var c = trkCoda(); c.push({ id: uuid(), ts: new Date().toISOString(), lat: Math.round(p.coords.latitude * 1e6) / 1e6, lon: Math.round(p.coords.longitude * 1e6) / 1e6, acc: Math.round(p.coords.accuracy) });
      trkSalva(c); if (c.length >= 5) inviaTraccia();
    }, function () { S.trkBusy = false; S.trkOk = false; }, { enableHighAccuracy: false, maximumAge: 60000, timeout: 25000 });
  }
  function trkAvvia() { trkRiprendi(); trkCampiona(); }
  function trkRiprendi() {
    if (trkAttivo()) {
      if (!S.trkTimer) {
        S.trkTimer = setInterval(trkCampiona, TRK_MS);
        document.addEventListener('visibilitychange', function () { if (!document.hidden && trkAttivo() && (!S.trkUlt || Date.now() - S.trkUlt > 60000)) trkCampiona(); });
      }
      if (!S.trkUlt) trkCampiona();
    } else trkFerma();
  }
  function trkFerma() { if (S.trkTimer) { clearInterval(S.trkTimer); S.trkTimer = null; } }
  function inviaTraccia() {
    var c = trkCoda();
    if (!c.length || !navigator.onLine || !S.sess || !configurata() || S.trkInvio) return Promise.resolve();
    S.trkInvio = true;
    var lotto = c.slice(0, 50);
    return api('traccia', { punti: lotto }).then(function () {
      var fatti = {}; lotto.forEach(function (x) { fatti[x.id] = 1; });
      trkSalva(trkCoda().filter(function (x) { return !fatti[x.id]; }));
    }).catch(function () { /* riprova al prossimo invio */ }).then(function () { S.trkInvio = false; });
  }

  /* ---- sincronizza con il server (app reinstallata, altro telefono) e gestisce l'uscita dimenticata ---- */
  function sincTimbratura() {
    if (ext() || !navigator.onLine || !S.sess || !configurata()) return;
    api('timbraStato').then(function (j) {
      var g = giornata();
      if (j.oggi && j.oggi.inizio && !g.inizio) { g.inizio = j.oggi.inizio; if (j.oggi.fine) g.fine = j.oggi.fine; salvaGiornata(g); }
      else if (j.oggi && j.oggi.fine && !g.fine) { g.fine = j.oggi.fine; salvaGiornata(g); }
      // uscita timbrata nell'app ma mai arrivata al server: si rimanda con l'ora vera
      if (g.inizio && g.fine && j.oggi && j.oggi.inizio && !j.oggi.fine && !S.reinvioFine) { S.reinvioFine = true; registraPos('Fine giornata', null, g.fine); }
      var ap = j.aperta || null;
      if (ap) {
        var gl = null; try { gl = JSON.parse(localStorage.getItem('rds_gg_' + ap.data)); } catch (e) { gl = null; }
        if (gl && gl.fine && !S.recuperoAp) {
          S.recuperoAp = true; var d = new Date(gl.fine);
          api('timbraCorreggi', { data: ap.data, ora: pad(d.getHours()) + ':' + pad(d.getMinutes()), motivo: 'Uscita timbrata nell\'app, recuperata automaticamente' })
            .then(function () { S.aperta = null; if (!S.stop && $('#agg')) mostraGiro(); }).catch(function () { /* resta la richiesta manuale */ });
        }
      }
      if (JSON.stringify(ap) !== JSON.stringify(S.aperta)) { S.aperta = ap; if (!S.stop && $('#agg')) mostraGiro(); }
      else if (j.oggi && !S.stop && $('#agg') && ((j.oggi.inizio && !g.inizio) || false)) mostraGiro();
    }).catch(function (e) {
      if (e && /sconosciuta/i.test(e.message || '')) { if (!S.srvVecchio) { S.srvVecchio = true; if (!S.stop && $('#agg')) mostraGiro(); } }
      /* senza rete: vale lo stato locale */
    });
  }
  function htmlAperta() {
    var a = S.aperta, d = new Date(a.data + 'T12:00:00');
    return '<div class="card" style="border-left:4px solid var(--rosso)"><b>Uscita non timbrata</b><div class="muto">Il ' + d.getDate() + '/' + (d.getMonth() + 1) + ' hai timbrato l\'entrata alle ' + oraBreve(a.inizio) + ' ma non l\'uscita. A che ora hai finito?</div>' +
      '<div class="riga" style="margin-top:8px"><input type="time" id="ap-ora" value="18:00" style="flex:1"><button type="button" class="btn" id="ap-invia">Invia</button></div>' +
      '<input type="text" id="ap-motivo" placeholder="Motivo (es. batteria scarica, dimenticanza)" style="margin-top:6px;width:100%"><div class="muto">L\'ufficio controllerà l\'orario.</div></div>';
  }
  function correggiUscita() {
    var ora = ($('#ap-ora').value || '').trim(), motivo = ($('#ap-motivo').value || '').trim();
    if (!/^\d{2}:\d{2}$/.test(ora)) { toast('Indica l\'ora di uscita'); return; }
    if (!motivo) { toast('Scrivi il motivo'); return; }
    api('timbraCorreggi', { data: S.aperta.data, ora: ora, motivo: motivo }).then(function () { S.aperta = null; S.recuperoAp = true; toast('Inviato all\'ufficio'); mostraGiro(); })
      .catch(function (e) { toast('Non inviato: ' + e.message); var m = $('#ap-motivo'); if (m && m.parentNode) { var x = document.createElement('div'); x.className = 'errore'; x.textContent = 'Non inviato: ' + e.message; m.parentNode.appendChild(x); } });
  }

  /* ---------- impresa esterna (es. AGS): vede tutti i propri OLO e si studia il giro da sola ---------- */
  function mgChiave() { return 'rds_mg_' + isoData(new Date()) + '_' + (S.sess ? S.sess.email : ''); }
  function mgGet() { try { return JSON.parse(localStorage.getItem(mgChiave())) || []; } catch (e) { return []; } }
  function mgSet(a) { try { localStorage.setItem(mgChiave(), JSON.stringify(a)); } catch (e) { /* ignora */ } }
  function cardEsterna(t, k, tot) {
    var chiusa = stopChiusa(t), inCoda = !!S.inCoda[t.id], scelta = k >= 0, altrui = !!(t.presa && !t.presa.mia) && !chiusa;
    return '<div class="card' + (chiusa ? ' fatta' : '') + '" data-q="' + esc((t.olo + ' ' + t.comune + ' ' + t.indirizzo + ' ' + t.cliente + ' ' + t.soc).toLowerCase()) + '" data-com="' + esc(String(t.comune).toLowerCase()) + '">' +
      '<div class="riga">' + (scelta ? '<div class="num">' + (k + 1) + '</div>' : chiusa ? '<div class="num">✓</div>' : '') +
      '<div style="flex:1;min-width:0"><div class="titolo">' + esc(t.olo) + '</div><div class="muto">' + esc(t.comune) + ' · ' + esc(t.indirizzo) + (t.cliente ? ' · ' + esc(t.cliente) : '') + '</div><div class="muto">' + esc(t.soc) + '</div></div>' +
      (scelta ? '<div class="azioni" style="margin:0"><button type="button" class="btn sec" data-mg="su:' + esc(t.id) + '"' + (k === 0 ? ' disabled' : '') + '>▲</button><button type="button" class="btn sec" data-mg="giu:' + esc(t.id) + '"' + (k === tot - 1 ? ' disabled' : '') + '>▼</button><button type="button" class="btn sec" data-mg="del:' + esc(t.id) + '">✕</button></div>' : '') + '</div>' +
      '<div style="margin-top:6px">' + (t.giorni !== undefined && !chiusa ? '<span class="tag ' + (t.giorni >= 4 ? 'scaduto' : t.giorni >= 3 ? 'urgente' : '') + '">in attesa da ' + t.giorni + ' gg</span>' : '') +
      (altrui ? '<span class="tag giallo">In carico a ' + esc(t.presa.da) + '</span>' : '') + (scelta ? '<span class="tag verde">preso da te</span>' : '') +
      (inCoda ? '<span class="tag giallo">In invio</span>' : (chiusa ? '<span class="tag verde">' + esc(t.inviata || t.stato) + '</span>' : '')) + '</div>' +
      (t.noteUfficio ? '<div class="muto" style="margin-top:6px">📝 ' + esc(t.noteUfficio) + '</div>' : '') + htmlInfo(t) +
      '<div class="azioni">' + (!chiusa && !scelta && !altrui ? '<button type="button" class="btn sec flex" data-mg="add:' + esc(t.id) + '">＋ Nel mio giro</button>' : '') +
      '<a class="btn sec flex" target="_blank" rel="noopener" href="' + urlNavigaTappa(t) + '">🧭 Naviga</a>' + tastiChiama(t.tel, 'btn sec flex') +
      '<button class="btn flex' + (chiusa ? ' sec' : '') + '" data-id="' + esc(t.id) + '"' + (altrui ? ' disabled' : '') + '>' + (chiusa ? (S.esiti[t.id] ? '💬 Reinvia / Rivedi' : 'Rivedi') : 'Compila scheda') + '</button></div></div>';
  }
  function htmlEsterno(tappe) {
    var perId = {}; tappe.forEach(function (t) { perId[t.id] = t; });
    var mg = mgGet().filter(function (id) { var t = perId[id]; return t && !stopChiusa(t) && !(t.presa && !t.presa.mia); });      // quelli presi da un collega escono dal mio giro
    var aperte = tappe.filter(function (t) { return !stopChiusa(t); }), chiuse = tappe.filter(stopChiusa);
    var html = '<div class="info"><b>' + aperte.length + ' sopralluoghi da fare</b>' + (chiuse.length ? ' · ' + chiuse.length + ' chiusi oggi' : '') + '<br>Scegli tu quali fare oggi con “＋ Nel mio giro” e mettili nell\'ordine che preferisci.</div>';
    html += '<h2 class="sez">Il mio giro di oggi (' + mg.length + ')</h2>';
    if (!mg.length) html += '<div class="muto">Nessuna tappa scelta.</div>';
    else {
      var nav = urlNavigaGiro(mg.map(function (id) { return perId[id]; }));
      if (nav) html += '<a class="btn grande sec" style="margin-bottom:10px" target="_blank" rel="noopener" href="' + nav + '">🧭 Naviga il mio giro</a>';
      mg.forEach(function (id, k) { html += cardEsterna(perId[id], k, mg.length); });
    }
    html += '<h2 class="sez">Tutti i miei sopralluoghi</h2><input type="text" id="filtro" placeholder="Cerca OLO, comune, indirizzo, cliente…" value="' + esc(S.filtro || '') + '">';
    var gruppi = {}, inMg = {}; mg.forEach(function (id) { inMg[id] = 1; });
    aperte.filter(function (t) { return !inMg[t.id]; }).forEach(function (t) { var c = String(t.comune || '—'); (gruppi[c] = gruppi[c] || []).push(t); });
    Object.keys(gruppi).sort(function (a, b) { return Math.max.apply(null, gruppi[b].map(function (t) { return t.giorni || 0; })) - Math.max.apply(null, gruppi[a].map(function (t) { return t.giorni || 0; })) || a.localeCompare(b); })
      .forEach(function (c) {
        html += '<h3 class="sez" style="font-size:15px" data-grp="' + esc(c.toLowerCase()) + '">' + esc(c) + ' · ' + gruppi[c].length + '</h3>';
        gruppi[c].sort(function (a, b) { return (b.giorni || 0) - (a.giorni || 0); }).forEach(function (t) { html += cardEsterna(t, -1, 0); });
      });
    if (chiuse.length) { html += '<h2 class="sez">Chiusi oggi</h2>'; chiuse.forEach(function (t) { html += cardEsterna(t, -1, 0); }); }
    return html;
  }
  function filtraEsterno() {
    var q = ($('#filtro').value || '').trim().toLowerCase(); S.filtro = q;
    var visibili = {};
    app.querySelectorAll('.card[data-q]').forEach(function (c) { var ok = !q || c.getAttribute('data-q').indexOf(q) >= 0; if (c.querySelector('[data-mg^="su:"]')) ok = true; c.style.display = ok ? '' : 'none'; if (ok) visibili[c.getAttribute('data-com')] = 1; });
    app.querySelectorAll('[data-grp]').forEach(function (h) { h.style.display = !q || visibili[h.getAttribute('data-grp')] ? '' : 'none'; });
  }
  function bindEsterno() {
    var f = $('#filtro'); if (f) { f.oninput = filtraEsterno; if (S.filtro) filtraEsterno(); }
    app.querySelectorAll('button[data-mg]').forEach(function (b) {
      b.onclick = function () {
        var p = b.getAttribute('data-mg').split(':'), az = p[0], id = p.slice(1).join(':'), mg = mgGet(), i = mg.indexOf(id);
        var tp = S.giro && S.giro.tappe.filter(function (x) { return x.id === id; })[0];
        if (az === 'add' && i < 0) {                                              // presa in carico: serve la connessione, così i colleghi la vedono subito
          if (!navigator.onLine) { toast('Serve la connessione per prendere in carico'); return; }
          b.disabled = true;
          api('prendi', { id: id }).then(function () { if (tp) tp.presa = { da: S.sess.nome, mia: true }; mg.push(id); mgSet(mg); mostraGiro(); })
            .catch(function (e) { toast(e.message); if (e.auth) esci(); else caricaGiro(true); });
          return;
        }
        if (az === 'del' && i >= 0) { mg.splice(i, 1); if (tp) tp.presa = null; if (navigator.onLine) api('rilascia', { id: id }).catch(function () { /* resta occupato fino a domani */ }); }
        else if (az === 'su' && i > 0) { mg[i] = mg[i - 1]; mg[i - 1] = id; }
        else if (az === 'giu' && i >= 0 && i < mg.length - 1) { mg[i] = mg[i + 1]; mg[i + 1] = id; }
        mgSet(mg); mostraGiro();
      };
    });
  }

  /* ---------- ferie, permessi, malattia ---------- */
  function dataIt(iso) { var p = String(iso).split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : iso; }
  function mostraAssenze() {
    S.stop = null; clearInterval(S.timer);
    var oggi = isoData(new Date());
    app.innerHTML =
      '<div class="barra"><button class="btn-icona" id="as-indietro">◀</button><div style="flex:1"><h1>Ferie e permessi</h1><div class="sotto">' + esc(S.sess.nome) + '</div></div></div>' +
      '<div class="contenuto"><div class="card"><b>Nuova richiesta</b>' +
      '<label class="etic">Tipo</label><select id="as-tipo"><option>Ferie</option><option>Permesso</option><option>Malattia</option><option>Altro</option></select>' +
      '<label class="etic">Dal</label><input type="date" id="as-dal" value="' + oggi + '">' +
      '<label class="etic" id="as-al-e">Al</label><input type="date" id="as-al" value="' + oggi + '">' +
      '<div id="as-ore-b" style="display:none"><label class="etic">Quante ore di permesso? (es. 2 oppure 1.5)</label><input type="number" id="as-ore" step="0.5" min="0.5" max="12" inputmode="decimal"></div>' +
      '<label class="etic">Note (facoltative)</label><input type="text" id="as-note" maxlength="200">' +
      '<div class="azioni"><button type="button" class="btn flex" id="as-invia">Invia richiesta</button></div><div id="as-err" class="errore" style="display:none"></div></div>' +
      '<h2 class="sez">Le mie richieste</h2><div id="as-lista" class="muto">Caricamento…</div></div>';
    $('#as-indietro').onclick = mostraGiro;
    $('#as-tipo').onchange = function () { var p = $('#as-tipo').value === 'Permesso'; $('#as-ore-b').style.display = p ? '' : 'none'; };
    $('#as-invia').onclick = function () {
      var e = $('#as-err'), tipo = $('#as-tipo').value, dal = $('#as-dal').value, al = $('#as-al').value, ore = $('#as-ore').value;
      e.style.display = 'none';
      var err = !dal || !al ? 'Indica le date.' : al < dal ? 'La data di fine è prima di quella di inizio.' : '';
      if (!err && tipo === 'Permesso' && ore !== '' && !(Number(ore) > 0 && Number(ore) <= 12)) err = 'Ore non valide.';
      if (err) { e.textContent = err; e.style.display = ''; return; }
      if (!navigator.onLine) { e.textContent = 'Serve la connessione per inviare la richiesta.'; e.style.display = ''; return; }
      $('#as-invia').disabled = true;
      api('assenzaRichiedi', { tipo: tipo, dal: dal, al: al, ore: tipo === 'Permesso' ? ore : '', note: $('#as-note').value }).then(function () { toast('Richiesta inviata'); mostraAssenze(); })
        .catch(function (x) { $('#as-invia').disabled = false; e.textContent = x.message; e.style.display = ''; });
    };
    if (!navigator.onLine) { $('#as-lista').textContent = 'Sei offline: le richieste non sono disponibili.'; return; }
    api('assenzeLista').then(function (j) {
      var l = j.assenze || [];
      if (!l.length) { $('#as-lista').textContent = 'Nessuna richiesta.'; return; }
      $('#as-lista').innerHTML = l.map(function (a) {
        var cl = a.stato === 'Approvata' ? 'verde' : a.stato === 'Rifiutata' ? 'scaduto' : a.stato === 'Annullata' ? '' : 'giallo';
        return '<div class="card"><div class="riga"><div style="flex:1"><b>' + esc(a.tipo) + '</b> · ' + dataIt(a.dal) + (a.al !== a.dal ? ' → ' + dataIt(a.al) : '') + (a.ore ? ' · ' + a.ore + ' h' : '') +
          '<div><span class="tag ' + cl + '">' + esc(a.stato) + '</span></div>' + (a.noteUfficio ? '<div class="muto">Ufficio: ' + esc(a.noteUfficio) + '</div>' : '') + '</div>' +
          (a.stato === 'Richiesta' ? '<button type="button" class="btn sec" data-an="' + esc(a.id) + '">Annulla</button>' : '') + '</div></div>';
      }).join('');
      $('#as-lista').querySelectorAll('button[data-an]').forEach(function (b) {
        b.onclick = function () { if (!confirm('Annullare la richiesta?')) return; api('assenzaAnnulla', { id: b.getAttribute('data-an') }).then(mostraAssenze).catch(function (x) { toast(x.message); }); };
      });
    }).catch(function (x) { if (x.auth) { esci(); return; } $('#as-lista').textContent = 'Non riesco a caricare le richieste: ' + x.message; });
  }

  /* ---- dichiarazione del cliente (scavi in proprietà privata) ---- */
  function ppVisibile() { var b = S.bozza; return !!b && b.esito === 'Completato' && !!b.risposte && b.risposte.scavi_pp === 'Sì'; }
  function ppDati(t, nome) { return { nome: nome || t.cliente || '', indirizzo: t.indirizzo, comune: t.comune, olo: t.olo, soc: t.soc }; }
  function waNumero(n) {
    var c = String(n).replace(/[^\d+]/g, '');
    if (c.indexOf('+') === 0) return c.slice(1);
    if (c.indexOf('00') === 0) return c.slice(2);
    if (c.length === 10 && c.charAt(0) === '3') return '39' + c;
    if (c.charAt(0) === '0') return '39' + c;
    return c;
  }
  function ppSincronizza() {          // la scelta del cliente riempie "Cliente accetta" della checklist
    var b = S.bozza, p = b && b.pp;
    if (!p || !p.scelta) return;
    b.risposte.cliente_accetta = p.scelta === 'Accetta' ? 'Sì' : 'No';
  }
  function htmlPP(t, b, chiusa) {
    var p = b.pp, h = '<h2 class="sez">Dichiarazione del cliente – proprietà privata <span class="obb">*</span></h2>';
    var scelta = function (v) { return v === 'Non accetta' ? '<b style="color:var(--rosso)">NON ACCETTA</b>' : '<b style="color:var(--verde)">ACCETTA</b>'; };
    if (S.ppVerbale && !p) {
      return h + '<div class="card"><div class="info">Prova più debole: la dichiarazione è solo tua. Usala solo se il cliente non può firmare né aprire il link.</div>' +
        '<label class="etic">Cosa ha dichiarato il cliente?</label><div class="seg" id="ppv-sc"><button type="button" data-v="Accetta">ACCETTA</button><button type="button" data-v="Non accetta">NON ACCETTA</button></div>' +
        '<label class="etic">Motivo per cui non c\'è la firma <span class="obb">*</span></label><textarea id="ppv-motivo" placeholder="es. cliente al telefono, senza WhatsApp; rifiuta di firmare…"></textarea>' +
        '<div class="azioni"><button type="button" class="btn sec flex" data-pp="annulla">Annulla</button><button type="button" class="btn flex" data-pp="verbale-salva">Salva</button></div><div id="ppv-err"></div></div>';
    }
    if (!p) {
      var nn = numeriTel(t.tel);
      return h + '<div class="info">È obbligatorio lasciare una traccia della scelta del cliente sugli scavi in proprietà privata. Come l\'hai raccolta?</div>' +
        '<div class="azioni" style="flex-direction:column">' +
        '<button type="button" class="btn grande" data-pp="persona"' + (chiusa ? ' disabled' : '') + '>✍ Il cliente firma qui, adesso</button>' +
        (nn.length ? nn.map(function (n) { return '<button type="button" class="btn grande" data-pp="link" data-n="' + esc(n) + '"' + (chiusa ? ' disabled' : '') + '>📲 Invia il link su WhatsApp' + (nn.length > 1 ? ' · ' + esc(n.slice(-4)) : '') + '</button>'; }).join('')
          : '<div class="errore">Manca il telefono del cliente: non posso inviare il link.</div>') +
        '<button type="button" class="btn sec grande" data-pp="verbale"' + (chiusa ? ' disabled' : '') + '>🗣 Solo verbale (senza firma)</button></div>';
    }
    var corpo;
    if (p.modalita === 'Di persona') corpo = '<div class="ok-box" style="font-size:16px">✓ Firmata di persona</div><div>' + esc(p.nome) + ' · ' + scelta(p.scelta) + '</div><div class="muto">' + esc(p.dataOra || '') + (p.gps ? ' · posizione registrata' : ' · posizione non disponibile') + '</div>';
    else if (p.modalita === 'A distanza') {
      var st = p.stato || 'In attesa';
      corpo = '<div class="' + (st === 'Firmata' ? 'ok-box' : 'info') + '" style="font-size:16px">' + (st === 'Firmata' ? '✓ Il cliente ha firmato' : st === 'Scaduto' ? '⚠ Link scaduto' : '⏳ Link inviato, in attesa del cliente') + '</div>' +
        (p.scelta ? '<div>' + esc(p.firmatario || '') + ' · ' + scelta(p.scelta) + '</div>' : '') +
        '<div class="azioni"><button type="button" class="btn sec flex" data-pp="stato">↻ Controlla stato</button>' + (st !== 'Firmata' ? '<button type="button" class="btn sec flex" data-pp="reinvia">📲 Reinvia</button>' : '') + '</div>' +
        (st !== 'Firmata' ? '<div class="muto" style="margin-top:6px">Puoi concludere il sopralluogo anche se il cliente non ha ancora firmato: l\'ufficio vedrà “in attesa” e non chiuderà la pratica come rinuncia.</div>' : '');
    } else corpo = '<div class="info" style="border-left:4px solid var(--arancio)"><b>⚠ Solo verbale</b> – ' + scelta(p.scelta) + '<br>' + esc(p.motivo || '') + '</div>';
    return h + '<div class="card">' + corpo + (chiusa ? '' : '<div class="azioni"><button type="button" class="btn sec flex" data-pp="reset">Cambia modalità</button></div>') + '</div>';
  }
  function disegnaPP() {
    var el = $('#blocco-pp'); if (!el) return;
    var vis = ppVisibile();
    el.classList.toggle('nascosto', !vis);
    if (!vis) return;
    el.innerHTML = htmlPP(S.stop, S.bozza, stopChiusa(S.stop));
    el.querySelectorAll('[data-pp]').forEach(function (x) { x.onclick = function () { azionePP(x.dataset.pp, x); }; });
    var sc = el.querySelector('#ppv-sc');
    if (sc) sc.querySelectorAll('button').forEach(function (x) { x.onclick = function () { sc.dataset.v = x.dataset.v; sc.querySelectorAll('button').forEach(function (y) { y.classList.toggle('on', y === x); }); }; });
  }
  function aggiornaCampiPP() {          // cambia la risposta "Cliente accetta" mostrata
    var b = S.bozza;
    app.querySelectorAll('.seg button[data-k="cliente_accetta"]').forEach(function (x) { x.classList.toggle('on', b.risposte.cliente_accetta === x.dataset.v); });
  }
  function azionePP(a, el) {
    var b = S.bozza, t = S.stop;
    if (a === 'persona') return apriFirmaPP();
    if (a === 'verbale') { S.ppVerbale = true; return disegnaPP(); }
    if (a === 'annulla') { S.ppVerbale = false; return disegnaPP(); }
    if (a === 'verbale-salva') {
      var v = ($('#ppv-sc') || {}).dataset ? $('#ppv-sc').dataset.v : '', mot = ($('#ppv-motivo') || {}).value || '';
      if (!v || !mot.trim()) { $('#ppv-err').innerHTML = '<div class="errore">Scegli cosa ha dichiarato il cliente e scrivi il motivo.</div>'; return; }
      b.pp = { modalita: 'Solo verbale', scelta: v, motivo: mot.trim(), ts: new Date().toISOString() };
      S.ppVerbale = false; ppSincronizza(); aggiornaCampiPP(); dbPut('bozze', b); return disegnaPP();
    }
    if (a === 'reset') {
      if (!confirm('Vuoi cambiare modalità? La dichiarazione attuale non verrà usata.')) return;
      b.pp = null; dbPut('bozze', b); return disegnaPP();
    }
    if (a === 'link' || a === 'reinvia') return inviaLinkPP(a === 'link' ? el.dataset.n : (b.pp && b.pp.numero));
    if (a === 'stato') return statoPP();
  }
  function inviaLinkPP(numero) {
    var b = S.bozza, t = S.stop;
    if (!numero) { toast('Numero del cliente mancante'); return; }
    toast('Preparo il link…');
    api('ppCrea', { id: t.id }).then(function (j) {
      var link = new URL('dichiarazione.html?t=' + j.token, location.href).href;
      b.pp = { modalita: 'A distanza', token: j.token, numero: numero, stato: 'In attesa', creato: new Date().toISOString() };
      dbPut('bozze', b); disegnaPP();
      var msg = 'Buongiorno, sono ' + (S.sess ? S.sess.nome : 'il tecnico') + ' di RDS Impianti. Come da nostra telefonata, la prego di aprire questo link per confermare se ACCETTA o NON ACCETTA che l\'infrastruttura in fibra ottica venga predisposta nella sua proprietà privata in ' + t.indirizzo + ', ' + t.comune + '. Richiede un minuto: legga, scelga e firmi con il dito.\n' + link + '\nGrazie.';
      window.open('https://wa.me/' + waNumero(numero) + '?text=' + encodeURIComponent(msg), '_blank');
    }).catch(function (e) { toast('Link non creato: ' + e.message); });
  }
  function statoPP() {
    var b = S.bozza, t = S.stop;
    api('ppStato', { id: t.id }).then(function (j) {
      if (!b.pp || b.pp.modalita !== 'A distanza') return;
      b.pp.stato = j.stato || 'In attesa';
      if (j.stato === 'Firmata') { b.pp.scelta = j.scelta; b.pp.firmatario = j.firmatario; ppSincronizza(); aggiornaCampiPP(); }
      dbPut('bozze', b); disegnaPP(); toast(j.stato === 'Firmata' ? 'Il cliente ha firmato ✓' : 'Ancora in attesa');
    }).catch(function (e) { toast('Controllo non riuscito: ' + e.message); });
  }
  function apriFirmaPP() {
    var t = S.stop, b = S.bozza, tt = Dich.testi(), scelta = '', ov = document.createElement('div');
    ov.className = 'pp-over';
    ov.innerHTML = '<div class="pp-in"><h1 style="font-size:19px;color:#4A4F57;margin:0 0 6px">Dichiarazione del cliente</h1>' +
      '<div class="info">Passa il telefono al cliente: deve leggere, scegliere e firmare.</div>' +
      '<div class="muto">' + esc(Dich.riempi(tt.intro, ppDati(t))) + '</div>' +
      '<label class="etic">Scelta del cliente</label><div class="seg" id="pps"><button type="button" data-v="Accetta">ACCETTA</button><button type="button" data-v="Non accetta">NON ACCETTA</button></div>' +
      '<div class="pp-testo" id="pptesto">Scegli una delle due opzioni per leggere la dichiarazione.</div>' +
      '<label class="etic">Nome e cognome del firmatario <span class="obb">*</span></label><input type="text" id="ppnome" value="' + esc(t.cliente || '') + '">' +
      '<details><summary>Informativa privacy (tocca per leggere)</summary><div class="pp-testo">' + esc(tt.privacy) + '</div></details>' +
      '<label class="chk"><input type="checkbox" id="pppriv"><span>' + esc(tt.consenso_privacy) + '</span></label>' +
      '<label class="etic">Firma con il dito <span class="obb">*</span></label><canvas class="firma" id="ppfirma"></canvas>' +
      '<div class="azioni"><button type="button" class="btn sec" id="ppclear">Cancella firma</button></div><div id="pperr"></div>' +
      '<div class="azioni" style="margin-top:14px"><button type="button" class="btn sec flex" id="ppannulla">Annulla</button><button type="button" class="btn verde flex" id="ppok">✓ Conferma e salva</button></div></div>';
    document.body.appendChild(ov);
    var fm = Dich.firma($('#ppfirma', ov));
    function agg() { var d = ppDati(t, $('#ppnome', ov).value.trim()); $('#pptesto', ov).textContent = scelta ? Dich.testoDichiarazione(tt, scelta, d) + '\n\n' + tt.conferma : 'Scegli una delle due opzioni per leggere la dichiarazione.'; }
    ov.querySelectorAll('#pps button').forEach(function (x) { x.onclick = function () { scelta = x.dataset.v; ov.querySelectorAll('#pps button').forEach(function (y) { y.classList.toggle('on', y === x); }); agg(); }; });
    $('#ppnome', ov).oninput = agg;
    $('#ppclear', ov).onclick = function () { fm.pulisci(); };
    $('#ppannulla', ov).onclick = function () { ov.remove(); };
    $('#ppok', ov).onclick = function () {
      var errs = [], nome = $('#ppnome', ov).value.trim(), er = $('#pperr', ov);
      if (!scelta) errs.push('Scegli ACCETTA oppure NON ACCETTA');
      if (nome.length < 3) errs.push('Scrivi nome e cognome');
      if (!$('#pppriv', ov).checked) errs.push('Conferma di aver letto l\'informativa privacy');
      if (fm.vuota()) errs.push('Firma nello spazio tratteggiato');
      if (errs.length) { er.innerHTML = '<div class="errore">Per continuare:<br>• ' + errs.map(esc).join('<br>• ') + '</div>'; return; }
      var btn = $('#ppok', ov); btn.disabled = true; btn.textContent = 'Salvo…';
      var adesso = new Date(), png = fm.png(), d = ppDati(t, nome), gpsRes = null;
      Dich.gps().then(function (g) { gpsRes = g; return fm.jpeg(); }).then(function (fj) {
        return Dich.pdf({ tt: tt, d: d, scelta: scelta, modalita: 'Di persona (firma sul telefono del tecnico)', dataOra: Dich.dataOra(adesso), raccoltaDa: S.sess ? S.sess.nome : '',
          posizione: gpsRes ? 'GPS ' + gpsRes.lat.toFixed(5) + ', ' + gpsRes.lon.toFixed(5) + ' (±' + Math.round(gpsRes.acc) + ' m)' : 'non disponibile', firmaJpeg: fj });
      }).then(function (pdf) {
        b.pp = { modalita: 'Di persona', scelta: scelta, nome: nome, firmaPng: png, pdf: pdf, gps: gpsRes, ts: adesso.toISOString(), dataOra: Dich.dataOra(adesso) };
        ppSincronizza(); aggiornaCampiPP(); return dbPut('bozze', b);
      }).then(function () { ov.remove(); disegnaPP(); toast('Dichiarazione salvata ✓'); })
        .catch(function (e) { btn.disabled = false; btn.textContent = '✓ Conferma e salva'; er.innerHTML = '<div class="errore">Non riesco a salvare: ' + esc(e && e.message ? e.message : 'errore') + '</div>'; });
    };
  }

  function htmlSel(opz, v) { return '<option value="">— scegli —</option>' + opz.map(function (o) { return '<option' + (v === o ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join(''); }

  function minSolEff(b) { return b.noSol2 ? 1 : cfg().minSol; }
  function conIRU(s) { return s.tipo === 'IRU' || s.tipo === 'Scavo + IRU'; }
  function solPP_(b) { return b.sol.filter(function (z) { return z.scavoPP === 'Sì'; })[0] || null; }   // la dichiarazione del cliente si apre sotto la prima soluzione con scavo in proprietà privata
  function htmlSol(s, i, chiusa) {
    var c = cfg(), id = s.id, b = S.bozza, nf = b.foto.filter(function (f) { return f.sol === id; }).length;
    return '<div class="card sol" data-sol="' + id + '"><div class="riga"><div class="titolo" style="flex:1">Soluzione ' + (i + 1) + '</div>' +
      (chiusa ? '' : '<button class="btn-icona sm" data-delsol="' + id + '" aria-label="Elimina soluzione">🗑</button>') + '</div>' +
      '<div class="sez-sol"><label class="etic">Tipologia della soluzione <span class="obb">*</span></label>' + segSol(id, 'tipo', s.tipo, chiusa, c.tipologie) +
      (conIRU(s) ? '<div class="dom"><label class="etic">IRU su rete di… <span class="obb">*</span></label>' + segSol(id, 'iruDi', s.iruDi, chiusa, ['TIM', 'ENEL', 'TIM + ENEL']) + '</div>' : '') + '</div>' +
      sezSol(1, 'Posizione e ROE',
        '<label class="etic">Posizione <span class="obb">*</span></label><select data-s="' + id + '" data-f="pos">' + htmlSel(c.posizioni, s.pos) + '</select>' +
        '<div class="due"><div><label class="etic">ROE</label><input type="text" data-s="' + id + '" data-f="roe" value="' + esc(s.roe) + '"></div>' +
        '<div><label class="etic">CNO</label><input type="text" data-s="' + id + '" data-f="cno" value="' + esc(s.cno) + '"></div></div>' +
        '<div class="solo-compl"><div class="dom"><label class="etic">Il ROE è diverso da quello indicato da NIO (cambio ROE)? <span class="obb">*</span></label>' + segSol(id, 'roeDiv', s.roeDiv, chiusa) + '</div>' +
        cardObb(OBB_ROE, chiaveRoe(s), b, chiusa) + '</div>' +
        '<label class="etic">Esito fattibilità <span class="obb">*</span></label><select data-s="' + id + '" data-f="fea">' + htmlSel(c.esiti, s.fea) + '</select>') +
      sezSol(2, 'Opere civili',
        domSol(id, 'scavoPrev', 'È previsto uno scavo?', s.scavoPrev, chiusa) +
        (s.scavoPrev === 'Sì' ? '<label class="etic">Dettaglio scavo</label><input type="text" data-s="' + id + '" data-f="scavo" placeholder="es. 15 m su asfalto" value="' + esc(s.scavo) + '">' : '') +
        domSol(id, 'iru', 'È previsto l\'utilizzo di tratte IRU?', s.iru, chiusa)) +
      sezSol(3, 'Scavo in proprietà privata',
        domSol(id, 'scavoPP', 'È previsto scavo in proprietà privata?', s.scavoPP, chiusa) +
        (solPP_(b) === s ? '<div id="blocco-pp" class="nascosto"></div>' : '')) +
      sezSol(4, 'Attrezzature e posa',
        domSol(id, 'cestello', 'È necessario il cestello?', s.cestello, chiusa) +
        domSol(id, 'scala', 'È necessaria la scala alta?', s.scala, chiusa) +
        domSol(id, 'multi', 'È necessario posare il Multifibra?', s.multi, chiusa)) +
      sezSol(5, 'Permessi e lavori a carico del cliente',
        domSol(id, 'vicini', 'È necessario il permesso dei vicini?', s.vicini, chiusa) +
        domSol(id, 'lavCli', 'Sono necessari lavori a carico del cliente?', s.lavCli, chiusa)) +
      sezSol(6, 'Descrizione e foto della soluzione',
        '<label class="etic">Descrizione della soluzione <span class="obb">*</span></label><textarea data-s="' + id + '" data-f="int">' + esc(s.int) + '</textarea>' +
        '<label class="etic">Altro</label><textarea data-s="' + id + '" data-f="note">' + esc(s.note) + '</textarea>' +
        '<div class="box-foto">' + htmlFoto(String(id), 'Foto della soluzione <span class="obb">*</span>', chiusa) +
        '<div class="muto">Almeno ' + c.minFotoSol + ' foto della soluzione (percorso, punti di posa, criticità).</div>' +
        '<div class="cnt-foto ' + (nf >= c.minFotoSol ? 'ok' : '') + '"><b>' + nf + ' foto caricate (minimo ' + c.minFotoSol + ')</b></div></div>' +
        '<div class="box-foto"><label class="etic">Video della soluzione <span class="muto">(facoltativo)</span></label>' +
        (chiusa ? '' : '<div class="azioni"><button type="button" class="btn flex" data-video-new="' + id + '">🎥 Gira video</button><button type="button" class="btn sec flex" data-video-gal="' + id + '">🖼 Galleria</button></div>') +
        '<div data-vgrid="' + id + '"></div><div class="muto">Meglio brevi: 30-60 secondi mostrando percorso e punti di posa. Il video parte quando c\'è rete; i video lunghi possono richiedere qualche minuto.</div></div>') + '</div>';
  }
  /* foto obbligatorie del sopralluogo completato: ognuna ha il suo riquadro, un esempio e la sola fotocamera (niente galleria) */
  var OBB_ROE = { k: 'ROE', titolo: 'Foto del ROE', ese: 'esempi/roe', regola: 'Inquadra tutto il ROE (ripartitore ottico di edificio), aperto e con l\'etichetta visibile, in modo che si capisca dove si trova.', np: 'ROE non presente', coord: true };
  var FOTO_OBB = [
    { k: 'Civico', titolo: 'Foto del numero civico', ese: 'esempi/civico', regola: 'Il numero civico deve essere leggibile, con un po\' di facciata attorno.', np: '', coord: true },
    { k: 'Targhetta amministratore', titolo: 'Targhetta dell\'amministratore', ese: 'esempi/targhetta', regola: 'Foto ravvicinata e leggibile della targa con nome e recapito dell\'amministratore.', np: 'Targhetta non presente' }
  ];
  /* la foto e le coordinate del ROE sono dentro ogni soluzione: categoria 'ROE#<id soluzione>' */
  function defObb(cat) { if (String(cat).indexOf('ROE#') === 0) return OBB_ROE; return FOTO_OBB.filter(function (o) { return o.k === cat; })[0] || null; }
  function chiaveRoe(s) { return 'ROE#' + s.id; }
  function nomeCat(b, cat) {
    if (String(cat).indexOf('ROE#') !== 0) return cat;
    var i = b.sol.map(function (z) { return z.id; }).indexOf(+String(cat).slice(4));
    return 'ROE soluzione ' + (i + 1);
  }
  function testoCoord(c) {
    if (!c) return 'Non rilevate: si rilevano da sole con la foto, oppure premi Rileva.';
    return c.lat.toFixed(6) + ', ' + c.lon.toFixed(6) + ' (±' + Math.round(c.acc || 0) + ' m)' + (c.acc > 50 ? ' ⚠ precisione bassa: riprova all\'aperto' : '') + ' · ' + oraBreve(c.ts);
  }
  function rilevaCoord(k, silenzioso) {
    var b = S.bozza;
    return Dich.gps().then(function (g) {
      if (!g) { if (!silenzioso) toast('Posizione non disponibile: controlla il GPS e i permessi'); return; }
      b.coord = b.coord || {};
      var prec = b.coord[k];
      if (!prec || !silenzioso || g.acc <= prec.acc) {                          // con la foto si tiene la lettura più precisa
        b.coord[k] = { lat: g.lat, lon: g.lon, acc: Math.round(g.acc), ts: new Date().toISOString() };
        dbPut('bozze', b);
        var el = document.getElementById('co-' + k); if (el) el.textContent = testoCoord(b.coord[k]);
      }
    });
  }
  function cardObb(o, key, b, chiusa) {
    var et = o.k === 'ROE' ? 'del ROE' : 'del civico';
    return '<div class="card"><div class="riga" style="align-items:flex-start"><img class="ese" src="' + o.ese + '.jpg" onerror="this.onerror=null;this.src=\'' + o.ese + '.svg\'" alt="esempio"><div style="flex:1"><b>' + esc(o.titolo) + '</b>' +
      (o.np ? '' : ' <span class="obb">*</span>') + '<div class="muto">' + esc(o.regola) + '</div></div></div>' +
      (chiusa ? '' : '<div class="azioni"><button type="button" class="btn flex" data-scatta="cat:' + esc(key) + '">📷 Scatta</button><button type="button" class="btn sec flex" data-galleria="cat:' + esc(key) + '">🖼 Galleria</button></div>') +
      '<div class="foto-griglia" data-grid="cat:' + esc(key) + '"></div>' +
      (o.coord ? '<div class="coord" data-coord="' + esc(key) + '" style="margin-top:8px"><label class="etic">Coordinate ' + et + (o.np ? '' : ' <span class="obb">*</span>') + '</label>' +
        '<div class="riga"><div id="co-' + esc(key) + '" class="muto" style="flex:1">' + testoCoord(b.coord && b.coord[key]) + '</div>' + (chiusa ? '' : '<button type="button" class="btn sec" data-rileva="' + esc(key) + '">📍 Rileva</button>') + '</div></div>' : '') +
      (o.np ? '<label class="chk"><input type="checkbox" data-np="' + esc(key) + '"' + ((b.np || {})[key] ? ' checked' : '') + (chiusa ? ' disabled' : '') + '> ' + esc(o.np) + '</label>' : '') + '</div>';
  }
  var INFO_FOTO = '<div class="info">Ogni foto va scattata ora, con la fotocamera: sull\'immagine compaiono data, ora e indirizzo. Le foto sfocate o troppo scure vengono respinte. Foto che non mostrano quanto richiesto non sono accettate dall\'ufficio.</div>';
  /* civico: coordinate (Rileva) e foto, sempre, sia che il civico coincida con quello indicato sia che cambi */
  function htmlCivico(b, chiusa) {
    var o = FOTO_OBB[0];
    return '<div id="blocco-civico" class="solo-compl"><label class="etic">Civico: coordinate e foto <span class="obb">*</span></label>' + INFO_FOTO + cardObb(o, o.k, b, chiusa) + '</div>';
  }
  function htmlFotoObb(b, chiusa) {
    return '<div id="blocco-obb" class="solo-compl"><h2 class="sez">Targhetta amministratore</h2>' + cardObb(FOTO_OBB[1], FOTO_OBB[1].k, b, chiusa) + '</div>';
  }
  function segSol(id, f, v, chiusa, opz) {
    var lista = opz || ['Sì', 'No'];
    return '<div class="seg rad' + (opz ? ' wrap' : '') + '">' + lista.map(function (o) { return '<button type="button" data-ss="' + id + '" data-sf="' + f + '" data-v="' + esc(o) + '" class="' + (v === o ? 'on' : '') + '"' + (chiusa ? ' disabled' : '') + '>' + esc(o) + '</button>'; }).join('') + '</div>';
  }
  function domSol(id, f, testo, v, chiusa) { return '<div class="dom"><label class="etic">' + esc(testo) + ' <span class="obb">*</span></label>' + segSol(id, f, v, chiusa) + '</div>'; }
  function sezSol(n, titolo, corpo) { return '<div class="sez-sol"><div class="sez-t"><span class="num">' + n + '</span>' + esc(titolo) + '</div>' + corpo + '</div>'; }
  function htmlFoto(target, titolo, chiusa) {
    return '<label class="etic">' + titolo + '</label>' + (chiusa ? '' : '<div class="azioni"><button class="btn flex" data-scatta="' + target + '">📷 Scatta</button><button class="btn sec flex" data-galleria="' + target + '">🖼 Galleria</button></div>') +
      '<div class="foto-griglia" data-grid="' + target + '"></div>';
  }

  function htmlCampiConCivico(campi, b, chiusa) {
    var ks = campi.map(function (cf) { return cf.k; }), i = ks.indexOf('civico_reale'); if (i < 0) i = ks.indexOf('civico_diverso');
    var h = campi.map(htmlCampo); h.splice(i + 1, 0, htmlCivico(b, chiusa));
    return h.join('');
  }

  function mostraScheda() {
    var t = S.stop, b = S.bozza, campi = campiPrima(), chiusa = stopChiusa(t);
    var y = window.scrollY || 0;
    app.innerHTML =
      '<div class="barra"><button class="btn-icona" id="indietro">← Giro</button><div style="flex:1"><h1>' + esc(t.comune) + '</h1><div class="sotto">' + esc(t.soc) + ' · ' + esc(t.olo) + '</div></div></div>' +
      '<div class="contenuto">' +
      '<div class="card"><div class="titolo">' + esc(t.indirizzo) + '</div><div class="muto">' + esc(t.comune) + ' (' + esc(t.prov) + ')</div>' +
      (t.cliente ? '<div style="margin-top:6px">👤 ' + esc(t.cliente) + '</div>' : '') +
      (t.tel || t.telOriginale ? '<div class="azioni" style="margin-top:6px">' + (numeriTel(t.tel).length ? '' : '<span class="muto">📵 Nessun numero valido nel registro' + (t.telOriginale ? ': "' + esc(t.telOriginale) + '"' : '') + '</span>') + numeriTel(t.tel).map(function (n) { return '<a class="btn sec" href="tel:' + esc(n) + '">📞 ' + esc(n) + '</a>'; }).join('') + '</div>' : '') +
      (t.noteUfficio ? '<div class="muto" style="margin-top:6px">📝 ' + esc(t.noteUfficio) + '</div>' : '') + htmlInfo(t) + '</div>' +
      (b.modifica ? '<div class="info" style="border-left:4px solid var(--arancio)"><b>✏️ Stai modificando una scheda già inviata</b><div>All\'invio l\'ufficio riceve la scheda segnata come “MODIFICATA (rev. ' + b.modifica.rev + ')” e la precedente viene marcata come sostituita. I video già inviati restano nella cartella precedente.</div></div>' : '') +
      (chiusa ? '<div class="info">Questo sopralluogo risulta già chiuso (' + esc(t.inviata || t.stato) + '). Puoi guardarlo' + (puoModificare(t) ? '.</div><button type="button" class="btn grande" id="modifica-chiusa">✏️ Modifica scheda</button>' : ', ma l\'invio è bloccato.</div>') : '') +
      '<label class="etic">Esito del sopralluogo</label><div class="seg" id="esito">' +
      ['Completato', 'Da rimodulare'].map(function (o) { return '<button type="button" data-esito="' + o + '" class="' + (b.esito === o ? 'on' : '') + '">' + o + '</button>'; }).join('') + '</div>' +
      '<div id="blocco-rim" class="nascosto"><div class="info" style="border-left:4px solid var(--arancio)"><b>DA RIMODULARE</b><br>Scrivi il motivo e scatta una foto che dimostri che sei presente al civico: senza foto non puoi chiudere. Il sopralluogo torna in “Da fare” per l\'ufficio (la SLA continua a salire).</div>' +
      '<label class="etic">Motivo del rimodulo <span class="obb">*</span></label><textarea id="motivo-rim" placeholder="es. cliente assente, accesso non possibile, indirizzo errato…">' + esc(b.motivo || '') + '</textarea></div>' +
      '<div id="campi">' + htmlCampiConCivico(campi, b, chiusa) + '</div>' +
      (solPP_(b) ? '' : '<div id="blocco-pp" class="nascosto"></div>') + htmlFotoObb(b, chiusa) +
      '<div id="blocco-sol"><h2 class="sez">Soluzioni</h2>' + b.sol.map(function (s, i) { return htmlSol(s, i, chiusa); }).join('') +
      (chiusa || !(cfg().minSol > 1) ? '' : '<label class="chk"><input type="checkbox" id="nosol2"' + (b.noSol2 ? ' checked' : '') + '> Seconda soluzione non presente</label>') +
      (chiusa || b.noSol2 ? '' : '<button class="btn sec grande" id="addsol">＋ Aggiungi soluzione</button>') + '</div>' +
      '<h2 class="sez" id="tit-foto">Foto generali</h2>' + htmlFoto('gen', 'Foto del sopralluogo', chiusa) +
      '<input type="file" id="fcam" accept="image/*" capture="environment" class="nascosto"><input type="file" id="fgal" accept="image/*" multiple class="nascosto">' +
      '<div id="errscheda"></div></div>' +
      '<div class="piede-fisso"><div class="in"><button class="btn verde grande" id="invia"' + (chiusa ? ' disabled' : '') + '>✓ Concludi sopralluogo</button></div></div>';
    function mostraPerEsito() {
      var rim = b.esito === 'Da rimodulare';
      $('#blocco-rim').classList.toggle('nascosto', !rim);
      $('#campi').classList.toggle('nascosto', rim);
      $('#blocco-sol').classList.toggle('nascosto', rim);
      app.querySelectorAll('.solo-compl').forEach(function (el) { el.classList.toggle('nascosto', b.esito !== 'Completato'); });
      $('#tit-foto').textContent = rim ? 'Foto al civico (obbligatoria)' : 'Foto generali';
      disegnaPP();
    }
    b.np = b.np || {};
    app.querySelectorAll('button[data-rileva]').forEach(function (x) { x.onclick = function () { x.disabled = true; x.textContent = '…'; rilevaCoord(x.dataset.rileva).then(function () { x.disabled = false; x.textContent = '📍 Rileva'; }); }; });
    app.querySelectorAll('input[data-np]').forEach(function (x) { x.onchange = function () { b.np[x.dataset.np] = x.checked; dbPut('bozze', b); }; });
    aggiornaVisibilita(); disegnaGriglie(); mostraPerEsito(); disegnaPP();
    $('#motivo-rim').oninput = function () { b.motivo = this.value; salvaBozzaDebounced(); };
    if (y) window.scrollTo(0, y);

    $('#indietro').onclick = function () { if (S.bozza) dbPut('bozze', S.bozza); S.urls.forEach(URL.revokeObjectURL); S.urls = []; mostraGiro(); };
    app.querySelectorAll('#esito button').forEach(function (x) { x.onclick = function () { b.esito = x.dataset.esito; mostraPerEsito(); app.querySelectorAll('#esito button').forEach(function (y2) { y2.classList.toggle('on', y2 === x); }); salvaBozzaDebounced(); }; });
    app.querySelectorAll('.seg button[data-k]').forEach(function (x) {
      x.onclick = function () {
        b.risposte[x.dataset.k] = (b.risposte[x.dataset.k] === x.dataset.v) ? '' : x.dataset.v;
        x.parentNode.querySelectorAll('button').forEach(function (y2) { y2.classList.toggle('on', b.risposte[x.dataset.k] === y2.dataset.v); });
        aggiornaVisibilita(); salvaBozzaDebounced();
      };
    });
    app.querySelectorAll('input[data-k],textarea[data-k],select[data-k]').forEach(function (x) {
      x.oninput = x.onchange = function () { b.risposte[x.dataset.k] = x.value; aggiornaVisibilita(); salvaBozzaDebounced(); };
    });
    app.querySelectorAll('[data-s][data-f]').forEach(function (x) {
      x.oninput = x.onchange = function () {
        var s = b.sol.filter(function (z) { return String(z.id) === x.dataset.s; })[0];
        if (s) { s[x.dataset.f] = x.value; salvaBozzaDebounced(); }
      };
    });
    app.querySelectorAll('button[data-ss]').forEach(function (x) {
      x.onclick = function () {
        var z = b.sol.filter(function (q) { return String(q.id) === x.dataset.ss; })[0]; if (!z) return;
        z[x.dataset.sf] = (z[x.dataset.sf] === x.dataset.v) ? '' : x.dataset.v;
        x.parentNode.querySelectorAll('button').forEach(function (y2) { y2.classList.toggle('on', z[x.dataset.sf] === y2.dataset.v); });
        var sf = x.dataset.sf;
        if (sf === 'tipo' && z.tipo) {                                  // la tipologia precompila scavo e IRU (modificabili)
          var sc = z.tipo === 'Scavo' || z.tipo === 'Scavo + IRU', ir = z.tipo === 'IRU' || z.tipo === 'Scavo + IRU';
          if (!z.scavoPrev && (sc || ir)) z.scavoPrev = sc ? 'Sì' : 'No';
          if (!z.iru && (sc || ir)) z.iru = ir ? 'Sì' : 'No';
        }
        sincScavi(); aggiornaVisibilita();
        if (sf === 'tipo' || sf === 'scavoPrev' || sf === 'scavoPP') { dbPut('bozze', b); mostraScheda(); return; }
        salvaBozzaDebounced();
      };
    });
    function rimuoviSol(id) {
      b.sol = b.sol.filter(function (z) { return z.id !== id; });
      b.foto = b.foto.filter(function (f) { return f.sol !== id && f.cat !== 'ROE#' + id; });
      if (b.coord) delete b.coord['ROE#' + id]; if (b.np) delete b.np['ROE#' + id];
      b.video = (b.video || []).filter(function (v) { return v.sol !== id; });
    }
    app.querySelectorAll('[data-delsol]').forEach(function (x) {
      x.onclick = function () {
        if (!confirm('Eliminare questa soluzione e le sue foto?')) return;
        rimuoviSol(+x.dataset.delsol);
        sincScavi(); dbPut('bozze', b); mostraScheda();
      };
    });
    if ($('#nosol2')) $('#nosol2').onchange = function () {
      if (this.checked) {
        var extra = b.sol.slice(1);
        if (extra.some(function (z) { return solCompilata(z) || b.foto.some(function (f) { return f.sol === z.id || f.cat === chiaveRoe(z); }); }) && !confirm('La seconda soluzione è già compilata: la elimino?')) { this.checked = false; return; }
        extra.forEach(function (z) { rimuoviSol(z.id); }); b.noSol2 = true;
      } else { b.noSol2 = false; while (b.sol.length < cfg().minSol) nuovaSol(); }
      sincScavi(); dbPut('bozze', b); mostraScheda();
    };
    if ($('#addsol')) $('#addsol').onclick = function () { nuovaSol(); dbPut('bozze', b); mostraScheda(); };
    app.querySelectorAll('[data-scatta]').forEach(function (x) { x.onclick = function () { S.target = x.dataset.scatta; $('#fcam').click(); }; });
    app.querySelectorAll('[data-galleria]').forEach(function (x) { x.onclick = function () { S.target = x.dataset.galleria; $('#fgal').click(); }; });
    $('#fcam').onchange = $('#fgal').onchange = function (e) { aggiungiFoto(Array.prototype.slice.call(e.target.files), S.target); e.target.value = ''; };
    $('#invia').onclick = concludi;
    if ($('#modifica-chiusa')) $('#modifica-chiusa').onclick = modificaChiusa;
  }

  /* ---------- video della soluzione ---------- */
  var VIDEO_MAX = 250 * 1024 * 1024, VIDEO_CHUNK = 1024 * 1024;
  function estVideo(f) {
    var m = String(f.type || '').toLowerCase(), n = String(f.name || '').toLowerCase().match(/\.(mp4|mov|m4v|webm|3gp)$/);
    if (m.indexOf('quicktime') >= 0) return 'mov'; if (m.indexOf('webm') >= 0) return 'webm'; if (m.indexOf('3gpp') >= 0) return '3gp';
    if (m.indexOf('mp4') >= 0) return 'mp4'; return n ? n[1] : 'mp4';
  }
  function mbTxt(b) { return (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + ' MB'; }
  function sceltaVideo(sol, galleria) {
    var inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'video/*'; if (!galleria) inp.setAttribute('capture', 'environment');
    inp.onchange = function () {
      var f = inp.files && inp.files[0]; if (!f) return;
      if (f.size > VIDEO_MAX) { alert('Il video pesa ' + mbTxt(f.size) + ': troppo grande (massimo ' + mbTxt(VIDEO_MAX) + ').\nGira un video più breve (30-60 secondi bastano) o riduci la qualità della fotocamera.'); return; }
      var n = S.bozza.video.reduce(function (m, x) { return Math.max(m, x.n); }, 0) + 1;
      S.bozza.video.push({ n: n, blob: f, mime: f.type || 'video/mp4', ext: estVideo(f), sol: sol, dim: f.size });
      dbPut('bozze', S.bozza).then(function () { disegnaGriglie(); toast('Video aggiunto (' + mbTxt(f.size) + ')'); });
    };
    inp.click();
  }
  function disegnaVideo() {
    app.querySelectorAll('[data-vgrid]').forEach(function (g) {
      var id = +g.dataset.vgrid, html = '';
      S.bozza.video.forEach(function (v) {
        if (v.sol !== id) return;
        var u = URL.createObjectURL(v.blob); S.urls.push(u);
        html += '<div class="vid"><video src="' + u + '" controls preload="metadata" playsinline></video><div class="riga"><div class="muto" style="flex:1">' + mbTxt(v.dim || v.blob.size) + ' · ' + esc(v.ext) + '</div>' +
          (stopChiusa(S.stop) ? '' : '<button class="btn-icona sm" data-delvid="' + v.n + '" aria-label="Elimina video">🗑</button>') + '</div></div>';
      });
      g.innerHTML = html;
      g.querySelectorAll('[data-delvid]').forEach(function (x) { x.onclick = function () {
        if (!confirm('Eliminare il video?')) return;
        S.bozza.video = S.bozza.video.filter(function (v) { return v.n !== +x.dataset.delvid; });
        dbPut('bozze', S.bozza).then(disegnaGriglie);
      }; });
    });
    app.querySelectorAll('[data-video-new]').forEach(function (x) { x.onclick = function () { sceltaVideo(+x.dataset.videoNew, false); }; });
    app.querySelectorAll('[data-video-gal]').forEach(function (x) { x.onclick = function () { sceltaVideo(+x.dataset.videoGal, true); }; });
  }

  function disegnaGriglie() {
    S.urls.forEach(URL.revokeObjectURL); S.urls = [];
    app.querySelectorAll('.foto-griglia').forEach(function (g) {
      var tg = g.dataset.grid, html = '';
      S.bozza.foto.forEach(function (f, i) {
        if ((f.cat ? 'cat:' + f.cat : String(f.sol || 'gen')) !== tg) return;
        var u = URL.createObjectURL(f.ann || f.orig); S.urls.push(u);
        html += '<div class="foto"><img data-i="' + i + '" src="' + u + '" alt="foto ' + f.n + '">' + (f.warn ? '<span class="bollino" style="background:var(--rosso)">qualità bassa</span>' : (f.ann ? '<span class="bollino">modificata</span>' : '')) + '<button class="mod" data-mod="' + i + '">✎ Modifica</button><button class="x" data-del="' + i + '" aria-label="Elimina">×</button></div>';
      });
      g.innerHTML = html;
      g.querySelectorAll('img').forEach(function (im) { im.onclick = function () { modificaFoto(+im.dataset.i); }; });
      g.querySelectorAll('button[data-mod]').forEach(function (x) { x.onclick = function () { modificaFoto(+x.dataset.mod); }; });
      g.querySelectorAll('button[data-del]').forEach(function (x) {
        x.onclick = function () { if (confirm('Eliminare questa foto?')) { S.bozza.foto.splice(+x.dataset.del, 1); dbPut('bozze', S.bozza); mostraScheda(); } };
      });
    });
    disegnaVideo();
  }

  /* controllo di qualità sulla foto: nitidezza (varianza del laplaciano) e luminosità media */
  function qualitaFoto(c) {
    var W = 480, sc = Math.min(1, W / Math.max(c.width, c.height)), w = Math.max(8, Math.round(c.width * sc)), h = Math.max(8, Math.round(c.height * sc));
    var t = document.createElement('canvas'); t.width = w; t.height = h;
    var x = t.getContext('2d'); x.drawImage(c, 0, 0, w, h);
    var d = x.getImageData(0, 0, w, h).data, g = new Float32Array(w * h), somma = 0, i, j;
    for (i = 0; i < w * h; i++) { g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; somma += g[i]; }
    var lum = somma / (w * h), n = 0, m = 0, m2 = 0;
    for (j = 1; j < h - 1; j++) for (i = 1; i < w - 1; i++) {
      var l = 4 * g[j * w + i] - g[j * w + i - 1] - g[j * w + i + 1] - g[(j - 1) * w + i] - g[(j + 1) * w + i];
      n++; m += l; m2 += l * l;
    }
    var blur = n ? m2 / n - (m / n) * (m / n) : 0;
    var problema = lum < 45 ? 'è troppo scura' : lum > 235 ? 'è troppo chiara' : blur < 35 ? 'è sfocata' : '';
    return { blur: Math.round(blur), lum: Math.round(lum), problema: problema };
  }
  /* ---- bollo stile "GPS Map Camera": mini-mappa, luogo, indirizzo, coordinate, data/ora; più le coordinate nell'EXIF ---- */
  function tileSat(lat, lon) {
    var Z = 17, n = Math.pow(2, Z), fx = (lon + 180) / 360 * n, r = lat * Math.PI / 180, fy = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n;
    var cx = fx * 256, cy = fy * 256, S2 = 256, x0 = cx - S2 / 2, y0 = cy - S2 / 2, cv = document.createElement('canvas'); cv.width = cv.height = S2;
    var x = cv.getContext('2d'), job = [];
    for (var tx = Math.floor(x0 / 256); tx <= Math.floor((x0 + S2 - 1) / 256); tx++) for (var ty = Math.floor(y0 / 256); ty <= Math.floor((y0 + S2 - 1) / 256); ty++) (function (tx, ty) {
      job.push(new Promise(function (res) {
        var im = new Image(); im.crossOrigin = 'anonymous'; var tm = setTimeout(function () { res(); }, 3000);
        im.onload = function () { clearTimeout(tm); try { x.drawImage(im, tx * 256 - x0, ty * 256 - y0); } catch (e) { /* ignora */ } res(); };
        im.onerror = function () { clearTimeout(tm); res(); };
        im.src = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/' + Z + '/' + ty + '/' + tx;
      }));
    })(tx, ty);
    return Promise.all(job).then(function () { return cv; });
  }
  function gmtTesto(d) { var o = -d.getTimezoneOffset(), sg = o >= 0 ? '+' : '-'; o = Math.abs(o); return 'GMT ' + sg + pad(Math.floor(o / 60)) + ':' + pad(o % 60); }
  function dataLunga(d) {
    var gs = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'], h = d.getHours(), h12 = h % 12 || 12;
    return gs[d.getDay()] + ', ' + pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + pad(h12) + ':' + pad(d.getMinutes()) + ' ' + (h < 12 ? 'AM' : 'PM') + ' ' + gmtTesto(d);
  }
  function timbraFoto(c, info) {
    var x = c.getContext('2d'), W = c.width, H = c.height, u = Math.max(10, Math.round(Math.min(W, H) / 30)), pd = Math.round(u * 0.45), M = Math.round(u * 5.6);
    var px = pd * 2 + M, pw = W - px - pd, py = H - pd - M;
    x.fillStyle = 'rgba(0,0,0,.5)'; x.fillRect(px, py, pw, M);
    // mini-mappa
    x.save(); x.beginPath(); x.rect(pd, py, M, M); x.clip();
    x.fillStyle = '#2f4a3a'; x.fillRect(pd, py, M, M);
    if (info.tile) x.drawImage(info.tile, 0, 0, 256, 256, pd, py, M, M);
    x.restore();
    x.strokeStyle = '#fff'; x.lineWidth = Math.max(2, u * 0.12); x.strokeRect(pd, py, M, M);
    if (info.lat != null) {
      var cx = pd + M / 2, cy = py + M / 2, rr = u * 0.55;
      x.fillStyle = '#e53935'; x.beginPath(); x.arc(cx, cy - rr * 1.3, rr, Math.PI * 0.82, Math.PI * 0.18, false); x.lineTo(cx, cy + rr * 0.6); x.closePath(); x.fill();
      x.fillStyle = '#fff'; x.beginPath(); x.arc(cx, cy - rr * 1.3, rr * 0.4, 0, 7); x.fill();
    }
    x.fillStyle = '#fff'; x.textBaseline = 'top';
    var tx = px + u * 0.6, mw = pw - u * 1.2, y = py + u * 0.35;
    function riga(t, dim, bold) { x.font = (bold ? 'bold ' : '') + Math.round(u * dim) + 'px sans-serif'; x.fillText(t, tx, y, mw); y += u * dim * 1.25; }
    riga(info.luogo || 'RDS Impianti', 1.05, true);
    var ind = info.indirizzo || '', parole = ind.split(' '), l1 = '', l2 = '';
    x.font = Math.round(u * 0.8) + 'px sans-serif';
    parole.forEach(function (w) { if (!l2 && x.measureText((l1 + ' ' + w).trim()).width <= mw) l1 = (l1 + ' ' + w).trim(); else l2 = (l2 + ' ' + w).trim(); });
    if (l1) riga(l1, 0.8); if (l2) riga(l2, 0.8);
    riga(info.lat != null ? 'Lat ' + info.lat.toFixed(6) + '°  Long ' + info.lon.toFixed(6) + '°' : 'Posizione GPS non disponibile', 0.8);
    riga(dataLunga(info.ts), 0.8);
    riga('Note : Captured by RDS Impianti', 0.8);
  }
  /* EXIF minimo con GPS e data (big endian) inserito subito dopo l'SOI del JPEG */
  function conExif(blob, lat, lon, ts) {
    if (lat == null) return Promise.resolve(blob);
    return blob.arrayBuffer().then(function (buf) {
      var src = new Uint8Array(buf); if (src[0] !== 0xFF || src[1] !== 0xD8) return blob;
      function rat(v) { var d = Math.floor(v), m = Math.floor((v - d) * 60), s = Math.round(((v - d) * 60 - m) * 60 * 10000); return [d, 1, m, 1, s, 10000]; }
      var out = [], w16 = function (v) { out.push((v >> 8) & 255, v & 255); }, w32 = function (v) { out.push((v >>> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255); };
      var la = Math.abs(lat), lo = Math.abs(lon), dt = ts.getFullYear() + ':' + pad(ts.getMonth() + 1) + ':' + pad(ts.getDate()) + ' ' + pad(ts.getHours()) + ':' + pad(ts.getMinutes()) + ':' + pad(ts.getSeconds()) + '\0';
      out.push(0x4D, 0x4D); w16(42); w32(8);
      w16(2); w16(0x0132); w16(2); w32(20); w32(8 + 2 + 24 + 4 + 0);   // DateTimeOriginal (offset calcolato sotto)
      w16(0x8825); w16(4); w32(1); w32(0);                                // puntatore GPS (da sistemare)
      w32(0);
      var dtOff = out.length; for (var i = 0; i < dt.length; i++) out.push(dt.charCodeAt(i));
      var gpsOff = out.length;
      w16(4);
      w16(1); w16(2); w32(2); out.push(lat >= 0 ? 78 : 83, 0, 0, 0);
      w16(2); w16(5); w32(3); w32(gpsOff + 2 + 48 + 4);
      w16(3); w16(2); w32(2); out.push(lon >= 0 ? 69 : 87, 0, 0, 0);
      w16(4); w16(5); w32(3); w32(gpsOff + 2 + 48 + 4 + 24);
      w32(0);
      rat(la).forEach(w32); rat(lo).forEach(w32);
      // sistema gli offset: DateTimeOriginal punta a dtOff, GPS IFD a gpsOff
      function put32(pos, v) { out[pos] = (v >>> 24) & 255; out[pos + 1] = (v >> 16) & 255; out[pos + 2] = (v >> 8) & 255; out[pos + 3] = v & 255; }
      put32(8 + 2 + 8, dtOff); put32(8 + 12 + 2 + 8, gpsOff);
      var hdr = [0x45, 0x78, 0x69, 0x66, 0, 0], len = out.length + hdr.length + 2, app1 = [0xFF, 0xE1, (len >> 8) & 255, len & 255].concat(hdr).concat(out);
      var r = new Uint8Array(2 + app1.length + src.length - 2); r.set([0xFF, 0xD8], 0); r.set(app1, 2); r.set(src.subarray(2), 2 + app1.length);
      return new Blob([r], { type: 'image/jpeg' });
    }).catch(function () { return blob; });
  }
  function comprimi(file, opz) {
    var MAX = 1280, Q = 0.72;
    function dalBitmap(bmp) {
      var s = Math.min(1, MAX / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
      var c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(bmp, 0, 0, w, h);
      var q = (opz && opz.qualita) ? qualitaFoto(c) : null;
      if (opz && opz.timbro) { try { timbraFoto(c, opz.timbro); } catch (e) { /* senza bollo piuttosto che perdere la foto */ } }
      return new Promise(function (res, rej) { c.toBlob(function (blob) { if (!blob) return rej(new Error('blob')); var i = opz && opz.timbro; conExif(blob, i ? i.lat : null, i ? i.lon : null, i ? i.ts : new Date()).then(function (b2) { c.width = c.height = 1; res({ blob: b2, w: w, h: h, q: q }); }); }, 'image/jpeg', Q); });
    }
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return createImageBitmap(file); }).then(dalBitmap);
    }
    return new Promise(function (res, rej) {
      var im = new Image(), u = URL.createObjectURL(file);
      im.onload = function () { URL.revokeObjectURL(u); res(dalBitmap(im)); };
      im.onerror = rej; im.src = u;
    });
  }

  /* Copia di ogni foto scattata nel telefono. Un sito web non può scrivere nel rullino di nascosto: su Android la foto viene scaricata da sola
     (finisce in Download e compare in Galleria); su iPhone non è possibile in automatico, si usa il pulsante "Salva foto nel rullino" a fine scheda. */
  var IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function salvaNelTelefono(blob, nome) {
    if (IOS || localStorage.getItem('rds_salvafoto') === '0') return;
    try {
      var a = document.createElement('a'), u = URL.createObjectURL(blob); a.href = u; a.download = 'RDS_' + nome + '.jpg'; a.style.display = 'none';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(u); }, 20000);
    } catch (e) { /* non bloccare mai la compilazione */ }
  }
  var ULT_POS = null;
  function posFoto() {
    if (ULT_POS && Date.now() - ULT_POS.t < 90000) return Promise.resolve(ULT_POS.g);
    return Dich.gps().then(function (g) { if (g) ULT_POS = { t: Date.now(), g: g }; return g || (ULT_POS ? ULT_POS.g : null); }).catch(function () { return null; });
  }
  function aggiungiFoto(files, target) {
    if (!files.length) return;
    var cat = (target && String(target).indexOf('cat:') === 0) ? String(target).slice(4) : null;
    var sol = (!cat && target && target !== 'gen') ? +target : null;
    var t = S.stop, bz = S.bozza;
    if (!bz) { toast('Riapri la scheda e riprova'); return; }
    var dObb = cat && defObb(cat); if (dObb && dObb.coord) rilevaCoord(cat, true);
    toast('Preparo ' + files.length + ' foto…');
    posFoto().then(function (g) {
      var lat = g ? g.lat : null, lon = g ? g.lon : null;
      return (g ? tileSat(g.lat, g.lon).catch(function () { return null; }) : Promise.resolve(null)).then(function (tile) {
        return files.reduce(function (p, f) {
          return p.then(function () {
            var ts = new Date(), info = { luogo: t ? (t.comune || '') + (t.olo ? ' · ' + t.olo : '') : 'RDS Impianti', indirizzo: t ? (t.indirizzo || '') + (t.comune ? ', ' + t.comune : '') : '', lat: lat, lon: lon, ts: ts, tile: tile };
            return comprimi(f, { timbro: info, qualita: !!cat }).then(function (r) {
              var warn = '', chiedi = Promise.resolve(0);
              if (cat && r.q && r.q.problema) chiedi = dialogo2('Foto da rifare?', 'La foto ' + r.q.problema + '. Se la tieni, viene segnalata all\'ufficio.', 'La rifaccio', 'La tengo');
              return chiedi.then(function (ris) {
                if (cat && r.q && r.q.problema) { if (ris === 0) return; warn = r.q.problema; }
                var n = bz.foto.reduce(function (m, x) { return Math.max(m, x.n); }, 0) + 1;
                bz.foto.push({ n: n, orig: r.blob, ann: null, w: r.w, h: r.h, forme: [], sol: sol, cat: cat, warn: warn, lat: lat, lon: lon });
                return dbPut('bozze', bz).then(function () {
                  salvaNelTelefono(r.blob, (t ? soloAscii(t.olo || t.id) : 'RDS') + '_' + soloAscii(cat ? nomeCat(bz, cat) : (sol ? 'sol' + sol : 'foto')) + '_' + n);
                });
              });
            });
          });
        }, Promise.resolve());
      });
    }).then(function () { return dbPut('bozze', bz); }).then(function () { if (S.bozza === bz) mostraScheda(); }).catch(function (e) { toast('Foto non elaborata: ' + (e && e.message ? e.message : 'riprova dalla Galleria')); });
  }

  function modificaFoto(i) {
    var f = S.bozza.foto[i];
    Editor.apri({
      blob: f.orig, forme: f.forme,
      onSalva: function (annBlob, forme) { f.ann = annBlob; f.forme = forme; dbPut('bozze', S.bozza); disegnaGriglie(); toast(annBlob ? 'Foto modificata' : 'Nessuna modifica'); }
    });
  }

  /* ---------- scheda finita: testo, PDF, zip ---------- */
  function dataOra(d) { return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function soloAscii(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9_\-]+/g, '_').replace(/^_+|_+$/g, '').substring(0, 40) || 'ND'; }
  function etichettaFoto(b, f) {
    if (f.cat) return nomeCat(b, f.cat) + (f.warn ? ' (qualità bassa: ' + f.warn + ')' : '');
    if (!f.sol) return 'Generale';
    var i = b.sol.map(function (s) { return s.id; }).indexOf(f.sol);
    return 'Soluzione ' + (i + 1) + (b.sol[i] && b.sol[i].pos ? ' - ' + b.sol[i].pos : '');
  }
  function fotoOrdinate(b) {
    var out = [];
    FOTO_OBB.forEach(function (o) { b.foto.forEach(function (f) { if (f.cat === o.k) out.push(f); }); });
    b.sol.forEach(function (s) {
      b.foto.forEach(function (f) { if (f.cat === chiaveRoe(s)) out.push(f); });
      b.foto.forEach(function (f) { if (f.sol === s.id) out.push(f); });
    });
    b.foto.forEach(function (f) { if (!f.sol && !f.cat) out.push(f); });
    return out;
  }
  function costruisciModello(t, b, campi, risposte, adesso) {
    var dati = (b.modifica ? [['⚠ MODIFICA', 'Scheda MODIFICATA (rev. ' + b.modifica.rev + ') il ' + dataOra(adesso) + ' · sostituisce quella inviata il ' + dataOra(new Date(b.modifica.precedente))]] : []).concat([['OLO', t.olo], ['Società', t.soc], ['Cliente', t.cliente], ['Indirizzo', t.indirizzo + ', ' + t.comune + (t.prov ? ' (' + t.prov + ')' : '')],
      ['Tecnico', S.sess.nome], ['Data e ora', dataOra(adesso)], ['Esito', b.esito], ['Seconda soluzione', b.noSol2 && b.esito === 'Completato' ? 'non presente' : ''], ['Foto modificate', b.fotoNonMod && b.esito === 'Completato' ? 'nessuna (confermato dal tecnico)' : '']].filter(function (r) { return r[1]; }));
    var rilevati = [];
    campi.forEach(function (cf) { if (risposte[cf.k] !== undefined) rilevati.push([cf.label, risposte[cf.k]]); });
    var sezioni = [{ titolo: 'Dati sopralluogo', righe: dati }];
    var linkC = function (c) { return c.lat.toFixed(6) + ', ' + c.lon.toFixed(6) + ' (±' + c.acc + ' m) https://www.google.com/maps?q=' + c.lat.toFixed(6) + ',' + c.lon.toFixed(6); };
    var rigaF = function (o, key) {
      var n = b.foto.filter(function (f) { return f.cat === key; }), basse = n.filter(function (f) { return f.warn; }).length;
      return n.length ? n.length + (basse ? ' (di cui ' + basse + ' di qualità bassa)' : '') : (o.np && (b.np || {})[key] ? 'non presente (dichiarato dal tecnico)' : 'MANCANTE');
    };
    if (b.esito === 'Da rimodulare') sezioni.push({ titolo: 'Da rimodulare', righe: [['Motivazione', String(b.motivo || '').trim()], ['Foto al civico', String(b.foto.length)]] });
    if (b.esito === 'Completato') {
      var civ = [['Foto civico', rigaF(FOTO_OBB[0], 'Civico')]];
      if (b.coord && b.coord.Civico) civ.push(['Coordinate civico', linkC(b.coord.Civico)]);
      sezioni.push({ titolo: 'Civico', righe: civ });
      sezioni.push({ titolo: 'Targhetta amministratore', righe: [['Foto', rigaF(FOTO_OBB[1], FOTO_OBB[1].k)]] });
    }
    if (t.info && t.info.length) sezioni.push({ titolo: 'Informazioni dal cliente', righe: t.info.map(function (x) { return [x.l, x.v]; }) });
    if (rilevati.length) sezioni.push({ titolo: 'Verifiche e risposte', righe: rilevati });
    b.sol.forEach(function (s, i) {
      var nf = b.foto.filter(function (f) { return f.sol === s.id; }).length;
      var kr = chiaveRoe(s), cr = b.coord && b.coord[kr];
      var righe = [['Tipologia', s.tipo, true], ['Gestore IRU', conIRU(s) ? s.iruDi : ''], ['Posizione', s.pos], ['ROE', s.roe], ['ROE diverso da quello indicato da NIO', s.roeDiv], ['CNO', s.cno], ['Esito fattibilità', s.fea], ['Scavo previsto', s.scavoPrev], ['Dettaglio scavo', s.scavo], ['Scavo in proprietà privata', s.scavoPP], ['Tratte IRU', s.iru], ['Cestello', s.cestello], ['Scala alta', s.scala], ['Posa Multifibra', s.multi], ['Permesso dei vicini', s.vicini], ['Lavori a carico del cliente', s.lavCli], ['Descrizione', s.int], ['Altro', s.note]].filter(function (r) { return String(r[1] || '').trim(); });
      var nVid = (b.video || []).filter(function (v) { return v.sol === s.id; }).length;
      if (nVid) righe.push(['Video', String(nVid)]);
      if (b.esito === 'Completato') {
        righe.push(['Foto ROE', rigaF(OBB_ROE, kr)]);
        if (cr) righe.push(['Coordinate ROE', linkC(cr)]);
      }
      if (nf) righe.push(['Foto', String(nf)]);
      if (righe.length) sezioni.push({ titolo: 'Soluzione ' + (i + 1), righe: righe });
    });
    var ord = fotoOrdinate(b);
    return { titolo: b.modifica ? 'SCHEDA SOPRALLUOGO MODIFICATA' : 'SCHEDA SOPRALLUOGO', sottotitolo: (t.soc || '') + (t.olo ? ' · ' + t.olo : '') + ' · ' + t.comune, sezioni: sezioni,
      foto: ord.map(function (f) { return { blob: f.ann || f.orig, w: f.w, h: f.h, didascalia: 'Foto ' + f.n + ' – ' + etichettaFoto(b, f) }; }) };
  }
  function modelloATesto(m, nFoto) {
    var o = [(m.titolo || '').indexOf('MODIFICATA') >= 0 ? '⚠ SOPRALLUOGO – SCHEDA MODIFICATA' : 'SOPRALLUOGO', ''];
    m.sezioni.forEach(function (s) {
      o.push(s.titolo.toUpperCase());
      s.righe.forEach(function (r) { o.push(r[0] + ': ' + r[1]); });
      o.push('');
    });
    o.push('Foto allegate: ' + nFoto);
    return o.join('\n');
  }
  // cerca logo.png o logo.jpg nella cartella dell'app; lo converte in JPEG su fondo bianco (il PDF accetta JPEG)
  function caricaLogo() {
    function prova(nome) {
      return fetch(nome).then(function (r) { if (!r.ok) throw 0; return r.blob(); }).then(function (blob) {
        return createImageBitmap(blob).then(function (bm) {
          var w = Math.min(bm.width, 600), h = Math.round(bm.height * w / bm.width), cv = document.createElement('canvas');
          cv.width = w; cv.height = h; var cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, w, h); cx.drawImage(bm, 0, 0, w, h);
          return new Promise(function (res, rej) { cv.toBlob(function (b) { b ? res({ blob: b, w: w, h: h }) : rej(); }, 'image/jpeg', 0.92); });
        });
      });
    }
    return prova('logo.png').catch(function () { return prova('logo.jpg'); }).catch(function () { return null; });
  }

  /* Cerca e mette in evidenza il riquadro da compilare */
  function trovaBox(sel) {
    var el = null; try { el = app.querySelector(sel); } catch (e) { el = null; }
    if (!el) return null;
    if (el.matches('[data-campo],[id^="blocco"]')) return el;
    if (el.matches('input,select,textarea')) return el.closest('[data-campo]') || el;
    return el.closest('.dom') || el.closest('.coord') || el.closest('.box-foto') || el.closest('.card') || el;
  }
  function vaiA(sel) {
    var box = trovaBox(sel); if (!box) return;
    app.querySelectorAll('.manca').forEach(function (x) { x.classList.remove('manca'); });
    box.classList.add('manca');
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    var campo = box.querySelector('input:not([type=checkbox]),select,textarea'); if (campo && !/^(hidden|button)$/.test(campo.type)) { try { campo.focus({ preventScroll: true }); } catch (e) { /* ok */ } }
    clearTimeout(S.tmManca); S.tmManca = setTimeout(function () { app.querySelectorAll('.manca').forEach(function (x) { x.classList.remove('manca'); }); }, 9000);
  }
  /* Dialogo con due scelte (restituisce 0 o 1) */
  function dialogo2(titolo, testo, sì, no) {
    return new Promise(function (res) {
      var ov = document.createElement('div'); ov.className = 'dlg-ov';
      ov.innerHTML = '<div class="dlg"><div class="dlg-t">' + esc(titolo) + '</div><div class="muto" style="margin:6px 0 14px">' + esc(testo) + '</div><button class="btn grande" id="dlg-si">' + esc(sì) + '</button><div style="height:8px"></div><button class="btn sec grande" id="dlg-no">' + esc(no) + '</button></div>';
      document.body.appendChild(ov);
      ov.querySelector('#dlg-si').onclick = function () { ov.remove(); res(0); };
      ov.querySelector('#dlg-no').onclick = function () { ov.remove(); res(1); };
    });
  }

  function concludi() {
    var t = S.stop, b = S.bozza, campi = campiPrima(), c = cfg();
    var mancanti = [], bersagli = [];
    function man(txt, sel) { mancanti.push(txt); bersagli.push(sel || ''); }
    var cid = function (id, f) { return '[data-sol="' + id + '"] [data-s="' + id + '"][data-f="' + f + '"]'; };
    var sid = function (id, f) { return '[data-sol="' + id + '"] button[data-ss="' + id + '"][data-sf="' + f + '"]'; };
    if (b.esito === 'Completato') {
      campi.forEach(function (cf) { if (cf.obb && campoVisibile(cf) && !String(b.risposte[cf.k] === undefined ? '' : b.risposte[cf.k]).trim()) man(cf.label, '[data-campo="' + cf.k + '"]'); });
      var compilate = b.sol.filter(solCompilata);
      if (compilate.length < minSolEff(b)) man('Almeno ' + minSolEff(b) + (minSolEff(b) === 1 ? ' soluzione' : ' soluzioni') + ' (ne hai compilate ' + compilate.length + ')' + (minSolEff(b) > 1 ? ' — oppure spunta "Seconda soluzione non presente"' : ''), '#blocco-sol');
      b.sol.forEach(function (s, i) {
        if (!solCompilata(s)) return;
        var n = 'Soluzione ' + (i + 1) + ': ', kr = chiaveRoe(s), id = s.id;
        if (!s.tipo) man(n + 'tipologia della soluzione', sid(id, 'tipo'));
        if (conIRU(s) && !s.iruDi) man(n + 'IRU su rete TIM / ENEL / TIM + ENEL', sid(id, 'iruDi'));
        if (!s.pos) man(n + 'posizione', cid(id, 'pos'));
        if (!s.roeDiv) man(n + 'il ROE è diverso da quello indicato da NIO? (Sì/No)', sid(id, 'roeDiv'));
        var haFotoRoe = b.foto.some(function (f) { return f.cat === kr; }), np = (b.np || {})[kr];
        if (!haFotoRoe && !np) man(n + 'foto del ROE (oppure spunta "ROE non presente")', '[data-sol="' + id + '"] [data-grid="cat:' + kr + '"]');
        if (!(np && !haFotoRoe) && !(b.coord && b.coord[kr])) man(n + 'coordinate del ROE (premi Rileva)', '[data-sol="' + id + '"] [data-coord="' + kr + '"]');
        if (!s.fea) man(n + 'esito fattibilità', cid(id, 'fea'));
        [['scavoPrev', 'è previsto uno scavo?'], ['iru', 'tratte IRU?'], ['scavoPP', 'è previsto scavo in proprietà privata?'], ['cestello', 'cestello?'], ['scala', 'scala alta?'], ['multi', 'posa del Multifibra?'], ['vicini', 'permesso dei vicini?'], ['lavCli', 'lavori a carico del cliente?']].forEach(function (q) { if (!s[q[0]]) man(n + q[1], sid(id, q[0])); });
        if (!String(s.int || '').trim()) man(n + 'descrizione della soluzione', cid(id, 'int'));
        if (s.tipo !== 'Rinuncia Cliente' && b.foto.filter(function (f) { return f.sol === s.id; }).length < c.minFotoSol) man(n + 'almeno ' + c.minFotoSol + ' foto della soluzione', '[data-sol="' + id + '"] .box-foto');
      });
      FOTO_OBB.forEach(function (o) {
        var blocco = o.k === 'Civico' ? '#blocco-civico' : '#blocco-obb';
        if (!b.foto.some(function (f) { return f.cat === o.k; }) && !(o.np && (b.np || {})[o.k])) man('Foto: ' + o.titolo.toLowerCase() + (o.np ? ' (oppure spunta "' + o.np + '")' : ''), blocco + ' [data-grid="cat:' + o.k + '"]');
        var senza = o.np && (b.np || {})[o.k] && !b.foto.some(function (f) { return f.cat === o.k; });
        if (o.coord && !senza && !(b.coord && b.coord[o.k])) man('Coordinate del civico (premi Rileva)', blocco + ' [data-coord="' + o.k + '"]');
      });
    }
    if (ppVisibile()) {
      if (!b.pp) man('Dichiarazione del cliente sugli scavi in proprietà privata (firma, link o solo verbale)', '#blocco-pp');
      else if (b.pp.modalita === 'A distanza' && b.pp.stato === 'Scaduto') man('Il link per il cliente è scaduto: reinvialo o scegli un\'altra modalità', '#blocco-pp');
    }
    if (b.esito === 'Da rimodulare') {
      if (!String(b.motivo || '').trim()) man('Motivo del rimodulo', '#motivo-rim');
      if (!b.foto.length) man('Foto al civico (obbligatoria per rimodulare)', '[data-grid="gen"]');
    }
    if (mancanti.length) {
      $('#errscheda').innerHTML = '<div class="errore">Da compilare (tocca una voce per andarci):' + mancanti.map(function (m, i) { return '<br>• <a href="#" class="vai" data-vai="' + i + '">' + esc(m) + '</a>'; }).join('') + '</div>';
      $('#errscheda').querySelectorAll('.vai').forEach(function (a) { a.onclick = function (ev) { ev.preventDefault(); vaiA(bersagli[+a.dataset.vai]); }; });
      var primo = bersagli.filter(Boolean)[0]; if (primo) vaiA(primo); else window.scrollTo(0, document.body.scrollHeight);
      return;
    }
    /* nessuna foto modificata: il tecnico deve confermarlo */
    if (b.esito === 'Completato' && b.foto.length && !b.foto.some(function (f) { return f.ann; })) {
      dialogo2('Non ci sono foto modificate. È corretto?', 'Se vuoi segnare qualcosa sulle foto (frecce, cerchi, testo), toccale per modificarle.', 'Sì, è corretto', 'Vai a modificarle').then(function (sc) {
        if (sc === 0) { b.fotoNonMod = true; concludiOra(t, b, campi, c); return; }
        b.fotoNonMod = false;
        var g = app.querySelector('[data-sol] .foto-griglia img') || app.querySelector('.foto-griglia img');
        if (g) { var bx = g.closest('.box-foto') || g.closest('.card') || g; bx.classList.add('manca'); bx.scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(function () { bx.classList.remove('manca'); }, 9000); }
        toast('Tocca una foto per modificarla');
      });
      return;
    }
    concludiOra(t, b, campi, c);
  }

  function concludiOra(t, b, campi, c) {
    registraPos('Chiusura tappa', S.stop);
    if (!confirm('Concludere il sopralluogo come “' + b.esito + '”?\nLa scheda viene salvata su Drive e potrai inviarla su WhatsApp.')) return;

    var btn = $('#invia'); btn.disabled = true; btn.textContent = 'Preparo scheda e PDF…';
    var rimodulo = b.esito === 'Da rimodulare';
    if (rimodulo) { b.sol = []; }
    var risposte = {}; if (!rimodulo) campi.forEach(function (cf) { if (campoVisibile(cf) && b.risposte[cf.k] !== undefined && b.risposte[cf.k] !== '') risposte[cf.k] = b.risposte[cf.k]; });
    var soluzioni = b.sol.filter(solCompilata);
    b.sol = soluzioni;
    if (!rimodulo) {                                                  // valori per il registro, ricavati dalle soluzioni
      var tipi = []; soluzioni.forEach(function (s) { if (s.tipo && tipi.indexOf(s.tipo) < 0) tipi.push(s.tipo); });
      if (tipi.length) risposte.tipo_intervento = tipi.join(' / ');
      sincScavi(); if (b.risposte.scavi_pp) risposte.scavi_pp = b.risposte.scavi_pp;
    }                      // numerazione definitiva senza schede vuote
    var idSol = soluzioni.map(function (z) { return z.id; });
    var videoFinali = rimodulo ? [] : (b.video || []).filter(function (v) { return idSol.indexOf(v.sol) >= 0; }), videoMeta = {};
    videoFinali.forEach(function (v) { videoMeta[v.n] = 'Soluzione ' + (idSol.indexOf(v.sol) + 1); });
    var adesso = new Date(), modello = costruisciModello(t, b, campi, risposte, adesso), ord = fotoOrdinate(b);
    var testo = modelloATesto(modello, b.foto.length), nomeBase = soloAscii(t.olo) + '_' + soloAscii(t.comune);
    var fotoMeta = {}; b.foto.forEach(function (f) { fotoMeta[f.n] = etichettaFoto(b, f); });
    var sintesi = rimodulo ? 'RIMODULO: ' + String(b.motivo || '').trim() : soluzioni.map(function (s, i) { return (i + 1) + ') ' + [s.tipo, s.pos, s.fea].filter(Boolean).join(' – '); }).join('; ');
    if (!rimodulo && b.coord) {
      var cs = (b.coord.Civico ? ['Civico ' + b.coord.Civico.lat.toFixed(6) + ',' + b.coord.Civico.lon.toFixed(6)] : []).concat(soluzioni.map(function (s, i) { var c = b.coord[chiaveRoe(s)]; return c ? 'ROE sol. ' + (i + 1) + ' ' + c.lat.toFixed(6) + ',' + c.lon.toFixed(6) : ''; }).filter(Boolean)).join('; ');
      if (cs) sintesi = (sintesi ? sintesi + ' | ' : '') + 'Coordinate: ' + cs;
    }
    if (b.modifica) sintesi = '⚠ MODIFICATA rev.' + b.modifica.rev + ' ' + dataOra(adesso) + (sintesi ? ' | ' + sintesi : '');
    if (!rimodulo && risposte.civico_diverso === 'Sì' && risposte.civico_reale) sintesi = 'Civico corretto: ' + risposte.civico_reale + (sintesi ? ' | ' + sintesi : '');

    function rileggi(bl) { var p = (bl && bl.arrayBuffer) ? bl.arrayBuffer() : new Response(bl).arrayBuffer(); return p.catch(function () { return new Response(bl).arrayBuffer(); }).then(function (ab) { return new Blob([ab], { type: bl.type || 'image/jpeg' }); }); }
    function rinfrescaFoto() {   // ricrea in memoria ogni foto: se una non è più leggibile si usa l'originale, e se manca anche quella si ferma con un messaggio chiaro
      return Promise.all(b.foto.map(function (f) {
        return (f.ann ? rileggi(f.ann).then(function (x) { f.ann = x; }, function () { f.ann = null; }) : Promise.resolve()).then(function () {
          return rileggi(f.orig).then(function (x) { f.orig = x; }, function () { if (!f.ann) throw new Error('la foto ' + f.n + ' non è più leggibile: eliminala e rifalla'); });
        });
      }));
    }
    rinfrescaFoto().then(function () { ord = fotoOrdinate(b); (modello.foto || []).forEach(function (m, i) { if (ord[i]) m.blob = ord[i].ann || ord[i].orig; }); return caricaLogo(); }).then(function (logo) { modello.logo = logo; return PdfScheda.genera(modello); }).then(function (pdf) {
      return ZipFoto.crea(ord.map(function (f) {
        return { nome: 'foto_' + ('0' + f.n).slice(-2) + '_' + soloAscii(etichettaFoto(b, f)) + '.jpg', blob: f.ann || f.orig };
      })).then(function (zip) { return { pdf: pdf, zip: zip }; });
    }).then(function (r) {
      var codice = uuid();
      var item = {
        codice: codice, id: t.id, esito: b.esito, risposte: risposte, pp: (!rimodulo && ppVisibile() && b.pp && b.pp.modalita !== 'A distanza') ? b.pp : null, ppInviato: false,
        note: rimodulo ? String(b.motivo || '').trim() : (risposte.note || ''), motivo: rimodulo ? String(b.motivo || '').trim() : '', soluzioni: soluzioni, testo: testo, sintesi: sintesi, fotoMeta: fotoMeta,
        pdf: r.pdf, pdfCaricato: false,
        foto: b.foto.map(function (f) { return { n: f.n, orig: f.orig, ann: f.ann, w: f.w, h: f.h, caricata: { orig: false, ann: false } }; }),
        video: videoFinali.map(function (v) { return { n: v.n, blob: v.blob, mime: v.mime, ext: v.ext, sol: v.sol, inviati: 0, fatto: false }; }), videoMeta: videoMeta,
        creato: new Date().toISOString(), tentativi: 0, errore: '',
        revisione: b.modifica ? b.modifica.rev : 0, codicePrec: b.modifica ? b.modifica.codicePrec : ''
      };
      var fotoTel = ord.map(function (f, i) { return { nome: 'RDS_' + nomeBase + '_' + ('0' + (i + 1)).slice(-2) + '.jpg', blob: f.ann || f.orig }; });
      var esito = { fotoTel: fotoTel, codice: codice, id: t.id, titolo: (t.olo || '') + ' · ' + t.comune, nomeBase: nomeBase, testo: testo, pdf: r.pdf, zip: b.foto.length ? r.zip : null, creato: item.creato, rev: item.revisione || 0,
        bozza: { id: b.id, esito: b.esito, risposte: b.risposte, sol: b.sol, foto: b.foto, coord: b.coord, np: b.np, pp: b.pp, noSol2: b.noSol2, fotoNonMod: b.fotoNonMod, motivo: b.motivo } };
      return dbPut('coda', item).then(function () { return dbPut('esiti', esito); }).then(function () { return dbDel('bozze', t.id); }).then(function () {
        S.inCoda[t.id] = true; S.esiti[t.id] = esito; S.bozza = null;
        return potaEsiti();
      }).then(function () { mostraRisultato(esito); sincronizza(); });
    }).catch(function (e) {
      toast('Errore nella preparazione: ' + (e && e.message ? e.message : 'una foto o il PDF non si leggono, riprova') + (e && e.type ? ' (' + e.type + ')' : ''));
      var b2 = $('#invia'); if (b2) { b2.disabled = false; b2.textContent = '✓ Concludi sopralluogo'; }
    });
  }
  function potaEsiti() {
    return dbAll('esiti').then(function (es) {
      es.sort(function (a, b) { return a.creato < b.creato ? 1 : -1; });
      return es.slice(15).reduce(function (p, e) { return p.then(function () { return dbDel('esiti', e.codice); }); }, Promise.resolve());
    });
  }

  /* ---------- risultato: Drive + WhatsApp ---------- */
  function mostraRisultato(e) {
    S.stop = null; clearInterval(S.timer);
    app.innerHTML =
      '<div class="barra"><div style="flex:1"><h1>Sopralluogo concluso</h1><div class="sotto">' + esc(e.titolo) + '</div></div></div>' +
      '<div class="contenuto"><div class="ok-box">✓ Scheda pronta</div>' +
      '<div class="info" id="statoDrive">Controllo salvataggio su Drive…</div>' +
      '<button class="btn verde grande" id="wa">💬 Invia su WhatsApp (scheda PDF + testo)</button>' +
      (e.zip ? '<div style="height:8px"></div><button class="btn sec grande" id="waz">🖼 Invia su WhatsApp le foto (zip)</button>' : '') +
      (e.fotoTel && e.fotoTel.length ? '<div style="height:8px"></div><button class="btn sec grande" id="rullino">💾 Salva le foto nel rullino</button>' : '') +
      '<div class="azioni"><button class="btn sec flex" id="copia">📋 Copia testo</button><button class="btn sec flex" id="scarica">⬇ Salva PDF</button></div>' +
      (e.bozza ? '<div style="height:8px"></div><button class="btn sec grande" id="modifica-ris">✏️ Modifica scheda</button>' : '') +
      '<div style="height:12px"></div><button class="btn grande" id="giro">← Torna al giro</button></div>';
    function stato() {
      var el = $('#statoDrive'); if (!el) { clearInterval(S.timer); return; }
      dbGet('coda', e.codice).then(function (it) {
        el.className = 'info' + (it ? '' : ' ok');
        el.textContent = !it ? '✓ Salvato su Drive: cartella della società, con PDF, foto zippate e testo.'
          : it.errore ? 'Salvataggio su Drive non riuscito (' + it.errore + '). Riprovo appena possibile.'
          : navigator.onLine ? 'Salvataggio su Drive in corso…' : 'Nessuna rete: salverò su Drive appena possibile (puoi già inviare su WhatsApp).';
        if (!it) { clearInterval(S.timer); } else if (navigator.onLine && !S.sync) sincronizza();
      });
    }
    stato(); S.timer = setInterval(stato, 2500);
    function file(blob, nome, tipo) { return new File([blob], nome, { type: tipo }); }
    function condividi(files) {
      var dati = { files: files, text: e.testo, title: e.titolo };
      if (navigator.canShare && navigator.canShare({ files: files })) { navigator.share(dati).catch(function () { /* annullato */ }); return; }
      files.forEach(function (f) { var a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.appendChild(a); a.click(); a.remove(); });
      window.open('https://wa.me/?text=' + encodeURIComponent(e.testo), '_blank');
      toast('Allega il file scaricato nella chat');
    }
    if ($('#rullino')) $('#rullino').onclick = function () {
      var fl = e.fotoTel.map(function (f) { return new File([f.blob], f.nome, { type: 'image/jpeg' }); });
      if (navigator.canShare && navigator.canShare({ files: fl })) { navigator.share({ files: fl }).catch(function () { /* annullato */ }); return; }
      fl.forEach(function (f) { var a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.appendChild(a); a.click(); a.remove(); });
      toast('Foto scaricate nel telefono');
    };
    $('#wa').onclick = function () { condividi([file(e.pdf, 'Scheda_' + e.nomeBase + '.pdf', 'application/pdf')]); };
    if ($('#waz')) $('#waz').onclick = function () { condividi([file(e.zip, 'Foto_' + e.nomeBase + '.zip', 'application/zip')]); };
    $('#copia').onclick = function () { (navigator.clipboard ? navigator.clipboard.writeText(e.testo) : Promise.reject()).then(function () { toast('Testo copiato'); }, function () { toast('Copia non riuscita'); }); };
    $('#scarica').onclick = function () { var a = document.createElement('a'); a.href = URL.createObjectURL(e.pdf); a.download = 'Scheda_' + e.nomeBase + '.pdf'; document.body.appendChild(a); a.click(); a.remove(); };
    $('#giro').onclick = function () { clearInterval(S.timer); mostraGiro(); };
    if ($('#modifica-ris')) $('#modifica-ris').onclick = function () {
      var t = S.giro && S.giro.tappe.filter(function (x) { return x.id === e.id; })[0];
      if (!t) { toast('Apri la tappa dal giro'); return; }
      dbGet('coda', e.codice).then(function (it) {
        if (it) { toast('Attendi che la scheda sia salvata su Drive, poi modificala'); return; }
        clearInterval(S.timer); S.stop = t; S.esiti[t.id] = e; delete S.inCoda[t.id]; modificaChiusa();
      });
    };
  }

  /* ---------- coda e sincronizzazione ---------- */
  function aggiornaCoda() {
    return dbAll('coda').then(function (items) { S.inCoda = {}; items.forEach(function (i) { S.inCoda[i.id] = true; }); })
      .then(function () { return dbAll('esiti'); }).then(function (es) { S.esiti = {}; es.forEach(function (e) { if (!S.esiti[e.id] || S.esiti[e.id].creato < e.creato) S.esiti[e.id] = e; }); });
  }

  function sincronizza() {
    if (S.sync || !navigator.onLine || !S.sess || !configurata()) return Promise.resolve();
    S.sync = true; inviaPos(); inviaTraccia();
    return dbAll('coda').then(function (items) {
      return items.reduce(function (p, item) {
        return p.then(function () { return inviaItem(item); });
      }, Promise.resolve());
    }).catch(function (e) { if (e && e.auth) esci(); }).then(function () {
      S.sync = false; return aggiornaCoda();
    }).then(function () { if (!S.stop && S.sess && $('#agg')) mostraGiro(); });
  }

  /* il video viaggia a pezzi da 1 MB e riprende da dove si è fermato (anche se cade la rete o si chiude l'app) */
  function caricaVideo(item, v) {
    var tot = v.blob.size; v.inviati = v.inviati || 0;
    if (v.fatto || !tot) return Promise.resolve();
    function passo() {
      if (v.inviati >= tot) { v.fatto = true; return dbPut('coda', item); }
      var fine = Math.min(v.inviati + VIDEO_CHUNK, tot);
      return blobToB64(v.blob.slice(v.inviati, fine)).then(function (b64) {
        return api('video', { codice: item.codice, n: v.n, start: v.inviati, total: tot, mime: v.mime, ext: v.ext, dati: b64 });
      }).then(function (r) {
        v.inviati = (r && typeof r.ricevuti === 'number') ? r.ricevuti : fine;            // il server dice a che punto è: si riparte da lì
        S.progVideo = 'Video ' + Math.round(100 * v.inviati / tot) + '%';
        var el = document.getElementById('progvid'); if (el) el.textContent = S.progVideo;
        return dbPut('coda', item).then(passo);
      });
    }
    return passo();
  }

  function inviaItem(item) {
    var passi = [];
    item.foto.forEach(function (f) {
      ['orig', 'ann'].forEach(function (tipo) {
        if (f[tipo] && !f.caricata[tipo]) passi.push({ f: f, tipo: tipo });
      });
    });
    var inizio = Promise.resolve();
    if (item.pdf && !item.pdfCaricato) {
      inizio = blobToB64(item.pdf).then(function (b64) { return api('file', { codice: item.codice, nome: 'scheda.pdf', dati: b64 }); })
        .then(function () { item.pdfCaricato = true; return dbPut('coda', item); });
    }
    return inizio.then(function () {
      if (!item.pp || item.ppInviato) return;
      var p = item.pp;
      return (p.pdf ? Dich.blobB64(p.pdf) : Promise.resolve('')).then(function (b64) {
        return api('ppPersona', { codice: item.codice, id: item.id, modalita: p.modalita, scelta: p.scelta, nome: p.nome || '', firma: p.firmaPng || '', pdf: b64, gps: p.gps || null, ts: p.ts || '', motivo: p.motivo || '' });
      }).then(function () { item.ppInviato = true; return dbPut('coda', item); });
    }).then(function () { return passi.reduce(function (p, s) {
      return p.then(function () {
        return blobToB64(s.f[s.tipo]).then(function (b64) {
          return api('foto', { codice: item.codice, n: s.f.n, tipo: s.tipo, w: s.f.w, h: s.f.h, dati: b64 });
        }).then(function () { s.f.caricata[s.tipo] = true; return dbPut('coda', item); });
      });
    }, Promise.resolve()); }).then(function () {
      return (item.video || []).reduce(function (p, v) { return p.then(function () { return caricaVideo(item, v); }); }, Promise.resolve());
    }).then(function () {
      return api('chiudi', { codice: item.codice, id: item.id, esito: item.esito, risposte: item.risposte, note: item.note, nFoto: item.foto.length,
        testo: item.testo, soluzioni: item.soluzioni, sintesi: item.sintesi, fotoMeta: item.fotoMeta, motivo: item.motivo || '', revisione: item.revisione || 0, codicePrec: item.codicePrec || '', nVideo: (item.video || []).length, videoMeta: item.videoMeta || {} });
    }).then(function () {
      return dbDel('coda', item.codice).then(function () {
        if (S.giro) S.giro.tappe.forEach(function (t) { if (t.id === item.id) t.inviata = item.esito; });
        try { localStorage.setItem(chiaveGiro(S.data), JSON.stringify(S.giro)); } catch (e) { /* ignora */ }
        toast('Salvato su Drive ✓');
      });
    }).catch(function (e) {
      if (e && e.auth) throw e;
      item.tentativi++; item.errore = e && e.message ? e.message : 'errore';
      return dbPut('coda', item).then(function () { S.errore = 'Salvataggio non riuscito (' + item.errore + '). Riproverò appena possibile.'; });
    });
  }

  /* ---------- avvio ---------- */
  function avvia() {
    S.sess = leggiSess();
    if (!S.sess) { mostraLogin(); return; }
    caricaGiro();
  }

  window.addEventListener('online', function () { S.offline = false; sincronizza(); aggiornaGiroSilenzioso(); });
  window.addEventListener('offline', function () { S.offline = true; });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { sincronizza(); aggiornaGiroSilenzioso(); } });

  if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
    navigator.serviceWorker.register('sw.js').catch(function () { /* l'app funziona anche senza */ });
  }
  avvia();
})();

/* etichetta versione (in basso a destra): serve a controllare che il telefono abbia l'ultima app */
(function () {
  function metti() { if (document.getElementById('ver-app')) return; var d = document.createElement('div'); d.id = 'ver-app'; d.textContent = 'v35'; d.style.cssText = 'position:fixed;bottom:2px;right:6px;font-size:10px;color:#8a93a0;pointer-events:none;z-index:1'; document.body.appendChild(d); }
  if (document.body) metti(); else document.addEventListener('DOMContentLoaded', metti);
})();
