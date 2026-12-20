"use strict";
/* Conti in Comune — versione web sincronizzata.
   - Se config.js contiene URL e anon key Supabase: i gruppi nuovi sono
     condivisi (codice invito), sincronizzati tra Android e iPhone.
   - Se config.js è vuoto: modalità locale, dati solo su questo telefono.
   I gruppi locali già presenti restano locali anche dopo la configurazione. */
const KEY = "contiInComune.web.v1";
const CFG = window.CIC_CONFIG || {};
const CLOUD = !!(CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY);
let db = load();
let view = { name: "home", groupId: null, tab: "spese" };
let editingExpense = null;
let pendingReceipt = null; // {blob, dataUrl} nuova foto da salvare
let receiptRemoved = false;
let syncing = false;
let lastSync = null;
let pendingNotices = []; // nuove spese/rimborsi di altri, da mostrare

function uid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0, v = c === "x" ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}
function load() {
  try { const d = JSON.parse(localStorage.getItem(KEY)); if (d && Array.isArray(d.groups)) return d; } catch (e) {}
  return { groups: [] };
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(db)); return true; }
  catch (e) { return false; }
}
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function eur(cents) { return (cents / 100).toLocaleString("it-IT", { style: "currency", currency: "EUR" }); }
const CURRENCIES = [
 ["EUR","€","Euro"],["USD","$","Dollaro USA"],["GBP","£","Sterlina"],["CHF","CHF","Franco svizzero"],
 ["JPY","¥","Yen"],["SEK","kr","Corona svedese"],["NOK","kr","Corona norvegese"],["DKK","kr","Corona danese"],
 ["PLN","zł","Złoty"],["CZK","Kč","Corona ceca"],["HUF","Ft","Fiorino"],["RON","lei","Leu rumeno"],
 ["BGN","лв","Lev bulgaro"],["TRY","₺","Lira turca"],["AED","د.إ","Dirham EAU"],["THB","฿","Baht"],
 ["AUD","A$","Dollaro australiano"],["CAD","C$","Dollaro canadese"],["BRL","R$","Real"],["MXN","Mex$","Peso messicano"],
 ["ZAR","R","Rand"],["INR","₹","Rupia"],["CNY","¥","Yuan"],["KRW","₩","Won"],["HKD","HK$","Dollaro Hong Kong"],
 ["NZD","NZ$","Dollaro neozelandese"],["SGD","S$","Dollaro Singapore"],["ISK","kr","Corona islandese"],["ILS","₪","Shekel"]];
const CUR = Object.fromEntries(CURRENCIES.map(c=>[c[0],{sym:c[1],name:c[2]}]));
function fmtMoney(cents, code) {
  try { return (cents/100).toLocaleString("it-IT",{style:"currency",currency:code||"EUR"}); }
  catch(e){ return (cents/100).toFixed(2).replace(".",",")+" "+(code||"EUR"); }
}
function convertToEurCents(originalCents, rate){ return Math.round(originalCents * rate); }
async function fetchRate(code, date, target) {
  target = target || "EUR";
  if (code===target) return {rate:1, date, source:"stessa valuta"};
  const d = date || today();
  try { // Frankfurter / BCE, gratuito senza chiave
    const r = await fetch("https://api.frankfurter.dev/v1/"+d+"?base="+code+"&symbols="+target);
    if (r.ok) { const j=await r.json(); if (j.rates && j.rates[target]) return {rate:j.rates[target], date:j.date, source:"BCE (Frankfurter)"}; }
  } catch(e){}
  // Valute fuori dal paniere BCE (AED, MXN, BGN...): currency-api gratuita
  const base=code.toLowerCase(), tgt=target.toLowerCase();
  for (const host of ["https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@"+d+"/v1/currencies/"+base+".json",
                      "https://latest.currency-api.pages.dev/v1/currencies/"+base+".json"]) {
    try { const r=await fetch(host); if(!r.ok) continue; const j=await r.json();
      const rate=j[base] && j[base][tgt]; if(rate) return {rate, date:j.date||d, source:"currency-api"}; } catch(e){}
  }
  throw new Error("tasso non disponibile");
}
function baseCurrency(g){ return (g && g.baseCurrency) || "EUR"; }
function money(cents,g){ return fmtMoney(cents, baseCurrency(g)); }
function parseMoney(v) {
  if (typeof v === "number") return Math.round(v * 100);
  v = String(v || "").trim().replace(/\s/g, "").replace("€", "");
  if (!v) return NaN;
  if (v.includes(",") && v.includes(".")) {
    // 1.234,56 (EU) oppure 1,234.56 (US): decide l'ultimo separatore.
    if (v.lastIndexOf(",") > v.lastIndexOf(".")) v = v.replace(/\./g, "").replace(",", ".");
    else v = v.replace(/,/g, "");
  } else v = v.replace(",", ".");
  const n = Number(v); return isFinite(n) ? Math.round(n * 100) : NaN;
}
function fmtDate(d) { if (!d) return ""; const p = String(d).slice(0, 10).split("-"); return p.length === 3 ? p[2] + "/" + p[1] + "/" + p[0] : d; }
function today() { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
function group() { return db.groups.find(g => g.id === view.groupId); }
function memberName(g, id) { const m = g.members.find(x => x.id === id); return m ? m.name : "(rimosso)"; }
function toast(msg) { const t = document.getElementById("toast"); t.textContent = msg; t.style.display = "block"; clearTimeout(t._h); t._h = setTimeout(() => t.style.display = "none", 2800); }

/* ---------- Supabase (REST, nessuna libreria esterna) ---------- */
async function rpc(fn, args) {
  const res = await fetch(CFG.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/rpc/" + fn, {
    method: "POST",
    headers: {
      "apikey": CFG.SUPABASE_ANON_KEY,
      "Authorization": "Bearer " + CFG.SUPABASE_ANON_KEY,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(args || {})
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) {}
  if (!res.ok) {
    const msg = (data && (data.message || data.hint || data.details)) || ("Errore " + res.status);
    throw new Error(msg);
  }
  return data;
}
function cloudGroupFromServer(g) {
  return {
    id: g.id, name: g.name, inviteCode: g.invite_code, cloud: true,
    baseCurrency: g.base_currency || "EUR", conversions: g.conversions || [],
    members: (g.members || []).map(m => ({ id: m.id, name: m.name })),
    expenses: (g.expenses || []).map(e => ({
      id: e.id, desc: e.description, amountCents: e.amount_cents, payerId: e.payer_id,
      date: String(e.expense_date).slice(0, 10), splitType: e.split_type,
      shares: e.shares || {}, receiptPath: e.receipt_path || null, currency: e.currency || "EUR", originalAmountCents: e.original_amount_cents ?? e.amount_cents, exchangeRate: e.exchange_rate != null ? Number(e.exchange_rate) : 1, createdAt: Date.parse(e.created_at) || 0
    })),
    payments: (g.payments || []).map(p => ({
      id: p.id, fromId: p.from_id, toId: p.to_id, amountCents: p.amount_cents, currency: p.currency || g.base_currency || "EUR",
      date: String(p.payment_date).slice(0, 10), note: p.note || "",
      createdAt: Date.parse(p.created_at) || 0
    })),
    createdAt: Date.parse(g.created_at) || Date.now()
  };
}

/* Avviso nuove spese: ricorda per gruppo cosa questo telefono ha già visto
   (db.seen) e quali spese/rimborsi ha inserito lui (db.own), così all'apertura
   o all'aggiornamento segnala solo le novità degli altri. Niente push. */
function markOwn(id){ db.own=db.own||[]; if(!db.own.includes(id)) db.own.push(id); if(db.own.length>500) db.own=db.own.slice(-500); save(); }
function detectNewItems(prev, fresh){
  db.seen=db.seen||{}; const own=new Set(db.own||[]);
  const seen=db.seen[fresh.id];
  if(!prev || !seen){ // prima volta su questo telefono: nessuna segnalazione a raffica
    db.seen[fresh.id]={e:fresh.expenses.map(x=>x.id), p:fresh.payments.map(x=>x.id)}; save(); return;
  }
  const seenE=new Set(seen.e||[]), seenP=new Set(seen.p||[]);
  const newE=fresh.expenses.filter(x=>!seenE.has(x.id)&&!own.has(x.id));
  const newP=fresh.payments.filter(x=>!seenP.has(x.id)&&!own.has(x.id));
  db.seen[fresh.id]={e:[...new Set([...(seen.e||[]),...fresh.expenses.map(x=>x.id)])].slice(-1000),
                     p:[...new Set([...(seen.p||[]),...fresh.payments.map(x=>x.id)])].slice(-1000)};
  save();
  if(newE.length||newP.length){
    pendingNotices.push({groupId:fresh.id, groupName:fresh.name, baseCurrency:baseCurrency(fresh),
      members:fresh.members, expenses:newE, payments:newP});
    showNewNotice();
  }
}
function noticeCount(){ return pendingNotices.reduce((n,x)=>n+x.expenses.length+x.payments.length,0); }
function showNewNotice(){
  let bar=document.getElementById("newnotice");
  if(!pendingNotices.length){ if(bar) bar.remove(); return; }
  if(!bar){ bar=document.createElement("div"); bar.id="newnotice"; bar.className="noticebar"; document.body.appendChild(bar); }
  const ne=pendingNotices.reduce((n,x)=>n+x.expenses.length,0);
  const np=pendingNotices.reduce((n,x)=>n+x.payments.length,0);
  const parts=[];
  if(ne) parts.push(ne===1?"1 nuova spesa":ne+" nuove spese");
  if(np) parts.push(np===1?"1 nuovo rimborso":np+" nuovi rimborsi");
  const groups=[...new Set(pendingNotices.map(x=>x.groupName))].join(", ");
  bar.innerHTML=`<span>🔔 <b>${esc(parts.join(" e "))}</b> in ${esc(groups)}</span>
    <button onclick="showNewDetails()">Vedi</button>
    <button onclick="dismissNewNotice()" aria-label="Chiudi avviso">✕</button>`;
}
function dismissNewNotice(){ pendingNotices=[]; showNewNotice(); }
function showNewDetails(){
  const name=(n,id)=>{const m=(n.members||[]).find(x=>x.id===id); return m?m.name:"(rimosso)";};
  let h=`<h2>Novità nei tuoi gruppi</h2>`;
  for(const n of pendingNotices){
    h+=`<h3>${esc(n.groupName)}</h3>`;
    for(const e of n.expenses) h+=`<div class="item"><b>${esc(e.desc)}</b>
      <div class="muted">${fmtDate(e.date)} · pagato da ${esc(name(n,e.payerId))}</div>
      <div class="money">${fmtMoney(e.amountCents,n.baseCurrency)}</div></div>`;
    for(const p of n.payments) h+=`<div class="item"><b>Rimborso</b>
      <div class="muted">${fmtDate(p.date)} · ${esc(name(n,p.fromId))} → ${esc(name(n,p.toId))}${p.note?" · "+esc(p.note):""}</div>
      <div class="money">${fmtMoney(p.amountCents,n.baseCurrency)}</div></div>`;
  }
  const first=pendingNotices[0];
  h+=`<div class="actions"><button class="primary" onclick="dismissNewNotice();closeModal();openGroup('${first.groupId}')">Apri il gruppo</button>
  <button onclick="dismissNewNotice();closeModal()">Chiudi</button></div>`;
  openModal(h);
}
async function refreshCloudGroup(code) {
  const data = await rpc("cic_get_group", { p_code: code });
  if (!data) return null;
  const fresh = cloudGroupFromServer(data);
  const i = db.groups.findIndex(g => g.cloud && g.inviteCode === fresh.inviteCode);
  const prev = i >= 0 ? db.groups[i] : null;
  if (i >= 0) db.groups[i] = fresh; else db.groups.push(fresh);
  detectNewItems(prev, fresh);
  save();
  return fresh;
}
async function refreshAllCloud(silent) {
  if (!CLOUD || syncing) return;
  const codes = db.groups.filter(g => g.cloud && g.inviteCode).map(g => g.inviteCode);
  if (!codes.length) return;
  syncing = true;
  try {
    for (const code of codes) {
      try { await refreshCloudGroup(code); } catch (e) { if (!silent) throw e; }
    }
    lastSync = new Date();
    render();
  } catch (e) {
    if (!silent) toast("Sincronizzazione non riuscita: " + e.message);
  } finally { syncing = false; }
}
async function cloudOp(fn, args, successMsg) {
  try {
    const data = await rpc(fn, args);
    lastSync = new Date();
    if (successMsg) toast(successMsg);
    return data;
  } catch (e) {
    toast("Non salvato online: " + e.message + ". Controlla la connessione e riprova.");
    return undefined;
  }
}

/* ---------- Notifiche push (Web Push) ----------
   Il telefono si iscrive per ogni gruppo condiviso presente sul dispositivo
   (tabella cic_push_subscriptions, tramite codice invito). Quando una spesa
   o un rimborso nuovo viene salvato, l'app chiama la Edge Function cic-push,
   che verifica la voce nel database e avvisa gli altri dispositivi del
   gruppo (mai chi l'ha inserita). Senza Edge Function/secret configurati
   la chiamata fallisce in silenzio e l'app funziona come prima. */
const VAPID_PUBLIC = (window.CIC_PUSH || {}).VAPID_PUBLIC_KEY || "";
function deviceId(){
  let id = null;
  try { id = localStorage.getItem("contiInComune.deviceId"); } catch(e){}
  if (!id) { id = uid(); try { localStorage.setItem("contiInComune.deviceId", id); } catch(e){} }
  return id;
}
function pushSupported(){
  return CLOUD && !!VAPID_PUBLIC && "serviceWorker" in navigator &&
         "PushManager" in window && "Notification" in window;
}
function isIOS(){ return /iphone|ipad|ipod/i.test(navigator.userAgent); }
function isStandalone(){
  return window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
}
function urlBase64ToUint8Array(s){
  const pad = "=".repeat((4 - s.length % 4) % 4);
  const raw = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function currentPushSubscription(){
  if (!pushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.ready;
    return await reg.pushManager.getSubscription();
  } catch(e){ return null; }
}
function pushCardHtml(){
  if (!CLOUD) return "";
  let body;
  if (!VAPID_PUBLIC) {
    body = `<p class="small">Notifiche non ancora configurate.</p>`;
  } else if (isIOS() && !isStandalone()) {
    body = `<p class="small">Su iPhone le notifiche funzionano solo con l'app aggiunta alla schermata Home (iOS 16.4 o successivo): tocca <b>Condividi → Aggiungi alla schermata Home</b>, poi apri Conti in Comune dall'icona e attiva le notifiche da lì.</p>`;
  } else if (!pushSupported()) {
    body = `<p class="small">Questo browser non supporta le notifiche push. Su Android usa Chrome e aggiungi l'app alla schermata Home; su iPhone serve iOS 16.4+ e l'app in schermata Home.</p>`;
  } else if (Notification.permission === "denied") {
    body = `<p class="small">Permesso notifiche <b>negato</b> per questo sito. Per riattivarle: impostazioni del browser → Notifiche (o Impostazioni sito) → consenti per questa pagina, poi torna qui.</p>`;
  } else if (db.pushEnabled && Notification.permission === "granted") {
    body = `<p class="small">✅ <b>Notifiche attive</b> su questo telefono per i gruppi condivisi presenti qui: ricevi un avviso quando altri aggiungono spese o rimborsi, anche con l'app chiusa.</p>
    <div class="actions"><button onclick="disablePush()">Disattiva notifiche</button></div>`;
  } else {
    body = `<p class="small">Ricevi un avviso sul telefono quando altri membri aggiungono una spesa o un rimborso, anche con l'app chiusa.</p>
    <div class="actions"><button class="primary" onclick="enablePush()">🔔 Attiva notifiche</button></div>`;
  }
  return `<div class="card"><h2>Notifiche</h2>${body}</div>`;
}
async function enablePush(){
  if (!pushSupported()) return toast("Notifiche non supportate su questo browser");
  const groups = db.groups.filter(g => g.cloud && g.inviteCode);
  if (!groups.length) return toast("Prima crea o entra in un gruppo condiviso");
  try {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") { render(); return toast("Permesso notifiche non concesso"); }
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC)
    });
    const subJson = sub.toJSON();
    let ok = 0;
    for (const g of groups) {
      try {
        await rpc("cic_push_subscribe", { p_code: g.inviteCode, p_device_id: deviceId(), p_subscription: subJson });
        ok++;
      } catch(e){}
    }
    if (!ok) return toast("Iscrizione non salvata: riesegui supabase-setup.sql aggiornato su Supabase, poi riprova.");
    db.pushEnabled = true; save(); render();
    toast("Notifiche attive per " + ok + (ok === 1 ? " gruppo" : " gruppi"));
  } catch(e) {
    toast("Attivazione notifiche non riuscita: " + e.message);
  }
}
async function disablePush(){
  try {
    for (const g of db.groups.filter(x => x.cloud && x.inviteCode)) {
      try { await rpc("cic_push_unsubscribe", { p_code: g.inviteCode, p_device_id: deviceId() }); } catch(e){}
    }
    const sub = await currentPushSubscription();
    if (sub) await sub.unsubscribe();
  } catch(e){}
  db.pushEnabled = false; save(); render();
  toast("Notifiche disattivate su questo telefono");
}
/* Dopo il salvataggio di una spesa/rimborso NUOVO: avvisa gli altri.
   Fire-and-forget: se la Edge Function non è ancora deployata, nessun errore. */
function notifyOthers(g, kind, itemId){
  if (!CLOUD || !g || !g.cloud || !g.inviteCode) return;
  try {
    fetch(CFG.SUPABASE_URL.replace(/\/$/, "") + "/functions/v1/cic-push", {
      method: "POST",
      headers: {
        "apikey": CFG.SUPABASE_ANON_KEY,
        "Authorization": "Bearer " + CFG.SUPABASE_ANON_KEY,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ code: g.inviteCode, kind, itemId, deviceId: deviceId() }),
      keepalive: true
    }).catch(() => {});
  } catch(e){}
}
/* Se le notifiche erano attive, riallinea le iscrizioni ai gruppi presenti
   (nuovi gruppi entrati dopo l'attivazione) senza chiedere di nuovo il permesso. */
async function syncPushSubscriptions(){
  if (!db.pushEnabled || !pushSupported() || Notification.permission !== "granted") return;
  const sub = await currentPushSubscription();
  if (!sub) { db.pushEnabled = false; save(); return; }
  const subJson = sub.toJSON();
  for (const g of db.groups.filter(x => x.cloud && x.inviteCode)) {
    try { await rpc("cic_push_subscribe", { p_code: g.inviteCode, p_device_id: deviceId(), p_subscription: subJson }); } catch(e){}
  }
}

/* ---------- Scontrini ---------- */
function receiptUrl(e) {
  if (!e) return null;
  if (e.receipt) return e.receipt; // dataURL, modalità locale
  if (e.receiptPath && CFG.SUPABASE_URL)
    return CFG.SUPABASE_URL.replace(/\/$/, "") + "/storage/v1/object/public/scontrini/" + e.receiptPath;
  return null;
}
function receiptThumb(e) {
  const url = receiptUrl(e);
  if (!url) return "";
  return `<img src="${esc(url)}" alt="Scontrino" loading="lazy" onclick="showReceipt('${e.id}')"
    style="width:52px;height:52px;object-fit:cover;border-radius:10px;border:1px solid var(--line);cursor:pointer;flex:none">`;
}
function showReceipt(expenseId) {
  const g = group(); if (!g) return;
  const e = g.expenses.find(x => x.id === expenseId); const url = receiptUrl(e);
  if (!url) return;
  openModal(`<h2>Scontrino — ${esc(e.desc)}</h2>
  <img src="${esc(url)}" alt="Foto dello scontrino" style="width:100%;border-radius:12px">
  <div class="actions"><button class="primary" onclick="closeModal()">Chiudi</button></div>`);
}
async function compressReceipt(file) {
  const bmp = await createImageBitmap(file).catch(() => null);
  let img = bmp, w, h;
  if (bmp) { w = bmp.width; h = bmp.height; }
  else {
    img = await new Promise((res, rej) => {
      const i = new Image(); const u = URL.createObjectURL(file);
      i.onload = () => { URL.revokeObjectURL(u); res(i); };
      i.onerror = rej; i.src = u;
    });
    w = img.naturalWidth; h = img.naturalHeight;
  }
  const scale = Math.min(1, 1600 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(res => canvas.toBlob(res, "image/jpeg", 0.8));
  if (!blob) throw new Error("compressione non riuscita");
  return { blob, dataUrl: canvas.toDataURL("image/jpeg", 0.8) };
}
/* ---------- Lettura automatica scontrino (OCR sul dispositivo) ---------- */
let ocrToken = 0;
function parseReceiptText(text) {
  // Normalizza le confusioni OCR più comuni senza stravolgere il testo.
  const raw = String(text || "")
    .replace(/£/g, " GBP ")
    .replace(/(\d)\s*[-–—]\s*(\d{1,2})\s*[-–—]\s*(\d{4}|\d{2})\b/g, "$1-$2-$3");
  const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);

  // Corregge lettere scambiate per cifre dentro i numeri: 3,5S -> 3,55,
  // 3.S5 -> 3.55, l0,50 -> 10,50. Solo vicino a cifre/separatori.
  function fixDigits(line) {
    return String(line)
      .replace(/(?<=[\d.,])\s*[Oo](?=\d)/g, "0")
      .replace(/(?<=[\d.,])\s*[Ss](?=\d|\b)/g, "5")
      .replace(/(?<=[\d.,])\s*[lI|](?=\d)/g, "1")
      .replace(/\b[lI|](?=\d[.,]\d)/g, "1")
      .replace(/\b[Oo](?=[.,]\d)/g, "0");
  }
  // Estrae importi in vari formati OCR: 3,55 / 3.55 / 3 55 / 3, 55 /
  // 1.234,56 / 3,5 (una cifra decimale) / 355 (senza separatore, debole).
  function amountsIn(line) {
    const s = fixDigits(line);
    const out = [];
    const re = /(-)?\s*(?:€|\$|£|¥|₹|₩|฿|₺|EUR|USD|GBP|CHF|JPY|SEK|NOK|DKK|PLN|CZK|HUF|RON|BGN|TRY|AED|THB|AUD|CAD|BRL|MXN|ZAR|INR|CNY|KRW|kr|zł|Kč|Ft|lei)?\s*(?:(\d{1,3}(?:,\d{3})+)\.(\d{2})|(\d{1,3}(?:[.\s]\d{3})+)[,.]\s?(\d{2})|(\d+)[,.]\s?(\d{2})|(\d+)[,.](\d)(?!\d)|(\d+)\s+(\d{2})(?!\d)|(\d{3,6}))\s*(?:€|\$|£|¥|₹|₩|฿|₺|EUR|USD|GBP|CHF|JPY|SEK|NOK|DKK|PLN|CZK|HUF|RON|BGN|TRY|AED|THB|AUD|CAD|BRL|MXN|ZAR|INR|CNY|KRW|kr|zł|Kč|Ft|lei)?/gi;
    let m;
    while ((m = re.exec(s))) {
      if (m[1] === "-") continue; // sconti/importi negativi
      let cents = null, kind = "standard";
      if (m[2] !== undefined) cents = parseInt(m[2].replace(/,/g, ""), 10) * 100 + parseInt(m[3], 10); // 1,234.56
      else if (m[4] !== undefined) cents = parseInt(m[4].replace(/[.\s]/g, ""), 10) * 100 + parseInt(m[5], 10); // 1.234,56
      else if (m[6] !== undefined) cents = parseInt(m[6], 10) * 100 + parseInt(m[7], 10);
      else if (m[8] !== undefined) { cents = parseInt(m[8], 10) * 100 + parseInt(m[9], 10) * 10; kind = "onedec"; }
      else if (m[10] !== undefined) { cents = parseInt(m[10], 10) * 100 + parseInt(m[11], 10); kind = "space"; }
      else if (m[12] !== undefined) { cents = parseInt(m[12], 10); kind = "bare"; }
      if (cents > 0 && cents <= 100000000)
        out.push({ cents, kind, pos: m.index, text: m[0] });
    }
    // Un "3 55" dentro una data/ora (04 12 2026, 17 39) non è un importo.
    if (/\b\d{1,2}[\/.\-]\d{1,2}[\/.\-](\d{4}|\d{2})\b/.test(s) ||
        /\b\d{1,2}:\d{2}\b/.test(s))
      return out.filter(a => a.kind !== "space");
    return out;
  }
  const kindPenalty = { standard: 0, space: 8, onedec: 15, bare: 25 };
  // Righe da non usare mai come totale (ma "Pagamento contante" è il totale).
  const excludedRe = /\b(iva|vat|mwst|tva|btw|di cui|sub\s?totale|subtotal|zwischensumme|sous-total|subtotal|resto|change|wechselgeld|monnaie|vueltas|troco|sconto|discount|rabatt|remise|descuento|desconto|punti|points|imponibile|aliquota|saldo|tel|p\.?\s?iva|documento\s*n|reg\.|matricola|cash|bar|especes|efectivo|dinheiro)\b/i;
  function keywordScore(line) {
    // Parole chiave tolleranti alle storpiature OCR (T0TALE, IMP0RT0...).
    const low = line.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/0/g, "o").replace(/1/g, "i");
    if (/totale\s*(complessivo|generale|documento|scontrino|da\s+pagare)/.test(low)) return 110;
    if (/importo\s+pagato/.test(low)) return 108;
    if (/da\s+pagare/.test(low)) return 102;
    if (/pagamento\s+(contante|contanti|carta|bancomat|elettronico)/.test(low)) return 100;
    if (/\btotale\b/.test(low) && !/sub/.test(low)) return 95;
    if (/\btot\.?\b/.test(low)) return 82;
    if (/\bimporto\b/.test(low)) return 72;
    if (/\bpagato\b|\bpagamento\b/.test(low)) return 62;
    // Inglese / tedesco / francese / spagnolo / portoghese
    if (/grand\s+total|total\s+(due|amount|payable)|amount\s+due|balance\s+due/.test(low)) return 110;
    if (/gesamt(betrag|summe)?|summe|zu\s+zahlen|zahlbetrag|rechnungsbetrag/.test(low)) return 108;
    if (/total\s+a\s+payer|montant\s+(total|a\s+payer|du)|net\s+a\s+payer/.test(low)) return 108;
    if (/importe\s+total|total\s+a\s+pagar|a\s+pagar/.test(low)) return 108;
    if (/valor\s+total|total\s+a\s+pagar|montante/.test(low)) return 108;
    if (/\btotal\b/.test(low) && !/sub/.test(low)) return 95;
    if (/\b(montant|importe|betrag|amount|valor)\b/.test(low)) return 72;
    if (/\b(paid|paye|pagado|pago|bezahlt|zahlung|payment|paiement)\b/.test(low)) return 62;
    return 0;
  }
  const lineInfo = lines.map((line, i) => ({
    i, line, kw: keywordScore(line),
    excluded: excludedRe.test(line) && keywordScore(line) < 100,
    amounts: amountsIn(line)
  }));
  let best = null;
  function consider(cents, score, fallback) {
    if (!best || score > best.score || (score === best.score && cents > best.cents))
      best = { cents, score, fallback: !!fallback };
  }
  // 1) Importo sulla riga della parola chiave o entro 2 righe (colonne
  //    separate: spesso le cifre stanno in un blocco a parte).
  lineInfo.forEach(info => {
    if (info.kw < 62 || info.excluded) return;
    for (let d = -2; d <= 2; d++) {
      const other = lineInfo[info.i + d];
      if (!other || (other.excluded && d !== 0)) continue;
      other.amounts.forEach(a => {
        // Senza separatore (355) solo vicino a parola chiave forte.
        if (a.kind === "bare" && info.kw < 95) return;
        consider(a.cents, info.kw - (d < 0 ? -d * 18 : d * 7) - kindPenalty[a.kind], false);
      });
    }
  });
  // 2) Importo ripetuto: totale/contante/pagato si ripetono sullo scontrino.
  const freq = new Map();
  lineInfo.forEach(info => {
    if (info.excluded) return;
    info.amounts.forEach(a => {
      if (a.kind === "onedec") return;
      const e = freq.get(a.cents) || { count: 0, kinds: new Set(), nearKw: false, last: -1 };
      e.count++; e.kinds.add(a.kind); e.last = info.i;
      if (info.kw >= 62) e.nearKw = true;
      freq.set(a.cents, e);
    });
  });
  freq.forEach((e, cents) => {
    if (e.count < 2) return;
    const bareOnly = e.kinds.size === 1 && e.kinds.has("bare");
    if (bareOnly && !e.nearKw && e.count < 3) return;
    if (!e.nearKw && e.count < 3) return;
    consider(cents, 78 + Math.min(e.count, 4) * 4 - (bareOnly ? 15 : 0), false);
  });
  // 3) Fallback ragionato: meglio proporre l'importo più plausibile
  //    (l'ultimo non escluso, di solito in fondo: il pagato) con invito
  //    a controllare, piuttosto che niente. Mai IVA/resto/sconto.
  if (!best || best.score < 62) {
    let last = null;
    lineInfo.forEach(info => {
      if (info.excluded) return;
      info.amounts.forEach(a => {
        if (a.kind === "standard" || a.kind === "space") last = a;
      });
    });
    if (last) consider(last.cents, 38 - kindPenalty[last.kind], true);
  }
  const amountCents = best && best.score >= 30 ? best.cents : null;
  const amountScore = amountCents ? best.score : 0;
  const amountFallback = !!(amountCents && best.fallback);
  let date = null;
  const months = { gen:1, jan:1, ene:1, feb:2, fev:2, mar:3, apr:4, avr:4, abr:4, mag:5, may:5, mai:5, giu:6, jun:6, lug:7, jul:7, ago:8, aug:8, aou:8, set:9, sep:9, ott:10, oct:10, out:10, nov:11, dic:12, dec:12, dez:12 };
  function validDate(d, m, y) {
    if (y < 100) y += 2000;
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCDate() !== d || dt.getUTCMonth() !== m - 1) return null;
    return y + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0");
  }
  // Tutte le date plausibili: preferisci la più recente non futura (oltre 1 giorno).
  const dateCands = [];
  const iso = raw.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (iso) { const v = validDate(+iso[3], +iso[2], +iso[1]); if (v) dateCands.push(v); }
  const dre = /\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})\b/g;
  let dm;
  while ((dm = dre.exec(raw))) { const v = validDate(+dm[1], +dm[2], +dm[3]); if (v) dateCands.push(v); }
  if (!dateCands.length) {
    dm = raw.match(/\b(\d{1,2})[\s\-\.](jan|gen|ene|feb|fev|mar|apr|avr|abr|mag|may|mai|giu|jun|lug|jul|ago|aug|aou|set|sep|ott|oct|out|nov|dic|dec|dez)[a-z]*\.?[\s\-\.,]+(\d{4}|\d{2})\b/i)
      || raw.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/i);
    if (dm) { const v = /^\d/.test(dm[1]) ? validDate(+dm[1], months[dm[2].toLowerCase()], +dm[3])
                                       : validDate(+dm[2], months[dm[1].toLowerCase()], +dm[3]);
              if (v) dateCands.push(v); }
  }
  if (dateCands.length) {
    const limit = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const past = dateCands.filter(d => d <= limit).sort();
    date = past.length ? past[past.length - 1] : dateCands.sort()[0];
  }
  let currency = null;
  const curPatterns = [["EUR",/€|\bEUR\b|\beuro/i],["USD",/\$|\bUSD\b|\bdollars?\b/i],["GBP",/£|\bGBP\b|\bpounds?\b/i],
   ["CHF",/\bCHF\b|\bfranken\b/i],["JPY",/¥|\bJPY\b|\byen\b/i],["SEK",/\bSEK\b/i],["NOK",/\bNOK\b/i],["DKK",/\bDKK\b/i],
   ["PLN",/zł|\bPLN\b|\bzloty/i],["CZK",/Kč|\bCZK\b/i],["HUF",/\bHUF\b|\bforint/i],["RON",/\bRON\b|\blei\b/i],
   ["BGN",/лв|\bBGN\b/i],["TRY",/₺|\bTRY\b/i],["AED",/\bAED\b|\bdirham/i],["THB",/฿|\bTHB\b|\bbaht/i],
   ["AUD",/A\$|\bAUD\b/i],["CAD",/C\$|\bCAD\b/i],["BRL",/R\$|\bBRL\b|\breais\b/i],["MXN",/\bMXN\b|\bpesos\b/i],
   ["ZAR",/\bZAR\b|\brand\b/i],["INR",/₹|\bINR\b|\brupees?\b/i],["CNY",/\bCNY\b|\byuan\b/i],["KRW",/₩|\bKRW\b|\bwon\b/i]];
  // La valuta vicino all'importo scelto / alle parole chiave pesa di più.
  const kwText = lineInfo.filter(x=>x.kw>=62).map(x=>x.line).join(" ");
  // Prima i codici espliciti (MXN, BRL...) che vincono sul simbolo $ generico.
  for (const [code] of curPatterns) if (code!=="EUR" && new RegExp("\\b"+code+"\\b","i").test(kwText)) { currency = code; break; }
  if (!currency) for (const [code,re] of [...curPatterns].sort((a,b)=>(a[0]==="USD"||a[0]==="EUR"?1:0)-(b[0]==="USD"||b[0]==="EUR"?1:0)))
    if (re.test(kwText)) { currency = code; break; }
  if (!currency) { let bestN=0; for (const [code,re] of curPatterns) {
    const n=(raw.match(new RegExp(re.source,"gi"))||[]).length;
    if (n>bestN){bestN=n;currency=code;} } }
  if (!currency && /totale|importo|pagato|scontrino/.test(raw.toLowerCase())) currency = "EUR";
  return { amountCents, amountScore, amountFallback, date, currency };
}
// Punteggio per scegliere l'orientamento migliore tra più letture OCR.
function scoreOcrResult(r) {
  if (!r) return -1;
  const f = r.found || {};
  let s = 0;
  if (f.amountCents) s += 100 + Math.min(f.amountScore || 0, 110);
  if (f.date) s += 80;
  s += Math.max(0, Math.min(100, r.confidence || 0)) * 0.5;
  const t = String(r.text || "").toLowerCase();
  if (/totale|importo|scontrino|documento|total|gesamt|montant|importe|receipt|rechnung/.test(t)) s += 20;
  if (f.currency && f.currency !== "EUR") s += 15;
  s += Math.min(t.replace(/[^a-zà-ù]/g, "").length, 400) / 40;
  return s;
}
function chooseBestOcrResult(results) {
  let best = null;
  (results || []).forEach(r => { if (!best || scoreOcrResult(r) > scoreOcrResult(best)) best = r; });
  return best;
}
function setOcrStatus(msg) {
  const el = document.getElementById("efOcrStatus");
  if (el) el.textContent = msg || "";
}
let tesseractLoading = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (!tesseractLoading) tesseractLoading = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
    s.onload = () => window.Tesseract ? resolve(window.Tesseract) : reject(new Error("OCR non disponibile"));
    s.onerror = () => { tesseractLoading = null; reject(new Error("OCR non caricato (sei offline?)")); };
    document.head.appendChild(s);
  });
  return tesseractLoading;
}
// Prepara varianti ruotate e migliorate per l'OCR: scala di grigi,
// contrasto allungato, upscale del testo piccolo. Niente threshold duro.
async function makeOcrVariants(file) {
  let img = await createImageBitmap(file).catch(() => null);
  let w, h;
  if (img) { w = img.width; h = img.height; }
  else {
    img = await new Promise((res, rej) => {
      const i = new Image(); const u = URL.createObjectURL(file);
      i.onload = () => { URL.revokeObjectURL(u); res(i); };
      i.onerror = rej; i.src = u;
    });
    w = img.naturalWidth; h = img.naturalHeight;
  }
  // Foto orizzontale: lo scontrino è quasi certamente girato di lato.
  const angles = w > h ? [90, 270, 0, 180] : [0, 90, 270, 180];
  return angles.map(angle => {
    const swap = angle === 90 || angle === 270;
    const scale = Math.min(2.2, 2200 / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round((swap ? h : w) * scale));
    canvas.height = Math.max(1, Math.round((swap ? w : h) * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(angle * Math.PI / 180);
    ctx.drawImage(img, -w * scale / 2, -h * scale / 2, w * scale, h * scale);
    try {
      const id = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = id.data;
      let lo = 255, hi = 0;
      for (let i = 0; i < d.length; i += 16) {
        const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        if (g < lo) lo = g; if (g > hi) hi = g;
      }
      const range = Math.max(1, hi - lo);
      for (let i = 0; i < d.length; i += 4) {
        let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        g = Math.max(0, Math.min(255, (g - lo) * 255 / range));
        // Threshold molto leggero: scurisce solo i grigi già scuri.
        if (g < 140) g = g * 0.75;
        d[i] = d[i + 1] = d[i + 2] = g;
      }
      ctx.putImageData(id, 0, 0);
    } catch (e) { /* preprocessing facoltativo */ }
    return { angle, canvas };
  });
}
async function readReceiptOcr(file, token) {
  setOcrStatus("Lettura scontrino in corso… puoi intanto compilare a mano.");
  try {
    const T = await loadTesseract();
    const variants = await makeOcrVariants(file).catch(() => [{ angle: 0, canvas: file }]);
    const results = [];
    for (let i = 0; i < variants.length; i++) {
      if (token !== ocrToken) return;
      const v = variants[i];
      setOcrStatus("Lettura scontrino in corso… " + (i + 1) + "/" + variants.length +
                   (v.angle ? " (provo a girarlo)" : "") + " — puoi intanto compilare a mano.");
      try {
        const langEl = document.getElementById("efOcrLang");
        const lang = (langEl && langEl.value) || "ita+eng";
        const { data } = await T.recognize(v.canvas, lang, {
          logger: m => { if (token === ocrToken && m.status === "recognizing text")
            setOcrStatus("Lettura scontrino in corso… " + (i + 1) + "/" + variants.length +
                         " · " + Math.round((m.progress || 0) * 100) + "%"); }
        });
        const found = parseReceiptText(data && data.text);
        results.push({ angle: v.angle, text: data && data.text, confidence: data && data.confidence, found });
        // Risultato già convincente: non serve provare gli altri orientamenti.
        if (found.amountCents && found.amountScore >= 95 && found.date &&
            (data.confidence || 0) >= 55) break;
      } catch (e) { /* prova il prossimo orientamento */ }
    }
    if (token !== ocrToken) return;
    const best = chooseBestOcrResult(results);
    const found = best ? best.found : { amountCents: null, date: null };
    const amtEl = document.getElementById("efAmount");
    const dateEl = document.getElementById("efDate");
    if (!amtEl || !dateEl) return;
    const applied = [];
    if (found.currency && CUR[found.currency]) {
      const curEl = document.getElementById("efCurrency");
      if (curEl && curEl.value !== found.currency &&
          (!amtEl.value.trim() || confirm("Sullo scontrino leggo la valuta " + found.currency + ". La imposto?"))) {
        curEl.value = found.currency; applied.push("valuta"); onCurrencyChange();
      }
    }
    if (found.amountCents) {
      const val = (found.amountCents / 100).toFixed(2).replace(".", ",");
      if (!amtEl.value.trim()) { amtEl.value = val; applied.push("importo"); }
      else if (parseMoney(amtEl.value) !== found.amountCents &&
               confirm("Sullo scontrino leggo un importo di " + fmtMoney(found.amountCents, found.currency || "EUR") +
                       ", diverso da quello inserito. Lo sostituisco?")) {
        amtEl.value = val; applied.push("importo");
      }
    }
    if (found.date) {
      const userDate = dateEl.value && dateEl.value !== today();
      if (!userDate) { if (dateEl.value !== found.date) applied.push("data"); dateEl.value = found.date; }
      else if (dateEl.value !== found.date &&
               confirm("Sullo scontrino leggo la data " + fmtDate(found.date) +
                       ", diversa da quella inserita. La sostituisco?")) {
        dateEl.value = found.date; applied.push("data");
      }
    }
    if (applied.length) {
      const what = applied.join(", ") + (applied.length > 1 ? " riconosciuti" : " riconosciuto/a");
      let msg = "✅ " + what + " dallo scontrino: controlla prima di salvare.";
      if (found.amountFallback && applied.includes("importo"))
        msg += " L'importo è una proposta da controllare bene.";
      if (!found.amountCents) msg += " Importo da inserire a mano.";
      if (!found.date) msg += " Data da inserire a mano.";
      setOcrStatus(msg);
    }
    else if (found.amountCents || found.date)
      setOcrStatus("Ho letto qualcosa dallo scontrino ma ho lasciato i tuoi valori: controlla importo e data.");
    else
      setOcrStatus("Non sono riuscito a leggere importo e data: inseriscili a mano. " +
                   "Aiuta fotografare lo scontrino dritto, ben illuminato e da vicino.");
  } catch (e) {
    if (token === ocrToken)
      setOcrStatus("Lettura automatica non riuscita (serve internet la prima volta): inserisci importo e data a mano.");
  }
}
if (typeof module !== "undefined" && module.exports)
  module.exports = { parseReceiptText, scoreOcrResult, chooseBestOcrResult, convertToEurCents, CURRENCIES, balances, settlements, equalShares, assignedShares, scaleShares, rebaseGroupToEur, baseCurrency };
async function onReceiptFile(input) {
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  try {
    toast("Preparo la foto dello scontrino…");
    pendingReceipt = await compressReceipt(file);
    receiptRemoved = false;
    updateReceiptPreview();
    toast("Scontrino pronto da salvare");
    readReceiptOcr(file, ++ocrToken);
  } catch (e) { toast("Foto non leggibile: prova con un'altra immagine."); }
}
function removeReceipt() {
  ocrToken++; setOcrStatus("");
  pendingReceipt = null; receiptRemoved = true; updateReceiptPreview();
}
function updateReceiptPreview() {
  const box = document.getElementById("efReceiptBox"); if (!box) return;
  const g = group();
  const e = editingExpense ? g.expenses.find(x => x.id === editingExpense) : null;
  const url = pendingReceipt ? pendingReceipt.dataUrl : (!receiptRemoved ? receiptUrl(e) : null);
  box.innerHTML = url
    ? `<img src="${esc(url)}" alt="Anteprima scontrino" style="max-width:100%;max-height:220px;border-radius:12px;border:1px solid var(--line)">
       <div class="actions"><button type="button" class="warn" onclick="removeReceipt()">Rimuovi scontrino</button></div>`
    : `<p class="muted">Nessuno scontrino allegato.</p>`;
}
async function uploadReceipt(g, expenseId) {
  const path = g.inviteCode + "/" + expenseId + ".jpg";
  const res = await fetch(CFG.SUPABASE_URL.replace(/\/$/, "") + "/storage/v1/object/scontrini/" + path, {
    method: "POST",
    headers: {
      "apikey": CFG.SUPABASE_ANON_KEY,
      "Authorization": "Bearer " + CFG.SUPABASE_ANON_KEY,
      "Content-Type": "image/jpeg",
      "x-upsert": "true"
    },
    body: pendingReceipt.blob
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(res.status === 404 || /bucket/i.test(t)
      ? "bucket «scontrini» non trovato su Supabase: riesegui supabase-setup.sql aggiornato"
      : "caricamento scontrino fallito (" + res.status + ")");
  }
  return path;
}
async function deleteReceiptFile(path) {
  if (!path || !CLOUD) return;
  try {
    await fetch(CFG.SUPABASE_URL.replace(/\/$/, "") + "/storage/v1/object/scontrini/" + path, {
      method: "DELETE",
      headers: { "apikey": CFG.SUPABASE_ANON_KEY, "Authorization": "Bearer " + CFG.SUPABASE_ANON_KEY }
    });
  } catch (e) {}
}

/* ---------- Calcoli ---------- */
function balances(g) {
  const b = {}; g.members.forEach(m => b[m.id] = 0);
  g.expenses.forEach(e => {
    if (b[e.payerId] === undefined) b[e.payerId] = 0;
    b[e.payerId] += e.amountCents;
    Object.entries(e.shares || {}).forEach(([id, c]) => { if (b[id] === undefined) b[id] = 0; b[id] -= c; });
  });
  g.payments.forEach(p => {
    if (b[p.fromId] === undefined) b[p.fromId] = 0;
    if (b[p.toId] === undefined) b[p.toId] = 0;
    b[p.fromId] += p.amountCents; b[p.toId] -= p.amountCents;
  });
  return b;
}
function settlements(g) {
  const b = balances(g);
  const debtors = Object.entries(b).filter(([, v]) => v < 0).map(([id, v]) => ({ id, amt: -v })).sort((a, b2) => b2.amt - a.amt);
  const creditors = Object.entries(b).filter(([, v]) => v > 0).map(([id, v]) => ({ id, amt: v })).sort((a, b2) => b2.amt - a.amt);
  const out = []; let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amt = Math.min(debtors[i].amt, creditors[j].amt);
    if (amt > 0) out.push({ fromId: debtors[i].id, toId: creditors[j].id, amountCents: amt });
    debtors[i].amt -= amt; creditors[j].amt -= amt;
    if (debtors[i].amt === 0) i++;
    if (creditors[j].amt === 0) j++;
  }
  return out;
}
function equalShares(amount, ids) {
  const base = Math.floor(amount / ids.length); let rest = amount - base * ids.length; const s = {};
  ids.forEach(id => { s[id] = base + (rest > 0 ? 1 : 0); if (rest > 0) rest--; });
  return s;
}
// "Addebita a": l'intera spesa è a carico delle persone
// selezionate, ripartita in parti uguali solo tra loro. Chi ha pagato
// è fuori, salvo che venga selezionato esplicitamente.
function assignedShares(amount, ids){ return equalShares(amount, ids); }
function scaleShares(shares, newTotal){
  const ids=Object.keys(shares||{}); if(!ids.length) return {};
  const oldTotal=ids.reduce((a,id)=>a+(shares[id]||0),0);
  if(!oldTotal) return equalShares(newTotal, ids);
  const out={}; let assigned=0;
  ids.forEach((id,i)=>{
    if(i===ids.length-1) out[id]=newTotal-assigned;
    else { out[id]=Math.round(shares[id]/oldTotal*newTotal); assigned+=out[id]; }
  });
  return out;
}
// Conversione/chiusura in euro: ribasa importi, quote e rimborsi del
// gruppo dalla valuta del gruppo all'euro con il tasso scelto, e registra
// l'operazione. Gli importi originali delle spese restano nello storico.
function rebaseGroupToEur(g, rate, date){
  const from=baseCurrency(g);
  const before=balances(g);
  const conv={date:date||today(), fromCurrency:from, toCurrency:"EUR", rate,
    balancesBefore:{...before},
    balancesAfter:Object.fromEntries(Object.entries(before).map(([id,v])=>[id,Math.round(v*rate)]))};
  g.expenses.forEach(e=>{
    const eurCents=Math.round(e.amountCents*rate);
    e.shares=scaleShares(e.shares, eurCents);
    if((e.currency||from)===from) e.exchangeRate=rate;
    e.amountCents=eurCents;
  });
  g.payments.forEach(p=>{ p.amountCents=Math.round(p.amountCents*rate); p.currency="EUR"; });
  g.baseCurrency="EUR";
  g.conversions=[...(g.conversions||[]), conv];
  return conv;
}

/* ---------- Viste ---------- */
function statusBanner() {
  if (CLOUD) {
    const when = lastSync ? " Ultimo aggiornamento " + lastSync.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" }) + "." : "";
    return `<div class="banner cloud"><b>Sincronizzazione attiva.</b> I gruppi con codice invito sono condivisi tra telefoni Android e iPhone.${when}
    <div class="actions"><button onclick="refreshAllCloud(false)">Aggiorna ora</button>
    <button onclick="joinForm()">Entra con un codice invito</button></div></div>`;
  }
  return `<div class="banner local"><b>Modalità locale.</b> Supabase non è ancora configurato in <b>config.js</b>: i dati restano solo su questo telefono, come nell'APK. Segui il README per attivare la sincronizzazione.</div>`;
}
function render() {
  const app = document.getElementById("app"), fab = document.getElementById("fab");
  if (view.name === "home") {
    document.getElementById("title").textContent = "Conti in Comune";
    document.getElementById("subtitle").textContent = CLOUD ? "Spese di gruppo sincronizzate, senza account" : "Spese di gruppo, senza account e senza costi";
    fab.textContent = "+ Gruppo"; fab.onclick = () => groupForm();
    let html = statusBanner() + pushCardHtml();
    if (!db.groups.length) {
      html += `<div class="card empty"><h2>Nessun gruppo</h2><p>Crea il primo gruppo, ad esempio “Viaggio Sicilia”, “Casa” o “Amici”${CLOUD ? ", oppure entra in un gruppo esistente con il suo codice invito" : ""}.</p>
      <div class="actions"><button class="primary" onclick="groupForm()">Crea gruppo</button>
      ${CLOUD ? `<button onclick="joinForm()">Ho un codice invito</button>` : ""}</div></div>
      <div class="card"><h3>Come funziona</h3><p class="small">Aggiungi le persone e le spese: l'app calcola saldi e rimborsi minimi per pareggiare.${CLOUD ? " Condividi il codice invito del gruppo: chi lo inserisce sul suo telefono, Android o iPhone, vede e modifica le stesse spese." : ""}</p></div>`;
      app.innerHTML = html;
      return;
    }
    html += db.groups.map(g => {
      const total = g.expenses.reduce((s, e) => s + e.amountCents, 0);
      const pend = settlements(g).length;
      return `<div class="card group" onclick="openGroup('${g.id}')">
        <div class="row"><div class="avatar">${esc(g.name.trim().charAt(0).toUpperCase() || "G")}</div>
        <div class="grow"><h2>${esc(g.name)} <span class="badge ${g.cloud ? "cloud" : "local"}">${g.cloud ? "CONDIVISO" : "SOLO QUI"}</span></h2>
        <div class="muted">${g.members.length} persone · ${g.expenses.length} spese · totale ${money(total,g)}${baseCurrency(g)!=="EUR"?" · conti in "+baseCurrency(g):""}</div>
        <div class="small ${pend ? "neg" : "pos"}">${pend ? pend + " rimborsi da fare" : "Tutti in pari"}</div></div><div>›</div></div></div>`;
    }).join("");
    app.innerHTML = html;
    return;
  }
  const g = group(); if (!g) { view = { name: "home", groupId: null, tab: "spese" }; render(); return; }
  document.getElementById("title").textContent = g.name;
  document.getElementById("subtitle").textContent = g.members.map(m => m.name).join(", ") + (g.cloud ? " · codice " + g.inviteCode : " · solo su questo telefono");
  fab.textContent = "+ Spesa"; fab.onclick = () => expenseForm();
  let html = `<button class="ghost" onclick="goHome()">‹ Tutti i gruppi</button>
  <div class="tabs">
    ${[["spese", "Spese"], ["saldi", "Saldi e rimborsi"], ["storico", "Storico"], ["gruppo", "Gruppo"]].map(([k, l]) => `<button class="${view.tab === k ? "on" : ""}" onclick="setTab('${k}')">${l}</button>`).join("")}
  </div>`;
  if (view.tab === "spese") html += expensesHtml(g);
  else if (view.tab === "saldi") html += balancesHtml(g);
  else if (view.tab === "storico") html += historyHtml(g);
  else html += groupHtml(g);
  app.innerHTML = html;
}
function goHome() { view = { name: "home", groupId: null, tab: "spese" }; render(); }
function openGroup(id) {
  view = { name: "group", groupId: id, tab: "spese" }; render();
  const g = group();
  if (g && g.cloud) refreshCloudGroup(g.inviteCode).then(() => render()).catch(() => {});
}
function setTab(t) { view.tab = t; render(); }

function expensesHtml(g) {
  const total = g.expenses.reduce((s, e) => s + e.amountCents, 0);
  let h = `<div class="card"><div class="row"><div class="grow"><div class="muted">Totale spese</div><h2>${money(total,g)}</h2></div>
  <button onclick="shareSummary()">Condividi riepilogo</button></div></div>`;
  if (!g.expenses.length) return h + `<div class="card empty">Nessuna spesa. Tocca “+ Spesa” per aggiungerne una.</div>`;
  const list = [...g.expenses].sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.createdAt - a.createdAt);
  return h + `<div class="card">` + list.map(e => {
    const parts = Object.keys(e.shares || {}).map(id => memberName(g, id)).join(", ");
    const assigned=e.splitType==="assigned";
    return `<div class="item"><div class="row">${receiptThumb(e)}<div class="grow"><b>${esc(e.desc)}</b>
    <div class="muted">${fmtDate(e.date)} · pagato da ${esc(memberName(g, e.payerId))}</div>
    <div class="small">${assigned?"Addebita a: ":"Divisa tra: "}${esc(parts)}</div></div>
    <div class="money">${money(e.amountCents,g)}${e.currency && e.currency!==baseCurrency(g) ? `<div class="muted">${fmtMoney(e.originalAmountCents ?? e.amountCents, e.currency)} · tasso ${Number(e.exchangeRate||1).toLocaleString("it-IT",{maximumFractionDigits:6})}</div>` : ""}</div></div>
    <div class="actions"><button onclick="expenseForm('${e.id}')">Modifica</button>
    <button class="warn" onclick="deleteExpense('${e.id}')">Elimina</button></div></div>`;
  }).join("") + `</div>`;
}
function balancesHtml(g) {
  const b = balances(g), s = settlements(g);
  let h = `<div class="card"><h2>Saldi</h2>` + g.members.map(m => {
    const v = b[m.id] || 0;
    const txt = v > 0 ? "deve ricevere " + money(v,g) : v < 0 ? "deve dare " + money(-v,g) : "in pari";
    return `<div class="item row"><div class="avatar">${esc(m.name.charAt(0).toUpperCase())}</div>
    <div class="grow"><b>${esc(m.name)}</b><div class="muted">${txt}</div></div>
    <div class="money ${v > 0 ? "pos" : v < 0 ? "neg" : ""}">${v > 0 ? "+" : ""}${money(v,g)}</div></div>`;
  }).join("") + `</div>`;
  h += `<div class="card"><h2>Rimborsi per pareggiare</h2>`;
  if (!s.length) h += `<p class="pos"><b>Tutti in pari.</b></p>`;
  else h += s.map((x, i) => `<div class="item"><div class="row"><div class="grow"><b>${esc(memberName(g, x.fromId))}</b> → <b>${esc(memberName(g, x.toId))}</b></div>
    <div class="money">${money(x.amountCents,g)}</div></div>
    <div class="actions"><button class="primary" onclick="markPaid(${i})">Segna come pagato</button></div></div>`).join("");
  h += `<div class="actions"><button onclick="paymentForm()">Registra un pagamento</button>
  <button onclick="shareSummary()">Condividi riepilogo</button></div></div>`;
  if (baseCurrency(g)!=="EUR") h += `<div class="card"><h2>Conti in ${baseCurrency(g)}</h2>
    <p class="small">Saldi e rimborsi restano in ${baseCurrency(g)}, senza conversione continua. Quando decidete di chiudere, convertite il saldo in euro con il tasso di quel giorno.</p>
    <div class="actions"><button class="primary" onclick="convertForm()">Converti saldo in euro / Chiudi in euro</button></div></div>`;
  (g.conversions||[]).slice().reverse().forEach(c=>{
    h += `<div class="card"><h3>Conversione in euro del ${fmtDate(c.date)}</h3>
    <p class="small">Saldo convertito da ${esc(c.fromCurrency)} a EUR con tasso 1 ${esc(c.fromCurrency)} = ${Number(c.rate).toLocaleString("it-IT",{maximumFractionDigits:6})} €.</p></div>`;
  });
  return h;
}
function historyHtml(g) {
  const ev = [];
  g.expenses.forEach(e => { const assigned=e.splitType==="assigned";
    const parts=Object.keys(e.shares||{}).map(id=>memberName(g,id)).join(", ");
    ev.push({ date: e.date, createdAt: e.createdAt, html:
      `<b>Spesa:</b> ${esc(e.desc)} — ${money(e.amountCents,g)}${e.currency && e.currency!==baseCurrency(g) ? " ("+fmtMoney(e.originalAmountCents ?? e.amountCents, e.currency)+" × "+Number(e.exchangeRate||1).toLocaleString("it-IT",{maximumFractionDigits:6})+")" : ""} pagati da ${esc(memberName(g, e.payerId))}${assigned ? ", addebita a "+esc(parts) : ""}` + (receiptUrl(e) ? ` <button class="ghost" onclick="showReceipt('${e.id}')">🧾 Scontrino</button>` : "") }); });
  g.payments.forEach(p => ev.push({ date: p.date, createdAt: p.createdAt, id: p.id, html: `<b>Rimborso:</b> ${esc(memberName(g, p.fromId))} → ${esc(memberName(g, p.toId))} — ${fmtMoney(p.amountCents, p.currency||baseCurrency(g))}${p.note ? " · " + esc(p.note) : ""}` }));
  (g.conversions||[]).forEach(c => ev.push({ date: c.date, createdAt: 0, html: `<b>Conversione in euro:</b> saldo convertito da ${esc(c.fromCurrency)} a EUR, tasso 1 ${esc(c.fromCurrency)} = ${Number(c.rate).toLocaleString("it-IT",{maximumFractionDigits:6})} €. Da qui i conti sono in euro.` }));
  ev.sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.createdAt - a.createdAt);
  if (!ev.length) return `<div class="card empty">Nessuna attività.</div>`;
  return `<div class="card"><h2>Storico</h2>` + ev.map(x => `<div class="item"><div class="muted">${fmtDate(x.date)}</div><div>${x.html}</div>
  ${x.id ? `<div class="actions"><button class="warn" onclick="deletePayment('${x.id}')">Elimina rimborso</button></div>` : ""}</div>`).join("") + `</div>`;
}
function groupHtml(g) {
  let invite = "";
  if (g.cloud) {
    invite = `<div class="card"><h2>Codice invito</h2>
    <p class="small">Chi inserisce questo codice sul suo telefono, Android o iPhone, entra nel gruppo e vede le stesse spese. Condividilo solo con le persone del gruppo: chi ha il codice può vedere e modificare tutto.</p>
    <div class="code">${esc(g.inviteCode)}</div>
    <div class="actions"><button class="primary" onclick="shareInvite()">Condividi invito</button>
    <button onclick="copyInvite()">Copia codice</button></div>
    <div class="actions"><button onclick="leaveGroup()">Esci dal gruppo su questo telefono</button></div></div>`;
  } else if (CLOUD) {
    invite = `<div class="card"><h2>Gruppo locale</h2><p class="small">Questo gruppo esiste solo su questo telefono. I gruppi nuovi creati ora nascono già condivisi con codice invito.</p></div>`;
  }
  const curCard = `<div class="card"><h2>Valuta del gruppo</h2>
  <p class="small">I conti di questo gruppo sono in <b>${baseCurrency(g)}</b>${baseCurrency(g)!=="EUR" ? ": saldi e rimborsi restano in questa valuta finché non convertite il saldo in euro dalla scheda Saldi." : "."}
  ${g.expenses.length||g.payments.length ? " Con spese già inserite la valuta si cambia solo con la conversione del saldo." : " Puoi cambiarla ora, prima di inserire spese: utile in vacanza: qualsiasi valuta straniera supportata resta la valuta di spese e saldi finché non converti il saldo in euro."}</p>
  <label>Valuta dei conti</label><select id="groupCurrency">
  ${CURRENCIES.map(c=>`<option value="${c[0]}" ${baseCurrency(g)===c[0]?"selected":""}>${c[0]} ${c[1]} — ${c[2]}</option>`).join("")}</select>
  <div class="actions"><button onclick="setGroupCurrency()">Salva valuta del gruppo</button>
  ${baseCurrency(g)!=="EUR" ? `<button class="primary" onclick="convertForm()">Converti saldo in euro</button>` : ""}</div></div>`;
  return pushCardHtml() + invite + curCard + `<div class="card"><h2>Persone</h2><div class="chips">${g.members.map(m => `<span class="chip">${esc(m.name)}</span>`).join("")}</div>
  <label>Aggiungi persona</label><input id="newMember" placeholder="Nome">
  <div class="actions"><button class="primary" onclick="addMember()">Aggiungi</button></div>
  <p class="muted">Le persone con spese o rimborsi non vengono rimosse, per non perdere lo storico.</p></div>
  <div class="card"><h2>Gruppo</h2><label>Nome gruppo</label><input id="groupName" value="${esc(g.name)}">
  <div class="actions"><button onclick="renameGroup()">Salva nome</button>
  <button onclick="shareSummary()">Condividi riepilogo</button></div>
  <div class="actions"><button class="warn" onclick="deleteGroup()">${g.cloud ? "Elimina gruppo per tutti" : "Elimina gruppo"}</button></div></div>`;
}

/* ---------- Modali e azioni ---------- */
function openModal(html) { document.getElementById("sheet").innerHTML = html; document.getElementById("modal").classList.add("open"); }
function closeModal() { document.getElementById("modal").classList.remove("open"); editingExpense = null; pendingReceipt = null; receiptRemoved = false; }
document.getElementById("modal").addEventListener("click", e => { if (e.target.id === "modal") closeModal(); });

function groupForm() {
  openModal(`<h2>Nuovo gruppo</h2>
  <label>Nome</label><input id="gfName" placeholder="Es. Viaggio Sicilia">
  <label>Persone, una per riga o separate da virgola</label>
  <textarea id="gfMembers" placeholder="Tommaso&#10;Maria&#10;Luca"></textarea>
  <label>Valuta dei conti</label><select id="gfCurrency">
  ${CURRENCIES.map(c=>`<option value="${c[0]}">${c[0]} ${c[1]} — ${c[2]}</option>`).join("")}</select>
  <p class="muted">Euro per i conti normali. In vacanza puoi tenere tutto in qualsiasi valuta straniera supportata (dollari, franchi, sterline…) e convertire il saldo in euro solo alla fine.</p>
  ${CLOUD ? `<p class="muted">Il gruppo nascerà condiviso: riceverai un codice invito da dare agli altri telefoni.</p>` : `<p class="muted">Modalità locale: il gruppo resterà solo su questo telefono.</p>`}
  <div class="actions"><button onclick="closeModal()">Annulla</button>
  <button class="primary" id="gfCreate" onclick="createGroup()">Crea gruppo</button></div>`);
  setTimeout(() => document.getElementById("gfName").focus(), 50);
}
async function createGroup() {
  const name = document.getElementById("gfName").value.trim();
  const names = document.getElementById("gfMembers").value.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
  const gfCur = (document.getElementById("gfCurrency")||{}).value || "EUR";
  if (!name) return toast("Scrivi il nome del gruppo");
  if (names.length < 2) return toast("Servono almeno 2 persone");
  if (CLOUD) {
    const btn = document.getElementById("gfCreate"); btn.disabled = true; btn.textContent = "Creo…";
    const data = await cloudOp("cic_create_group", { p_name: name, p_members: names });
    if (data === undefined) { btn.disabled = false; btn.textContent = "Crea gruppo"; return; }
    const g = cloudGroupFromServer(data);
    db.groups.push(g); save();
    if (gfCur!=="EUR") {
      const ok = await cloudOp("cic_set_group_currency", { p_code: g.inviteCode, p_currency: gfCur });
      if (ok===undefined) toast("Gruppo creato in euro: per la valuta "+gfCur+" riesegui supabase-setup.sql aggiornato, poi impostala dalla scheda Gruppo.");
      else { g.baseCurrency=gfCur; save(); }
    }
    closeModal(); openGroup(g.id);
    toast("Gruppo creato. Codice invito: " + g.inviteCode);
    view.tab = "gruppo"; render();
    return;
  }
  const g = { id: uid(), name, cloud: false, baseCurrency: gfCur, conversions: [], members: names.map(n => ({ id: uid(), name: n })), expenses: [], payments: [], createdAt: Date.now() };
  db.groups.push(g); save(); closeModal(); openGroup(g.id); toast("Gruppo creato");
}
function joinForm(prefill) {
  openModal(`<h2>Entra in un gruppo</h2>
  <p class="small">Inserisci il codice invito che ti ha dato chi ha creato il gruppo. Funziona uguale su Android e iPhone.</p>
  <label>Codice invito</label><input id="jfCode" placeholder="Es. K7M2QX4P" autocapitalize="characters" autocomplete="off" value="${esc(prefill || "")}">
  <div class="actions"><button onclick="closeModal()">Annulla</button>
  <button class="primary" id="jfJoin" onclick="joinGroup()">Entra nel gruppo</button></div>`);
  setTimeout(() => document.getElementById("jfCode").focus(), 50);
}
async function joinGroup() {
  const code = document.getElementById("jfCode").value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length < 6) return toast("Codice troppo corto");
  const btn = document.getElementById("jfJoin"); btn.disabled = true; btn.textContent = "Cerco…";
  try {
    const g = await refreshCloudGroup(code);
    if (!g) { btn.disabled = false; btn.textContent = "Entra nel gruppo"; return toast("Codice non trovato. Controlla le lettere e riprova."); }
    closeModal(); openGroup(g.id); toast("Sei nel gruppo “" + g.name + "”");
  } catch (e) {
    btn.disabled = false; btn.textContent = "Entra nel gruppo";
    toast("Non riesco a collegarmi: " + e.message);
  }
}
async function addMember() {
  const g = group(), v = document.getElementById("newMember").value.trim();
  if (!v) return toast("Scrivi un nome");
  if (g.members.some(m => m.name.toLowerCase() === v.toLowerCase())) return toast("Persona già presente");
  if (g.cloud) {
    const data = await cloudOp("cic_add_member", { p_code: g.inviteCode, p_name: v }, "Persona aggiunta");
    if (data === undefined) return;
    await refreshCloudGroup(g.inviteCode).catch(() => {});
  } else {
    g.members.push({ id: uid(), name: v }); save(); toast("Persona aggiunta");
  }
  render();
}
async function renameGroup() {
  const g = group(), v = document.getElementById("groupName").value.trim();
  if (!v) return toast("Nome vuoto");
  if (g.cloud) {
    const data = await cloudOp("cic_rename_group", { p_code: g.inviteCode, p_name: v }, "Nome salvato");
    if (data === undefined) return;
    await refreshCloudGroup(g.inviteCode).catch(() => {});
  } else { g.name = v; save(); toast("Nome salvato"); }
  render();
}
async function deleteGroup() {
  const g = group();
  const msg = g.cloud
    ? "Eliminare il gruppo “" + g.name + "” per TUTTI i telefoni collegati? Le spese spariscono ovunque."
    : "Eliminare il gruppo “" + g.name + "” e tutte le sue spese?";
  if (!confirm(msg)) return;
  if (g.cloud) {
    const data = await cloudOp("cic_delete_group", { p_code: g.inviteCode }, "Gruppo eliminato per tutti");
    if (data === undefined) return;
  } else toast("Gruppo eliminato");
  db.groups = db.groups.filter(x => x.id !== g.id); save(); goHome();
}
function leaveGroup() {
  const g = group();
  if (!confirm("Uscire dal gruppo “" + g.name + "” solo su questo telefono? Gli altri continueranno a vederlo. Per rientrare servirà il codice " + g.inviteCode + ".")) return;
  db.groups = db.groups.filter(x => x.id !== g.id); save(); goHome(); toast("Uscito dal gruppo su questo telefono");
}
function inviteText(g) {
  const url = location.origin + location.pathname + "?code=" + encodeURIComponent(g.inviteCode);
  return "Entra nel gruppo “" + g.name + "” su Conti in Comune.\nApri " + url + "\noppure inserisci il codice invito: " + g.inviteCode;
}
async function shareInvite() {
  const g = group(), text = inviteText(g);
  if (navigator.share) { try { await navigator.share({ title: "Conti in Comune — " + g.name, text }); return; } catch (e) {} }
  try { await navigator.clipboard.writeText(text); toast("Invito copiato"); } catch (e) { prompt("Copia l'invito:", text); }
}
async function copyInvite() {
  const g = group();
  try { await navigator.clipboard.writeText(g.inviteCode); toast("Codice copiato: " + g.inviteCode); }
  catch (e) { prompt("Copia il codice:", g.inviteCode); }
}

function expenseForm(id) {
  const g = group(); editingExpense = id || null; pendingReceipt = null; receiptRemoved = false;
  const e = id ? g.expenses.find(x => x.id === id) : null;
  const participants = e ? Object.keys(e.shares || {}) : g.members.map(m => m.id);
  const custom = e && e.splitType === "custom";
  const assigned = e && e.splitType === "assigned";
  const base = baseCurrency(g);
  openModal(`<h2>${e ? "Modifica spesa" : "Nuova spesa"}</h2>
  <label>Descrizione</label><input id="efDesc" placeholder="Es. Cena, benzina, hotel" value="${e ? esc(e.desc) : ""}">
  <label>Importo</label><input id="efAmount" inputmode="decimal" placeholder="Es. 42,50" oninput="updateConversion()" value="${e ? ((e.originalAmountCents ?? e.amountCents) / 100).toFixed(2).replace(".", ",") : ""}">
  <label>Valuta</label><select id="efCurrency" onchange="onCurrencyChange()">
    ${CURRENCIES.map(c=>`<option value="${c[0]}" ${((e&&e.currency)||base)===c[0]?"selected":""}>${c[0]} ${c[1]} — ${c[2]}</option>`).join("")}</select>
  <div id="efRateBox" style="display:${e&&e.currency&&e.currency!==base?"block":"none"}">
    <label id="efRateLabel">Tasso di conversione nei conti in ${base} (modificabile)</label>
    <input id="efRate" inputmode="decimal" placeholder="Es. 0,92" oninput="updateConversion()" value="${e&&e.exchangeRate?String(e.exchangeRate).replace(".",","):""}">
    <p class="muted" id="efRateInfo"></p>
    <div class="actions"><button type="button" onclick="refreshRate()">Aggiorna tasso alla data della spesa</button></div>
  </div>
  <p class="muted" id="efConverted"></p>
  <label>Chi ha pagato</label><select id="efPayer" onchange="onPayerChange()">${g.members.map(m => `<option value="${m.id}" ${e && e.payerId === m.id ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select>
  <label>Data</label><input id="efDate" type="date" value="${e ? e.date : today()}" onchange="onCurrencyChange()">
  <label>Divisione</label><select id="efSplit" onchange="toggleCustom()">
    <option value="equal" ${!custom && !assigned ? "selected" : ""}>In parti uguali</option>
    <option value="assigned" ${assigned ? "selected" : ""}>Addebita a</option>
    <option value="custom" ${custom ? "selected" : ""}>Quote personalizzate</option></select>
  <label id="efPartLabel">${assigned?"Addebita a":"Partecipanti"}</label>
  ${g.members.map(m => `<div class="check"><input type="checkbox" class="efPart" value="${m.id}" ${participants.includes(m.id) ? "checked" : ""}>
    <span class="grow">${esc(m.name)}</span>
    <input class="amt efQuote" data-id="${m.id}" inputmode="decimal" placeholder="${(CUR[base]||{}).sym||base} quota" style="display:${custom ? "block" : "none"}"
      value="${custom && e.shares[m.id] !== undefined ? (e.shares[m.id] / 100).toFixed(2).replace(".", ",") : ""}"></div>`).join("")}
  <p class="muted" id="efSplitInfo">${assigned?"L'intera spesa è a carico delle persone selezionate, in parti uguali tra loro. Chi ha pagato è escluso, salvo selezionarlo.":"Con le quote personalizzate, la somma delle quote deve essere uguale all'importo."}</p>
  <label>Scontrino (facoltativo)</label>
  <div id="efReceiptBox"></div>
  <input type="file" id="efReceiptCamera" accept="image/*" capture="environment" style="display:none" onchange="onReceiptFile(this)">
  <input type="file" id="efReceiptGallery" accept="image/*" style="display:none" onchange="onReceiptFile(this)">
  <div class="actions">
    <button type="button" onclick="document.getElementById('efReceiptCamera').click()">📷 Fotografa scontrino</button>
    <button type="button" onclick="document.getElementById('efReceiptGallery').click()">🖼 Dalla galleria</button>
  </div>
  <label>Lingua scontrino</label><select id="efOcrLang">
    <option value="ita+eng" selected>Italiano + inglese (automatico)</option>
    <option value="eng">Inglese</option><option value="deu">Tedesco</option>
    <option value="fra">Francese</option><option value="spa">Spagnolo</option>
    <option value="por">Portoghese</option><option value="ita">Solo italiano</option></select>
  <p class="muted" id="efOcrStatus" role="status" aria-live="polite"></p>
  <p class="muted">La foto viene ridimensionata prima del salvataggio. L'app prova a leggere importo e data sul telefono: controllali sempre prima di salvare.${g.cloud ? " Nei gruppi condivisi lo scontrino è visibile a chi ha il codice invito." : " Resta solo su questo telefono."}</p>
  <div class="actions"><button onclick="closeModal()">Annulla</button>
  <button class="primary" id="efSave" onclick="saveExpense()">${e ? "Salva modifiche" : "Aggiungi"}</button></div>`);
  updateReceiptPreview(); updateConversion();
}
function efSplit(){ const el=document.getElementById("efSplit"); return el?el.value:"equal"; }
function onPayerChange(force){
  if (efSplit()!=="assigned" || (editingExpense && !force)) return;
  const payer=document.getElementById("efPayer").value;
  document.querySelectorAll(".efPart").forEach(x=>x.checked = x.value!==payer);
}
function toggleCustom() {
  const mode = efSplit(), custom = mode === "custom", assigned = mode === "assigned";
  document.querySelectorAll(".efQuote").forEach(x => x.style.display = custom ? "block" : "none");
  document.getElementById("efPartLabel").textContent = assigned ? "Addebita a" : "Partecipanti";
  document.getElementById("efSplitInfo").textContent = assigned
    ? "L'intera spesa è a carico delle persone selezionate, in parti uguali tra loro. Chi ha pagato è escluso, salvo selezionarlo."
    : "Con le quote personalizzate, la somma delle quote deve essere uguale all'importo.";
  if (assigned && !editingExpense) onPayerChange(true);
  if (!assigned && !editingExpense) document.querySelectorAll(".efPart").forEach(x=>x.checked=true);
}
function efCurrency(){ const el=document.getElementById("efCurrency"); return el?el.value:"EUR"; }
function efRate(){ const el=document.getElementById("efRate"); const v=el?parseFloat(String(el.value).replace(",",".")):NaN; return isFinite(v)&&v>0?v:NaN; }
function updateConversion(){
  const box=document.getElementById("efConverted"); if(!box) return;
  const g=group(), base=baseCurrency(g);
  const code=efCurrency(), orig=parseMoney(document.getElementById("efAmount").value);
  const lbl=document.getElementById("efRateLabel");
  if(lbl) lbl.textContent="Tasso: 1 "+code+" = … "+base+" (modificabile)";
  if(code===base){ box.textContent = base!=="EUR" ? "Conti in "+base+": nessuna conversione, il saldo resta in "+base+"." : ""; return; }
  const rate=efRate();
  box.textContent = isFinite(orig)&&orig>0&&isFinite(rate)
    ? fmtMoney(orig,code)+" = "+fmtMoney(convertToEurCents(orig,rate),base)+" (saldi e divisioni in "+base+")"
    : "Inserisci importo e tasso per vedere la conversione in "+base+".";
}
async function refreshRate(){
  const g=group(), base=baseCurrency(g);
  const code=efCurrency(); if(code===base) return;
  const info=document.getElementById("efRateInfo");
  const date=(document.getElementById("efDate")||{}).value||today();
  if(info) info.textContent="Cerco il tasso…";
  try{ const r=await fetchRate(code,date,base);
    document.getElementById("efRate").value=String(r.rate).replace(".",",");
    if(info) info.textContent="Tasso "+r.source+" del "+fmtDate(r.date)+". Puoi correggerlo a mano.";
  }catch(e){ if(info) info.textContent="Tasso non disponibile (offline?): inseriscilo a mano, es. dal cambio applicato dalla carta."; }
  updateConversion();
}
function onCurrencyChange(){
  const base=baseCurrency(group());
  const code=efCurrency(), box=document.getElementById("efRateBox");
  if(box) box.style.display = code===base ? "none" : "block";
  if(code!==base && !isFinite(efRate())) refreshRate(); else updateConversion();
}
async function saveExpense() {
  const g = group();
  const desc = document.getElementById("efDesc").value.trim();
  const base = baseCurrency(g);
  const originalAmount = parseMoney(document.getElementById("efAmount").value);
  const currency = efCurrency();
  const exchangeRate = currency===base ? 1 : efRate();
  const amount = isFinite(originalAmount) && isFinite(exchangeRate)
    ? convertToEurCents(originalAmount, exchangeRate) : NaN;
  const payerId = document.getElementById("efPayer").value;
  const date = document.getElementById("efDate").value || today();
  const splitType = efSplit();
  const ids = [...document.querySelectorAll(".efPart:checked")].map(x => x.value);
  if (!desc) return toast("Scrivi la descrizione");
  if (!isFinite(originalAmount) || originalAmount <= 0) return toast("Importo non valido");
  if (currency!==base && !isFinite(exchangeRate)) return toast("Inserisci il tasso di cambio in "+base+" (o tocca Aggiorna tasso)");
  if (!isFinite(amount) || amount <= 0) return toast("Importo convertito non valido");
  if (!ids.length) return toast(splitType==="assigned" ? "Scegli almeno una persona a cui caricare la spesa" : "Scegli almeno un partecipante");
  let shares;
  if (splitType === "assigned") shares = assignedShares(amount, ids);
  else if (splitType === "equal") shares = equalShares(amount, ids);
  else {
    shares = {}; let sum = 0;
    for (const id of ids) {
      const q = parseMoney(document.querySelector(`.efQuote[data-id="${id}"]`).value);
      if (!isFinite(q) || q < 0) return toast("Quota non valida per " + memberName(g, id));
      shares[id] = q; sum += q;
    }
    if (sum !== amount) return toast("Le quote sommano " + money(sum,g) + ", devono fare " + money(amount,g));
  }
  const expenseId = editingExpense || uid();
  const existing = editingExpense ? g.expenses.find(x => x.id === editingExpense) : null;
  if (g.cloud) {
    let receiptPath = existing ? (existing.receiptPath || null) : null;
    let receiptWarning = "";
    if (pendingReceipt) {
      try { receiptPath = await uploadReceipt(g, expenseId); }
      catch (err) { receiptWarning = " Spesa salvata, ma scontrino NON caricato: " + err.message + ". Riprova dalla modifica spesa."; }
    } else if (receiptRemoved) {
      if (receiptPath) deleteReceiptFile(receiptPath);
      receiptPath = null;
    }
    markOwn(expenseId);
    const payload = { id: expenseId, description: desc, amount_cents: amount, payer_id: payerId, expense_date: date, split_type: splitType, shares, receipt_path: receiptPath, currency, original_amount_cents: originalAmount, exchange_rate: exchangeRate };
    let data;
    try { data = await rpc("cic_upsert_expense", { p_code: g.inviteCode, p_expense: payload }); }
    catch (err) {
      // Database non ancora aggiornato (colonne valuta / divisione "a carico di"):
      if (/split_type|check|currency|original_amount|exchange_rate|column|schema cache/i.test(err.message) && currency===base) {
        const { currency:_c, original_amount_cents:_o, exchange_rate:_r, ...legacy } = payload;
        legacy.split_type = "equal"; // quote già corrette: saldi giusti ovunque
        data = await cloudOp("cic_upsert_expense", { p_code: g.inviteCode, p_expense: legacy },
          (splitType==="assigned" ? "Spesa salvata: addebita ai selezionati (saldi corretti; riesegui supabase-setup.sql per la dicitura su tutti i telefoni)" : (editingExpense ? "Spesa modificata" : "Spesa aggiunta")) + receiptWarning);
      } else if (/split_type|check|currency|original_amount|exchange_rate|column|schema cache/i.test(err.message)) {
        return toast("Per salvare spese in valuta diversa dai conti devi prima rieseguire supabase-setup.sql aggiornato su Supabase. La spesa NON è stata salvata.");
      } else return toast("Non salvato online: " + err.message);
      if (data === undefined) return;
      await refreshCloudGroup(g.inviteCode).catch(() => {});
      closeModal(); view.tab = "spese"; render(); return;
    }
    toast((editingExpense ? "Spesa modificata" : "Spesa aggiunta") + receiptWarning);
    if (!editingExpense) notifyOthers(g, "expense", expenseId);
    await refreshCloudGroup(g.inviteCode).catch(() => {});
  } else {
    const receipt = pendingReceipt ? pendingReceipt.dataUrl
      : (receiptRemoved ? null : (existing ? (existing.receipt || null) : null));
    if (editingExpense) {
      Object.assign(existing, { desc, amountCents: amount, currency, originalAmountCents: originalAmount, exchangeRate, payerId, date, splitType, shares, receipt });
    } else {
      g.expenses.push({ id: expenseId, desc, amountCents: amount, currency, originalAmountCents: originalAmount, exchangeRate, payerId, date, splitType, shares, receipt, createdAt: Date.now() });
    }
    if (!save()) {
      // Memoria del telefono piena (di solito per gli scontrini): salva la spesa senza foto.
      const saved = g.expenses.find(x => x.id === expenseId);
      if (saved) saved.receipt = null;
      if (save()) toast("Spesa salvata, ma scontrino NON salvato: memoria del telefono piena. Elimina qualche scontrino vecchio.");
      else toast("Salvataggio non riuscito: memoria del telefono piena.");
    } else toast(editingExpense ? "Spesa modificata" : "Spesa aggiunta");
  }
  closeModal(); view.tab = "spese"; render();
}
async function deleteExpense(id) {
  const g = group(), e = g.expenses.find(x => x.id === id);
  if (!confirm("Eliminare la spesa “" + e.desc + "”" + (g.cloud ? " per tutti i telefoni" : "") + "?")) return;
  if (g.cloud) {
    if (e.receiptPath) deleteReceiptFile(e.receiptPath);
    const data = await cloudOp("cic_delete_expense", { p_code: g.inviteCode, p_expense_id: id }, "Spesa eliminata");
    if (data === undefined) return;
    await refreshCloudGroup(g.inviteCode).catch(() => {});
  } else {
    g.expenses = g.expenses.filter(x => x.id !== id); save(); toast("Spesa eliminata");
  }
  render();
}
async function addPaymentRecord(g, fromId, toId, amount, date, note) {
  if (g.cloud) {
    const payId = uid(); markOwn(payId);
    const data = await cloudOp("cic_add_payment", {
      p_code: g.inviteCode,
      p_payment: { id: payId, from_id: fromId, to_id: toId, amount_cents: amount, payment_date: date, note: note || "", currency: baseCurrency(g) }
    }, "Rimborso registrato");
    if (data === undefined) return false;
    notifyOthers(g, "payment", payId);
    await refreshCloudGroup(g.inviteCode).catch(() => {});
    return true;
  }
  g.payments.push({ id: uid(), fromId, toId, amountCents: amount, currency: baseCurrency(g), date, note: note || "", createdAt: Date.now() });
  save(); toast("Rimborso registrato");
  return true;
}
async function markPaid(i) {
  const g = group(), s = settlements(g)[i]; if (!s) return;
  if (await addPaymentRecord(g, s.fromId, s.toId, s.amountCents, today(), "")) render();
}
function paymentForm() {
  const g = group();
  openModal(`<h2>Registra pagamento</h2>
  <label>Chi paga</label><select id="pfFrom">${g.members.map(m => `<option value="${m.id}">${esc(m.name)}</option>`).join("")}</select>
  <label>Chi riceve</label><select id="pfTo">${g.members.map((m, i) => `<option value="${m.id}" ${i === 1 ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select>
  <label>Importo in ${baseCurrency(g)}</label><input id="pfAmount" inputmode="decimal" placeholder="Es. 20,00">
  <label>Data</label><input id="pfDate" type="date" value="${today()}">
  <label>Nota facoltativa</label><input id="pfNote" placeholder="Es. contanti, bonifico">
  <div class="actions"><button onclick="closeModal()">Annulla</button>
  <button class="primary" onclick="savePayment()">Registra</button></div>`);
}
async function savePayment() {
  const g = group();
  const fromId = document.getElementById("pfFrom").value, toId = document.getElementById("pfTo").value;
  const amount = parseMoney(document.getElementById("pfAmount").value);
  if (fromId === toId) return toast("Chi paga e chi riceve devono essere diversi");
  if (!isFinite(amount) || amount <= 0) return toast("Importo non valido");
  const ok = await addPaymentRecord(g, fromId, toId, amount,
    document.getElementById("pfDate").value || today(),
    document.getElementById("pfNote").value.trim());
  if (ok) { closeModal(); view.tab = "saldi"; render(); }
}
async function deletePayment(id) {
  const g = group();
  if (!confirm("Eliminare questo rimborso dallo storico" + (g.cloud ? " per tutti i telefoni" : "") + "?")) return;
  if (g.cloud) {
    const data = await cloudOp("cic_delete_payment", { p_code: g.inviteCode, p_payment_id: id }, "Rimborso eliminato");
    if (data === undefined) return;
    await refreshCloudGroup(g.inviteCode).catch(() => {});
  } else {
    g.payments = g.payments.filter(x => x.id !== id); save(); toast("Rimborso eliminato");
  }
  render();
}
async function setGroupCurrency(){
  const g=group(), code=document.getElementById("groupCurrency").value;
  if (code===baseCurrency(g)) return toast("Valuta già impostata: "+code);
  if (g.expenses.length || g.payments.length)
    return toast("Con spese già inserite non si cambia valuta così: usa “Converti saldo in euro” nella scheda Saldi, oppure crea un nuovo gruppo in "+code+".");
  if (g.cloud) {
    const data=await cloudOp("cic_set_group_currency",{p_code:g.inviteCode,p_currency:code});
    if (data===undefined) return toast("Valuta non salvata: riesegui supabase-setup.sql aggiornato su Supabase, poi riprova.");
    await refreshCloudGroup(g.inviteCode).catch(()=>{});
  } else { g.baseCurrency=code; save(); }
  toast("Conti del gruppo in "+code); render();
}
function convertForm(){
  const g=group(), base=baseCurrency(g), s=settlements(g);
  openModal(`<h2>Converti saldo in euro</h2>
  <p class="small">I conti sono in <b>${base}</b>. Convertendo, saldi, spese e rimborsi vengono ribasati in euro con il tasso scelto e da quel momento il gruppo è in euro. L'operazione resta nello storico. Gli importi originali delle spese non si perdono.</p>
  <div class="card">${s.length ? s.map(x=>`<div class="item row"><div class="grow"><b>${esc(memberName(g,x.fromId))}</b> → <b>${esc(memberName(g,x.toId))}</b></div><div class="money">${fmtMoney(x.amountCents,base)}</div></div>`).join("") : `<p class="pos"><b>Tutti in pari in ${base}.</b></p>`}</div>
  <label>Data conversione</label><input id="cvDate" type="date" value="${today()}" onchange="refreshConvertRate()">
  <label>Tasso: 1 ${base} = … euro (modificabile)</label>
  <input id="cvRate" inputmode="decimal" placeholder="Es. 0,92" oninput="updateConvertPreview()">
  <p class="muted" id="cvRateInfo"></p>
  <div class="actions"><button type="button" onclick="refreshConvertRate()">Aggiorna tasso</button></div>
  <p class="muted" id="cvPreview"></p>
  <div class="actions"><button onclick="closeModal()">Annulla</button>
  <button class="primary" onclick="doConvert()">Converti in euro</button></div>`);
  refreshConvertRate();
}
function cvRate(){ const el=document.getElementById("cvRate"); const v=el?parseFloat(String(el.value).replace(",",".")):NaN; return isFinite(v)&&v>0?v:NaN; }
function updateConvertPreview(){
  const g=group(), base=baseCurrency(g), rate=cvRate(), box=document.getElementById("cvPreview");
  if(!box) return;
  const s=settlements(g);
  box.textContent = isFinite(rate)
    ? (s.length ? "Dopo la conversione: "+s.map(x=>memberName(g,x.fromId)+" → "+memberName(g,x.toId)+": "+eur(Math.round(x.amountCents*rate))).join(" · ")
                : "Saldo già in pari: il gruppo passerà in euro senza rimborsi.")
    : "Inserisci il tasso per vedere i rimborsi in euro.";
}
async function refreshConvertRate(){
  const g=group(), base=baseCurrency(g), info=document.getElementById("cvRateInfo");
  const date=(document.getElementById("cvDate")||{}).value||today();
  if(info) info.textContent="Cerco il tasso…";
  try{ const r=await fetchRate(base,date,"EUR");
    document.getElementById("cvRate").value=String(r.rate).replace(".",",");
    if(info) info.textContent="Tasso "+r.source+" del "+fmtDate(r.date)+". Puoi correggerlo a mano.";
  }catch(e){ if(info) info.textContent="Tasso non disponibile (offline?): inseriscilo a mano."; }
  updateConvertPreview();
}
async function doConvert(){
  const g=group(), base=baseCurrency(g), rate=cvRate();
  const date=(document.getElementById("cvDate")||{}).value||today();
  if(!isFinite(rate)) return toast("Inserisci il tasso di conversione in euro");
  if(!confirm("Convertire i conti da "+base+" a euro con tasso 1 "+base+" = "+String(rate).replace(".",",")+" €? Da ora saldi e nuove spese saranno in euro.")) return;
  if (g.cloud) {
    const data=await cloudOp("cic_convert_group",{p_code:g.inviteCode,p_rate:rate,p_date:date});
    if (data===undefined) return toast("Conversione NON fatta: riesegui supabase-setup.sql aggiornato su Supabase, poi riprova.");
    await refreshCloudGroup(g.inviteCode).catch(()=>{});
  } else { rebaseGroupToEur(g,rate,date); save(); }
  closeModal(); view.tab="saldi"; render();
  toast("Saldo convertito in euro. Ora i conti sono in euro.");
}
function summaryText(g) {
  const b = balances(g), s = settlements(g);
  const total = g.expenses.reduce((x, e) => x + e.amountCents, 0);
  let t = "Conti in Comune — " + g.name + " (conti in " + baseCurrency(g) + ")\nTotale spese: " + money(total,g) + "\n\nSaldi:\n";
  g.members.forEach(m => {
    const v = b[m.id] || 0;
    t += "• " + m.name + ": " + (v > 0 ? "deve ricevere " + money(v,g) : v < 0 ? "deve dare " + money(-v,g) : "in pari") + "\n";
  });
  t += "\nRimborsi per pareggiare:\n";
  t += s.length ? s.map(x => "• " + memberName(g, x.fromId) + " → " + memberName(g, x.toId) + ": " + money(x.amountCents,g)).join("\n") : "• Tutti in pari";
  t += "\n\nSpese:\n";
  t += g.expenses.length ? [...g.expenses].sort((a, b2) => (a.date || "").localeCompare(b2.date || ""))
    .map(e => "• " + fmtDate(e.date) + " " + e.desc + ": " + money(e.amountCents,g) + " pagati da " + memberName(g, e.payerId)
      + (e.splitType==="assigned" ? ", addebita a " + Object.keys(e.shares||{}).map(id=>memberName(g,id)).join(", ") : "")).join("\n") : "• Nessuna spesa";
  if (g.cloud) t += "\n\nCodice invito gruppo: " + g.inviteCode;
  return t;
}
async function shareSummary() {
  const g = group(), text = summaryText(g);
  if (navigator.share) { try { await navigator.share({ title: g.name, text }); return; } catch (e) {} }
  try { await navigator.clipboard.writeText(text); toast("Riepilogo copiato"); } catch (e) { prompt("Copia il riepilogo:", text); }
}

/* ---------- Avvio, invito da link, aggiornamento automatico ---------- */
render();
(function init() {
  const params = new URLSearchParams(location.search);
  const code = (params.get("code") || "").trim().toUpperCase();
  if (code && CLOUD) {
    const known = db.groups.find(g => g.cloud && g.inviteCode === code);
    if (known) openGroup(known.id);
    else joinForm(code);
    history.replaceState(null, "", location.pathname);
  }
  if (CLOUD) {
    refreshAllCloud(true);
    syncPushSubscriptions();
    setInterval(() => { if (!document.hidden) refreshAllCloud(true); }, 20000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshAllCloud(true); });
    window.addEventListener("focus", () => refreshAllCloud(true));
    window.addEventListener("online", () => refreshAllCloud(true));
  }
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    // Aggiornamenti: chi tiene l'app aperta a lungo (schermata home) deve
    // ricevere le versioni nuove senza chiuderla. Controlliamo quando
    // l'app torna in primo piano e, se c'è una versione nuova, mostriamo
    // un avviso toccabile invece di ricaricare da soli: così una spesa
    // in inserimento non si perde.
    const hadController = !!navigator.serviceWorker.controller;
    let updateShown = false;
    const showUpdate = () => {
      if (updateShown || !hadController) return;
      updateShown = true;
      const bar = document.createElement("button");
      bar.className = "updatebar";
      bar.textContent = "Nuova versione disponibile — tocca per aggiornare";
      bar.onclick = () => location.reload();
      document.body.appendChild(bar);
    };
    navigator.serviceWorker.addEventListener("controllerchange", showUpdate);
    navigator.serviceWorker.register("sw.js").then(reg => {
      let lastCheck = 0;
      const check = () => {
        const now = Date.now();
        if (now - lastCheck < 60000) return;
        lastCheck = now;
        reg.update().catch(() => {});
      };
      document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
      window.addEventListener("focus", check);
      setInterval(() => { if (!document.hidden) check(); }, 30 * 60000);
    }).catch(() => {});
  }
})();
