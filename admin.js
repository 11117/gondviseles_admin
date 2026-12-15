/* Admin felület – Firebase Authentication (belépés) + Cloud Firestore (vázlatok) + közzététel a GitHub-tárhelyre (statikus content/site.js + képek).
   A látogatói oldal CSAK a saját tárhelyéről olvas, a Firebase-hez nem fordul. Itt nincs személyes adat, jelszó, token vagy admin azonosító:
   az admin jogosultságot a Firestore Security Rules adja (a Firebase konzolban, nem a kódban), a GitHub-token csak az admin eszközén (localStorage) van. */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithPopup, GoogleAuthProvider, signOut } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { getFirestore, doc, getDocs, setDoc, deleteDoc, collection, query, where, orderBy, limit, documentId, Timestamp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import cfg from './firebase-config.js';
import { TEXTS, DEFAULT_VEL, DEFAULT_COL, DEFAULT_CARDS, DEFAULT_DOC, DOC_FILE_DEFAULTS, DEFAULT_FILES, DEFAULT_MENU, DEFAULT_AI, DEFAULT_HIRLEVEL } from './texts-schema.js';
const MANIFEST = {"id": "./", "name": "Gyógyszertáram – Gondviselés Gyógyszertár", "short_name": "Gyógyszertáram", "description": "Gondviselés Gyógyszertár – nyitvatartás, akciók, receptek és tünetkereső egy helyen.", "display": "standalone", "start_url": "./", "scope": "./", "lang": "hu", "dir": "ltr", "theme_color": "#1a1a1a", "background_color": "#ffffff", "categories": ["health", "medical"], "prefer_related_applications": false, "icons": [{"src": "icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"}, {"src": "icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"}, {"src": "icon-512-maskable.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"}]};
const manifestFor = (set, rev) => ({ ...MANIFEST, icons: set ? [['192', '192', 'any'], ['512', '512', 'any'], ['512', '512-maskable', 'maskable']].map(([s, f, p]) => ({ src: 'ikon/' + set + '-' + f + '.png?v=' + rev, sizes: s + 'x' + s, type: 'image/png', purpose: p })) : MANIFEST.icons });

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

const HK = ['hirlevel', 'ai', 'menu', 'contact', 'impresszum', 'adatkezeles', 'receptek', 'blog', 'hirek', 'hirdetesek', 'szovegek', 'velemenyek', 'szinezok', 'rendkivuli', 'kartyak', 'dokumentumtar'];
const sectionObj = k => ({ contact: S.contact, impresszum: S.impresszum, adatkezeles: S.adatkezeles, receptek: { list: S.receptek }, blog: { list: S.blog.map(x => ({ ...x })) }, hirek: { list: S.hirek }, hirdetesek: { list: S.hirdetesek }, szovegek: { map: S.szovegek }, velemenyek: { list: S.velemenyek }, szinezok: { list: S.szinezok }, rendkivuli: { list: S.rendkivuli }, kartyak: S.kartyak, menu: S.menu, ai: S.ai, hirlevel: S.hirlevel, dokumentumtar: { list: S.dokumentumtar, v: 2 } })[k];
const baseJson = {}, lastHist = {}; let histOK = true, HIST = [];
const fmtMs = ms => new Date(ms).toLocaleString('hu-HU');
async function histList(section, n) {
  // Az előzmények a már engedélyezett „site” gyűjteményben vannak (azonosító: ~h~<szakasz>~<fordított időbélyeg>), így külön Firestore-szabály nem kell.
  const pre = '~h~' + section + '~', out = [];
  const snap = await getDocs(query(collection(db, 'site'), where(documentId(), '>=', pre), where(documentId(), '<', pre + '\uf8ff'), limit(n)));
  snap.forEach(d => { const x = d.data(), id = d.id; out.push({ id, ms: 9999999999999 - (parseInt(id.slice(pre.length, pre.length + 13), 10) || 0), by: x.by || '', note: x.note || '', json: x.json }); });
  try { const old = await getDocs(query(collection(db, 'history'), where('section', '==', section), limit(n)));    // a régi (history) gyűjtemény, ha olvasható
    old.forEach(d => { const x = d.data(), id = d.id; out.push({ id, ms: /^0\d{13}-/.test(id) ? 9999999999999 - parseInt(id.slice(1, 14), 10) : (parseInt(id.split('__')[1], 10) || 0), by: x.by || '', note: x.note || '', json: x.json }); }); } catch (e) {}
  return out.sort((p, q) => q.ms - p.ms).slice(0, n);
}
async function histPut(section, json, note) {
  await setDoc(doc(db, 'site', '~h~' + section + '~' + String(9999999999999 - Date.now()).padStart(13, '0') + '-' + uid().slice(0, 4)), { section, json, by: (user && user.email) || '', note: note || '', at: Timestamp.now() });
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
  if (HK.includes(id) && histOK) { try { await histAdd(id, obj); } catch (e) { histOK = false; console.error(e); toast('A mentés sikerült, de az előzmény nem menthető: ' + (e.code || e.message || ''), true); } }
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
function normHirlevel(x) {
  const D = JSON.parse(JSON.stringify(DEFAULT_HIRLEVEL)), o = (x && typeof x === 'object') ? x : {}, c = (o.camp && typeof o.camp === 'object') ? o.camp : {};
  const blocks = [0, 1, 2].map(i => ({ ...D.camp.blocks[i], ...(((c.blocks || [])[i]) || {}) }));
  return { enabled: !!o.enabled, from: String(o.from || '').trim().slice(0, 120), title: String(o.title || D.title).slice(0, 60), text: String(o.text || D.text).slice(0, 300), consent: String(o.consent || D.consent).slice(0, 600), ver: parseInt(o.ver, 10) || 1,
    camp: { tpl: ['zold', 'akcio', 'elegans', 'sotet'].includes(c.tpl) ? c.tpl : 'zold', subject: String(c.subject || '').slice(0, 150), pre: String(c.pre || '').slice(0, 200), head: String(c.head || '').slice(0, 150), intro: String(c.intro || '').slice(0, 2000), blocks, cta: { l: String((c.cta || {}).l || '').slice(0, 60), u: String((c.cta || {}).u || '').slice(0, 400) }, sign: String(c.sign === undefined ? D.camp.sign : c.sign).slice(0, 400) } };
}
const pubHirlevel = () => { const h = normHirlevel(S.hirlevel); return { enabled: h.enabled, title: h.title, text: h.text, consent: h.consent, ver: h.ver, fb: { projectId: cfg.projectId, apiKey: cfg.apiKey } }; };
function normAi(x) {
  const D = DEFAULT_AI, o = (x && typeof x === 'object') ? x : {};
  return { enabled: !!o.enabled, url: String(o.url || D.url).trim().slice(0, 300), welcome: String(o.welcome || '').slice(0, 300), extra: String(o.extra || '').slice(0, 1500), qa: String(o.qa || '').slice(0, 20000) };
}
function normMenu(m) {
  const D = JSON.parse(JSON.stringify(DEFAULT_MENU)); if (!m || !Array.isArray(m.nav)) return D;
  const had = new Set((m.fooldal && m.fooldal.order) || []);
  const out = { nav: m.nav.map(n => ({ ...n })), fooldal: { order: [...((m.fooldal && m.fooldal.order) || D.fooldal.order)], hidden: [...((m.fooldal && m.fooldal.hidden) || [])] } };
  D.nav.forEach(d => { if (!out.nav.some(n => n.k === d.k)) out.nav.push({ ...d }); });
  D.fooldal.order.forEach(id => { if (!out.fooldal.order.includes(id)) { out.fooldal.order.push(id); if (m.fooldal && !had.has(id) && D.fooldal.hidden.includes(id)) out.fooldal.hidden.push(id); } });
  if (!m.fooldal) out.fooldal.hidden = [...D.fooldal.hidden];
  return out;
}
function docDefaults(L, ver) {        // a két napló alapértelmezett, cserélhető PDF-fájlja (ha nincs saját fájl megadva)
  const out = (L || []).map(d => (DOC_FILE_DEFAULTS[d.id] && !d.file && !d.pend) ? { ...d, ...DOC_FILE_DEFAULTS[d.id] } : d);
  if (ver !== undefined && ver < 2 && !out.some(d => d.id === 'card-eeszt')) out.unshift(JSON.parse(JSON.stringify(DEFAULT_DOC.find(d => d.id === 'card-eeszt'))));   // az EgészségAblak kártya mostantól a lista része
  return out;
}
function fromPub(P) {
  return {
    contact: { contact: P.contact || { phone: '', email: '', address: '', facebook: '', instagram: '' }, hours: P.hours || [0, 1, 2, 3, 4, 5, 6].map(d => ({ d, s: [] })) },
    impresszum: P.impresszum || { html: '', date: huDate() }, adatkezeles: P.adatkezeles || { html: '', date: huDate() },
    kartyak: normKartyak(P.kartyak), menu: normMenu(P.menu), ai: normAi(P.ai), hirlevel: normHirlevel(P.hirlevel), dokumentumtar: docDefaults(JSON.parse(JSON.stringify(P.dokumentumtar || DEFAULT_DOC)), P.dokumentumtar ? (P.dokumentumtarV || 1) : 2),
    rendkivuli: (P.rendkivuli || []).map(x => ({ id: uid(), title: excTitle(x), ...x })), szinezok: (P.szinezok || DEFAULT_COL).map(c => ({ ...c })), szovegek: P.szovegek || {}, velemenyek: (P.velemenyek || DEFAULT_VEL).map(v => ({ id: uid(), title: v.text, stars: v.stars || 5, source: v.source || 'Google-értékelés' })),
    hirek: (P.hirek || []).map(h => ({ id: uid(), title: h.title || '', date: h.date || '', text: h.text || '', images: (h.refs || h.images || []).map((r, i) => ({ ref: String(r), size: ((h.sizes || [])[i]) || 100 })), fbUrl: h.fbUrl || '', fbLabel: h.fbLabel || '', fbHide: !!h.fbHide, fbEmbed: h.fbEmbed || '' })),
    receptek: (P.receptek || []).map(r => ({ id: uid(), ...r })), blog: (P.blog || []).map(b => ({ id: uid(), ...b })),
    hirdetesek: (P.hirdetesek || []).map(a => ({ id: uid(), file: String(a.src || '').replace(/^hirdetesek\//, ''), href: a.href || '', alt: a.alt || '', from: a.from || '', to: a.to || '', newTab: !!a.newTab }))
  };
}
async function loadAll() {
  const snap = await getDocs(query(collection(db, 'site'), where(documentId(), '<', '~'))); const m = {};
  snap.forEach(d => { try { m[d.id] = JSON.parse(d.data().json); } catch (e) {} });
  settings = m.settings || { owner: '', repo: '', branch: 'main' };
  published = await fetchPublished();
  const P = published || {}, D = fromPub(P);
  S.contact = m.contact || D.contact; S.impresszum = m.impresszum || D.impresszum; S.adatkezeles = m.adatkezeles || D.adatkezeles;
  S.receptek = (m.receptek && m.receptek.list) || D.receptek; S.blog = (m.blog && m.blog.list) || D.blog; S.hirek = (m.hirek && m.hirek.list) || D.hirek; S.szovegek = (m.szovegek && m.szovegek.map) || D.szovegek; S.szinezok = (m.szinezok && m.szinezok.list) || D.szinezok; S.rendkivuli = (m.rendkivuli && m.rendkivuli.list) || D.rendkivuli; S.kartyak = normKartyak(m.kartyak && m.kartyak.jatekok ? m.kartyak : D.kartyak); S.dokumentumtar = (m.dokumentumtar && m.dokumentumtar.list) ? docDefaults(m.dokumentumtar.list, m.dokumentumtar.v || 1) : D.dokumentumtar; S.rendkivuli.forEach(x => { x.id = x.id || uid(); x.title = excTitle(x); }); S.velemenyek = (m.velemenyek && m.velemenyek.list) || D.velemenyek; S.pwa = Object.assign({ def: false, android: false, ios: false, bg: '#ffffff' }, m.pwa || {}, { pend: (m.pwa && m.pwa.pend) || {} }); delete S.pwa.custom; delete S.pwa.pending; S.hirdetesek = (m.hirdetesek && m.hirdetesek.list) || D.hirdetesek;
  S.receptek.forEach(r => r.id = r.id || uid()); S.blog.forEach(b => b.id = b.id || uid()); S.hirek.forEach(h => h.id = h.id || uid());
  meta = m.meta || { cookieVersion: (P.cookieVersion || 1), stats: P.stats || { mode: 'apps-script' }, publishedHash: '' };
  S.menu = (m.menu && m.menu.nav) ? normMenu(m.menu) : D.menu;
  S.ai = (m.ai && typeof m.ai === 'object' && 'enabled' in m.ai) ? normAi(m.ai) : D.ai;
  S.hirlevel = (m.hirlevel && typeof m.hirlevel === 'object' && 'enabled' in m.hirlevel) ? normHirlevel(m.hirlevel) : D.hirlevel;
  HK.forEach(k => baseJson[k] = JSON.stringify(sectionObj(k)));
  // automatikus szinkron az élő oldallal
  syncState = '';
  if (published) { const live = published.rev || 0, mine = meta.publishedRev || 0;
    if (!mine) meta.publishedRev = live;
    else if (live > mine) { if (meta.publishedHash && draftHash() === meta.publishedHash) { try { await adoptPublished(published); toast('Az élő oldal újabb tartalmát automatikusan átvettem.'); } catch (e) { syncState = 'newer'; } } else syncState = 'newer'; }
    else if (live < mine) syncState = 'older'; }
}
const syncBanner = () => !syncState ? '' : syncState === 'older'
  ? '<div class="warn" style="margin-bottom:12px"><b>Az élő oldal régebbi tartalmat mutat, mint az utolsó közzétételed</b> (pl. új fájlok feltöltése felülírta a tartalmat). A vázlataid megvannak: <button class="primary" data-act="publish">Újraközzététel a vázlatból</button> <button data-act="sync">Átvétel az élő oldalról</button></div>'
  : '<div class="warn" style="margin-bottom:12px"><b>Az élő oldalon újabb tartalom van, mint amit az admin ismer</b> (más eszközről vagy kézzel módosították), és nálad is vannak nem közzétett módosítások. <button data-act="sync">Átvétel az élő oldalról</button> <button class="primary" data-act="publish">Közzététel a vázlatból</button></div>';
let syncState = '';
async function syncFromPublished() {
  if (!await confirmBox('Felülírod a vázlatokat (kapcsolat, impresszum, adatkezelés, receptek, blog, hirdetések) a jelenleg közzétett oldal tartalmával? A még nem közzétett módosításaid elvesznek.', 'Igen, szinkronizálás')) return;
  const P = await fetchPublished();
  if (!P) return toast('A közzétett tartalom (content/site.js) nem érhető el. Ellenőrizd a Beállításokban a tárház nevét / a weboldal címét.', true);
  await adoptPublished(P); toast('Szinkronizálva a közzétett oldallal.'); go('attekintes');
}
async function adoptPublished(P) {
  published = P; Object.assign(S, fromPub(P));
  meta.cookieVersion = P.cookieVersion || 1; meta.stats = P.stats || { mode: 'apps-script' };
  for (const a of S.hirdetesek) await idb.del('ad:' + a.id);
  meta.publishedHash = draftHash(); meta.publishedRev = P.rev || 0; syncState = '';
  await Promise.all([saveDoc('contact', S.contact), saveDoc('impresszum', S.impresszum), saveDoc('adatkezeles', S.adatkezeles), saveDoc('receptek', { list: S.receptek }), saveDoc('blog', { list: S.blog }), saveDoc('hirek', { list: S.hirek }), saveDoc('szovegek', { map: S.szovegek }), saveDoc('szinezok', { list: S.szinezok }), saveDoc('rendkivuli', { list: S.rendkivuli }), saveDoc('kartyak', S.kartyak), saveDoc('menu', S.menu), saveDoc('ai', S.ai), saveDoc('hirlevel', S.hirlevel), saveDoc('dokumentumtar', { list: S.dokumentumtar, v: 2 }), saveDoc('velemenyek', { list: S.velemenyek }), saveDoc('hirdetesek', { list: S.hirdetesek }), saveDoc('meta', meta)]);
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
const pubNews = (h, imgs) => ({ title: h.title, date: h.date, text: h.text, images: imgs || h.images.map(i => i.ref), refs: h.images.map(i => i.ref), sizes: h.images.map(i => i.size || 100), fbUrl: h.fbUrl || '', fbLabel: h.fbLabel || '', fbHide: !!h.fbHide, fbEmbed: h.fbEmbed || '' });
let lastPubWarn = '';
const PUBSKIP = { col: new Set(), dok: new Set(), kfile: new Set(), kicon: new Set(), pwa: new Set() };   // a közzétételnél sikertelen elemek: ezek kimaradnak, a többi megjelenik
function buildPublic(adFinal, blogFinal, newsFinal) {
  const c = S.contact;
  return { schema: 1, cookieVersion: meta.cookieVersion || 1, contact: c.contact, hours: c.hours,
    impresszum: S.impresszum, adatkezeles: S.adatkezeles,
    receptek: S.receptek.map(({ id, ...r }) => r), blog: blogFinal || S.blog.map(b => ({ title: b.title, date: b.date, body: b.body, image: b.image || '', imageAlt: b.imageAlt || '', imageSize: b.imageSize || 100 })),
    hirek: newsFinal || S.hirek.map(h => pubNews(h)),
    rendkivuli: S.rendkivuli.map(({ id, title, ...r }) => r), szinezok: S.szinezok.filter(c => !PUBSKIP.col.has(c.id)).map(c => ({ id: c.id, title: c.title, full: c.full, thumb: c.thumb })), szovegek: S.szovegek, velemenyek: S.velemenyek.map(v => ({ text: v.title, stars: v.stars || 5, source: v.source || 'Google-értékelés' })), pwa: { def: !!S.pwa.def && !PUBSKIP.pwa.has('def'), android: !!S.pwa.android && !PUBSKIP.pwa.has('android'), ios: !!S.pwa.ios && !PUBSKIP.pwa.has('ios') },
    kartyak: pubKartyak(), menu: S.menu, ai: normAi(S.ai), hirlevel: pubHirlevel(), dokumentumtar: S.dokumentumtar.filter(d => !(d.kind === 'file' && PUBSKIP.dok.has(d.id))).map(({ pend, ...r }) => PUBSKIP.dok.has(r.id) ? { ...r, file: '', fname: '', label: undefined } : r), dokumentumtarV: 2,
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
  ld('hirek', 'Hír', S.hirek, P.hirek, x => x.title, h => ({ title: h.title, date: h.date, text: h.text, refs: h.refs || (h.images || []).map(i => typeof i === 'string' ? i : i.ref), sizes: h.sizes || (h.images || []).map(i => (i && i.size) || 100), fbUrl: h.fbUrl || '', fbLabel: h.fbLabel || '', fbHide: !!h.fbHide, fbEmbed: h.fbEmbed || '' }));
  const ads = a => ({ f: a.pending ? '#új' : a.file, href: a.href || '', alt: a.alt || '', from: a.from || '', to: a.to || '', newTab: !!a.newTab });
  if (canon(S.hirdetesek.map(ads)) !== canon((P.hirdetesek || []).map(a => ads({ file: String(a.src || '').replace(/^hirdetesek\//, ''), ...a })))) add('hirdetesek', 'módosítva', 'Hirdetések (' + S.hirdetesek.length + ' db)');
  ld('szinezok', 'Színező', S.szinezok, P.szinezok || DEFAULT_COL, x => x.title, x => ({ id: x.id, title: x.title, pend: !!x.pend }));
  ld('rendkivuli', 'Rendkívüli nyitvatartás', S.rendkivuli, P.rendkivuli || [], x => excTitle(x), ({ id, title, ...r }) => ({ ...r, to: r.to || r.from }));
  { const pi = (P.szinezok || DEFAULT_COL).map(x => x.id).filter(i => S.szinezok.some(s => s.id === i)), ci = S.szinezok.map(x => x.id).filter(i => pi.includes(i)); if (canon(pi) !== canon(ci)) add('szinezok', 'módosítva', 'Színezők sorrendje / számozása'); }
  if (canon(S.szovegek || {}) !== canon(P.szovegek || {})) add('szovegek', 'módosítva', 'Főoldal szövegei');
  ld('velemenyek', 'Vélemény', S.velemenyek, P.velemenyek || DEFAULT_VEL, x => x.title || x.text, v => ({ text: v.title || v.text, stars: v.stars || 5, source: v.source || 'Google-értékelés' }));
  { const pw = P.pwa || {}; if (['def', 'android', 'ios'].some(s => !!S.pwa[s] !== !!pw[s] || (S.pwa.pend || {})[s])) add('pwa', 'módosítva', 'Alkalmazás-ikon'); }
  { const pp = normHirlevel(P.hirlevel), cur = normHirlevel(S.hirlevel); const f = h => ({ e: h.enabled, t: h.title, x: h.text, c: h.consent, v: h.ver }); if (canon(f(cur)) !== canon(f(pp))) add('hirlevel', 'módosítva', 'Hírlevél-feliratkozási panel'); }
  if (canon(normAi(S.ai)) !== canon(normAi(P.ai))) add('ai', 'módosítva', 'AI asszisztens beállításai');
  if (canon(S.menu) !== canon(normMenu(P.menu))) add('menu', 'módosítva', 'Menü és főoldali panelek');
  if (canon(S.kartyak) !== canon(normKartyak(P.kartyak))) add('kartyak', 'módosítva', 'Kártyák (szöveg, sorrend, ikon, elrejtés, új/törölt kártya)');
  ld('dokumentumtar', 'Dokumentum', S.dokumentumtar, P.dokumentumtar || DEFAULT_DOC, x => x.title, x => ({ id: x.id, kind: x.kind, title: x.title, desc: x.desc || '', intro: x.intro || '', items: x.items || [], file: x.pend ? '#új' : (x.file || ''), fname: x.fname || '', label: x.label || '' }));
  { const pi = (P.dokumentumtar || DEFAULT_DOC).map(x => x.id).filter(i => S.dokumentumtar.some(s => s.id === i)), ci = S.dokumentumtar.map(x => x.id).filter(i => pi.includes(i)); if (canon(pi) !== canon(ci)) add('dokumentumtar', 'módosítva', 'Dokumentumok sorrendje'); }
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

/* ---------- feltöltött fájlok neve: az eredeti fájlnév (ékezet nélkül) lesz a tárházbeli név ---------- */
const nameBase = n => String(n || '').replace(/\.[^.]*$/, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'fajl';
const nameExt = n => { const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(n || '')); return m ? '.' + m[1].toLowerCase() : ''; };
function usedPaths() {
  const u = new Set();
  S.blog.forEach(b => b.image && u.add(b.image));
  S.hirek.forEach(h => (h.images || []).forEach(i => u.add(i.ref)));
  if (NEWS) (NEWS.images || []).forEach(i => u.add(i.ref));
  S.szinezok.forEach(c => { u.add(c.full); u.add(c.thumb); });
  S.dokumentumtar.forEach(d => d.file && u.add(d.file));
  kartyaIcons().forEach(p => u.add(p));
  ['jatekok', 'web'].forEach(g => S.kartyak[g].forEach(c => c.file && u.add(c.file)));
  return u;
}
function freePath(dir, base, ext, own) {          // own: az elem saját, jelenlegi útvonala – az nem számít ütközésnek
  const u = usedPaths(); (own || []).forEach(p => u.delete(p));
  let p = dir + base + ext, n = 2; while (u.has(p)) p = dir + base + '-' + n++ + ext; return p;
}
const ROOT_RESERVED = new Set(['index.html', 'sw.js', 'manifest.json', 'manifest.webmanifest', '404.html', 'offline.html', 'impresszum.html', 'adatkezeles.html', 'receptek.html', 'web-gyogyszeresz.html', 'tunetek-kereso.html', 'gyogyszer-labirintus.html', 'dokumentumtar.html', 'szinezok.html', 'blog-tortenelem.html', 'tortenelmunk-galeria.html']);
function freeRootPath(base, ext, own) {            // új játék/oldal a tárház gyökerébe: létező oldalt nem írhat felül
  const u = usedPaths(); (own || []).forEach(p => u.delete(p));
  let p = base + ext, n = 2; while (u.has(p) || ROOT_RESERVED.has(p.toLowerCase())) p = base + '-' + n++ + ext; return p;
}
function freeColBase(base, own) {                 // színező: két fájl (nagy + bélyegkép) – mindkettő szabad legyen
  const u = usedPaths(); (own || []).forEach(p => u.delete(p));
  let b = base, n = 2; while (u.has('szinezok/' + b + '.jpg') || u.has('szinezok/' + b + '-t.jpg')) b = base + '-' + n++; return b;
}
function renderPng(img, max) {                    // átlátszó hátterű PNG, arányosan legfeljebb max × max
  const w0 = img.width || max, h0 = img.height || max, k = Math.min(1, max / Math.max(w0, h0)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k)); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return c.toDataURL('image/png');
}

/* ---------- nézetek ---------- */
const TABS = [['attekintes', 'Áttekintés / Közzététel'], ['kapcsolat', 'Kapcsolat és nyitvatartás'], ['rendkivuli', 'Rendkívüli nyitvatartás'], ['impresszum', 'Impresszum'], ['adatkezeles', 'Adatkezelés és süti'], ['receptek', 'Receptek'], ['blog', 'Blog'], ['hirek', 'Hírek'], ['szovegek', 'Főoldal szövegei'], ['velemenyek', 'Vélemények'], ['szinezok', 'Színezők'], ['kartyak', 'Kártyák (játékok, web gyógyszerész)'], ['menu', 'Menü és főoldal'], ['ai', 'AI asszisztens'], ['hirlevel', 'Hírlevél'], ['dokumentumtar', 'Dokumentumtár'], ['hirdetesek', 'Hirdetések'], ['statisztika', 'Statisztika'], ['pwa', 'Alkalmazás-ikon'], ['beallitasok', 'Beállítások']];
function renderTabs() { $('#tabs').innerHTML = TABS.map(([k, n]) => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}">${n}${DF.tabs[k] ? `<span class="chg">${DF.tabs[k]}</span>` : ''}</button>`).join(''); }
const V = {};
async function go(t) { tab = t; DF = diff(); renderTabs(); $('#main').innerHTML = ''; await V[t](); if (HTABS[t] && tab === t) $('#main').insertAdjacentHTML('beforeend', histBox(HTABS[t])); pubState(); window.scrollTo(0, 0); }

V.attekintes = () => {
  $('#main').innerHTML = `<h2>Áttekintés és közzététel</h2>${syncBanner()}${published ? '' : `<div class="warn" style="margin-bottom:12px"><b>A közzétett tartalom nem érhető el.</b> Az admin ezt a címet próbálta megnyitni: <code>${esc(siteBase())}content/site.js</code>. Nyisd meg ezt a címet külön lapon: ha 404-et kapsz, a weboldal fájljai (a content mappa) még nincsenek feltöltve a tárházba, vagy a GitHub Pages nincs bekapcsolva. Ellenőrizd a Beállításokban a tárház nevét is.</div>`}<div class="card"><p>A módosítások először <b>vázlatként</b> mentődnek (Firebase). A weboldalon csak a <b>Közzététel</b> után jelennek meg: ilyenkor a rendszer egyetlen mentéssel feltölti a tartalmat és a képeket a weboldal tárhelyére (GitHub). Az oldalon a változás kb. 1–2 perc múlva látszik.</p>
  <p class="muted">Süti-tájékoztató verziószáma jelenleg: <b>${meta.cookieVersion}</b>. Hirdetések: <b>${S.hirdetesek.length}</b>, receptek: <b>${S.receptek.length}</b>, blogbejegyzések: <b>${S.blog.length}</b>.</p>
  ${DF.list.length ? `<h3>Nem közzétett változások (${DF.list.length})</h3>${DF.list.map(c => `<div class="item changed"><span class="chg">${c.kind}</span><div class="t">${esc(c.label)}</div><button data-tab="${c.tab}">Megnyitás</button></div>`).join('')}` : '<p class="muted">Nincs közzétételre váró változás.</p>'}
  <div class="row"><button class="primary" data-act="publish">Közzététel a weboldalra</button><button data-act="download">Fájlok letöltése (kézi feltöltéshez)</button><button data-act="sync">Szinkronizálás a közzétett oldalról</button></div><p id="pubmsg" class="muted" style="${lastPubWarn ? 'color:#9a4b00;font-weight:600' : ''}">${esc(lastPubWarn)}</p></div>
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
    if (f) { const img = await loadImg(f), k = Math.min(1, 1200 / img.width); await idb.set('blog:' + id, render2jpg(img, Math.round(img.width * k), Math.round(img.height * k))); b.pending = true; b.image = freePath('kepek/blog/', nameBase(f.name), '.jpg', [old.image]); }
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
function fbExtract(v) {   // beillesztett beágyazási kódból (iframe / fb-post) vagy sima linkből kinyeri a poszt címét; csak facebook.com / fb.watch fogadható el
  v = String(v || '').trim(); if (!v) return '';
  const m = /data-href=["']([^"']+)["']/.exec(v) || /[?&]href=([^&"'\s]+)/.exec(v);
  let u = m ? m[1] : v; try { u = decodeURIComponent(u); } catch (e) {} u = u.replace(/&amp;/g, '&').trim();
  return /^https:\/\/(www\.|m\.|web\.)?(facebook\.com|fb\.watch)\/[^\s"'<>]{3,400}$/.test(u) ? u : '';
}
function readNewsFields() { const h = NEWS; h.title = $('#n-title').value.trim(); h.date = $('#n-date').value || today(); h.text = $('#n-text').value; h.fbUrl = $('#n-fburl').value.trim(); h.fbLabel = $('#n-fblabel').value.trim(); h.fbHide = $('#n-fbhide').checked; h.fbEmbed = ($('#n-fbembed') || { value: '' }).value.trim(); }
async function newsForm(id) {
  const h = S.hirek.find(x => x.id === id);
  NEWS = h ? JSON.parse(JSON.stringify(h)) : { id: uid(), title: '', date: today(), text: '', images: [], fbUrl: '', fbLabel: '', fbHide: false, fbEmbed: '', isNew: true };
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
  <label>Facebook-poszt beágyazása (nem kötelező): illeszd be a poszt linkjét vagy a Facebook „Beágyazás” kódját – ha megadod, a kép helyén a poszt jelenik meg (csak a külső tartalmak engedélyezése után)</label><textarea id="n-fbembed" style="min-height:70px" placeholder="https://www.facebook.com/…/posts/… vagy a beágyazási kód">${esc(h.fbEmbed || '')}</textarea>
  <div class="row"><button class="primary" data-act="save-hirek" data-id="${h.id}" data-new="${h.isNew ? 1 : ''}">Mentés (vázlat)</button><button data-act="back">Mégse</button></div></div>`;
}
async function saveNews(id, isNew) {
  readNewsFields(); const h = NEWS;
  if (!h.title || !h.text.trim()) return toast('A cím és a szöveg kötelező.', true);
  if (h.fbUrl && !/^https:\/\//.test(h.fbUrl)) return toast('A Facebook-gomb hivatkozása https:// kezdetű legyen.', true);
  if (h.fbEmbed) { const u = fbExtract(h.fbEmbed); if (!u) return toast('A Facebook-beágyazásnál a poszt linkje (https://www.facebook.com/…) vagy a Facebook „Beágyazás” kódja kell.', true); h.fbEmbed = u; }
  const item = { id, title: h.title, date: h.date, text: h.text, images: h.images, fbUrl: h.fbUrl, fbLabel: h.fbLabel, fbHide: h.fbHide, fbEmbed: h.fbEmbed };
  if (isNew) S.hirek.push(item); else S.hirek[S.hirek.findIndex(x => x.id === id)] = item;
  try { await saveDoc('hirek', { list: S.hirek }); toast('Mentve (vázlat).'); go('hirek'); } catch (e) { fail(e); }
}
document.addEventListener('change', e => { const d = e.target.dataset; if (d && d.nsize !== undefined && NEWS) NEWS.images[+d.nsize].size = +e.target.value; });
document.addEventListener('change', async e => {
  if (e.target.id !== 'n-files' || !NEWS) return; readNewsFields();
  try { for (const f of e.target.files) { if (NEWS.images.length >= 10) { toast('Legfeljebb 10 kép lehet.', true); break; }
      const img = await loadImg(f), k = Math.min(1, 1400 / img.width), path = freePath('kepek/hirek/', nameBase(f.name), '.jpg');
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

    // Hírlevél-feliratkozók: a látogató CSAK létrehozhat (a saját címével) és törölhet (leiratkozás; a dokumentum azonosítója az e-mail-cím SHA-256 kivonata); olvasni/módosítani csak az admin.
    match /subscribers/{id} {
      allow create: if request.resource.data.keys().hasOnly(['email','ts','ver','src'])
                    && request.resource.data.keys().hasAll(['email','ts'])
                    && request.resource.data.email is string && request.resource.data.email.size() < 121
                    && request.resource.data.email.matches('^[^@ ]+@[^@ ]+[.][^@ ]+$')
                    && request.resource.data.ts is timestamp
                    && request.resource.data.ts > request.time - duration.value(2, 'h')
                    && request.resource.data.ts < request.time + duration.value(2, 'h');
      allow delete: if true;
      allow read, update: if isAdmin();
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

/* --- kártyák (játékok, web gyógyszerész): szöveg, sorrend, elrejtés, törlés, új kártya, ikon --- */
const KG = { jatekok: 'Ismeretterjesztő játékok (főoldali választó)', web: 'Web gyógyszerész' };
const KCATS = { '': 'Nincs (csak az „Összes” nézetben látszik)', kviz: 'Kvíz játékok', gyerek: 'Gyerekeknek', video: 'Videójátékok' };
const KICO = { '': 'Nincs ikon', steth: 'Orvos (sztetoszkóp)', house: 'Rendelő (épület)' };
const okKHref = h => typeof h === 'string' && h.length < 400 && !/[\s"'<>\\]/.test(h) && !h.includes('..') && (/^https:\/\//i.test(h) || /^(tel|mailto):[A-Za-z0-9+@._%-]+$/.test(h) || /^#[A-Za-z0-9_-]+$/.test(h) || /^[A-Za-z0-9_][A-Za-z0-9_\-.\/]*(#[A-Za-z0-9_-]+)?$/.test(h));
function normKartyak(k) {                              // a beépített kártyák mindig megvannak (kivéve a törölteket); a hiányzókat pótolja
  const Df = JSON.parse(JSON.stringify(DEFAULT_CARDS)), out = { jatekok: [], web: [], removed: [...new Set(((k && k.removed) || []).map(String))] };
  ['jatekok', 'web'].forEach(g => { out[g] = JSON.parse(JSON.stringify((k && Array.isArray(k[g]) && k[g]) || Df[g]));
    Df[g].forEach(d => { if (!out[g].some(c => c.id === d.id) && !out.removed.includes(d.id)) out[g].push(d); }); });
  return out;
}
const pubKartyak = () => { const o = { jatekok: [], web: [], removed: S.kartyak.removed || [] }; ['jatekok', 'web'].forEach(g => o[g] = S.kartyak[g].map(({ iconPend, filePend, ...c }) => { if (PUBSKIP.kfile.has(c.id)) { delete c.file; delete c.fname; c.href = ''; } if (PUBSKIP.kicon.has(c.id)) delete c.icon; return c; })); return o; };
const kartyaIcons = () => ['jatekok', 'web'].flatMap(g => S.kartyak[g].map(c => c.icon).filter(Boolean));
const defCard = id => ['jatekok', 'web'].flatMap(g => DEFAULT_CARDS[g].map(c => ({ ...c, g }))).find(c => c.id === id);
async function kartyaIconSrc(c) { if (!c.icon) return ''; if (c.iconPend) return (await idb.get('kicon:' + c.id)) || ''; return siteBase() + c.icon; }
const saveK = async () => { await saveDoc('kartyak', S.kartyak); go('kartyak'); };
V.kartyak = async () => {
  const rows = async g => (await Promise.all(S.kartyak[g].map(async (c, i) => { const src = await kartyaIconSrc(c), n = S.kartyak[g].length;
    return `<div class="item" style="${c.hidden ? 'opacity:.6' : ''}"><b style="min-width:2em">${i + 1}.</b>${src ? `<img src="${esc(src)}" alt="" style="width:40px;height:40px;object-fit:contain;border-radius:8px;background:#e5eae6">` : ''}<div class="t"><b>${esc(c.title)}</b><small>${c.custom && !c.dflt ? 'saját kártya' : 'beépített kártya'}${c.hidden ? ' · <b>elrejtve az oldalon</b>' : ''}${c.iconPend ? ' · új ikon, még nincs feltöltve' : ''}${c.file ? ' · fájl: ' + esc(c.file) + (c.filePend ? ' (még nincs feltöltve)' : '') : ''}</small></div><button data-act="k-up" data-g="${g}" data-i="${i}" ${i ? '' : 'disabled'}>↑</button><button data-act="k-down" data-g="${g}" data-i="${i}" ${i < n - 1 ? '' : 'disabled'}>↓</button><button data-act="k-edit" data-g="${g}" data-id="${esc(c.id)}">Szerkesztés</button><button data-act="k-hide" data-g="${g}" data-id="${esc(c.id)}">${c.hidden ? 'Megjelenítés' : 'Elrejtés'}</button>${c.nodel ? '' : `<button class="danger" data-act="k-del" data-g="${g}" data-id="${esc(c.id)}">Törlés</button>`}</div>`; }))).join('');
  const gone = (S.kartyak.removed || []).map(defCard).filter(Boolean);
  $('#main').innerHTML = `<h2>Kártyák: játékok és web gyógyszerész</h2>${chgBanner('kartyak')}<div class="card"><p class="muted">Minden kártya szerkeszthető (cím, leírás, gomb, ikon), <b>elrejthető</b> (az oldalon nem látszik, de megmarad), <b>törölhető</b>, a sorrendet a nyilakkal állíthatod, és <b>új kártya</b> is hozzáadható. A beépített kártyák törlés után lent visszahozhatók. A módosítások a Közzététel után jelennek meg az oldalon.</p></div>`
    + (await Promise.all(['jatekok', 'web'].map(async g => `<div class="card"><h3 style="margin-top:0">${KG[g]}</h3>${await rows(g)}<div class="row"><button class="primary" data-act="k-new" data-g="${g}">+ Új kártya</button></div></div>`))).join('')
    + (gone.length ? `<div class="card"><h3 style="margin-top:0">Törölt beépített kártyák</h3>${gone.map(c => `<div class="item"><div class="t"><b>${esc(c.title)}</b><small>${KG[c.g]}</small></div><button data-act="k-restore" data-id="${esc(c.id)}">Visszahozás</button></div>`).join('')}</div>` : '')
    + `<div class="row"><button data-act="k-reset">Alapértelmezett kártyák, szövegek és sorrend</button></div>`;
};
let KF = null;
async function kartyaForm(g, id) {
  const base = id ? S.kartyak[g].find(x => x.id === id) : null;
  KF = base ? JSON.parse(JSON.stringify(base)) : { id: 'k-' + uid(), custom: true, title: '', desc: '', cta: 'Megnyitás', href: '', newTab: false, cat: '', blocks: [], isNew: true };
  KF.g = g; KF.newIcon = null; KF.iconRm = false; KF.newFile = null; KF.fileRm = false; await renderKForm();
}
async function renderKForm() {
  const c = KF, g = c.g, hasHref = c.custom || c.id === 'haziorvosok', blocksOk = g === 'web' && (c.custom || Array.isArray(c.blocks) && c.id === 'haziorvosok');
  if (c.ad) { $('#main').innerHTML = `<h2>Hirdetési panel · ${esc(KG[g])}</h2><div class="card"><p class="muted">Ez a kártya a Hirdetések fül képeit mutatja (azonos a főoldali hirdetési panellel), enyhén sötétebb háttérrel. Nem törölhető, de elrejthető és a sorrendje módosítható a Kártyák listában.</p><label>Felirat</label><input id="k-title" value="${esc(c.title)}"><div class="row"><button class="primary" data-act="k-save">Mentés (vázlat)</button><button data-act="back">Mégse</button></div></div>`; return; }
  const src = c.newIcon ? c.newIcon.data : (c.icon && !c.iconRm ? await kartyaIconSrc(c) : '');
  $('#main').innerHTML = `<h2>${c.isNew ? 'Új kártya' : 'Kártya szerkesztése'} · ${esc(KG[g])}</h2><div class="card"><label>Cím</label><input id="k-title" value="${esc(c.title)}">
  <label>Leírás</label><textarea id="k-desc">${esc(c.desc || '')}</textarea>
  ${c.fixedCta ? '<p class="muted">A gomb felirata ennél a kártyánál automatikus.</p>' : `<label>Gomb / hivatkozás felirata</label><input id="k-cta" value="${esc(c.cta || '')}">`}
  ${hasHref ? `<label>${c.id === 'haziorvosok' ? 'A kártya alján lévő hivatkozás címe' : 'Hivatkozás (https://… vagy az oldal neve, pl. receptek.html)'}</label><input id="k-href" value="${esc(c.href || '')}" placeholder="https://">${c.custom ? `<label class="inl"><input type="checkbox" id="k-newtab" ${c.newTab ? 'checked' : ''}> Új lapon nyíljon meg</label>` : ''}` : ''}
  ${g === 'jatekok' && c.custom ? `<label>Kategória (a szűrőgombokhoz)</label><select id="k-cat">${Object.entries(KCATS).map(([v, t]) => `<option value="${v}" ${v === (c.cat || '') ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>` : ''}
  ${c.custom ? `<label>${g === 'jatekok' ? 'Játék fájlja (HTML; a tárház gyökerébe kerül, a kártya erre mutat)' : 'Fájl (PDF, kép, dokumentum, HTML; a kártya erre mutat; legfeljebb 8 MB)'}</label><input type="file" id="k-file" ${g === 'jatekok' ? 'accept=".html,.htm,text/html"' : ''}>
  <p class="muted">${c.newFile ? 'Kiválasztott új fájl: <b>' + esc(c.newFile.name) + '</b>' : (c.file && !c.fileRm ? 'Jelenlegi fájl: <b>' + esc(c.fname || c.file) + '</b> (' + esc(c.file) + ')' : 'Nincs feltöltött fájl: ilyenkor a fenti hivatkozás működik.')}</p>${c.file && !c.fileRm ? `<label class="inl"><input type="checkbox" id="k-filerm"> Feltöltött fájl eltávolítása</label>` : ''}` : ''}
  <label>Ikon (nem kötelező; a fájl neve a tárházban is megmarad)</label><input type="file" id="k-icon" accept="image/*">
  <div>${src ? `<img src="${esc(src)}" alt="" style="width:64px;height:64px;object-fit:contain;border-radius:12px;background:#e5eae6;margin-top:8px"><div><label class="inl"><input type="checkbox" id="k-icorm" ${c.iconRm ? 'checked' : ''}> Ikon eltávolítása (az eredeti ikon marad)</label></div>` : '<p class="muted">Nincs egyedi ikon: az eredeti (vagy az alapértelmezett) ikon látszik.</p>'}</div>
  ${blocksOk ? `<h3>Részletek (blokkok)</h3><p class="muted">Pl. a háziorvosi körzetek: minden blokknak lehet címe, ikonja és több sora (soronként egy).</p>${(c.blocks || []).map((b, bi) => `<div class="card" style="background:#f7f9fb"><label>Blokk címe</label><input data-kb="${bi}" data-kbf="title" value="${esc(b.title || '')}"><label>Ikon</label><select data-kb="${bi}" data-kbf="ico">${Object.entries(KICO).map(([v, t]) => `<option value="${v}" ${v === (b.ico || '') ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select><label>Sorok (soronként egy)</label><textarea data-kb="${bi}" data-kbf="lines">${esc((b.lines || []).join('\n'))}</textarea><div class="row"><button class="danger" data-act="k-blk-del" data-i="${bi}">Blokk törlése</button></div></div>`).join('')}<div class="row"><button data-act="k-blk-add">+ Új blokk</button></div>` : ''}
  <div class="row"><button class="primary" data-act="k-save">Mentés (vázlat)</button><button data-act="back">Mégse</button></div></div>`;
}
function readKForm() {
  const c = KF; if (!c || !$('#k-title')) return;
  c.title = $('#k-title').value.trim(); c.desc = ($('#k-desc') || { value: c.desc || '' }).value.trim();
  if ($('#k-cta')) c.cta = $('#k-cta').value.trim(); if ($('#k-href')) c.href = $('#k-href').value.trim();
  if ($('#k-newtab')) c.newTab = $('#k-newtab').checked; if ($('#k-cat')) c.cat = $('#k-cat').value; if ($('#k-icorm')) c.iconRm = $('#k-icorm').checked; if ($('#k-filerm')) c.fileRm = $('#k-filerm').checked;
  document.querySelectorAll('[data-kb]').forEach(el => { const b = (c.blocks || [])[+el.dataset.kb]; if (!b) return; const f = el.dataset.kbf; b[f] = f === 'lines' ? el.value.split('\n').map(x => x.trim()).filter(Boolean) : el.value; });
}
async function saveKartya() {
  readKForm(); const c = KF, g = c.g;
  if (!c.title) return toast('A cím kötelező.', true);
  if (c.href && !hasFile && !okKHref(c.href)) return toast('A hivatkozás https://-sel kezdődjön, vagy egy oldal neve legyen (pl. receptek.html).', true);
  const hasFile = !!c.newFile || (c.file && !c.fileRm);
  if (c.custom && g === 'jatekok' && !c.href && !hasFile) return toast('A játék-kártyához hivatkozás vagy feltöltött HTML-fájl kell.', true);
  if (c.newFile && g === 'jatekok' && !/\.html?$/i.test(c.newFile.name)) return toast('A játékhoz HTML-fájl (.html) tölthető fel.', true);
  const old = S.kartyak[g].find(x => x.id === c.id) || {}, out = { ...c }; ['g', 'newIcon', 'isNew', 'iconRm', 'newFile', 'fileRm'].forEach(k => delete out[k]);
  if (out.blocks) out.blocks = out.blocks.filter(b => (b.title || '').trim() || (b.lines || []).length).map(b => ({ title: (b.title || '').trim(), ico: b.ico || '', lines: b.lines || [] }));
  if (c.custom && (!out.blocks || !out.blocks.length)) delete out.blocks;
  if (!c.custom) delete out.cat;
  try {
    if (c.iconRm) { if (old.iconPend) await idb.del('kicon:' + c.id); delete out.icon; delete out.iconPend; }
    if (c.newIcon) { await idb.set('kicon:' + c.id, c.newIcon.data); out.icon = freePath('kepek/kartyak/', nameBase(c.newIcon.name), '.png', [old.icon]); out.iconPend = true; }
    if (c.fileRm) { if (old.filePend) await idb.del('kfile:' + c.id); delete out.file; delete out.fname; delete out.filePend; if (out.href === old.file) out.href = ''; }
    if (c.newFile) { await idb.set('kfile:' + c.id, c.newFile.data); const ex = nameExt(c.newFile.name), nb = nameBase(c.newFile.name);
      out.file = g === 'jatekok' ? freeRootPath(nb, ex || '.html', [old.file]) : freePath('dokumentumok/', nb, ex, [old.file]); out.fname = c.newFile.name.slice(0, 80); out.filePend = true; if (g === 'web' && !/\.html?$/i.test(ex)) out.newTab = true; }
    if (out.file) out.href = out.file;
    if (c.isNew) S.kartyak[g].push(out); else S.kartyak[g][S.kartyak[g].findIndex(x => x.id === c.id)] = out;
    KF = null; await saveDoc('kartyak', S.kartyak); toast('Mentve (vázlat).'); go('kartyak');
  } catch (e) { fail(e); }
}
document.addEventListener('change', async e => {
  if (e.target.id === 'k-file' && KF) { const f = e.target.files[0]; if (!f) return; readKForm();
    if (f.size > 8 * 1024 * 1024) return toast('A fájl legfeljebb 8 MB lehet.', true);
    try { KF.newFile = { data: await readDataUrl(f), name: f.name }; KF.fileRm = false; await renderKForm(); } catch (err) { fail(err); } return; }
  if (e.target.id !== 'k-icon' || !KF) return; const f = e.target.files[0]; if (!f) return; readKForm();
  try { const img = await loadImg(f); KF.newIcon = { data: renderPng(img, 160), name: f.name }; KF.iconRm = false; await renderKForm(); } catch (err) { fail(err); }
});



/* --- Hírlevél: feliratkozók, sablonok (táblázatos, e-mail-biztos HTML), küldés Gmailből / másolás --- */
const NL_TPL = { zold: 'Üzleti – zöld', akcio: 'Akció – hero', elegans: 'Elegáns – minimál', sotet: 'Prémium – sötét' };
let NLSUBS = [];
const nlX = s => esc(s || '').replace(/\n/g, '<br>');
const nlOkUrl = u => /^https:\/\/[^\s"'<>]+$/i.test(String(u || '').trim());
function nlCtx() { const c = (S.contact && S.contact.contact) || {}, h = normHirlevel(S.hirlevel); return { base: siteBase(), from: h.from || c.email || '', phone: c.phone || '', address: c.address || '' }; }
function nlHtml(camp, x) {
  const TH = {
    zold: { bg: '#eef3ef', card: '#ffffff', hd: '#1b4d3e', hdt: '#ffffff', ac: '#2E7D32', ti: '#15384e', tx: '#334155', bt: '#2E7D32', btt: '#ffffff', mu: '#7a8791', ft: '#f4f7f5', fo: "'Segoe UI',Arial,Helvetica,sans-serif", hf: "'Segoe UI',Arial,Helvetica,sans-serif", hero: 'band', blk: 'bar', pill: true },
    akcio: { bg: '#e9f3ec', card: '#ffffff', hd: '#2E7D32', hdt: '#ffffff', ac: '#1f9d62', ti: '#15384e', tx: '#334155', bt: '#f5b400', btt: '#1c2b1f', mu: '#7a8791', ft: '#f4f7f5', fo: "'Segoe UI',Arial,Helvetica,sans-serif", hf: "'Segoe UI',Arial,Helvetica,sans-serif", hero: 'grad', blk: 'card', pill: true },
    elegans: { bg: '#f6f4ef', card: '#ffffff', hd: '#ffffff', hdt: '#1b4d3e', ac: '#b8893a', ti: '#1b4d3e', tx: '#3b4650', bt: '#ffffff', btt: '#1b4d3e', mu: '#8a8f94', ft: '#ffffff', fo: "Georgia,'Times New Roman',serif", hf: "Georgia,'Times New Roman',serif", hero: 'center', blk: 'line', pill: false },
    sotet: { bg: '#0b1f19', card: '#12332a', hd: '#0f2a22', hdt: '#ffffff', ac: '#d4af37', ti: '#ffffff', tx: '#d5e2db', bt: '#d4af37', btt: '#10261f', mu: '#8fa89c', ft: '#0f2a22', fo: "'Segoe UI',Arial,Helvetica,sans-serif", hf: "Georgia,'Times New Roman',serif", hero: 'dark', blk: 'num', pill: true }
  };
  const t = TH[camp.tpl] || TH.zold, W = 600, logo = x.base + 'icon-192.png';
  const rad = t.pill ? '999px' : '2px', pad = 'padding:0 36px;';
  const btn = (l, u, solid) => (!l || !nlOkUrl(u)) ? '' : '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:' + (solid ? '8px 0 0' : '12px 0 0') + ';"><tr><td align="center" bgcolor="' + (solid ? t.bt : 'transparent') + '" style="border-radius:' + rad + ';' + (camp.tpl === 'elegans' ? 'border:1.5px solid ' + t.ti + ';' : '') + '"><a href="' + esc(u.trim()) + '" target="_blank" style="display:inline-block;padding:' + (solid ? '15px 34px' : '10px 22px') + ';font-family:' + t.fo + ';font-size:' + (solid ? '16' : '14') + 'px;font-weight:700;color:' + (solid ? t.btt : t.ac) + ';text-decoration:none;border-radius:' + rad + ';' + (solid ? '' : 'border:1.5px solid ' + t.ac + ';') + '">' + esc(l) + '</a></td></tr></table>';
  let rows = '';
  const head = camp.head || 'Hírlevelünk', sub = camp.subject || head;
  const brand = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:' + (t.hero === 'center' ? '28px 36px 6px' : '20px 36px') + ';' + (t.hero === 'center' || t.hero === 'dark' ? 'text-align:center;' : '') + '"><img src="' + esc(logo) + '" width="44" height="44" alt="" style="vertical-align:middle;border-radius:50%;border:0;"> <span style="vertical-align:middle;font-family:' + t.hf + ';font-size:17px;font-weight:700;letter-spacing:.02em;color:' + t.hdt + ';margin-left:8px;">Gondviselés Gyógyszertár</span></td></tr></table>';
  if (t.hero === 'band') rows += '<tr><td bgcolor="' + t.hd + '">' + brand + '</td></tr><tr><td bgcolor="#f3f8f4" style="padding:34px 36px 8px;"><div style="font-family:' + t.hf + ';font-size:30px;line-height:1.2;font-weight:800;color:' + t.ti + ';">' + nlX(head) + '</div></td></tr>';
  else if (t.hero === 'grad') rows += '<tr><td bgcolor="' + t.hd + '" style="background-image:linear-gradient(135deg,#2E7D32 0%,#1f9d62 100%);">' + brand + '<div style="padding:10px 36px 38px;font-family:' + t.hf + ';font-size:34px;line-height:1.15;font-weight:800;color:#ffffff;">' + nlX(head) + '</div></td></tr>';
  else if (t.hero === 'center') rows += '<tr><td bgcolor="' + t.hd + '" align="center" style="border-top:4px solid ' + t.ac + ';">' + brand + '</td></tr><tr><td align="center" style="padding:30px 36px 6px;"><div style="font-family:' + t.hf + ';font-size:32px;line-height:1.2;font-weight:400;color:' + t.ti + ';">' + nlX(head) + '</div><div style="width:56px;height:2px;background:' + t.ac + ';margin:16px auto 0;font-size:0;line-height:0;">&nbsp;</div></td></tr>';
  else rows += '<tr><td bgcolor="' + t.hd + '" style="border-bottom:3px solid ' + t.ac + ';">' + brand + '</td></tr><tr><td style="padding:34px 36px 6px;text-align:center;"><div style="font-family:' + t.hf + ';font-size:32px;line-height:1.2;font-weight:400;color:' + t.ac + ';">' + nlX(head) + '</div></td></tr>';
  if (camp.intro) rows += '<tr><td style="padding:16px 36px 8px;font-family:' + t.fo + ';font-size:16px;line-height:1.65;color:' + t.tx + ';' + (t.hero === 'center' || t.hero === 'dark' ? 'text-align:center;' : '') + '">' + nlX(camp.intro) + '</td></tr>';
  (camp.blocks || []).forEach((b, i) => {
    if (!(b.t || b.x || b.i)) return;
    const img = nlOkUrl(b.i) ? '<img src="' + esc(b.i.trim()) + '" width="' + (W - 72) + '" alt="" style="display:block;width:100%;height:auto;border:0;border-radius:' + (t.blk === 'card' ? '12px' : '4px') + ';margin:0 0 14px;">' : '';
    const ttl = b.t ? '<div style="font-family:' + t.hf + ';font-size:20px;line-height:1.3;font-weight:' + (camp.tpl === 'elegans' ? '400' : '800') + ';color:' + t.ti + ';' + (t.blk === 'line' ? 'text-align:center;' : '') + '">' + nlX(b.t) + '</div>' : '';
    const txt = b.x ? '<div style="font-family:' + t.fo + ';font-size:15px;line-height:1.65;color:' + t.tx + ';margin-top:6px;' + (t.blk === 'line' ? 'text-align:center;' : '') + '">' + nlX(b.x) + '</div>' : '';
    const bb = btn(b.b, b.u, false);
    const inner = img + ttl + txt + bb;
    if (t.blk === 'bar') rows += '<tr><td style="padding:14px 36px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="' + t.ac + '" width="4" style="font-size:0;line-height:0;">&nbsp;</td><td bgcolor="#f6faf7" style="padding:18px 20px;">' + inner + '</td></tr></table></td></tr>';
    else if (t.blk === 'card') rows += '<tr><td style="padding:12px 36px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #dbe8e0;border-radius:14px;"><tr><td style="padding:20px 22px;"><div style="font-family:' + t.hf + ';font-size:12px;font-weight:800;letter-spacing:.14em;color:' + t.ac + ';margin-bottom:6px;">' + String(i + 1).padStart(2, '0') + '</div>' + inner + '</td></tr></table></td></tr>';
    else if (t.blk === 'line') rows += '<tr><td style="padding:20px 36px 4px;"><div style="border-top:1px solid #e5dfd2;padding-top:22px;">' + inner + '</div></td></tr>';
    else rows += '<tr><td style="padding:14px 36px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td width="56" valign="top" style="font-family:' + t.hf + ';font-size:30px;color:' + t.ac + ';">' + String(i + 1).padStart(2, '0') + '</td><td style="padding-left:6px;">' + inner + '</td></tr></table></td></tr>';
  });
  const cta = btn(camp.cta && camp.cta.l, camp.cta && camp.cta.u, true);
  if (cta) rows += '<tr><td align="center" style="padding:22px 36px 12px;">' + cta + '</td></tr>';
  if (camp.sign) rows += '<tr><td style="padding:16px 36px 26px;font-family:' + t.fo + ';font-size:15px;line-height:1.6;color:' + t.tx + ';' + (t.hero === 'center' || t.hero === 'dark' ? 'text-align:center;' : '') + '">' + nlX(camp.sign) + '</td></tr>';
  const unsub = x.base + 'index.html?leiratkozas=1#hirlevel', priv = x.base + 'adatkezeles.html#hirlevel';
  rows += '<tr><td bgcolor="' + t.ft + '" style="padding:22px 36px;font-family:' + t.fo + ';font-size:12px;line-height:1.6;color:' + t.mu + ';text-align:center;border-top:1px solid ' + (camp.tpl === 'sotet' ? '#1d4a3d' : '#e3ebe5') + ';"><b>Gondviselés Gyógyszertár</b><br>' + esc(x.address) + (x.phone ? ' · ' + esc(x.phone) : '') + (x.from ? '<br>' + esc(x.from) : '') + '<br><br>Ezt a levelet azért kapja, mert feliratkozott a hírlevelünkre. A levél gazdasági reklámot is tartalmazhat.<br><a href="' + esc(unsub) + '" style="color:' + t.ac + ';">Leiratkozás</a> · <a href="' + esc(priv) + '" style="color:' + t.ac + ';">Adatkezelési tájékoztató</a><br>Leiratkozhat úgy is, hogy erre a levélre „Leiratkozás” tárggyal válaszol.</td></tr>';
  return '<!doctype html><html lang="hu"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(sub) + '</title></head><body style="margin:0;padding:0;background:' + t.bg + ';"><div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">' + esc(camp.pre || '') + '</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="' + t.bg + '"><tr><td align="center" style="padding:24px 10px;"><table role="presentation" width="' + W + '" cellpadding="0" cellspacing="0" border="0" bgcolor="' + t.card + '" style="width:100%;max-width:' + W + 'px;background:' + t.card + ';border-radius:' + (t.pill ? '18px' : '2px') + ';overflow:hidden;">' + rows + '</table></td></tr></table></body></html>';
}
function nlText(camp, x) {
  const L = [camp.head || ''];
  if (camp.intro) L.push('', camp.intro);
  (camp.blocks || []).forEach(b => { if (b.t || b.x) { L.push('', (b.t || '').toUpperCase(), b.x || ''); if (nlOkUrl(b.u)) L.push((b.b || 'Részletek') + ': ' + b.u); } });
  if (camp.cta && nlOkUrl(camp.cta.u)) L.push('', (camp.cta.l || 'Tovább') + ': ' + camp.cta.u);
  if (camp.sign) L.push('', camp.sign);
  L.push('', '--', 'Gondviselés Gyógyszertár · ' + x.address + (x.phone ? ' · ' + x.phone : ''), 'Leiratkozás: ' + x.base + 'index.html?leiratkozas=1#hirlevel (vagy válaszoljon „Leiratkozás” tárggyal)');
  return L.join('\n');
}
async function copyRich(html, text) {
  try { await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]); return true; }
  catch (e) { try { const d = document.createElement('div'); d.contentEditable = 'true'; d.style.cssText = 'position:fixed;left:-9999px;top:0;background:#fff'; d.innerHTML = html.replace(/^[\s\S]*?<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, ''); document.body.appendChild(d); const r = document.createRange(); r.selectNodeContents(d); const s = getSelection(); s.removeAllRanges(); s.addRange(r); const ok = document.execCommand('copy'); s.removeAllRanges(); d.remove(); return ok; } catch (e2) { return false; } }
}
function readNl() {
  if (!$('#nl-subject')) return;
  const h = S.hirlevel, c = h.camp;
  if ($('#nl-en')) { h.enabled = $('#nl-en').checked; h.from = $('#nl-from').value.trim(); h.title = $('#nl-title').value.trim() || h.title; h.text = $('#nl-text').value.trim() || h.text; const nc = $('#nl-consent').value.trim() || h.consent; if (nc !== h.consent) { h.consent = nc; h.ver = (parseInt(h.ver, 10) || 1) + 1; } }
  c.tpl = $('#nl-tpl').value; c.subject = $('#nl-subject').value.trim(); c.pre = $('#nl-pre').value.trim(); c.head = $('#nl-head').value.trim(); c.intro = $('#nl-intro').value.trim(); c.sign = $('#nl-sign').value.trim();
  c.cta = { l: $('#nl-ctal').value.trim(), u: $('#nl-ctau').value.trim() };
  c.blocks = [0, 1, 2].map(i => ({ t: $('#nl-bt' + i).value.trim(), x: $('#nl-bx' + i).value.trim(), i: $('#nl-bi' + i).value.trim(), b: $('#nl-bb' + i).value.trim(), u: $('#nl-bu' + i).value.trim() }));
}
function nlPreview() { readNl(); const f = $('#nl-prev'); if (f) f.srcdoc = nlHtml(S.hirlevel.camp, nlCtx()); }
let nlTimer = null; document.addEventListener('input', e => { if (e.target.closest && e.target.closest('#nl-builder')) { clearTimeout(nlTimer); nlTimer = setTimeout(nlPreview, 350); } });
async function nlLoadSubs() {
  const snap = await getDocs(collection(db, 'subscribers')); NLSUBS = [];
  snap.forEach(d => { const x = d.data(); NLSUBS.push({ id: d.id, email: x.email || '', ts: x.ts && x.ts.toDate ? x.ts.toDate() : null }); });
  NLSUBS.sort((a, b) => (b.ts || 0) - (a.ts || 0));
}
function nlSubsHtml() {
  if (!NLSUBS.length) return '<p class="muted">Még nincs betöltött / nincs feliratkozó. A „Feliratkozók betöltése” gombbal kérd le a listát.</p>';
  return '<p><b>' + NLSUBS.length + '</b> feliratkozó</p><div style="max-height:260px;overflow:auto">' + NLSUBS.map(s => '<div class="item"><div class="t"><b>' + esc(s.email) + '</b><small>' + (s.ts ? s.ts.toLocaleString('hu-HU') : '') + '</small></div><button class="danger" data-act="nl-del" data-id="' + esc(s.id) + '">Törlés</button></div>').join('') + '</div>';
}
V.hirlevel = async () => {
  const h = S.hirlevel, c = h.camp, x = nlCtx();
  $('#main').innerHTML = `<h2>Hírlevél</h2>${chgBanner('hirlevel')}
  <div class="card"><h3 style="margin-top:0">Feliratkozási panel és beállítások</h3>
  <label class="inl"><input type="checkbox" id="nl-en" ${h.enabled ? 'checked' : ''}> <b>A hírlevél-feliratkozási panel be van kapcsolva</b> (a főoldalon jelenik meg a Kapcsolat panel előtt; az adatkezelési tájékoztató automatikusan kiegészül a hírlevél-fejezettel)</label>
  <label>Feladó e-mail-cím (üresen: a Kapcsolat szekcióban megadott cím: <b>${esc((S.contact.contact || {}).email || '–')}</b>)</label><input id="nl-from" value="${esc(h.from)}" placeholder="${esc((S.contact.contact || {}).email || '')}">
  <label>Panel címe</label><input id="nl-title" value="${esc(h.title)}"><label>Panel szövege</label><textarea id="nl-text" style="min-height:60px">${esc(h.text)}</textarea>
  <label>Hozzájárulási nyilatkozat (módosításkor új verzió jön létre)</label><textarea id="nl-consent" style="min-height:80px">${esc(h.consent)}</textarea>
  <p class="muted">A feliratkozók a Firestore „subscribers” gyűjteményébe kerülnek (csak létrehozás és a saját cím törlése engedélyezett a látogatónak). <b>Ehhez a Beállítások fülön másold be az új Firestore-szabályt</b> (a „Szabályok másolása” gombbal), és tedd közzé a Firebase konzolban.</p></div>
  <div class="card"><h3 style="margin-top:0">Feliratkozók</h3><div class="row"><button data-act="nl-load">Feliratkozók betöltése</button><button data-act="nl-copyemails">Címek másolása (vesszővel)</button><button data-act="nl-csv">CSV letöltése</button></div><div id="nl-subs">${nlSubsHtml()}</div></div>
  <div class="card" id="nl-builder"><h3 style="margin-top:0">Hírlevél szerkesztő és sablonok</h3>
  <label>Sablon</label><select id="nl-tpl">${Object.entries(NL_TPL).map(([k, v]) => `<option value="${k}" ${k === c.tpl ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
  <label>Tárgy</label><input id="nl-subject" value="${esc(c.subject)}"><label>Előnézeti szöveg (a tárgy mellett látszik)</label><input id="nl-pre" value="${esc(c.pre)}">
  <label>Főcím</label><input id="nl-head" value="${esc(c.head)}"><label>Bevezető</label><textarea id="nl-intro" style="min-height:80px">${esc(c.intro)}</textarea>
  ${[0, 1, 2].map(i => `<div class="card" style="background:#f7f9fb"><b>${i + 1}. tartalmi blokk (üresen hagyható)</b><label>Cím</label><input id="nl-bt${i}" value="${esc(c.blocks[i].t)}"><label>Szöveg</label><textarea id="nl-bx${i}" style="min-height:70px">${esc(c.blocks[i].x)}</textarea><label>Kép webcíme (https://…, nem kötelező)</label><input id="nl-bi${i}" value="${esc(c.blocks[i].i)}"><label>Gomb felirata / címe (nem kötelező)</label><div class="row"><input id="nl-bb${i}" value="${esc(c.blocks[i].b)}" placeholder="Részletek"><input id="nl-bu${i}" value="${esc(c.blocks[i].u)}" placeholder="https://"></div></div>`).join('')}
  <label>Fő gomb felirata és címe</label><div class="row"><input id="nl-ctal" value="${esc(c.cta.l)}" placeholder="Megnézem az akciókat"><input id="nl-ctau" value="${esc(c.cta.u)}" placeholder="https://"></div>
  <label>Aláírás</label><textarea id="nl-sign" style="min-height:60px">${esc(c.sign)}</textarea>
  <div class="row"><button data-act="nl-save" class="primary">Mentés (vázlat)</button></div>
  <h3>Előnézet</h3><iframe id="nl-prev" title="Hírlevél előnézet" style="width:100%;height:640px;border:1px solid #d6e2d9;border-radius:12px;background:#fff" sandbox></iframe>
  <h3>Küldés / kimásolás</h3>
  <div class="row"><button class="primary" data-act="nl-gmail">Megnyitás Gmailben (címzettek: rejtett másolat)</button><button data-act="nl-copyrich">Formázott levél másolása</button><button data-act="nl-html">HTML-kód másolása</button><button data-act="nl-dlhtml">HTML letöltése</button><button data-act="nl-txt">Szöveges változat másolása</button></div>
  <p class="muted"><b>Így küldd:</b> 1) a „Megnyitás Gmailben” gomb a formázott levelet a vágólapra teszi, és megnyit egy új Gmail-levelet kitöltött tárggyal és a feliratkozók rejtett másolatban (BCC); 2) a levél törzsébe illeszd be (Ctrl+V / ⌘V); 3) ellenőrizd, és küldd el. A feladó a Gmail-fiókod: ha a hírlevél címe más (<b>${esc(x.from || '–')}</b>), állítsd be a Gmailben a „Küldés másként” címet. Ingyenes Gmail-fiókból naponta legfeljebb kb. 500 címzettnek lehet küldeni. Ha a megnyitás nem működne, használd a „Formázott levél másolása” gombot, vagy a HTML-kódot / letöltést.</p></div>`;
  nlPreview();
};

/* --- AI asszisztens (Cloudflare Worker + Gemini) beállításai --- */
const okWorkerUrl = u => /^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9_.\-\/%?=&]*)?$/.test(String(u || '').trim());
function readAi() {
  if (!$('#ai-url')) return;
  S.ai = normAi({ enabled: $('#ai-en').checked, url: $('#ai-url').value, welcome: $('#ai-welcome').value, extra: $('#ai-extra').value, qa: $('#ai-qa').value });
}
V.ai = async () => {
  const a = S.ai;
  $('#main').innerHTML = `<h2>AI asszisztens</h2>${chgBanner('ai')}
  <div class="card"><label class="inl"><input type="checkbox" id="ai-en" ${a.enabled ? 'checked' : ''}> <b>Az AI asszisztens bekapcsolva</b> (a lebegő telefongomb váltakozik a chat-ikonnal, a telefonpanelben megjelenik a „Kérdezze AI asszisztensünket” gomb, és az adatkezelési tájékoztató automatikusan kiegészül az AI-fejezettel)</label>
  <label>Cloudflare Worker címe (https://….workers.dev) – ezt itt, az adminban kell megadni vagy módosítani; a főoldalon nincs beállítófelület</label>
  <input id="ai-url" value="${esc(a.url)}" placeholder="https://gyogyszertar-ai.valami.workers.dev">
  <p class="muted">Üresen hagyva az asszisztens <b>offline módban</b> működik: a weboldal tartalmából válaszol, külső szolgáltatónak semmit nem küld. A Gemini API-kulcsot <b>nem itt</b>, hanem a Cloudflare Worker „Secret” változójában kell tárolni (<code>GEMINI_API_KEY</code>) – így a weboldalon és a böngészőben soha nem látható. Részletek: dokumentáció / AI_BEALLITAS.md.</p>
  <p class="muted">Az admin címe (ezt kell az <code>ALLOWED_ORIGINS</code> változóba is beírni): <code>${esc(location.origin)}</code></p><div class="row"><button data-act="ai-test">Kapcsolat tesztelése</button></div><p id="ai-test-out" class="muted"></p>
  <label>Üdvözlő szöveg (nem kötelező)</label><textarea id="ai-welcome" style="min-height:60px">${esc(a.welcome)}</textarea>
  <label>Kiegészítő utasítás az AI-nak (nem kötelező; pl. hangnem, aktuális különleges tudnivaló)</label><textarea id="ai-extra" style="min-height:90px">${esc(a.extra)}</textarea>
  <label>Saját kérdés–válasz lista (nem kötelező; soronként: <code>kérdés | kulcsszavak, vesszővel | válasz</code>) – ezeket az asszisztens elsőbbséggel használja</label><textarea id="ai-qa" style="min-height:160px" placeholder="Hol parkolhatok? | parkolás, autó, parkoló | A gyógyszertár előtt ingyenes parkoló áll rendelkezésre.">${esc(a.qa)}</textarea>
  <div class="row"><button class="primary" data-act="ai-save">Mentés (vázlat)</button></div></div>
  <div class="card"><h3 style="margin-top:0">Fontos tudnivalók</h3><ul><li>A tudásbázist az asszisztens futás közben építi a weboldal <b>nyilvános fájljaiból</b> (közzétett tartalom, az oldalak szövege, a fenti kérdés–válasz lista). A tünetkereső és a játékok tartalmából nem válaszol.</li><li>Egészségügyi kérdésre, személyes adatot tartalmazó üzenetre a böngésző szűrője nem küldi el az üzenetet, hanem figyelmeztet.</li><li>Az első használat előtt a látogató elfogadja az AI-tájékoztatót (hozzájárulás). A bekapcsolással az adatkezelési tájékoztató automatikusan kiegészül az AI asszisztens fejezetével (cél, adatok, jogalap, címzettek: Cloudflare, Google; harmadik országba továbbítás; megőrzés; jogok).</li><li>Az <b>ingyenes</b> Google Gemini-szint használatakor a Google a beküldött tartalmat a mesterséges intelligencia modelljeinek fejlesztésére felhasználhatja – ezt a chat hozzájárulási szövege és az adatkezelési tájékoztató AI-fejezete kifejezetten tartalmazza.</li><li>Az AI-chat megnyitásai a statisztikában <code>ai_chat_open</code> eseményként jelennek meg (csak elfogadott statisztikai süti esetén; a Google Sheet Apps Script-be is vedd fel az eseményt: lásd Code.gs).</li></ul></div>`;
};
/* --- Menü és főoldal: fejléc fülei (minden oldalra érvényes) + főoldali panelek sorrendje --- */
const PANEL_NAMES = { szolgaltatasok: 'Szolgáltatások', nyitvatartas: 'Nyitvatartás', 'terkep-szekcio': 'Térkép', kapcsolat: 'Kapcsolat', 'gy-ad-szekcio': 'Hirdetési panel (sötétebb kártya; alapból rejtve)', hirlevel: 'Hírlevél-feliratkozás (csak bekapcsolt állapotban látszik)' };
const NAV_HINT = { akciok: '#akciok-szekcio', szolgaltatasok: '#szolgaltatasok', hirek: '(a hírek ablakot nyitja)', jatekok: '#jatekok', webgyogyszeresz: 'web-gyogyszeresz.html', nyitvatartas: '#nyitvatartas', terkep: '#terkep-szekcio', kapcsolat: '#kapcsolat' };
const saveMenu = () => saveDoc('menu', S.menu);
function readMenu() {
  document.querySelectorAll('[data-mn]').forEach(el => { const n = S.menu.nav[+el.dataset.mn]; if (!n) return; const f = el.dataset.f; if (f === 'x') { if (el.checked) n.x = true; else delete n.x; } else n[f] = el.value.trim(); });
  document.querySelectorAll('[data-mp]').forEach(el => { const h = S.menu.fooldal.hidden, id = el.dataset.mp, i = h.indexOf(id); if (el.checked && i < 0) h.push(id); if (!el.checked && i >= 0) h.splice(i, 1); });
}
V.menu = async () => {
  const nav = S.menu.nav.map((n, i) => `<div class="item" style="flex-wrap:wrap"><b style="min-width:2em">${i + 1}.</b><input data-mn="${i}" data-f="l" value="${esc(n.l || '')}" placeholder="Felirat" style="max-width:190px"><input data-mn="${i}" data-f="h" value="${esc(n.h || '')}" placeholder="${n.c ? 'Hivatkozás (kötelező), pl. receptek.html' : 'alapértelmezett: ' + esc(NAV_HINT[n.k] || '')}" style="flex:1;min-width:200px"><label class="inl"><input type="checkbox" data-mn="${i}" data-f="x" ${n.x ? 'checked' : ''}> rejtve</label><button data-act="mn-up" data-i="${i}" ${i ? '' : 'disabled'}>↑</button><button data-act="mn-down" data-i="${i}" ${i < S.menu.nav.length - 1 ? '' : 'disabled'}>↓</button>${n.c ? `<button class="danger" data-act="mn-del" data-i="${i}">Törlés</button>` : ''}</div>`).join('');
  const pan = S.menu.fooldal.order.map((id, i) => `<div class="item"><b style="min-width:2em">${i + 1}.</b><div class="t"><b>${esc(PANEL_NAMES[id] || id)}</b></div><label class="inl"><input type="checkbox" data-mp="${esc(id)}" ${S.menu.fooldal.hidden.includes(id) ? 'checked' : ''}> rejtve</label><button data-act="mp-up" data-i="${i}" ${i ? '' : 'disabled'}>↑</button><button data-act="mp-down" data-i="${i}" ${i < S.menu.fooldal.order.length - 1 ? '' : 'disabled'}>↓</button></div>`).join('');
  $('#main').innerHTML = `<h2>Menü és főoldal</h2>${chgBanner('menu')}<div class="card"><h3 style="margin-top:0">Fejléc fülei (minden oldalon ugyanígy)</h3><p class="muted">A felirat és a hivatkozás átírható (üresen: az alapértelmezett hivatkozás marad), a fül elrejthető, a sorrend a nyilakkal módosítható, új fül is felvehető. A módosítás a Közzététel után jelenik meg minden oldalon.</p>${nav}<div class="row"><button class="primary" data-act="mn-save">Mentés (vázlat)</button><button data-act="mn-add">+ Új fül</button><button data-act="mn-reset">Alapértelmezett fülek visszaállítása</button></div></div>
  <div class="card"><h3 style="margin-top:0">Főoldali panelek sorrendje</h3><p class="muted">Az „Aktuális akcióink” panel az ajtós nyitókép miatt mindig elöl marad. A többi panel sorrendje változtatható, elrejthető. A hirdetési panel (azonos a Hirdetések fül képeivel) alapból rejtett; bekapcsolva sötétebb hátterű kártyaként jelenik meg.</p>${pan}<div class="row"><button class="primary" data-act="mn-save">Mentés (vázlat)</button><button data-act="mp-reset">Alapértelmezett sorrend visszaállítása</button></div></div>`;
};
/* --- dokumentumtár --- */
const DOK_KIND = { eeszt: 'EgészségAblak kártya (szöveg, gombok, linkek)', builtin: 'beépített kártya', mit: 'ellenőrző lista', file: 'letölthető fájl' };
V.dokumentumtar = () => {
  $('#main').innerHTML = `<h2>Dokumentumtár</h2>${chgBanner('dokumentumtar')}<div class="card"><p class="muted">A dokumentumtár kártyái: a nyomtatható naplók, az egészségügyi kártya, a „Mit hozzak magammal” lista és saját, letölthető fájlok. Egy beépített kártyához feltölthetsz saját fájlt is (ekkor a nyomtatás gomb helyett letöltés jelenik meg). A törölt beépített kártya eltűnik az oldalról, az „Alapértelmezett kártyák visszahozása” gombbal visszatehető.</p><div class="row"><button class="primary" data-act="new-dok">+ Új dokumentum (letölthető fájl)</button><button data-act="dok-restore">Alapértelmezett kártyák visszahozása</button></div></div><div id="list">${S.dokumentumtar.map((d, i) => `<div class="item ${DF.items[d.id] ? 'changed' : ''}"><b style="min-width:2em">${i + 1}.</b><div class="t"><b>${esc(d.title)}</b>${chg(d.id)}<small>${DOK_KIND[d.kind] || ''}${d.file ? ' · fájl: ' + esc(d.fname || d.file) + (d.pend ? ' (új, még nincs feltöltve)' : '') : ''}</small></div><button data-act="dok-up" data-i="${i}" ${i ? '' : 'disabled'}>↑</button><button data-act="dok-down" data-i="${i}" ${i < S.dokumentumtar.length - 1 ? '' : 'disabled'}>↓</button><button data-act="edit-dok" data-id="${d.id}">Szerkesztés</button><button class="danger" data-act="del-dok" data-id="${d.id}">Törlés</button></div>`).join('')}</div>${DF.del.dokumentumtar && DF.del.dokumentumtar.length ? '<div class="chgbar"><b>Törölve, a közzétételig még látszik az élő oldalon:</b> ' + DF.del.dokumentumtar.map(esc).join(', ') + '</div>' : ''}`;
};
function dokForm(id) {
  const d = S.dokumentumtar.find(x => x.id === id) || { id: 'dk-' + uid(), kind: 'file', title: '', desc: '', file: '', fname: '', label: 'Letöltés', isNew: true };
  $('#main').innerHTML = `<h2>${d.isNew ? 'Új dokumentum' : 'Dokumentum szerkesztése'}</h2><div class="card"><label>Cím</label><input id="d-title" value="${esc(d.title)}">` + (d.kind === 'eeszt'
    ? `<label>Bevezető szöveg</label><textarea id="d-e-intro" style="min-height:140px">${esc(d.intro || '')}</textarea><label>App Store gomb felirata</label><input id="d-e-al" value="${esc(d.appLabel || '')}"><label>App Store link</label><input id="d-e-au" value="${esc(d.appUrl || '')}"><label>Google Play gomb felirata</label><input id="d-e-pl" value="${esc(d.playLabel || '')}"><label>Google Play link</label><input id="d-e-pu" value="${esc(d.playUrl || '')}"><label>Weboldal-link szövege („Számítógépről … az ___ keresztül is”)</label><input id="d-e-wl" value="${esc(d.webLabel || '')}"><label>Weboldal-link címe</label><input id="d-e-wu" value="${esc(d.webUrl || '')}"><label>Tájékoztató doboz szövege</label><textarea id="d-e-note" style="min-height:110px">${esc(d.note || '')}</textarea>`
    : d.kind === 'mit'
    ? `<label>Bevezető mondat</label><input id="d-intro" value="${esc(d.intro || '')}"><label>Lista elemei (soronként egy, legfeljebb 20)</label><textarea id="d-items" style="min-height:200px">${esc((d.items || []).join('\n'))}</textarea>`
    : `<label>Leírás</label><textarea id="d-desc">${esc(d.desc || '')}</textarea><label>${d.kind === 'file' ? 'Fájl (PDF, kép, dokumentum; legfeljebb 8 MB)' : 'Saját fájl feltöltése (nem kötelező; ha megadod, a nyomtatás helyett letöltés jelenik meg)'}</label><input type="file" id="d-file">${d.file ? `<p class="muted">Jelenlegi fájl: ${esc(d.fname || d.file)} ${d.kind !== 'file' ? '<label class="inl"><input type="checkbox" id="d-rm"> Eltávolítás (vissza a beépített működésre)</label>' : ''}</p>` : ''}<label>Letöltés gomb felirata</label><input id="d-label" value="${esc(d.label || 'Letöltés')}">`)
    + `<div class="row"><button class="primary" data-act="save-dok" data-id="${d.id}" data-new="${d.isNew ? 1 : ''}">Mentés (vázlat)</button><button data-act="back">Mégse</button></div></div>`;
}
const readDataUrl = f => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('A fájl nem olvasható.')); r.readAsDataURL(f); });
async function saveDok(id, isNew) {
  const old = S.dokumentumtar.find(x => x.id === id) || { id, kind: 'file', file: '', fname: '' }, d = { ...old, title: $('#d-title').value.trim() };
  if (!d.title) return toast('A cím kötelező.', true);
  try {
    if (d.kind === 'eeszt') {
      d.intro = $('#d-e-intro').value.trim(); d.appLabel = $('#d-e-al').value.trim(); d.appUrl = $('#d-e-au').value.trim(); d.playLabel = $('#d-e-pl').value.trim(); d.playUrl = $('#d-e-pu').value.trim(); d.webLabel = $('#d-e-wl').value.trim(); d.webUrl = $('#d-e-wu').value.trim(); d.note = $('#d-e-note').value.trim();
      for (const u of [d.appUrl, d.playUrl, d.webUrl]) if (u && !/^https:\/\//i.test(u)) return toast('A linkek https://-sel kezdődjenek.', true);
    } else if (d.kind === 'mit') { d.intro = $('#d-intro').value.trim(); d.items = $('#d-items').value.split('\n').map(x => x.trim()).filter(Boolean).slice(0, 20); delete d.desc; }
    else { d.desc = $('#d-desc').value.trim(); d.label = $('#d-label').value.trim() || 'Letöltés';
      if ($('#d-rm') && $('#d-rm').checked) { await idb.del('doc:' + id); d.file = ''; d.fname = ''; d.pend = false; }
      const f = $('#d-file').files[0];
      if (f) { if (f.size > 8 * 1024 * 1024) return toast('A fájl legfeljebb 8 MB lehet.', true);
        await idb.set('doc:' + id, await readDataUrl(f)); d.file = freePath('dokumentumok/', nameBase(f.name), nameExt(f.name), [old.file]); d.fname = f.name.slice(0, 80); d.pend = true; }
      if (d.kind === 'file' && !d.file) return toast('Fájl feltöltése kötelező.', true); }
    if (isNew) S.dokumentumtar.push(d); else S.dokumentumtar[S.dokumentumtar.findIndex(x => x.id === id)] = d;
    await saveDoc('dokumentumtar', { list: S.dokumentumtar, v: 2 }); toast('Mentve (vázlat).'); go('dokumentumtar');
  } catch (e) { fail(e); }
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
  const old = S.szinezok.find(x => x.id === id) || {}, nb = f ? freeColBase(nameBase(f.name), [old.full, old.thumb]) : '', c = { id, title, full: f ? 'szinezok/' + nb + '.jpg' : (old.full || 'szinezok/' + id + '.jpg'), thumb: f ? 'szinezok/' + nb + '-t.jpg' : (old.thumb || 'szinezok/' + id + '-t.jpg'), pend: !!old.pend };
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
const SLOT_FILES = { def: [['192', 'ikon/def-192.png'], ['512', 'ikon/def-512.png'], ['512m', 'ikon/def-512-maskable.png'], ['180', 'ikon/def-180.png']], android: [['192', 'ikon/android-192.png'], ['512', 'ikon/android-512.png'], ['512m', 'ikon/android-512-maskable.png']], ios: [['180', 'ikon/ios-180.png']] };
const SLOT_NAMES = { def: 'Alapértelmezett (ahol nincs külön ikon)', android: 'Android (és böngésző / asztali)', ios: 'iOS (iPhone, iPad)' };
V.pwa = async () => {
  const p = S.pwa, cur = async s => p[s] ? (p.pend[s] ? (await idb.get('pwa:' + s + ':' + (s === 'ios' ? '180' : '192'))) || '' : siteBase() + SLOT_FILES[s][0][1]) : siteBase() + 'icon-192.png';
  const rows = await Promise.all(['def', 'android', 'ios'].map(async s => `<div class="item"><img src="${esc(await cur(s))}" alt="" style="width:64px;height:64px;border-radius:14px;background:#e5eae6"><div class="t"><b>${SLOT_NAMES[s]}</b><small>${p[s] ? 'egyedi ikon' + (p.pend[s] ? ' (még nincs közzétéve)' : '') : (s !== 'def' && p.def ? 'az alapértelmezett ikon' : 'az eredeti ikon')}</small></div><button class="danger" data-act="pwa-reset" data-slot="${s}" ${p[s] ? '' : 'disabled'}>Vissza az eredetire</button></div>`));
  $('#main').innerHTML = `<h2>Alkalmazás-ikon (PWA)</h2>${chgBanner('pwa')}<div class="card"><p>A telepített alkalmazás és a böngészőfül ikonja. <b>Rendszerenként külön</b> állítható: a nem kiválasztott rendszeren az alapértelmezett ikon marad (ha az alapértelmezettet nem módosítod, az eredeti).</p>${rows.join('')}
  <label>Melyik rendszerhez töltesz fel ikont?</label><select id="pwa-target"><option value="android">Android</option><option value="ios">iOS</option><option value="both">Mindkettő (Android + iOS)</option><option value="def">Alapértelmezett (minden rendszer, ahol nincs külön ikon)</option></select>
  <label>Új ikon (négyzetes kép, legalább 512 × 512 px, PNG vagy JPG)</label><input type="file" id="pwa-file" accept="image/*">
  <label>Háttérszín (átlátszó képnél és a „maszkolható” változat szegélyéhez)</label><input type="color" id="pwa-bg" value="${esc(p.bg || '#ffffff')}" style="width:80px;padding:2px">
  <p class="muted">A rendszer elkészíti a szükséges méreteket (Android: 192, 512, maszkolható 512; iOS: 180). A már telepített alkalmazásokon a változás lassan érvényesül (Androidon akár napok, iPhone-on újratelepítés kell).</p></div>`;
};
const pngSquare = (img, size, inner, bg) => { const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d'); g.fillStyle = bg; g.fillRect(0, 0, size, size);
  const box = size * inner, side = Math.min(img.width, img.height); g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, (size - box) / 2, (size - box) / 2, box, box); return c.toDataURL('image/png'); };
document.addEventListener('change', async e => {
  if (e.target.id !== 'pwa-file') return; const f = e.target.files[0]; if (!f) return;
  try { const img = await loadImg(f); if (Math.min(img.width, img.height) < 512) return toast('Legalább 512 × 512 pixeles kép kell.', true);
    const bg = $('#pwa-bg').value || '#ffffff', tg = $('#pwa-target').value, slots = tg === 'both' ? ['android', 'ios'] : [tg];
    const gen = { '192': () => pngSquare(img, 192, 1, bg), '512': () => pngSquare(img, 512, 1, bg), '512m': () => pngSquare(img, 512, .8, bg), '180': () => pngSquare(img, 180, 1, bg) };
    for (const s of slots) for (const [k] of SLOT_FILES[s]) await idb.set('pwa:' + s + ':' + k, gen[k]());
    slots.forEach(s => { S.pwa[s] = true; S.pwa.pend[s] = true; }); S.pwa.bg = bg;
    await saveDoc('pwa', S.pwa); toast('Ikon elkészítve (vázlat). A Közzététellel kerül az oldalra.'); go('pwa');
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
  const raw = {}; let n = 0; const seen = new Set();   // ugyanaz az eszköz ugyanabban az időpontban (10 mp-es ablak, ugyanaz az oldal/esemény) csak egyszer számít: a Google Sheet és a Firebase kettős küldése nem duplázza a látogatást
  ev.forEach(d => { const x = d.data(), t = x.t.toDate(), day = ymd(t); const key = [x.oldal, x.esemeny, x.eszkoz, x.rendszer, x.megjelenites, x.nyelv, Math.floor(t.getTime() / 10000)].join('|'); if (seen.has(key)) return; seen.add(key); (raw[day] = raw[day] || emptyRoll(day)); addEv(raw[day], x, t.getHours()); n++; });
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
const HTABS = { kapcsolat: 'contact', impresszum: 'impresszum', adatkezeles: 'adatkezeles', receptek: 'receptek', blog: 'blog', hirek: 'hirek', hirdetesek: 'hirdetesek', szovegek: 'szovegek', velemenyek: 'velemenyek', szinezok: 'szinezok', rendkivuli: 'rendkivuli', kartyak: 'kartyak', dokumentumtar: 'dokumentumtar', menu: 'menu', ai: 'ai', hirlevel: 'hirlevel' };
const histBox = s => `<div class="card"><h3 style="margin-top:0">Előzmények</h3><p class="muted">Minden mentett állapot megmarad. Bármelyik megnézhető, és vázlatként visszaállítható (a weboldalon csak közzététel után látszik).</p><div class="row" style="margin-top:0"><button data-act="hist" data-s="${s}">Előzmények betöltése</button></div><div id="hist"></div><div id="hview"></div></div>`;
function briefOf(s, o) {
  if (s === 'contact') return (o.contact && o.contact.phone || '') + ' · ' + (o.contact && o.contact.email || '');
  if (s === 'impresszum' || s === 'adatkezeles') return (o.html || '').length + ' karakter · ' + (o.date || '');
  if (s === 'kartyak') return (o.jatekok || []).length + ' játék-kártya, ' + (o.web || []).length + ' web-kártya';
  const l = o.list || []; return l.length + ' elem' + (l.length ? ': ' + l.slice(0, 3).map(x => x.name || x.title || x.file || x.href || '?').join(', ') + (l.length > 3 ? '…' : '') : '');
}
function describeOf(s, o) {
  if (s === 'contact') { const c = o.contact || {}; return `<p>Tel.: ${esc(c.phone)} · E-mail: ${esc(c.email)}<br>Cím: ${esc(c.address)}<br>Facebook: ${esc(c.facebook)}<br>Instagram: ${esc(c.instagram)}</p><p>${(o.hours || []).slice().sort((a, b) => ((a.d + 6) % 7) - ((b.d + 6) % 7)).map(h => DAYS[h.d] + ': ' + (h.s.length ? h.s.join(', ') : 'zárva')).join('<br>')}</p>`; }
  if (s === 'impresszum' || s === 'adatkezeles') return `<p class="muted">Dátum: ${esc(o.date)}</p><div style="max-height:320px;overflow:auto;border:1px solid #dde5df;border-radius:10px;padding:10px">${sanitize(o.html || '')}</div>`;
  if (s === 'kartyak') return '<ol>' + [...(o.jatekok || []), ...(o.web || [])].map(x => `<li><b>${esc(x.title)}</b></li>`).join('') + '</ol>';
  return '<ol>' + (o.list || []).map(x => `<li><b>${esc(x.name || x.title || x.file || '(kép)')}</b> <span class="muted">${esc(x.cat || x.date || x.href || '')}</span></li>`).join('') + '</ol>';
}
async function showHist(s) {
  const box = $('#hist'); box.innerHTML = '<p class="muted">Betöltés…</p>';
  try { const items = await histList(s, 30);
    HIST = items.map(h => { let obj = {}; try { obj = JSON.parse(h.json); } catch (e) {} return { ...h, obj }; });
    box.innerHTML = HIST.length ? HIST.map((h, i) => `<div class="item"><div class="t"><b>${fmtMs(h.ms)}</b>${i === 0 ? ' <span class="chg" style="background:#2e7d32;color:#fff">legutóbbi</span>' : ''}<small>${esc(h.by)} ${esc(h.note)} · ${esc(briefOf(s, h.obj))}</small></div><button data-act="h-view" data-s="${s}" data-id="${h.id}">Megnézem</button><button data-act="h-restore" data-s="${s}" data-id="${h.id}">Visszaállítás</button></div>`).join('') : '<p class="muted">Még nincs mentett előzmény.</p>';
  } catch (e) { box.innerHTML = '<div class="warn">Az előzmények nem olvashatók. Hibakód: ' + esc((e.code || '') + ' – ' + (e.message || '')).slice(0, 400) + '</div>'; }
}
async function applySection(k, o) {
  if (k === 'contact') S.contact = o; else if (k === 'impresszum' || k === 'adatkezeles') S[k] = o;
  else if (k === 'receptek') { S.receptek = o.list || []; S.receptek.forEach(r => r.id = r.id || uid()); }
  else if (k === 'blog') { S.blog = o.list || []; for (const b of S.blog) { b.id = b.id || uid(); if (b.pending && !(await idb.get('blog:' + b.id))) { b.pending = false; b.image = ''; } } }
  else if (k === 'hirek') { S.hirek = o.list || []; for (const h of S.hirek) { h.id = h.id || uid(); const keep = []; for (const im of h.images || []) { if (im.pend && !(await idb.get('img:' + im.ref))) continue; keep.push(im); } h.images = keep; } }
  else if (k === 'szinezok') { S.szinezok = []; for (const c of o.list || []) { if (c.pend && !(await idb.get('col:' + c.id + ':f'))) continue; S.szinezok.push(c); } }
  else if (k === 'hirlevel') S.hirlevel = normHirlevel(o);
  else if (k === 'ai') S.ai = normAi(o);
  else if (k === 'menu') S.menu = normMenu(o);
  else if (k === 'kartyak') { S.kartyak = normKartyak(o); for (const g of ['jatekok', 'web']) for (const c of S.kartyak[g]) { if (c.iconPend && !(await idb.get('kicon:' + c.id))) { delete c.icon; delete c.iconPend; } if (c.filePend && !(await idb.get('kfile:' + c.id))) { delete c.file; delete c.fname; delete c.filePend; c.href = ''; } } }
  else if (k === 'dokumentumtar') { S.dokumentumtar = []; for (const d of o.list || []) { if (d.pend && !(await idb.get('doc:' + d.id))) { d.pend = false; d.file = ''; } S.dokumentumtar.push(d); } S.dokumentumtar = docDefaults(S.dokumentumtar, o.v || 1); }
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
    Object.values(PUBSKIP).forEach(x => x.clear()); const warns = [], warn = m => warns.push(m);
    const br = settings.branch || 'main';
    const ref = await gh('/git/ref/heads/' + encodeURIComponent(br)), head = ref.object.sha;
    const commit = await gh('/git/commits/' + head), tree = await gh('/git/trees/' + commit.tree.sha + '?recursive=1');
    if (tree.truncated) throw new Error('A tárház fája túl nagy a közzétételhez.');
    const have = {}; tree.tree.forEach(t => { if (t.type === 'blob') have[t.path] = t.sha; });
    const entries = [], keep = new Set(), blob = async b64d => (await gh('/git/blobs', { method: 'POST', body: { content: b64d, encoding: 'base64' } })).sha;
    const add = (path, sha) => { keep.add(path); if (have[path] !== sha) entries.push({ path, mode: '100644', type: 'blob', sha }); };
    const adFinal = [], adName = new Map(); let adN = 0;
    for (let i = 0; i < S.hirdetesek.length; i++) { const a = S.hirdetesek[i]; let sha, ext = 'jpg';
      try {
        if (a.pending) { say('Hirdetés-kép feltöltése (' + (i + 1) + ')…'); const d = await idb.get('ad:' + a.id); if (!d) throw new Error('a kép elveszett – töltsd fel újra'); sha = await blob(b64(d)); }
        else { ext = (a.file.split('.').pop() || 'jpg').toLowerCase(); sha = have['hirdetesek/' + a.file]; if (!sha) throw new Error('a ' + a.file + ' nem található a tárházban'); }
      } catch (e) { warn((i + 1) + '. hirdetés: ' + e.message); continue; }
      const name = 'AD' + (++adN) + '.' + ext; add('hirdetesek/' + name, sha);
      adFinal.push({ src: 'hirdetesek/' + name, href: a.href || '', alt: a.alt || '', from: a.from || '', to: a.to || '', newTab: !!a.newTab }); adName.set(a, name); }
    Object.keys(have).forEach(p => { if (/^hirdetesek\/AD\d+\.(jpe?g|png|webp)$/i.test(p) && !keep.has(p)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
    const blogFinal = [], blogKeep = new Set();
    for (const b of S.blog) { let image = b.image || '';
      if (b.pending) { say('Blogkép feltöltése…'); const d = await idb.get('blog:' + b.id); if (d) { image = b.image || ('kepek/blog/' + b.id + '.jpg'); add(image, await blob(b64(d))); } else image = ''; }
      if (image) blogKeep.add(image); blogFinal.push({ title: b.title, date: b.date, body: b.body, image, imageAlt: b.imageAlt || '', imageSize: b.imageSize || 100 }); }
    blogKeep.forEach(p => keep.add(p));
    Object.keys(have).forEach(p => { if (p.startsWith('kepek/blog/') && !keep.has(p)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
    const finalFiles = Object.assign({}, have); entries.forEach(e => { if (e.sha === null) delete finalFiles[e.path]; else if (e.sha) finalFiles[e.path] = e.sha; });
    const newsFinal = [];
    for (const h of S.hirek) { const imgs = [], refs = [], sz = [];
      for (const im of h.images) { let p;
        if (im.pend) { say('Hír-kép feltöltése…'); const d = await idb.get('img:' + im.ref); if (!d) { warn('„' + h.title + '” hír: egy kép elveszett – töltsd fel újra'); continue; } p = im.ref; add(p, await blob(b64(d))); }
        else { p = resolveRef(im.ref, finalFiles); if (!p) { warn('„' + h.title + '” hír: a(z) „' + im.ref + '” kép nem található a tárházban'); continue; } keep.add(p); }
        imgs.push(p); refs.push(im.ref); sz.push(im.size || 100); }
      newsFinal.push({ title: h.title, date: h.date, text: h.text, images: imgs, refs, sizes: sz, fbUrl: h.fbUrl || '', fbLabel: h.fbLabel || '', fbHide: !!h.fbHide, fbEmbed: h.fbEmbed || '' }); }
    Object.keys(have).forEach(p => { if (p.startsWith('kepek/hirek/') && !keep.has(p)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
    for (const c of S.szinezok) { try {
      if (c.pend) { say('Színező feltöltése…'); const f = await idb.get('col:' + c.id + ':f'), th = await idb.get('col:' + c.id + ':t'); if (!f || !th) throw new Error('a kép elveszett – töltsd fel újra'); add(c.full, await blob(b64(f))); add(c.thumb, await blob(b64(th))); }
      else if (have[c.full] && have[c.thumb]) { keep.add(c.full); keep.add(c.thumb); } else throw new Error('a képfájl hiányzik a tárházból – töltsd fel újra');
    } catch (e) { PUBSKIP.col.add(c.id); warn('Színező „' + c.title + '”: ' + e.message); } }
    Object.keys(have).forEach(p => { if (p.startsWith('szinezok/') && !keep.has(p)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
    const dflt = async path => { const r = await fetch('defaults/' + path.split('/').pop(), { cache: 'no-store' }); if (!r.ok) throw new Error('az alapértelmezett fájl nem érhető el'); const u = new Uint8Array(await r.arrayBuffer()); let bin = ''; for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(bin); };
    for (const d of S.dokumentumtar) { if (!d.file) continue; try {
      if (d.pend) { say('Dokumentum feltöltése…'); const dd = await idb.get('doc:' + d.id); if (!dd) throw new Error('a fájl elveszett – töltsd fel újra'); add(d.file, await blob(b64(dd))); }
      else if (have[d.file]) keep.add(d.file);
      else if (DEFAULT_FILES.includes(d.file.split('/').pop())) { say('Alapértelmezett dokumentum feltöltése…'); add(d.file, await blob(await dflt(d.file))); }
      else throw new Error('a fájl hiányzik a tárházból – töltsd fel újra');
    } catch (e) { PUBSKIP.dok.add(d.id); warn('Dokumentum „' + d.title + '”: ' + e.message); } }
    for (const g of ['jatekok', 'web']) for (const c of S.kartyak[g]) if (c.file) keep.add(c.file);
    Object.keys(have).forEach(p => { if (p.startsWith('dokumentumok/') && !keep.has(p)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
    for (const g of ['jatekok', 'web']) for (const c of S.kartyak[g]) { if (!c.file) continue; try {
      if (c.filePend) { say('Kártya fájljának feltöltése…'); const d = await idb.get('kfile:' + c.id); if (!d) throw new Error('a fájl elveszett – töltsd fel újra'); add(c.file, await blob(b64(d))); }
      else if (!have[c.file]) { if (DEFAULT_FILES.includes(c.file.split('/').pop())) { say('Alapértelmezett fájl feltöltése…'); add(c.file, await blob(await dflt(c.file))); } else throw new Error('a fájl hiányzik a tárházból – töltsd fel újra'); }
    } catch (e) { PUBSKIP.kfile.add(c.id); warn('Kártya „' + c.title + '” fájlja: ' + e.message); } }
    { const cur = new Set(['jatekok', 'web'].flatMap(g => S.kartyak[g].map(c => c.file).filter(Boolean)));       // korábban feltöltött, gyökérbeli kártyafájlok: ha már nem kellenek, törlődnek
      ((published && published.kartyak) ? ['jatekok', 'web'].flatMap(g => (published.kartyak[g] || []).map(c => c.file).filter(Boolean)) : []).forEach(pth => { if (!pth.includes('/') && !cur.has(pth) && have[pth] && !ROOT_RESERVED.has(pth.toLowerCase())) entries.push({ path: pth, mode: '100644', type: 'blob', sha: null }); }); }
    for (const g of ['jatekok', 'web']) for (const c of S.kartyak[g]) { if (!c.icon) continue; try {
      if (c.iconPend) { say('Kártya-ikon feltöltése…'); const d = await idb.get('kicon:' + c.id); if (!d) throw new Error('az ikon elveszett – töltsd fel újra'); add(c.icon, await blob(b64(d))); }
      else if (have[c.icon]) keep.add(c.icon); else throw new Error('az ikonfájl hiányzik a tárházból – töltsd fel újra');
    } catch (e) { PUBSKIP.kicon.add(c.id); warn('Kártya „' + c.title + '” ikonja: ' + e.message); } }
    Object.keys(have).forEach(p => { if (p.startsWith('kepek/kartyak/') && !keep.has(p)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
    for (const slot of ['def', 'android', 'ios']) if (S.pwa[slot]) { try { for (const [k, path] of SLOT_FILES[slot]) {
      if (S.pwa.pend[slot]) { const d = await idb.get('pwa:' + slot + ':' + k); if (!d) throw new Error('a kép elveszett – töltsd fel újra'); add(path, await blob(b64(d))); }
      else if (have[path]) keep.add(path); else throw new Error('az egyedi ikon fájlja hiányzik a tárházból – töltsd fel újra, vagy állítsd vissza az eredetit');
    } } catch (e) { PUBSKIP.pwa.add(slot); warn('Alkalmazás-ikon (' + SLOT_NAMES[slot] + '): ' + e.message); } }
    Object.keys(have).forEach(p => { if (p.startsWith('ikon/') && !keep.has(p)) entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
    const pub = buildPublic(adFinal, blogFinal, newsFinal); pub.rev = Date.now();
    { const pw0 = (published && published.pwa) || {}, aSet = (S.pwa.android && !PUBSKIP.pwa.has('android')) ? 'android' : ((S.pwa.def && !PUBSKIP.pwa.has('def')) ? 'def' : null), aOld = pw0.android ? 'android' : (pw0.def ? 'def' : null);
      if (aSet !== aOld || (aSet && S.pwa.pend[aSet] && !PUBSKIP.pwa.has(aSet))) entries.push({ path: 'manifest.json', mode: '100644', type: 'blob', content: JSON.stringify(manifestFor(aSet, pub.rev), null, 2) + '\n' }); }
    const text = siteJs(pub); entries.push({ path: 'content/site.js', mode: '100644', type: 'blob', content: text });
    say('Mentés a tárhelyre…');
    const nt = await gh('/git/trees', { method: 'POST', body: { base_tree: commit.tree.sha, tree: entries } });
    const nc = await gh('/git/commits', { method: 'POST', body: { message: 'Tartalom közzététele (admin felület)', tree: nt.sha, parents: [head] } });
    await gh('/git/refs/heads/' + encodeURIComponent(br), { method: 'PATCH', body: { sha: nc.sha } });
    // helyi állapot: a képek átnevezve, a függő képek feltöltve
    for (const a of S.hirdetesek) { if (!adName.has(a)) continue; if (a.pending) await idb.del('ad:' + a.id); a.file = adName.get(a); a.pending = false; }
    for (const c of S.szinezok) if (c.pend && !PUBSKIP.col.has(c.id)) { await idb.del('col:' + c.id + ':f'); await idb.del('col:' + c.id + ':t'); c.pend = false; }
    for (const s of ['def', 'android', 'ios']) if (S.pwa.pend[s] && !PUBSKIP.pwa.has(s)) { for (const [k] of SLOT_FILES[s]) await idb.del('pwa:' + s + ':' + k); S.pwa.pend[s] = false; }
    for (const d of S.dokumentumtar) if (d.pend && !PUBSKIP.dok.has(d.id)) { await idb.del('doc:' + d.id); d.pend = false; }
    for (const g of ['jatekok', 'web']) for (const c of S.kartyak[g]) { if (c.iconPend && !PUBSKIP.kicon.has(c.id)) { await idb.del('kicon:' + c.id); delete c.iconPend; } if (c.filePend && !PUBSKIP.kfile.has(c.id)) { await idb.del('kfile:' + c.id); delete c.filePend; } }
    for (const h of S.hirek) for (const im of h.images) if (im.pend) { await idb.del('img:' + im.ref); im.pend = false; }
    S.blog.forEach((b, i) => { b.image = blogFinal[i].image; b.pending = false; }); repoCache = null;
    published = pub; meta.publishedRev = pub.rev; syncState = ''; meta.publishedHash = warns.length ? 'reszleges-' + Date.now() : draftHash();
    await Promise.all([saveDoc('hirdetesek', { list: S.hirdetesek }), saveDoc('blog', { list: S.blog }), saveDoc('hirek', { list: S.hirek }), saveDoc('szinezok', { list: S.szinezok }), saveDoc('dokumentumtar', { list: S.dokumentumtar, v: 2 }), saveDoc('kartyak', S.kartyak), saveDoc('pwa', S.pwa), saveDoc('meta', meta)]);
    for (const b of S.blog) await idb.del('blog:' + b.id);
    Object.values(PUBSKIP).forEach(x => x.clear()); pubState();
    lastPubWarn = warns.length ? 'Közzétéve, de ' + warns.length + ' elem kimaradt: ' + warns.join(' · ') : '';
    if (warns.length) { say(lastPubWarn); toast('Részben közzétéve: ' + warns.length + ' elem kimaradt (részletek a közzétételi oldalon). A többi módosítás megjelent.', true); }
    else { say(''); toast('Közzétéve. Az élő oldalon kb. 1–2 perc múlva jelenik meg.'); }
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
    if (a === 'nl-save') { readNl(); const f = S.hirlevel.from; if (f && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f)) return toast('A feladó e-mail-cím formátuma hibás.', true); await saveDoc('hirlevel', S.hirlevel); toast('Mentve (vázlat).'); return go('hirlevel'); }
    if (a === 'nl-load') { try { await nlLoadSubs(); $('#nl-subs').innerHTML = nlSubsHtml(); } catch (e) { toast('A feliratkozók nem olvashatók: frissítsd a Firestore-szabályt (Beállítások → Szabályok másolása). ' + (e.code || ''), true); } return; }
    if (a === 'nl-del') { const s = NLSUBS.find(x => x.id === id); if (s && await confirmBox('Törlöd ezt a feliratkozót: ' + s.email + '?', 'Igen, törlés')) { try { await deleteDoc(doc(db, 'subscribers', id)); NLSUBS = NLSUBS.filter(x => x.id !== id); $('#nl-subs').innerHTML = nlSubsHtml(); toast('Törölve.'); } catch (e) { fail(e); } } return; }
    if (a === 'nl-copyemails') { if (!NLSUBS.length) { try { await nlLoadSubs(); } catch (e) { return toast('A feliratkozók nem olvashatók (Firestore-szabály?).', true); } } await navigator.clipboard.writeText(NLSUBS.map(s => s.email).join(', ')); return toast(NLSUBS.length + ' cím a vágólapra másolva.'); }
    if (a === 'nl-csv') { if (!NLSUBS.length) { try { await nlLoadSubs(); } catch (e) { return toast('A feliratkozók nem olvashatók (Firestore-szabály?).', true); } } const csv = 'email;feliratkozas\n' + NLSUBS.map(s => s.email + ';' + (s.ts ? s.ts.toISOString() : '')).join('\n'); const u = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' })), l = document.createElement('a'); l.href = u; l.download = 'hirlevel-feliratkozok.csv'; l.click(); setTimeout(() => URL.revokeObjectURL(u), 2000); return; }
    if (a === 'nl-copyrich') { readNl(); const ok = await copyRich(nlHtml(S.hirlevel.camp, nlCtx()), nlText(S.hirlevel.camp, nlCtx())); return toast(ok ? 'A formázott hírlevél a vágólapon van: illeszd be a levélbe (Ctrl+V / ⌘V).' : 'A másolás nem sikerült: használd a HTML-kód másolását vagy letöltését.', !ok); }
    if (a === 'nl-html') { readNl(); await navigator.clipboard.writeText(nlHtml(S.hirlevel.camp, nlCtx())); return toast('A HTML-kód a vágólapra másolva.'); }
    if (a === 'nl-txt') { readNl(); await navigator.clipboard.writeText(nlText(S.hirlevel.camp, nlCtx())); return toast('A szöveges változat a vágólapra másolva.'); }
    if (a === 'nl-dlhtml') { readNl(); const u = URL.createObjectURL(new Blob([nlHtml(S.hirlevel.camp, nlCtx())], { type: 'text/html' })), l = document.createElement('a'); l.href = u; l.download = 'hirlevel.html'; l.click(); setTimeout(() => URL.revokeObjectURL(u), 2000); return; }
    if (a === 'nl-gmail') { readNl(); const x = nlCtx(), camp = S.hirlevel.camp; if (!camp.subject && !camp.head) return toast('Adj meg tárgyat vagy főcímet.', true);
      const ok = await copyRich(nlHtml(camp, x), nlText(camp, x));
      if (!NLSUBS.length) { try { await nlLoadSubs(); } catch (e) {} }
      const bcc = NLSUBS.map(s => s.email).join(','), base = 'https://mail.google.com/mail/?view=cm&fs=1&su=' + encodeURIComponent(camp.subject || camp.head);
      let url = base + (bcc ? '&bcc=' + encodeURIComponent(bcc) : ''), note = '';
      if (url.length > 7500) { url = base; if (bcc) { try { await navigator.clipboard.writeText(bcc); } catch (e) {} note = ' A címzettek listája túl hosszú a hivatkozáshoz: a címeket külön kell beilleszteni a „Titkos másolat” mezőbe.'; } else note = ' Nincs betöltött feliratkozó.'; }
      window.open(url, '_blank', 'noopener'); return toast((ok ? 'A formázott levél a vágólapon van: illeszd be a Gmail-levél törzsébe (Ctrl+V / ⌘V).' : 'A másolás nem sikerült: a „Formázott levél másolása” vagy a HTML letöltés gombot használd.') + note, !ok); }
    if (a === 'ai-save') { readAi(); if (S.ai.url && !okWorkerUrl(S.ai.url)) return toast('A Worker címe https://-sel kezdődő, érvényes cím legyen.', true); await saveDoc('ai', S.ai); toast(S.ai.enabled && !S.ai.url ? 'Mentve (vázlat). Figyelem: Worker-cím nélkül az asszisztens offline módban működik.' : 'Mentve (vázlat).'); return go('ai'); }
    if (a === 'ai-test') { readAi(); const out = $('#ai-test-out'), u = S.ai.url; if (!okWorkerUrl(u)) { out.textContent = 'Előbb adj meg érvényes https:// Worker-címet.'; return; } out.textContent = 'Tesztelés…';
      try { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit', referrerPolicy: 'no-referrer', body: JSON.stringify({ system: 'Egy mondatban, magyarul válaszolj. Válaszod JSON: {"reply":"...","followUps":[]}', history: [], message: 'Szia, működsz?' }) }); const j = await r.json(); out.textContent = r.ok && j.reply ? 'Működik ✔ Válasz: ' + j.reply : 'A Worker válaszolt, de hibával: ' + (j.error || r.status) + (r.status === 429 ? ' (üzenetszám-korlát)' : ''); }
      catch (e) { let reach = false; try { await fetch(u, { method: 'GET', mode: 'no-cors', credentials: 'omit' }); reach = true; } catch (e2) {}
        out.textContent = reach ? 'A Worker elérhető, de a böngésző CORS-szabálya letiltotta a hívást. A Cloudflare Worker „ALLOWED_ORIGINS” változójába ezt a címet is vedd fel (útvonal nélkül, vesszővel elválasztva): ' + location.origin + ' – vagy töröld a változót, vagy írj bele *-ot. Közben a weboldalnak a saját címét (pl. https://11117.github.io vagy https://gyogyszertarorgovany.hu) is szerepeltetni kell.' : 'A cím nem érhető el. Ellenőrizd, hogy a Worker telepítve van-e, és a cím pontos-e (https://….workers.dev).'; } return; }
    if (a === 'mn-up' || a === 'mn-down') { readMenu(); move(S.menu.nav, i, i + (a === 'mn-up' ? -1 : 1)); await saveMenu(); return go('menu'); }
    if (a === 'mp-up' || a === 'mp-down') { readMenu(); move(S.menu.fooldal.order, i, i + (a === 'mp-up' ? -1 : 1)); await saveMenu(); return go('menu'); }
    if (a === 'mn-del') { readMenu(); S.menu.nav.splice(i, 1); await saveMenu(); return go('menu'); }
    if (a === 'mn-add') { readMenu(); S.menu.nav.push({ k: 'n-' + uid().slice(0, 8), l: 'Új fül', h: '', c: true }); await saveMenu(); return go('menu'); }
    if (a === 'mn-save') { readMenu(); for (const n of S.menu.nav) if (n.h && !okKHref(n.h)) return toast('Hibás hivatkozás: ' + n.h, true); await saveMenu(); toast('Mentve (vázlat).'); return go('menu'); }
    if (a === 'mn-reset') { if (await confirmBox('Visszaállítod az alapértelmezett fejléc-füleket (felirat, hivatkozás, sorrend, rejtés)? Az újonnan felvett fülek törlődnek.', 'Igen, visszaállítás')) { S.menu.nav = JSON.parse(JSON.stringify(DEFAULT_MENU.nav)); await saveMenu(); toast('Visszaállítva (vázlat).'); go('menu'); } return; }
    if (a === 'mp-reset') { if (await confirmBox('Visszaállítod a főoldali panelek alapértelmezett sorrendjét?', 'Igen, visszaállítás')) { S.menu.fooldal = JSON.parse(JSON.stringify(DEFAULT_MENU.fooldal)); await saveMenu(); toast('Visszaállítva (vázlat).'); go('menu'); } return; }
    if (a === 'k-new') return kartyaForm(t.dataset.g);
    if (a === 'k-edit') return kartyaForm(t.dataset.g, id);
    if (a === 'k-save') return saveKartya();
    if (a === 'k-blk-add') { readKForm(); KF.blocks = KF.blocks || []; KF.blocks.push({ title: '', ico: '', lines: [] }); return renderKForm(); }
    if (a === 'k-blk-del') { readKForm(); KF.blocks.splice(i, 1); return renderKForm(); }
    if (a === 'k-up' || a === 'k-down') { const g = t.dataset.g; move(S.kartyak[g], i, i + (a === 'k-up' ? -1 : 1)); return saveK(); }
    if (a === 'k-hide') { const c = S.kartyak[t.dataset.g].find(x => x.id === id); if (c.hidden) delete c.hidden; else c.hidden = true; return saveK(); }
    if (a === 'k-del') { const g = t.dataset.g, c = S.kartyak[g].find(x => x.id === id); if (c.nodel) return toast('Ez a kártya nem törölhető, csak elrejthető.', true);
      if (await confirmBox('Biztosan törlöd ezt a kártyát: „' + c.title + '”? A törlés a közzétételkor lép életbe.' + (c.custom ? '' : ' (A beépített kártya később visszahozható.)'), 'Igen, törlés')) {
        if (c.iconPend) await idb.del('kicon:' + c.id); if (c.filePend) await idb.del('kfile:' + c.id);
        S.kartyak[g] = S.kartyak[g].filter(x => x.id !== id); if ((!c.custom || c.dflt) && !S.kartyak.removed.includes(id)) S.kartyak.removed.push(id); return saveK(); } return; }
    if (a === 'k-restore') { const d = defCard(id); if (!d) return; const { g, ...c } = d; S.kartyak[g].push(JSON.parse(JSON.stringify(c))); S.kartyak.removed = S.kartyak.removed.filter(x => x !== id); return saveK(); }
    if (a === 'k-reset') { if (await confirmBox('Visszaállítod az alapértelmezett kártyákat, szövegeket és sorrendet? A saját kártyák és az egyedi ikonok eltűnnek az oldalról (a közzétételkor).', 'Igen, visszaállítás')) { for (const g of ['jatekok', 'web']) for (const c of S.kartyak[g]) { if (c.iconPend) await idb.del('kicon:' + c.id); if (c.filePend) await idb.del('kfile:' + c.id); } S.kartyak = normKartyak(null); await saveDoc('kartyak', S.kartyak); toast('Visszaállítva (vázlat).'); go('kartyak'); } return; }
    if (a === 'new-dok') return dokForm(); if (a === 'edit-dok') return dokForm(id); if (a === 'save-dok') return saveDok(id, !!t.dataset.new);
    if (a === 'dok-up' || a === 'dok-down') { move(S.dokumentumtar, i, i + (a === 'dok-up' ? -1 : 1)); await saveDoc('dokumentumtar', { list: S.dokumentumtar, v: 2 }); return go('dokumentumtar'); }
    if (a === 'del-dok') { const d = S.dokumentumtar.find(x => x.id === id); if (await confirmBox('Biztosan törlöd ezt a dokumentumkártyát: „' + d.title + '”? A törlés a közzétételkor lép életbe.')) { await idb.del('doc:' + id); S.dokumentumtar = S.dokumentumtar.filter(x => x.id !== id); await saveDoc('dokumentumtar', { list: S.dokumentumtar, v: 2 }); toast('Törölve (vázlat).'); go('dokumentumtar'); } return; }
    if (a === 'dok-restore') { let n = 0; for (const b of DEFAULT_DOC) if (!S.dokumentumtar.some(x => x.id === b.id)) { S.dokumentumtar.push(JSON.parse(JSON.stringify(b))); n++; } await saveDoc('dokumentumtar', { list: S.dokumentumtar, v: 2 }); toast(n + ' kártya visszahozva (vázlat).'); return go('dokumentumtar'); }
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
    if (a === 'pwa-reset') { const s = t.dataset.slot; if (await confirmBox('Visszaállítod az eredeti ikont (' + SLOT_NAMES[s] + ')? Az egyedi ikon a közzétételkor törlődik az oldalról.', 'Igen, vissza az eredetire')) { for (const [k] of SLOT_FILES[s]) await idb.del('pwa:' + s + ':' + k); S.pwa[s] = false; S.pwa.pend[s] = false; await saveDoc('pwa', S.pwa); toast('Visszaállítva (vázlat).'); go('pwa'); } return; }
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
