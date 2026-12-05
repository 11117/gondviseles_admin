/* gy-content.js – a weboldal szerkeszthető tartalmának központi betöltője.
   A tartalmat az admin felület állítja elő: a content/site.js fájl (window.GY_CONTENT). Ez a fájl a SAJÁT tárhelyről töltődik be,
   ezért a látogató böngészője semmilyen külső szolgáltatóhoz (Firebase/Google) nem fordul – nincs IP-cím átadás, nincs hozzájárulás-igény.
   Ha a content/site.js hiányzik vagy hibás, minden a beégetett (alapértelmezett) értékekkel működik tovább.
   Itt NINCS személyes adat, jelszó, token vagy admin azonosító. */
(function () {
  'use strict';
  var W = window, D = document;
  var C = (W.GY_CONTENT && typeof W.GY_CONTENT === 'object') ? W.GY_CONTENT : {};

  /* ---------- alapértelmezések (ugyanazok, amik korábban a kódban voltak) ---------- */
  var DEF = {
    contact: {
      phone: '+36 76 591 020',
      email: 'gyogyszertar76@gmail.com',
      address: '6077 Orgovány, Kossuth Lajos utca 65.',
      facebook: 'https://www.facebook.com/gondviselesgyogyszertar/',
      instagram: 'https://www.instagram.com/gondviseles_gyogyszertar/'
    },
    hours: [
      { d: 0, s: [] },
      { d: 1, s: ['08:00-13:00', '13:30-16:30'] },
      { d: 2, s: ['08:00-13:00', '13:30-16:30'] },
      { d: 3, s: ['08:00-13:00', '13:30-16:30'] },
      { d: 4, s: ['08:00-13:00', '13:30-16:30'] },
      { d: 5, s: ['08:00-13:00', '13:30-16:30'] },
      { d: 6, s: [] }
    ]
  };
  var DAYS = ['Vasárnap', 'Hétfő', 'Kedd', 'Szerda', 'Csütörtök', 'Péntek', 'Szombat'];

  function str(v, d, max) { return (typeof v === 'string' && v.trim()) ? v.trim().slice(0, max || 300) : d; }
  function cleanUrl(v, d) { v = str(v, d, 300); return /^https:\/\//i.test(v) ? v : d; }
  function cleanEmail(v, d) { v = str(v, d, 120); return /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(v) ? v : d; }

  var contact = {
    phone: str(C.contact && C.contact.phone, DEF.contact.phone, 40),
    email: cleanEmail(C.contact && C.contact.email, DEF.contact.email),
    address: str(C.contact && C.contact.address, DEF.contact.address, 160),
    facebook: cleanUrl(C.contact && C.contact.facebook, DEF.contact.facebook),
    instagram: cleanUrl(C.contact && C.contact.instagram, DEF.contact.instagram)
  };
  function digits(p) { return '+' + String(p).replace(/[^\d]/g, ''); }
  function shortAddr(a) { return String(a).replace(/\butca\b/i, 'u.'); }
  contact.phoneHref = digits(contact.phone);
  contact.addressShort = shortAddr(contact.address);
  var defC = JSON.parse(JSON.stringify(DEF.contact));
  defC.phoneHref = digits(defC.phone);
  defC.addressShort = shortAddr(defC.address);

  /* ---------- nyitvatartás ---------- */
  function toMin(t) { var m = /^(\d{1,2}):(\d{2})$/.exec(t); return m ? (+m[1]) * 60 + (+m[2]) : null; }
  function parseHours(src) {
    var out = [[], [], [], [], [], [], []];
    if (!Array.isArray(src) || src.length < 7) src = DEF.hours;
    src.forEach(function (row) {
      if (!row || typeof row.d !== 'number' || row.d < 0 || row.d > 6) return;
      (Array.isArray(row.s) ? row.s : []).forEach(function (sl) {
        var p = String(sl).split('-'), a = toMin(p[0]), b = toMin(p[1]);
        if (a !== null && b !== null && b > a) out[row.d].push([a, b, p[0].trim().replace(/^(\d):/, '0$1:'), p[1].trim().replace(/^(\d):/, '0$1:')]);
      });
      out[row.d].sort(function (x, y) { return x[0] - y[0]; });
    });
    return out;
  }
  var hours = parseHours(C.hours);

  function now() { var n = new Date(); return { day: n.getDay(), mins: n.getHours() * 60 + n.getMinutes() }; }
  function isOpen(t) {
    t = t || now();
    return hours[t.day].some(function (s) { return t.mins >= s[0] && t.mins < s[1]; });
  }
  /* A legközelebbi nyitás: {today:true, time:'13:30'} vagy {today:false, name:'Hétfő', time:'08:00'} vagy null */
  var MON = ['jan.', 'febr.', 'márc.', 'ápr.', 'máj.', 'jún.', 'júl.', 'aug.', 'szept.', 'okt.', 'nov.', 'dec.'];
  function dateAfter(n) { var d = new Date(); d.setDate(d.getDate() + n); return MON[d.getMonth()] + ' ' + d.getDate() + '.'; }
  function nextOpen(t) {
    t = t || now();
    var later = hours[t.day].filter(function (s) { return s[0] > t.mins; })[0];
    if (later) return { today: true, time: later[2], date: dateAfter(0) };
    for (var i = 1; i <= 7; i++) { var d = (t.day + i) % 7; if (hours[d].length) return { today: false, name: DAYS[d], time: hours[d][0][2], date: dateAfter(i) }; }
    return null;
  }
  function nextText(n) { return !n ? '' : (n.today ? 'ma, ' : n.name + ', ') + n.date + ' ' + n.time; }
  function closingSoon(t) {          // zárás előtt legfeljebb 30 perccel: {end:'16:30', slot:[…]}
    t = t || now(); var s = hours[t.day].filter(function (x) { return t.mins >= x[0] && t.mins < x[1] && x[1] - t.mins <= 30; })[0];
    return s ? { end: s[3], slot: s } : null;
  }
  function hoursHtml(d, slot) { return hours[d].map(function (s) { return s[2] + ' - ' + (s === slot ? '<b style="color:#e68a00">' + s[3] + '</b>' : s[3]); }).join(' | '); }
  function hoursText(d) {
    return hours[d].length ? hours[d].map(function (s) { return s[2] + ' - ' + s[3]; }).join(' | ') : 'ZÁRVA';
  }
  function hoursCompact() {         // pl. ["Hétfő-Péntek: 8:00-13:00, 13:30-16:30"]
    var order = [1, 2, 3, 4, 5, 6, 0], nm = { 1: 'Hétfő', 2: 'Kedd', 3: 'Szerda', 4: 'Csütörtök', 5: 'Péntek', 6: 'Szombat', 0: 'Vasárnap' };
    function tx(d) { return hours[d].map(function (s) { return s[2].replace(/^0/, '') + '-' + s[3].replace(/^0/, ''); }).join(', '); }
    var out = [], i = 0, j;
    while (i < order.length) { var d = order[i]; if (!hours[d].length) { i++; continue; }
      j = i; while (j + 1 < order.length && hours[order[j + 1]].length && tx(order[j + 1]) === tx(d)) j++;
      out.push((j > i ? nm[d] + '-' + nm[order[j]] : nm[d]) + ': ' + tx(d)); i = j + 1; }
    return out;
  }
  function summary() {            // pl. "H-P 08:00-16:30" a meta leíráshoz
    var open = [1, 2, 3, 4, 5, 6, 0].filter(function (d) { return hours[d].length; });
    if (!open.length) return '';
    var first = hours[open[0]], last = hours[open[0]][hours[open[0]].length - 1];
    var names = { 1: 'H', 2: 'K', 3: 'Sze', 4: 'Cs', 5: 'P', 6: 'Szo', 0: 'V' };
    var a = names[open[0]], b = names[open[open.length - 1]];
    return (open.length > 1 ? a + '-' + b : a) + ' ' + first[0][2] + '-' + last[3];
  }

  function clampSize(v) { var n = parseInt(v, 10); return (n >= 10 && n <= 100) ? n : 100; }

  /* ---------- HTML védelem ---------- */
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  var OK_TAGS = { P: 1, H2: 1, H3: 1, H4: 1, STRONG: 1, B: 1, EM: 1, I: 1, U: 1, A: 1, UL: 1, OL: 1, LI: 1, BR: 1, TABLE: 1, THEAD: 1, TBODY: 1, TR: 1, TH: 1, TD: 1, CODE: 1, SPAN: 1, DIV: 1, BLOCKQUOTE: 1, HR: 1, SMALL: 1 };
  var DROP = { SCRIPT: 1, STYLE: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, SVG: 1, MATH: 1, FORM: 1, INPUT: 1, BUTTON: 1, TEXTAREA: 1, SELECT: 1, LINK: 1, META: 1, NOSCRIPT: 1, TEMPLATE: 1, IMG: 1 };
  function okHref(h) { return /^(https?:\/\/|mailto:|tel:|#|[A-Za-z0-9_\-.\/]+\.html(#[A-Za-z0-9_\-]*)?$)/i.test(h) && !/^\s*(javascript|data|vbscript):/i.test(h); }
  function sanitize(html) {
    var doc = new DOMParser().parseFromString('<body>' + String(html || '') + '</body>', 'text/html');
    (function walk(node) {
      Array.prototype.slice.call(node.childNodes).forEach(function (ch) {
        if (ch.nodeType === 3) return;
        if (ch.nodeType !== 1) { node.removeChild(ch); return; }
        var tag = ch.tagName;
        if (DROP[tag]) { node.removeChild(ch); return; }
        walk(ch);
        if (!OK_TAGS[tag]) {                      // ismeretlen elem: csak a szövege marad
          while (ch.firstChild) node.insertBefore(ch.firstChild, ch);
          node.removeChild(ch); return;
        }
        Array.prototype.slice.call(ch.attributes).forEach(function (a) {
          var n = a.name.toLowerCase(), v = a.value;
          var keep = false;
          if (tag === 'A' && n === 'href' && okHref(v.trim())) keep = true;
          else if (tag === 'A' && n === 'target' && v === '_blank') keep = true;
          else if ((tag === 'H2' || tag === 'H3' || tag === 'H4') && n === 'id' && /^[a-z0-9_\-]{1,40}$/i.test(v)) keep = true;
          else if (tag === 'DIV' && n === 'class' && v === 'gy-note') keep = true;
          else if ((tag === 'TD' || tag === 'TH') && (n === 'colspan' || n === 'rowspan') && /^\d{1,2}$/.test(v)) keep = true;
          if (!keep) ch.removeAttribute(a.name);
        });
        if (tag === 'A' && ch.getAttribute('target') === '_blank') ch.setAttribute('rel', 'noopener');
      });
    })(doc.body);
    return doc.body.innerHTML;
  }

  /* ---------- tokenek a jogi szövegekben ---------- */
  function fillTokens(html, dateText) {
    return String(html || '')
      .replace(/\{\{\s*telhref\s*\}\}/g, contact.phoneHref)
      .replace(/\{\{\s*tel\s*\}\}/g, esc(contact.phone))
      .replace(/\{\{\s*email\s*\}\}/g, esc(contact.email))
      .replace(/\{\{\s*cim\s*\}\}/g, esc(contact.address))
      .replace(/\{\{\s*datum\s*\}\}/g, esc(dateText || ''));
  }

  /* ---------- elemek frissítése az oldalon ---------- */
  function replaceTexts(root) {
    var pairs = [];
    [['phone'], ['email'], ['address'], ['addressShort']].forEach(function (k) {
      if (defC[k[0]] !== contact[k[0]]) pairs.push([defC[k[0]], contact[k[0]]]);
    });
    if (pairs.length) {
      var w = D.createTreeWalker(root, NodeFilter.SHOW_TEXT, null), n, list = [];
      while ((n = w.nextNode())) {
        var p = n.parentNode && n.parentNode.nodeName;
        if (p === 'SCRIPT' || p === 'STYLE' || p === 'TEXTAREA') continue;
        list.push(n);
      }
      list.forEach(function (t) {
        var v = t.nodeValue, o = v;
        pairs.forEach(function (pr) { if (v.indexOf(pr[0]) !== -1) v = v.split(pr[0]).join(pr[1]); });
        if (v !== o) t.nodeValue = v;
      });
    }
    root.querySelectorAll('a[href]').forEach(function (a) {
      var h = a.getAttribute('href');
      if (h === 'tel:' + defC.phoneHref) a.setAttribute('href', 'tel:' + contact.phoneHref);
      else if (h === 'mailto:' + defC.email) a.setAttribute('href', 'mailto:' + contact.email);
      else if (h === defC.facebook) a.setAttribute('href', contact.facebook);
      else if (h === defC.instagram) a.setAttribute('href', contact.instagram);
    });
  }

  function renderHoursTable() {
    var tbl = D.getElementById('nyitvatartas-tabla');
    if (!tbl) return;
    tbl.querySelectorAll('.day-row').forEach(function (row) {
      var d = +row.getAttribute('data-day');
      if (!(d >= 0 && d <= 6)) return;
      var sp = row.querySelectorAll('span');
      if (sp[1]) sp[1].textContent = hoursText(d);
      row.style.color = hours[d].length ? '' : '#d32f2f';
    });
    var meta = D.querySelector('meta[name="description"]');
    if (meta && /Nyitvatartás: [^.]*\./.test(meta.content) && summary()) {
      meta.content = meta.content.replace(/Nyitvatartás: [^.]*\.(?=\s*$|")/, 'Nyitvatartás: ' + summary() + '.');
    }
  }

  function updateStatus() {              // a főoldali „JELENLEG NYITVA / HAMAROSAN ZÁRUNK / ZÁRVA” kártya
    var dot = D.getElementById('status-dot'), text = D.getElementById('status-text'), next = D.getElementById('next-open-text');
    if (!dot || !text || !next) return;
    var t = now(), soon = closingSoon(t);
    D.querySelectorAll('.day-row').forEach(function (r) { r.classList.remove('today'); });
    var row = D.querySelector('.day-row[data-day="' + t.day + '"]');
    if (row) { row.classList.add('today'); var sp = row.querySelectorAll('span')[1]; if (sp) sp.innerHTML = soon ? hoursHtml(t.day, soon.slot) : esc(hoursText(t.day)); row.style.background = soon ? '#fff3e0' : ''; }
    if (soon) {
      var n0 = nextOpen({ day: t.day, mins: soon.slot[1] });
      dot.className = 'dot dot-soon'; text.innerText = 'HAMAROSAN ZÁRUNK'; text.style.color = '#e68a00';
      next.innerHTML = 'Zárás: <b style="color:#e68a00">' + esc(soon.end) + '</b>' + (n0 ? ' · Következő nyitás: ' + esc(nextText(n0)) : '');
    } else if (isOpen(t)) {
      dot.className = 'dot dot-open'; text.innerText = 'JELENLEG NYITVA'; text.style.color = '#2e7d32'; next.innerText = 'Várjuk szeretettel!';
    } else {
      dot.className = 'dot dot-closed'; text.innerText = 'JELENLEG ZÁRVA'; text.style.color = '#c62828';
      var n = nextOpen(t); next.innerText = n ? 'Legközelebbi nyitás: ' + nextText(n) : '';
    }
  }

  function updatePhone() {               // a lebegő telefonpanel (minden oldalon)
    var st = D.getElementById('qp-status'), sub = D.getElementById('qp-sub'), call = D.getElementById('qp-call');
    if (!st || !sub || !call) return;
    var soon = closingSoon();
    if (soon || isOpen()) {
      call.classList.remove('is-disabled'); call.setAttribute('href', 'tel:' + contact.phoneHref); call.removeAttribute('aria-disabled'); call.removeAttribute('tabindex');
      if (soon) {
        var n0 = nextOpen({ day: now().day, mins: soon.slot[1] });
        st.className = 'qp-status'; st.innerHTML = 'Hamarosan <span class="qp-soon">ZÁRUNK!</span>';
        sub.className = 'qp-sub is-shown is-soon'; sub.innerHTML = 'Zárás: <b>' + esc(soon.end) + '</b>' + (n0 ? ' · Következő nyitás: ' + esc(nextText(n0)) : '');
      } else { st.className = 'qp-status'; st.innerHTML = 'Jelenleg <span class="qp-open">NYITVA!</span>'; sub.className = 'qp-sub'; sub.textContent = ''; }
    } else {
      var n = nextOpen(), txt = nextText(n);
      st.className = 'qp-status is-closed'; st.innerHTML = 'Jelenleg <span class="qp-closed">ZÁRVA!</span>';
      sub.className = 'qp-sub is-shown'; sub.textContent = 'Kérjük nyitvatartási időben telefonáljon' + (txt ? ', legközelebbi nyitás: ' + txt : '.');
      call.classList.add('is-disabled'); call.removeAttribute('href'); call.setAttribute('aria-disabled', 'true'); call.setAttribute('tabindex', '-1');
    }
  }

  /* ---------- jogi oldalak (impresszum, adatkezelés) ---------- */
  var LEGAL_CSS = '#gy-legal h2{margin:26px 0 14px}#gy-legal h2:first-child{margin-top:0}' +
    '#gy-legal[data-legal="adatkezeles"] h2{margin:28px 0 12px;border-bottom:2px solid #edf1f4;padding-bottom:8px}' +
    '#gy-legal a{color:#00824b;font-weight:700}#gy-legal ul,#gy-legal ol{margin:8px 0 8px 22px}' +
    '#gy-legal table{width:100%;border-collapse:collapse;font-size:.9rem;margin:8px 0 12px}' +
    '#gy-legal th,#gy-legal td{text-align:left;padding:8px;border:1px solid #e5eaee;vertical-align:top}#gy-legal th{background:#f4f6f8}' +
    '#gy-legal .gy-note{margin:14px 0;padding:14px 16px;border:1px solid #f1c0b8;background:#fdf2f0;border-radius:12px;color:#7a1f14}' +
    '#gy-legal .gy-date{margin-top:20px;font-size:.82rem;color:#888}';
  function renderLegal() {
    var el = D.getElementById('gy-legal');
    if (!el) return;
    var key = el.getAttribute('data-legal'), blk = C[key];
    if (!blk || typeof blk.html !== 'string' || blk.html.length < 50) return;     // nincs szerkesztett változat: a beégetett szöveg marad
    var st = D.createElement('style'); st.textContent = LEGAL_CSS; D.head.appendChild(st);
    el.innerHTML = sanitize(fillTokens(blk.html, blk.date));
    if (blk.date) {
      var p = D.createElement('p'); p.className = 'gy-date';
      p.textContent = (key === 'impresszum' ? 'Utoljára frissítve: ' : 'Hatályos: ') + blk.date + (key === 'impresszum' ? '' : '-tól.');
      el.appendChild(p);
    }
  }
  D.addEventListener('click', function (e) {                 // a „#sutibeallitasok” hivatkozás megnyitja a sütibeállításokat
    var a = e.target && e.target.closest && e.target.closest('a[href="#sutibeallitasok"]');
    if (a && typeof W.openCookieSettings === 'function') { e.preventDefault(); W.openCookieSettings(); }
  });

  /* ---------- receptek ---------- */
  function cleanRecipe(r) {
    function s(v) { return esc(typeof v === 'string' ? v : ''); }
    function a(v) { return (Array.isArray(v) ? v : []).filter(function (x) { return typeof x === 'string' && x.trim(); }).map(esc); }
    return { name: s(r.name), cat: s(r.cat) || 'Egyéb', desc: s(r.desc), serv: s(r.serv), prep: s(r.prep), cook: s(r.cook), oven: s(r.oven),
             ingredients: a(r.ingredients), steps: a(r.steps), tip: s(r.tip), allergens: s(r.allergens) };
  }
  function recipes() {            // null = nincs szerkesztett lista, marad a beégetett
    if (!Array.isArray(C.receptek)) return null;
    return C.receptek.filter(function (r) { return r && typeof r.name === 'string' && r.name.trim(); }).map(cleanRecipe);
  }

  /* ---------- blog ---------- */
  function renderBlog() {
    var host = D.getElementById('gy-blog-posts');
    if (!host || !Array.isArray(C.blog) || !C.blog.length) return;
    var posts = C.blog.filter(function (p) { return p && typeof p.title === 'string' && p.title.trim(); })
      .sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
    if (!posts.length) return;
    var ph = D.getElementById('gy-blog-placeholder'); if (ph) ph.style.display = 'none';
    host.innerHTML = '';
    posts.forEach(function (p) {
      var card = D.createElement('div'); card.className = 'card'; card.style.cssText = 'text-align:left;line-height:1.7;margin-top:16px';
      var h = '<h2 style="margin-bottom:6px">' + esc(p.title) + '</h2>';
      if (p.date) h += '<p style="color:#888;font-size:.85rem;margin-bottom:10px">' + esc(String(p.date).slice(0, 10).replace(/-/g, '. ') + '.') + '</p>';
      if (typeof p.image === 'string' && /^[A-Za-z0-9_\-.\/]+$/.test(p.image)) h += '<img src="' + esc(p.image) + (C.rev ? '?v=' + esc(C.rev) : '') + '" alt="' + esc(p.imageAlt || '') + '" style="max-width:100%;' + (clampSize(p.imageSize) < 100 ? 'width:' + clampSize(p.imageSize) + '%;' : '') + 'height:auto;border-radius:12px;margin:6px 0 12px;display:block" loading="lazy">';
      h += '<div class="gy-post-body">' + sanitize(p.body) + '</div>';
      card.innerHTML = h;
      host.appendChild(card);
    });
  }


  /* ---------- hírek (főoldali hírablak) ---------- */
  var MONTHS = ['január', 'február', 'március', 'április', 'május', 'június', 'július', 'augusztus', 'szeptember', 'október', 'november', 'december'];
  function huDate(s) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? m[1] + '. ' + MONTHS[+m[2] - 1] + ' ' + m[3] + '.' : ''; }
  function renderNews() {
    var host = D.getElementById('gy-news');
    if (!host || !Array.isArray(C.hirek)) return;
    var items = C.hirek.filter(function (h) { return h && typeof h.title === 'string' && h.title.trim(); })
      .sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
    host.innerHTML = '';
    if (!items.length) { host.innerHTML = '<div class="news-card"><div class="news-text-content"><p>Jelenleg nincs új hír.</p></div></div>'; return; }
    items.forEach(function (h) {
      var html = '<div class="news-card">';
      if (h.date) html += '<div class="news-date">' + esc(huDate(h.date)) + '</div>';
      (Array.isArray(h.images) ? h.images : []).slice(0, 10).forEach(function (p, ix) {
        var sz = clampSize(Array.isArray(h.sizes) ? h.sizes[ix] : 100);
        if (typeof p === 'string' && /^[A-Za-z0-9_\-.\/]+$/.test(p)) html += '<img src="' + esc(p) + (C.rev ? '?v=' + esc(C.rev) : '') + '" class="news-img" alt="" loading="lazy"' + (sz < 100 ? ' style="width:' + sz + '%;display:block;margin:0 auto 8px"' : '') + '>';
      });
      html += '<div class="news-text-content"><h3>' + esc(h.title) + '</h3>';
      String(h.text || '').split(/\n{2,}/).forEach(function (para) { if (para.trim()) html += '<p>' + esc(para.trim()).replace(/\n/g, '<br>') + '</p>'; });
      if (!h.fbHide) {
        var url = cleanUrl(h.fbUrl, contact.facebook), label = str(h.fbLabel, 'Megtekintés Facebookon', 60);
        html += '<div class="news-links"><a href="' + esc(url) + '" class="news-link-btn fb-color" target="_blank" rel="noopener">' + esc(label) + '</a></div>';
      }
      html += '</div></div>';
      host.insertAdjacentHTML('beforeend', html);
    });
  }

  function colorings() {         // null = nincs szerkesztett lista, marad a beégetett
    if (!Array.isArray(C.szinezok)) return null;
    var okp = /^[A-Za-z0-9_\-.\/]+$/, q = C.rev ? '?v=' + encodeURIComponent(C.rev) : '';
    return C.szinezok.filter(function (x) { return x && okp.test(String(x.full || '')) && okp.test(String(x.thumb || '')) && /^[A-Za-z0-9_\-]{1,20}$/.test(String(x.id || '')); })
      .map(function (x) { return { id: String(x.id), title: String(x.title || '').slice(0, 80), full: x.full + q, thumb: x.thumb + q }; });
  }

  /* ---------- hirdetések ---------- */
  function ads() {                // null = nincs szerkesztett lista (a régi AD-fájlos keresés marad)
    if (!Array.isArray(C.hirdetesek)) return null;
    return C.hirdetesek.map(function (a, i) {
      return { order: i + 1, src: String(a.src || '') + (C.rev ? '?v=' + C.rev : ''), href: String(a.href || ''), alt: String(a.alt || ''), from: String(a.from || ''), to: String(a.to || ''), newTab: !!a.newTab };
    }).filter(function (a) { return a.src; });
  }

  /* ---------- süti-tájékoztató verziószáma ---------- */
  var ver = parseInt(C.cookieVersion, 10);
  W.GY_COOKIE_VER = (ver > 0 && ver < 100000) ? ver : 1;

  /* ---------- szerkeszthető főoldali szövegek (data-gy) ---------- */
  function fmtText(v) { return esc(v).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>'); }
  function applyTexts() {
    var T = C.szovegek; if (!T || typeof T !== 'object') return;
    D.querySelectorAll('[data-gy]').forEach(function (el) {
      var v = T[el.getAttribute('data-gy')];
      if (typeof v === 'string' && v.trim()) el.innerHTML = fmtText(v.trim().slice(0, 600));
    });
  }

  /* ---------- vélemények (csillagok száma, szöveg) ---------- */
  var STAR = '<svg class="ico ico-star"><use href="#ico-star"></use></svg>';
  function renderTestimonials() {
    var host = D.getElementById('testimonial-slider');
    if (!host || !Array.isArray(C.velemenyek)) return;
    var list = C.velemenyek.filter(function (v) { return v && typeof v.text === 'string' && v.text.trim(); }).slice(0, 30);
    if (!list.length) {
      ['testimonial-slider', 'testimonial-dots'].forEach(function (id) { var e = D.getElementById(id); if (e) e.style.display = 'none'; });
      var cap = D.querySelector('.testimonial-caption'); if (cap) cap.style.display = 'none'; return;
    }
    host.innerHTML = list.map(function (v, i) {
      var n = Math.max(1, Math.min(5, parseInt(v.stars, 10) || 5)), src = str(v.source, 'Google-értékelés', 60);
      return '<div class="testimonial-slide' + (i === 0 ? ' active' : '') + '"><div class="testimonial-stars">' + new Array(n + 1).join(STAR) + '</div><p class="testimonial-text">„' + esc(v.text.trim().slice(0, 300)) + '”</p><span class="testimonial-source">' + (/google/i.test(src) ? '<svg class="ico ico-google"><use href="#ico-google"></use></svg> ' : '') + esc(src) + '</span></div>';
    }).join('');
  }

  /* ---------- „új hír” felkiáltójel: 3 napig pulzál, megnyitás után nem jelenik meg a következő új hírig ---------- */
  function newestNews() {
    if (!Array.isArray(C.hirek)) return null;
    var l = C.hirek.filter(function (h) { return h && h.title && /^\d{4}-\d{2}-\d{2}/.test(h.date || ''); }).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
    return l[0] || null;
  }
  function newsKey(h) { return String(h.date).slice(0, 10) + '|' + h.title; }
  function newsAlert() {
    var h = newestNews(); if (!h) return false;
    var days = (Date.now() - new Date(String(h.date).slice(0, 10) + 'T00:00:00').getTime()) / 864e5;
    if (!(days >= 0 && days < 3)) return false;
    try { return localStorage.getItem('gy_hir_lattam') !== newsKey(h); } catch (e) { return true; }
  }
  function newsSeen() { var h = newestNews(); if (h) try { localStorage.setItem('gy_hir_lattam', newsKey(h)); } catch (e) {} }
  var SOONCSS = '.dot.dot-soon{background:#ffb74d!important;box-shadow:0 0 0 4px rgba(255,183,77,.35)!important}.qp-soon{color:#f08c00;font-weight:800}.qp-sub.is-soon{color:#b86e00}.qp-sub.is-soon b{color:#e68a00;font-size:1.08em}';
  var PULSE = '#emergency-icon,#menu-emergency-icon{animation:gyBang 1.3s ease-in-out infinite!important}@keyframes gyBang{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.4);opacity:.6}}';

  /* ---------- egyedi PWA / böngésző ikon (ha fel van töltve) ---------- */
  function applyIcons() {
    if (!C.pwa || !C.pwa.custom) return;
    var q = C.rev ? '?v=' + encodeURIComponent(C.rev) : '';
    var a = D.querySelector('link[rel="apple-touch-icon"]'), i = D.querySelector('link[rel="icon"]');
    if (a) a.setAttribute('href', 'ikon/apple-touch-icon.png' + q);
    if (i) { i.setAttribute('href', 'ikon/icon-192.png' + q); i.setAttribute('type', 'image/png'); }
  }

  /* ---------- vélemény-kártyára kattintva megnyílik az összes vélemény (ugyanaz a link, mint a gombnál) ---------- */
  function wireReviews() {
    var sl = D.getElementById('testimonial-slider'), b = D.querySelector('[data-gy="vel.osszes"]'), a = b && b.closest ? b.closest('a') : null;
    if (!sl || !a || !a.getAttribute('href')) return;
    var x0 = null;
    sl.style.cursor = 'pointer'; sl.setAttribute('title', 'Összes vélemény megtekintése');
    sl.addEventListener('pointerdown', function (e) { x0 = e.clientX; });
    sl.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('a,button')) return;
      if (x0 !== null && Math.abs(e.clientX - x0) > 12) return;     // húzás/lapozás nem számít kattintásnak
      W.open(a.href, a.target === '_blank' ? '_blank' : '_self', 'noopener');
    });
  }

  /* ---------- nyilvános felület ---------- */
  W.GY = {
    contact: contact, hours: hours, days: DAYS, cookieVersion: W.GY_COOKIE_VER, content: C,
    isOpen: isOpen, nextOpen: nextOpen, hoursCompact: hoursCompact, newsAlert: newsAlert, newsSeen: newsSeen, renderTestimonials: renderTestimonials, hoursText: hoursText, updatePhone: updatePhone, updateStatus: updateStatus,
    recipes: recipes, colorings: colorings, ads: ads, sanitize: sanitize, esc: esc, stats: (C.stats && typeof C.stats === 'object') ? C.stats : null,
    footerContact: function () { return [contact.addressShort, 'Tel.: ' + contact.phone + ' · ' + contact.email, 'gyogyszertarorgovany.hu']; }
  };

  function init() {
    try { applyTexts(); } catch (e) {}
    try { applyIcons(); } catch (e) {}
    try { var st = D.createElement('style'); st.textContent = PULSE + SOONCSS; D.head.appendChild(st); } catch (e) {}
    try { wireReviews(); } catch (e) {}
    try { if (location.hash === '#hirek') setTimeout(function () { var nb = D.getElementById('news-menu-btn'); if (location.hash === '#hirek' && nb) { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {} nb.click(); } }, 400); } catch (e) {}
    try { renderLegal(); } catch (e) {}
    try { renderBlog(); } catch (e) {}
    try { renderNews(); } catch (e) {}
    try { renderHoursTable(); } catch (e) {}
    try { replaceTexts(D.body); } catch (e) {}
    try { updatePhone(); updateStatus(); } catch (e) {}
  }
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', init); else init();
  W.addEventListener('load', function () { try { replaceTexts(D.body); } catch (e) {} });
  setInterval(function () { try { updatePhone(); updateStatus(); } catch (e) {} }, 30000);
})();
