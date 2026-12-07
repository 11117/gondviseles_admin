/* Admin felület – Firebase Authentication (belépés) + Cloud Firestore (vázlatok) + közzététel a GitHub-tárhelyre (statikus content/site.js + képek).
   A látogatói oldal CSAK a saját tárhelyéről olvas, a Firebase-hez nem fordul. Itt nincs személyes adat, jelszó, token vagy admin azonosító:
   az admin jogosultságot a Firestore Security Rules adja (a Firebase konzolban, nem a kódban), a GitHub-token csak az admin eszközén (localStorage) van. */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithPopup, GoogleAuthProvider, signOut } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { getFirestore, doc, getDocs, setDoc, collection, query, where, orderBy, limit, documentId, Timestamp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import cfg from './firebase-config.js';
import { TEXTS, DEFAULT_VEL, DEFAULT_COL } from './texts-schema.js';
const MANIFEST = {"id": "./", "name": "Gyógyszertáram – Gondviselés Gyógyszertár", "short_name": "Gyógyszertáram", "description": "Gondviselés Gyógyszertár – nyitvatartás, akciók, receptek és tünetkereső egy helyen.", "display": "standalone", "start_url": "./", "scope": "./", "lang": "hu", "dir": "ltr", "theme_color": "#1a1a1a", "background_color": "#ffffff", "categories": ["health", "medical"], "prefer_related_applications": false, "icons": [{"src": "icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"}, {"src": "icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"}, {"src": "icon-512-maskable.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"}]};
const manifestFor = (custom, rev) => ({ ...MANIFEST, icons: custom ? [['192', 'icon-192.png', 'any'], ['512', 'icon-512.png', 'any'], ['512', 'icon-512-maskable.png', 'maskable']].map(([s, f, p]) => ({ src: 'ikon/' + f + '?v=' + rev, sizes: s + 'x' + s, type: 'image/png', purpose: p })) : MANIFEST.icons });

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
const today = () => new Date().toISOString().slice(0, 10);
const huDate = () => { const d = new Date(); return d.getFullYear() + '. ' + ['január', 'február', 'március', 'április', 'május', 'június', 'július', 'augusztus', 'szeptember', 'október', 'november', 'december'][d.getMonth()] + ' ' + d.getDate() + '.'; };
const DAYS = ['Vasárnap', 'Hétfő', 'Kedd', 'Szerda', 'Csütörtök', 'Péntek', 'Szombat'];
const PAGES = ['receptek.html', 'web-gyogyszeresz.html', 'tunetek-kereso.html', 'gyogyszer-labirintus.html', 'dokumentumtar.html', 'szinezok.html', 'blog-tortenelem.html', 'tortenelmunk-galeria.html', 'index.html#nyitvatartas', 'index.html#kapcsolat'];

/* ---------- kis segédek: értesítés, megerősítő panel, helyi (IndexedDB) képtár ---------- */
let tt; function toast(m, err) { const t = $('#toast'); t.textContent = m; t.className = err ? 'err' : ''; t.hidden = false; clearTimeout(tt); tt = setTimeout(() => t.hidden = true, err ? 7000 : 3000); }
function confirmBox(text, yes = 'Igen, törlés') {
  return new Promise(res => { $('#modal-text').textContent = text; $('#modal-yes').textContent = yes; $('#modal').hidden = false;
    const done = v => { $('#modal').hidden = true; $('#modal-yes').onclick = $('#modal-no').onclick = null; res(v); };
    $('#modal-yes').onclick = () => done(true); $('#modal-no').onclick = () => done(false); });
}
const idb = (() => { let p; const open = () => p || (p = new Promise((ok, no) => { const r = indexedDB.open('gy-admin', 1); r.onupgradeneeded = () => r.result.createObjectStore('img'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }));
  const tx = async (m, f) => { const d = await open(); return new Promise((ok, no) => { const t = d.transaction('img', m), q = f(t.objectStore('img')); t.oncomplete = () => ok(q.result); t.onerror = () => no(t.error); }); };
  return { get: k => tx('readonly', s => s.get(k)), set: (k, v) => tx('readwrite', s => s.put(v, k)), del: k => tx('readwrite', s => s.delete(k)) }; })();

/* ---------- HTML-tisztítás (ugyanazok a szabályok, mint a nyilvános oldalon) ---------- */
const OK = new Set('P H2 H3 H4 STRONG B EM I U A UL OL LI BR TABLE THEAD TBODY TR TH TD CODE SPAN DIV BLOCKQUOTE HR SMALL'.split(' '));
const DROP = new Set('SCRIPT STYLE IFRAME OBJECT EMBED SVG MATH FORM INPUT BUTTON TEXTAREA SELECT LINK META NOSCRIPT TEMPLATE IMG'.split(' '));
const okHref = h => /^(https?:\/\/|mailto:|tel:|#|\{\{|[A-Za-z0-9_\-./]+\.html(#[A-Za-z0-9_\-]*)?$)/i.test(h) && !/^\s*(javascript|data|vbscript):/i.test(h);
function sanitize(html) {
  const d = new DOMParser().parseFromString('<body>' + html + '</body>', 'text/html');
  (function walk(n) { [...n.childNodes].forEach(c => {
    if (c.nodeType === 3) return; if (c.nodeType !== 1) { c.remove(); return; }
    if (DROP.has(c.tagName)) { c.remove(); return; } walk(c);
    if (!OK.has(c.tagName)) { c.replaceWith(...c.childNodes); return; }
    [...c.attributes].forEach(a => { const k = a.name.toLowerCase(), v = a.value, t = c.tagName;
      const keep = (t === 'A' && k === 'href' && okHref(v.trim())) || (t === 'A' && k === 'target' && v === '_blank') || (/^H[234]$/.test(t) && k === 'id' && /^[a-z0-9_-]{1,40}$/i.test(v)) || (t === 'DIV' && k === 'class' && v === 'gy-note') || (/^T[DH]$/.test(t) && /^(col|row)span$/.test(k) && /^\d{1,2}$/.test(v));
      if (!keep) c.removeAttribute(a.name); });
    if (c.tagName === 'A' && c.getAttribute('target') === '_blank') c.setAttribute('rel', 'noopener');
  }); })(d.body);
  return d.body.innerHTML.replace(/<p><br><\/p>/g, '');
}

/* ---------- Firebase ---------- */
let app, auth, db, user = null;
const S = {};          // az összes szerkeszthető tartalom (vázlat)
let published = null;  // a jelenleg közzétett content/site.js tartalma
let meta = {}, settings = {}, tab = 'attekintes';
const KEYS = ['contact', 'impresszum', 'adatkezeles', 'receptek', 'blog', 'hirdetesek'];

const HK = ['contact', 'impresszum', 'adatkezeles', 'receptek', 'blog', 'hirek', 'hirdetesek', 'szovegek', 'velemenyek', 'szinezok', 'rendkivuli'];
const sectionObj = k => ({ contact: S.contact, impresszum: S.impresszum, adatkezeles: S.adatkezeles, receptek: { list: S.receptek }, blog: { list: S.blog.map(x => ({ ...x })) }, hirek: { list: S.hirek }, hirdetesek: { list: S.hirdetesek }, szovegek: { map: S.szovegek }, velemenyek: { list: S.velemenyek }, szinezok: { list: S.szinezok }, rendkivuli: { list: S.rendkivuli } })[k];
const baseJson = {}, lastHist = {}; let histOK = true, HIST = [];
const fmtMs = ms => new Date(ms).toLocaleString('hu-HU');
async function histList(section, n) {
  // egyenlőség-szűrő (nincs szükség összetett indexre); az azonosító fordított időbélyeg, így a legújabb áll elöl
  const snap = await getDocs(query(collection(db, 'history'), where('section', '==', section), limit(n)));
  const out = []; snap.forEach(d => { const x = d.data(), id = d.id, ms = /^0\d{13}-/.test(id) ? 9999999999999 - parseInt(id.slice(1, 14), 10) : (parseInt(id.split('__')[1], 10) || 0); out.push({ id, ms, by: x.by || '', note: x.note || '', json: x.json }); });
  return out.sort((p, q) => q.ms - p.ms);
}
async function histPut(section, json, note) {
  await setDoc(doc(db, 'history', '0' + String(9999999999999 - Date.now()).padStart(13, '0') + '-' + uid().slice(0, 4)), { section, json, by: (user && user.email) || '', note: note || '', at: Timestamp.now() });
  lastHist[section] = json;
}
async function histAdd(section, obj) {
  const json = JSON.stringify(obj);
  if (lastHist[section] === undefined) { const p = await histList(section, 1); lastHist[section] = p.length ? p[0].json : null;
    if (lastHist[section] === null && baseJson[section] && baseJson[section] !== json) await histPut(section, baseJson[section], 'kiinduló állapot'); }
  if (lastHist[section] !== json) await histPut(section, json);
}
async function saveDoc(id, obj) {
  await setDoc(doc(db, 'site', id), { json: JSON.stringify(obj), updatedAt: Timestamp.now() });
  if (HK.includes(id) && histOK) { try { await histAdd(id, obj); } catch (e) { histOK = false; console.error(e); toast('A mentés sikerült, de az előzmények nem menthetők: frissítsd a Firestore-szabályt (Beállítások fül).', true); } }
}
const siteBase = () => {          // innen olvassa az admin a közzétett oldal tartalmát és képeit
  const u = (settings.siteUrl || '').trim(); if (/^https:\/\//.test(u)) return u.replace(/\/*$/, '/');
  if (settings.owner && settings.repo) { const o = settings.owner, r = settings.repo; return 'https://' + o + '.github.io/' + (r.toLowerCase() === (o + '.github.io').toLowerCase() ? '' : r + '/'); }
  return '../';
};
async function fetchPublished() {
  for (const base of [siteBase(), '../']) {
    try { const r = await fetch(base + 'content/site.js?t=' + Date.now(), { cache: 'no-store' }); if (!r.ok) continue;
      const p = JSON.parse((await r.text()).replace(/^[^{]*/, '').replace(/;\s*$/, '')); if (p && typeof p === 'object') return p; } catch (e) {}
  }
  return null;
}
function fromPub(P) {
  return {
    contact: { contact: P.contact || { phone: '', email: '', address: '', facebook: '', instagram: '' }, hours: P.hours || [0, 1, 2, 3, 4, 5, 6].map(d => ({ d, s: [] })) },
    impresszum: P.impresszum || { html: '', date: huDate() }, adatkezeles: P.adatkezeles || { html: '', date: huDate() },
    rendkivuli: (P.rendkivuli || []).map(x => ({ id: uid(), title: excTitle(x), ...x })), szinezok: (P.szinezok || DEFAULT_COL).map(c => ({ ...c })), szovegek: P.szovegek || {}, velemenyek: (P.velemenyek || DEFAULT_VEL).map(v => ({ id: uid(), title: v.text, stars: v.stars || 5, source: v.source || 'Google-értékelés' })),
    hirek: (P.hirek || []).map(h => ({ id: uid(), title: h.title || '', date: h.date || '', text: h.text || '', images: (h.refs || h.images || []).map((r, i) => ({ ref: String(r), size: ((h.sizes || [])[i]) || 100 })), fbUrl: h.fbUrl || '', fbLabel: h.fbLabel || '', fbHide: !!h.fbHide })),
    receptek: (P.receptek || []).map(r => ({ id: uid(), ...r })), blog: (P.blog || []).map(b => ({ id: uid(), ...b })),
    hirdetesek: (P.hirdetesek || []).map(a => ({ id: uid(), file: String(a.src || '').replace(/^hirdetesek\//, ''), href: a.href || '', alt: a.alt || '', from: a.from || '', to: a.to || '', newTab: !!a.newTab }))
  };
}
async function loadAll() {
  const snap = await getDocs(collection(db, 'site')); const m = {};
  snap.forEach(d => { try { m[d.id] = JSON.parse(d.data().json); } catch (e) {} });
  settings = m.settings || { owner: '', repo: '', branch: 'main' };
  published = await fetchPublished();
  const P = published || {}, D = fromPub(P);
  S.contact = m.contact || D.contact; S.impresszum = m.impresszum || D.impresszum; S.adatkezeles = m.adatkezeles || D.adatkezeles;
  S.receptek = (m.receptek && m.receptek.list) || D.receptek; S.blog = (m.blog && m.blog.list) || D.blog; S.hirek = (m.hirek && m.hirek.list) || D.hirek; S.szovegek = (m.szovegek && m.szovegek.map) || D.szovegek; S.szinezok = (m.szinezok && m.szinezok.list) || D.szinezok; S.rendkivuli = (m.rendkivuli && m.rendkivuli.list) || D.rendkivuli; S.rendkivuli.forEach(x => { x.id = x.id || uid(); x.title = excTitle(x); }); S.velemenyek = (m.velemenyek && m.velemenyek.list) || D.velemenyek; S.pwa = m.pwa || { custom: !!(P.pwa && P.pwa.custom) }; S.hirdetesek = (m.hirdetesek && m.hirdetesek.list) || D.hirdetesek;
  S.receptek.forEach(r => r.id = r.id || uid()); S.blog.forEach(b => b.id = b.id || uid()); S.hirek.forEach(h => h.id = h.id || uid());
  meta = m.meta || { cookieVersion: (P.cookieVersion || 1), stats: P.stats || { mode: 'apps-script' }, publishedHash: '' };
  HK.forEach(k => baseJson[k] = JSON.stringify(sectionObj(k)));
}
async function syncFromPublished() {
  if (!await confirmBox('Felülírod a vázlatokat (kapcsolat, impresszum, adatkezelés, receptek, blog, hirdetések) a jelenleg közzétett oldal tartalmával? A még nem közzétett módosításaid elvesznek.', 'Igen, szinkronizálás')) return;
  const P = await fetchPublished();
  if (!P) return toast('A közzétett tartalom (content/site.js) nem érhető el. Ellenőrizd a Beállításokban a tárház nevét / a weboldal címét.', true);
  published = P; Object.assign(S, fromPub(P));
  meta.cookieVersion = P.cookieVersion || 1; meta.stats = P.stats || { mode: 'apps-script' };
  for (const a of S.hirdetesek) await idb.del('ad:' + a.id);
  meta.publishedHash = draftHash();
  await Promise.all([saveDoc('contact', S.contact), saveDoc('impresszum', S.impresszum), saveDoc('adatkezeles', S.adatkezeles), saveDoc('receptek', { list: S.receptek }), saveDoc('blog', { list: S.blog }), saveDoc('hirek', { list: S.hirek }), saveDoc('szovegek', { map: S.szovegek }), saveDoc('szinezok', { list: S.szinezok }), saveDoc('rendkivuli', { list: S.rendkivuli }), saveDoc('velemenyek', { list: S.velemenyek }), saveDoc('hirdetesek', { list: S.hirdetesek }), saveDoc('meta', meta)]);
  toast('Szinkronizálva a közzétett oldallal.'); go('attekintes');
}

/* ---------- a közzétett tartalom összeállítása ---------- */
const sizeSelect = (attr, cur) => `<select ${attr} style="width:auto" title="Kép mérete az oldalon">${[[25, '25% – kicsi'], [33, '33%'], [50, '50% – fél szélesség'], [66, '66%'], [75, '75%'], [100, '100% – teljes szélesség']].map(([v, n]) => `<option value="${v}" ${(+cur || 100) === v ? 'selected' : ''}>${n}</option>`).join('')}</select>`;
const IMGRE = /\.(jpe?g|png|webp|gif|avif)$/i;
function resolveRef(ref, files) {       // „AD1” vagy „kep.png” → a tárházban lévő kép útvonala
  ref = String(ref || '').trim().replace(/^\/+/, ''); if (!ref) return '';
  const low = ref.toLowerCase(), cands = Object.keys(files).filter(p => IMGRE.test(p));
  if (ref.includes('/')) return cands.find(p => p.toLowerCase() === low) || '';
  const hit = cands.filter(p => { const b = p.split('/').pop().toLowerCase(); return IMGRE.test(ref) ? b === low : b.replace(IMGRE, '') === low; });
  const pr = p => (/^ad\d+$/i.test(ref) && p.startsWith('hirdetesek/')) ? -1 : p.split('/').length;
  hit.sort((a, b) => pr(a) - pr(b)); return hit[0] || '';
}
const pubNews = (h, imgs) => ({ title: h.title, date: h.date, text: h.text, images: imgs || h.images.map(i => i.ref), refs: h.images.map(i => i.ref), sizes: h.images.map(i => i.size || 100), fbUrl: h.fbUrl || '', fbLabel: h.fbLabel || '', fbHide: !!h.fbHide });
function buildPublic(adFinal, blogFinal, newsFinal) {
  const c = S.contact;
  return { schema: 1, cookieVersion: meta.cookieVersion || 1, contact: c.contact, hours: c.hours,
    impresszum: S.impresszum, adatkezeles: S.adatkezeles,
    receptek: S.receptek.map(({ id, ...r }) => r), blog: blogFinal || S.blog.map(b => ({ title: b.title, date: b.date, body: b.body, image: b.image || '', imageAlt: b.imageAlt || '', imageSize: b.imageSize || 100 })),
    hirek: newsFinal || S.hirek.map(h => pubNews(h)),
    rendkivuli: S.rendkivuli.map(({ id, title, ...r }) => r), szinezok: S.szinezok.map(c => ({ id: c.id, title: c.title, full: c.full, thumb: c.thumb })), szovegek: S.szovegek, velemenyek: S.velemenyek.map(v => ({ text: v.title, stars: v.stars || 5, source: v.source || 'Google-értékelés' })), pwa: { custom: !!S.pwa.custom },
    hirdetesek: adFinal || S.hirdetesek.map(a => ({ src: a.file ? 'hirdetesek/' + a.file : '', href: a.href || '', alt: a.alt || '', from: a.from || '', to: a.to || '', newTab: !!a.newTab })),
    stats: meta.stats || { mode: 'apps-script' } };
}
const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return String(h); };
const draftHash = () => hash(JSON.stringify(buildPublic()) + JSON.stringify(S.hirdetesek.map(a => a.pending ? 'p' + a.id : a.file)));

/* ---------- mi változott a közzétett változathoz képest ---------- */
const canon = o => JSON.stringify(o, (k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(x => [x, v[x]])) : v);
let DF = { list: [], items: {}, tabs: {}, del: {} };
function diff() {
  const P = published || {}, list = [], items = {}, tabs = {}, del = {};
  const add = (tab, kind, label, id) => { list.push({ tab, kind, label }); tabs[tab] = (tabs[tab] || 0) + 1; if (id) items[id] = kind; };
  if (canon({ c: S.contact.contact, h: S.contact.hours }) !== canon({ c: P.contact, h: P.hours })) add('kapcsolat', 'módosítva', 'Kapcsolat és nyitvatartás');
  [['impresszum', 'Impresszum'], ['adatkezeles', 'Adatkezelési és süti tájékoztató']].forEach(([k, n]) => { const p = P[k] || { html: '', date: '' };
    if (sanitize(S[k].html) !== sanitize(p.html) || S[k].date !== p.date) add(k, 'módosítva', n); });
  if ((meta.cookieVersion || 1) !== (P.cookieVersion || 1)) add('adatkezeles', 'módosítva', 'Süti-verziószám: ' + (P.cookieVersion || 1) + ' → ' + (meta.cookieVersion || 1) + ' (a látogatónak újra el kell fogadnia)');
  const ld = (tab, label, cur, pub, keyF, cmpF) => { const pm = new Map((pub || []).map(x => [keyF(x), x])), seen = new Set();
    cur.forEach(x => { const k = keyF(x); seen.add(k); const p = pm.get(k); if (!p) add(tab, 'új', label + ': ' + k, x.id); else if (canon(cmpF(x)) !== canon(cmpF(p))) add(tab, 'módosítva', label + ': ' + k, x.id); });
    (pub || []).forEach(p => { if (!seen.has(keyF(p))) { add(tab, 'törölve', label + ': ' + keyF(p)); (del[tab] = del[tab] || []).push(keyF(p)); } }); };
  ld('receptek', 'Recept', S.receptek, P.receptek, x => x.name, ({ id, isNew, ...r }) => r);
  ld('blog', 'Blog', S.blog, P.blog, x => x.title, b => ({ title: b.title, date: b.date, body: b.body, image: b.pending ? '#új' : (b.image || ''), imageAlt: b.imageAlt || '', imageSize: b.imageSize || 100 }));
  ld('hirek', 'Hír', S.hirek, P.hirek, x => x.title, h => ({ title: h.title, date: h.date, text: h.text, refs: h.refs || (h.images || []).map(i => typeof i === 'string' ? i : i.ref), sizes: h.sizes || (h.images || []).map(i => (i && i.size) || 100), fbUrl: h.fbUrl || '', fbLabel: h.fbLabel || '', fbHide: !!h.fbHide }));
  const ads = a => ({ f: a.pending ? '#új' : a.file, href: a.href || '', alt: a.alt || '', from: a.from || '', to: a.to || '', newTab: !!a.newTab });
  if (canon(S.hirdetesek.map(ads)) !== canon((P.hirdetesek || []).map(a => ads({ file: String(a.src || '').replace(/^hirdetesek\//, ''), ...a })))) add('hirdetesek', 'módosítva', 'Hirdetések (' + S.hirdetesek.length + ' db)');
  ld('szinezok', 'Színező', S.szinezok, P.szinezok || DEFAULT_COL, x => x.title, x => ({ id: x.id, title: x.title, pend: !!x.pend }));
  ld('rendkivuli', 'Rendkívüli nyitvatartás', S.rendkivuli, P.rendkivuli || [], x => excTitle(x), ({ id, title, ...r }) => ({ ...r, to: r.to || r.from }));
  { const pi = (P.szinezok || DEFAULT_COL).map(x => x.id).filter(i => S.szinezok.some(s => s.id === i)), ci = S.szinezok.map(x => x.id).filter(i => pi.includes(i)); if (canon(pi) !== canon(ci)) add('szinezok', 'módosítva', 'Színezők sorrendje / számozása'); }
  if (canon(S.szovegek || {}) !== canon(P.szovegek || {})) add('szovegek', 'módosítva', 'Főoldal szövegei');
  ld('velemenyek', 'Vélemény', S.velemenyek, P.velemenyek || DEFAULT_VEL, x => x.title || x.text, v => ({ text: v.title || v.text, stars: v.stars || 5, source: v.source || 'Google-értékelés' }));
  if (S.pwa.pending || !!S.pwa.custom !== !!(P.pwa && P.pwa.custom)) add('pwa', 'módosítva', 'Alkalmazás-ikon');
  if (canon(meta.stats || { mode: 'apps-script' }) !== canon(P.stats || { mode: 'apps-script' })) add('statisztika', 'módosítva', 'Statisztika beállítás');
  return { list, items, tabs, del };
}
const isDirty = () => diff().list.length > 0;
function pubState() { DF = diff(); const p = $('#pubstate'); const n = DF.list.length; p.textContent = n ? 'Nem közzétett változás: ' + n + ' (kattints a részletekért)' : 'Minden közzétéve'; p.className = 'pill' + (n ? ' dirty' : ''); renderTabs(); }
const chg = id => DF.items[id] ? `<span class="chg">${DF.items[id]}</span>` : '';
const chgBanner = tab => DF.tabs[tab] ? '<div class="chgbar">Ez a rész módosult a közzétett változathoz képest – a Közzététel gombbal teheted élővé.</div>' : '';

/* ---------- rich text szerkesztő ---------- */
function rte(id, html) {
  return `<div class="rte" id="rte-${id}"><div class="bar">
  <button type="button" data-cmd="bold"><b>B</b></button><button type="button" data-cmd="italic"><i>D</i></button>
  <button type="button" data-cmd="formatBlock" data-v="h2">Cím</button><button type="button" data-cmd="formatBlock" data-v="h3">Alcím</button><button type="button" data-cmd="formatBlock" data-v="p">Bekezdés</button>
  <button type="button" data-cmd="insertUnorderedList">• Lista</button><button type="button" data-cmd="insertOrderedList">1. Lista</button>
  <button type="button" data-cmd="createLink">Hivatkozás</button><button type="button" data-cmd="unlink">Link törlése</button><button type="button" data-cmd="removeFormat">Formázás törlése</button><button type="button" data-src>HTML nézet</button></div>
  <div class="ed" contenteditable="true">${sanitize(html || '')}</div><textarea class="src" hidden spellcheck="false"></textarea></div>`;
}
function rteGet(id) { const r = $('#rte-' + id), ta = $('.src', r); return sanitize(ta.hidden ? $('.ed', r).innerHTML : ta.value); }
document.addEventListener('click', e => {
  const b = e.target.closest('.rte [data-cmd],.rte [data-src]'); if (!b) return; e.preventDefault();
  const r = b.closest('.rte'), ed = $('.ed', r), ta = $('.src', r);
  if (b.hasAttribute('data-src')) { if (ta.hidden) { ta.value = ed.innerHTML; ta.hidden = false; ed.hidden = true; } else { ed.innerHTML = sanitize(ta.value); ta.hidden = true; ed.hidden = false; } return; }
  if (ta.hidden) { ed.focus(); let v = b.dataset.v || null;
    if (b.dataset.cmd === 'createLink') { v = prompt('Hivatkozás címe (https://…, mailto:…, tel:…, vagy oldal.html):', 'https://'); if (!v) return; }
    if (b.dataset.cmd === 'formatBlock') v = '<' + v + '>';
    document.execCommand(b.dataset.cmd, false, v); }
});

/* ---------- képfeldolgozás ---------- */
function loadImg(file) { return new Promise((ok, no) => { const u = URL.createObjectURL(file), i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('A kép nem olvasható.')); i.src = u; }); }
function render2jpg(img, w, h, fx = .5, fy = .5) {       // w×h kimenet, kitöltő (cover) vágás, fx/fy: a vágás igazítása
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
  const s = Math.max(w / img.width, h / img.height), sw = w / s, sh = h / s;
  g.drawImage(img, (img.width - sw) * fx, (img.height - sh) * fy, sw, sh, 0, 0, w, h); return c.toDataURL('image/jpeg', .86);
}
const b64 = d => d.split(',')[1];

/* ---------- nézetek ---------- */
const TABS = [['attekintes', 'Áttekintés / Közzététel'], ['kapcsolat', 'Kapcsolat és nyitvatartás'], ['rendkivuli', 'Rendkívüli nyitvatartás'], ['impresszum', 'Impresszum'], ['adatkezeles', 'Adatkezelés és süti'], ['receptek', 'Receptek'], ['blog', 'Blog'], ['hirek', 'Hírek'], ['szovegek', 'Főoldal szövegei'], ['velemenyek', 'Vélemények'], ['szinezok', 'Színezők'], ['hirdetesek', 'Hirdetések'], ['statisztika', 'Statisztika'], ['pwa', 'Alkalmazás-ikon'], ['beallitasok', 'Beállítások']];
function renderTabs() { $('#tabs').innerHTML = TABS.map(([k, n]) => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}">${n}${DF.tabs[k] ? `<span class="chg">${DF.tabs[k]}</span>` : ''}</button>`).join(''); }
const V = {};
async function go(t) { tab = t; DF = diff(); renderTabs(); $('#main').innerHTML = ''; await V[t](); if (HTABS[t] && tab === t) $('#main').insertAdjacentHTML('beforeend', histBox(HTABS[t])); pubState(); window.scrollTo(0, 0); }

V.attekintes = () => {
  $('#main').innerHTML = `<h2>Áttekintés és közzététel</h2>${published ? '' : `<div class="warn" style="margin-bottom:12px"><b>A közzétett tartalom nem érhető el.</b> Az admin ezt a címet próbálta megnyitni: <code>${esc(siteBase())}content/site.js</code>. Nyisd meg ezt a címet külön lapon: ha 404-et kapsz, a weboldal fájljai (a content mappa) még nincsenek feltöltve a tárházba, vagy a GitHub Pages nincs bekapcsolva. Ellenőrizd a Beállításokban a tárház nevét is.</div>`}<div class="card"><p>A módosítások először <b>vázlatként</b> mentődnek (Firebase). A weboldalon csak a <b>Közzététel</b> után jelennek meg: ilyenkor a rendszer egyetlen mentéssel feltölti a tartalmat és a képeket a weboldal tárhelyére (GitHub). Az oldalon a változás kb. 1–2 perc múlva látszik.</p>
  <p class="muted">Süti-tájékoztató verziószáma jelenleg: <b>${meta.cookieVersion}</b>. Hirdetések: <b>${S.hirdetesek.length}</b>, receptek: <b>${S.receptek.length}</b>, blogbejegyzések: <b>${S.blog.length}</b>.</p>
  ${DF.list.length ? `<h3>Nem közzétett változások (${DF.list.length})</h3>${DF.list.map(c => `<div class="item changed"><span class="chg">${c.kind}</span><div class="t">${esc(c.label)}</div><button data-tab="${c.tab}">Megnyitás</button></div>`).join('')}` : '<p class="muted">Nincs közzétételre váró változás.</p>'}
  <div class="row"><button class="primary" data-act="publish">Közzététel a weboldalra</button><button data-act="download">Fájlok letöltése (kézi feltöltéshez)</button><button data-act="sync">Szinkronizálás a közzétett oldalról</button></div><p id="pubmsg" class="muted"></p></div>
  <div class="card"><h3 style="margin-top:0">Közzétett változatok (GitHub-előzmények)</h3><p class="muted">Minden közzététel külön változat. Bármelyik visszatölthető vázlatként.</p><div class="row" style="margin-top:0"><button data-act="pub-hist">Közzétett változatok betöltése</button></div><div id="pubhist"></div></div>
  <div class="warn">A szerkesztők személyes adatai (e-mail, belépési idő) a Firebase-ben maradnak; a látogatók böngészője a Firebase-hez nem fordul. Jelszót, tokent vagy admin-címet a weboldal kódjába soha ne írj.</div>`;
};

V.kapcsolat = () => {
  const c = S.contact.contact, h = S.contact.hours;
  const row = d => { const x = h.find(r => r.d === d) || { d, s: [] }, s = x.s.map(t => t.split('-')); return `<tr data-d="${d}"><td><b>${DAYS[d]}</b></td><td><label class="inl"><input type="checkbox" class="zarva" ${x.s.length ? '' : 'checked'}> Zárva</label></td>` +
    [0, 1, 2].map(i => `<td><input type="time" class="a" value="${esc(s[i] ? s[i][0] : '')}"> – <input type="time" class="b" value="${esc(s[i] ? s[i][1] : '')}"></td>`).join('') + '</tr>'; };
  $('#main').innerHTML = `<h2>Kapcsolat és nyitvatartás</h2>${chgBanner('kapcsolat')}<div class="card"><p class="muted">Az itt megadott adatok a weboldal minden helyén (főoldal, telefonpanel, impresszum, tájékoztatók, aloldalak, színezők lábléce) automatikusan megváltoznak.</p>
  <div class="g2"><div><label>Telefonszám</label><input id="c-phone" value="${esc(c.phone)}"></div><div><label>E-mail-cím</label><input id="c-email" value="${esc(c.email)}"></div></div>
  <label>Cím (irányítószámmal)</label><input id="c-address" value="${esc(c.address)}">
  <div class="g2"><div><label>Facebook-oldal címe</label><input id="c-fb" value="${esc(c.facebook)}"></div><div><label>Instagram-oldal címe</label><input id="c-ig" value="${esc(c.instagram)}"></div></div>
  <h3>Nyitvatartás</h3><p class="muted">Naponta legfeljebb három időszak (pl. ebédszünettel). A „Zárva” kipipálva a napot zárttá teszi.</p>
  <div style="overflow:auto"><table class="h" id="hours">${[1, 2, 3, 4, 5, 6, 0].map(row).join('')}</table></div>
  <div class="row"><button class="primary" data-act="save-contact">Mentés (vázlat)</button></div></div>`;
};
function saveContact() {
  const g = id => $(id).value.trim(), er = [];
  const c = { phone: g('#c-phone'), email: g('#c-email'), address: g('#c-address'), facebook: g('#c-fb'), instagram: g('#c-ig') };
  if (!/^[+\d][\d\s()/-]{5,}$/.test(c.phone)) er.push('A telefonszám formátuma hibás.');
  if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(c.email)) er.push('Az e-mail-cím hibás.');
  if (c.address.length < 8) er.push('A cím túl rövid.');
  if (!/^https:\/\//.test(c.facebook) || !/^https:\/\//.test(c.instagram)) er.push('A közösségi oldalak címe https:// kezdetű legyen.');
  const hours = [];
  $('#hours').querySelectorAll('tr').forEach(tr => { const d = +tr.dataset.d, s = [];
    if (!tr.querySelector('.zarva').checked) { const a = tr.querySelectorAll('.a'), b = tr.querySelectorAll('.b'); a.forEach((x, i) => { if (x.value && b[i].value) { if (b[i].value <= x.value) er.push(DAYS[d] + ': a zárás a nyitás után legyen.'); s.push(x.value + '-' + b[i].value); } }); if (!s.length) er.push(DAYS[d] + ': adj meg időszakot, vagy jelöld zártnak.'); }
    hours.push({ d, s }); });
  if (er.length) return toast(er[0], true);
  hours.sort((x, y) => x.d - y.d); S.contact = { contact: c, hours };
  saveDoc('contact', S.contact).then(() => { toast('Mentve (vázlat).'); pubState(); }).catch(fail);
}

function legalView(key, title, hint) {
  const b = S[key];
  $('#main').innerHTML = `<h2>${title}</h2>${chgBanner(key)}<div class="card"><p class="muted">${hint} A <code>{{tel}}</code>, <code>{{email}}</code>, <code>{{cim}}</code>, <code>{{telhref}}</code> jelek automatikusan a Kapcsolat fülön megadott adatra cserélődnek.</p>${rte(key, b.html)}
  <label>Dátum (a szöveg alján jelenik meg)</label><input id="l-date" value="${esc(b.date)}">
  ${key === 'adatkezeles' ? `<label class="inl"><input type="checkbox" id="l-bump" checked> Új süti-tájékoztató verziószám (a látogatóknak újra el kell fogadniuk a sütibeállítást) – jelenlegi: ${meta.cookieVersion}</label>` : ''}
  <div class="row"><button class="primary" data-act="save-legal" data-k="${key}">Mentés (vázlat)</button><button data-act="legal-today" data-k="${key}">Dátum: ma</button></div></div>`;
}
V.impresszum = () => legalView('impresszum', 'Impresszum', 'Az impresszum kötelező tartalmi elemeit (név, székhely, elérhetőség, nyilvántartási adatok, hatóságok) ne töröld.');
V.adatkezeles = () => legalView('adatkezeles', 'Adatkezelési és süti tájékoztató', 'Minden módosításnál javasolt az új verziószám.');
async function saveLegal(k) {
  const html = rteGet(k); if (html.length < 200) return toast('A szöveg túl rövid – véletlen törlés?', true);
  const changed = html !== sanitize(S[k].html);
  S[k] = { html, date: $('#l-date').value.trim() || huDate() };
  if (k === 'adatkezeles' && $('#l-bump') && $('#l-bump').checked && changed) { meta.cookieVersion = (meta.cookieVersion || 1) + 1; await saveDoc('meta', meta); }
  try { await saveDoc(k, S[k]); toast('Mentve (vázlat)' + (k === 'adatkezeles' && changed ? '. Süti-verziószám: ' + meta.cookieVersion : '.')); go(tab); } catch (e) { fail(e); }
}

/* --- receptek --- */
function listView(key, title, items, label, sub, tabKey) {
  $('#main').innerHTML = `<h2>${title}</h2><div class="row"><button class="primary" data-act="new-${key}">+ Új ${label}</button><input id="q" placeholder="Keresés…" style="max-width:260px"></div><div id="list"></div><div id="dels"></div>`;
  const draw = () => { const q = $('#q').value.toLowerCase(); $('#list').innerHTML = items.filter(x => !q || (x.name || x.title || '').toLowerCase().includes(q)).map(x => `<div class="item ${DF.items[x.id] ? 'changed' : ''}"><div class="t"><b>${esc(x.name || x.title)}</b>${chg(x.id)}<small>${esc(sub(x))}</small></div><button data-act="edit-${key}" data-id="${x.id}">Szerkesztés</button><button class="danger" data-act="del-${key}" data-id="${x.id}">Törlés</button></div>`).join('') || '<p class="muted">Nincs elem.</p>'; };
  $('#q').oninput = draw; draw();
  const d = DF.del[tabKey]; if (d && d.length) $('#dels').innerHTML = '<div class="chgbar"><b>Törölve, a közzétételig még látszik az élő oldalon:</b> ' + d.map(esc).join(', ') + '</div>';
}
V.receptek = () => listView('recept', 'Receptek', S.receptek, 'recept', r => r.cat + ' · ' + r.serv, 'receptek');
const lines = id => $(id).value.split('\n').map(x => x.trim()).filter(Boolean);
function receptForm(id) {
  const r = S.receptek.find(x => x.id === id) || { id: uid(), name: '', cat: '', desc: '', serv: '', prep: '', cook: '', oven: '', ingredients: [], steps: [], tip: '', allergens: '', isNew: true };
  const cats = [...new Set(S.receptek.map(x => x.cat))];
  $('#main').innerHTML = `<h2>${r.isNew ? 'Új recept' : 'Recept szerkesztése'}</h2><div class="card"><label>Név</label><input id="r-name" value="${esc(r.name)}">
  <div class="g2"><div><label>Kategória</label><input id="r-cat" list="cats" value="${esc(r.cat)}"><datalist id="cats">${cats.map(c => `<option value="${esc(c)}">`).join('')}</datalist></div><div><label>Adag</label><input id="r-serv" value="${esc(r.serv)}"></div></div>
  <label>Rövid leírás</label><input id="r-desc" value="${esc(r.desc)}"><div class="g2"><div><label>Előkészítés</label><input id="r-prep" value="${esc(r.prep)}"></div><div><label>Főzés / sütés</label><input id="r-cook" value="${esc(r.cook)}"></div></div>
  <label>Sütőbeállítás (ha van)</label><input id="r-oven" value="${esc(r.oven)}"><label>Hozzávalók (soronként egy)</label><textarea id="r-ing">${esc((r.ingredients || []).join('\n'))}</textarea>
  <label>Elkészítés (lépésenként egy sor)</label><textarea id="r-steps" style="min-height:160px">${esc((r.steps || []).join('\n'))}</textarea><label>Tipp, tárolás</label><input id="r-tip" value="${esc(r.tip)}"><label>Allergének</label><input id="r-all" value="${esc(r.allergens)}">
  <div class="row"><button class="primary" data-act="save-recept" data-id="${r.id}" data-new="${r.isNew ? 1 : ''}">Mentés (vázlat)</button><button data-act="back">Mégse</button></div></div>`;
}
async function saveRecept(id, isNew) {
  const r = { id, name: $('#r-name').value.trim(), cat: $('#r-cat').value.trim(), desc: $('#r-desc').value.trim(), serv: $('#r-serv').value.trim(), prep: $('#r-prep').value.trim(), cook: $('#r-cook').value.trim(), oven: $('#r-oven').value.trim(), ingredients: lines('#r-ing'), steps: lines('#r-steps'), tip: $('#r-tip').value.trim(), allergens: $('#r-all').value.trim() };
  if (!r.name || !r.cat || !r.ingredients.length || !r.steps.length) return toast('A név, kategória, hozzávalók és az elkészítés kötelező.', true);
  if (isNew) S.receptek.push(r); else S.receptek[S.receptek.findIndex(x => x.id === id)] = r;
  try { await saveDoc('receptek', { list: S.receptek }); toast('Mentve (vázlat).'); go('receptek'); } catch (e) { fail(e); }
}

/* --- blog --- */
V.blog = () => listView('blog', 'Blogbejegyzések', S.blog, 'bejegyzés', b => b.date || '', 'blog');
async function blogImgSrc(b) { if (b.pending) { const d = await idb.get('blog:' + b.id); return d || ''; } return b.image ? siteBase() + b.image : ''; }
async function blogForm(id) {
  const b = S.blog.find(x => x.id === id) || { id: uid(), title: '', date: today(), body: '', image: '', imageAlt: '', isNew: true };
  const src = await blogImgSrc(b);
  $('#main').innerHTML = `<h2>${b.isNew ? 'Új bejegyzés' : 'Bejegyzés szerkesztése'}</h2><div class="card"><label>Cím</label><input id="b-title" value="${esc(b.title)}"><label>Dátum</label><input id="b-date" type="date" value="${esc(b.date)}">
  <label>Kép (nem kötelező)</label><input id="b-file" type="file" accept="image/*"><div id="b-prev">${src ? `<img src="${esc(src)}" style="max-width:260px;border-radius:8px;margin-top:8px"><div><label class="inl"><input type="checkbox" id="b-rm"> Kép eltávolítása</label></div>` : ''}</div>
  <label>Kép leírása (képernyőolvasónak)</label><input id="b-alt" value="${esc(b.imageAlt || '')}"><label>Kép mérete az oldalon</label>${sizeSelect('id="b-size"', b.imageSize)}<label>Szöveg</label>${rte('blog', b.body)}
  <div class="row"><button class="primary" data-act="save-blog" data-id="${b.id}" data-new="${b.isNew ? 1 : ''}">Mentés (vázlat)</button><button data-act="back">Mégse</button></div></div>`;
}
async function saveBlog(id, isNew) {
  const old = S.blog.find(x => x.id === id) || {}, b = { id, title: $('#b-title').value.trim(), date: $('#b-date').value || today(), body: rteGet('blog'), image: old.image || '', imageAlt: $('#b-alt').value.trim(), imageSize: +$('#b-size').value || 100, pending: old.pending };
  if (!b.title || b.body.length < 5) return toast('A cím és a szöveg kötelező.', true);
  const f = $('#b-file').files[0];
  try {
    if ($('#b-rm') && $('#b-rm').checked) { b.image = ''; b.pending = false; await idb.del('blog:' + id); }
    if (f) { const img = await loadImg(f), k = Math.min(1, 1200 / img.width); await idb.set('blog:' + id, render2jpg(img, Math.round(img.width * k), Math.round(img.height * k))); b.pending = true; b.image = 'kepek/blog/' + id + '.jpg'; }
    if (isNew) S.blog.push(b); else S.blog[S.blog.findIndex(x => x.id === id)] = b;
    await saveDoc('blog', { list: S.blog.map(x => ({ ...x })) }); toast('Mentve (vázlat).'); go('blog');
  } catch (e) { fail(e); }
}

/* --- hírek --- */
V.hirek = () => listView('hirek', 'Hírek (a főoldali hírablak)', S.hirek, 'hír', h => (h.date || '') + ' · ' + h.images.length + ' kép', 'hirek');
let NEWS = null, repoCache = null;
async function repoFiles(force) {
  if (repoCache && !force) return repoCache;
  try { const br = settings.branch || 'main', ref = await gh('/git/ref/heads/' + encodeURIComponent(br)), cm = await gh('/git/commits/' + ref.object.sha), tr = await gh('/git/trees/' + cm.tree.sha + '?recursive=1'); const f = {}; tr.tree.forEach(t => { if (t.type === 'blob') f[t.path] = t.sha; }); repoCache = f; } catch (e) { repoCache = null; }
  return repoCache;
}
async function knownFiles() {       // a tárház képei + a hirdetések jövőbeli AD1, AD2… nevei
  const f = Object.assign({}, await repoFiles() || {});
  Object.keys(f).forEach(p => { if (/^hirdetesek\/AD\d+\./i.test(p)) delete f[p]; });
  S.hirdetesek.forEach((a, i) => { f['hirdetesek/AD' + (i + 1) + '.' + (a.pending ? 'jpg' : ((a.file.split('.').pop() || 'jpg').toLowerCase()))] = 'ad:' + i; });
  return f;
}
function readNewsFields() { const h = NEWS; h.title = $('#n-title').value.trim(); h.date = $('#n-date').value || today(); h.text = $('#n-text').value; h.fbUrl = $('#n-fburl').value.trim(); h.fbLabel = $('#n-fblabel').value.trim(); h.fbHide = $('#n-fbhide').checked; }
async function newsForm(id) {
  const h = S.hirek.find(x => x.id === id);
  NEWS = h ? JSON.parse(JSON.stringify(h)) : { id: uid(), title: '', date: today(), text: '', images: [], fbUrl: '', fbLabel: '', fbHide: false, isNew: true };
  return renderNewsForm();
}
async function renderNewsForm() {
  const files = await knownFiles(), h = NEWS;
  const thumbs = await Promise.all(h.images.map(async (im, i) => {
    let src = '', note = '';
    if (im.pend) { src = (await idb.get('img:' + im.ref)) || ''; note = 'új kép – a Közzététellel kerül a tárhelyre'; }
    else { const p = resolveRef(im.ref, files); if (p) { src = String(files[p]).startsWith('ad:') ? await adThumb(S.hirdetesek[+files[p].slice(3)]) : siteBase() + p; note = p; } else note = repoCache ? 'ilyen nevű kép nem található a tárházban' : 'nem ellenőrizhető (GitHub-token nélkül)'; }
    return `<div class="item"><img src="${esc(src)}" alt="" style="width:120px;height:60px;object-fit:cover;border-radius:6px;background:#e5eae6"><div class="t"><b>${esc(im.ref)}</b><small>${esc(note)}</small></div>${sizeSelect('data-nsize="' + i + '"', im.size)}<button data-act="n-up" data-i="${i}">↑</button><button data-act="n-down" data-i="${i}">↓</button><button class="danger" data-act="n-rm" data-i="${i}">✕</button></div>`;
  }));
  const names = [...new Set(Object.keys(files).filter(p => IMGRE.test(p)).map(p => p.split('/').pop()).concat(S.hirdetesek.map((a, i) => 'AD' + (i + 1))))];
  $('#main').innerHTML = `<h2>${h.isNew ? 'Új hír' : 'Hír szerkesztése'}</h2><div class="card"><label>Cím</label><input id="n-title" value="${esc(h.title)}"><label>Dátum</label><input id="n-date" type="date" value="${esc(h.date)}">
  <label>Szöveg (üres sor = új bekezdés)</label><textarea id="n-text" style="min-height:140px">${esc(h.text)}</textarea>
  <h3>Képek (legfeljebb 10)</h3><div id="n-imgs">${thumbs.join('') || '<p class="muted">Nincs kép.</p>'}</div>
  <label>Új kép feltöltése a gépedről (több is választható)</label><input type="file" id="n-files" accept="image/*" multiple>
  <label>Vagy a tárházban már meglévő kép fájlneve (pl. <code>AD1</code> = az 1. hirdetés képe, vagy <code>kep.png</code>)</label>
  <div class="row" style="margin-top:0"><input id="n-ref" list="n-names" placeholder="AD1" style="max-width:320px"><datalist id="n-names">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist><button data-act="n-addref">Hozzáadás</button></div>
  <h3>Facebook-gomb</h3><label class="inl"><input type="checkbox" id="n-fbhide" ${h.fbHide ? 'checked' : ''}> Ne jelenjen meg gomb ennél a hírnél</label>
  <div class="g2"><div><label>Gomb felirata (üresen: „Megtekintés Facebookon”)</label><input id="n-fblabel" value="${esc(h.fbLabel)}"></div><div><label>Gomb hivatkozása (üresen: a gyógyszertár Facebook-oldala)</label><input id="n-fburl" placeholder="https://…" value="${esc(h.fbUrl)}"></div></div>
  <div class="row"><button class="primary" data-act="save-hirek" data-id="${h.id}" data-new="${h.isNew ? 1 : ''}">Mentés (vázlat)</button><button data-act="back">Mégse</button></div></div>`;
}
async function saveNews(id, isNew) {
  readNewsFields(); const h = NEWS;
  if (!h.title || !h.text.trim()) return toast('A cím és a szöveg kötelező.', true);
  if (h.fbUrl && !/^https:\/\//.test(h.fbUrl)) return toast('A Facebook-gomb hivatkozása https:// kezdetű legyen.', true);
  const item = { id, title: h.title, date: h.date, text: h.text, images: h.images, fbUrl: h.fbUrl, fbLabel: h.fbLabel, fbHide: h.fbHide };
  if (isNew) S.hirek.push(item); else S.hirek[S.hirek.findIndex(x => x.id === id)] = item;
  try { await saveDoc('hirek', { list: S.hirek }); toast('Mentve (vázlat).'); go('hirek'); } catch (e) { fail(e); }
}
document.addEventListener('change', e => { const d = e.target.dataset; if (d && d.nsize !== undefined && NEWS) NEWS.images[+d.nsize].size = +e.target.value; });
document.addEventListener('change', async e => {
  if (e.target.id !== 'n-files' || !NEWS) return; readNewsFields();
  try { for (const f of e.target.files) { if (NEWS.images.length >= 10) { toast('Legfeljebb 10 kép lehet.', true); break; }
      const img = await loadImg(f), k = Math.min(1, 1400 / img.width), path = 'kepek/hirek/' + NEWS.id + '-' + uid() + '.jpg';
      await idb.set('img:' + path, render2jpg(img, Math.round(img.width * k), Math.round(img.height * k))); NEWS.images.push({ ref: path, pend: true }); }
    renderNewsForm(); } catch (err) { fail(err); }
});

const RULES_TXT = `rules_version = '2';
// Ezt a szabályt a Firebase konzolban kell beilleszteni (Firestore Database → Szabályok). NE kerüljön a nyilvános tárházba kitöltve!
// Cseréld ki az ADMIN_EMAIL_IDE sort a saját Google-fiókod e-mail-címére (több szerkesztő: vesszővel elválasztva).
service cloud.firestore {
  match /databases/{database}/documents {

    function isAdmin() {
      return request.auth != null
          && request.auth.token.email_verified == true
          && request.auth.token.email in ['__EMAIL__'];
    }

    // Vázlatok, beállítások: csak az admin olvashatja és írhatja. A látogatók semmit nem érnek el.
    match /site/{docId} {
      allow read, write: if isAdmin();
    }

    // Előzmények (verziótörténet): csak az admin olvashatja és írhatja.
    match /history/{docId} {
      allow read, write: if isAdmin();
    }

    // Statisztika (csak ha átváltasz Firestore-ra): a látogatói böngésző CSAK létrehozhat, olvasni/módosítani/törölni nem.
    match /stat_events/{id} {
      allow create: if request.resource.data.keys().hasOnly(['v','oldal','esemeny','eszkoz','rendszer','megjelenites','nyelv','forras','domain','utm_source','utm_medium','utm_campaign','t','expireAt'])
                    && request.resource.data.keys().hasAll(['oldal','esemeny','t','expireAt'])
                    && request.resource.data.oldal is string && request.resource.data.oldal.size() < 80
                    && request.resource.data.esemeny is string && request.resource.data.esemeny.size() < 40
                    && request.resource.data.t is timestamp
                    && request.resource.data.t > request.time - duration.value(2, 'h')
                    && request.resource.data.t < request.time + duration.value(2, 'h')
                    && request.resource.data.expireAt is timestamp;
      allow read, delete: if isAdmin();
      allow update: if false;
    }

    // Napi összesítők (a nyers mérési napló 90 nap után törlődik, az összesítők megmaradnak): csak az admin.
    match /stat_daily/{day} {
      allow read, write: if isAdmin();
    }

    match /{document=**} { allow read, write: if false; }
  }
}
`;
const rulesText = () => RULES_TXT.replace(/__EMAIL__/g, ((user && user.email) || 'ide-a-sajat-email-cimed@gmail.com').replace(/['\\]/g, ''));
async function checkRules() {
  const out = $('#rules-out'); out.innerHTML = '<p class="muted">Ellenőrzés…</p>'; const res = [];
  for (const [c, n] of [['site', 'vázlatok'], ['history', 'előzmények'], ['stat_daily', 'napi statisztika-összesítők'], ['stat_events', 'statisztika (olvasás)']]) {
    try { await getDocs(query(collection(db, c), limit(1))); res.push(`<div class="item"><span class="chg" style="background:#2e7d32;color:#fff">rendben</span><div class="t">${n} (<code>${c}</code>)</div></div>`); }
    catch (e) { res.push(`<div class="item changed"><span class="chg">hiba</span><div class="t">${n} (<code>${c}</code>)<small>${esc(e.code || e.message)}</small></div></div>`); }
  }
  out.innerHTML = res.join('') + '<p class="muted">Ahol „hiba” áll, ott a Firestore-szabály nincs frissítve: másold be az alábbi szabályokat a Firebase konzolban (Firestore → Rules), majd Publish.</p>';
}
/* --- rendkívüli nyitvatartás --- */
const EXC_MODES = { zarva: 'egész nap zárva', egesz: 'egész nap nyitva', ido: 'megadott időszak' };
const dayHu = s => { const d = new Date(s + 'T00:00:00'); return s.replace(/-/g, '. ') + '. (' + ['vas', 'hét', 'kedd', 'sze', 'csüt', 'pén', 'szo'][d.getDay()] + ')'; };
function excTitle(x) { const mode = x.mode === 'ido' ? (x.slots || []).join(', ') : (EXC_MODES[x.mode] || ''); return (x.from || '?') + (x.to && x.to !== x.from ? ' – ' + x.to : '') + ' · ' + mode; }
V.rendkivuli = () => {
  const t = today(), items = S.rendkivuli.slice().sort((a, b) => a.from.localeCompare(b.from));
  $('#main').innerHTML = `<h2>Rendkívüli nyitvatartás</h2>${chgBanner('rendkivuli')}<div class="card"><p>Itt adhatsz meg a megszokottól eltérő napot vagy napokat (ünnep, ügyelet, rövidebb nyitva tartás). Az adott napon ez <b>felülírja az állandó nyitvatartást</b>, és a weboldalon kiemelten, lila színnel jelenik meg (főoldali kártya, nyitvatartási táblázat, lebegő telefonpanel). A kiírt szöveg nem kötelező: üresen csak a „Rendkívüli nyitvatartás” felirat látszik.</p><div class="row"><button class="primary" data-act="new-rendk">+ Új rendkívüli nyitvatartás</button></div></div>
  <div id="list">${items.map(x => `<div class="item ${DF.items[x.id] ? 'changed' : ''}"><div class="t"><b>${esc(x.title)}</b>${chg(x.id)}${(x.to || x.from) < t ? ' <span class="muted">(lejárt)</span>' : ''}<small>${esc(x.note || 'nincs egyedi szöveg')}</small></div><button data-act="edit-rendk" data-id="${x.id}">Szerkesztés</button><button class="danger" data-act="del-rendk" data-id="${x.id}">Törlés</button></div>`).join('') || '<p class="muted">Nincs rendkívüli nyitvatartás beállítva.</p>'}</div>${DF.del.rendkivuli && DF.del.rendkivuli.length ? '<div class="chgbar"><b>Törölve, a közzétételig még látszik az élő oldalon:</b> ' + DF.del.rendkivuli.map(esc).join(', ') + '</div>' : ''}`;
};
function rendkForm(id) {
  const x = S.rendkivuli.find(r => r.id === id) || { id: uid(), from: today(), to: '', mode: 'zarva', slots: [], note: '', isNew: true };
  const s = (x.slots || []).map(v => v.split('-'));
  $('#main').innerHTML = `<h2>${x.isNew ? 'Új rendkívüli nyitvatartás' : 'Rendkívüli nyitvatartás szerkesztése'}</h2><div class="card">
  <div class="g2"><div><label>Első nap</label><input type="date" id="r-from" value="${esc(x.from)}"></div><div><label>Utolsó nap (üresen: csak ez az egy nap)</label><input type="date" id="r-to" value="${esc(x.to && x.to !== x.from ? x.to : '')}"></div></div>
  <label>Mód</label><select id="r-mode">${Object.entries(EXC_MODES).map(([k, n]) => `<option value="${k}" ${x.mode === k ? 'selected' : ''}>${n[0].toUpperCase() + n.slice(1)}${k === 'ido' ? ' (perc pontosan)' : ''}</option>`).join('')}</select>
  <div id="r-slots" style="${x.mode === 'ido' ? '' : 'display:none'}"><label>Nyitvatartási időszak(ok) – legfeljebb három, perc pontossággal</label>${[0, 1, 2].map(i => `<div class="row" style="margin-top:4px"><input type="time" class="rs-a" value="${esc(s[i] ? s[i][0] : '')}" style="width:130px"> – <input type="time" class="rs-b" value="${esc(s[i] ? s[i][1] : '')}" style="width:130px"></div>`).join('')}</div>
  <label>Tájékoztató szöveg (nem kötelező; pl. „December 24-én 12 óráig tartunk nyitva”)</label><textarea id="r-note" maxlength="200">${esc(x.note || '')}</textarea>
  <div class="row"><button class="primary" data-act="save-rendk" data-id="${x.id}" data-new="${x.isNew ? 1 : ''}">Mentés (vázlat)</button><button data-act="back">Mégse</button></div></div>`;
}
document.addEventListener('change', e => { if (e.target.id === 'r-mode') $('#r-slots').style.display = e.target.value === 'ido' ? '' : 'none'; });
async function saveRendk(id, isNew) {
  const from = $('#r-from').value, to = $('#r-to').value, mode = $('#r-mode').value, note = $('#r-note').value.trim().slice(0, 200), slots = [];
  if (!from) return toast('Az első nap megadása kötelező.', true);
  if (to && to < from) return toast('Az utolsó nap nem lehet korábbi az elsőnél.', true);
  if (mode === 'ido') { const a = document.querySelectorAll('.rs-a'), b = document.querySelectorAll('.rs-b');
    for (let i = 0; i < a.length; i++) { if (!a[i].value && !b[i].value) continue; if (!a[i].value || !b[i].value || b[i].value <= a[i].value) return toast((i + 1) + '. időszak: a zárás a nyitás után legyen.', true); slots.push(a[i].value + '-' + b[i].value); }
    if (!slots.length) return toast('Adj meg legalább egy időszakot.', true); }
  const x = { id, from, to: to && to !== from ? to : '', mode, slots, note }; x.title = excTitle(x);
  if (isNew) S.rendkivuli.push(x); else S.rendkivuli[S.rendkivuli.findIndex(r => r.id === id)] = x;
  S.rendkivuli.sort((p, q) => p.from.localeCompare(q.from));
  try { await saveDoc('rendkivuli', { list: S.rendkivuli }); toast('Mentve (vázlat).'); go('rendkivuli'); } catch (e) { fail(e); }
}

/* --- színezők --- */
V.szinezok = () => {
  $('#main').innerHTML = `<h2>Színezők</h2>${chgBanner('szinezok')}<div class="row"><button class="primary" data-act="new-szinezo">+ Új színező</button></div><p class="muted">A sorszám a lista sorrendje, az oldalon is ez a számozás jelenik meg. Mozgatás a nyilakkal, vagy a szerkesztésnél a sorszám megadásával.</p><div id="list">${S.szinezok.map((c, i) => `<div class="item ${DF.items[c.id] ? 'changed' : ''}"><b style="min-width:2.4em">${i + 1}.</b><div class="t"><b>${esc(c.title)}</b>${chg(c.id)}<small>${c.pend ? 'új kép, még nincs feltöltve' : esc(c.full)}</small></div><button data-act="col-up" data-i="${i}" ${i ? '' : 'disabled'}>↑</button><button data-act="col-down" data-i="${i}" ${i < S.szinezok.length - 1 ? '' : 'disabled'}>↓</button><button data-act="edit-szinezo" data-id="${c.id}">Szerkesztés</button><button class="danger" data-act="del-szinezo" data-id="${c.id}">Törlés</button></div>`).join('')}</div>${DF.del.szinezok && DF.del.szinezok.length ? '<div class="chgbar"><b>Törölve, a közzétételig még látszik az élő oldalon:</b> ' + DF.del.szinezok.map(esc).join(', ') + '</div>' : ''}`;
};
function szinezoForm(id) {
  const c = S.szinezok.find(x => x.id === id) || { id: 's' + uid(), title: '', isNew: true };
  $('#main').innerHTML = `<h2>${c.isNew ? 'Új színező' : 'Színező szerkesztése'}</h2><div class="card"><label>Cím</label><input id="c-title" value="${esc(c.title)}">
  <label>${c.isNew ? 'Kép (fekete-fehér rajz, álló vagy fekvő; a rendszer méretezi)' : 'Új kép (nem kötelező – üresen az eddigi marad)'}</label><input type="file" id="c-file" accept="image/*">
  ${c.isNew ? '' : `<p><img src="${esc(c.pend ? '' : siteBase() + c.thumb)}" alt="" style="max-width:200px;border-radius:8px;border:1px solid #dde5df"></p>`}
  <label>Sorszám (hányadik legyen a színezők között)</label><input type="number" id="c-pos" min="1" max="${S.szinezok.length + (c.isNew ? 1 : 0)}" value="${c.isNew ? S.szinezok.length + 1 : S.szinezok.findIndex(x => x.id === c.id) + 1}" style="max-width:120px">
  <div class="row"><button class="primary" data-act="save-szinezo" data-id="${c.id}" data-new="${c.isNew ? 1 : ''}">Mentés (vázlat)</button><button data-act="back">Mégse</button></div></div>`;
}
async function saveSzinezo(id, isNew) {
  const title = $('#c-title').value.trim(), f = $('#c-file').files[0]; if (!title) return toast('A cím kötelező.', true);
  if (isNew && !f) return toast('Kép feltöltése kötelező.', true);
  const old = S.szinezok.find(x => x.id === id) || {}, c = { id, title, full: old.full || 'szinezok/' + id + '.jpg', thumb: old.thumb || 'szinezok/' + id + '-t.jpg', pend: !!old.pend };
  try { if (f) { const img = await loadImg(f), sc = (m) => Math.min(1, m / Math.max(img.width, img.height)), cv = (m) => { const k = sc(m), cn = document.createElement('canvas'); cn.width = Math.round(img.width * k); cn.height = Math.round(img.height * k); const g = cn.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cn.width, cn.height); g.drawImage(img, 0, 0, cn.width, cn.height); return cn.toDataURL('image/jpeg', .88); };
      await idb.set('col:' + id + ':f', cv(1400)); await idb.set('col:' + id + ':t', cv(420)); c.pend = true; }
    if (isNew) S.szinezok.push(c); else S.szinezok[S.szinezok.findIndex(x => x.id === id)] = c;
    { const pos = Math.max(1, Math.min(S.szinezok.length, parseInt($('#c-pos').value, 10) || S.szinezok.length)) - 1, cur = S.szinezok.findIndex(x => x.id === id); if (cur !== pos) { const [mv] = S.szinezok.splice(cur, 1); S.szinezok.splice(pos, 0, mv); } }
    await saveDoc('szinezok', { list: S.szinezok }); toast('Mentve (vázlat).'); go('szinezok'); } catch (e) { fail(e); }
}

/* --- főoldal szövegei, vélemények, alkalmazás-ikon --- */
V.szovegek = () => {
  const groups = [...new Set(TEXTS.map(t => t.group))];
  $('#main').innerHTML = `<h2>Főoldal szövegei</h2>${chgBanner('szovegek')}<div class="card"><p class="muted">Az üresen hagyott mező az eredeti szöveget jelenti (halványan látszik a mezőben). A <code>**dupla csillag**</code> közötti szöveg félkövér lesz.</p>` + groups.map(g => `<h3>${esc(g)}</h3>` + TEXTS.filter(t => t.group === g).map(t => `<label>${esc(t.label)}</label>` + (t.ml ? `<textarea data-tx="${t.key}" placeholder="${esc(t.def)}">${esc(S.szovegek[t.key] || '')}</textarea>` : `<input data-tx="${t.key}" placeholder="${esc(t.def)}" value="${esc(S.szovegek[t.key] || '')}">`)).join('')).join('') + `<div class="row"><button class="primary" data-act="save-texts">Mentés (vázlat)</button></div></div>`;
};
async function saveTexts() {
  const m = {}; document.querySelectorAll('[data-tx]').forEach(el => { const t = TEXTS.find(x => x.key === el.dataset.tx), v = el.value.trim(); if (v && v !== t.def) m[t.key] = v.slice(0, 600); });
  S.szovegek = m; try { await saveDoc('szovegek', { map: m }); toast('Mentve (vázlat).'); go('szovegek'); } catch (e) { fail(e); }
}
V.velemenyek = () => listView('velemeny', 'Vélemények („Betegeink mondták rólunk”)', S.velemenyek, 'vélemény', v => '★'.repeat(v.stars || 5) + ' · ' + (v.source || ''), 'velemenyek');
function velemenyForm(id) {
  const v = S.velemenyek.find(x => x.id === id) || { id: uid(), title: '', stars: 5, source: 'Google-értékelés', isNew: true };
  $('#main').innerHTML = `<h2>${v.isNew ? 'Új vélemény' : 'Vélemény szerkesztése'}</h2><div class="card"><label>Szöveg (idézőjelek nélkül)</label><textarea id="v-text">${esc(v.title)}</textarea>
  <div class="g2"><div><label>Csillagok száma</label><select id="v-stars">${[5, 4, 3, 2, 1].map(n => `<option value="${n}" ${(v.stars || 5) === n ? 'selected' : ''}>${'★'.repeat(n)} (${n})</option>`).join('')}</select></div><div><label>Forrás felirata</label><input id="v-src" value="${esc(v.source)}"></div></div>
  <p class="muted">Ha a forrás szövegében szerepel a „Google”, a Google-ikon is megjelenik.</p><div class="row"><button class="primary" data-act="save-velemeny" data-id="${v.id}" data-new="${v.isNew ? 1 : ''}">Mentés (vázlat)</button><button data-act="back">Mégse</button></div></div>`;
}
async function saveVelemeny(id, isNew) {
  const v = { id, title: $('#v-text').value.trim(), stars: +$('#v-stars').value || 5, source: $('#v-src').value.trim() || 'Google-értékelés' };
  if (!v.title) return toast('A szöveg kötelező.', true);
  if (isNew) S.velemenyek.push(v); else S.velemenyek[S.velemenyek.findIndex(x => x.id === id)] = v;
  try { await saveDoc('velemenyek', { list: S.velemenyek }); toast('Mentve (vázlat).'); go('velemenyek'); } catch (e) { fail(e); }
}
V.pwa = async () => {
  const p = S.pwa, cur = p.custom ? (p.pending ? (await idb.get('pwa:192')) || '' : siteBase() + 'ikon/icon-192.png') : siteBase() + 'icon-192.png';
  $('#main').innerHTML = `<h2>Alkalmazás-ikon (PWA)</h2>${chgBanner('pwa')}<div class="card"><p>Ez az ikon jelenik meg a telepített alkalmazásnál (kezdőképernyő) és a böngészőfülön. Jelenleg: <b>${p.custom ? 'egyedi ikon' + (p.pending ? ' (még nincs közzétéve)' : '') : 'az eredeti ikon'}</b>.</p>
  <img src="${esc(cur)}" alt="" style="width:120px;height:120px;border-radius:24px;background:#e5eae6;border:1px solid #dde5df">
  <label>Új ikon feltöltése (négyzetes kép, legalább 512 × 512 px, PNG vagy JPG)</label><input type="file" id="pwa-file" accept="image/*">
  <label>Háttérszín (átlátszó képnél és a „maszkolható” változat szegélyéhez)</label><input type="color" id="pwa-bg" value="${esc(p.bg || '#ffffff')}" style="width:80px;padding:2px">
  <p class="muted">A rendszer automatikusan elkészíti a szükséges méreteket (192, 512, maszkolható 512, Apple 180). Ha törlöd az egyedi ikont, az eredeti marad meg. A már telepített alkalmazásokon a változás lassan érvényesül (Androidon akár napok, iPhone-on újratelepítés kell).</p>
  <div class="row"><button class="danger" data-act="pwa-reset" ${p.custom ? '' : 'disabled'}>Vissza az eredeti ikonra</button></div></div>`;
};
const pngSquare = (img, size, inner, bg) => { const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d'); g.fillStyle = bg; g.fillRect(0, 0, size, size);
  const box = size * inner, side = Math.min(img.width, img.height); g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, (size - box) / 2, (size - box) / 2, box, box); return c.toDataURL('image/png'); };
document.addEventListener('change', async e => {
  if (e.target.id !== 'pwa-file') return; const f = e.target.files[0]; if (!f) return;
  try { const img = await loadImg(f); if (Math.min(img.width, img.height) < 512) return toast('Legalább 512 × 512 pixeles kép kell.', true);
    const bg = $('#pwa-bg').value || '#ffffff';
    await idb.set('pwa:192', pngSquare(img, 192, 1, bg)); await idb.set('pwa:512', pngSquare(img, 512, 1, bg)); await idb.set('pwa:512m', pngSquare(img, 512, .8, bg)); await idb.set('pwa:180', pngSquare(img, 180, 1, bg));
    S.pwa = { custom: true, pending: true, bg }; await saveDoc('pwa', S.pwa); toast('Ikon elkészítve (vázlat). A Közzététellel kerül az oldalra.'); go('pwa');
  } catch (err) { fail(err); }
});

/* --- hirdetések --- */
async function adThumb(a) { return a.pending ? (await idb.get('ad:' + a.id)) || '' : (a.file ? siteBase() + 'hirdetesek/' + a.file + '?t=' + (published ? published.rev : 0) : ''); }
V.hirdetesek = async () => {
  const items = await Promise.all(S.hirdetesek.map(async (a, i) => `<div class="item ad" draggable="true" data-i="${i}"><div><img src="${esc(await adThumb(a))}" alt=""><div class="muted">AD${i + 1}${a.pending ? ' · új (még nincs feltöltve)' : ''}</div></div>
  <div><div class="row" style="margin-top:0"><span class="handle" title="Húzd át">⠿</span><button data-act="ad-up" data-i="${i}">↑</button><button data-act="ad-down" data-i="${i}">↓</button><button class="danger" data-act="ad-del" data-i="${i}">Törlés</button></div>
  <label>Hivatkozás (saját oldal, pl. receptek.html, vagy https://…; üresen: nem kattintható)</label><input data-f="href" data-i="${i}" list="pages" value="${esc(a.href || '')}">
  <label>Leírás (képernyőolvasónak)</label><input data-f="alt" data-i="${i}" value="${esc(a.alt || '')}">
  <div class="g2"><div><label>Megjelenés kezdete</label><input type="date" data-f="from" data-i="${i}" value="${esc(a.from || '')}"></div><div><label>Megjelenés vége</label><input type="date" data-f="to" data-i="${i}" value="${esc(a.to || '')}"></div></div>
  <label class="inl"><input type="checkbox" data-f="newTab" data-i="${i}" ${a.newTab ? 'checked' : ''}> Új lapon nyíljon</label></div></div>`));
  $('#main').innerHTML = `<h2>Főoldali hirdetések</h2>${chgBanner('hirdetesek')}<div class="card"><p class="muted">Kép: 2,4 : 1 arány (ajánlott 1920 × 800 px); a feltöltött képet a rendszer automatikusan erre a méretre vágja. A sorrend a lista sorrendje (húzással vagy a nyilakkal); közzétételkor a fájlok automatikusan AD1, AD2… nevet kapnak. <b>Gyógyszerhirdetésen a kötelező figyelmeztetés a képen legyen.</b></p>
  <datalist id="pages">${PAGES.map(p => `<option value="${p}">`).join('')}</datalist>
  <label>Új hirdetés képe</label><input type="file" id="ad-file" accept="image/*"><div id="ad-crop"></div></div><div id="ads">${items.join('') || '<p class="muted">Nincs hirdetés – a főoldalon a panel nem jelenik meg.</p>'}</div><div class="row"><button class="primary" data-act="save-ads">Mentés (vázlat)</button></div>`;
  $('#ad-file').onchange = async e => { const f = e.target.files[0]; if (f) cropUI(await loadImg(f)); };
};
function cropUI(img) {
  let fx = .5, fy = .5; const box = $('#ad-crop');
  box.innerHTML = `<canvas id="cv" style="width:100%;max-width:480px;border-radius:8px;margin-top:8px"></canvas><div class="g2"><div><label>Vízszintes igazítás</label><input type="range" id="fx" min="0" max="100" value="50"></div><div><label>Függőleges igazítás</label><input type="range" id="fy" min="0" max="100" value="50"></div></div><div class="row"><button class="primary" id="ad-add">Hozzáadás a listához</button></div>`;
  const draw = () => { const c = $('#cv'); c.width = 960; c.height = 400; const g = c.getContext('2d'), s = Math.max(960 / img.width, 400 / img.height); g.drawImage(img, (img.width - 960 / s) * fx, (img.height - 400 / s) * fy, 960 / s, 400 / s, 0, 0, 960, 400); };
  draw(); $('#fx').oninput = e => { fx = e.target.value / 100; draw(); }; $('#fy').oninput = e => { fy = e.target.value / 100; draw(); };
  $('#ad-add').onclick = async () => { if (S.hirdetesek.length >= 20) return toast('Legfeljebb 20 hirdetés lehet.', true); const id = uid();
    try { await idb.set('ad:' + id, render2jpg(img, 1920, 800, fx, fy)); S.hirdetesek.push({ id, file: '', pending: true, href: '', alt: '', from: '', to: '', newTab: false }); await saveDoc('hirdetesek', { list: S.hirdetesek }); toast('Hozzáadva.'); go('hirdetesek'); } catch (e) { fail(e); } };
}
const move = (a, i, j) => { if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; };
document.addEventListener('input', e => { const t = e.target; if (tab !== 'hirdetesek' || !t.dataset.f) return; const a = S.hirdetesek[+t.dataset.i]; a[t.dataset.f] = t.type === 'checkbox' ? t.checked : t.value.trim(); });
let dragI = null;
document.addEventListener('dragstart', e => { const it = e.target.closest && e.target.closest('.ad'); if (it) { dragI = +it.dataset.i; it.classList.add('drag'); } });
document.addEventListener('dragover', e => { if (dragI !== null) e.preventDefault(); });
document.addEventListener('drop', async e => { const it = e.target.closest && e.target.closest('.ad'); if (dragI === null || !it) return; e.preventDefault(); const j = +it.dataset.i; const [x] = S.hirdetesek.splice(dragI, 1); S.hirdetesek.splice(j, 0, x); dragI = null; go('hirdetesek'); });
document.addEventListener('dragend', () => { dragI = null; });

/* --- statisztika --- */
let STATD = null;
V.statisztika = () => {
  const st = meta.stats || { mode: 'apps-script' };
  $('#main').innerHTML = `<h2>Statisztika</h2>${chgBanner('statisztika')}<div class="card"><p>A névtelen látogatottságmérés (csak „Statisztika” hozzájárulással) két, egymástól független rendszerbe küldhet adatot: a régi <b>Google Táblázatba</b> (Apps Script) és/vagy a <b>Firebase Firestore</b>-ba. Bármelyik önállóan is működik. Az alábbi grafikonok a Firestore-ban tárolt adatokból készülnek.</p>
  <label>Mérés célja</label><select id="st-mode"><option value="apps-script" ${(st.mode || 'apps-script') === 'apps-script' ? 'selected' : ''}>Csak Google Táblázat (Apps Script)</option><option value="firestore" ${st.mode === 'firestore' ? 'selected' : ''}>Csak Firebase Firestore</option><option value="both" ${st.mode === 'both' ? 'selected' : ''}>Mindkettő párhuzamosan</option></select>
  <div class="warn" style="margin-top:10px">A cél módosítása az adatkezelést érinti: mentéskor a süti-verziószám nő (a látogatóknak újra el kell fogadniuk a beállítást). A Firestore-ba küldéshez a Firestore-szabályban a <code>stat_events</code> és <code>stat_daily</code> blokknak szerepelnie kell, és a konzolban a TTL-szabályt be kell állítani (útmutató a dokumentációban).</div>
  <div class="row"><button class="primary" data-act="save-stats">Mentés (vázlat)</button></div></div>
  <div class="card"><div class="row" style="margin-top:0"><label class="inl">Időszak (oldalak, források, eszközök, események) <select id="st-per" style="width:auto"><option value="7">Utolsó 7 nap</option><option value="30" selected>Utolsó 30 nap</option><option value="365">Utolsó 12 hónap</option><option value="all">Összes</option></select></label><button class="primary" data-act="load-stats">Adatok betöltése / frissítés</button></div>
  <p class="muted">A nyers mérési naplót a Firestore 90 nap után törli. Megnyitáskor az admin a lezárt napokról névtelen napi összesítőt ment (<code>stat_daily</code>), így a havi és éves grafikonok megmaradnak. Legalább 60 naponta nyisd meg ezt a fület, hogy ne maradjon ki nap.</p><div id="stout"></div></div>`;
};
const ymd = d => d.toLocaleDateString('sv-SE');
const emptyRoll = day => ({ day, pv: 0, hours: Array(24).fill(0), pages: {}, forras: {}, utm: {}, eszkoz: {}, rendszer: {}, megj: {}, events: {} });
const sumObj = o => Object.values(o || {}).reduce((a, b) => a + b, 0);
const incr = (o, k) => { k = String(k || '').replace(/[./]/g, '_') || '(nincs)'; o[k] = (o[k] || 0) + 1; };
function addEv(r, x, h) { if (x.esemeny === 'pageview') { r.pv++; r.hours[h]++; incr(r.pages, x.oldal); if (x.forras) incr(r.forras, x.forras); if (x.utm_source) incr(r.utm, x.utm_source); incr(r.eszkoz, x.eszkoz); incr(r.rendszer, x.rendszer); incr(r.megj, x.megjelenites); } else incr(r.events, x.esemeny); }
async function statsLoad() {
  const since = Timestamp.fromDate(new Date(Date.now() - 90 * 864e5));
  const qEv = async () => { try { return await getDocs(query(collection(db, 'stat_events'), where('t', '>=', since), orderBy('t'), limit(10000))); } catch (e1) { return await getDocs(query(collection(db, 'stat_events'), orderBy('t', 'desc'), limit(5000))); } };
  const evP = qEv();
  let ro = null, noDaily = false; try { ro = await getDocs(collection(db, 'stat_daily')); } catch (e) { noDaily = true; }
  const ev = await evP;
  const rolls = {}; if (ro) ro.forEach(d => { try { rolls[d.id] = JSON.parse(d.data().json); } catch (e) {} });
  const raw = {}; let n = 0; ev.forEach(d => { const x = d.data(), t = x.t.toDate(), day = ymd(t); (raw[day] = raw[day] || emptyRoll(day)); addEv(raw[day], x, t.getHours()); n++; });
  const today = ymd(new Date()), writes = [];
  for (const [day, r] of Object.entries(raw)) if (!noDaily && day < today && (!rolls[day] || r.pv + sumObj(r.events) > rolls[day].pv + sumObj(rolls[day].events))) { rolls[day] = r; writes.push(setDoc(doc(db, 'stat_daily', day), { day, json: JSON.stringify(r), updatedAt: Timestamp.now() })); }
  if (raw[today]) rolls[today] = raw[today];
  await Promise.all(writes).catch(e => console.error(e));
  return { days: rolls, n, today: raw[today] || emptyRoll(today), saved: writes.length, noDaily };
}
const PAL = ['#2e7d32', '#1976d2', '#f9a825', '#c62828', '#6a1b9a', '#00838f', '#ef6c00', '#5d4037', '#546e7a', '#9e9d24'];
function barSvg(labels, vals) {
  const W = 640, H = 220, pad = 22, max = Math.max(1, ...vals), bw = (W - 2 * pad) / vals.length, every = Math.ceil(vals.length / 15);
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:${W}px">` + vals.map((v, i) => { const h = Math.round((H - 52) * v / max), x = pad + i * bw;
    return `<rect x="${x + 1}" y="${H - 26 - h}" width="${Math.max(1, bw - 2)}" height="${h}" fill="#2e7d32"><title>${esc(labels[i])}: ${v}</title></rect>` + (v && bw > 11 ? `<text x="${x + bw / 2}" y="${H - 29 - h}" font-size="10" text-anchor="middle" fill="#1b2b22">${v}</text>` : '') + (i % every === 0 ? `<text x="${x + bw / 2}" y="${H - 10}" font-size="9" text-anchor="middle" fill="#555">${esc(labels[i])}</text>` : ''); }).join('') + '</svg>';
}
const block = (title, body) => `<div class="card" style="margin:12px 0"><h3 style="margin-top:0">${esc(title)}</h3>${body}</div>`;
function timeBlock(title, labels, vals) { const tot = vals.reduce((a, b) => a + b, 0); return block(title, barSvg(labels, vals) + `<p class="muted">Összesen: <b>${tot}</b> oldalmegtekintés. ` + labels.map((l, i) => vals[i] ? `${esc(l)}: ${vals[i]}` : '').filter(Boolean).join(' · ') + '</p>'); }
function pieBlock(title, entries) {
  const tot = entries.reduce((a, [, v]) => a + v, 0); if (!tot) return block(title, '<p class="muted">Nincs adat.</p>');
  let acc = 0; const stops = entries.map(([, v], i) => { const a = acc / tot * 100; acc += v; return `${PAL[i % 10]} ${a}% ${acc / tot * 100}%`; }).join(',');
  return block(title, `<div style="display:flex;gap:18px;flex-wrap:wrap;align-items:center"><div style="width:130px;height:130px;border-radius:50%;background:conic-gradient(${stops})"></div><table>${entries.map(([k, v], i) => `<tr><td><span style="display:inline-block;width:11px;height:11px;border-radius:3px;background:${PAL[i % 10]}"></span> ${esc(k)}</td><td style="text-align:right;padding:0 12px"><b>${v}</b></td><td class="muted">${Math.round(v / tot * 1000) / 10}%</td></tr>`).join('')}</table></div>`);
}
function listBlock(title, entries) {
  const max = Math.max(1, ...entries.map(e => e[1])); return block(title, entries.length ? '<table style="width:100%">' + entries.map(([k, v]) => `<tr><td style="white-space:nowrap">${esc(k)}</td><td style="width:60%"><div class="bar2" style="width:${Math.max(2, Math.round(v / max * 100))}%"></div></td><td style="text-align:right"><b>${v}</b></td></tr>`).join('') + '</table>' : '<p class="muted">Nincs adat.</p>');
}
function renderStats() {
  const D = STATD, out = $('#stout'); if (!D) return; const per = $('#st-per').value, now = new Date(), days = Object.values(D.days);
  const pvIn = f => days.filter(r => f(r.day)).reduce((a, r) => a + r.pv, 0), ago = n => ymd(new Date(now - n * 864e5));
  const hours = D.today.hours.map((v, i) => v), hl = hours.map((_, i) => String(i).padStart(2, '0') + ':00');
  const dl = [], dv = []; for (let i = 29; i >= 0; i--) { const d = ymd(new Date(now - i * 864e5)); dl.push(d.slice(5).replace('-', '.') + '.'); dv.push((D.days[d] || { pv: 0 }).pv); }
  const ml = [], mv = []; for (let i = 11; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1), k = ymd(d).slice(0, 7); ml.push(k.replace('-', '.')); mv.push(days.filter(r => r.day.startsWith(k)).reduce((a, r) => a + r.pv, 0)); }
  const yl = [], yv = []; for (let i = 4; i >= 0; i--) { const y = String(now.getFullYear() - i); yl.push(y); yv.push(days.filter(r => r.day.startsWith(y)).reduce((a, r) => a + r.pv, 0)); }
  const from = per === 'all' ? '0000' : ago(+per), sel = days.filter(r => r.day >= from);
  const top = k => { const o = {}; sel.forEach(r => Object.entries(r[k] || {}).forEach(([a, b]) => o[a] = (o[a] || 0) + b)); return Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 10); };
  out.innerHTML = (D.noDaily ? '<div class="warn">A napi összesítők (<code>stat_daily</code>) nem érhetők el: a Firestore-szabály nincs frissítve (Beállítások → Firestore-szabályok). A havi és éves grafikon addig csak az utolsó 90 nap nyers adataiból készül, és összesítő nem mentődik.</div>' : '') + `<p class="muted">Beolvasott nyers esemény: ${D.n} · napi összesítő: ${days.length} nap${D.saved ? ' · újonnan mentett összesítő: ' + D.saved : ''}. A mérés oldalmegtekintéseket és eseményeket számol, nem egyedi látogatókat.</p>
  <div class="g2" style="margin-bottom:8px">${[['Ma', D.today.pv], ['Utolsó 7 nap', pvIn(d => d >= ago(6))], ['Utolsó 30 nap', pvIn(d => d >= ago(29))], ['Összes (mentett napok)', pvIn(() => true)]].map(([l, v]) => `<div class="item"><div class="t">${l}<small>oldalmegtekintés</small></div><b style="font-size:1.4rem">${v}</b></div>`).join('')}</div>`
    + timeBlock('1. Óránkénti oldalmegtekintés (mai nap)', hl, hours) + timeBlock('2. Napi oldalmegtekintés (utolsó 30 nap)', dl, dv) + timeBlock('3. Havi oldalmegtekintés (utolsó 12 hónap)', ml, mv) + timeBlock('4. Éves oldalmegtekintés', yl, yv)
    + listBlock('5. Legnépszerűbb oldalak', top('pages')) + pieBlock('6a. Forrás típusok', top('forras')) + listBlock('6b. UTM források', top('utm')) + pieBlock('7a. Eszköz típusa', top('eszkoz')) + pieBlock('7b. Rendszer', top('rendszer')) + pieBlock('8. Telepített app és böngésző', top('megj')) + listBlock('9. Események (pl. játékindítások)', top('events'));
}
async function runStats() {
  const out = $('#stout'); out.innerHTML = '<p class="muted">Betöltés…</p>';
  try { STATD = await statsLoad(); renderStats(); } catch (e) { out.innerHTML = '<div class="warn">Nem sikerült: ' + esc((e.code || '') + ' – ' + (e.message || '')).slice(0, 400) + '. Nyisd meg a Beállítások fület, és kattints a „Szabályok ellenőrzése” gombra; a Firestore-szabályban szerepelnie kell a <code>stat_events</code> blokknak. Az adatok csak akkor érkeznek, ha a mérés célja Firestore vagy Mindkettő volt, közzé lett téve, és a látogató elfogadta a Statisztika sütit.</div>'; }
}
document.addEventListener('change', e => { if (e.target.id === 'st-per' && STATD) renderStats(); });

/* --- beállítások --- */
V.beallitasok = () => {
  $('#main').innerHTML = `<h2>Beállítások</h2><div class="card"><h3 style="margin-top:0">Útmutató: hogyan készítsek új GitHub-tokent?</h3>
  <p class="muted">Erre akkor van szükség, ha a token lejárt, elveszett, vagy a Kapcsolat próbája „401” hibát ad.</p>
  <details><summary><b>Lépésről lépésre (kattints a megnyitáshoz)</b></summary><ol>
  <li>Nyisd meg: <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">github.com/settings/personal-access-tokens/new</a> (belépve a GitHub-fiókodba). Kézzel: jobb felül profilkép → <b>Settings</b> → bal oldalon legalul <b>Developer settings</b> → <b>Personal access tokens</b> → <b>Fine-grained tokens</b> → <b>Generate new token</b>.</li>
  <li><b>Token name:</b> tetszőleges, pl. <code>gondviseles-admin-kozzetetel</code>.</li>
  <li><b>Expiration:</b> válassz lejáratot (legfeljebb 1 év, ajánlott 90 nap). <b>Ne</b> hagyd „No expiration” opción. Jegyezd fel a naptáradba a lejárat dátumát, egy héttel előtte.</li>
  <li><b>Resource owner:</b> a saját fiókod.</li>
  <li><b>Repository access:</b> <b>Only select repositories</b>, majd a legördülőből válaszd ki <b>csak a weboldal tárházát</b> (nálad: <code>gyt-r.teszt</code>).</li>
  <li><b>Permissions → Add permissions:</b> a keresőbe írd be: <code>Contents</code>, pipáld be, majd a megjelenő sorban a jogosultságot állítsd <b>Read and write</b>-ra. A <i>Metadata: Read-only</i> automatikusan hozzáadódik, ez rendben van. Más jogosultságot ne adj.</li>
  <li>Kattints a <b>Generate token</b> gombra, majd a felugró ablakban is. Ha nem lép tovább: töltsd újra az oldalt, és kapcsold ki a böngésző tartalomblokkolóját az oldalra.</li>
  <li>A <code>github_pat_…</code> kezdetű szöveget <b>azonnal másold ki</b> (csak egyszer látszik).</li>
  <li>Ide, az alábbi <b>Token</b> mezőbe illeszd be, kattints a <b>Mentés</b>, majd a <b>Kapcsolat próbája</b> gombra. „Írási jog van” üzenetet kell látnod.</li>
  <li>A régi tokent töröld: GitHub → Fine-grained tokens → a régi token → <b>Delete</b>. Ha a token kiszivárgott vagy elveszett eszközön volt, ezt azonnal tedd meg.</li></ol>
  <p><b>Hibaüzenetek:</b> <code>401</code> = lejárt vagy hibásan másolt token · <code>404</code> = elírt felhasználó- vagy tárháznév, vagy a token nem erre a tárházra szól · <code>403</code> = hiányzik a Contents: Read and write jogosultság.</p></details></div>
  <div class="card"><h3>Közzététel – GitHub</h3><p class="muted">A közzétételhez a weboldal GitHub-tárházára van szükség (tulajdonos, tárház neve) és egy <b>fine-grained token</b> (csak erre a tárházra, „Contents: Read and write” jogosultsággal, legfeljebb 1 év lejárattal). A token <b>csak ezen az eszközön</b> tárolódik, a Firebase-be és a kódba nem kerül.</p>
  <div class="g2"><div><label>GitHub-felhasználó / szervezet</label><input id="s-owner" value="${esc(settings.owner)}"></div><div><label>Tárház (repository) neve</label><input id="s-repo" value="${esc(settings.repo)}"></div></div>
  <label>Ág (branch)</label><input id="s-branch" value="${esc(settings.branch || 'main')}"><label>Weboldal címe (nem kötelező – csak saját domainnél vagy szokatlan címnél; alapból a github.io cím)</label><input id="s-site" placeholder="https://11117.github.io/gyt-r.teszt/" value="${esc(settings.siteUrl || '')}"><label>Token (ezen az eszközön tárolva)</label><input id="s-token" type="password" autocomplete="off" placeholder="${localStorage.getItem('gy_gh_token') ? '•••••••• (elmentve – írj be újat a cseréhez)' : 'github_pat_…'}">
  <div class="row"><button class="primary" data-act="save-settings">Mentés</button><button data-act="test-gh">Kapcsolat próbája</button><button data-act="forget-token">Token törlése erről az eszközről</button></div><p id="gh-msg" class="muted"></p></div>
  <div class="card"><h3 style="margin-top:0">Firestore-szabályok (előzmények és statisztika működéséhez)</h3><p class="muted">Ha az Előzmények vagy a Statisztika nem tölt be, szinte biztosan a szabály hiányos. Az ellenőrzés megmutatja, mely részek érhetők el. A lenti szöveg már a te e-mail-címeddel van kitöltve, a Firebase konzolban cseréld rá a teljes szabályt (Firestore → Rules → Publish).</p>
  <div class="row" style="margin-top:0"><button class="primary" data-act="rules-check">Szabályok ellenőrzése</button><button data-act="rules-copy">Szabályok másolása</button><a href="https://console.firebase.google.com/project/${esc(cfg.projectId)}/firestore/rules" target="_blank" rel="noopener noreferrer">Firebase konzol megnyitása</a></div><div id="rules-out"></div>
  <details><summary>A szabályok szövege</summary><textarea readonly id="rules-text" style="min-height:300px;font-family:monospace;font-size:12px">${esc(rulesText())}</textarea></details></div>`;
};

/* ---------- előzmények (verziótörténet) ---------- */
const HTABS = { kapcsolat: 'contact', impresszum: 'impresszum', adatkezeles: 'adatkezeles', receptek: 'receptek', blog: 'blog', hirek: 'hirek', hirdetesek: 'hirdetesek', szovegek: 'szovegek', velemenyek: 'velemenyek', szinezok: 'szinezok', rendkivuli: 'rendkivuli' };
const histBox = s => `<div class="card"><h3 style="margin-top:0">Előzmények</h3><p class="muted">Minden mentett állapot megmarad. Bármelyik megnézhető, és vázlatként visszaállítható (a weboldalon csak közzététel után látszik).</p><div class="row" style="margin-top:0"><button data-act="hist" data-s="${s}">Előzmények betöltése</button></div><div id="hist"></div><div id="hview"></div></div>`;
function briefOf(s, o) {
  if (s === 'contact') return (o.contact && o.contact.phone || '') + ' · ' + (o.contact && o.contact.email || '');
  if (s === 'impresszum' || s === 'adatkezeles') return (o.html || '').length + ' karakter · ' + (o.date || '');
  const l = o.list || []; return l.length + ' elem' + (l.length ? ': ' + l.slice(0, 3).map(x => x.name || x.title || x.file || x.href || '?').join(', ') + (l.length > 3 ? '…' : '') : '');
}
function describeOf(s, o) {
  if (s === 'contact') { const c = o.contact || {}; return `<p>Tel.: ${esc(c.phone)} · E-mail: ${esc(c.email)}<br>Cím: ${esc(c.address)}<br>Facebook: ${esc(c.facebook)}<br>Instagram: ${esc(c.instagram)}</p><p>${(o.hours || []).slice().sort((a, b) => ((a.d + 6) % 7) - ((b.d + 6) % 7)).map(h => DAYS[h.d] + ': ' + (h.s.length ? h.s.join(', ') : 'zárva')).join('<br>')}</p>`; }
  if (s === 'impresszum' || s === 'adatkezeles') return `<p class="muted">Dátum: ${esc(o.date)}</p><div style="max-height:320px;overflow:auto;border:1px solid #dde5df;border-radius:10px;padding:10px">${sanitize(o.html || '')}</div>`;
  return '<ol>' + (o.list || []).map(x => `<li><b>${esc(x.name || x.title || x.file || '(kép)')}</b> <span class="muted">${esc(x.cat || x.date || x.href || '')}</span></li>`).join('') + '</ol>';
}
async function showHist(s) {
  const box = $('#hist'); box.innerHTML = '<p class="muted">Betöltés…</p>';
  try { const items = await histList(s, 30);
    HIST = items.map(h => { let obj = {}; try { obj = JSON.parse(h.json); } catch (e) {} return { ...h, obj }; });
    box.innerHTML = HIST.length ? HIST.map((h, i) => `<div class="item"><div class="t"><b>${fmtMs(h.ms)}</b>${i === 0 ? ' <span class="chg" style="background:#2e7d32;color:#fff">legutóbbi</span>' : ''}<small>${esc(h.by)} ${esc(h.note)} · ${esc(briefOf(s, h.obj))}</small></div><button data-act="h-view" data-s="${s}" data-id="${h.id}">Megnézem</button><button data-act="h-restore" data-s="${s}" data-id="${h.id}">Visszaállítás</button></div>`).join('') : '<p class="muted">Még nincs mentett előzmény.</p>';
  } catch (e) { box.innerHTML = '<div class="warn">Az előzmények nem olvashatók. Nyisd meg a Beállítások fület, és kattints a „Szabályok ellenőrzése” gombra: a Firestore-szabályban szerepelnie kell a <code>history</code> blokknak. Hibakód: ' + esc((e.code || '') + ' – ' + (e.message || '')).slice(0, 400) + '</div>'; }
}
async function applySection(k, o) {
  if (k === 'contact') S.contact = o; else if (k === 'impresszum' || k === 'adatkezeles') S[k] = o;
  else if (k === 'receptek') { S.receptek = o.list || []; S.receptek.forEach(r => r.id = r.id || uid()); }
  else if (k === 'blog') { S.blog = o.list || []; for (const b of S.blog) { b.id = b.id || uid(); if (b.pending && !(await idb.get('blog:' + b.id))) { b.pending = false; b.image = ''; } } }
  else if (k === 'hirek') { S.hirek = o.list || []; for (const h of S.hirek) { h.id = h.id || uid(); const keep = []; for (const im of h.images || []) { if (im.pend && !(await idb.get('img:' + im.ref))) continue; keep.push(im); } h.images = keep; } }
  else if (k === 'szinezok') { S.szinezok = []; for (const c of o.list || []) { if (c.pend && !(await idb.get('col:' + c.id + ':f'))) continue; S.szinezok.push(c); } }
  else if (k === 'rendkivuli') S.rendkivuli = (o.list || []).map(x => ({ ...x, id: x.id || uid() }));
  else if (k === 'szovegek') S.szovegek = o.map || {};
  else if (k === 'velemenyek') S.velemenyek = (o.list || []).map(v => ({ ...v, id: v.id || uid() }));
  else if (k === 'hirdetesek') { const files = await repoFiles(); let lost = 0; S.hirdetesek = [];
    for (const a of o.list || []) { if (a.pending && !(await idb.get('ad:' + a.id))) { lost++; continue; } if (!a.pending && files && a.file && !files['hirdetesek/' + a.file]) { lost++; continue; } S.hirdetesek.push(a); }
    if (lost) toast(lost + ' hirdetés képe már nem létezik, ezért kimaradt.', true); }
}
async function restoreSection(s, id) {
  const h = HIST.find(x => x.id === id); if (!h) return;
  if (!await confirmBox('Visszaállítod a(z) ' + fmtMs(h.ms) + ' állapotot? A jelenlegi vázlat felülíródik (az előzményekben megmarad). A weboldalon csak a Közzététel után látszik.' + (s === 'hirdetesek' ? ' Figyelem: a hirdetések képei a tárházban jelenlegi fájlnevek szerint maradnak.' : ''), 'Igen, visszaállítás')) return;
  await applySection(s, h.obj); await saveDoc(s, sectionObj(s)); toast('Visszaállítva (vázlat).'); go(tab);
}
async function loadPubHist() {
  const box = $('#pubhist'); box.innerHTML = '<p class="muted">Betöltés…</p>';
  try { const list = await gh('/commits?sha=' + encodeURIComponent(settings.branch || 'main') + '&path=content%2Fsite.js&per_page=20');
    box.innerHTML = list.length ? list.map((c, i) => `<div class="item"><div class="t"><b>${fmtMs(Date.parse(c.commit.committer.date))}</b>${i === 0 ? ' <span class="chg" style="background:#2e7d32;color:#fff">jelenlegi</span>' : ''}<small>${esc((c.commit.message || '').split('\n')[0])} · ${esc(c.sha.slice(0, 7))}</small></div><button data-act="p-restore" data-sha="${esc(c.sha)}">Visszaállítás vázlatként</button></div>`).join('') : '<p class="muted">Még nincs közzétett változat.</p>';
  } catch (e) { box.innerHTML = '<div class="warn">' + esc(e.message) + '</div>'; }
}
async function restorePub(sha) {
  if (!await confirmBox('Visszatöltöd a közzétett változatot (' + sha.slice(0, 7) + ') vázlatként? Minden vázlat felülíródik (az előzményekben megmarad). A weboldalon csak a Közzététel után látszik. A régi hirdetés-, blog- és hírképek csak akkor jelennek meg, ha még megvannak a tárházban.', 'Igen, visszatöltés')) return;
  try { const txt = await gh('/contents/content/site.js?ref=' + encodeURIComponent(sha), { raw: true }); const P = JSON.parse(txt.replace(/^[^{]*/, '').replace(/;\s*$/, ''));
    Object.assign(S, fromPub(P)); meta.cookieVersion = Math.max(meta.cookieVersion || 1, P.cookieVersion || 1);
    for (const a of S.hirdetesek) await idb.del('ad:' + a.id);
    await Promise.all([...HK.map(k => saveDoc(k, sectionObj(k))), saveDoc('meta', meta)]); toast('Visszatöltve vázlatként.'); go('attekintes');
  } catch (e) { fail(e); }
}

/* ---------- közzététel (GitHub) ---------- */
const tok = () => localStorage.getItem('gy_gh_token') || '';
async function gh(path, opt = {}) {
  if (!settings.owner || !settings.repo || !tok()) throw new Error('Állítsd be a GitHub-adatokat és a tokent a Beállítások fülön.');
  const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}${path}`, { ...opt, headers: { Authorization: 'Bearer ' + tok(), Accept: opt.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opt.body ? { 'Content-Type': 'application/json' } : {}) }, body: opt.body ? JSON.stringify(opt.body) : undefined });
  if (!r.ok) throw new Error('GitHub: ' + r.status + ' ' + ((await r.json().catch(() => ({}))).message || ''));
  return opt.raw ? r.text() : r.json();
}
const siteJs = o => 'window.GY_CONTENT = ' + JSON.stringify(o, null, 1).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + ';\n';
function validateForPublish() {
  const er = []; if (!S.contact.contact.phone || !S.contact.contact.email) er.push('Hiányzik a telefonszám vagy az e-mail.');
  if (S.impresszum.html.length < 200 || S.adatkezeles.html.length < 200) er.push('Az impresszum vagy a tájékoztató szövege túl rövid.');
  if (S.hirdetesek.some(a => !a.pending && !a.file)) er.push('Van kép nélküli hirdetés.'); return er;
}
async function publish() {
  const msg = $('#pubmsg'); const say = t => { if (msg) msg.textContent = t; };
  const er = validateForPublish(); if (er.length) return toast(er[0], true);
  if (!await confirmBox('Közzéteszed a változásokat a weboldalon? A módosítások kb. 1–2 perc múlva látszanak az élő oldalon.', 'Igen, közzététel')) return;
  try {
    say('Kapcsolódás a GitHubhoz…');
    const br = settings.branch || 'main';
    const ref = await gh('/git/ref/heads/' + encodeURIComponent(br)), head = ref.object.sha;
    const commit = await gh('/git/commits/' + head), tree = await gh('/git/trees/' + commit.tree.sha + '?recursive=1');
    if (tree.truncated) throw new Error('A tárház fája túl nagy a közzétételhez.');
    const have = {}; tree.tree.forEach(t => { if (t.type === 'blob') have[t.path] = t.sha; });
    const entries = [], keep = new Set(), blob = async b64d => (await gh('/git/blobs', { method: 'POST', body: { content: b64d, encoding: 'base64' } })).sha;
    const add = (path, sha) => { keep.add(path); if (have[path] !== sha) entries.push({ path, mode: '100644', type: 'blob', sha }); };
    const adFinal = [], newAds = []; 
    for (let i = 0; i < S.hirdetesek.length; i++) { const a = S.hirdetesek[i]; let sha, ext = 'jpg';
      if (a.pending) { say('Hirdetés-kép feltöltése (' + (i + 1) + ')…'); const d = await idb.get('ad:' + a.id); if (!d) throw new Error('A(z) ' + (i + 1) + '. hirdetés képe elveszett – töltsd fel újra.'); sha = await blob(b64(d)); }
      else { ext = (a.file.split('.').pop() || 'jpg').toLowerCase(); sha = have['hirdetesek/' + a.file]; if (!sha) throw new Error('A ' + a.file + ' nem található a tárházban.'); }
      const name = 'AD' + (i + 1) + '.' + ext; add('hirdetesek/' + name, sha);
      adFinal.push({ src: 'hirdetesek/' + name, href: a.href || '', alt: a.alt || '', from: a.from || '', to: a.to || '', newTab: !!a.newTab }); newAds.push(name); }
    Object.keys(have).forEach(p => { if (/^hirdetesek\/AD\d+\.(jpe?g|png|webp)$/i.test(p) && !keep.has(p)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
    const blogFinal = [], blogKeep = new Set();
    for (const b of S.blog) { let image = b.image || '';
      if (b.pending) { say('Blogkép feltöltése…'); const d = await idb.get('blog:' + b.id); if (d) { image = 'kepek/blog/' + b.id + '.jpg'; add(image, await blob(b64(d))); } else image = ''; }
      if (image) blogKeep.add(image); blogFinal.push({ title: b.title, date: b.date, body: b.body, image, imageAlt: b.imageAlt || '', imageSize: b.imageSize || 100 }); }
    blogKeep.forEach(p => keep.add(p));
    Object.keys(have).forEach(p => { if (p.startsWith('kepek/blog/') && !keep.has(p)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
    const finalFiles = Object.assign({}, have); entries.forEach(e => { if (e.sha === null) delete finalFiles[e.path]; else if (e.sha) finalFiles[e.path] = e.sha; });
    const newsFinal = [];
    for (const h of S.hirek) { const imgs = [], refs = [];
      for (const im of h.images) { let p;
        if (im.pend) { say('Hír-kép feltöltése…'); const d = await idb.get('img:' + im.ref); if (!d) throw new Error('A(z) „' + h.title + '” hír egyik képe elveszett – töltsd fel újra.'); p = im.ref; add(p, await blob(b64(d))); }
        else { p = resolveRef(im.ref, finalFiles); if (!p) throw new Error('A(z) „' + h.title + '” hír „' + im.ref + '” képe nem található a tárházban.'); keep.add(p); }
        imgs.push(p); refs.push(im.ref); }
      newsFinal.push({ title: h.title, date: h.date, text: h.text, images: imgs, refs, sizes: h.images.map(im => im.size || 100), fbUrl: h.fbUrl || '', fbLabel: h.fbLabel || '', fbHide: !!h.fbHide }); }
    Object.keys(have).forEach(p => { if (p.startsWith('kepek/hirek/') && !keep.has(p)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
    for (const c of S.szinezok) {
      if (c.pend) { say('Színező feltöltése…'); const f = await idb.get('col:' + c.id + ':f'), th = await idb.get('col:' + c.id + ':t'); if (!f || !th) throw new Error('A(z) „' + c.title + '” színező képe elveszett – töltsd fel újra.'); add(c.full, await blob(b64(f))); add(c.thumb, await blob(b64(th))); }
      else if (have[c.full] && have[c.thumb]) { keep.add(c.full); keep.add(c.thumb); } else throw new Error('A(z) „' + c.title + '” színező képfájlja hiányzik a tárházból – töltsd fel újra.');
    }
    Object.keys(have).forEach(p => { if (p.startsWith('szinezok/') && !keep.has(p)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
    const ICONS = [['192', 'ikon/icon-192.png'], ['512', 'ikon/icon-512.png'], ['512m', 'ikon/icon-512-maskable.png'], ['180', 'ikon/apple-touch-icon.png']];
    if (S.pwa.custom) for (const [k, path] of ICONS) {
      if (S.pwa.pending) { const d = await idb.get('pwa:' + k); if (!d) throw new Error('Az alkalmazás-ikon képe elveszett – töltsd fel újra.'); add(path, await blob(b64(d))); }
      else if (have[path]) keep.add(path); else throw new Error('Az egyedi ikon fájlja hiányzik a tárházból – töltsd fel újra, vagy állítsd vissza az eredetit.');
    }
    Object.keys(have).forEach(p => { if (p.startsWith('ikon/') && !keep.has(p)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
    const pub = buildPublic(adFinal, blogFinal, newsFinal); pub.rev = Date.now();
    if (S.pwa.pending || !!S.pwa.custom !== !!(published && published.pwa && published.pwa.custom)) entries.push({ path: 'manifest.json', mode: '100644', type: 'blob', content: JSON.stringify(manifestFor(!!S.pwa.custom, pub.rev), null, 2) + '\n' });
    const text = siteJs(pub); entries.push({ path: 'content/site.js', mode: '100644', type: 'blob', content: text });
    say('Mentés a tárhelyre…');
    const nt = await gh('/git/trees', { method: 'POST', body: { base_tree: commit.tree.sha, tree: entries } });
    const nc = await gh('/git/commits', { method: 'POST', body: { message: 'Tartalom közzététele (admin felület)', tree: nt.sha, parents: [head] } });
    await gh('/git/refs/heads/' + encodeURIComponent(br), { method: 'PATCH', body: { sha: nc.sha } });
    // helyi állapot: a képek átnevezve, a függő képek feltöltve
    for (let i = 0; i < S.hirdetesek.length; i++) { const a = S.hirdetesek[i]; if (a.pending) await idb.del('ad:' + a.id); a.file = newAds[i]; a.pending = false; }
    for (const c of S.szinezok) if (c.pend) { await idb.del('col:' + c.id + ':f'); await idb.del('col:' + c.id + ':t'); c.pend = false; }
    if (S.pwa.pending) { for (const k of ['192', '512', '512m', '180']) await idb.del('pwa:' + k); S.pwa.pending = false; }
    for (const h of S.hirek) for (const im of h.images) if (im.pend) { await idb.del('img:' + im.ref); im.pend = false; }
    S.blog.forEach((b, i) => { b.image = blogFinal[i].image; b.pending = false; }); repoCache = null;
    published = pub; meta.publishedHash = draftHash();
    await Promise.all([saveDoc('hirdetesek', { list: S.hirdetesek }), saveDoc('blog', { list: S.blog }), saveDoc('hirek', { list: S.hirek }), saveDoc('szinezok', { list: S.szinezok }), saveDoc('pwa', S.pwa), saveDoc('meta', meta)]);
    for (const b of S.blog) await idb.del('blog:' + b.id);
    say(''); toast('Közzétéve. Az élő oldalon kb. 1–2 perc múlva jelenik meg.'); pubState();
  } catch (e) { say(''); fail(e); }
}
async function downloadFiles() {
  const dl = (name, href) => { const a = document.createElement('a'); a.href = href; a.download = name; document.body.appendChild(a); a.click(); a.remove(); };
  const ads = [], blogs = [];
  for (let i = 0; i < S.hirdetesek.length; i++) { const a = S.hirdetesek[i]; ads.push({ src: 'hirdetesek/AD' + (i + 1) + '.' + (a.pending ? 'jpg' : (a.file.split('.').pop() || 'jpg')), href: a.href || '', alt: a.alt || '', from: a.from || '', to: a.to || '', newTab: !!a.newTab }); }
  const pub = buildPublic(ads); pub.rev = Date.now();
  dl('site.js', URL.createObjectURL(new Blob([siteJs(pub)], { type: 'text/javascript' })));
  for (let i = 0; i < S.hirdetesek.length; i++) if (S.hirdetesek[i].pending) { const d = await idb.get('ad:' + S.hirdetesek[i].id); if (d) dl(ads[i].src.split('/').pop(), d); }
  toast('Letöltve. A site.js a content/ mappába, a képek a hirdetesek/ mappába kerüljenek a tárhelyen. (Nem közzétett marad a jelölés.)');
}

function fail(e) { console.error(e); toast(e && e.code === 'permission-denied' ? 'Nincs jogosultság (Firestore szabályok).' : (e.message || String(e)), true); }

/* ---------- események ---------- */
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-tab],[data-act]'); if (!t) return;
  if (t.dataset.tab) return go(t.dataset.tab);
  const a = t.dataset.act, id = t.dataset.id, k = t.dataset.k, i = +t.dataset.i;
  try {
    if (a === 'rules-check') return checkRules();
    if (a === 'rules-copy') { await navigator.clipboard.writeText($('#rules-text').value); return toast('Szabályok a vágólapra másolva.'); }
    if (a === 'new-rendk') return rendkForm(); if (a === 'edit-rendk') return rendkForm(id); if (a === 'save-rendk') return saveRendk(id, !!t.dataset.new);
    if (a === 'del-rendk') { const x = S.rendkivuli.find(r => r.id === id); if (await confirmBox('Biztosan törlöd ezt a rendkívüli nyitvatartást: ' + x.title + '? A törlés a közzétételkor lép életbe.')) { S.rendkivuli = S.rendkivuli.filter(r => r.id !== id); await saveDoc('rendkivuli', { list: S.rendkivuli }); toast('Törölve (vázlat).'); go('rendkivuli'); } return; }
    if (a === 'col-up' || a === 'col-down') { move(S.szinezok, i, i + (a === 'col-up' ? -1 : 1)); await saveDoc('szinezok', { list: S.szinezok }); return go('szinezok'); }
    if (a === 'hist') return showHist(t.dataset.s);
    if (a === 'h-view') { const h = HIST.find(x => x.id === id); $('#hview').innerHTML = '<div class="card" style="margin-top:10px"><b>' + fmtMs(h.ms) + '</b>' + describeOf(t.dataset.s, h.obj) + '</div>'; return; }
    if (a === 'h-restore') return restoreSection(t.dataset.s, id);
    if (a === 'pub-hist') return loadPubHist(); if (a === 'p-restore') return restorePub(t.dataset.sha);
    if (a === 'sync') return syncFromPublished(); if (a === 'publish') return publish(); if (a === 'download') return downloadFiles();
    if (a === 'save-contact') return saveContact();
    if (a === 'save-legal') return saveLegal(k); if (a === 'legal-today') { $('#l-date').value = huDate(); return; }
    if (a === 'new-recept') return receptForm(); if (a === 'edit-recept') return receptForm(id); if (a === 'save-recept') return saveRecept(id, !!t.dataset.new);
    if (a === 'del-recept') { const r = S.receptek.find(x => x.id === id); if (await confirmBox('Biztosan törlöd ezt a receptet: „' + r.name + '”? A törlés a közzétételkor lép életbe.')) { S.receptek = S.receptek.filter(x => x.id !== id); await saveDoc('receptek', { list: S.receptek }); toast('Törölve (vázlat).'); go('receptek'); } return; }
    if (a === 'new-blog') return blogForm(); if (a === 'edit-blog') return blogForm(id); if (a === 'save-blog') return saveBlog(id, !!t.dataset.new);
    if (a === 'del-blog') { const b = S.blog.find(x => x.id === id); if (await confirmBox('Biztosan törlöd ezt a bejegyzést: „' + b.title + '”? A törlés a közzétételkor lép életbe.')) { S.blog = S.blog.filter(x => x.id !== id); await idb.del('blog:' + id); await saveDoc('blog', { list: S.blog }); toast('Törölve (vázlat).'); go('blog'); } return; }
    if (a === 'new-hirek') return newsForm(); if (a === 'edit-hirek') return newsForm(id); if (a === 'save-hirek') return saveNews(id, !!t.dataset.new);
    if (a === 'del-hirek') { const h = S.hirek.find(x => x.id === id); if (await confirmBox('Biztosan törlöd ezt a hírt: „' + h.title + '”? A törlés a közzétételkor lép életbe.')) { for (const im of h.images) if (im.pend) await idb.del('img:' + im.ref); S.hirek = S.hirek.filter(x => x.id !== id); await saveDoc('hirek', { list: S.hirek }); toast('Törölve (vázlat).'); go('hirek'); } return; }
    if (a === 'n-rm' || a === 'n-up' || a === 'n-down') { readNewsFields(); if (a === 'n-rm') { const [x] = NEWS.images.splice(i, 1); if (x.pend) await idb.del('img:' + x.ref); } else move(NEWS.images, i, i + (a === 'n-up' ? -1 : 1)); return renderNewsForm(); }
    if (a === 'n-addref') { readNewsFields(); const v = $('#n-ref').value.trim(); if (!v) return; if (NEWS.images.length >= 10) return toast('Legfeljebb 10 kép lehet.', true); const files = await knownFiles(); if (repoCache && !resolveRef(v, files)) return toast('Nincs ilyen nevű kép a tárházban: ' + v, true); NEWS.images.push({ ref: v }); return renderNewsForm(); }
    if (a === 'new-szinezo') return szinezoForm(); if (a === 'edit-szinezo') return szinezoForm(id); if (a === 'save-szinezo') return saveSzinezo(id, !!t.dataset.new);
    if (a === 'del-szinezo') { const c = S.szinezok.find(x => x.id === id); if (await confirmBox('Biztosan törlöd ezt a színezőt: „' + c.title + '”? A törlés a közzétételkor lép életbe (a kép is törlődik a tárházból).')) { await idb.del('col:' + id + ':f'); await idb.del('col:' + id + ':t'); S.szinezok = S.szinezok.filter(x => x.id !== id); await saveDoc('szinezok', { list: S.szinezok }); toast('Törölve (vázlat).'); go('szinezok'); } return; }
    if (a === 'save-texts') return saveTexts();
    if (a === 'new-velemeny') return velemenyForm(); if (a === 'edit-velemeny') return velemenyForm(id); if (a === 'save-velemeny') return saveVelemeny(id, !!t.dataset.new);
    if (a === 'del-velemeny') { const v = S.velemenyek.find(x => x.id === id); if (await confirmBox('Biztosan törlöd ezt a véleményt: „' + v.title.slice(0, 60) + '”? A törlés a közzétételkor lép életbe.')) { S.velemenyek = S.velemenyek.filter(x => x.id !== id); await saveDoc('velemenyek', { list: S.velemenyek }); toast('Törölve (vázlat).'); go('velemenyek'); } return; }
    if (a === 'pwa-reset') { if (await confirmBox('Visszaállítod az eredeti ikont? Az egyedi ikon a közzétételkor törlődik az oldalról.', 'Igen, vissza az eredetire')) { for (const k of ['192', '512', '512m', '180']) await idb.del('pwa:' + k); S.pwa = { custom: false }; await saveDoc('pwa', S.pwa); toast('Visszaállítva (vázlat).'); go('pwa'); } return; }
    if (a === 'back') return go(tab);
    if (a === 'ad-up' || a === 'ad-down') { move(S.hirdetesek, i, i + (a === 'ad-up' ? -1 : 1)); return go('hirdetesek'); }
    if (a === 'ad-del') { if (await confirmBox('Biztosan törlöd ezt a hirdetést (AD' + (i + 1) + ')? A későbbi hirdetések sorszáma automatikusan előrébb csúszik.')) { const [x] = S.hirdetesek.splice(i, 1); if (x.pending) await idb.del('ad:' + x.id); await saveDoc('hirdetesek', { list: S.hirdetesek }); toast('Törölve (vázlat).'); go('hirdetesek'); } return; }
    if (a === 'save-ads') { const bad = S.hirdetesek.find(x => x.href && !/^(https:\/\/|[A-Za-z0-9_\-./#]+$)/.test(x.href)); if (bad) return toast('A hivatkozás https:// kezdetű vagy saját oldal legyen.', true); await saveDoc('hirdetesek', { list: S.hirdetesek }); toast('Mentve (vázlat).'); pubState(); return; }
    if (a === 'save-stats') { const m = $('#st-mode').value; const oldMode = (meta.stats || {}).mode || 'apps-script'; if (oldMode !== m) meta.cookieVersion = (meta.cookieVersion || 1) + 1; meta.stats = m === 'apps-script' ? { mode: 'apps-script' } : { mode: m, firebase: { projectId: cfg.projectId, apiKey: cfg.apiKey } }; await saveDoc('meta', meta); toast('Mentve (vázlat).'); pubState(); return; }
    if (a === 'load-stats') return runStats();
    if (a === 'save-settings') { settings = { owner: $('#s-owner').value.trim(), repo: $('#s-repo').value.trim(), branch: $('#s-branch').value.trim() || 'main', siteUrl: $('#s-site').value.trim() }; const tk = $('#s-token').value.trim(); if (tk) localStorage.setItem('gy_gh_token', tk); await saveDoc('settings', settings); toast('Mentve.'); return go('beallitasok'); }
    if (a === 'forget-token') { localStorage.removeItem('gy_gh_token'); toast('Token törölve erről az eszközről.'); return go('beallitasok'); }
    if (a === 'test-gh') { const r = await gh(''); $('#gh-msg').textContent = 'Kapcsolat rendben: ' + r.full_name + (r.permissions && r.permissions.push ? ' (írási jog van)' : ' (FIGYELEM: nincs írási jog)'); return; }
  } catch (err) { fail(err); }
});
$('#btn-login').onclick = () => signInWithPopup(auth, new GoogleAuthProvider()).catch(e => { $('#login-msg').textContent = 'Belépési hiba: ' + (e.code || e.message); });
$('#pubstate').onclick = () => go('attekintes');
$('#btn-out').onclick = () => { $('#menu').hidden = true; signOut(auth); };
$('#btn-prof').onclick = e => { e.stopPropagation(); const m = $('#menu'); m.hidden = !m.hidden; $('#btn-prof').setAttribute('aria-expanded', String(!m.hidden)); };
document.addEventListener('click', e => { if (!e.target.closest('#prof')) $('#menu').hidden = true; });
window.addEventListener('beforeunload', e => { if (user && isDirty() && false) e.preventDefault(); });

/* ---------- indulás ---------- */
function start() {
  if (/IDE_/.test(cfg.apiKey + cfg.projectId)) { $('#login').hidden = false; $('#btn-login').hidden = true; $('#login-msg').textContent = 'A firebase-config.js még nincs kitöltve (lásd az útmutatót).'; return; }
  app = initializeApp(cfg); auth = getAuth(app); db = getFirestore(app);
  onAuthStateChanged(auth, async u => {
    user = u; $('#login').hidden = !!u; $('#app').hidden = !u; if (!u) return;
    $('#who').textContent = u.displayName || u.email || '';
    $('#mail').textContent = u.email || '';
    const av = $('#av'); av.textContent = '';
    if (u.photoURL && /^https:\/\//.test(u.photoURL)) { const im = new Image(); im.alt = ''; im.referrerPolicy = 'no-referrer'; im.src = u.photoURL; im.onerror = () => { av.textContent = (u.displayName || u.email || '?').trim()[0].toUpperCase(); }; av.appendChild(im); }
    else av.textContent = (u.displayName || u.email || '?').trim()[0].toUpperCase();
    try { await loadAll(); go(tab); }
    catch (e) { $('#app').hidden = true; $('#login').hidden = false; $('#login-msg').textContent = e.code === 'permission-denied' ? 'Ehhez a fiókhoz nincs szerkesztési jogosultság.' : 'Hiba: ' + (e.message || e); await signOut(auth); }
  });
}
start();
