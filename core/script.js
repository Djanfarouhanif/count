
"use strict";
/* ============================================================
   DONNÉES CENTRALISÉES — serveur Node + data.json
   Rien n'est codé en dur : tout vit dans data.json, lu/écrit via
   l'API (/api/data) du mini-serveur server.js.
   DEFAULT_CATS / freshState ne servent QUE de secours si l'API
   est injoignable (ex. fichier ouvert en file:// sans serveur).
============================================================ */
const API = "/api/data";
const LS_KEY = "monbudget_cache_v1";   // cache local (fonctionnement hors-ligne)
let online = false;                     // serveur/cloud joignable ?
let dirty  = false;                     // changements locaux pas encore synchronisés ?
const DEFAULT_CATS = [
  {id:"nourriture", name:"Food",              icon:"🍚", color:"#0e9f6e", bucket:"besoins", limit:60000},
  {id:"transport",  name:"Transport",         icon:"🚕", color:"#2f6fed", bucket:"besoins", limit:36000},
  {id:"loyer",      name:"Rent & Bills",      icon:"🏠", color:"#7c3aed", bucket:"besoins", limit:10000},
  {id:"loisirs",    name:"Leisure",           icon:"🎉", color:"#f59e0b", bucket:"loisirs", limit:0},
  {id:"telecom",    name:"Phone / Internet",  icon:"📱", color:"#06b6d4", bucket:"besoins", limit:0},
  {id:"imprevus",   name:"Unexpected",        icon:"⚡", color:"#ef4444", bucket:"loisirs", limit:0},
  {id:"autre",      name:"Other",             icon:"🧾", color:"#7a8a99", bucket:"loisirs", limit:0},
];
// catégorie utilisée pour les dettes remboursées (créée à la demande, pas imposée)
const DEBT_CAT_ID = "remb_dette";
const DEBT_CAT = {id:DEBT_CAT_ID, name:"Debt repayment", icon:"💳", color:"#e11d48", bucket:"besoins", limit:0};

function freshState(){
  return {
    pin: "",                 // code de verrouillage (vide = pas de code)
    salaireMensuel: 300000, // salaire crédité automatiquement chaque mois
    salaireDepuis: "",       // mois "YYYY-MM" à partir duquel le salaire est crédité
    rule: {besoins:50, loisirs:30, epargne:20},
    cats: DEFAULT_CATS,
    income: [],        // rentrées d'argent {id, amount, note, date(ISO), auto?, month?, debtId?}
    tx: [],            // dépenses {id, amount, catId, note, date(ISO), debtId?}
    savings: [],       // mouvements d'épargne {id, target:"reserve"|goalId, amount(+/-), date(ISO)}
    reserve: 0,        // épargne de sécurité = réserve libre (sans cible)
    soldeAdjust: 0,    // correction manuelle du SEUL argent global (n'entre dans aucun historique/stat)
    spentSavings: 0,   // épargne d'objectifs supprimés comme « argent utilisé » (reste hors du solde)
    lostLoans: 0,      // prêts jamais remboursés (supprimés comme « argent perdu ») : restent hors du solde
    recurrents: [],    // dépenses automatiques {id, amount, catId, note, day(1-28), since:"YYYY-MM", active, skips:[]}
    debts: [],         // dettes/créances {id, type:"dette"|"creance", person, amount, note, date, settled, settledDate}
                       //   réglée -> un vrai mouvement (tx ou income) portant debtId est créé
                       //   créance lent:true = argent prêté : sort du disponible tant qu'il n'est pas
                       //   remboursé, sans être une dépense ; le remboursement n'est pas un revenu
    goals: [],         // objectifs d'achat {id, name, target, saved, due}
    events: [],        // événements planifiés {id, name, date:"YYYY-MM-DD", time, place, cost, note, status:"prevu"|"annule"}
                       //   payé -> une dépense portant eventId est créée
    notes: [],         // post-it {id, text (1re ligne = titre), color, pinned, createdAt, updatedAt}
    routines: [],      // routines {id, title, icon, slot:"matin"|"jour"|"soir", days:[0..6], createdAt}
    routineLog: {},    // routines cochées par jour {"YYYY-MM-DD": [ids]}
    vision: {statement:"", seeded:false, items:[]},   // 3e app « Vision Board »
    businesses: [],    // 2e app « My Business » : {id, name, icon, desc, start, status, notes, tasks:[], entries:[]}
    plans: [],         // objectifs perso {id, title, why, measure:{target, unit} | null, logs:[{id, date, amount}], createdAt, doneAt}
                       //   measure = null -> objectif simple, sans suivi des heures : on le marque atteint à la main
                       //   (ex : 5000 h ; chaque jour on ajoute son temps, la date de fin est prévue d'après le rythme)
  };
}

let S = null;            // rempli au démarrage par load()
let dataLoaded = false;  // true si les données ont bien été chargées depuis le serveur
let needsSave = false;   // true si normalize a fait une migration à persister

// images de départ du Vision Board (core/vision/), avec leurs dimensions pour une mosaïque stable
const VISION_DEFAULT = [["v01.jpg",402,604],["v02.jpg",750,1000],["v03.jpg",736,981],["v04.jpg",667,1000],["v05.jpg",467,350],["v06.jpg",532,1000],["v07.jpg",736,920],["v08.jpg",563,1000],["v09.jpg",563,1000],["v10.jpg",736,981],["v11.jpg",480,800],["v12.jpg",563,1000],["v13.jpg",736,981],["v14.jpg",750,1000],["v15.jpg",563,1000],["v16.jpg",563,1000],["v17.jpg",480,800],["v18.jpg",562,1000],["v19.jpg",736,981],["v20.jpg",562,1000],["v21.jpg",651,1000],["v22.jpg",667,1000],["v23.jpg",714,1000],["v24.jpg",562,1000],["v25.jpg",667,1000],["v26.jpg",648,1000],["v27.jpg",736,552],["v28.jpg",562,1000],["v29.jpg",563,1000],["v30.jpg",735,974],["v31.jpg",562,1000],["v32.jpg",736,914],["v33.jpg",1000,1000]];
// catégorie des dépenses venues de My Business (créée seulement s'il y a des écritures)
const BIZ_CAT = {id:"business", name:"Business", icon:"🏪", color:"#141414", bucket:"besoins", limit:0};
const bizMirrorNote = (b, e) => b.name + (e.label ? " · " + e.label : "");
function normalize(s){
  s = s || {};
  s.pin = typeof s.pin === "string" ? s.pin : "";
  s.updatedAt = typeof s.updatedAt === "string" ? s.updatedAt : ""; // horodatage pour la synchro
  // migration : ancien champ "revenu" -> "salaireMensuel"
  if(s.salaireMensuel === undefined && s.revenu !== undefined) s.salaireMensuel = s.revenu;
  s.salaireMensuel = Number(s.salaireMensuel) || 0;
  s.salaireDepuis  = s.salaireDepuis || "";
  s.rule   = s.rule || {besoins:50, loisirs:30, epargne:20};
  s.cats   = (s.cats && s.cats.length) ? s.cats : DEFAULT_CATS;
  s.cats.forEach(c=>{ c.limit = Number(c.limit) || 0; }); // plafond mensuel par catégorie
  // passage de l'app en anglais : les catégories par défaut gardées sous leur nom français d'origine
  // sont renommées (un nom choisi par l'utilisateur n'est jamais touché)
  const CAT_EN = {nourriture:["Nourriture","Food"], transport:["Transport","Transport"], loyer:["Loyer & Charges","Rent & Bills"],
    loisirs:["Loisirs","Leisure"], telecom:["Tél / Internet","Phone / Internet"], imprevus:["Imprévus","Unexpected"], autre:["Autre","Other"]};
  s.cats.forEach(c=>{ const m = CAT_EN[c.id]; if(m && c.name===m[0]){ c.name = m[1]; needsSave = true; } });
  (s.income||[]).forEach(i=>{ if(i.auto && i.note==="Salaire"){ i.note = "Salary"; needsSave = true; } });
  s.income  = s.income || [];
  s.savings = s.savings || [];
  s.debts   = s.debts || [];
  s.goals   = s.goals || [];
  s.events  = s.events || [];
  s.notes   = s.notes  || [];
  s.plans   = s.plans  || [];
  s.routines = (s.routines || []).map(r=>({...r,
    slot: ["matin","jour","soir"].includes(r.slot) ? r.slot : "matin",
    days: Array.isArray(r.days) && r.days.length ? r.days.map(Number) : [0,1,2,3,4,5,6]}));
  s.routineLog = s.routineLog && typeof s.routineLog==="object" && !Array.isArray(s.routineLog) ? s.routineLog : {};
  s.businesses = (s.businesses || []).map(b=>({...b,
    status: ["active","paused","closed"].includes(b.status) ? b.status : "active",
    notes: b.notes || "",
    tasks: Array.isArray(b.tasks) ? b.tasks : [],
    entries: (Array.isArray(b.entries) ? b.entries : []).map(e=>({...e, type: e.type==="in" ? "in" : "out", amount: Number(e.amount)||0}))}));
  s.plans.forEach(p=>{
    delete p.due;   // plus de date limite : la fin vient de la prévision
    p.measure = p.measure && Number(p.measure.target)>0
      ? {target:Number(p.measure.target), unit:String(p.measure.unit||"h")} : null;
    p.logs = (p.logs||[]).map(l=>({...l, amount:Number(l.amount)||0})).filter(l=>l.date && l.amount>0);
    // (les anciennes actions à cocher, fonction retirée, restent dans p.actions sans être affichées)
  });
  s.events.forEach(e=>{ e.cost = Number(e.cost) || 0; e.status = e.status==="annule" ? "annule" : "prevu"; });
  s.tx      = s.tx || [];
  // migration : sépare l'épargne de sécurité (réserve) des objectifs d'achat.
  // L'ancien « Fonds d'urgence » devient la réserve de sécurité.
  if(s.reserve === undefined){
    s.reserve = 0;
    const i = s.goals.findIndex(g=>g.id==="urgence");
    if(i>=0){ s.reserve += Number(s.goals[i].saved)||0; s.goals.splice(i,1); }
    needsSave = true;
  }
  s.reserve = Number(s.reserve) || 0;
  s.soldeAdjust = Number(s.soldeAdjust) || 0;
  s.spentSavings = Number(s.spentSavings) || 0;   // épargne d'objectifs supprimés car « argent utilisé »
  s.lostLoans = Number(s.lostLoans) || 0;         // prêts supprimés comme « argent perdu »
  s.recurrents = s.recurrents || [];
  s.recurrents.forEach(r=>{
    r.amount = Number(r.amount) || 0;
    r.day    = Math.min(28, Math.max(1, Number(r.day) || 1));
    r.active = r.active !== false;
    r.skips  = r.skips || [];
  });
  // migration : un règlement de dette/créance devient un VRAI mouvement d'argent.
  // Avant, le solde global lisait directement les lignes réglées : supprimer une dette
  // déjà payée faisait bouger l'argent global. Maintenant le règlement crée une dépense
  // (dette payée) ou un revenu (créance reçue) relié par debtId ; la ligne de dette ne
  // sert plus qu'au suivi. Le solde reste identique avant/après migration.
  s.debts.forEach(d=>{
    if(!d.settled || d.lent) return;
    const linked = d.type==="dette" ? s.tx.some(t=>t.debtId===d.id)
                                    : s.income.some(i=>i.debtId===d.id);
    if(linked) return;
    const when = d.settledDate || d.date || todayISO();
    const amt  = Number(d.amount) || 0;
    if(d.type==="dette"){
      if(!s.cats.some(c=>c.id===DEBT_CAT_ID)) s.cats.push({...DEBT_CAT});
      s.tx.push({id:uid(), amount:amt, catId:DEBT_CAT_ID, note:debtLabel(d), date:when, debtId:d.id});
    }else{
      s.income.push({id:uid(), amount:amt, note:debtLabel(d), date:when, debtId:d.id});
    }
    needsSave = true;
  });
  delete s.revenu;
  // Vision Board : on ajoute une seule fois les images de départ (une image retirée ne revient pas)
  s.vision = s.vision && typeof s.vision==="object" && !Array.isArray(s.vision) ? s.vision : {};
  s.vision.statement = s.vision.statement || "";
  s.vision.items = Array.isArray(s.vision.items) ? s.vision.items.filter(i=>i && i.src) : [];
  s.vision.goals = Array.isArray(s.vision.goals) ? s.vision.goals.filter(g=>g && g.text) : [];
  if(!s.vision.seeded){
    s.vision.items = s.vision.items.concat(VISION_DEFAULT.map(([f,w,h],n)=>({id:"d"+String(n+1).padStart(2,"0"), src:"vision/"+f, w, h, caption:"", cat:"", createdAt:""})));
    s.vision.seeded = true; needsSave = true;
  }
  // argent des business reflété dans le budget : dépense -> S.tx (catégorie « Business »), gain -> S.income.
  // Chaque miroir porte bizEntryId. On recrée ceux qui manquent et on retire ceux dont l'écriture n'existe plus.
  const live = new Map();
  s.businesses.forEach(b=>b.entries.forEach(e=>live.set(e.id, {b, e})));
  const keep = type => x => !x.bizEntryId || (live.has(x.bizEntryId) && live.get(x.bizEntryId).e.type===type);
  const nTx = s.tx.length, nIn = s.income.length;
  s.tx = s.tx.filter(keep("out")); s.income = s.income.filter(keep("in"));
  if(s.tx.length!==nTx || s.income.length!==nIn) needsSave = true;
  if(live.size && !s.cats.some(c=>c.id===BIZ_CAT.id)){ s.cats.push({...BIZ_CAT}); needsSave = true; }
  live.forEach(({b, e})=>{
    const arr = e.type==="out" ? s.tx : s.income;
    if(arr.some(x=>x.bizEntryId===e.id)) return;
    const m = {id:uid(), amount:e.amount, note:bizMirrorNote(b,e), date:e.date+"T12:00:00.000Z", bizId:b.id, bizEntryId:e.id};
    if(e.type==="out") m.catId = BIZ_CAT.id;
    arr.push(m); needsSave = true;
  });
  s.tx.forEach(x=>{ if(x.bizEntryId) x.catId = BIZ_CAT.id; });
  return s;
}
// libellé du mouvement généré par un règlement
function debtLabel(d){
  return (d.type==="dette" ? "Debt repaid · " : "Loan paid back · ") + (d.person || "—");
}

/* ----- Cache local (hors-ligne) ----- */
function lsRead(){ try{ const r=localStorage.getItem(LS_KEY); return r?JSON.parse(r):null; }catch(e){ return null; } }
function lsWrite(d){ try{ localStorage.setItem(LS_KEY, JSON.stringify(d)); }catch(e){} }

async function fetchServer(){
  try{ const res=await fetch(API,{cache:"no-store"}); if(!res.ok) throw 0; return await res.json(); }
  catch(e){ return undefined; } // undefined = serveur injoignable (hors-ligne)
}
async function pushToServer(data){
  try{
    const res=await fetch(API,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
    if(!res.ok) throw 0;
    online=true; dirty=false;
  }catch(e){ online=false; dirty=true; }
  updateSyncBadge();
}

// Lecture : combine cache local + serveur ; le plus récent gagne. Marche hors-ligne.
async function load(){
  const local  = lsRead();
  const server = await fetchServer();
  let chosen;
  if(server !== undefined){
    online = true;
    if(local && (local.updatedAt||"") > (server.updatedAt||"")){
      chosen = local; pushToServer(local);   // le local est plus récent -> on le pousse
    } else {
      chosen = server; dirty = false;
    }
  } else {
    online = false;
    chosen = local || freshState();
    if(local) dirty = true;                   // données locales potentiellement non synchronisées
  }
  dataLoaded = true;
  const norm = normalize(chosen);
  lsWrite(norm);
  updateSyncBadge();
  return norm;
}

// Écriture : TOUJOURS en local (hors-ligne OK), puis tentative vers le serveur.
async function save(){
  S.updatedAt = new Date().toISOString();
  lsWrite(S);
  await pushToServer(S);
}

// Synchronisation (au retour de connexion) : le plus récent gagne.
async function syncNow(){
  const server = await fetchServer();
  if(server === undefined){ online=false; updateSyncBadge(); return; }
  online = true;
  if((server.updatedAt||"") > (S.updatedAt||"")){
    S = normalize(server); lsWrite(S); dirty=false; renderAll();  // le serveur est plus récent
  } else if(dirty || (S.updatedAt||"") > (server.updatedAt||"")){
    await pushToServer(S);                                        // le local est plus récent
  } else {
    dirty=false;
  }
  updateSyncBadge();
}
window.addEventListener("online", ()=>{ toast("Back online — syncing…"); syncNow(); });
window.addEventListener("offline", ()=>{ online=false; updateSyncBadge(); });

// Petit indicateur d'état (en ligne / hors-ligne / à synchroniser)
function updateSyncBadge(){
  const el=$("#syncDot"); if(!el) return;
  if(online && !dirty){ el.textContent="● online";   el.style.color="#0e9f6e"; }
  else if(online && dirty){ el.textContent="● syncing…"; el.style.color="#f59e0b"; }
  else { el.textContent="● offline"; el.style.color="#ef4444"; }
}

/* ============================================================
   UTILITAIRES
============================================================ */
const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const $ = (s,r=document)=>r.querySelector(s);
const $$ = (s,r=document)=>[...r.querySelectorAll(s)];

/* ============================================================
   ICÔNES AU TRAIT (SVG, couleur = texte courant). ico("nom") renvoie le SVG ;
   dans le HTML statique : <i class="ic" data-ic="nom"></i>, rempli par hydrateIcons().
   Les emojis restent réservés à ce que l'utilisateur choisit (catégories, routines).
============================================================ */
const ICO = {
  chart:    '<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>',
  edit:     '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  download: '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M5 21h14"/>',
  lock:     '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  wallet:   '<path d="M20 7V4.5A1.5 1.5 0 0 0 18.5 3H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V5"/><path d="M16.5 14h.01"/>',
  swap:     '<path d="M4 8h14l-4-4"/><path d="M20 16H6l4 4"/>',
  zap:      '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  pie:      '<path d="M21 12A9 9 0 1 1 12 3v9z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15z"/>',
  target:   '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
  briefcase:'<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M3 13h18"/>',
  repeat:   '<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12"/><path d="M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>',
  shield:   '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  search:   '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  "in":     '<circle cx="12" cy="12" r="9"/><path d="M12 7v10M8 13l4 4 4-4"/>',
  out:      '<circle cx="12" cy="12" r="9"/><path d="M12 17V7M8 11l4-4 4 4"/>',
  warn:     '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>',
  danger:   '<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5h.01"/>',
  eye:      '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff:   '<path d="M3 3l18 18"/><path d="M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.8 9.8 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  ok:       '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l3 3 5-6"/>',
  check:    '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  trash:    '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>',
  pause:    '<path d="M9 5v14M15 5v14"/>',
  play:     '<path d="M7 4l13 8-13 8z"/>',
  clock:    '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  place:    '<path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/>',
  calendar: '<rect x="3" y="4.5" width="18" height="16.5" rx="2.5"/><path d="M8 2.5v4M16 2.5v4M3 10h18"/>',
  coins:    '<circle cx="9" cy="9" r="6"/><path d="M15.4 9.6a6 6 0 1 1-5.8 5.8"/>',
  card:     '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M2.5 10h19M6.5 15h4"/>',
  sunrise:  '<path d="M12 3v3M5.6 8.6l1.4 1.4M18.4 8.6 17 10M3 16h18M7 16a5 5 0 0 1 10 0M6 20h12"/>',
  sun:      '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon:     '<path d="M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z"/>',
  flame:    '<path d="M12 22c4 0 7-2.8 7-7 0-4-3-6-4-10-2 2-3 4-3 6-1-1-2-2-2-4-2 2-5 5-5 8 0 4.2 3 7 7 7z"/>',
  pin:      '<path d="M9 3h6l-1 6 4 4H6l4-4z"/><path d="M12 13v8"/>',
  note:     '<path d="M15 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9z"/><path d="M15 3v6h6"/><path d="M7 13h6M7 17h9"/>',
  trophy:   '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4"/><path d="M12 13v4M8 21h8M9 17h6"/>',
  flag:     '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
  undo:     '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  timer:    '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M10 2h4"/>',
  ruler:    '<path d="M3 17 17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>',
  receipt:  '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  bulb:     '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-4 10.5c.8.8 1 1.5 1 2.5h6c0-1 .2-1.7 1-2.5A6 6 0 0 0 12 3z"/>',
  backspace:'<path d="M21 5H9l-6 7 6 7h12z"/><path d="M17 9l-6 6M11 9l6 6"/>',
  plus:     '<path d="M12 5v14M5 12h14"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  image:    '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="M21 15l-5-5L5 21"/>',
  grid:     '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  store:    '<path d="M3 9l1.5-5h15L21 9"/><path d="M3 9h18v1.5a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z"/><path d="M5 12.5V21h14v-8.5"/><path d="M10 21v-5h4v5"/>',
};
function ico(n){
  return `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICO[n]||""}</svg>`;
}
// couleur d'un jeton CSS (pour les graphiques dessinés en canvas, qui suivent ainsi le thème)
const cssv = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
function hydrateIcons(root=document){ root.querySelectorAll("i.ic[data-ic]").forEach(el=>{ el.outerHTML = ico(el.dataset.ic); }); }
hydrateIcons();

function fmt(n){
  n = Math.round(Number(n)||0);
  return n.toLocaleString("fr-FR").replace(/ |,/g," ");
}
function fmtF(n){ return fmt(n)+" FCFA"; }

// On travaille avec un mois "courant" = mois calendaire réel.
function ym(d){ return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0"); }
function nowYM(){ return ym(new Date()); }
function prevYM(){ const d=new Date(); d.setDate(1); d.setMonth(d.getMonth()-1); return ym(d); }
// dates écrites en anglais, sans dépendre de la langue du téléphone : « 30 Nov 2026 », « 30 Nov 2026, 14:05 »
function fmtDate(v){ const d = v instanceof Date ? v : new Date(v); return `${d.getDate()} ${MONTHS[d.getMonth()].slice(0,3)} ${d.getFullYear()}`; }
function fmtDateTime(v){ const d = new Date(v); return `${fmtDate(d)}, ${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`; }
/* Les sélecteurs de date du navigateur s'affichent dans la langue du téléphone (impossible à changer) :
   on écrit donc la date choisie en anglais juste en dessous (« Mon 30 Nov 2026 », « November 2026 »). */
function dateHintText(inp){
  const v = inp.value; if(!v) return "";
  if(inp.type==="month") return monthName(v);
  const d = new Date(v+"T00:00:00"); return isNaN(d) ? "" : `${WEEKDAYS[d.getDay()]} ${fmtDate(d)}`;
}
function decorateDates(root=document){
  root.querySelectorAll('input[type="date"],input[type="month"]').forEach(inp=>{
    let h = inp.nextElementSibling;
    if(!h || !h.classList.contains("dhint")){ h = document.createElement("div"); h.className = "dhint"; inp.after(h); }
    h.textContent = dateHintText(inp);
  });
}
document.addEventListener("input", e=>{ if(e.target.matches && e.target.matches('input[type="date"],input[type="month"]')) decorateDates(e.target.parentElement); });
document.addEventListener("change", e=>{ if(e.target.matches && e.target.matches('input[type="date"],input[type="month"]')) decorateDates(e.target.parentElement); });
function monthName(yms){
  const [y,m] = yms.split("-").map(Number);
  return MONTHS[m-1]+" "+y;
}
function txYM(t){ return t.date.slice(0,7); }
function catById(id){ return S.cats.find(c=>c.id===id) || {name:"Other",icon:"🧾",color:"#7a8a99",bucket:"loisirs"}; }

function txOfMonth(yms){ return S.tx.filter(t=>txYM(t)===yms); }
function totalOfMonth(yms){ return txOfMonth(yms).reduce((a,t)=>a+t.amount,0); }
// mois d'un revenu : un salaire reçu en avance compte pour le mois qu'il paie (i.month)
const incYM = i => (i.auto && i.month) ? i.month : i.date.slice(0,7);
function incomeOfMonth(yms){ return S.income.filter(i=>incYM(i)===yms).reduce((a,i)=>a+i.amount,0); }
function savedOfMonth(yms){ return S.savings.filter(s=>s.date.slice(0,7)===yms).reduce((a,s)=>a+s.amount,0); }

/* ----- ARGENT GLOBAL : tout en découle ----- */
function sumIncome(){ return S.income.reduce((a,i)=>a+i.amount,0); }      // total encaissé (salaires + ponctuels)
function sumExpenses(){ return S.tx.reduce((a,t)=>a+t.amount,0); }         // total dépensé
function sumSaved(){ return (S.reserve||0) + S.goals.reduce((a,g)=>a+(g.saved||0),0); } // réserve sécurité + objectifs
// Les dettes/créances réglées ne sont PAS comptées ici : leur règlement a créé un vrai
// mouvement (dépense ou revenu), déjà pris dans sumExpenses()/sumIncome(). Supprimer une
// ligne de dette ne touche donc plus à l'argent global.
// soldeAdjust = correction manuelle (« mon argent réel est X »). Elle ne touche QUE cette
// ligne : ni l'historique, ni les dépenses du mois, ni les stats par catégorie.
// spentSavings = argent d'objectifs atteints puis supprimés (« argent utilisé ») : il reste hors du solde.
// sumLent = argent prêté pas encore remboursé ; lostLoans = prêts perdus (aucun des deux n'est une dépense).
function sumLent(){ return S.debts.filter(d=>d.type==="creance" && d.lent && !d.settled).reduce((a,d)=>a+d.amount,0); }
function soldeGlobal(){ return sumIncome() - sumExpenses() - sumSaved() - (S.spentSavings||0) - sumLent() - (S.lostLoans||0) + (S.soldeAdjust||0); }

function uid(){ return Date.now().toString(36)+Math.floor(Math.random()*1e4).toString(36); }
function todayISO(){ return new Date().toISOString(); }
function todayDate(){ const d=new Date(); return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"); }
// transforme une date "YYYY-MM-DD" choisie en ISO ; garde l'heure réelle si c'est aujourd'hui
function dateFromInput(dval){ return (!dval || dval===todayDate()) ? todayISO() : dval+"T12:00:00.000Z"; }

/* Crédite automatiquement le salaire pour chaque mois écoulé depuis
   "salaireDepuis" jusqu'au mois courant (une seule entrée auto par mois). */
function ensureSalary(){
  if(!S.salaireMensuel || S.salaireMensuel<=0) return false;
  if(!S.salaireDepuis) S.salaireDepuis = nowYM();
  const cur = nowYM();
  let [y,m] = S.salaireDepuis.split("-").map(Number);
  let changed = false, guard = 0;
  while(guard++ < 1200){
    const yms = y+"-"+String(m).padStart(2,"0");
    if(!S.income.some(i=>i.auto && i.month===yms)){
      S.income.push({id:uid(), amount:S.salaireMensuel, note:"Salary", date:yms+"-01T08:00:00.000Z", auto:true, month:yms});
      changed = true;
    }
    if(yms===cur) break;
    m++; if(m>12){m=1;y++;}
  }
  return changed;
}

function daysInMonth(y,m){ return new Date(y, m, 0).getDate(); }   // m = 1-12
/* Enregistre les DÉPENSES RÉCURRENTES (loyer, internet, abonnements…) pour chaque
   mois écoulé depuis leur création, exactement comme le salaire pour les revenus.
   - une seule dépense par récurrente et par mois (clé recId + recMonth)
   - le mois en cours n'est enregistré qu'à partir du jour d'échéance : on n'anticipe pas
   - une dépense générée puis supprimée à la main n'est pas recréée (liste "skips") */
function ensureRecurrents(){
  if(!S.recurrents || !S.recurrents.length) return false;
  const cur = nowYM(), todayD = new Date().getDate();
  let changed = false;
  S.recurrents.forEach(r=>{
    if(!r.active || !r.amount) return;
    let [y,m] = (r.since || cur).split("-").map(Number);
    let guard = 0;
    while(guard++ < 600){
      const yms = y+"-"+String(m).padStart(2,"0");
      const dueDay = Math.min(r.day || 1, daysInMonth(y,m));
      const tropTot = (yms===cur && todayD < dueDay);      // échéance pas encore arrivée
      const efface  = (r.skips||[]).includes(yms);          // supprimée à la main ce mois-là
      if(!tropTot && !efface && !S.tx.some(t=>t.recId===r.id && t.recMonth===yms)){
        S.tx.push({
          id:uid(), amount:r.amount, catId:r.catId, note:r.note||"",
          date:`${yms}-${String(dueDay).padStart(2,"0")}T09:00:00.000Z`,
          recId:r.id, recMonth:yms
        });
        changed = true;
      }
      if(yms===cur) break;
      m++; if(m>12){m=1;y++;}
    }
  });
  return changed;
}

/* ============================================================
   NAVIGATION
============================================================ */
function show(tab){
  $$(".screen").forEach(s=>s.classList.remove("active"));
  $("#screen-"+tab).classList.add("active");
  $$(".tabbar button").forEach(b=>b.classList.toggle("on", b.dataset.tab===tab));
  const c=$("#content"); if(c) c.scrollTop=0;
  renderAll();
}
$$(".tabbar button").forEach(b=>{
  b.addEventListener("click",()=>{
    const tab=b.dataset.tab;
    if(tab==="add") resetAddForm();
    show(tab);
    if(tab==="add") setTimeout(()=>$("#amountBig").focus(),120);
  });
});
$("#goHistory").addEventListener("click",()=>show("history"));
$("#addIncome").addEventListener("click",()=>openAddIncome());
$("#quickExpense").addEventListener("click",()=>{ resetAddForm(); show("add"); setTimeout(()=>$("#amountBig").focus(),120); });

/* ============================================================
   ACCUEIL
============================================================ */
function renderHome(){
  const cur = nowYM();
  const solde   = soldeGlobal();
  const revMois = incomeOfMonth(cur);
  const depMois = totalOfMonth(cur);
  const epaMois = savedOfMonth(cur);
  // les règlements de dettes/créances du mois sont déjà dans revMois / depMois
  const resteMois = revMois - depMois - epaMois;

  $("#monthLabel").textContent = "All your money, tracked";
  $("#moisCourant").textContent = monthName(cur);

  // hero : solde global réellement disponible — masqué (******) tant qu'on n'a pas tapé son code
  const heroEl = $("#soldeGlobal");
  heroEl.textContent = moneyShown ? fmtF(solde) : `${MASK} FCFA`;
  heroEl.style.color = solde < 0 && moneyShown ? "#ffe1de" : "#fff";
  $("#heroIncome").textContent  = moneyShown ? fmt(revMois) : MASK;
  $("#heroDepense").textContent = moneyShown ? fmt(depMois) : MASK;
  const eye = $("#heroEye");
  eye.innerHTML = ico(moneyShown ? "eyeOff" : "eye");
  eye.setAttribute("aria-label", moneyShown ? "Hide amounts" : "Show amounts"); eye.title = eye.getAttribute("aria-label");

  // carte du mois
  // (masquée comme la carte noire tant que le code n'a pas été tapé)
  const M = v => moneyShown ? v : MASK;
  $("#mRevenu").textContent  = M(fmt(revMois));
  $("#mDepense").textContent = M(fmt(depMois));
  $("#mEpargne").textContent = M(fmt(epaMois));
  const resteEl = $("#mReste");
  resteEl.textContent = moneyShown ? fmtF(resteMois) : `${MASK} FCFA`;
  resteEl.style.color = resteMois < 0 ? "var(--red)" : "var(--green)";

  // alerte : tout est rapporté à l'argent global
  const box = $("#untrackedAlert");
  if(solde < 0){
    box.innerHTML = `<div class="alert bad"><span class="ico">${ico("danger")}</span><div>Negative balance: you've committed <span class="amt">${moneyShown?fmtF(-solde):MASK}</span> more than you have.</div></div>`;
  } else if(revMois>0 && resteMois < 0){
    box.innerHTML = `<div class="alert warn"><span class="ico">${ico("warn")}</span><div>This month you've spent/saved <span class="amt">${M(fmtF(-resteMois))}</span> more than your income — you're dipping into your reserves.</div></div>`;
  } else if(depMois===0 && epaMois===0){
    box.innerHTML = `<div class="alert warn"><span class="ico">${ico("eye")}</span><div>Nothing logged this month. Record every expense to see where your money goes.</div></div>`;
  } else {
    box.innerHTML = `<div class="alert ok"><span class="ico">${ico("ok")}</span><div>You have <span class="amt">${M(fmtF(resteMois))}</span> left to spend this month, and <span class="amt">${moneyShown?fmtF(solde):MASK}</span> in total.</div></div>`;
  }

  // derniers mouvements (revenus + dépenses mêlés)
  const mv = movements().slice(0,8);
  $("#recentList").innerHTML = mv.length ? mv.map(m=>m.kind==="in"?incomeRow(m):txRow(m)).join("")
    : `<div class="empty">No activity yet.<br>Add some income or an expense.</div>`;
  bindTxRows("#recentList");
  bindIncomeRows("#recentList");
}

// liste unifiée revenus + dépenses, triée du plus récent au plus ancien
function movements(){
  const inc = S.income.map(i=>({...i, kind:"in"}));
  const out = S.tx.map(t=>({...t, kind:"out"}));
  return [...inc,...out].sort((a,b)=>b.date.localeCompare(a.date));
}
function incomeRow(i){
  const d = new Date(i.date);
  const when = `${String(d.getDate()).padStart(2,"0")} ${MONTHS[d.getMonth()].slice(0,3)}${i.early ? ` · ${MONTHS[+i.month.slice(5,7)-1]} salary, received early` : i.auto?" · auto":""}`;
  return `<div class="tx in" data-inid="${i.id}">
    <div class="av av-in">${ico(i.auto?"briefcase":"in")}</div>
    <div class="meta"><div class="t">${escapeHtml(i.note||"Income")}</div><div class="s">${when}</div></div>
    <div class="val num">+${moneyShown ? fmt(i.amount) : MASK}</div>
  </div>`;
}
// la fiche d'un revenu montre son montant : code demandé si les montants sont masqués
function bindIncomeRows(sel){
  $$(sel+" .tx.in").forEach(row=>row.addEventListener("click",withMoney(()=>openIncomeSheet(row.dataset.inid))));
}

function txRow(t){
  const c = catById(t.catId);
  const d = new Date(t.date);
  const when = `${String(d.getDate()).padStart(2,"0")} ${MONTHS[d.getMonth()].slice(0,3)} · ${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`;
  return `<div class="tx" data-id="${t.id}">
    <div class="av" style="background:${c.color}22;">${c.icon}</div>
    <div class="meta"><div class="t">${c.name}${t.note?` · <span class="small">${escapeHtml(t.note)}</span>`:""}</div><div class="s">${when}</div></div>
    <div class="val num">-${fmt(t.amount)}</div>
  </div>`;
}
function escapeHtml(s){return (s||"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));}

function bindTxRows(sel){
  $$(sel+" .tx:not(.in)").forEach(row=>{
    row.addEventListener("click",()=>openTxSheet(row.dataset.id));
  });
}

/* ============================================================
   AJOUTER UNE DÉPENSE (cœur de l'app)
============================================================ */
let selectedCat = null;
function renderCatGrid(){
  $("#catGrid").innerHTML = S.cats.filter(c=>c.id!==BIZ_CAT.id).map(c=>`
    <div class="cat${selectedCat===c.id?' sel':''}" data-cat="${c.id}">
      <div class="ci">${c.icon}</div><div class="cn">${c.name}</div>
    </div>`).join("")
    + `<div class="cat catadd" id="catAddTile"><div class="ci">＋</div><div class="cn">New</div></div>`;
  $$("#catGrid .cat[data-cat]").forEach(el=>{
    el.addEventListener("click",()=>{
      selectedCat = el.dataset.cat;
      $$("#catGrid .cat").forEach(x=>x.classList.toggle("sel", x.dataset.cat===selectedCat));
    });
  });
  $("#catAddTile").addEventListener("click", ()=>openCategorySheet());
}
function resetAddForm(){
  selectedCat = null;
  $("#amountBig").value = "";
  $("#noteInput").value = "";
  $("#dateInput").value = todayDate(); // date du jour par défaut
  decorateDates($("#dateInput").parentElement);
  renderCatGrid();
}
// format amount input live
$("#amountBig").addEventListener("input",e=>{
  const digits = e.target.value.replace(/\D/g,"");
  e.target.value = digits ? fmt(digits) : "";
});
$("#saveTx").addEventListener("click",()=>{
  const amount = Number(($("#amountBig").value||"").replace(/\D/g,""));
  if(!amount){ shake($("#amountBig")); return; }
  if(!selectedCat){ flashCatGrid(); return; }
  S.tx.push({id:uid(), amount, catId:selectedCat, note:$("#noteInput").value.trim(), date:dateFromInput($("#dateInput").value)});
  save();
  resetAddForm();
  toast("Expense saved");
  show("home");
});
function shake(el){ el.style.transition="transform .07s"; let i=0; const seq=[-8,8,-6,6,-3,0];
  const t=setInterval(()=>{ el.style.transform=`translateX(${seq[i]}px)`; if(++i>=seq.length){clearInterval(t);el.style.transform="";} },60); }
function flashCatGrid(){ const g=$("#catGrid"); g.style.transition="box-shadow .2s"; g.style.boxShadow="0 0 0 2px #ef4444"; setTimeout(()=>g.style.boxShadow="",500); toast("Pick a category"); }

// Éditeur de catégorie : création (id absent) OU modification/suppression (id présent)
function openCategorySheet(id){
  const isNew = !id;
  const c = id ? S.cats.find(x=>x.id===id) : null;
  if(id && !c) return;
  const ICONS = ["🛒","🍔","☕","👕","💊","🏥","🎓","⛽","🎮","🎁","💡","🚗","📚","✈️","🐟","🍺","💇","🐾","🔌","🧹","💰","🎵"];
  const COLORS = ["#0e9f6e","#2f6fed","#7c3aed","#f59e0b","#06b6d4","#ef4444","#e11d8f","#16a34a","#0891b2","#7a8a99"];
  let icon = c ? c.icon : "";
  let color = c ? c.color : COLORS[0];
  let bucket = c ? c.bucket : "besoins";
  openSheet(`
    <h3>${isNew?"New category":"Edit category"}</h3>
    <label class="fld">Name</label>
    <input id="ncName" placeholder="e.g. Health, Clothes, Coffee…" value="${c?escapeHtml(c.name):""}" />
    <label class="fld">Icon</label>
    <input id="ncIcon" maxlength="2" placeholder="Type an emoji or pick one below" style="text-align:center;font-size:24px;" value="${c?c.icon:""}" />
    <div class="iconpick" id="ncIcons">${ICONS.map(e=>`<button type="button" class="picki" data-e="${e}">${e}</button>`).join("")}</div>
    <label class="fld">Color</label>
    <div class="colorpick" id="ncColors">${COLORS.map(cc=>`<button type="button" class="pickc" data-c="${cc}" style="background:${cc}"></button>`).join("")}</div>
    <label class="fld">Type (for the 50/30/20 rule)</label>
    <div class="seg" id="ncBucket">
      <button type="button" data-b="besoins" class="${bucket==='besoins'?'on':''}">Need</button>
      <button type="button" data-b="loisirs" class="${bucket==='loisirs'?'on':''}">Want</button>
    </div>
    <label class="fld">Monthly limit (FCFA, optional)</label>
    <input id="ncLimit" inputmode="numeric" placeholder="0 = no limit" value="${c&&c.limit?fmt(c.limit):""}" />
    <div style="height:14px;"></div>
    <button class="btn" id="ncSave">${isNew?"Create category":"Save"}</button>
    ${isNew?"":`<div style="text-align:center;margin-top:12px;"><button class="danger-link" id="ncDel">${ico("trash")} Delete this category</button></div>`}
  `);
  // icône : clic sur un emoji proposé OU saisie manuelle
  $$("#ncIcons .picki").forEach(b=>b.addEventListener("click",()=>{ icon=b.dataset.e; $("#ncIcon").value=icon; }));
  $("#ncIcon").addEventListener("input",e=>{ icon=e.target.value.trim(); });
  // couleur (présélectionne la couleur actuelle si elle est dans la palette)
  const pickColor=(b)=>{ color=b.dataset.c; $$("#ncColors .pickc").forEach(x=>x.classList.toggle("sel",x===b)); };
  $$("#ncColors .pickc").forEach(b=>b.addEventListener("click",()=>pickColor(b)));
  const curSwatch = $$("#ncColors .pickc").find(b=>b.dataset.c===color);
  if(curSwatch) curSwatch.classList.add("sel"); else pickColor($("#ncColors .pickc"));
  // type
  $$("#ncBucket button").forEach(b=>b.addEventListener("click",()=>{ bucket=b.dataset.b; $$("#ncBucket button").forEach(x=>x.classList.toggle("on",x===b)); }));
  // limite formatée
  $("#ncLimit").addEventListener("input",e=>{const d=e.target.value.replace(/\D/g,"");e.target.value=d?fmt(d):"";});
  if(isNew) setTimeout(()=>$("#ncName").focus(),120);

  $("#ncSave").addEventListener("click",()=>{
    const name=$("#ncName").value.trim();
    if(!name){ shake($("#ncName")); return; }
    const ic = ($("#ncIcon").value.trim() || icon || "🧾");
    const lim = Number($("#ncLimit").value.replace(/\D/g,""))||0;
    if(isNew){
      const nid="c"+uid();
      S.cats.push({id:nid, name, icon:ic, color, bucket, limit:lim});
      selectedCat = nid;       // sélectionne direct la nouvelle catégorie
    } else {
      c.name=name; c.icon=ic; c.color=color; c.bucket=bucket; c.limit=lim;
    }
    save();closeSheet();renderCatGrid();
    toast(isNew?"Category created":"Category updated");
    renderAll();
  });

  if(!isNew){
    $("#ncDel").addEventListener("click",()=>{
      const n = S.tx.filter(t=>t.catId===id).length;
      // déplace les dépenses de cette catégorie vers "Autre" (si elle existe)
      const target = (id!=="autre" && S.cats.some(x=>x.id==="autre")) ? "autre" : null;
      if(target) S.tx.forEach(t=>{ if(t.catId===id) t.catId=target; });
      S.cats = S.cats.filter(x=>x.id!==id);
      if(selectedCat===id) selectedCat=null;
      save();closeSheet();renderCatGrid();
      toast(n ? `Category deleted (${n} expense${n>1?"s":""} → Other)` : "Category deleted");
      renderAll();
    });
  }
}

/* ============================================================
   BUDGET & ÉPARGNE : un seul onglet, deux vues (Budget | Épargne)
============================================================ */
let budgetView = "budget";
function setBudgetView(v){
  budgetView = v;
  $$("#budgetSeg button").forEach(b=>b.classList.toggle("on", b.dataset.v===v));
  $("#panel-budget").style.display = v==="budget" ? "" : "none";
  $("#panel-saving").style.display = v==="saving" ? "" : "none";
  $("#budgetSub").textContent = v==="budget" ? "How your income is split" : "Keep your money safe";
  const c=$("#content"); if(c) c.scrollTop=0;
}
$$("#budgetSeg button").forEach(b=>b.addEventListener("click",()=>setBudgetView(b.dataset.v)));

/* ============================================================
   BUDGET 50/30/20
============================================================ */
function renderBudget(){
  const cur = nowYM();
  const txs = txOfMonth(cur);

  // buckets selon catégorie
  const revMois = incomeOfMonth(cur); // revenu réel du mois = salaire + revenus ponctuels
  const spent = {besoins:0, loisirs:0, epargne:0};
  txs.forEach(t=>{ const b=catById(t.catId).bucket||"loisirs"; spent[b]+=t.amount; });
  spent.epargne = savedOfMonth(cur); // épargne réellement mise de côté ce mois
  const budgets = {
    besoins: revMois*S.rule.besoins/100,
    loisirs: revMois*S.rule.loisirs/100,
    epargne: revMois*S.rule.epargne/100,
  };
  const labels = {besoins:"Needs", loisirs:"Wants", epargne:"Savings"};
  $("#ruleBars").innerHTML = ["besoins","loisirs","epargne"].map(k=>{
    return progBar(`${labels[k]} (${S.rule[k]||0}%)`, spent[k], budgets[k], k==="epargne");
  }).join("");

  // carte salaire mensuel (espace dédié)
  $("#salaireBig").textContent = moneyShown ? fmtF(S.salaireMensuel) : `${MASK} FCFA`;
  const sEye = $("#salEye");
  sEye.innerHTML = ico(moneyShown ? "eyeOff" : "eye");
  sEye.setAttribute("aria-label", moneyShown ? "Hide amounts" : "Show amounts"); sEye.title = sEye.getAttribute("aria-label");
  const credites = S.income.filter(i=>i.auto).length;
  $("#salaireInfo").textContent = S.salaireMensuel>0
    ? `Credited automatically every month (${credites} month${credites>1?"s":""} credited so far).`
    : "No salary set — tap the button to add it.";
  const eb = $("#earlySalaire"), nx = nextYM(), early = S.income.find(i=>i.auto && i.month===nx);
  eb.style.display = S.salaireMensuel>0 ? "" : "none";
  eb.innerHTML = early ? `${ico("check")} ${MONTHS[+nx.slice(5,7)-1]} salary already received`
                       : `${ico("zap")} ${MONTHS[+nx.slice(5,7)-1]} salary arrived early?`;

  // par catégorie : dépensé ce mois vs limite définie par l'utilisateur
  const byCat = {};
  txs.forEach(t=>{ byCat[t.catId]=(byCat[t.catId]||0)+t.amount; });
  const hint = `<div class="small" style="margin:-2px 0 12px;">Tap a category to edit or delete it.</div>`;
  $("#catBudgetBars").innerHTML = hint + S.cats.map(c=>{
    const used = byCat[c.id] || 0;
    const lim  = c.limit || 0;
    if(lim > 0){
      const pct = Math.round(used/lim*100);
      const cls = pct>=100 ? "bad" : (pct>=80 ? "warn" : "");
      const left = lim - used;
      const span = cls ? `style="width:${Math.min(100,Math.max(2,pct))}%"`
                       : `style="width:${Math.min(100,Math.max(2,pct))}%;background:${c.color}"`;
      const note = left < 0
        ? `<span style="color:var(--red)">Over by ${fmt(-left)} FCFA</span>`
        : `${fmt(left)} FCFA left`;
      return `<div class="prog" data-catedit="${c.id}" style="cursor:pointer">
        <div class="head"><span class="name">${c.icon} ${c.name}</span><span class="vals">${fmt(used)} / ${fmt(lim)}</span></div>
        <div class="bar ${cls}"><span ${span}></span></div>
        <div class="small" style="margin-top:4px;">${note}</div>
      </div>`;
    }
    return `<div class="prog" data-catedit="${c.id}" style="cursor:pointer">
      <div class="head"><span class="name">${c.icon} ${c.name}</span><span class="vals">${fmt(used)} · no limit</span></div>
      <div class="bar"><span style="width:${used>0?100:0}%;background:#dfe5ea"></span></div>
    </div>`;
  }).join("");
  $$("#catBudgetBars .prog[data-catedit]").forEach(el=>el.addEventListener("click",()=>openCategorySheet(el.dataset.catedit)));

  renderRecurrents();
}

/* ----- Dépenses récurrentes : liste + édition ----- */
function renderRecurrents(){
  const list = S.recurrents || [];
  const total = list.filter(r=>r.active).reduce((a,r)=>a+r.amount,0);
  $("#recurrentsList").innerHTML = list.length
    ? list.slice().sort((a,b)=>a.day-b.day).map(recRow).join("")
      + `<div class="statline" style="border-top:1px solid var(--line);border-bottom:0;margin-top:6px;">
           <span class="sl">Total committed each month</span><span class="sv">${fmtF(total)}</span>
         </div>`
    : `<div class="empty" style="padding:14px 10px;">No recurring expenses.</div>`;
  $$("#recurrentsList .recrow").forEach(el=>el.addEventListener("click",()=>openRecurrentSheet(el.dataset.rid)));
}
function recRow(r){
  const c = catById(r.catId);
  return `<div class="recrow${r.active?"":" off"}" data-rid="${r.id}">
    <div class="rav" style="background:${c.color}22;">${c.icon}</div>
    <div class="rmeta">
      <div class="rt">${escapeHtml(r.note || c.name)}</div>
      <div class="rs">Day ${r.day} of every month${r.active?"":" · paused"}</div>
    </div>
    <div class="rv">${fmt(r.amount)}</div>
  </div>`;
}
function openRecurrentSheet(id){
  const r = id ? (S.recurrents||[]).find(x=>x.id===id) : null;
  const isNew = !r;
  const jours = Array.from({length:28},(_,i)=>i+1);
  openSheet(`
    <h3>${ico("repeat")} ${isNew?"New recurring expense":"Edit recurring expense"}</h3>
    <div class="small">It's recorded automatically every month on the chosen day. This month's entry is only added once that day arrives.</div>
    <label class="fld">Amount (FCFA)</label>
    <input id="rcAmt" inputmode="numeric" value="${r?fmt(r.amount):""}" placeholder="0" />
    <label class="fld">Category</label>
    <select id="rcCat">${S.cats.map(c=>`<option value="${c.id}" ${r&&c.id===r.catId?"selected":""}>${c.icon} ${c.name}</option>`).join("")}</select>
    <label class="fld">Day of the month</label>
    <select id="rcDay">${jours.map(j=>`<option value="${j}" ${((r?r.day:1)===j)?"selected":""}>Day ${j}</option>`).join("")}</select>
    <label class="fld">Name (optional)</label>
    <input id="rcNote" value="${r?escapeHtml(r.note||""):""}" placeholder="e.g. Rent, Orange plan…" />
    <div style="height:16px;"></div>
    <button class="btn" id="rcSave">${isNew?"Create recurring expense":"Save"}</button>
    ${isNew?"":`
      <div style="height:10px;"></div>
      <button class="btn ghost" id="rcToggle">${r.active?ico("pause")+" Pause":ico("play")+" Resume"}</button>
      <div style="text-align:center;margin-top:12px;">
        <button class="danger-link" id="rcDel">${ico("trash")} Delete this recurring expense</button>
        <div class="small" style="margin-top:4px;">Expenses already recorded stay in your history.</div>
      </div>`}
  `);
  $("#rcAmt").addEventListener("input",e=>{const d=e.target.value.replace(/\D/g,"");e.target.value=d?fmt(d):"";});
  if(isNew) setTimeout(()=>$("#rcAmt").focus(),120);

  $("#rcSave").addEventListener("click",()=>{
    const amt = Number($("#rcAmt").value.replace(/\D/g,""));
    if(!amt){ shake($("#rcAmt")); return; }
    const day = Number($("#rcDay").value);
    if(isNew){
      S.recurrents.push({id:uid(), amount:amt, catId:$("#rcCat").value, note:$("#rcNote").value.trim(),
                         day, since:nowYM(), active:true, skips:[]});
    }else{
      // le changement de montant/jour ne vaut que pour les mois à venir
      r.amount=amt; r.catId=$("#rcCat").value; r.note=$("#rcNote").value.trim(); r.day=day;
    }
    ensureRecurrents();
    save();closeSheet();toast(isNew?"Recurring expense created":"Recurring expense updated");renderAll();
  });

  if(!isNew){
    $("#rcToggle").addEventListener("click",()=>{
      r.active = !r.active;
      if(r.active) ensureRecurrents();
      save();closeSheet();toast(r.active?"Recurring expense resumed":"Recurring expense paused");renderAll();
    });
    $("#rcDel").addEventListener("click",()=>{
      S.recurrents = S.recurrents.filter(x=>x.id!==id);
      S.tx.forEach(t=>{ if(t.recId===id) delete t.recId; });  // les dépenses passées deviennent ordinaires
      save();closeSheet();toast("Recurring expense deleted");renderAll();
    });
  }
}
$("#addRecurrent").addEventListener("click",()=>openRecurrentSheet());

function progBar(name, used, budget, isSaving){
  const pct = budget>0 ? Math.round(used/budget*100) : 0;
  let cls = "";
  if(isSaving){ cls = pct>=100?"":(pct>=60?"":"warn"); /* épargne: plus c'est haut mieux c'est */ }
  else { cls = pct>=100?"bad":(pct>=80?"warn":""); }
  if(isSaving) cls = pct>=80?"":(pct>=40?"warn":"bad");
  return `<div class="prog">
    <div class="head"><span class="name">${name}</span><span class="vals">${fmt(used)} / ${fmt(budget)}</span></div>
    <div class="bar ${cls}"><span style="width:${Math.min(100,Math.max(2,pct))}%"></span></div>
  </div>`;
}

/* ============================================================
   ÉPARGNE / OBJECTIFS
============================================================ */
function renderSaving(){
  // épargne de sécurité (réserve libre)
  $("#reserveBig").textContent = moneyShown ? fmtF(S.reserve||0) : `${MASK} FCFA`;
  $("#reserveInfo").textContent = `Available to set aside: ${moneyShown ? fmtF(Math.max(0,soldeGlobal())) : MASK+" FCFA"}`;
  const rEye = $("#resEye");
  rEye.innerHTML = ico(moneyShown ? "eyeOff" : "eye");
  rEye.setAttribute("aria-label", moneyShown ? "Hide amounts" : "Show amounts"); rEye.title = rEye.getAttribute("aria-label");

  // objectifs d'achat
  $("#goalsList").innerHTML = S.goals.length ? S.goals.map(g=>{
    const pct = g.target>0 ? Math.min(100,Math.round(g.saved/g.target*100)) : 0;
    return `<div class="card goal" data-id="${g.id}">
      <div class="gline"><span class="gname">${g.name}</span><span class="gpct">${pct}%</span></div>
      <div class="bar"><span style="width:${pct}%"></span></div>
      <div class="gsub"><span>${fmtF(g.saved)} saved</span><span>Goal: ${fmtF(g.target)}</span></div>
      ${g.due?`<div class="small" style="margin-top:6px;">${ico("flag")} Due: ${monthName(g.due)}</div>`:""}
      <div style="display:flex;gap:8px;margin-top:12px;">
        <button class="btn sm" data-act="add" style="flex:1;">+ Add</button>
        <button class="btn sm ghost" data-act="edit" style="flex:1;">Edit</button>
      </div>
    </div>`;
  }).join("") : `<div class="empty">No savings goals yet. Add one.</div>`;

  $$("#goalsList .goal").forEach(card=>{
    const id=card.dataset.id;
    card.querySelector('[data-act="add"]').addEventListener("click",()=>openAddToGoal(id));
    card.querySelector('[data-act="edit"]').addEventListener("click",()=>openEditGoal(id));
  });
}
$("#addGoal").addEventListener("click",()=>openEditGoal(null));

/* ----- Épargne de sécurité : réserve libre (ajouter / retirer) ----- */
function openReserve(sense){
  const isAdd = sense==="add";
  const dispo = soldeGlobal();
  openSheet(`
    <h3>${isAdd?"＋ Add to reserve":"－ Withdraw from reserve"}</h3>
    <div class="small">${isAdd
      ? `Available money: <b>${fmtF(dispo)}</b>. This amount will be put aside (taken out of your available money).`
      : `Current reserve: <b>${fmtF(S.reserve||0)}</b>. The amount withdrawn goes back to your available money.`}</div>
    <label class="fld">Amount (FCFA)</label>
    <input id="rsAmt" inputmode="numeric" placeholder="0" />
    <div style="height:14px;"></div>
    <button class="btn" id="rsSave">${isAdd?"Set aside":"Withdraw"}</button>
  `);
  $("#rsAmt").addEventListener("input",e=>{const d=e.target.value.replace(/\D/g,"");e.target.value=d?fmt(d):"";});
  setTimeout(()=>$("#rsAmt").focus(),120);
  $("#rsSave").addEventListener("click",()=>{
    let v=Number($("#rsAmt").value.replace(/\D/g,""));
    if(!v){shake($("#rsAmt"));return;}
    if(isAdd){
      S.reserve=(S.reserve||0)+v;
      S.savings.push({id:uid(), target:"reserve", amount:v, date:todayISO()});
      toast(v>dispo?"Set aside — overall balance is negative":"Put in safety");
    } else {
      v=Math.min(v, S.reserve||0);
      S.reserve=(S.reserve||0)-v;
      S.savings.push({id:uid(), target:"reserve", amount:-v, date:todayISO()});
      toast("Withdrawn from reserve");
    }
    save();closeSheet();renderAll();
  });
}
// ajouter / retirer montre la réserve et l'argent disponible : code demandé si les montants sont masqués
const withMoney = fn => ()=>{ if(moneyShown) return fn(); askPin(()=>{ showMoney(); fn(); }); };
$("#reserveAdd").addEventListener("click",withMoney(()=>openReserve("add")));
$("#reserveSub").addEventListener("click",withMoney(()=>openReserve("sub")));

/* ============================================================
   ÉVÉNEMENTS
   Planifier les événements auxquels on veut participer (date, lieu, coût prévu).
   « Payer » crée une vraie dépense portant eventId : l'événement est alors payé.
   Supprimer cette dépense le remet « à payer » ; supprimer l'événement garde la dépense.
============================================================ */
const WEEKDAYS = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
function eventPaidTx(e){ return S.tx.find(t=>t.eventId===e.id); }
function daysUntil(dstr){
  const [y,m,d] = dstr.split("-").map(Number);
  const t = new Date(); t.setHours(0,0,0,0);
  return Math.round((new Date(y,m-1,d) - t) / 86400000);
}
let evFilter = "all";     // all | upcoming | topay | past
let evQuery  = "";        // recherche texte (nom, lieu, note)
let evDay    = "";        // jour choisi dans le calendrier ("YYYY-MM-DD", vide = aucun)
let calYM    = "";        // mois affiché par le calendrier
function countdownLabel(n){
  if(n===0) return "today";
  if(n===1) return "tomorrow";
  if(n>1)   return `in ${n} days`;
  return n===-1 ? "yesterday" : `${-n} days ago`;
}
function evDateLabel(e){
  const [y,m,d] = e.date.split("-").map(Number);
  return `${WEEKDAYS[new Date(y,m-1,d).getDay()]} ${d} ${MONTHS[m-1].slice(0,3)} ${y}`;
}
// statut affiché : {cls, txt}
function evStatus(e){
  const n = daysUntil(e.date);
  if(e.status==="annule") return {cls:"off",  txt:"Cancelled"};
  if(eventPaidTx(e))      return {cls:"ok",   txt:n<0?"Paid · over":"Paid"};
  if(n<0)                 return {cls:"past", txt:"Over"};
  return {cls:n<=7?"soon":"up", txt:countdownLabel(n)};
}
function renderEvents(){
  const evs = S.events || [];
  const byDate = (a,b)=>(a.date+(a.time||"")).localeCompare(b.date+(b.time||""));
  const upcoming = evs.filter(e=>daysUntil(e.date)>=0).sort(byDate);
  const past     = evs.filter(e=>daysUntil(e.date)<0).sort((a,b)=>byDate(b,a));
  const planned  = upcoming.filter(e=>e.status!=="annule");
  $("#evCount").textContent  = planned.length;
  $("#evBudget").textContent = fmt(planned.filter(e=>!eventPaidTx(e)).reduce((a,e)=>a+e.cost,0));
  $("#evSpent").textContent  = fmt(txOfMonth(nowYM()).filter(t=>t.eventId).reduce((a,t)=>a+t.amount,0));
  if(eventsView==="events") $("#eventsSub").textContent = planned.length
    ? `${planned.length} upcoming event${planned.length>1?"s":""}`
    : "Plan the ones you want to attend";

  /* ---- carte mise en avant : le prochain événement prévu ---- */
  const next = planned[0];
  if(next){
    const [y,m,d] = next.date.split("-").map(Number);
    const paid = eventPaidTx(next);
    const st = evStatus(next);
    $("#evFeatured").innerHTML = `<div class="evhero" data-id="${next.id}">
      <div class="evhero-tab"><b>${d} ${MONTHS[m-1].slice(0,3)}</b><span>${y}</span></div>
      <div class="evhero-head">
        <span class="evhero-k">Next event</span>
        <span class="evhero-st"><i></i>${st.txt}</span>
      </div>
      <div class="evhero-name">${escapeHtml(next.name)}</div>
      <div class="evhero-info">${ico("clock")} ${next.time||"Any time"}${next.place?` · ${ico("place")} ${escapeHtml(next.place)}`:""}</div>
      <div class="evhero-bar">
        <span class="evhero-cost">${paid?`Paid <b>${fmt(paid.amount)} FCFA</b>`:(next.cost?`Planned <b>${fmt(next.cost)} FCFA</b>`:"Free / no set cost")}</span>
        ${paid?`<span class="evhero-ok">✓ Settled</span>`:`<button class="evhero-pay" data-act="pay">Pay</button>`}
      </div>
    </div>`;
    const card = $("#evFeatured .evhero");
    card.addEventListener("click",()=>openEventDetail(next.id));
    const pay = card.querySelector('[data-act="pay"]');
    if(pay) pay.addEventListener("click",ev=>{ ev.stopPropagation(); openPayEvent(next.id); });
  } else {
    $("#evFeatured").innerHTML = `<div class="evhero empty-hero">
      <div class="evhero-name">No events planned</div>
      <div class="evhero-info">Concert, wedding, conference… plan the next one and budget for it.</div>
      <div class="evhero-bar"><span class="evhero-cost">Start now</span><button class="evhero-pay" id="evHeroAdd">＋ Plan</button></div>
    </div>`;
    $("#evHeroAdd").addEventListener("click",()=>openEventSheet());
  }

  renderCalendar(evs);

  /* ---- grille filtrée (filtre + recherche + jour du calendrier) ---- */
  let list = [...upcoming, ...past];
  if(evFilter==="upcoming") list = upcoming.filter(e=>e.status!=="annule");
  if(evFilter==="past")     list = past;
  if(evFilter==="topay")    list = list.filter(e=>e.status!=="annule" && e.cost>0 && !eventPaidTx(e));
  if(evDay) list = list.filter(e=>e.date===evDay);
  const q = evQuery.trim().toLowerCase();
  if(q) list = list.filter(e=>[e.name,e.place,e.note].some(x=>(x||"").toLowerCase().includes(q)));
  if(evDay){
    const [, m, d] = evDay.split("-").map(Number);
    $("#evListTitle").textContent = `${d} ${MONTHS[m-1]}`;
    $("#evClearDay").textContent = "See all";
  } else {
    $("#evListTitle").textContent = {all:"My events", upcoming:"Upcoming", topay:"To pay", past:"Past"}[evFilter];
    $("#evClearDay").textContent = "";
  }
  $("#evGrid").innerHTML = list.length ? list.map(eventTile).join("")
    : `<div class="empty" style="grid-column:1/-1;">${q||evDay||evFilter!=="all" ? "No matching events." : "No events yet."}</div>`;
  $$("#evGrid .evc").forEach(el=>el.addEventListener("click",()=>openEventDetail(el.dataset.id)));
}
function eventTile(e){
  const st = evStatus(e);
  const paid = eventPaidTx(e);
  const sub = e.place || e.note || "";
  return `<div class="evc${e.status==="annule"?" cancelled":""}" data-id="${e.id}">
    <span class="evc-go">↗</span>
    <div class="evc-t">${escapeHtml(e.name)}</div>
    ${sub?`<div class="evc-s">${escapeHtml(sub)}</div>`:""}
    <div class="evc-st ${st.cls}"><i></i>${st.txt}</div>
    <div class="evc-l">${ico("calendar")} ${evDateLabel(e)}</div>
    <div class="evc-l">${ico("clock")} ${e.time||"—"}</div>
    <div class="evc-l">${ico("coins")} ${paid?fmt(paid.amount):(e.cost?fmt(e.cost):"Free")}</div>
  </div>`;
}

/* ---- calendrier du mois (lundi en premier) ---- */
function renderCalendar(evs){
  if(!calYM) calYM = nowYM();
  const [y,m] = calYM.split("-").map(Number);
  $("#calLabel").textContent = monthName(calYM);
  const first = (new Date(y,m-1,1).getDay()+6)%7;   // 0 = lundi
  const nb = daysInMonth(y,m);
  const today = todayDate();
  let h = "";
  for(let i=0;i<first;i++) h += `<span></span>`;
  for(let d=1; d<=nb; d++){
    const ds = `${calYM}-${String(d).padStart(2,"0")}`;
    const dayEvs = evs.filter(e=>e.date===ds && e.status!=="annule");
    let cls = "";
    if(dayEvs.length){
      if(ds < today) cls = "past";
      else if(dayEvs.every(e=>eventPaidTx(e))) cls = "paid";
      else cls = "has";
    }
    if(ds===today) cls += " today";
    if(ds===evDay) cls += " sel";
    h += `<button class="cday ${cls}" data-d="${ds}">${String(d).padStart(2,"0")}${dayEvs.length>1?`<i>${dayEvs.length}</i>`:""}</button>`;
  }
  $("#calGrid").innerHTML = h;
  $$("#calGrid .cday").forEach(b=>b.addEventListener("click",()=>{
    const ds = b.dataset.d;
    if((S.events||[]).some(e=>e.date===ds)){ evDay = evDay===ds ? "" : ds; renderEvents(); }
    else openEventSheet(null, ds);   // jour libre : on planifie directement à cette date
  }));
}
function shiftCal(delta){
  let [y,m] = (calYM||nowYM()).split("-").map(Number);
  m += delta; if(m<1){m=12;y--;} if(m>12){m=1;y++;}
  calYM = y+"-"+String(m).padStart(2,"0");
  renderEvents();
}
$("#calPrev").addEventListener("click",()=>shiftCal(-1));
$("#calNext").addEventListener("click",()=>shiftCal(1));
$$("#evFilter button").forEach(b=>b.addEventListener("click",()=>{
  evFilter = b.dataset.f;
  $$("#evFilter button").forEach(x=>x.classList.toggle("on", x===b));
  renderEvents();
}));
$("#evSearch").addEventListener("input",e=>{ evQuery = e.target.value; renderEvents(); });
$("#evClearDay").addEventListener("click",()=>{ evDay = ""; renderEvents(); });

/* ---- fiche détaillée d'un événement ---- */
function openEventDetail(id){
  const e = S.events.find(x=>x.id===id); if(!e) return;
  const paid = eventPaidTx(e);
  const st = evStatus(e);
  const [, m, d] = e.date.split("-").map(Number);
  const line = (k,v)=>`<div class="statline"><span class="sl">${k}</span><span class="sv">${v}</span></div>`;
  openSheet(`
    <div class="evdetail-top">
      <div class="evdate"><div class="evd">${d}</div><div class="evm">${MONTHS[m-1].slice(0,3)}</div></div>
      <div style="flex:1;min-width:0;">
        <h3 style="margin:0 0 4px;">${escapeHtml(e.name)}</h3>
        <div class="evc-st ${st.cls}"><i></i>${st.txt}</div>
      </div>
    </div>
    <div class="evfacts">
      <div class="evfact"><span>${ico("calendar")}</span><b>${evDateLabel(e)}</b></div>
      <div class="evfact"><span>${ico("clock")}</span><b>${e.time||"Any time"}</b></div>
      <div class="evfact"><span>${ico("coins")}</span><b>${paid?fmt(paid.amount):(e.cost?fmt(e.cost):"Free")}</b></div>
    </div>
    ${line("Place", e.place?escapeHtml(e.place):"—")}
    ${line("Planned cost", e.cost?fmtF(e.cost):"—")}
    ${line("Payment", paid?`Paid on ${fmtDate(paid.date)}`:"Not paid yet")}
    ${e.note?line("Note", escapeHtml(e.note)):""}
    <div style="height:16px;"></div>
    ${e.status==="annule" ? "" : (paid
      ? `<button class="btn ghost" id="edUnpay">Undo payment</button><div class="small" style="text-align:center;margin-top:6px;">The ${fmtF(paid.amount)} expense will be removed from your history.</div>`
      : `<button class="btn" id="edPay">Pay${e.cost?" "+fmtF(e.cost):""}</button>`)}
    <div style="height:10px;"></div>
    <button class="btn ghost" id="edEdit">Edit event</button>
  `);
  if($("#edPay")) $("#edPay").addEventListener("click",()=>openPayEvent(id));
  if($("#edUnpay")) $("#edUnpay").addEventListener("click",()=>{
    S.tx = S.tx.filter(t=>t.eventId!==id);
    save();closeSheet();toast("Payment undone — expense removed");renderAll();
  });
  $("#edEdit").addEventListener("click",()=>openEventSheet(id));
}
function openEventSheet(id, presetDate){
  const e = id ? S.events.find(x=>x.id===id) : null;
  const isNew = !e;
  openSheet(`
    <h3>${isNew?"Plan an event":"Edit event"}</h3>
    <label class="fld">Event name</label>
    <input id="evName" value="${e?escapeHtml(e.name):""}" placeholder="e.g. Concert, Awa's wedding, conference…" />
    <div style="display:flex;gap:10px;">
      <div style="flex:1;"><label class="fld">Date</label><input id="evDate" type="date" value="${e?e.date:(presetDate||todayDate())}" /></div>
      <div style="flex:1;"><label class="fld">Time (optional)</label><input id="evTime" type="time" value="${e?e.time||"":""}" /></div>
    </div>
    <label class="fld">Place (optional)</label>
    <input id="evPlace" value="${e?escapeHtml(e.place||""):""}" placeholder="e.g. Convention center" />
    <label class="fld">Planned cost (FCFA, optional)</label>
    <input id="evCost" inputmode="numeric" value="${e&&e.cost?fmt(e.cost):""}" placeholder="ticket, outfit, transport…" />
    <label class="fld">Note (optional)</label>
    <input id="evNote" value="${e?escapeHtml(e.note||""):""}" placeholder="e.g. go with Koffi" />
    ${isNew?"":`
      <label class="fld">Status</label>
      <div class="seg" id="evStatus">
        <button type="button" data-s="prevu" class="${e.status!=="annule"?"on":""}">I'm going</button>
        <button type="button" data-s="annule" class="${e.status==="annule"?"on":""}">Cancelled</button>
      </div>`}
    <div style="height:14px;"></div>
    <button class="btn" id="evSave">${isNew?"Plan":"Save"}</button>
    ${isNew?"":`<div style="text-align:center;margin-top:12px;">
      <button class="danger-link" id="evDel">${ico("trash")} Delete event</button>
      ${eventPaidTx(e)?`<div class="small" style="margin-top:4px;">The expense already paid stays in your history.</div>`:""}
    </div>`}
  `);
  let status = e ? e.status : "prevu";
  $$("#evStatus button").forEach(b=>b.addEventListener("click",()=>{ status=b.dataset.s; $$("#evStatus button").forEach(x=>x.classList.toggle("on",x===b)); }));
  $("#evCost").addEventListener("input",ev=>{const d=ev.target.value.replace(/\D/g,"");ev.target.value=d?fmt(d):"";});
  if(isNew) setTimeout(()=>$("#evName").focus(),120);
  $("#evSave").addEventListener("click",()=>{
    const name = $("#evName").value.trim();
    if(!name){ shake($("#evName")); return; }
    const date = $("#evDate").value;
    if(!date){ shake($("#evDate")); return; }
    const data = {name, date, time:$("#evTime").value||"", place:$("#evPlace").value.trim(),
                  cost:Number($("#evCost").value.replace(/\D/g,""))||0, note:$("#evNote").value.trim(), status};
    if(isNew) S.events.push({id:uid(), ...data});
    else Object.assign(e, data);
    save();closeSheet();toast(isNew?"Event planned":"Event updated");renderAll();
  });
  if(!isNew) $("#evDel").addEventListener("click",()=>{
    S.tx.forEach(t=>{ if(t.eventId===id) delete t.eventId; });  // la dépense payée devient ordinaire
    S.events = S.events.filter(x=>x.id!==id);
    save();closeSheet();toast("Event deleted");renderAll();
  });
}
// Payer l'événement : crée une dépense réelle reliée par eventId
function openPayEvent(id){
  const e = S.events.find(x=>x.id===id); if(!e) return;
  const defCat = S.cats.some(c=>c.id==="loisirs") ? "loisirs" : S.cats[0].id;
  openSheet(`
    <h3>${ico("card")} Pay “${escapeHtml(e.name)}”</h3>
    <div class="small">An expense will be saved in your history and deducted from your available money (${fmtF(soldeGlobal())}).</div>
    <label class="fld">Amount paid (FCFA)</label>
    <input id="epAmt" inputmode="numeric" value="${e.cost?fmt(e.cost):""}" placeholder="0" />
    <label class="fld">Category</label>
    <select id="epCat">${S.cats.map(c=>`<option value="${c.id}" ${c.id===defCat?"selected":""}>${c.icon} ${c.name}</option>`).join("")}</select>
    <label class="fld">Payment date</label>
    <input id="epDate" type="date" value="${todayDate()}" />
    <div style="height:14px;"></div>
    <button class="btn" id="epSave">Save expense</button>
  `);
  $("#epAmt").addEventListener("input",ev=>{const d=ev.target.value.replace(/\D/g,"");ev.target.value=d?fmt(d):"";});
  setTimeout(()=>$("#epAmt").focus(),120);
  $("#epSave").addEventListener("click",()=>{
    const amt = Number($("#epAmt").value.replace(/\D/g,""));
    if(!amt){ shake($("#epAmt")); return; }
    S.tx.push({id:uid(), amount:amt, catId:$("#epCat").value, note:e.name, date:dateFromInput($("#epDate").value), eventId:e.id});
    save();closeSheet();toast("Event paid — expense saved");renderAll();
  });
}
$("#addEvent").addEventListener("click",()=>
  eventsView==="perso" ? openPlanSheet() : eventsView==="routine" ? openRoutineSheet()
    : eventsView==="notes" ? openNoteSheet() : openEventSheet());

/* ============================================================
   OBJECTIFS PERSO (onglet Événements, vue « Perso ») :
   un objectif personnel + la liste des actions à faire pour l'atteindre.
   Atteint = toutes ses actions cochées. Aucun lien avec l'argent.
============================================================ */
let eventsView = "perso";   // vue affichée par défaut
function setEventsView(v){
  eventsView = v;
  $$("#eventsSeg button").forEach(b=>b.classList.toggle("on", b.dataset.v===v));
  ["perso","routine","notes","events"].forEach(k=>{ $("#panel-"+k).style.display = v===k ? "" : "none"; });
  $("#eventsTitle").textContent = {perso:"My goals", routine:"My routine", notes:"My notes", events:"Events"}[v];
  const lbl = {perso:"New goal", routine:"New routine", notes:"New note", events:"Plan an event"}[v];
  if(v==="routine") routineDay = todayKey();   // on revient toujours sur aujourd'hui
  $("#addEvent").setAttribute("aria-label", lbl); $("#addEvent").title = lbl;
  const c=$("#content"); if(c) c.scrollTop=0;
  renderEvents(); renderPlans(); renderNotes(); renderRoutines();
}
$$("#eventsSeg button").forEach(b=>b.addEventListener("click",()=>setEventsView(b.dataset.v)));

/* ============================================================
   ROUTINE (onglet 👤, vue « Routine ») : habitudes à cocher chaque jour.
   Une routine = {id, title, icon, slot:"matin"|"jour"|"soir", days:[0..6] (getDay), createdAt}.
   Ce qui est coché est rangé par jour : S.routineLog["YYYY-MM-DD"] = [ids cochés].
   Chaque jour repart donc de zéro, et on peut revenir cocher un jour passé.
============================================================ */
const RT_SLOTS = [
  {id:"matin", name:"Morning", icon:"sunrise"},
  {id:"jour",  name:"Daytime", icon:"sun"},
  {id:"soir",  name:"Evening", icon:"moon"},
];
const RT_DAYS = [1,2,3,4,5,6,0];                 // ordre d'affichage : lundi -> dimanche
const RT_LETTERS = {1:"M",2:"T",3:"W",4:"T",5:"F",6:"S",0:"S"};
let routineDay = null;                           // jour affiché "YYYY-MM-DD" (aujourd'hui par défaut)
let routineFilter = "todo";
const rtClosed = new Set();                      // groupes repliés (Matin / Journée / Soir)

// la routine est-elle prévue ce jour-là ? (jour de la semaine choisi, et déjà créée)
const rtOn = (r, k) => r.days.includes(keyDate(k).getDay()) && dayKey(new Date(r.createdAt)) <= k;
const rtDone = (r, k) => (S.routineLog[k] || []).includes(r.id);
// série : jours prévus cochés d'affilée, jusqu'à aujourd'hui (ou hier si aujourd'hui pas encore fait)
function rtStreak(r){
  const d = new Date(); let n = 0;
  if(!rtDone(r, dayKey(d))) d.setDate(d.getDate()-1);
  for(let i=0; i<400; i++, d.setDate(d.getDate()-1)){
    const k = dayKey(d);
    if(!rtOn(r, k)){ if(dayKey(new Date(r.createdAt)) > k) break; continue; }
    if(!rtDone(r, k)) break;
    n++;
  }
  return n;
}
function rtDaysLabel(days){
  if(days.length===7) return "Every day";
  const s = days.slice().sort().join();
  if(s==="1,2,3,4,5") return "Weekdays";
  if(s==="0,6") return "Weekends";
  return RT_DAYS.filter(d=>days.includes(d)).map(d=>WEEKDAYS[d]).join(" ");
}

function renderRoutines(){
  const list = S.routines || [], today = todayKey();
  if(!routineDay) routineDay = today;
  const k = routineDay, future = k > today;

  /* --- bandeau de la semaine (lundi -> dimanche) --- */
  const sel = keyDate(k), mon = new Date(sel); mon.setDate(sel.getDate() - (sel.getDay()+6)%7);
  const days = Array.from({length:7}, (_,i)=>{ const d = new Date(mon); d.setDate(mon.getDate()+i); return d; });
  // 1er jour où une routine existait : avant, rien n'est prévu, donc rien n'est jamais « manqué »
  const firstDay = list.length ? list.map(r=>dayKey(new Date(r.createdAt))).sort()[0] : today;
  $("#rtWeek").innerHTML = `<button class="rt-nav" data-nav="-7" aria-label="Previous week">‹</button>`
    + days.map(d=>{
      const dk = dayKey(d), its = list.filter(r=>rtOn(r, dk)), nd = its.filter(r=>rtDone(r, dk)).length;
      const mark = !its.length || dk>today ? "" : nd===its.length ? "ok" : nd ? "part" : "";
      return `<button class="rt-day${dk===k?" sel":""}${dk===today?" td":""}${dk>today?" fut":""}${dk<firstDay?" pre":""}" data-day="${dk}">
        <span class="wd">${WEEKDAYS[d.getDay()].replace(".","")}</span><span class="dn">${d.getDate()}</span><i class="${mark}"></i></button>`;
    }).join("")
    + `<button class="rt-nav" data-nav="7" aria-label="Next week">›</button>`;

  /* --- liste du jour --- */
  const items = list.filter(r=>rtOn(r, k));
  const nDone = items.filter(r=>rtDone(r, k)).length;
  const dayName = k===today ? "today" : `on ${dayLabel(k)}`;
  if(eventsView==="routine") $("#eventsSub").textContent = items.length
    ? `${nDone}/${items.length} done ${dayName}` : "Your daily habits";
  $$("#rtFilter button").forEach(b=>b.classList.toggle("on", b.dataset.f===routineFilter));

  const pct = items.length ? Math.round(nDone*100/items.length) : 0;
  $("#rtProgress").innerHTML = items.length ? `<div class="prog rt-prog">
      <div class="head"><span class="name">${k===today?"Today":dayLabel(k)}</span><span class="vals">${nDone}/${items.length} · ${pct}%</span></div>
      <div class="bar"><span style="width:${pct}%"></span></div></div>` : "";

  if(!list.length){
    $("#rtList").innerHTML = `<div class="empty">No routines yet.<br>Tap ＋ to create one (e.g. ⏰ Get up at 6 am).</div>`;
    return;
  }
  if(!items.length){
    // avant la création : la routine n'existait pas, ce n'est pas un jour manqué
    const existed = list.some(r=>dayKey(new Date(r.createdAt)) <= k);
    $("#rtList").innerHTML = `<div class="empty">${existed ? `Nothing planned ${dayName}.`
      : "Your routines didn't exist yet on that day:<br>nothing to catch up on."}</div>`;
    return;
  }
  const shown = items.filter(r=> routineFilter==="all" || (routineFilter==="done") === rtDone(r, k));
  if(!shown.length){
    $("#rtList").innerHTML = `<div class="empty">${routineFilter==="todo" ? (future ? "Nothing to tick for a future day." : "All done!") : "Nothing ticked yet."}</div>`;
    return;
  }
  $("#rtList").innerHTML = RT_SLOTS.map(sl=>{
    const g = shown.filter(r=>r.slot===sl.id); if(!g.length) return "";
    const closed = rtClosed.has(sl.id);
    return `<div class="rt-group">
      <button class="rt-gh${closed?" closed":""}" data-slot="${sl.id}"><span class="car">▼</span>${ico(sl.icon)} ${sl.name}
        <span class="cnt">${items.filter(r=>r.slot===sl.id && rtDone(r,k)).length}/${items.filter(r=>r.slot===sl.id).length}</span></button>
      ${closed ? "" : g.map(r=>{
        const ok = rtDone(r, k), st = rtStreak(r);
        return `<div class="rt-item${ok?" done":""}" data-rt="${r.id}" role="checkbox" aria-checked="${ok}" tabindex="0">
          <span class="rt-box">${ok?"✓":""}</span>
          <span class="rt-t">${r.icon?escapeHtml(r.icon)+" ":""}${escapeHtml(r.title)}</span>
          ${st>=2 ? `<span class="rt-streak">${ico("flame")} ${st} d</span>` : ""}
          <button class="rt-edit" data-edit="${r.id}" aria-label="Edit routine">${ico("edit")}</button>
        </div>`;
      }).join("")}
    </div>`;
  }).join("");
}

function toggleRoutine(id){
  const k = routineDay;
  if(k > todayKey()){ toast("You can't tick a future day"); return; }
  const arr = S.routineLog[k] = S.routineLog[k] || [];
  const i = arr.indexOf(id);
  if(i>=0) arr.splice(i,1); else arr.push(id);
  if(!arr.length) delete S.routineLog[k];
  save(); renderRoutines();
  const items = S.routines.filter(r=>rtOn(r, k));
  if(i<0 && items.length && items.every(r=>rtDone(r, k))) toast("Today's routine complete!");
}
$("#rtWeek").addEventListener("click", e=>{
  const b = e.target.closest("button"); if(!b) return;
  if(b.dataset.day) routineDay = b.dataset.day;
  else { const d = keyDate(routineDay); d.setDate(d.getDate()+Number(b.dataset.nav)); routineDay = dayKey(d); }
  renderRoutines();
});
$$("#rtFilter button").forEach(b=>b.addEventListener("click",()=>{ routineFilter = b.dataset.f; renderRoutines(); }));
$("#rtList").addEventListener("click", e=>{
  const ed = e.target.closest("[data-edit]"); if(ed) return openRoutineSheet(ed.dataset.edit);
  const gh = e.target.closest("[data-slot]");
  if(gh){ const s = gh.dataset.slot; rtClosed.has(s) ? rtClosed.delete(s) : rtClosed.add(s); return renderRoutines(); }
  const it = e.target.closest("[data-rt]"); if(it) toggleRoutine(it.dataset.rt);
});
$("#rtList").addEventListener("keydown", e=>{
  const it = e.target.closest("[data-rt]");
  if(it && (e.key===" " || e.key==="Enter") && e.target===it){ e.preventDefault(); toggleRoutine(it.dataset.rt); }
});

function openRoutineSheet(id){
  const r = id ? S.routines.find(x=>x.id===id) : {title:"", icon:"", slot:"matin", days:[0,1,2,3,4,5,6]};
  if(!r) return;
  const isNew = !id;
  let slot = r.slot, days = r.days.slice();
  openSheet(`
    <h3>${isNew?ico("repeat")+" New routine":"Edit routine"}</h3>
    <label class="fld">Routine</label>
    <div class="rt-titlerow">
      <input id="rtIcon" value="${escapeHtml(r.icon||"")}" placeholder="⏰" maxlength="4" aria-label="Emoji (optional)" />
      <input id="rtTitle" value="${escapeHtml(r.title)}" placeholder="e.g. Get up at 6 am" />
    </div>
    <label class="fld">Time of day</label>
    <div class="seg" id="rtSlot">${RT_SLOTS.map(s=>`<button type="button" data-s="${s.id}">${ico(s.icon)} ${s.name}</button>`).join("")}</div>
    <label class="fld" style="margin-top:0;">Days</label>
    <div class="rt-days" id="rtDays">${RT_DAYS.map(d=>`<button type="button" class="rt-dchip" data-d="${d}" aria-label="${WEEKDAYS[d]}">${RT_LETTERS[d]}</button>`).join("")}</div>
    <div class="small" id="rtDaysLbl" style="margin-top:8px;"></div>
    <div style="height:16px;"></div>
    <button class="btn" id="rtSave">Save</button>
    ${isNew?"":`<div style="text-align:center;margin-top:12px;"><button class="danger-link" id="rtDel">${ico("trash")} Delete routine</button></div>`}
  `);
  const paint = ()=>{
    $$("#rtSlot button").forEach(b=>b.classList.toggle("on", b.dataset.s===slot));
    $$("#rtDays button").forEach(b=>b.classList.toggle("on", days.includes(Number(b.dataset.d))));
    $("#rtDaysLbl").textContent = days.length ? rtDaysLabel(days) : "Pick at least one day";
  };
  paint();
  $$("#rtSlot button").forEach(b=>b.addEventListener("click",()=>{ slot = b.dataset.s; paint(); }));
  $$("#rtDays button").forEach(b=>b.addEventListener("click",()=>{
    const d = Number(b.dataset.d);
    days = days.includes(d) ? days.filter(x=>x!==d) : days.concat(d); paint();
  }));
  setTimeout(()=>{ const t=$("#rtTitle"); if(t && isNew) t.focus(); },120);
  $("#rtSave").addEventListener("click",()=>{
    const title = $("#rtTitle").value.trim();
    if(!title){ shake($("#rtTitle")); return; }
    if(!days.length){ shake($("#rtDays")); return; }
    const icon = $("#rtIcon").value.trim();
    if(isNew) S.routines.push({id:uid(), title, icon, slot, days, createdAt:todayISO()});
    else Object.assign(r, {title, icon, slot, days});
    save(); closeSheet(); toast(isNew?"Routine created":"Routine saved"); renderRoutines();
  });
  if(!isNew) $("#rtDel").addEventListener("click",()=>{
    S.routines = S.routines.filter(x=>x.id!==id);
    Object.keys(S.routineLog).forEach(k=>{
      S.routineLog[k] = S.routineLog[k].filter(x=>x!==id);
      if(!S.routineLog[k].length) delete S.routineLog[k];
    });
    save(); closeSheet(); toast("Routine deleted"); renderRoutines();
  });
}

/* ============================================================
   POST-IT (onglet 👤, vue « Post-it ») : notes libres en couleur.
   La 1re ligne d'une note sert de titre. Épinglées en haut, puis les plus récentes.
============================================================ */
const NOTE_COLORS = [
  {id:"jaune",  bg:"#fff3a3", name:"Yellow"},
  {id:"rose",   bg:"#ffd6e0", name:"Pink"},
  {id:"bleu",   bg:"#d4e8ff", name:"Blue"},
  {id:"vert",   bg:"#d3f5df", name:"Green"},
  {id:"orange", bg:"#ffe1b8", name:"Orange"},
  {id:"violet", bg:"#e6dcff", name:"Purple"},
];
const noteBg = id => (NOTE_COLORS.find(c=>c.id===id) || NOTE_COLORS[0]).bg;
function renderNotes(){
  const notes = S.notes || [];
  const q = ($("#ntSearch").value || "").trim().toLowerCase();
  const list = notes.filter(n => !q || n.text.toLowerCase().includes(q))
    .sort((a,b)=> (b.pinned?1:0)-(a.pinned?1:0) || (b.updatedAt||"").localeCompare(a.updatedAt||""));
  if(eventsView==="notes") $("#eventsSub").textContent = notes.length
    ? `${notes.length} note${notes.length>1?"s":""}` : "Your ideas, reminders and memos";
  $("#ntGrid").innerHTML = list.length ? list.map(n=>{
    const [title, ...rest] = n.text.split("\n");
    const d = new Date(n.updatedAt || n.createdAt || Date.now());
    return `<button class="note" data-id="${n.id}" style="background:${noteBg(n.color)}">
      ${n.pinned?`<span class="nt-pin" aria-label="Pinned">${ico("pin")}</span>`:""}
      <span class="nt-title">${escapeHtml(title)}</span>
      ${rest.join("\n").trim()?`<span class="nt-body">${escapeHtml(rest.join("\n").trim())}</span>`:""}
      <span class="nt-date">${shortDay(d)}</span>
    </button>`;
  }).join("") : `<div class="empty" style="grid-column:1/-1;">${q ? "No matching notes." : "No notes yet.<br>Tap ＋ to stick your first note."}</div>`;
}
$("#ntSearch").addEventListener("input", renderNotes);
$("#ntGrid").addEventListener("click", e=>{
  const card = e.target.closest(".note"); if(card) openNoteSheet(card.dataset.id);
});
function openNoteSheet(id){
  const n = id ? S.notes.find(x=>x.id===id) : {text:"", color:"jaune", pinned:false};
  if(!n) return;
  const isNew = !id;
  let color = n.color || "jaune", pinned = !!n.pinned;
  openSheet(`
    <h3>${isNew?ico("note")+" New note":"Edit note"}</h3>
    <textarea id="ntText" class="pl-ta nt-ta" placeholder="Title on the first line&#10;then your note…" style="background:${noteBg(color)}">${escapeHtml(n.text)}</textarea>
    <label class="fld">Color</label>
    <div class="nt-colors">${NOTE_COLORS.map(c=>`<button class="nt-sw${c.id===color?" on":""}" data-c="${c.id}" style="background:${c.bg}" aria-label="${c.name}"></button>`).join("")}</div>
    <div style="height:12px;"></div>
    <button class="btn ghost" id="ntPin">${ico("pin")} ${pinned?"Pinned to top — unpin":"Pin to top"}</button>
    <div style="height:10px;"></div>
    <button class="btn" id="ntSave">Save</button>
    ${isNew?"":`<div class="small" style="text-align:center;margin-top:10px;">Created on ${shortDay(new Date(n.createdAt))} ${new Date(n.createdAt).getFullYear()}</div>
    <div style="text-align:center;margin-top:8px;"><button class="danger-link" id="ntDel">${ico("trash")} Delete note</button></div>`}
  `);
  if(isNew) setTimeout(()=>{ const t=$("#ntText"); if(t) t.focus(); },120);
  $$("#sheetBody .nt-sw").forEach(b=>b.addEventListener("click",()=>{
    color = b.dataset.c;
    $$("#sheetBody .nt-sw").forEach(x=>x.classList.toggle("on", x===b));
    $("#ntText").style.background = noteBg(color);
  }));
  $("#ntPin").addEventListener("click",()=>{
    pinned = !pinned;
    $("#ntPin").innerHTML = ico("pin") + (pinned ? " Pinned to top — unpin" : " Pin to top");
  });
  $("#ntSave").addEventListener("click",()=>{
    const text = $("#ntText").value.replace(/\s+$/,"").replace(/^\s*\n/,"");
    if(!text.trim()){ shake($("#ntText")); return; }
    if(isNew) S.notes.push({id:uid(), text, color, pinned, createdAt:todayISO(), updatedAt:todayISO()});
    else { if(n.text!==text) n.updatedAt = todayISO(); n.text = text; n.color = color; n.pinned = pinned; }
    save(); closeSheet(); toast(isNew?"Note added":"Note saved"); renderNotes();
  });
  if(!isNew) $("#ntDel").addEventListener("click",()=>{
    S.notes = S.notes.filter(x=>x.id!==id);
    save(); closeSheet(); toast("Note deleted"); renderNotes();
  });
}

const todayKey = () => dayKey(new Date());
const dayLabel = k => { const d = keyDate(k); return `${WEEKDAYS[d.getDay()]} ${shortDay(d)}`; };
// atteint = le total est atteint (objectif suivi) ou marqué atteint à la main (objectif simple)
const planDone = p => hasMeasure(p) ? measureTotal(p) >= p.measure.target : !!p.doneAt;
/* ----- Un objectif = un total à atteindre (ex : 5000 h) : on ajoute chaque jour ce qu'on a fait ----- */
const hasMeasure   = p => !!(p.measure && p.measure.target>0);
const measureTotal = p => (p.logs||[]).reduce((t,l)=>t+l.amount,0);
const logOn        = (p,k) => (p.logs||[]).filter(l=>l.date===k).reduce((t,l)=>t+l.amount,0);
// « 2.5 » et « 5 000 » (point décimal anglais, espace pour les milliers comme les montants FCFA)
const fmtQty = v => (Math.round(v*100)/100).toLocaleString("en-GB",{maximumFractionDigits:2}).replace(/,/g," ");
const fmtPct = v => v>=10 || v===0 ? String(Math.floor(v)) : v.toLocaleString("en-GB",{maximumFractionDigits:1});
// quantité lisible : en heures « 2 h 40 min » plutôt que « 2,67 h »
function fmtAmt(p, v){
  if(p.measure.unit!=="h") return `${fmtQty(v)} ${escapeHtml(p.measure.unit)}`;
  const t = Math.round(v*60), h = Math.floor(t/60), m = t%60;
  return h && m ? `${h} h ${m} min` : h ? `${h} h` : `${m} min`;
}
// « 2,5 », « 2.5 », « 2h30 » ou « 2:30 » -> 2.5
function parseQty(s){
  s = String(s||"").trim().replace(",",".");
  const m = s.match(/^(\d+)\s*[:hH]\s*(\d{1,2})$/);
  if(m) return Number(m[1]) + Number(m[2])/60;
  const v = parseFloat(s);
  return isFinite(v) ? v : NaN;
}
// prévision : moyenne par jour sur les 30 derniers jours (ou depuis le 1er ajout s'il est plus récent)
function measureForecast(p){
  const total = measureTotal(p), target = p.measure.target, today = todayKey(), logs = p.logs||[];
  if(!logs.length) return {total, avg:0, win:0, eta:null};
  const first = logs.map(l=>l.date).sort()[0];
  const win = Math.max(1, Math.min(30, Math.round((keyDate(today)-keyDate(first))/86400000) + 1));
  const from = new Date(); from.setDate(from.getDate()-win+1);
  const sum = logs.filter(l=>l.date>=dayKey(from) && l.date<=today).reduce((t,l)=>t+l.amount,0);
  const avg = sum / win;
  let eta = null;
  if(total>=target) eta = today;
  else if(avg>0){ const d = new Date(); d.setDate(d.getDate() + Math.ceil((target-total)/avg)); eta = dayKey(d); }
  return {total, avg, win, eta};
}
const longDay = k => { const d = keyDate(k); return `${shortDay(d)} ${d.getFullYear()}`; };
function inDays(k){
  const n = daysUntil(k);
  if(n<=0) return "today";
  if(n<60) return `in ${n} day${n>1?"s":""}`;
  if(n<730) return `in ${Math.round(n/30.4)} months`;
  return `in ${(n/365.25).toLocaleString("en-GB",{maximumFractionDigits:1})} years`;
}
/* sous-actions d'un objectif (ex : Shadowing, Virelangues) : p.subs = [{id, name}]
   chaque ajout de temps peut porter subId ; le total global reste la somme de tous les ajouts.
   Le temps sans sous-action est rangé dans « General ». */
const planSubs  = p => p.subs || [];
const subTotal  = (p,sid) => (p.logs||[]).filter(l=>(l.subId||"")===sid).reduce((t,l)=>t+l.amount,0);
const subOn     = (p,sid,k) => (p.logs||[]).filter(l=>(l.subId||"")===sid && l.date===k).reduce((t,l)=>t+l.amount,0);
const planPick  = {};   // sous-action choisie sur chaque carte (en mémoire)
const curSub    = p => { const v = planPick[p.id]!==undefined ? planPick[p.id] : (p.lastSub||""); return planSubs(p).some(x=>x.id===v) ? v : ""; };
function addMeasureLog(p, v, date, subId){
  const was = planDone(p);
  p.logs = p.logs || [];
  p.logs.push(subId ? {id:uid(), date, amount:v, subId} : {id:uid(), date, amount:v});
  p.lastSub = subId || "";
  p.doneAt = planDone(p) ? (p.doneAt || todayISO()) : "";
  save(); renderPlans();
  const sn = subId ? (planSubs(p).find(x=>x.id===subId)||{}).name : "";
  toast(!was && planDone(p) ? "Goal reached!" : `+${fmtAmt(p,v)}${sn?` on ${sn}`:""} — total ${fmtAmt(p,measureTotal(p))}`);
}

function renderPlans(){
  const plans  = S.plans || [];
  const eta    = p => hasMeasure(p) ? measureForecast(p).eta : null;
  const active = plans.filter(p=>!planDone(p)).sort((a,b)=>(eta(a)||"9999").localeCompare(eta(b)||"9999"));
  const done   = plans.filter(planDone).sort((a,b)=>(b.doneAt||"").localeCompare(a.doneAt||""));
  $("#plCount").textContent = active.length;
  const tracked = active.filter(hasMeasure);
  $("#plToday").textContent = `${tracked.filter(p=>logOn(p,todayKey())>0).length}/${tracked.length}`;
  $("#plDone").textContent  = done.length;
  if(eventsView==="perso") $("#eventsSub").textContent = active.length
    ? `${active.length} goal${active.length>1?"s":""} in progress`
    : "Create a goal, with or without hour tracking";
  $("#plansList").innerHTML = plans.length
    ? (active.length ? active.map(planCard).join("") : `<div class="empty">All your goals are reached!</div>`)
      + (done.length ? `<div class="section-title"><span class="st">${ico("ok")} Goals reached</span></div>` + done.map(planCard).join("") : "")
    : `<div class="empty">No goals yet.<br>Tap ＋ to create one (e.g. 5000 h of guitar).</div>`;
}
function planCard(p){
  const ok = planDone(p), ms = hasMeasure(p);
  const head = `<div class="pl-head">
      <div>
        <div class="pl-title">${ok?ico("trophy")+" ":""}${escapeHtml(p.title)}</div>
        ${p.why?`<div class="small pl-why">${escapeHtml(p.why)}</div>`:""}
        ${ms && !ok ? (()=>{ const e = measureForecast(p).eta;   // avance ou recule selon le temps ajouté
          return `<span class="pl-due">${ico("flag")} ${e ? `Expected finish: ${longDay(e)} · ${inDays(e)}` : "Add your time to see the finish date"}</span>`; })() : ""}
      </div>
      <div class="pl-btns">
        ${ms?`<button class="iconbtn pl-edit" data-act="stats" aria-label="Goal progress">${ico("chart")}</button>`:""}
        <button class="iconbtn pl-edit" data-act="edit" aria-label="Edit goal">${ico("edit")}</button>
      </div>
    </div>`;
  // objectif simple (sans suivi des heures) : on le marque atteint soi-même
  if(!ms) return `<div class="card plan${ok?" ok":""}" data-id="${p.id}">${head}
    ${ok && p.doneAt ? `<div class="small pl-today">${ico("ok")} Reached on ${longDay(dayKey(new Date(p.doneAt)))}</div>` : ""}
    <button class="pl-toggle${ok?" undo":""}" data-act="toggle">${ok ? ico("undo")+" Back in progress" : ico("check")+" Mark as reached"}</button>
  </div>`;
  const u = escapeHtml(p.measure.unit), tot = measureTotal(p), T = p.measure.target, pct = Math.min(100, tot*100/T);
  return `<div class="card plan${ok?" ok":""}" data-id="${p.id}">${head}
    <div class="prog"><div class="head"><span class="name">${fmtQty(tot)} / ${fmtQty(T)} ${u}</span><span class="vals">${fmtPct(pct)}%</span></div>
      <div class="bar"><span style="width:${pct}%"></span></div></div>
    <div class="small pl-today">${ico("timer")} Today: ${fmtAmt(p,logOn(p,todayKey()))}</div>
    ${(()=>{ const subs = planSubs(p), cur = curSub(p);
      if(!subs.length) return `<button class="pl-addsub" data-act="addsub">${ico("plus")} Add a sub-action (e.g. Shadowing)</button>`;
      // liste déroulante : chaque sous-action avec son temps total (et celui du jour)
      const opt = (id,name) => `<option value="${id}"${cur===id?" selected":""}>${escapeHtml(name)} · ${fmtAmt(p,subTotal(p,id))}</option>`;
      return `<label class="pl-sel"><span>Add time to</span>
        <select data-act="subsel" aria-label="Sub-action">${subs.map(x=>opt(x.id,x.name)).join("")}${opt("","General")}
          <option value="__new">＋ New sub-action…</option></select></label>`; })()}
    <div class="pl-log">${p.measure.unit==="h"
      // en heures : deux cases chiffrées (le clavier du téléphone n'a pas « h » ni « : »)
      ? `<label class="pl-hm"><input data-act="qty" data-part="h" inputmode="numeric" placeholder="0" aria-label="Hours done today" /><span>h</span></label>
         <label class="pl-hm"><input data-act="qty" data-part="m" inputmode="numeric" placeholder="0" aria-label="Minutes done today" /><span>min</span></label>
         <button data-act="log">＋ Add</button>`
      : `<input data-act="qty" inputmode="decimal" placeholder="Add (${u}) for today" aria-label="Amount done today" /><button data-act="log">＋ ${u}</button>`}</div>
  </div>`;
}
// un seul écouteur pour toutes les cartes (elles sont redessinées à chaque changement)
$("#plansList").addEventListener("click",e=>{
  const btn = e.target.closest("[data-act]"); if(!btn || btn.dataset.act==="qty") return;
  const card = btn.closest(".plan"); const p = card && (S.plans||[]).find(x=>x.id===card.dataset.id); if(!p) return;
  if(btn.dataset.act==="edit")  return openPlanSheet(p.id);
  if(btn.dataset.act==="stats") return openPlanStats(p.id);
  if(btn.dataset.act==="addsub") return openSubSheet(p);
  if(btn.dataset.act==="log") logFromCard(p, card);
  if(btn.dataset.act==="toggle" && !hasMeasure(p)){
    p.doneAt = p.doneAt ? "" : todayISO();
    save(); renderPlans(); toast(p.doneAt ? "Goal reached!" : "Goal back in progress");
  }
});
// choix de la sous-action dans la liste déroulante (sans effacer ce qui est tapé)
$("#plansList").addEventListener("change",e=>{
  const sel = e.target.closest('[data-act="subsel"]'); if(!sel) return;
  const card = sel.closest(".plan"), p = (S.plans||[]).find(x=>x.id===card.dataset.id); if(!p) return;
  if(sel.value==="__new"){ sel.value = curSub(p); return openSubSheet(p); }
  planPick[p.id] = sel.value;
});
$("#plansList").addEventListener("keydown",e=>{
  if(e.key!=="Enter" || e.target.dataset.act!=="qty") return;
  const card = e.target.closest(".plan"), p = (S.plans||[]).find(x=>x.id===card.dataset.id);
  if(p) logFromCard(p, card);
});
// lit la saisie de la carte : cases heures + minutes, ou une seule case pour les autres unités
function logFromCard(p, card){
  const hIn = card.querySelector('[data-part="h"]'), mIn = card.querySelector('[data-part="m"]');
  let v;
  if(hIn){
    const h = hIn.value.trim() ? parseQty(hIn.value) : 0, m = mIn.value.trim() ? parseQty(mIn.value) : 0;
    v = h>=0 && m>=0 ? h + m/60 : NaN;
  } else v = parseQty(card.querySelector('[data-act="qty"]').value);
  if(!(v>0)){ shake(card.querySelector(".pl-log")); return; }
  addMeasureLog(p, v, todayKey(), curSub(p));
}
// ajout rapide d'une sous-action depuis la carte
function openSubSheet(p){
  openSheet(`
    <h3>${ico("plus")} New sub-action</h3>
    <div class="small">A part of « ${escapeHtml(p.title)} » you want to track, e.g. Shadowing, Tongue twisters. The time you add on it also counts in the goal's total.</div>
    <label class="fld">Name</label>
    <input id="sbName" placeholder="e.g. Shadowing" maxlength="40" />
    <div style="height:14px;"></div>
    <button class="btn" id="sbSave">Add</button>`);
  setTimeout(()=>$("#sbName").focus(), 80);
  const go = ()=>{
    const name = $("#sbName").value.trim();
    if(!name){ shake($("#sbName")); return; }
    if(planSubs(p).some(x=>x.name.toLowerCase()===name.toLowerCase())){ toast("This sub-action already exists"); return; }
    const id = uid(); p.subs = [...planSubs(p), {id, name}];
    planPick[p.id] = id;
    save(); closeSheet(); toast(`« ${name} » added`); renderPlans();
  };
  $("#sbSave").addEventListener("click", go);
  $("#sbName").addEventListener("keydown", e=>{ if(e.key==="Enter") go(); });
}
/* ----- Évolution d'un objectif : courbe du total + prévision ----- */
const dayKey = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
const keyDate = k => { const [y,m,d] = k.split("-").map(Number); return new Date(y,m-1,d); };
const shortDay = d => `${d.getDate()} ${MONTHS[d.getMonth()].slice(0,3)}`;
function openPlanStats(id){
  const p = S.plans.find(x=>x.id===id); if(!p || !hasMeasure(p)) return;
  const u = escapeHtml(p.measure.unit), T = p.measure.target, f = measureForecast(p);
  const start = [p.createdAt ? dayKey(new Date(p.createdAt)) : todayKey(), ...(p.logs||[]).map(l=>l.date)].sort()[0];
  const elapsed = Math.max(1, Math.round((keyDate(todayKey()) - keyDate(start))/86400000) + 1);
  const last14 = [];
  for(let i=13;i>=0;i--){ const d = new Date(); d.setDate(d.getDate()-i); last14.push({k:dayKey(d), v:logOn(p,dayKey(d))}); }
  const max14 = Math.max(...last14.map(x=>x.v), 0);
  openSheet(`
    <h3>${ico("chart")} Progress — ${escapeHtml(p.title)}</h3>
    <div class="small">Started on ${longDay(start)} · ${elapsed} day${elapsed>1?"s":""} ago</div>
    <div style="height:12px;"></div>
    <div class="kpis">
      <div class="kpi"><div class="k">Total</div><div class="v">${fmtQty(f.total)} ${u}</div><div class="h">of ${fmtQty(T)} ${u} · ${fmtPct(Math.min(100,f.total*100/T))} %</div></div>
      <div class="kpi"><div class="k">Average / day</div><div class="v">${fmtQty(f.avg)} ${u}</div><div class="h">${f.win?`over the last ${f.win} days`:"no data yet"}</div></div>
      <div class="kpi"><div class="k">Expected finish</div><div class="v">${f.eta ? longDay(f.eta) : "—"}</div><div class="h">${!f.eta ? "Add your time to estimate it" : f.total>=T ? "goal reached" : inDays(f.eta)}</div></div>
      <div class="kpi"><div class="k">Left</div><div class="v">${fmtQty(Math.max(0, T - f.total))} ${u}</div><div class="h">the faster you go, the sooner you finish</div></div>
    </div>
    ${planSubs(p).length ? `<div class="section-title" style="margin-top:16px;">By sub-action</div>
      ${[...planSubs(p).map(x=>[x.name, subTotal(p,x.id)]), ["General", subTotal(p,"")]].filter(([n,v],i,a)=>v>0 || i<a.length-1)
        .map(([n,v])=>`<div class="prog"><div class="head"><span class="name">${escapeHtml(n)}</span><span class="vals">${fmtAmt(p,v)} · ${f.total ? fmtPct(v*100/f.total) : 0}%</span></div>
          <div class="bar"><span style="width:${f.total ? v*100/f.total : 0}%"></span></div></div>`).join("")}` : ""}
    <div class="section-title" style="margin-top:16px;">Total over time</div>
    <div class="chartwrap" id="msChartWrap"><canvas id="msChart"></canvas><div class="pl-tip" id="msTip"></div></div>
    <div class="chartlegend">
      <span class="cl"><i style="background:var(--green)"></i>Done</span>
      ${f.eta && f.total<T ? `<span class="cl"><i class="dash"></i>Forecast</span>` : ""}
    </div>
    <div class="section-title" style="margin-top:16px;">Last 14 days</div>
    <div class="ms-bars" role="img" aria-label="${u} per day over the last 14 days">
      ${last14.map(x=>`<div class="ms-col" title="${dayLabel(x.k)}: ${fmtQty(x.v)} ${u}">
        <span class="ms-v">${x.v?fmtQty(x.v):""}</span>
        <span class="ms-b${x.k===todayKey()?" td":""}" style="height:${max14 ? Math.max(x.v?4:0, Math.round(x.v*60/max14)) : 0}px"></span>
        <span class="ms-d">${keyDate(x.k).getDate()}</span></div>`).join("")}
    </div>
  `);
  measureChart = measureSeries(p);
  drawMeasureChart(); bindMeasureHover();
}
/* courbe d'un objectif chiffré : total réalisé + prévision jusqu'à l'objectif */
let measureChart = null;
function measureSeries(p){
  const f = measureForecast(p), today = todayKey(), T = p.measure.target;
  const created = p.createdAt ? dayKey(new Date(p.createdAt)) : today;
  const start = [created, ...(p.logs||[]).map(l=>l.date)].sort()[0];
  const cap = new Date(); cap.setFullYear(cap.getFullYear()+30);
  let end = today;
  if(f.eta && f.eta > end) end = f.eta < dayKey(cap) ? f.eta : dayKey(cap);
  const days = [];
  for(let d = keyDate(start); dayKey(d) <= end; d.setDate(d.getDate()+1)) days.push(dayKey(d));
  const perDay = {}; (p.logs||[]).forEach(l=>{ perDay[l.date] = (perDay[l.date]||0) + l.amount; });
  let run = 0;
  const cum = days.map(k => k > today ? null : (run += perDay[k]||0));
  const ti = days.indexOf(today);
  const proj = days.map((k,i)=> i<ti || !f.avg || f.total>=T ? null : Math.min(T, f.total + f.avg*(i-ti)));
  return {days, cum, proj, perDay, T, ti, unit:p.measure.unit, f};
}
function drawMeasureChart(hi){
  const cv = $("#msChart"); if(!cv || !measureChart) return;
  const s = measureChart;
  const box = cv.parentElement.getBoundingClientRect();
  const W = Math.max(240, Math.round(box.width)), H = Math.round(box.height) || 190;
  const dpr = window.devicePixelRatio || 1;
  cv.width = W*dpr; cv.height = H*dpr;
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,W,H);
  const max = Math.max(s.T, ...s.cum.filter(v=>v!==null));
  ctx.font="10px sans-serif";
  const padL = Math.max(28, Math.ceil(ctx.measureText(fmtQty(max)).width) + 10), padR=12, padT=12, padB=22;
  const w = W-padL-padR, h = H-padT-padB, nd = s.days.length;
  const x = i => padL + (nd<=1 ? w/2 : i*w/(nd-1));
  const y = v => padT + h - (v/max)*h;
  s.x = x; s.inv = px => nd<=1 ? 0 : (px - padL) * (nd-1) / w;

  ctx.strokeStyle=cssv("--line"); ctx.lineWidth=1;
  ctx.fillStyle="#7a8a99"; ctx.textAlign="right"; ctx.textBaseline="middle";
  for(let g=0; g<=4; g++){
    const v = max*g/4;
    ctx.beginPath(); ctx.moveTo(padL,y(v)); ctx.lineTo(W-padR,y(v)); ctx.stroke();
    ctx.fillText(fmtQty(Math.round(v)), padL-6, y(v));
  }
  // dates : ~4 repères (avec l'année si la période est longue)
  const long = nd > 300;
  const lab = k => { const d = keyDate(k); return long ? `${MONTHS[d.getMonth()].slice(0,3)} ${d.getFullYear()}` : shortDay(d); };
  ctx.textBaseline="top";
  const ticks = nd<=1 ? [0] : [...new Set([0, Math.round((nd-1)/3), Math.round(2*(nd-1)/3), nd-1])];
  ticks.forEach((i,j)=>{
    ctx.textAlign = j===0 && ticks.length>1 ? "left" : j===ticks.length-1 && ticks.length>1 ? "right" : "center";
    ctx.fillText(lab(s.days[i]), x(i), padT+h+6);
  });
  // prévision
  const pi = s.proj.findIndex(v=>v!==null);
  if(pi>=0){
    let last = pi; s.proj.forEach((v,i)=>{ if(v!==null) last = i; });
    ctx.setLineDash([6,5]); ctx.strokeStyle=cssv("--ink"); ctx.globalAlpha=.55; ctx.lineWidth=2;
    ctx.beginPath(); ctx.moveTo(x(pi),y(s.proj[pi])); ctx.lineTo(x(last),y(s.proj[last])); ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha=1;
  }
  // réalisé
  const lastI = s.ti>=0 ? s.ti : nd-1;
  const grad = ctx.createLinearGradient(0,padT,0,padT+h);
  grad.addColorStop(0,cssv("--ink")+"22"); grad.addColorStop(1,cssv("--ink")+"00");
  ctx.beginPath(); ctx.moveTo(x(0), y(s.cum[0]));
  for(let i=1;i<=lastI;i++) ctx.lineTo(x(i), y(s.cum[i]));
  ctx.lineTo(x(lastI), padT+h); ctx.lineTo(x(0), padT+h); ctx.closePath(); ctx.fillStyle=grad; ctx.fill();
  ctx.beginPath(); ctx.moveTo(x(0), y(s.cum[0]));
  for(let i=1;i<=lastI;i++) ctx.lineTo(x(i), y(s.cum[i]));
  ctx.strokeStyle=cssv("--ink"); ctx.lineWidth=2; ctx.lineJoin="round"; ctx.lineCap="round"; ctx.stroke();
  const dot = (i,v)=>{ ctx.beginPath(); ctx.arc(x(i),y(v),4.5,0,Math.PI*2); ctx.fillStyle=cssv("--ink"); ctx.fill(); ctx.strokeStyle=cssv("--card"); ctx.lineWidth=2; ctx.stroke(); };
  const hv = hi===undefined ? null : (s.cum[hi]!==null ? s.cum[hi] : s.proj[hi]);
  if(hv!==null && hv!==undefined){
    ctx.strokeStyle="#cfd8e0"; ctx.lineWidth=1;
    ctx.beginPath(); ctx.moveTo(x(hi),padT); ctx.lineTo(x(hi),padT+h); ctx.stroke();
    dot(hi, hv);
  } else dot(lastI, s.cum[lastI]);
}
function bindMeasureHover(){
  const wrap = $("#msChartWrap"); if(!wrap) return;
  const tip = $("#msTip");
  const hover = e=>{
    const s = measureChart; if(!s || !s.x) return;
    const r = wrap.getBoundingClientRect();
    const i = Math.max(0, Math.min(s.days.length-1, Math.round(s.inv(e.clientX - r.left))));
    const real = s.cum[i], pr = s.proj[i], u = escapeHtml(s.unit);
    if(real===null && (pr===null || pr===undefined)){ tip.style.display="none"; drawMeasureChart(); return; }
    drawMeasureChart(i);
    tip.innerHTML = real!==null
      ? `<b>${dayLabel(s.days[i])} ${s.days[i].slice(0,4)}</b><br>Total: ${fmtQty(real)} ${u}${s.perDay[s.days[i]]?`<br>+${fmtQty(s.perDay[s.days[i]])} ${u} that day`:""}`
      : `<b>${dayLabel(s.days[i])} ${s.days[i].slice(0,4)}</b><br>Forecast: ${fmtQty(pr)} ${u}`;
    tip.style.display = "block";
    tip.style.left = Math.min(Math.max(s.x(i) - tip.offsetWidth/2, 0), r.width - tip.offsetWidth) + "px";
  };
  wrap.addEventListener("pointermove", hover);
  wrap.addEventListener("pointerdown", hover);
  wrap.addEventListener("pointerleave", ()=>{ tip.style.display="none"; drawMeasureChart(); });
}
window.addEventListener("resize",()=>{ if($("#msChart")) drawMeasureChart(); });


function openPlanSheet(id){
  const p = id ? S.plans.find(x=>x.id===id) : {title:"",why:""};
  const isNew = !id;
  openSheet(`
    <h3>${isNew?ico("target")+" New goal":"Edit goal"}</h3>
    <label class="fld">Goal</label>
    <input id="plTitle" value="${escapeHtml(p.title)}" placeholder="e.g. Master the guitar" />
    <label class="fld">Why it matters (optional)</label>
    <input id="plWhy" value="${escapeHtml(p.why||"")}" placeholder="e.g. Play on stage with my friends" />
    <label class="fld">Tracking</label>
    <div class="seg" id="plMode">
      <button type="button" data-m="h">${ico("timer")} Track my hours</button>
      <button type="button" data-m="none">${ico("check")} No tracking</button>
    </div>
    <div id="plMeasureBox">
    <label class="fld">${ico("ruler")} Total to reach</label>
    <div class="pl-measure">
      <input id="plTarget" inputmode="decimal" value="${p.measure?fmtQty(p.measure.target).replace(/\s/g,""):""}" placeholder="e.g. 5000" aria-label="Total to reach" />
      <input id="plUnit" value="${escapeHtml(p.measure?p.measure.unit:"h")}" placeholder="h" aria-label="Unit" />
    </div>
    <div class="small" style="margin-top:6px;">Add your time each day: the finish date updates by itself and gets closer the more you put in.</div>
    <label class="fld">Sub-actions (optional)</label>
    <div id="plSubs">${planSubs(p).map(x=>`<div class="pl-subed" data-sid="${x.id}"><input value="${escapeHtml(x.name)}" maxlength="40" aria-label="Sub-action name" /><button type="button" class="iconbtn" data-del aria-label="Remove">${ico("trash")}</button></div>`).join("")}</div>
    <button type="button" class="pl-addsub" id="plSubAdd">${ico("plus")} Add a sub-action</button>
    <div class="small">The time you add on a sub-action also counts in the total. Removing one keeps its time, under « General ».</div>
    </div>
    <div class="small" id="plNoneHint" style="margin-top:2px;">No hours to add: just mark the goal as reached when it's done.</div>
    <div style="height:14px;"></div>
    <button class="btn" id="plSave">Save</button>
    ${isNew?"":`<div style="text-align:center;margin-top:12px;"><button class="danger-link" id="plDel">${ico("trash")} Delete goal</button></div>`}
  `);
  setTimeout(()=>{ const t=$("#plTitle"); if(t && isNew) t.focus(); },120);
  // avec ou sans suivi des heures (un objectif existant sans total est « sans suivi »)
  let mode = isNew || p.measure ? "h" : "none";
  const setMode = m => {
    mode = m;
    $$("#plMode button").forEach(b=>b.classList.toggle("on", b.dataset.m===m));
    $("#plMeasureBox").style.display = m==="h" ? "" : "none";
    $("#plNoneHint").style.display   = m==="h" ? "none" : "";
  };
  $$("#plMode button").forEach(b=>b.addEventListener("click",()=>setMode(b.dataset.m)));
  setMode(mode);
  const subRow = () => `<div class="pl-subed" data-sid=""><input value="" maxlength="40" placeholder="e.g. Shadowing" aria-label="Sub-action name" /><button type="button" class="iconbtn" data-del aria-label="Remove">${ico("trash")}</button></div>`;
  $("#plSubAdd").addEventListener("click",()=>{ $("#plSubs").insertAdjacentHTML("beforeend", subRow()); const l = $$("#plSubs input"); l[l.length-1].focus(); });
  $("#plSubs").addEventListener("click", e=>{ const d = e.target.closest("[data-del]"); if(d) d.closest(".pl-subed").remove(); });
  $("#plSave").addEventListener("click",()=>{
    const title = $("#plTitle").value.trim();
    if(!title){ shake($("#plTitle")); return; }
    let measure = null;
    if(mode==="h"){
      const target = parseQty($("#plTarget").value.replace(/\s/g,""));
      if(!(target>0)){ shake($("#plTarget")); return; }
      measure = {target, unit:$("#plUnit").value.trim() || "h"};
    }
    const why = $("#plWhy").value.trim();
    // sous-actions : noms modifiés, nouvelles, retirées (leur temps passe dans « General »)
    const seen = new Set();
    const subs = $$("#plSubs .pl-subed").map(r=>({id:r.dataset.sid || uid(), name:r.querySelector("input").value.trim()}))
      .filter(x=>x.name && !seen.has(x.name.toLowerCase()) && seen.add(x.name.toLowerCase()));
    const keepIds = new Set(subs.map(x=>x.id));
    (p.logs||[]).forEach(l=>{ if(l.subId && !keepIds.has(l.subId)) delete l.subId; });
    // passage suivi -> sans suivi : l'objectif repart « en cours » (les heures restent gardées)
    const wasTracked = !isNew && hasMeasure(p);
    if(isNew) S.plans.push({id:uid(), title, why, measure, logs:[], subs, createdAt:todayISO(), doneAt:""});
    else { p.title=title; p.why=why; p.measure=measure; p.logs = p.logs || []; p.subs = subs; }
    const q = isNew ? S.plans[S.plans.length-1] : p;
    if(hasMeasure(q)) q.doneAt = planDone(q) ? (q.doneAt || todayISO()) : "";
    else if(wasTracked) q.doneAt = "";
    save(); closeSheet(); toast(isNew?"Goal created":"Goal saved"); renderPlans();
  });
  if(!isNew) $("#plDel").addEventListener("click",()=>{
    S.plans = S.plans.filter(x=>x.id!==id);
    save(); closeSheet(); toast("Goal deleted"); renderPlans();
  });
}

/* ============================================================
   DETTES & CRÉANCES
   - dette réglée  -> crée une DÉPENSE réelle (argent sorti)
   - créance reçue -> crée un REVENU réel (argent entré)
   La ligne de dette n'est qu'un suivi : la supprimer ne touche pas au solde.
   Pour annuler le mouvement d'argent, utiliser « Annuler » (le règlement est défait).
============================================================ */
// crée le mouvement d'argent correspondant au règlement
function settleDebt(d){
  d.settled = true;
  d.settledDate = todayISO();
  if(d.lent) return;  // prêt remboursé : l'argent revient dans le disponible, sans revenu
  if(d.type==="dette"){
    if(!S.cats.some(c=>c.id===DEBT_CAT_ID)) S.cats.push({...DEBT_CAT});
    S.tx.push({id:uid(), amount:d.amount, catId:DEBT_CAT_ID, note:debtLabel(d), date:d.settledDate, debtId:d.id});
  }else{
    S.income.push({id:uid(), amount:d.amount, note:debtLabel(d), date:d.settledDate, debtId:d.id});
  }
}
// défait le règlement : le mouvement d'argent est retiré
function unsettleDebt(d){
  S.tx     = S.tx.filter(t=>t.debtId!==d.id);
  S.income = S.income.filter(i=>i.debtId!==d.id);
  d.settled = false; d.settledDate = "";
}
function renderDebts(){
  const dettesDue   = S.debts.filter(d=>d.type==="dette"   && !d.settled).reduce((a,d)=>a+d.amount,0);
  const creancesDue = S.debts.filter(d=>d.type==="creance" && !d.settled).reduce((a,d)=>a+d.amount,0);
  // carte d'accueil
  $("#dettesDue").textContent   = moneyShown ? fmt(dettesDue)   : MASK;   // résumé de l'accueil : masqué
  $("#creancesDue").textContent = moneyShown ? fmt(creancesDue) : MASK;
  // écran dédié
  $("#dettesTotal").textContent   = fmt(dettesDue);
  $("#creancesTotal").textContent = fmt(creancesDue);

  const order = (a,b)=> (a.settled?1:0)-(b.settled?1:0) || b.date.localeCompare(a.date);
  const dettes   = S.debts.filter(d=>d.type==="dette").sort(order);
  const creances = S.debts.filter(d=>d.type==="creance").sort(order);
  $("#dettesList").innerHTML   = dettes.length   ? dettes.map(debtRow).join("")   : `<div class="empty">No debts.</div>`;
  $("#creancesList").innerHTML = creances.length ? creances.map(debtRow).join("") : `<div class="empty">Nobody owes you money.</div>`;
  bindDebtRows();
}
function debtRow(d){
  const isDette = d.type==="dette";
  const action = isDette ? "Mark paid" : "Mark received";
  const doneLbl = isDette ? "Paid ✓" : "Received ✓";
  return `<div class="debt${d.settled?' done':''}" data-id="${d.id}">
    <div class="debt-top">
      <span class="debt-who">${escapeHtml(d.person||"—")}</span>
      <span class="debt-amt">${fmt(d.amount)} FCFA</span>
    </div>
    ${d.lent?`<div class="small">${ico("out")} Loan — ${d.settled?"paid back, the money is back in your available money":"taken out of your available money"}</div>`:""}
    ${d.note?`<div class="small">${escapeHtml(d.note)}</div>`:""}
    <div class="debt-actions">
      ${d.settled
        ? `<span class="badge ok">${doneLbl}</span><button class="linkbtn" data-act="undo">Undo</button>`
        : `<button class="btn sm" data-act="settle">${action}</button>`}
      <button class="linkbtn danger" data-act="del">Delete</button>
    </div>
  </div>`;
}
function bindDebtRows(){
  $$("#screen-debts .debt").forEach(row=>{
    const id=row.dataset.id;
    const d=S.debts.find(x=>x.id===id); if(!d) return;
    const btn=(act)=>row.querySelector(`[data-act="${act}"]`);
    if(btn("settle")) btn("settle").addEventListener("click",()=>{
      settleDebt(d); save();
      toast(d.lent?"Loan paid back — money back in available"
           :d.type==="dette"?"Debt paid — expense recorded":"Money received — income recorded");
      renderAll();
    });
    if(btn("undo")) btn("undo").addEventListener("click",()=>{
      unsettleDebt(d); save();
      toast(d.lent?"Repayment undone — loan open again"
           :d.type==="dette"?"Payment undone — expense removed":"Payment undone — income removed");
      renderAll();
    });
    if(btn("del")) btn("del").addEventListener("click",()=>{
      if(d.lent && !d.settled) confirmDeleteLoan(d);
      else if(d.settled && !d.lent) confirmDeleteSettled(d);
      else { S.debts=S.debts.filter(x=>x.id!==id); save(); toast("Deleted"); renderAll(); }
    });
  });
}
// Supprimer une ligne DÉJÀ RÉGLÉE : on demande quoi faire du mouvement d'argent,
// pour qu'aucune suppression ne modifie le solde par surprise.
function confirmDeleteSettled(d){
  const isDette = d.type==="dette";
  const mvt = isDette ? "the expense" : "the income";
  openSheet(`
    <h3>${ico("trash")} Delete this entry</h3>
    <div class="small">${escapeHtml(d.person||"—")} · <b>${fmt(d.amount)} FCFA</b> — already ${isDette?"paid":"received"}.<br>
      Settling it created ${mvt} that goes with it in your history.</div>
    <div style="height:14px;"></div>
    <button class="btn" id="delKeep">Delete the entry, keep ${mvt}</button>
    <div class="small" style="margin-top:6px;">Your overall money doesn't change.</div>
    <div style="height:16px;"></div>
    <button class="btn ghost" id="delBoth">Also delete ${mvt}</button>
    <div class="small" style="margin-top:6px;">As if it was never settled: your balance will go ${isDette?"up":"down"} by ${fmt(d.amount)} FCFA.</div>
    <div style="height:14px;"></div>
    <div style="text-align:center;"><button class="linkbtn" id="delCancel">Cancel</button></div>
  `);
  $("#delKeep").addEventListener("click",()=>{
    // le mouvement reste, mais devient une ligne ordinaire (plus de lien)
    S.tx.forEach(t=>{ if(t.debtId===d.id) delete t.debtId; });
    S.income.forEach(i=>{ if(i.debtId===d.id) delete i.debtId; });
    S.debts=S.debts.filter(x=>x.id!==d.id);
    save();closeSheet();toast("Entry deleted — balance unchanged");renderAll();
  });
  $("#delBoth").addEventListener("click",()=>{
    unsettleDebt(d);
    S.debts=S.debts.filter(x=>x.id!==d.id);
    save();closeSheet();toast("Entry and transaction deleted");renderAll();
  });
  $("#delCancel").addEventListener("click",closeSheet);
}
// Supprimer un prêt pas encore remboursé : l'argent revient-il, ou est-il perdu ?
function confirmDeleteLoan(d){
  openSheet(`
    <h3>${ico("trash")} Delete this loan</h3>
    <div class="small">${escapeHtml(d.person||"—")} · <b>${fmt(d.amount)} FCFA</b> — not paid back yet.</div>
    <div style="height:14px;"></div>
    <button class="btn" id="lnLost">They won't pay back — money lost</button>
    <div class="small" style="margin-top:6px;">Your overall money doesn't change, and no expense is created.</div>
    <div style="height:16px;"></div>
    <button class="btn ghost" id="lnBack">Loan cancelled — put the money back</button>
    <div class="small" style="margin-top:6px;">As if the loan never happened: your overall money will go up by ${fmt(d.amount)} FCFA.</div>
    <div style="height:14px;"></div>
    <div style="text-align:center;"><button class="linkbtn" id="lnCancel">Cancel</button></div>
  `);
  $("#lnLost").addEventListener("click",()=>{
    S.lostLoans = (S.lostLoans||0) + d.amount;
    S.debts=S.debts.filter(x=>x.id!==d.id);
    save();closeSheet();toast("Loan deleted — money lost");renderAll();
  });
  $("#lnBack").addEventListener("click",()=>{
    S.debts=S.debts.filter(x=>x.id!==d.id);
    save();closeSheet();toast("Loan deleted — money back in available");renderAll();
  });
  $("#lnCancel").addEventListener("click",closeSheet);
}
function openAddDebt(type){
  const isDette = type==="dette";
  openSheet(`
    <h3>${isDette?"＋ New debt (I owe)":"＋ New: owed to me"}</h3>
    ${isDette
      ? `<div class="small">When you mark it paid, an expense of the same amount will be recorded in your history (the money leaves your balance).</div>`
      : `<label class="fld">Type</label>
    <select id="dKind">
      <option value="lent" selected>I'm lending them money</option>
      <option value="owed">They owe me for something else</option>
    </select>
    <div class="small" id="dKindInfo" style="margin-top:6px;"></div>`}
    <label class="fld">${isDette?"Who do you owe?":"Who owes you?"}</label>
    <input id="dPerson" placeholder="e.g. Awa, shop, bank…" />
    <label class="fld">Amount (FCFA)</label>
    <input id="dAmt" inputmode="numeric" placeholder="0" />
    <label class="fld">Note (optional)</label>
    <input id="dNote" placeholder="e.g. loan, bought on credit…" />
    <div style="height:14px;"></div>
    <button class="btn" id="dSave">Add</button>
  `);
  $("#dAmt").addEventListener("input",e=>{const x=e.target.value.replace(/\D/g,"");e.target.value=x?fmt(x):"";});
  const kindInfo = ()=>{ $("#dKindInfo").textContent = $("#dKind").value==="lent"
    ? "The amount is taken out of your available money right away, without counting as an expense. When they pay you back, the money comes back (without counting as income)."
    : "Nothing leaves now. When you mark it received, income of the same amount will be recorded in your history."; };
  if(!isDette){ $("#dKind").addEventListener("change",kindInfo); kindInfo(); }
  setTimeout(()=>$("#dPerson").focus(),120);
  $("#dSave").addEventListener("click",()=>{
    const amt=Number($("#dAmt").value.replace(/\D/g,""));
    if(!amt){shake($("#dAmt"));return;}
    const lent = !isDette && $("#dKind").value==="lent";
    S.debts.push({id:uid(), type, person:$("#dPerson").value.trim()||"—", amount:amt, note:$("#dNote").value.trim(), date:todayISO(), settled:false, settledDate:"", ...(lent?{lent:true}:{})});
    save();closeSheet();toast(isDette?"Debt added":lent?"Loan added — taken out of available":"Money owed to you added");renderAll();
  });
}
$("#debtsCard").addEventListener("click",()=>show("debts"));
$("#debtsBack").addEventListener("click",()=>show("home"));
$("#addDette").addEventListener("click",()=>openAddDebt("dette"));
$("#addCreance").addEventListener("click",()=>openAddDebt("creance"));

/* ============================================================
   HISTORIQUE & ANALYSE
============================================================ */
let histM = 0; // 0 = ce mois, 1 = mois dernier
$$("#monthSeg button").forEach(b=>{
  b.addEventListener("click",()=>{
    histM = Number(b.dataset.m);
    $$("#monthSeg button").forEach(x=>x.classList.toggle("on", x===b));
    renderHistory();
  });
});
function renderHistory(){
  const cur = nowYM(), prev = prevYM();
  const yms = histM===0?cur:prev;
  $("#histMonthLabel").textContent = monthName(yms);
  const txs = txOfMonth(yms);

  // historique des revenus du mois (salaire + ponctuels)
  const incs = S.income.filter(i=>incYM(i)===yms).sort((a,b)=>b.date.localeCompare(a.date));
  $("#histIncomeTotal").textContent = (moneyShown ? fmt(incs.reduce((a,i)=>a+i.amount,0)) : MASK) + " FCFA";
  $("#incomeList").innerHTML = incs.length ? incs.map(incomeRow).join("") : `<div class="empty">No income this month.</div>`;
  bindIncomeRows("#incomeList");

  // répartition
  const byCat = {};
  txs.forEach(t=>{ byCat[t.catId]=(byCat[t.catId]||0)+t.amount; });
  const entries = Object.entries(byCat).sort((a,b)=>b[1]-a[1]);
  const total = txs.reduce((a,t)=>a+t.amount,0);
  drawDonut(entries);
  $("#donutLegend").innerHTML = entries.length ? entries.map(([id,v])=>{
    const c=catById(id); const pct=total?Math.round(v/total*100):0;
    return `<div class="li"><span class="dot" style="background:${c.color}"></span><span class="ln">${c.name}</span><span class="lv">${fmt(v)} · ${pct}%</span></div>`;
  }).join("") : `<div class="small">No expenses this month.</div>`;

  // dépenses par jour & catégorie
  const byDay = {};
  txs.forEach(t=>{ const day=t.date.slice(0,10); (byDay[day]=byDay[day]||[]).push(t); });
  const days = Object.keys(byDay).sort().reverse();
  $("#dailyBreakdown").innerHTML = days.length ? days.map(day=>{
    const dayTxs = byDay[day];
    const dayTotal = dayTxs.reduce((a,t)=>a+t.amount,0);
    const byC = {};
    dayTxs.forEach(t=>{ byC[t.catId]=(byC[t.catId]||0)+t.amount; });
    const d = new Date(day+"T00:00:00");
    const label = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
    const rows = Object.entries(byC).sort((a,b)=>b[1]-a[1]).map(([cid,v])=>{
      const c=catById(cid);
      return `<div class="dcat"><span class="dcat-n">${c.icon} ${c.name}</span><span class="dcat-v">${fmt(v)} FCFA</span></div>`;
    }).join("");
    return `<div class="dayblock">
      <div class="dayhead"><span class="dayname">${label}</span><span class="daytot">${fmt(dayTotal)} FCFA</span></div>
      ${rows}
    </div>`;
  }).join("") : `<div class="empty">No expenses this month.</div>`;

  // comparaison
  const curT = totalOfMonth(cur), prevT = totalOfMonth(prev);
  $("#cmpPrev").textContent = fmt(prevT);
  $("#cmpCur").textContent = fmt(curT);
  const d = curT - prevT;
  const de = $("#cmpDelta");
  if(prevT===0 && curT===0){ de.textContent=""; }
  else if(d>0){ de.className="delta righted up"; de.textContent=`▲ +${fmt(d)} FCFA vs last month`; }
  else if(d<0){ de.className="delta righted down"; de.textContent=`▼ ${fmt(d)} FCFA vs last month`; }
  else { de.className="delta righted"; de.textContent="= same as last month"; }

  // liste complète
  const list=[...txs].sort((a,b)=>b.date.localeCompare(a.date));
  $("#fullList").innerHTML = list.length ? list.map(txRow).join("") : `<div class="empty">No expenses this month.</div>`;
  bindTxRows("#fullList");
}
function drawDonut(entries){
  const cv=$("#donut"), ctx=cv.getContext("2d");
  const W=cv.width, cx=W/2, cy=W/2, r=W/2-6, ir=r*0.6;
  ctx.clearRect(0,0,W,W);
  const total=entries.reduce((a,e)=>a+e[1],0);
  if(!total){
    ctx.beginPath();ctx.arc(cx,cy,r,0,Math.PI*2);ctx.fillStyle=cssv("--line");ctx.fill();
    ctx.beginPath();ctx.arc(cx,cy,ir,0,Math.PI*2);ctx.fillStyle=cssv("--card");ctx.fill();
    return;
  }
  let a=-Math.PI/2;
  entries.forEach(([id,v])=>{
    const slice=v/total*Math.PI*2;
    ctx.beginPath();ctx.moveTo(cx,cy);ctx.arc(cx,cy,r,a,a+slice);ctx.closePath();
    ctx.fillStyle=catById(id).color;ctx.fill();
    a+=slice;
  });
  ctx.beginPath();ctx.arc(cx,cy,ir,0,Math.PI*2);ctx.fillStyle=cssv("--card");ctx.fill();
  ctx.fillStyle=cssv("--ink");ctx.font="bold 15px sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";
  ctx.fillText(fmt(total),cx,cy-7);
  ctx.fillStyle="#7a8a99";ctx.font="10px sans-serif";ctx.fillText("FCFA",cx,cy+9);
}

/* ============================================================
   STATISTIQUES (icône 📈 en haut à droite)
   Courbe d'évolution des dépenses + chiffres utiles en dessous.
============================================================ */
let statsPeriod = "6";   // "6" | "12" mois, "30j" = 30 derniers jours, "all" = tous les mois
let statsFrom = "home";  // écran vers lequel revient le bouton ‹
function setStatsPeriod(p){
  statsPeriod = p;
  $$("#statsSeg button").forEach(x=>x.classList.toggle("on", x.dataset.p===p));
}
$$("#statsSeg button").forEach(b=>{
  b.addEventListener("click",()=>{ setStatsPeriod(b.dataset.p); renderStats(); });
});
$("#statsBtn").addEventListener("click",()=>{ statsFrom="home"; show("stats"); });
// depuis l'historique : statistiques de TOUTES les dépenses, tous les mois confondus
$("#histStatsBtn").addEventListener("click",()=>{ statsFrom="history"; setStatsPeriod("all"); show("stats"); });
$("#statsBack").addEventListener("click",()=>show(statsFrom));

// tous les mois depuis le premier mouvement enregistré jusqu'au mois courant
function allMonths(){
  const firsts = [...S.tx, ...S.income].map(x=>x.date.slice(0,7)).sort();
  const cur = nowYM();
  if(!firsts.length || firsts[0] > cur) return [cur];
  const out = [];
  let [y,m] = firsts[0].split("-").map(Number);
  while(out.length < 1200){
    const yms = y+"-"+String(m).padStart(2,"0");
    out.push(yms);
    if(yms===cur) break;
    m++; if(m>12){m=1;y++;}
  }
  return out;
}

// n derniers mois, du plus ancien au plus récent : ["2026-03", …, "2026-08"]
function lastMonths(n){
  const out=[], d=new Date(); d.setDate(1);
  for(let i=n-1;i>=0;i--){ const x=new Date(d); x.setMonth(d.getMonth()-i); out.push(ym(x)); }
  return out;
}
// n derniers jours, du plus ancien au plus récent : ["2026-07-06", …]
function lastDays(n){
  const out=[], d=new Date();
  for(let i=n-1;i>=0;i--){
    const x=new Date(d); x.setDate(d.getDate()-i);
    out.push(x.getFullYear()+"-"+String(x.getMonth()+1).padStart(2,"0")+"-"+String(x.getDate()).padStart(2,"0"));
  }
  return out;
}
// série affichée par la courbe, selon la période choisie
function statsSeries(){
  if(statsPeriod==="30j"){
    const days = lastDays(30);
    const exp = days.map(day=>S.tx.filter(t=>t.date.slice(0,10)===day).reduce((a,t)=>a+t.amount,0));
    const inc = days.map(day=>S.income.filter(i=>i.date.slice(0,10)===day).reduce((a,i)=>a+i.amount,0));
    // 1 étiquette sur 5 pour ne pas surcharger l'axe
    const labels = days.map((d,i)=> (i%5===0||i===days.length-1) ? d.slice(8) : "");
    return {keys:days, labels, exp, inc, unit:"jour"};
  }
  const months = statsPeriod==="all" ? allMonths() : lastMonths(Number(statsPeriod));
  const exp = months.map(totalOfMonth);
  const inc = months.map(incomeOfMonth);
  const step = Math.max(1, Math.ceil(months.length/6));   // ~6 étiquettes max sur l'axe
  const multiYear = months[0].slice(0,4) !== months[months.length-1].slice(0,4);
  const labels = months.map((m,i)=> (i%step===0||i===months.length-1)
    ? MONTHS[Number(m.slice(5))-1].slice(0,3) + (multiYear ? " "+m.slice(2,4) : "") : "");
  return {keys:months, labels, exp, inc, unit:"mois"};
}

function renderStats(){
  const s = statsSeries();
  const nExp = s.exp.reduce((a,v)=>a+v,0);
  $("#statsPeriodLbl").textContent = statsPeriod==="30j" ? "Last 30 days"
    : statsPeriod==="all" ? `since ${monthName(s.keys[0])}` : "Last "+statsPeriod+" months";
  $("#statsTopLbl").textContent    = $("#statsPeriodLbl").textContent;
  $("#statsSub").textContent = nExp ? `${fmtF(nExp)} spent over the period` : "Your spending over time";
  drawLineChart(s);
  $("#chartEmpty").innerHTML = nExp ? "" : `<div class="empty">No expenses in this period.</div>`;

  /* ---- chiffres clés ---- */
  const cur = nowYM();
  const active = s.exp.filter(v=>v>0).length;              // périodes réellement utilisées
  const moy    = active ? Math.round(nExp/active) : 0;
  const today  = new Date();
  const jours  = today.getDate();
  const dsMois = new Date(today.getFullYear(), today.getMonth()+1, 0).getDate();
  const depMois= totalOfMonth(cur);
  const parJour= Math.round(depMois/jours);
  const projec = Math.round(parJour*dsMois);
  const revPer = s.inc.reduce((a,v)=>a+v,0);
  const tauxEp = revPer ? Math.round((revPer-nExp)/revPer*100) : 0;
  const kpi=(k,v,h)=>`<div class="kpi"><div class="k">${k}</div><div class="v">${v}</div>${h?`<div class="h">${h}</div>`:""}</div>`;
  const unitEn = s.unit==="mois" ? "month" : "day";   // s.unit reste "jour" | "mois" (comparé ailleurs)
  $("#statsKpis").innerHTML =
    kpi("Total spent", fmt(nExp), statsPeriod==="all" ? `over ${s.keys.length} month${s.keys.length>1?"s":""}` : "over the period") +
    kpi("Total received", fmt(revPer), statsPeriod==="all" ? "salary + income" : "over the period") +
    kpi(`Average per ${unitEn}`, fmt(moy), active?`over ${active} ${unitEn}${active>1?"s":""} with expenses`:"—") +
    kpi("Average spend / day", fmt(parJour), "this month") +
    kpi("End-of-month projection", fmt(projec), `at the current pace (${dsMois} days)`) +
    kpi("Share not spent", (revPer?tauxEp+" %":"—"), "of the period's income");

  /* ---- plan anti-découvert (seulement si la projection dépasse l'argent disponible) ---- */
  renderRescue(cur, jours, dsMois, depMois, parJour, projec);

  /* ---- top catégories sur la période ---- */
  const inRange = t => statsPeriod==="30j" ? s.keys.includes(t.date.slice(0,10)) : s.keys.includes(txYM(t));
  const txs = S.tx.filter(inRange);
  const byCat = {};
  txs.forEach(t=>{ byCat[t.catId]=(byCat[t.catId]||0)+t.amount; });
  const tops = Object.entries(byCat).sort((a,b)=>b[1]-a[1]).slice(0, statsPeriod==="all" ? undefined : 5);
  const maxCat = tops.length ? tops[0][1] : 1;
  $("#statsTopCats").innerHTML = tops.length ? tops.map(([id,v])=>{
    const c = catById(id), pct = nExp?Math.round(v/nExp*100):0;
    return `<div class="catstat">
      <div class="ch"><span class="cn">${c.icon} ${c.name}</span><span class="cv">${fmt(v)} · ${pct}%</span></div>
      <div class="bar"><span style="width:${Math.round(v/maxCat*100)}%;background:${c.color}"></span></div>
    </div>`;
  }).join("") : `<div class="empty">Nothing to show.</div>`;

  /* ---- habitudes ---- */
  const JOURS = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  const byDow = [0,0,0,0,0,0,0];
  txs.forEach(t=>{ byDow[new Date(t.date).getDay()] += t.amount; });
  const bestDow = byDow.indexOf(Math.max(...byDow));
  const biggest = txs.slice().sort((a,b)=>b.amount-a.amount)[0];
  const iMax = s.exp.indexOf(Math.max(...s.exp));
  const posOnly = s.exp.map((v,i)=>[v,i]).filter(([v])=>v>0);
  const iMin = posOnly.length ? posOnly.sort((a,b)=>a[0]-b[0])[0][1] : -1;
  const nom = i => i<0 ? "—" : (s.unit==="mois" ? monthName(s.keys[i]) : fmtDate(s.keys[i]+"T00:00:00"));
  const line=(k,v)=>`<div class="statline"><span class="sl">${k}</span><span class="sv">${v}</span></div>`;
  $("#statsHabits").innerHTML = txs.length ? (
    line("Day you spend the most", byDow[bestDow] ? `${JOURS[bestDow]} · ${fmt(byDow[bestDow])}` : "—") +
    line("Biggest expense", `${catById(biggest.catId).icon} ${fmt(biggest.amount)}`) +
    line(`Most expensive ${s.unit==="mois"?"month":"day"}`, `${nom(iMax)} · ${fmt(s.exp[iMax])}`) +
    line(`Cheapest ${s.unit==="mois"?"month":"day"}`, iMin<0?"—":`${nom(iMin)} · ${fmt(s.exp[iMin])}`) +
    line("Number of expenses", txs.length) +
    line("Average expense", fmt(Math.round(nExp/txs.length)))
  ) : `<div class="empty">Not enough expenses yet to spot any habits.</div>`;

  /* ---- détail période par période (du plus récent au plus ancien) ---- */
  const rows = s.keys.map((k,i)=>({k, i})).reverse().filter(r=>s.exp[r.i]||s.inc[r.i]);
  $("#statsMonths").innerHTML = rows.length ? rows.map(({k,i})=>{
    const solde = s.inc[i]-s.exp[i];
    const label = s.unit==="mois" ? monthName(k) : fmtDate(k+"T00:00:00");
    return `<div class="statline">
      <span class="sl" style="text-transform:capitalize;color:var(--ink);font-weight:700;">${label}</span>
      <span class="sv">
        <span style="color:var(--red)">−${fmt(s.exp[i])}</span>
        <span style="color:var(--muted);font-weight:600"> · </span>
        <span style="color:var(--green)">+${fmt(s.inc[i])}</span>
        <div class="h" style="font-size:11px;color:${solde<0?"var(--red)":"var(--muted)"};font-weight:700;">balance ${solde<0?"":"+"}${fmt(solde)}</div>
      </span>
    </div>`;
  }).join("") : `<div class="empty">No transactions in this period.</div>`;
}

/* Plan anti-découvert : les dépenses prévues jusqu'au 10 du mois suivant (au rythme du
   mois en cours) dépassent l'argent disponible ? On montre combien il manque, le plafond
   de dépense par jour pour tenir jusqu'au 10, où réduire (loisirs d'abord) et l'argent
   prêté à récupérer. L'épargne n'est pas proposée. */
function renderRescue(cur, jours, dsMois, depMois, parJour, projec){
  const box = $("#statsRescue"); if(!box) return;
  const RESCUE_NEXT_DAYS = 10;                         // on doit tenir jusqu'au 10 du mois suivant
  const now   = new Date();
  const until = new Date(now.getFullYear(), now.getMonth()+1, RESCUE_NEXT_DAYS);
  const untilLbl = `${RESCUE_NEXT_DAYS} ${MONTHS[until.getMonth()]}`;
  const left  = dsMois - jours + RESCUE_NEXT_DAYS;     // jours restants (fin du mois + 10 jours)
  const dispo = soldeGlobal();                         // argent disponible maintenant

  /* --- dépenses quotidiennes : catégories où l'on dépense au moins 4 jours différents ce mois-ci
     (2 jours en tout début de mois). Les dépenses ponctuelles (loyer, gros achat…) sont déjà
     sorties de l'argent disponible : on ne les prolonge pas sur les jours restants. --- */
  const RESCUE_MIN_DAYS = Math.min(4, Math.max(2, jours));
  const byCat = {};
  txOfMonth(cur).forEach(t=>{
    const r = byCat[t.catId] || (byCat[t.catId] = {v:0, days:new Set()});
    r.v += t.amount; r.days.add(t.date.slice(0,10));
  });
  const all = Object.entries(byCat).map(([id, o])=>({c:catById(id), v:o.v, daily:o.days.size>=RESCUE_MIN_DAYS}));
  const oneOff = all.filter(r=>!r.daily);
  const rows = all.filter(r=>r.daily).map(r=>{
    const rate = r.v/jours;
    return {c:r.c, rate, rem: rate*left, cut: 0};
  });
  const dailyRate = rows.reduce((a,r)=>a+r.rate, 0);   // rythme des dépenses quotidiennes / jour
  const reste = Math.round(dailyRate*left);            // dépenses quotidiennes prévues d'ici le 10
  if(reste <= dispo){ box.innerHTML = ""; return; }

  const manque = reste - Math.max(0, dispo);           // ce qui manquerait au rythme actuel
  const perDay = left>0 ? Math.floor(Math.max(0, dispo)/left) : 0;
  const effort = dailyRate ? Math.min(100, Math.round((1 - perDay/dailyRate)*100)) : 0;

  /* --- où réduire : uniquement les dépenses quotidiennes --- */
  let need = Math.min(manque, rows.reduce((a,r)=>a+r.rem, 0));
  // 1) loisirs d'abord : jusqu'à 60 % de ce qui est prévu
  const fun = rows.filter(r=>r.c.bucket!=="besoins");
  const funCap = fun.reduce((a,r)=>a+r.rem*0.6, 0);
  if(funCap>0){
    const k = Math.min(1, need/funCap);
    fun.forEach(r=>{ r.cut = r.rem*0.6*k; });
    need -= Math.min(need, funCap);
  }
  // 2) le reste réparti sur toutes les catégories, au prorata de ce qui reste prévu
  if(need>0){
    const pool = rows.reduce((a,r)=>a+(r.rem-r.cut), 0);
    if(pool>0) rows.forEach(r=>{ r.cut += (r.rem-r.cut)*Math.min(1, need/pool); });
  }
  const cuts = rows.filter(r=>r.cut>=1).sort((a,b)=>b.cut-a.cut);

  /* --- argent récupérable (l'épargne n'est pas proposée) --- */
  const lent = sumLent();
  const extra = [];
  if(lent>0)         extra.push([ico("swap"), "Ask for the money you lent back", lent]);

  const line=(k,v)=>`<div class="statline"><span class="sl">${k}</span><span class="sv">${v}</span></div>`;
  box.innerHTML = `<div class="card rescue">
    <div class="section-title"><span class="st">${ico("danger")} Avoid going overdrawn</span></div>
    <div class="alert bad"><span class="ico">${ico("warn")}</span><div>${dispo<0
      ? `You're already overdrawn by <span class="amt">${fmtF(-dispo)}</span>.${reste?` At your daily spending rate, you'd spend another <span class="amt">${fmtF(reste)}</span> by ${untilLbl}.`:""}`
      : `At your daily spending rate, you'd spend another <span class="amt">${fmtF(reste)}</span> by ${untilLbl}, but you only have <span class="amt">${fmtF(dispo)}</span> left. You'd be short <span class="amt">${fmtF(manque)}</span>.`}</div></div>

    ${left>0 ? `<div class="rs-goal">
      <div class="rs-k">To avoid going overdrawn until ${untilLbl}</div>
      <div class="rs-v">${dispo>0 ? `${fmtF(perDay)} <small>max / day</small>` : `0 FCFA <small>of extra spending</small>`}</div>
      <div class="rs-h">for ${left} day${left>1?"s":""} · your daily spending: ${fmtF(dailyRate)} / day${effort>0?` (−${effort}%)`:""}</div>
    </div>` : ""}

    ${cuts.length ? `<div class="rs-sub">Where to cut back</div>
      ${cuts.map(r=>{
        const max = Math.max(0, Math.floor((r.rem-r.cut)/left));
        return line(`${r.c.icon} ${r.c.name}<div class="rs-sm">max ${fmt(max)} / day instead of ${fmt(r.rate)}</div>`,
                    `<span style="color:var(--green)">−${fmt(r.cut)}</span>`);
      }).join("")}
      ${oneOff.length ? `<div class="rs-sm" style="margin-top:6px">One-off expenses not counted: ${oneOff.map(r=>`${r.c.icon} ${r.c.name}`).join(", ")}</div>` : ""}` : ""}

    ${extra.length ? `<div class="rs-sub">Money you can get back</div>
      ${extra.map(([i,k,v])=>line(`${i} ${k}`, fmt(v))).join("")}` : ""}

    <div class="rs-tip">${ico("bulb")} Put off non-urgent purchases until after ${untilLbl} and log every expense to stay within your daily limit.</div>
  </div>`;
}

/* Courbe : dépenses (rouge, remplie) + revenus (vert) — canvas natif, zéro librairie */
function drawLineChart(s){
  const cv = $("#lineChart"); if(!cv) return;
  const box = cv.parentElement.getBoundingClientRect();
  const W = Math.max(240, Math.round(box.width)), H = Math.round(box.height) || 190;
  const dpr = window.devicePixelRatio || 1;
  cv.width = W*dpr; cv.height = H*dpr;
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,W,H);

  const padL=44, padR=10, padT=12, padB=22;
  const w = W-padL-padR, h = H-padT-padB;
  const n = s.exp.length;
  const max = Math.max(1, ...s.exp, ...s.inc);
  const x = i => padL + (n<=1 ? w/2 : i*w/(n-1));
  const y = v => padT + h - (v/max)*h;

  // grille + graduations
  ctx.strokeStyle=cssv("--line"); ctx.lineWidth=1;
  ctx.fillStyle="#7a8a99"; ctx.font="10px sans-serif"; ctx.textAlign="right"; ctx.textBaseline="middle";
  for(let g=0; g<=3; g++){
    const gy = padT + h - (g/3)*h;
    ctx.beginPath(); ctx.moveTo(padL,gy); ctx.lineTo(W-padR,gy); ctx.stroke();
    ctx.fillText(fmt(Math.round(max*g/3)), padL-6, gy);
  }
  // étiquettes de l'axe des abscisses
  ctx.textAlign="center"; ctx.textBaseline="top";
  s.labels.forEach((l,i)=>{ if(l) ctx.fillText(l, x(i), padT+h+6); });

  const trace = (vals, color, fill)=>{
    if(fill){
      const grad = ctx.createLinearGradient(0,padT,0,padT+h);
      grad.addColorStop(0, color+"33"); grad.addColorStop(1, color+"00");
      ctx.beginPath(); ctx.moveTo(x(0), padT+h);
      vals.forEach((v,i)=>ctx.lineTo(x(i), y(v)));
      ctx.lineTo(x(n-1), padT+h); ctx.closePath();
      ctx.fillStyle=grad; ctx.fill();
    }
    ctx.beginPath();
    vals.forEach((v,i)=>{ i?ctx.lineTo(x(i),y(v)):ctx.moveTo(x(i),y(v)); });
    ctx.strokeStyle=color; ctx.lineWidth=2.4; ctx.lineJoin="round"; ctx.lineCap="round"; ctx.stroke();
    // points (masqués quand la série est trop dense, ex. 30 jours)
    if(n<=13){
      vals.forEach((v,i)=>{
        ctx.beginPath(); ctx.arc(x(i),y(v),3.2,0,Math.PI*2);
        ctx.fillStyle=cssv("--card"); ctx.fill();
        ctx.strokeStyle=color; ctx.lineWidth=2; ctx.stroke();
      });
    }
  };
  trace(s.inc, "#0e9f6e", false);
  trace(s.exp, "#ef4444", true);
}
// la courbe est dessinée en pixels : on la redessine si la largeur change
window.addEventListener("resize",()=>{
  if(S && $("#screen-stats").classList.contains("active")) drawLineChart(statsSeries());
});

/* ============================================================
   SHEETS (modales) : éditer tx, revenu, budget, objectifs
============================================================ */
function openSheet(html){
  $("#sheetBody").innerHTML = html;
  decorateDates($("#sheetBody"));
  $("#sheet").style.display="block";
  $("#sheetBg").classList.add("show");
}
function closeSheet(){ $("#sheet").style.display="none"; $("#sheetBg").classList.remove("show"); }
$("#sheetBg").addEventListener("click",closeSheet);

function openTxSheet(id){
  const t=S.tx.find(x=>x.id===id); if(!t)return;
  if(t.bizEntryId) return openBizMirrorSheet(t, "out");
  const c=catById(t.catId);
  const linked = t.debtId ? S.debts.find(x=>x.id===t.debtId) : null;
  const rec    = t.recId  ? (S.recurrents||[]).find(x=>x.id===t.recId) : null;
  openSheet(`
    <h3>${c.icon} ${c.name}</h3>
    <div class="small">${fmtDateTime(t.date)}</div>
    ${linked?`<div class="small">${ico("card")} Repayment of your debt to <b>${escapeHtml(linked.person||"—")}</b>. Deleting it will mark this debt as "to pay" again.</div>`:""}
    ${t.eventId?`<div class="small">Expense linked to an event. Deleting it will mark the event as "to pay" again.</div>`:""}
    ${rec?`<div class="small">${ico("repeat")} Added automatically (<b>${escapeHtml(rec.note||c.name)}</b>). Editing it only changes this month; deleting it won't bring it back.</div>`:""}
    <label class="fld">Amount (FCFA)</label>
    <input id="edAmt" inputmode="numeric" value="${fmt(t.amount)}" />
    <label class="fld">Category</label>
    <select id="edCat">${S.cats.filter(cc=>cc.id!==BIZ_CAT.id).map(cc=>`<option value="${cc.id}" ${cc.id===t.catId?"selected":""}>${cc.icon} ${cc.name}</option>`).join("")}</select>
    <label class="fld">Date</label>
    <input id="edDate" type="date" value="${t.date.slice(0,10)}" />
    <label class="fld">Note</label>
    <input id="edNote" value="${escapeHtml(t.note)}" />
    <div style="height:16px;"></div>
    <button class="btn" id="edSave">Save</button>
    <div style="text-align:center;margin-top:12px;"><button class="danger-link" id="edDel">${ico("trash")} Delete this expense</button></div>
  `);
  $("#edAmt").addEventListener("input",e=>{const d=e.target.value.replace(/\D/g,"");e.target.value=d?fmt(d):"";});
  $("#edSave").addEventListener("click",()=>{
    const amt=Number($("#edAmt").value.replace(/\D/g,""));
    if(!amt){shake($("#edAmt"));return;}
    t.amount=amt; t.catId=$("#edCat").value; t.note=$("#edNote").value.trim();
    const dv=$("#edDate").value;
    if(dv && dv!==t.date.slice(0,10)) t.date = dv+"T12:00:00.000Z"; // jour changé
    if(linked){ linked.amount=amt; linked.settledDate=t.date; } // garde la dette alignée
    save();closeSheet();toast("Updated");renderAll();
  });
  $("#edDel").addEventListener("click",()=>{
    if(linked){ linked.settled=false; linked.settledDate=""; } // la dette redevient à payer
    // dépense générée par une récurrente : on mémorise le mois pour ne pas la recréer
    if(rec && t.recMonth && !rec.skips.includes(t.recMonth)) rec.skips.push(t.recMonth);
    S.tx=S.tx.filter(x=>x.id!==id);save();closeSheet();
    toast(linked?"Repayment undone — debt to pay":"Deleted");renderAll();
  });
}

/* ----- Revenus : ajout ponctuel + édition ----- */
function openAddIncome(){
  openSheet(`
    <h3>＋ Money in</h3>
    <div class="small">Bonus, sale, gift, one-off pay… It adds to your available money.</div>
    <label class="fld">Amount (FCFA)</label>
    <input id="inAmt" inputmode="numeric" placeholder="0" />
    <label class="fld">Note (optional)</label>
    <input id="inNote" placeholder="e.g. bonus, sold phone" />
    <div style="height:14px;"></div>
    <button class="btn" id="inSave">Add income</button>
  `);
  $("#inAmt").addEventListener("input",e=>{const d=e.target.value.replace(/\D/g,"");e.target.value=d?fmt(d):"";});
  setTimeout(()=>$("#inAmt").focus(),120);
  $("#inSave").addEventListener("click",()=>{
    const amt=Number($("#inAmt").value.replace(/\D/g,""));
    if(!amt){shake($("#inAmt"));return;}
    S.income.push({id:uid(), amount:amt, note:$("#inNote").value.trim()||"Income", date:todayISO()});
    save();closeSheet();toast("Income added");renderAll();
  });
}
function openIncomeSheet(id){
  const i=S.income.find(x=>x.id===id); if(!i)return;
  if(i.bizEntryId) return openBizMirrorSheet(i, "in");
  const linked = i.debtId ? S.debts.find(x=>x.id===i.debtId) : null;
  openSheet(`
    <h3>${linked?ico("swap")+" Loan repaid":(i.auto?ico("briefcase")+" Salary":ico("in")+" Income")}</h3>
    <div class="small">${fmtDate(i.date)}${i.auto?" · added automatically":""}</div>
    ${linked?`<div class="small">Repayment received from <b>${escapeHtml(linked.person||"—")}</b>. Deleting it will mark this loan as "pending" again.</div>`:""}
    <label class="fld">Amount (FCFA)</label>
    <input id="inEdAmt" inputmode="numeric" value="${fmt(i.amount)}" />
    <label class="fld">Note</label>
    <input id="inEdNote" value="${escapeHtml(i.note||"")}" />
    <div style="height:16px;"></div>
    <button class="btn" id="inEdSave">Save</button>
    <div style="text-align:center;margin-top:12px;"><button class="danger-link" id="inEdDel">${ico("trash")} Delete this income</button></div>
  `);
  $("#inEdAmt").addEventListener("input",e=>{const d=e.target.value.replace(/\D/g,"");e.target.value=d?fmt(d):"";});
  $("#inEdSave").addEventListener("click",()=>{
    const amt=Number($("#inEdAmt").value.replace(/\D/g,""));
    if(!amt){shake($("#inEdAmt"));return;}
    i.amount=amt; i.note=$("#inEdNote").value.trim()||"Income";
    if(linked) linked.amount=amt; // garde la créance alignée
    save();closeSheet();toast("Updated");renderAll();
  });
  $("#inEdDel").addEventListener("click",()=>{
    if(linked){ linked.settled=false; linked.settledDate=""; } // la créance redevient en attente
    S.income=S.income.filter(x=>x.id!==id);save();closeSheet();
    toast(linked?"Repayment undone — loan pending":"Deleted");renderAll();
  });
}

/* ----- Ajuster l'argent global (bouton ✏️ en haut à droite) -----
   Quand une transaction a été mal saisie ou oubliée, on cale simplement l'argent
   global sur l'argent RÉEL. L'écart est mémorisé dans S.soldeAdjust : SEULE la ligne
   « Argent disponible (global) » change. Aucun revenu, aucune dépense, aucune ligne
   d'historique n'est créée ; les stats, catégories et totaux du mois sont intacts. */
function openAdjustSolde(){
  const cur = soldeGlobal();
  const adj = S.soldeAdjust || 0;
  openSheet(`
    <h3>${ico("edit")} Edit total money</h3>
    <div class="small">Enter the money you <b>actually</b> have (cash + mobile money + bank). Only this line changes: your history, this month's expenses and your statistics stay the same.</div>
    <label class="fld">Actual money available (FCFA)</label>
    <input id="adjAmt" inputmode="numeric" value="${cur>0?fmt(cur):""}" placeholder="0" />
    <div class="small" id="adjDiff" style="margin-top:8px;">&nbsp;</div>
    <div style="height:14px;"></div>
    <button class="btn" id="adjSave">Save</button>
    ${adj ? `<div style="text-align:center;margin-top:12px;">
      <div class="small">Adjustment currently applied: <b>${adj>0?"+":"−"}${fmtF(Math.abs(adj))}</b></div>
      <button class="linkbtn" id="adjReset">Go back to the amount calculated by the app</button>
    </div>` : ""}
  `);
  const typed  = ()=> Number(($("#adjAmt").value||"").replace(/\D/g,""));
  const diffNow= ()=> typed() - cur;
  const refresh = ()=>{
    const d = diffNow(), el = $("#adjDiff");
    if(!d){ el.innerHTML = "Same as the current amount — nothing will change."; el.style.color=""; return; }
    el.innerHTML = `Your total money will go from <b>${fmtF(cur)}</b> to <b>${fmtF(typed())}</b> (${d>0?"+":"−"}${fmt(Math.abs(d))}).`;
    el.style.color = d>0 ? "var(--green)" : "var(--red)";
  };
  $("#adjAmt").addEventListener("input",e=>{
    const x=e.target.value.replace(/\D/g,""); e.target.value=x?fmt(x):"";
    refresh();
  });
  refresh();
  setTimeout(()=>{ $("#adjAmt").focus(); $("#adjAmt").select(); },120);
  $("#adjSave").addEventListener("click",()=>{
    const d = diffNow();
    if(!d){ closeSheet(); toast("No changes"); return; }
    S.soldeAdjust = adj + d;         // on décale le solde, sans toucher aux mouvements
    save();closeSheet();
    toast("Total money updated");
    renderAll();
  });
  const rst = $("#adjReset");
  if(rst) rst.addEventListener("click",()=>{
    S.soldeAdjust = 0;
    save();closeSheet();toast("Adjustment removed");renderAll();
  });
}
$("#editSolde").addEventListener("click", openAdjustSolde);

/* ----- Récupérer toutes les données (bouton 💾) -----
   - JSON : sauvegarde complète de l'app (tout S, sauf le code de verrouillage)
   - CSV  : tous les mouvements d'argent, lisible dans Excel (séparateur « ; ») */
function downloadFile(name, content, type){
  const blob = new Blob([content], {type});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
}
function exportJSON(){
  const {pin, ...data} = S;   // le code de sécurité ne sort pas de l'app
  downloadFile(`my-budget-backup-${todayDate()}.json`, JSON.stringify(data, null, 2), "application/json");
}
function exportCSV(){
  const cell = v => {
    const s = String(v ?? "");
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g,'""')}"` : s;
  };
  const day = iso => new Date(iso).toLocaleDateString("en-GB");
  const rows = [];
  S.income.forEach(i=>rows.push({date:i.date, type:"Income", cat:i.auto?"Salary":"Income", amount:i.amount, note:i.note||""}));
  S.tx.forEach(t=>rows.push({date:t.date, type:"Expense", cat:catById(t.catId).name, amount:-t.amount, note:t.note||""}));
  S.savings.forEach(s=>{
    const g = s.goalId ? S.goals.find(x=>x.id===s.goalId) : null;
    rows.push({date:s.date, type:"Savings", cat:s.goalId ? "Goal: "+(g ? g.name : (s.goalName||"deleted")) : "Safety reserve", amount:-s.amount, note:""});
  });
  rows.sort((a,b)=>b.date.localeCompare(a.date));
  const lines = [["Date","Type","Category","Amount (FCFA)","Note"].join(";")]
    .concat(rows.map(r=>[day(r.date), r.type, r.cat, r.amount, r.note].map(cell).join(";")));
  // BOM UTF-8 : Excel affiche correctement les accents
  downloadFile(`my-budget-transactions-${todayDate()}.csv`, "﻿"+lines.join("\r\n"), "text/csv;charset=utf-8");
}
$("#exportBtn").addEventListener("click",()=>{
  const nMv = S.income.length + S.tx.length + S.savings.length;
  openSheet(`
    <h3>${ico("download")} Get my data</h3>
    <div class="small">Download a copy of everything in the app: ${nMv} transaction${nMv>1?"s":""}, ${S.debts.length} debt${S.debts.length>1?"s":""}/loan${S.debts.length>1?"s":""}, ${S.goals.length} goal${S.goals.length>1?"s":""}, ${(S.events||[]).length} event${(S.events||[]).length>1?"s":""}, categories and settings.</div>
    <div style="height:14px;"></div>
    <button class="btn" id="expJson">Full backup (.json)</button>
    <div class="small" style="margin-top:6px;">All the app's data, to keep somewhere safe. Your PIN code isn't included.</div>
    <div style="height:16px;"></div>
    <button class="btn ghost" id="expCsv">All transactions (.csv / Excel)</button>
    <div class="small" style="margin-top:6px;">Income, expenses and savings for every month, to open in Excel or Google Sheets.</div>
  `);
  $("#expJson").addEventListener("click",()=>{ exportJSON(); toast("Backup downloaded"); });
  $("#expCsv").addEventListener("click",()=>{ exportCSV(); toast("CSV file downloaded"); });
});

/* ----- Salaire mensuel : espace dédié ----- */
function applySalaire(newSal){
  S.salaireMensuel = newSal;
  // met à jour le salaire déjà crédité pour le mois courant, puis crédite les mois manquants
  const cur = nowYM();
  const curAuto = S.income.find(i=>i.auto && i.month===cur);
  if(curAuto) curAuto.amount = newSal;
  if(newSal>0 && !S.salaireDepuis) S.salaireDepuis = cur;
  ensureSalary();
}
$("#editSalaire").addEventListener("click",()=>{
  if(!moneyShown) return askPin(()=>{ showMoney(); openSalarySheet(); });
  openSalarySheet();
});
function openSalarySheet(){
  openSheet(`
    <h3>${ico("briefcase")} Set monthly salary</h3>
    <div class="small">This amount is added to your available money automatically every month. Update it whenever your salary changes.</div>
    <label class="fld">Amount (FCFA)</label>
    <input id="salAmt" inputmode="numeric" value="${S.salaireMensuel?fmt(S.salaireMensuel):''}" placeholder="0" />
    <div style="height:14px;"></div>
    <button class="btn" id="salSave">Save</button>
  `);
  $("#salAmt").addEventListener("input",e=>{const d=e.target.value.replace(/\D/g,"");e.target.value=d?fmt(d):"";});
  setTimeout(()=>$("#salAmt").focus(),120);
  $("#salSave").addEventListener("click",()=>{
    applySalaire(Number($("#salAmt").value.replace(/\D/g,""))||0);
    save();closeSheet();toast("Salary saved");renderAll();
  });
}

/* ----- Salaire arrivé en avance : on crédite tout de suite le salaire du mois suivant.
   Il compte dans l'argent disponible dès maintenant, et dans le budget du mois qu'il paie ;
   le 1er de ce mois, il n'est pas crédité une 2e fois (ensureSalary voit qu'il existe). ----- */
function nextYM(){ const d = new Date(); d.setDate(1); d.setMonth(d.getMonth()+1); return ym(d); }
$("#earlySalaire").addEventListener("click",()=>{
  if(!moneyShown) return askPin(()=>{ showMoney(); openEarlySalarySheet(); });
  openEarlySalarySheet();
});
function openEarlySalarySheet(){
  const nx = nextYM(), mName = MONTHS[+nx.slice(5,7)-1];
  const got = S.income.find(i=>i.auto && i.month===nx);
  if(got){
    openSheet(`
      <h3>${ico("briefcase")} ${mName} salary</h3>
      <div class="small">Received early on <b>${fmtDate(got.date)}</b> · <b>${fmtF(got.amount)}</b>.<br>It counts in your ${mName} budget and won't be added again on ${mName} 1st.</div>
      <div style="height:16px;"></div>
      <button class="btn ghost" id="esUndo">${ico("undo")} It didn't arrive — undo</button>`);
    $("#esUndo").addEventListener("click",()=>{
      S.income = S.income.filter(i=>i.id!==got.id);
      save(); closeSheet(); toast("Early salary removed"); renderAll();
    });
    return;
  }
  openSheet(`
    <h3>${ico("zap")} Salary arrived early</h3>
    <div class="small">Your ${mName} salary is already on your account? Add it now: it goes into your available money today, counts in your ${mName} budget, and won't be added a second time on ${mName} 1st.</div>
    <label class="fld">Amount received (FCFA)</label>
    <input id="esAmt" inputmode="numeric" value="${fmt(S.salaireMensuel)}" />
    <label class="fld">Received on</label>
    <input id="esDate" type="date" value="${todayDate()}" max="${todayDate()}" />
    <div style="height:14px;"></div>
    <button class="btn" id="esSave">Add my ${mName} salary</button>`);
  $("#esAmt").addEventListener("input",e=>{const d=e.target.value.replace(/\D/g,"");e.target.value=d?fmt(d):"";});
  $("#esSave").addEventListener("click",()=>{
    const amt = Number($("#esAmt").value.replace(/\D/g,""))||0;
    if(amt<=0){ shake($("#esAmt")); return; }
    if(S.income.some(i=>i.auto && i.month===nx)){ closeSheet(); return; }
    S.income.push({id:uid(), amount:amt, note:"Salary", date:dateFromInput($("#esDate").value), auto:true, month:nx, early:true});
    save(); closeSheet(); toast(`${mName} salary added`); renderAll();
  });
}

/* ----- Limites par catégorie : l'utilisateur définit chaque plafond ----- */
$("#editLimits").addEventListener("click",()=>{
  openSheet(`
    <h3>Spending limits</h3>
    <div class="small">Set a monthly limit per category. Leave empty / 0 for "no limit". The bar turns orange at 80%, then red once you go over.</div>
    ${S.cats.map(c=>`
      <label class="fld">${c.icon} ${c.name} (FCFA)</label>
      <input class="limInput" data-cat="${c.id}" inputmode="numeric" value="${c.limit?fmt(c.limit):''}" placeholder="0 = no limit" />
    `).join("")}
    <div style="height:14px;"></div>
    <button class="btn" id="limSave">Save limits</button>
  `);
  $$(".limInput").forEach(inp=>inp.addEventListener("input",e=>{const d=e.target.value.replace(/\D/g,"");e.target.value=d?fmt(d):"";}));
  $("#limSave").addEventListener("click",()=>{
    $$(".limInput").forEach(inp=>{
      const c=S.cats.find(x=>x.id===inp.dataset.cat);
      if(c) c.limit = Number(inp.value.replace(/\D/g,"")) || 0;
    });
    save();closeSheet();toast("Limits saved");renderAll();
  });
});

/* ----- Règle 50/30/20 (pourcentages seuls) ----- */
$("#editBudget").addEventListener("click",()=>{
  openSheet(`
    <h3>50/30/20 rule</h3>
    <div class="small">How to split your monthly income between needs, wants and savings.</div>
    <label class="fld">Needs (%)</label>
    <input id="bBes" inputmode="numeric" value="${S.rule.besoins}" />
    <label class="fld">Wants (%)</label>
    <input id="bLoi" inputmode="numeric" value="${S.rule.loisirs}" />
    <label class="fld">Savings (%)</label>
    <input id="bEpa" inputmode="numeric" value="${S.rule.epargne}" />
    <div class="small" id="bSum" style="margin-top:8px;"></div>
    <div style="height:14px;"></div>
    <button class="btn" id="bSave">Save</button>
  `);
  const sum=()=>{const t=(+$("#bBes").value||0)+(+$("#bLoi").value||0)+(+$("#bEpa").value||0);
    $("#bSum").textContent=`Total: ${t}%`+(t!==100?" — should be 100%":" ✓"); $("#bSum").style.color=t!==100?"#ef4444":"#0e9f6e";};
  ["bBes","bLoi","bEpa"].forEach(id=>$("#"+id).addEventListener("input",sum)); sum();
  $("#bSave").addEventListener("click",()=>{
    S.rule={besoins:+$("#bBes").value||0,loisirs:+$("#bLoi").value||0,epargne:+$("#bEpa").value||0};
    save();closeSheet();toast("Rule updated");renderAll();
  });
});

function openAddToGoal(id){
  const g=S.goals.find(x=>x.id===id);if(!g)return;
  const dispo = soldeGlobal();
  openSheet(`
    <h3>Set aside for "${g.name}"</h3>
    <div class="small">Already saved: ${fmtF(g.saved)} / ${fmtF(g.target)}</div>
    <div class="small">Available money: <b>${fmtF(dispo)}</b> — savings will be taken from your total balance.</div>
    <label class="fld">Amount to set aside (FCFA)</label>
    <input id="gAdd" inputmode="numeric" placeholder="0" />
    <div style="height:14px;"></div>
    <button class="btn" id="gAddSave">Set aside</button>
  `);
  $("#gAdd").addEventListener("input",e=>{const d=e.target.value.replace(/\D/g,"");e.target.value=d?fmt(d):"";});
  setTimeout(()=>$("#gAdd").focus(),120);
  $("#gAddSave").addEventListener("click",()=>{
    const v=Number($("#gAdd").value.replace(/\D/g,""));
    if(!v){shake($("#gAdd"));return;}
    const wasReached = g.target>0 && g.saved>=g.target;
    g.saved += v;
    S.savings.push({id:uid(), goalId:g.id, goalName:g.name, amount:v, date:todayISO()});
    save();closeSheet();
    toast(v>dispo ? "Saved — total balance is negative" : "Savings added");
    renderAll();
    // objectif tout juste atteint : demander si l'achat va dans les dépenses
    if(!wasReached && g.target>0 && g.saved>=g.target) setTimeout(()=>confirmDeleteGoal(g,true),350);
  });
}
function openEditGoal(id){
  const g = id ? S.goals.find(x=>x.id===id) : {name:"",target:0,saved:0,due:""};
  const isNew = !id;
  openSheet(`
    <h3>${isNew?"New savings goal":"Edit goal"}</h3>
    <label class="fld">Name</label>
    <input id="gName" value="${escapeHtml(g.name)}" placeholder="e.g. Buy a motorbike" />
    <label class="fld">Target amount (FCFA)</label>
    <input id="gTarget" inputmode="numeric" value="${g.target?fmt(g.target):""}" placeholder="0" />
    <label class="fld">Already saved (FCFA)</label>
    <input id="gSaved" inputmode="numeric" value="${g.saved?fmt(g.saved):""}" placeholder="0" />
    <label class="fld">Target date (optional)</label>
    <input id="gDue" type="month" value="${g.due||""}" />
    <div style="height:14px;"></div>
    <button class="btn" id="gSave">Save</button>
    ${!isNew?`<div style="text-align:center;margin-top:12px;"><button class="danger-link" id="gDel">${ico("trash")} Delete goal</button></div>`:""}
  `);
  ["gTarget","gSaved"].forEach(i=>$("#"+i).addEventListener("input",e=>{const d=e.target.value.replace(/\D/g,"");e.target.value=d?fmt(d):"";}));
  $("#gSave").addEventListener("click",()=>{
    const name=$("#gName").value.trim()||"Goal";
    const target=Number($("#gTarget").value.replace(/\D/g,""))||0;
    const saved=Number($("#gSaved").value.replace(/\D/g,""))||0;
    const due=$("#gDue").value||"";
    if(isNew){ S.goals.push({id:uid(),name,target,saved,due}); }
    else { g.name=name;g.target=target;g.saved=saved;g.due=due; }
    save();closeSheet();toast("Goal saved");renderAll();
  });
  if(!isNew) $("#gDel").addEventListener("click",()=>confirmDeleteGoal(g));
}
/* Que devient l'argent d'un objectif (à la suppression, ou dès qu'il est atteint) :
   - achat fait + ajouté aux dépenses -> une dépense est créée (historique + stats) et
     l'objectif disparaît : l'argent global ne bouge pas (l'épargne devient la dépense) ;
   - achat fait sans l'ajouter -> l'argent est considéré comme dépensé mais rien n'apparaît
     dans l'historique ni les stats — il est cumulé dans S.spentSavings ;
   - objectif abandonné -> l'argent épargné revient dans l'argent global.
   justReached = l'objectif vient d'être atteint : on propose aussi de le garder pour plus tard. */
function confirmDeleteGoal(g, justReached){
  const removeGoal = ()=>{
    S.savings.forEach(s=>{ if(s.goalId===g.id) s.goalName = g.name; });  // garde le nom pour l'export
    S.goals = S.goals.filter(x=>x.id!==g.id);
  };
  if(!(g.saved>0)){
    removeGoal(); save();closeSheet();toast("Goal deleted");renderAll();
    return;
  }
  const reached = g.target>0 && g.saved>=g.target;
  const defCat = S.cats.some(c=>c.id==="loisirs") ? "loisirs" : S.cats[0].id;
  const expBlock = `<button class="btn${reached?"":" ghost"}" id="gdExp">${ico("receipt")} Bought it — add to expenses</button>
    <div class="small" style="margin-top:6px;">An expense of ${fmtF(g.saved)} shows up in your history and stats. Your total money doesn't change.</div>
    <label class="fld">Expense category</label>
    <select id="gdCat">${S.cats.map(c=>`<option value="${c.id}" ${c.id===defCat?"selected":""}>${c.icon} ${c.name}</option>`).join("")}</select>`;
  const useBtn  = `<button class="btn ghost" id="gdUsed">Bought it — don't add to expenses</button>
    <div class="small" style="margin-top:6px;">The money counts as spent, with nothing in your history or stats. Your total money doesn't change.</div>`;
  const backBtn = `<button class="btn${reached?" ghost":""}" id="gdBack">Put the money back into available</button>
    <div class="small" style="margin-top:6px;">Goal dropped: your total money will go up by ${fmtF(g.saved)}.</div>`;
  const gap = `<div style="height:16px;"></div>`;
  const body = justReached ? expBlock+gap+useBtn
             : reached ? expBlock+gap+useBtn+gap+backBtn : backBtn+gap+expBlock+gap+useBtn;
  openSheet(`
    <h3>${justReached?`${ico("trophy")} Goal "${escapeHtml(g.name)}" reached!`:`${ico("trash")} Delete "${escapeHtml(g.name)}"`}</h3>
    <div class="small">${!justReached&&reached?"Goal reached: ":""}${fmtF(g.saved)} saved out of ${fmtF(g.target)}. ${justReached?"Did you buy it? Choose whether to add it to your expenses.":"What happens to this money?"}</div>
    <div style="height:14px;"></div>
    ${body}
    <div style="height:14px;"></div>
    <div style="text-align:center;"><button class="linkbtn" id="gdCancel">${justReached?"Later — keep the goal":"Cancel"}</button></div>
  `);
  $("#gdExp").addEventListener("click",()=>{
    S.tx.push({id:uid(), amount:g.saved, catId:$("#gdCat").value, note:g.name, date:todayISO()});
    removeGoal(); save();closeSheet();toast("Goal complete — expense saved");renderAll();
  });
  $("#gdUsed").addEventListener("click",()=>{
    S.spentSavings = (S.spentSavings||0) + g.saved;
    removeGoal(); save();closeSheet();toast("Goal deleted — money used");renderAll();
  });
  if(!justReached) $("#gdBack").addEventListener("click",()=>{
    removeGoal(); save();closeSheet();toast("Goal deleted — money back in available");renderAll();
  });
  $("#gdCancel").addEventListener("click",closeSheet);
}

/* ============================================================
   TOAST
============================================================ */
let toastT;
function toast(msg){
  let el=$("#toast");
  if(!el){ el=document.createElement("div"); el.id="toast";
    el.style.cssText="position:fixed;left:50%;bottom:90px;transform:translateX(-50%);background:#16202a;color:#fff;padding:11px 18px;border-radius:999px;font-size:14px;font-weight:700;z-index:99;box-shadow:0 8px 20px rgba(0,0,0,.25);opacity:0;transition:opacity .2s, bottom .2s;";
    document.body.appendChild(el); }
  el.textContent=msg; el.style.opacity="1"; el.style.bottom="100px";
  clearTimeout(toastT); toastT=setTimeout(()=>{el.style.opacity="0";el.style.bottom="90px";},1700);
}

/* ============================================================
   RENDER GLOBAL
============================================================ */
function renderAll(){
  renderHome();
  renderBudget();
  renderSaving();
  renderEvents();
  renderPlans();
  renderRoutines();
  renderNotes();
  renderHistory();
  renderDebts();
  renderStats();
  if($("#biz").style.display==="flex") renderBiz();
  if($("#vis").style.display==="flex") renderVision();   // 2e app ouverte : on la redessine aussi
}
/* ============================================================
   VERROUILLAGE PAR CODE (pavé 0-9)
============================================================ */
const PIN_LEN = 4;
let lockMode = "enter";   // "enter" | "create" | "confirm"
let pinBuffer = "";
let firstPin = "";

function buildLockPad(){
  const keys = ["1","2","3","4","5","6","7","8","9","","0","del"];
  $("#lockPad").innerHTML = keys.map(k=>{
    if(k==="")    return `<span></span>`;
    if(k==="del") return `<button class="lk fn" data-k="del" aria-label="Delete">${ico("backspace")}</button>`;
    return `<button class="lk" data-k="${k}">${k}</button>`;
  }).join("");
  $$("#lockPad .lk").forEach(b=>b.addEventListener("click",()=>onLockKey(b.dataset.k)));
}
function renderDots(err){
  let h="";
  for(let i=0;i<PIN_LEN;i++) h+=`<div class="dot-pin${i<pinBuffer.length?' on':''}${err?' err':''}"></div>`;
  $("#lockDots").innerHTML = h;
}
function updateLockUI(){
  const t = {enter:"Enter your PIN", create:"Create a PIN", confirm:"Confirm your PIN"};
  const s = {enter:"4-digit PIN", create:"Choose 4 digits", confirm:"Type the same PIN again"};
  $("#lockTitle").textContent = t[lockMode];
  $("#lockSub").textContent   = s[lockMode] || "";
  $("#lockSkip").style.display = (lockMode==="create") ? "block" : "none";
  renderDots();
}
function showLock(mode){
  lockMode = mode; pinBuffer = ""; firstPin = "";
  buildLockPad(); updateLockUI();
  $("#lock").style.display = "flex";
}
function onLockKey(k){
  if(k==="del"){ pinBuffer = pinBuffer.slice(0,-1); renderDots(); return; }
  if(pinBuffer.length >= PIN_LEN) return;
  pinBuffer += k; renderDots();
  if(pinBuffer.length === PIN_LEN) setTimeout(submitPin, 140);
}
function wrongPin(msg){
  renderDots(true);
  $("#lockSub").textContent = msg;
  if(navigator.vibrate) navigator.vibrate(180);
  pinBuffer = "";
  setTimeout(()=>{ renderDots(); }, 550);
}
function submitPin(){
  if(lockMode==="enter"){
    if(pinBuffer === S.pin) unlockApp();
    else wrongPin("Wrong PIN");
  } else if(lockMode==="create"){
    firstPin = pinBuffer; pinBuffer = ""; lockMode = "confirm"; updateLockUI();
  } else { // confirm
    if(pinBuffer === firstPin){
      S.pin = firstPin; save();
      unlockApp(); toast("PIN saved");
    } else {
      firstPin = ""; lockMode = "create";
      wrongPin("The PINs don't match");
      setTimeout(updateLockUI, 560);
    }
  }
}
function unlockApp(){
  $("#lock").style.display = "none";
  renderAll();
  showLauncher();   // après le code : on choisit l'application
}
$("#lockSkip").addEventListener("click",()=>{ $("#lock").style.display="none"; renderAll(); showLauncher(); });

/* ----- Montants masqués (carte noire de l'accueil + salaire mensuel + réserve de sécurité) : l'œil demande le code -----
   Un seul état pour les deux : taper le code une fois montre tout, l'œil barré remasque tout.
   Rien n'est enregistré : à chaque ouverture (et dès que l'app passe en arrière-plan) tout est remasqué. */
const MASK = "******";
let moneyShown = false;
function renderMoney(){ if(S){ renderHome(); renderBudget(); renderSaving(); renderDebts(); renderHistory(); } }
function showMoney(){ moneyShown = true; closeSheet(); renderMoney(); }
function hideMoney(){ if(moneyShown){ moneyShown = false; renderMoney(); } }
document.addEventListener("visibilitychange", ()=>{ if(document.hidden) hideMoney(); });
function toggleMoney(){ moneyShown ? hideMoney() : askPin(showMoney); }
$("#heroEye").addEventListener("click", toggleMoney);
$("#salEye").addEventListener("click", toggleMoney);
$("#resEye").addEventListener("click", toggleMoney);
// demande le code puis appelle onOk (sans code configuré : propose d'en créer un)
function askPin(onOk){
  if(!(S.pin && S.pin.length)){
    // pas de code : on propose d'en créer un (sinon n'importe qui pourrait voir l'argent)
    openSheet(`
      <h3>${ico("lock")} Show your money</h3>
      <div class="small">You haven't set a PIN yet. Create one so that only you can see your balance.</div>
      <div style="height:14px;"></div>
      <button class="btn" id="mpCreate">Create a PIN</button>
      <div style="text-align:center;margin-top:12px;"><button class="linkbtn" id="mpAnyway">Show without a PIN</button></div>`);
    $("#mpCreate").addEventListener("click", ()=>{ closeSheet(); showLock("create"); });
    $("#mpAnyway").addEventListener("click", onOk);
    return;
  }
  let buf = "";
  openSheet(`
    <h3>${ico("lock")} Enter your PIN</h3>
    <div class="small" id="mpSub">to show your money</div>
    <div class="dots" id="mpDots"></div>
    <div class="lockpad mp-pad" id="mpPad">
      ${["1","2","3","4","5","6","7","8","9","","0","del"].map(k=> k==="" ? `<span></span>`
        : k==="del" ? `<button class="lk fn" data-k="del" aria-label="Delete">${ico("backspace")}</button>`
        : `<button class="lk" data-k="${k}">${k}</button>`).join("")}
    </div>`);
  const dots = err => { $("#mpDots").innerHTML = Array.from({length:PIN_LEN},(_,i)=>
    `<div class="dot-pin${i<buf.length?" on":""}${err?" err":""}"></div>`).join(""); };
  dots();
  $("#mpPad").addEventListener("click", e=>{
    const b = e.target.closest("[data-k]"); if(!b) return;
    const k = b.dataset.k;
    if(k==="del"){ buf = buf.slice(0,-1); dots(); return; }
    if(buf.length >= PIN_LEN) return;
    buf += k; dots();
    if(buf.length < PIN_LEN) return;
    setTimeout(()=>{
      if(buf === S.pin) onOk();
      else { dots(true); $("#mpSub").textContent = "Wrong PIN, try again"; shake($("#mpDots")); buf = ""; setTimeout(()=>dots(), 450); }
    }, 140);
  });
}

// Bouton 🔒 de l'accueil : activer / modifier / désactiver le code
$("#lockBtn").addEventListener("click",()=>{
  const has = !!(S.pin && S.pin.length);
  openSheet(`
    <h3>${ico("lock")} PIN code</h3>
    <div class="small">${has?"A PIN is asked for every time you open the app.":"No PIN set. Turn on a 4-digit PIN to protect access to your numbers."}</div>
    <div style="height:14px;"></div>
    <button class="btn" id="secChange">${has?"Change PIN":"Turn on PIN"}</button>
    ${has?`<div style="text-align:center;margin-top:12px;"><button class="danger-link" id="secOff">Turn off PIN</button></div>`:""}
  `);
  $("#secChange").addEventListener("click",()=>{ closeSheet(); showLock("create"); });
  if(has) $("#secOff").addEventListener("click",()=>{ S.pin=""; save(); closeSheet(); toast("PIN turned off"); });
});

/* ============================================================
   LANCEUR D'APPLICATIONS + « MY BUSINESS » (2e application)
   Après le code (ou « Skip »), on choisit l'app : My Budget (l'app d'origine) ou My Business.
   Un business = {id, name, icon, desc, start:"YYYY-MM-DD", status:"active"|"paused"|"closed", notes, createdAt,
     tasks:[{id, text, due:"YYYY-MM-DD"|"", done, doneAt, createdAt}],
     entries:[{id, type:"in"|"out", amount, label, date:"YYYY-MM-DD", createdAt}]}
   L'argent d'un business est suivi à part : il ne touche pas au budget personnel.
============================================================ */
function showLauncher(){
  closeSheet();
  $("#biz").style.display = "none";
  if(typeof closeViewer==="function") closeViewer();
  $("#vis").style.display = "none";
  $("#lnVisSub").textContent = S.vision && S.vision.items.length ? `${S.vision.items.length} images` : "The life you're building, in pictures";
  const n = (S.businesses||[]).filter(b=>b.status!=="closed").length;
  $("#lnBizSub").textContent = n ? `${n} business${n>1?"es":""} in progress` : "Actions and money for each business";
  $("#launcher").style.display = "flex";
}
function openApp(app){
  if(app==="vision") return openVision();
  $("#launcher").style.display = "none"; $("#vis").style.display = "none";
  if(app==="biz"){ bizView = "list"; $("#biz").style.display = "flex"; bizNav = "home"; $("#bizScroll").scrollTop = 0; renderBiz(); }
  else { $("#biz").style.display = "none"; renderAll(); }
}
$$("#launcher [data-app]").forEach(b=>b.addEventListener("click",()=>openApp(b.dataset.app)));
$("#appsBtn").addEventListener("click", showLauncher);

const BIZ_STATUS = {active:"Active", paused:"Paused", closed:"Closed"};
/* Lien avec My Budget : chaque écriture d'un business a un « miroir » dans le budget
   (dépense -> S.tx catégorie Business, gain -> S.income), qui porte bizEntryId.
   On le modifie / supprime uniquement depuis My Business pour que les deux restent identiques. */
function syncBizMirror(b, e){
  const mine = x => x.bizEntryId===e.id;
  if(e.type==="out") S.income = S.income.filter(x=>!mine(x)); else S.tx = S.tx.filter(x=>!mine(x));
  if(e.type==="out" && !S.cats.some(c=>c.id===BIZ_CAT.id)) S.cats.push({...BIZ_CAT});
  const arr = e.type==="out" ? S.tx : S.income;
  let m = arr.find(mine);
  if(!m){ m = {id:uid(), bizEntryId:e.id}; arr.push(m); }
  const sameDay = m.date && m.date.slice(0,10)===e.date;
  Object.assign(m, {amount:e.amount, note:bizMirrorNote(b, e), bizId:b.id,
    date: sameDay ? m.date : (e.date===todayDate() ? todayISO() : e.date+"T12:00:00.000Z")});
  if(e.type==="out") m.catId = BIZ_CAT.id;
}
function removeBizMirrors(ids){
  const set = new Set(ids);
  S.tx = S.tx.filter(x=>!set.has(x.bizEntryId));
  S.income = S.income.filter(x=>!set.has(x.bizEntryId));
}
// fiche d'une dépense / d'un revenu venant d'un business, vue depuis My Budget
function openBizMirrorSheet(m, type){
  const b = bizOf(m.bizId);
  const e = b && b.entries.find(x=>x.id===m.bizEntryId);
  openSheet(`
    <h3>${ico("store")} ${type==="in" ? "Business income" : "Business expense"}</h3>
    <div class="small">${fmtDateTime(m.date)}</div>
    <div class="biz-mirror">
      <div class="k">${b ? `${b.icon?escapeHtml(b.icon)+" ":""}${escapeHtml(b.name)}` : "Business"}</div>
      <div class="v num">${type==="in"?"+":"−"}${fmtF(m.amount)}</div>
      ${e && e.label ? `<div class="small">${escapeHtml(e.label)}</div>` : ""}
    </div>
    <div class="small">This comes from My Business. Edit or delete it there, so both apps stay the same.</div>
    <div style="height:14px;"></div>
    ${b && e ? `<button class="btn" id="bmOpen">Open in My Business</button>` : ""}`);
  if(b && e) $("#bmOpen").addEventListener("click", ()=>{
    closeSheet(); $("#launcher").style.display = "none";
    $("#biz").style.display = "flex"; bizNav = "home"; bizView = "detail"; bizId = b.id; bizTab = "money"; bizMoneyF = "all";
    $("#bizScroll").scrollTop = 0; renderBiz();
    openBizEntrySheet(b, null, e.id);
  });
}
let bizView = "list", bizId = null, bizTab = "actions", bizMoneyF = "all", bizShowDone = false;
const bizOf = id => (S.businesses||[]).find(b=>b.id===id);
const bizSum = (b, type, ym) => b.entries.filter(e=>e.type===type && (!ym || e.date.slice(0,7)===ym)).reduce((a,e)=>a+e.amount,0);
const bizProfit = (b, ym) => bizSum(b,"in",ym) - bizSum(b,"out",ym);
const signed = v => (v>0?"+":v<0?"−":"") + fmt(Math.abs(v));

function bizHero(title, earned, spent, extra){
  const p = earned - spent;
  return `<div class="hero biz-hero">
    <div class="label">${title}</div>
    <div class="big num" style="color:${p<0?"#ffb4ab":"#fff"}">${signed(p)} FCFA</div>
    <div class="row">
      <div class="pill"><div class="k">Earned</div><div class="v num">${fmt(earned)}</div></div>
      <div class="pill"><div class="k">Spent</div><div class="v num">${fmt(spent)}</div></div>
    </div>${extra||""}
  </div>`;
}
function renderBiz(){
  if(!S) return;
  renderBizNav();
  if(bizNav==="stats"){ $("#bizScroll").innerHTML = bizStatsHTML(); return bindBizNavViews(); }
  if(bizNav==="history"){ $("#bizScroll").innerHTML = bizHistoryHTML(); return bindBizNavViews(); }
  const b = bizView==="detail" ? bizOf(bizId) : null;
  if(bizView==="detail" && !b) bizView = "list";
  $("#bizScroll").innerHTML = bizView==="list" ? bizListHTML() : bizDetailHTML(b);
  if(bizView==="detail") bindBizDetail(b);
}
function bizListHTML(){
  const list = (S.businesses||[]).slice().sort((a,b)=> (a.status==="closed")-(b.status==="closed") || (b.createdAt||"").localeCompare(a.createdAt||""));
  const earned = list.reduce((a,b)=>a+bizSum(b,"in"),0), spent = list.reduce((a,b)=>a+bizSum(b,"out"),0);
  const active = list.filter(b=>b.status==="active").length;
  return `<header class="top biz-top">
      <div class="biz-top-l">
        <button class="iconbtn" data-act="apps" aria-label="Apps" title="Apps">${ico("grid")}</button>
        <div><h1>My Business</h1><div class="sub">${list.length ? `${active} active business${active!==1?"es":""}` : "Launch and follow your businesses"}</div></div>
      </div>
      <button class="iconbtn evadd" data-act="newbiz" aria-label="New business" title="New business">${ico("plus")}</button>
    </header>
    <div class="biz-pad">
      ${list.length ? bizHero(`${ico("store")} Total profit (all businesses)`, earned, spent) : ""}
      ${list.length ? list.map(bizCard).join("")
        : `<div class="card"><div class="empty">No business yet.<br>Tap ＋ to add your first one, then list its actions and record the money you spend and earn.</div></div>`}
      <div style="height:24px;"></div>
    </div>`;
}
function bizCard(b){
  const p = bizProfit(b), done = b.tasks.filter(t=>t.done).length;
  const pct = b.tasks.length ? Math.round(done*100/b.tasks.length) : 0;
  return `<div class="card biz-card${b.status==="closed"?" off":""}" data-open="${b.id}">
    <div class="biz-ch">
      <div class="biz-av">${b.icon ? escapeHtml(b.icon) : ico("store")}</div>
      <div class="biz-cm"><div class="biz-name">${escapeHtml(b.name)}</div>
        <div class="small">${b.start ? `Started ${fmtDate(b.start+"T00:00:00")}` : "Start date not set"}</div></div>
      <span class="badge biz-st ${b.status}">${BIZ_STATUS[b.status]}</span>
    </div>
    <div class="biz-cf">
      <div><div class="k">Profit</div><div class="v num" style="color:${p<0?"var(--red)":p>0?"var(--green)":"var(--ink)"}">${signed(p)}</div></div>
      <div><div class="k">Actions</div><div class="v">${b.tasks.length ? `${done}/${b.tasks.length} done` : "—"}</div></div>
    </div>
    ${b.tasks.length ? `<div class="bar biz-bar"><span style="width:${pct}%"></span></div>` : ""}
  </div>`;
}
function bizDetailHTML(b){
  const pm = bizProfit(b, nowYM());
  const head = `<header class="top biz-top">
      <div class="biz-top-l">
        <button class="backbtn" data-act="back" aria-label="Back to my businesses">‹</button>
        <div style="min-width:0;"><h1 class="biz-h1">${b.icon?escapeHtml(b.icon)+" ":""}${escapeHtml(b.name)}</h1>
          <div class="sub">${b.desc ? escapeHtml(b.desc) : BIZ_STATUS[b.status]}</div></div>
      </div>
      <button class="iconbtn" data-act="editbiz" aria-label="Edit business" title="Edit business">${ico("edit")}</button>
    </header>`;
  const hero = bizHero("Profit since the start", bizSum(b,"in"), bizSum(b,"out"),
    `<div class="biz-month">This month: <b>${signed(pm)} FCFA</b></div>`);
  const tab = (k,l) => `<button data-t="${k}" class="${bizTab===k?"on":""}">${l}</button>`;
  const panel = bizTab==="actions" ? bizActionsHTML(b) : bizTab==="money" ? bizMoneyHTML(b)
    : `<div class="card"><textarea class="pl-ta biz-notes" id="bizNotes" placeholder="Ideas, suppliers, contacts, prices…">${escapeHtml(b.notes||"")}</textarea>
        <div class="small" style="margin-top:6px;">Saved automatically.</div></div>`;
  return head + `<div class="biz-pad">${hero}
    <div class="quick">
      <button class="qbtn income" data-act="in">＋ Earned</button>
      <button class="qbtn expense" data-act="out">－ Spent</button>
    </div>
    <div class="seg" id="bizSeg">${tab("actions","Actions")}${tab("money","Money")}${tab("notes","Notes")}</div>
    ${panel}<div style="height:24px;"></div></div>`;
}
function bizActionsHTML(b){
  const today = todayDate();
  const todo = b.tasks.filter(t=>!t.done).sort((x,y)=>(x.due||"9999").localeCompare(y.due||"9999") || (x.createdAt||"").localeCompare(y.createdAt||""));
  const done = b.tasks.filter(t=>t.done).sort((x,y)=>(y.doneAt||"").localeCompare(x.doneAt||""));
  const row = t => {
    const late = !t.done && t.due && t.due < today;
    return `<div class="rt-item biz-task${t.done?" done":""}" data-task="${t.id}">
      <span class="rt-box" data-act="tick" role="checkbox" aria-checked="${t.done}" tabindex="0">${t.done?"✓":""}</span>
      <span class="rt-t" data-act="edittask">${escapeHtml(t.text)}${t.due ? `<span class="biz-due${late?" late":""}">${ico("calendar")} ${t.due===today?"Today":fmtDate(t.due+"T00:00:00")}${late?" · late":""}</span>` : ""}</span>
    </div>`;
  };
  // sections (dans l'ordre d'apparition), avec leur avancement
  const groups = [];
  b.tasks.forEach(t=>{ const g = t.group||""; if(g && !groups.includes(g)) groups.push(g); });
  const loose = todo.filter(t=>!t.group);
  const sect = groups.map(g=>{
    const all = b.tasks.filter(t=>t.group===g), open = todo.filter(t=>t.group===g);
    if(!open.length) return "";
    return `<div class="biz-gh"><span>${escapeHtml(g)}</span><span class="cnt">${all.length-open.length}/${all.length} done</span></div>${open.map(row).join("")}`;
  }).join("");
  const nDone = b.tasks.length - todo.length;
  const prog = b.tasks.length ? `<div class="biz-prog"><div class="biz-prog-t"><b>${nDone}/${b.tasks.length}</b> actions done</div>
      <div class="biz-prog-bar"><i style="width:${Math.round(nDone*100/b.tasks.length)}%"></i></div></div>` : "";
  return `<div class="card">
    ${prog}
    <div class="biz-add"><input id="bizTaskIn" placeholder="New action, e.g. Find a supplier" autocomplete="off" />
      <button data-act="addtask" aria-label="Add action">${ico("plus")}</button></div>
    <button class="biz-paste" data-act="pastetasks">${ico("note")} Paste a list of actions</button>
    ${b.tasks.length ? "" : `<div class="empty">List everything you need to do for this business. Tap an action to add a due date.</div>`}
    ${loose.map(row).join("")}${sect}
    ${b.tasks.length && !todo.length ? `<div class="empty" style="padding:14px 0 6px;">All actions done!</div>` : ""}
    ${done.length ? `<button class="rt-gh${bizShowDone?"":" closed"}" data-act="showdone"><span class="car">▼</span>Done (${done.length})</button>${bizShowDone ? done.map(row).join("") : ""}` : ""}
  </div>`;
}
function bizMoneyHTML(b){
  const list = b.entries.filter(e=>bizMoneyF==="all" || e.type===bizMoneyF)
    .sort((x,y)=>y.date.localeCompare(x.date) || (y.createdAt||"").localeCompare(x.createdAt||""));
  const chip = (k,l) => `<button data-f="${k}" class="${bizMoneyF===k?"on":""}">${l}</button>`;
  return `<div class="seg evseg" id="bizMoneyF">${chip("all","All")}${chip("in","Earned")}${chip("out","Spent")}</div>
    <div class="card">${list.length ? list.map(e=>`<div class="tx${e.type==="in"?" in":""}" data-entry="${e.id}">
        <div class="av ${e.type==="in"?"av-in":"av-out"}">${ico(e.type==="in"?"in":"out")}</div>
        <div class="meta"><div class="t">${escapeHtml(e.label || (e.type==="in"?"Money earned":"Money spent"))}</div><div class="s">${fmtDate(e.date+"T00:00:00")}</div></div>
        <div class="val num">${e.type==="in"?"+":"−"}${fmt(e.amount)}</div>
      </div>`).join("")
      : `<div class="empty">${bizMoneyF==="all" ? "No money recorded yet.<br>Use ＋ Earned and － Spent above." : "Nothing here yet."}</div>`}</div>`;
}
function bindBizDetail(b){
  $$("#bizSeg button").forEach(x=>x.addEventListener("click",()=>{ bizTab = x.dataset.t; renderBiz(); }));
  $$("#bizMoneyF button").forEach(x=>x.addEventListener("click",()=>{ bizMoneyF = x.dataset.f; renderBiz(); }));
  const inp = $("#bizTaskIn");
  if(inp) inp.addEventListener("keydown", e=>{ if(e.key==="Enter") addBizTask(b); });
  const notes = $("#bizNotes");
  if(notes){ let tm; notes.addEventListener("input", ()=>{ b.notes = notes.value; clearTimeout(tm); tm = setTimeout(save, 600); }); }
}
function addBizTask(b){
  const inp = $("#bizTaskIn"), text = inp.value.trim();
  if(!text){ shake(inp); return; }
  b.tasks.push({id:uid(), text, due:"", done:false, doneAt:"", createdAt:todayISO()});
  save(); renderBiz();
  const n = $("#bizTaskIn"); if(n) n.focus();
}
// un seul écouteur pour tout l'écran (il est redessiné à chaque changement)
$("#bizScroll").addEventListener("click", e=>{
  const a = e.target.closest("[data-act],[data-open],[data-entry]"); if(!a) return;
  if(a.dataset.open){
    bizNav = "home"; bizView = "detail"; bizId = a.dataset.open; bizTab = "actions"; bizMoneyF = "all"; bizShowDone = false;
    $("#bizScroll").scrollTop = 0; return renderBiz();
  }
  const b = bizOf(bizId);
  if(a.dataset.entry) return openBizEntrySheet(b, null, a.dataset.entry);
  switch(a.dataset.act){
    case "apps":     return showLauncher();
    case "newbiz":   return openBizSheet();
    case "back":     bizView = "list"; $("#bizScroll").scrollTop = 0; return renderBiz();
    case "editbiz":  return openBizSheet(b.id);
    case "in": case "out": return openBizEntrySheet(b, a.dataset.act);
    case "addtask":  return addBizTask(b);
    case "pastetasks": return openBizPasteSheet(b);
    case "showdone": bizShowDone = !bizShowDone; return renderBiz();
    case "tick": {
      const t = b.tasks.find(x=>x.id===a.closest("[data-task]").dataset.task);
      t.done = !t.done; t.doneAt = t.done ? todayISO() : "";
      save(); renderBiz();
      if(t.done && b.tasks.every(x=>x.done)) toast("All actions done for this business!");
      return;
    }
    case "edittask": return openBizTaskSheet(b, a.closest("[data-task]").dataset.task);
  }
});

function openBizSheet(id){
  const isNew = !id, b = id ? bizOf(id) : {name:"", icon:"", desc:"", start:todayDate(), status:"active"};
  if(!b) return;
  let status = b.status;
  openSheet(`
    <h3>${isNew ? ico("store")+" New business" : "Edit business"}</h3>
    <label class="fld">Name</label>
    <div class="rt-titlerow">
      <input id="bzIcon" value="${escapeHtml(b.icon||"")}" placeholder="🏪" maxlength="4" aria-label="Emoji (optional)" />
      <input id="bzName" value="${escapeHtml(b.name)}" placeholder="e.g. Juice stand" />
    </div>
    <label class="fld">Goal / description (optional)</label>
    <input id="bzDesc" value="${escapeHtml(b.desc||"")}" placeholder="e.g. Sell fresh juice at the market" />
    <label class="fld">Start date</label>
    <input id="bzStart" type="date" value="${b.start||""}" />
    <label class="fld">Status</label>
    <div class="seg" id="bzStatus">${Object.entries(BIZ_STATUS).map(([k,l])=>`<button type="button" data-s="${k}">${l}</button>`).join("")}</div>
    <button class="btn" id="bzSave">Save</button>
    ${isNew ? "" : `<div style="text-align:center;margin-top:12px;"><button class="danger-link" id="bzDel">${ico("trash")} Delete this business</button></div>`}
  `);
  const paint = ()=>$$("#bzStatus button").forEach(x=>x.classList.toggle("on", x.dataset.s===status));
  paint();
  $$("#bzStatus button").forEach(x=>x.addEventListener("click",()=>{ status = x.dataset.s; paint(); }));
  if(isNew) setTimeout(()=>{ const n = $("#bzName"); if(n) n.focus(); },120);
  $("#bzSave").addEventListener("click",()=>{
    const name = $("#bzName").value.trim();
    if(!name){ shake($("#bzName")); return; }
    const vals = {name, icon:$("#bzIcon").value.trim(), desc:$("#bzDesc").value.trim(), start:$("#bzStart").value, status};
    if(isNew){
      const nb = {id:uid(), ...vals, notes:"", tasks:[], entries:[], createdAt:todayISO()};
      S.businesses.push(nb); bizNav = "home"; bizView = "detail"; bizId = nb.id; bizTab = "actions";
    } else { Object.assign(b, vals); b.entries.forEach(x=>syncBizMirror(b, x)); }   // le nom apparaît dans le budget
    save(); closeSheet(); toast(isNew ? "Business created" : "Business saved"); renderAll(); renderBiz();
  });
  if(!isNew) $("#bzDel").addEventListener("click",()=>{
    openSheet(`
      <h3>${ico("trash")} Delete "${escapeHtml(b.name)}"?</h3>
      <div class="small">Its actions, money records and notes will be deleted, and its money removed from My Budget. This can't be undone.</div>
      <div style="height:14px;"></div>
      <button class="btn" id="bzDelOk" style="background:var(--red);">Delete</button>
      <div style="height:8px;"></div>
      <button class="btn ghost" id="bzDelNo">Cancel</button>`);
    $("#bzDelNo").addEventListener("click", ()=>openBizSheet(id));
    $("#bzDelOk").addEventListener("click", ()=>{
      removeBizMirrors(b.entries.map(x=>x.id));
      S.businesses = S.businesses.filter(x=>x.id!==id); bizView = "list";
      save(); closeSheet(); toast("Business deleted"); renderAll(); renderBiz();
    });
  });
}
function openBizEntrySheet(b, type, entryId){
  const e = entryId ? b.entries.find(x=>x.id===entryId) : {type, amount:0, label:"", date:todayDate()};
  if(!e) return;
  const isNew = !entryId, isIn = e.type==="in";
  openSheet(`
    <h3>${ico(isIn?"in":"out")} ${isNew ? (isIn?"Money earned":"Money spent") : (isIn?"Edit money earned":"Edit money spent")}</h3>
    <div class="small">${escapeHtml(b.name)} — also counted in My Budget (available money, history, statistics).</div>
    <label class="fld">Amount (FCFA)</label>
    <input id="beAmt" inputmode="numeric" value="${e.amount?fmt(e.amount):""}" placeholder="0" />
    <label class="fld">${isIn ? "From what? (optional)" : "For what? (optional)"}</label>
    <input id="beLabel" value="${escapeHtml(e.label||"")}" placeholder="${isIn ? "e.g. Sales of the day" : "e.g. Stock, transport, rent"}" />
    <label class="fld">Date</label>
    <input id="beDate" type="date" value="${e.date}" />
    <div style="height:14px;"></div>
    <button class="btn" id="beSave">Save</button>
    ${isNew ? "" : `<div style="text-align:center;margin-top:12px;"><button class="danger-link" id="beDel">${ico("trash")} Delete this entry</button></div>`}
  `);
  $("#beAmt").addEventListener("input", ev=>{ const d = ev.target.value.replace(/\D/g,""); ev.target.value = d ? fmt(d) : ""; });
  if(isNew) setTimeout(()=>{ const a = $("#beAmt"); if(a) a.focus(); },120);
  $("#beSave").addEventListener("click",()=>{
    const amount = Number($("#beAmt").value.replace(/\D/g,"")) || 0;
    if(!(amount>0)){ shake($("#beAmt")); return; }
    const vals = {amount, label:$("#beLabel").value.trim(), date:$("#beDate").value || todayDate()};
    let ent = e;
    if(isNew){ ent = {id:uid(), type:e.type, ...vals, createdAt:todayISO()}; b.entries.push(ent); }
    else Object.assign(e, vals);
    syncBizMirror(b, ent);   // compté aussi dans My Budget
    save(); closeSheet(); toast(isNew ? (isIn ? "Money earned added" : "Money spent added") : "Entry saved"); renderAll(); renderBiz();
  });
  if(!isNew) $("#beDel").addEventListener("click",()=>{
    b.entries = b.entries.filter(x=>x.id!==entryId);
    removeBizMirrors([entryId]);
    save(); closeSheet(); toast("Entry deleted"); renderAll(); renderBiz();
  });
}
function openBizTaskSheet(b, taskId){
  const t = b.tasks.find(x=>x.id===taskId); if(!t) return;
  openSheet(`
    <h3>${ico("edit")} Edit action</h3>
    <label class="fld">Action</label>
    <input id="btText" value="${escapeHtml(t.text)}" />
    <label class="fld">Section (optional)</label>
    <input id="btGroup" value="${escapeHtml(t.group||"")}" list="btGroups" placeholder="e.g. Market study" autocomplete="off" />
    <datalist id="btGroups">${[...new Set(b.tasks.map(x=>x.group).filter(Boolean))].map(g=>`<option value="${escapeHtml(g)}">`).join("")}</datalist>
    <label class="fld">Due date (optional)</label>
    <input id="btDue" type="date" value="${t.due||""}" />
    <div style="height:14px;"></div>
    <button class="btn" id="btSave">Save</button>
    <div style="text-align:center;margin-top:12px;"><button class="danger-link" id="btDel">${ico("trash")} Delete this action</button></div>
  `);
  $("#btSave").addEventListener("click",()=>{
    const text = $("#btText").value.trim();
    if(!text){ shake($("#btText")); return; }
    t.text = text; t.due = $("#btDue").value; t.group = $("#btGroup").value.trim();
    save(); closeSheet(); toast("Action saved"); renderBiz();
  });
  $("#btDel").addEventListener("click",()=>{
    b.tasks = b.tasks.filter(x=>x.id!==taskId);
    save(); closeSheet(); toast("Action deleted"); renderBiz();
  });
}

/* ----- Coller une liste d'actions (sections + cases à cocher) ----- */
function parseActionList(txt){
  const lines = String(txt||"").replace(/\r/g,"").split("\n").map(l=>l.replace(/\t/g," ").trim()).filter(Boolean);
  const BOX = /^(?:[-*•–]\s*)?\[\s*([xX✓✔]?)\s*\]\s*(.+)$/;   // [ ] action / [x] action
  const BUL = /^[-*•–▪◦]\s+(.+)$/;                               // - action
  const NUM = /^\d{1,3}\s*[.)]\s*(.+)$/;                          // 1. Section
  const PROG = /^\d+\s*\/\s*\d+(\s|$)/;                           // 0/5 terminées, 0/53 actions
  const marked = lines.some(l=>BOX.test(l) || BUL.test(l));
  const out = []; let group = "";
  for(const l of lines){
    if(PROG.test(l)) continue;
    let m;
    if((m = l.match(BOX))){ out.push({text:m[2].trim(), done:!!m[1], group}); continue; }
    if(marked && (m = l.match(BUL))){ out.push({text:m[1].trim(), done:false, group}); continue; }
    if(!marked){ const t = (l.match(NUM)||l.match(BUL)||[null,l])[1].trim(); if(t) out.push({text:t, done:false, group:""}); continue; }
    // ligne sans case dans une liste avec cases : c'est un titre de section
    group = (l.match(NUM) ? l.match(NUM)[1] : l).replace(/:\s*$/,"").trim().slice(0,60);
  }
  return out.filter(t=>t.text).map(t=>({...t, text:t.text.slice(0,200)}));
}
function openBizPasteSheet(b){
  openSheet(`
    <h3>${ico("note")} Paste a list</h3>
    <div class="small" style="margin-bottom:8px;">Paste your plan. Lines with <b>[ ]</b> (or - ) become actions, the other lines (e.g. « 1. Market study ») become sections. <b>[x]</b> = already done.</div>
    <textarea id="bpTxt" class="pl-ta biz-paste-ta" placeholder="1. Market study&#10;[ ] Visit 5 competitors&#10;[ ] Note their prices&#10;&#10;2. Suppliers&#10;[ ] Find 3 suppliers"></textarea>
    <div id="bpPrev" class="biz-paste-prev"></div>
    <button class="btn" id="bpGo" disabled>Add the actions</button>
  `);
  const ta = $("#bpTxt");
  const have = new Set(b.tasks.map(t=>(t.group||"")+"\u0000"+t.text.toLowerCase()));
  const calc = () => {
    const items = parseActionList(ta.value);
    const fresh = items.filter(t=>!have.has(t.group+"\u0000"+t.text.toLowerCase()));
    const gs = [...new Set(fresh.map(t=>t.group).filter(Boolean))];
    const skip = items.length - fresh.length;
    $("#bpPrev").innerHTML = items.length && !fresh.length ? `All these actions are already in the list.`
      : items.length
      ? `<b>${fresh.length}</b> action${fresh.length>1?"s":""}${gs.length?` in <b>${gs.length}</b> section${gs.length>1?"s":""}`:""}${skip?` · ${skip} already in the list (skipped)`:""}
         ${gs.length ? `<div class="biz-paste-gs">${gs.map(g=>`<span>${escapeHtml(g)} · ${fresh.filter(t=>t.group===g).length}</span>`).join("")}</div>` : ""}`
      : `<span class="muted">Nothing recognised yet.</span>`;
    $("#bpGo").disabled = !fresh.length;
    $("#bpGo").textContent = fresh.length ? `Add ${fresh.length} action${fresh.length>1?"s":""}` : "Add the actions";
    return fresh;
  };
  ta.addEventListener("input", calc); calc();
  setTimeout(()=>ta.focus(), 50);
  $("#bpGo").addEventListener("click", ()=>{
    const fresh = calc(); if(!fresh.length) return;
    const d = todayISO();
    fresh.forEach(t=>b.tasks.push({id:uid(), text:t.text, group:t.group, due:"", done:t.done, doneAt:t.done?d:"", createdAt:d}));
    save(); closeSheet(); toast(`${fresh.length} action${fresh.length>1?"s":""} added`); renderBiz();
  });
}

/* ----- My Business : menu du bas (Business / Stats / History / ＋) ----- */
let bizNav = "home", bizStatP = "6", bizStatB = "all", bizHistB = "all", bizHistT = "all";
const NAV_ICO = {
  home:    '<path d="M3 9l1.5-5h15L21 9"/><path d="M3 9h18v1.5a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z"/><path d="M5 12.5V21h14v-8.5"/><path d="M10 21v-5h4v5"/>',
  stats:   '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 7.5V12l3 2"/>',
};
const navSvg = k => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${NAV_ICO[k]}</svg>`;
function renderBizNav(){
  const b = (k,l) => `<button data-bnav="${k}" class="${bizNav===k?"on":""}"><span class="ti">${navSvg(k)}</span><span>${l}</span></button>`;
  $("#bizNav").innerHTML = `<div class="tabpill">${b("home","Business")}${b("stats","Stats")}${b("history","History")}</div>
    <button class="add" data-bnav="add" aria-label="Add money"><span class="plus">${ico("plus").replace('class="ic"','class="ic" style="width:26px;height:26px"')}</span></button>`;
}
$("#bizNav").addEventListener("click", e=>{
  const x = e.target.closest("[data-bnav]"); if(!x) return;
  const k = x.dataset.bnav;
  if(k==="add") return openBizQuickAdd();
  if(k==="home" && bizNav==="home") bizView = "list";     // 2e appui : retour à la liste
  bizNav = k; $("#bizScroll").scrollTop = 0; renderBiz();
});
// ＋ du menu : ajouter de l'argent gagné / dépensé à un business au choix
function openBizQuickAdd(){
  const list = (S.businesses||[]).filter(b=>b.status!=="closed");
  if(!list.length){ toast("Create a business first"); bizNav = "home"; bizView = "list"; renderBiz(); return openBizSheet(); }
  const cur = bizView==="detail" && bizOf(bizId) && bizOf(bizId).status!=="closed" ? bizId : list[0].id;
  openSheet(`
    <h3>${ico("plus")} Add money</h3>
    <label class="fld">Business</label>
    <select id="bqBiz">${list.map(b=>`<option value="${b.id}"${b.id===cur?" selected":""}>${b.icon?escapeHtml(b.icon)+" ":""}${escapeHtml(b.name)}</option>`).join("")}</select>
    <div style="height:14px;"></div>
    <div class="quick" style="margin:0;">
      <button class="qbtn income" id="bqIn">＋ Earned</button>
      <button class="qbtn expense" id="bqOut">－ Spent</button>
    </div>`);
  const go = type => openBizEntrySheet(bizOf($("#bqBiz").value), type);
  $("#bqIn").addEventListener("click", ()=>go("in"));
  $("#bqOut").addEventListener("click", ()=>go("out"));
}

// mois couverts par une période : "month" | "6" | "12" | "all" (depuis la 1re écriture)
function bizMonths(p, bizList){
  if(p==="month") return [nowYM()];
  if(p!=="all") return lastMonths(Number(p));
  const firsts = bizList.flatMap(b=>b.entries.map(e=>e.date.slice(0,7))).sort();
  const cur = nowYM(); if(!firsts.length || firsts[0] > cur) return [cur];
  const out = []; let [y,m] = firsts[0].split("-").map(Number);
  while(out.length < 600){ const k = y+"-"+String(m).padStart(2,"0"); out.push(k); if(k===cur) break; if(++m>12){ m=1; y++; } }
  return out;
}
const bizHead = (title, sub) => `<header class="top biz-top">
    <div class="biz-top-l">
      <button class="iconbtn" data-act="apps" aria-label="Apps" title="Apps">${ico("grid")}</button>
      <div><h1>${title}</h1><div class="sub">${sub}</div></div>
    </div>
  </header>`;
const bizChips = (id, cur, items) => `<div class="seg evseg biz-chips" id="${id}">${items.map(([k,l])=>`<button data-v="${k}" class="${cur===k?"on":""}">${l}</button>`).join("")}</div>`;
const bizNameChip = b => [b.id, (b.icon?escapeHtml(b.icon)+" ":"")+escapeHtml(b.name)];

function bizStatsHTML(){
  const all = S.businesses||[];
  if(!all.length) return bizHead("Statistics","How your businesses are doing") +
    `<div class="biz-pad"><div class="card"><div class="empty">No business yet.<br>Create one in the Business tab to see its statistics.</div></div></div>`;
  if(bizStatB!=="all" && !bizOf(bizStatB)) bizStatB = "all";
  const list = bizStatB==="all" ? all : [bizOf(bizStatB)];
  const months = bizMonths(bizStatP, list), set = new Set(months);
  const ents = list.flatMap(b=>b.entries.filter(e=>set.has(e.date.slice(0,7))).map(e=>({...e, biz:b})));
  const earned = ents.filter(e=>e.type==="in").reduce((a,e)=>a+e.amount,0);
  const spent  = ents.filter(e=>e.type==="out").reduce((a,e)=>a+e.amount,0);
  const profit = earned - spent;
  const margin = earned ? Math.round(profit*100/earned) : null;
  const tasks = list.flatMap(b=>b.tasks), tDone = tasks.filter(t=>t.done).length;
  const late = tasks.filter(t=>!t.done && t.due && t.due < todayDate()).length;
  const kpi = (k,v,h,c) => `<div class="kpi"><div class="k">${k}</div><div class="v"${c?` style="color:${c}"`:""}>${v}</div>${h?`<div class="h">${h}</div>`:""}</div>`;
  const pLbl = {month:"this month", "6":"last 6 months", "12":"last 12 months", all:"since the start"}[bizStatP];

  // barres mensuelles gagné / dépensé
  const per = months.map(m=>({m, i:ents.filter(e=>e.type==="in" && e.date.slice(0,7)===m).reduce((a,e)=>a+e.amount,0),
                                  o:ents.filter(e=>e.type==="out" && e.date.slice(0,7)===m).reduce((a,e)=>a+e.amount,0)}));
  const max = Math.max(1, ...per.map(x=>Math.max(x.i,x.o)));
  const step = Math.max(1, Math.ceil(per.length/6));
  const bars = `<div class="bz-bars">${per.map((x,n)=>`<div class="bz-col" title="${monthName(x.m)} — earned ${fmt(x.i)}, spent ${fmt(x.o)}">
      <div class="bz-pair"><span class="bz-b in" style="height:${Math.round(x.i*100/max)}%"></span><span class="bz-b out" style="height:${Math.round(x.o*100/max)}%"></span></div>
      <div class="bz-m">${n%step===0||n===per.length-1 ? MONTHS[Number(x.m.slice(5))-1].slice(0,3) : ""}</div></div>`).join("")}</div>
    <div class="chartlegend"><span class="cl"><i style="background:var(--green)"></i>Earned</span><span class="cl"><i style="background:var(--red)"></i>Spent</span></div>`;

  // classement des business (sur la période)
  const rank = all.map(b=>{ const e = b.entries.filter(x=>set.has(x.date.slice(0,7)));
    const i = e.filter(x=>x.type==="in").reduce((a,x)=>a+x.amount,0), o = e.filter(x=>x.type==="out").reduce((a,x)=>a+x.amount,0);
    return {b, i, o, p:i-o}; }).filter(r=>r.i||r.o).sort((x,y)=>y.p-x.p);
  const rmax = Math.max(1, ...rank.map(r=>Math.abs(r.p)));

  // où part l'argent : dépenses regroupées par libellé
  const byLbl = {};
  ents.filter(e=>e.type==="out").forEach(e=>{ const k = (e.label||"Other").trim(); const key = k.toLowerCase();
    byLbl[key] = byLbl[key] || {l:k, v:0}; byLbl[key].v += e.amount; });
  const tops = Object.values(byLbl).sort((a,b)=>b.v-a.v).slice(0,5);

  return bizHead("Statistics", `Your businesses, ${pLbl}`) + `<div class="biz-pad">
    ${bizChips("bzStatP", bizStatP, [["month","This month"],["6","6 months"],["12","12 months"],["all","All"]])}
    ${all.length>1 ? bizChips("bzStatB", bizStatB, [["all","All businesses"], ...all.map(bizNameChip)]) : ""}
    ${bizHero(`${ico("chart")} Profit — ${pLbl}`, earned, spent)}
    <div class="card"><div class="section-title">Key figures</div><div class="kpis">
      ${kpi("Profit", signed(profit), pLbl, profit<0?"var(--red)":profit>0?"var(--green)":"")}
      ${kpi("Margin", margin===null ? "—" : margin+" %", "of the money earned")}
      ${kpi("Average profit / month", signed(Math.round(profit/months.length)), `over ${months.length} month${months.length>1?"s":""}`)}
      ${kpi("Actions", tasks.length ? `${tDone}/${tasks.length}` : "—", late ? `${late} late` : "done")}
    </div></div>
    ${months.length>1 ? `<div class="card"><div class="section-title">Earned vs spent, month by month</div>${bars}</div>` : ""}
    ${bizStatB==="all" && rank.length ? `<div class="card"><div class="section-title">Profit by business</div>
      ${rank.map(r=>`<div class="catstat"><div class="ch"><span class="cn">${r.b.icon?escapeHtml(r.b.icon)+" ":""}${escapeHtml(r.b.name)}</span>
        <span class="cv" style="color:${r.p<0?"var(--red)":"var(--green)"}">${signed(r.p)}</span></div>
        <div class="bar"><span style="width:${Math.round(Math.abs(r.p)*100/rmax)}%;background:${r.p<0?"var(--red)":"var(--green)"}"></span></div>
        <div class="small" style="margin-top:4px;">Earned ${fmt(r.i)} · Spent ${fmt(r.o)}</div></div>`).join("")}</div>` : ""}
    <div class="card"><div class="section-title">Where the money goes</div>
      ${tops.length ? tops.map(t=>`<div class="catstat"><div class="ch"><span class="cn">${escapeHtml(t.l)}</span><span class="cv">${fmt(t.v)} · ${Math.round(t.v*100/spent)}%</span></div>
        <div class="bar"><span style="width:${Math.round(t.v*100/tops[0].v)}%"></span></div></div>`).join("")
        : `<div class="empty">No money spent ${pLbl}.</div>`}</div>
    <div style="height:18px;"></div></div>`;
}

function bizHistoryHTML(){
  const all = S.businesses||[];
  if(bizHistB!=="all" && !bizOf(bizHistB)) bizHistB = "all";
  const src = bizHistB==="all" ? all : [bizOf(bizHistB)];
  const ents = src.flatMap(b=>b.entries.map(e=>({...e, biz:b})))
    .filter(e=>bizHistT==="all" || e.type===bizHistT)
    .sort((x,y)=>y.date.localeCompare(x.date) || (y.createdAt||"").localeCompare(x.createdAt||""));
  const groups = [];
  ents.forEach(e=>{ const m = e.date.slice(0,7); let g = groups[groups.length-1];
    if(!g || g.m!==m){ g = {m, list:[]}; groups.push(g); } g.list.push(e); });
  const body = groups.length ? groups.map(g=>{
    const i = g.list.filter(e=>e.type==="in").reduce((a,e)=>a+e.amount,0), o = g.list.filter(e=>e.type==="out").reduce((a,e)=>a+e.amount,0);
    return `<div class="card">
      <div class="dayhead"><span class="dayname">${monthName(g.m)}</span>
        <span class="daytot" style="color:${i-o<0?"var(--red)":i-o>0?"var(--green)":"var(--ink)"}">${bizHistT==="all" ? signed(i-o) : fmt(i+o)}</span></div>
      ${g.list.map(e=>`<div class="tx${e.type==="in"?" in":""}" data-hentry="${e.id}" data-hbiz="${e.biz.id}">
        <div class="av ${e.type==="in"?"av-in":"av-out"}">${ico(e.type==="in"?"in":"out")}</div>
        <div class="meta"><div class="t">${escapeHtml(e.label || (e.type==="in"?"Money earned":"Money spent"))}</div>
          <div class="s">${fmtDate(e.date+"T00:00:00")} · ${e.biz.icon?escapeHtml(e.biz.icon)+" ":""}${escapeHtml(e.biz.name)}</div></div>
        <div class="val num">${e.type==="in"?"+":"−"}${fmt(e.amount)}</div>
      </div>`).join("")}
    </div>`;
  }).join("") : `<div class="card"><div class="empty">${all.length ? "Nothing recorded here yet." : "No business yet.<br>Create one in the Business tab."}</div></div>`;
  return bizHead("History", `${ents.length} entr${ents.length===1?"y":"ies"}`) + `<div class="biz-pad">
    ${all.length>1 ? bizChips("bzHistB", bizHistB, [["all","All businesses"], ...all.map(bizNameChip)]) : ""}
    ${bizChips("bzHistT", bizHistT, [["all","All"],["in","Earned"],["out","Spent"]])}
    ${body}<div style="height:18px;"></div></div>`;
}
function bindBizNavViews(){
  const chips = (id, set) => $$("#"+id+" button").forEach(x=>x.addEventListener("click",()=>{ set(x.dataset.v); renderBiz(); }));
  chips("bzStatP", v=>bizStatP=v); chips("bzStatB", v=>bizStatB=v);
  chips("bzHistB", v=>bizHistB=v); chips("bzHistT", v=>bizHistT=v);
  $$("#bizScroll [data-hentry]").forEach(r=>r.addEventListener("click",()=>openBizEntrySheet(bizOf(r.dataset.hbiz), null, r.dataset.hentry)));
}

/* ============================================================
   VISION BOARD (3e application)
   S.vision = {statement, seeded, items:[{id, src, w, h, caption, cat, createdAt}],
               goals:[{id, year, text, area, why, done, doneAt, createdAt}]}   ← objectifs de l'année
   - images de départ : fichiers statiques core/vision/vNN.jpg (copiés depuis le dossier « vision »)
   - images ajoutées : réduites dans le téléphone puis envoyées à /api/vision?id=… (stockées à part,
     pour ne pas alourdir la synchronisation du budget) ; l'élément garde seulement leur adresse.
============================================================ */
let visCat = "all", visList = [], visIdx = 0, visTimer = null, visNav = "board";
// en décembre on prépare déjà l'année suivante
const ygDefaultYear = () => { const d = new Date(); return d.getFullYear() + (d.getMonth()===11 ? 1 : 0); };
let visYear = ygDefaultYear();
function openVision(){
  $("#launcher").style.display = "none"; $("#biz").style.display = "none";
  $("#vis").style.display = "flex"; $("#visScroll").scrollTop = 0; renderVision();
}
function renderVisNav(){
  const ic = { board:'<rect x="3" y="3" width="7.5" height="9" rx="2"/><rect x="13.5" y="3" width="7.5" height="5.5" rx="2"/><rect x="3" y="15" width="7.5" height="6" rx="2"/><rect x="13.5" y="11.5" width="7.5" height="9.5" rx="2"/>',
               goals:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2"/>' };
  const svg = k => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ic[k]}</svg>`;
  const b = (k,l) => `<button data-vnav="${k}" class="${visNav===k?"on":""}"><span class="ti">${svg(k)}</span><span>${l}</span></button>`;
  $("#visNav").innerHTML = `<div class="tabpill">${b("board","Board")}${b("goals","Goals "+visYear)}</div>
    <button class="add" data-vnav="add" aria-label="${visNav==="goals"?"Add a goal":"Add images"}"><span class="plus">${ico("plus").replace('class="ic"','class="ic" style="width:26px;height:26px"')}</span></button>`;
}
$("#visNav").addEventListener("click", e=>{
  const x = e.target.closest("[data-vnav]"); if(!x) return;
  const k = x.dataset.vnav;
  if(k==="add") return visNav==="goals" ? openYearGoalSheet() : $("#visFile").click();
  visNav = k; $("#visScroll").scrollTop = 0; renderVision();
});
function renderVision(){
  if(!S) return;
  renderVisNav();
  if(visNav==="goals") return renderYearGoals();
  const v = S.vision, cats = [...new Set(v.items.map(i=>i.cat).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  if(visCat!=="all" && !cats.includes(visCat)) visCat = "all";
  const list = v.items.filter(i=>visCat==="all" || i.cat===visCat);
  $("#visScroll").innerHTML = `<header class="top biz-top">
      <div class="biz-top-l">
        <button class="iconbtn" data-act="apps" aria-label="Apps" title="Apps">${ico("grid")}</button>
        <div><h1>Vision Board</h1><div class="sub">${v.items.length} image${v.items.length!==1?"s":""} — keep your eyes on it</div></div>
      </div>
      <div style="display:flex;gap:8px;">
        ${list.length ? `<button class="iconbtn" data-act="play" aria-label="Slideshow" title="Slideshow">${ico("play")}</button>` : ""}
      </div>
    </header>
    <div class="biz-pad">
      <div class="vis-statement${v.statement?"":" empty"}" data-act="statement">${v.statement ? `“${escapeHtml(v.statement)}”` : "Tap to write your vision in one sentence…"}</div>
      ${(()=>{ const gs = v.goals.filter(g=>g.year===visYear), d = gs.filter(g=>g.done).length;
        return `<button class="yg-teaser" data-act="goals">${ico("target")}<span><b>My goals for ${visYear}</b><small>${gs.length ? `${d}/${gs.length} reached` : "Not set yet — define them"}</small></span><span class="yg-go">›</span></button>`; })()}
      ${cats.length ? bizChips("visCats", visCat, [["all","All"], ...cats.map(c=>[c, escapeHtml(c)])]) : ""}
      ${list.length ? `<div class="vis-grid">${list.map(i=>`<figure class="vis-item" data-vid="${i.id}">
          <img src="${escapeHtml(i.src)}" alt="${escapeHtml(i.caption||"Vision")}" loading="lazy"${i.w?` width="${i.w}" height="${i.h}"`:""} />
          ${i.caption ? `<figcaption>${escapeHtml(i.caption)}</figcaption>` : ""}</figure>`).join("")}</div>`
        : `<div class="card"><div class="empty">Your board is empty.<br>Tap ＋ to add pictures of the life you want.</div></div>`}
      <div style="height:24px;"></div>
    </div>`;
  $$("#visCats button").forEach(x=>x.addEventListener("click",()=>{ visCat = x.dataset.v; renderVision(); }));
}
$("#visScroll").addEventListener("click", e=>{
  const fig = e.target.closest("[data-vid]");
  if(fig) return openViewer(fig.dataset.vid, false);
  const a = e.target.closest("[data-act]"); if(!a) return;
  if(a.dataset.act==="apps") return showLauncher();
  if(a.dataset.act==="add") return $("#visFile").click();
  if(a.dataset.act==="play"){ const first = currentVisList()[0]; if(first) openViewer(first.id, true); return; }
  if(a.dataset.act==="statement") return openVisionStatement();
  if(a.dataset.act==="goals"){ visNav = "goals"; $("#visScroll").scrollTop = 0; return renderVision(); }
  const gid = a.closest("[data-gid]") ? a.closest("[data-gid]").dataset.gid : null;
  switch(a.dataset.act){
    case "ygprev": visYear--; return renderVision();
    case "ygnext": visYear++; return renderVision();
    case "ygadd":  return openYearGoalSheet(null, a.dataset.area||"");
    case "ygedit": return openYearGoalSheet(gid);
    case "ygtick": {
      const g = S.vision.goals.find(x=>x.id===gid); if(!g) return;
      g.done = !g.done; g.doneAt = g.done ? todayISO() : "";
      save(); renderVision();
      if(g.done) toast(S.vision.goals.filter(x=>x.year===g.year).every(x=>x.done) ? `All your ${g.year} goals are reached!` : "Goal reached — well done!");
      return;
    }
    case "ygcopy": {
      const prev = S.vision.goals.filter(g=>g.year===visYear-1 && !g.done);
      const have = new Set(S.vision.goals.filter(g=>g.year===visYear).map(g=>g.text.toLowerCase()));
      const add = prev.filter(g=>!have.has(g.text.toLowerCase()));
      add.forEach(g=>S.vision.goals.push({id:uid(), year:visYear, text:g.text, area:g.area||"", why:g.why||"", done:false, doneAt:"", createdAt:todayISO()}));
      save(); renderVision(); toast(`${add.length} goal${add.length>1?"s":""} carried over`);
      return;
    }
  }
});

/* ----- Objectifs de l'année ----- */
const YG_AREAS = ["Health","Money","Business","Career","Family & love","Personal growth","Travel","Home"];
function renderYearGoals(){
  const all = S.vision.goals, gs = all.filter(g=>g.year===visYear);
  const done = gs.filter(g=>g.done).length, now = new Date(), y = now.getFullYear();
  const dayMs = 864e5, endY = new Date(visYear+1,0,1), startY = new Date(visYear,0,1);
  const timeTxt = visYear===y ? `${Math.ceil((endY-now)/dayMs)} days left in ${visYear}`
    : visYear>y ? `Starts in ${Math.ceil((startY-now)/dayMs)} day${Math.ceil((startY-now)/dayMs)>1?"s":""}` : `${visYear} is over`;
  // regroupés par domaine, dans l'ordre d'apparition
  const areas = []; gs.forEach(g=>{ const a = g.area||""; if(!areas.includes(a)) areas.push(a); });
  areas.sort((a,b)=> (a==="") - (b===""));
  const row = g => `<div class="rt-item biz-task yg-item${g.done?" done":""}" data-gid="${g.id}">
      <span class="rt-box" data-act="ygtick" role="checkbox" aria-checked="${g.done}" tabindex="0">${g.done?"✓":""}</span>
      <span class="rt-t" data-act="ygedit">${escapeHtml(g.text)}${g.why ? `<span class="yg-why">${escapeHtml(g.why)}</span>` : ""}</span>
    </div>`;
  const sect = areas.map(a=>{
    const list = gs.filter(g=>(g.area||"")===a).sort((p,q)=>(p.done-q.done));
    return `<div class="card yg-card"><div class="biz-gh" style="border:0;margin:0;padding-top:0;"><span>${escapeHtml(a||"Other")}</span>
        <span class="cnt">${list.filter(g=>g.done).length}/${list.length}</span></div>
      ${list.map(row).join("")}
      <button class="biz-paste" data-act="ygadd" data-area="${escapeHtml(a)}">${ico("plus")} Add a goal</button></div>`;
  }).join("");
  const prevOpen = all.filter(g=>g.year===visYear-1 && !g.done).length;
  $("#visScroll").innerHTML = `<header class="top biz-top">
      <div class="biz-top-l">
        <button class="iconbtn" data-act="apps" aria-label="Apps" title="Apps">${ico("grid")}</button>
        <div><h1>Goals ${visYear}</h1><div class="sub">What I want to achieve this year</div></div>
      </div>
      <div class="yg-year"><button data-act="ygprev" aria-label="Previous year">‹</button><button data-act="ygnext" aria-label="Next year">›</button></div>
    </header>
    <div class="biz-pad">
      <div class="hero yg-hero">
        <div class="yg-hero-t">${gs.length ? `<b>${done}</b> / ${gs.length} goals reached` : `No goals for ${visYear} yet`}</div>
        <div class="yg-bar"><i style="width:${gs.length ? Math.round(done*100/gs.length) : 0}%"></i></div>
        <div class="yg-hero-s">${timeTxt}</div>
      </div>
      ${gs.length ? sect : `<div class="card"><div class="empty">Write down what you want to achieve in ${visYear}: health, money, business, family…<br>Tap ＋ to add your first goal.</div>
        <button class="btn" data-act="ygadd" style="margin-top:6px;">Set my ${visYear} goals</button></div>`}
      ${prevOpen ? `<button class="biz-paste yg-copy" data-act="ygcopy">${ico("undo")} Carry over ${prevOpen} unreached goal${prevOpen>1?"s":""} from ${visYear-1}</button>` : ""}
      <div style="height:24px;"></div>
    </div>`;
}
function openYearGoalSheet(id, area){
  const g = id ? S.vision.goals.find(x=>x.id===id) : null;
  if(id && !g) return;
  const used = [...new Set(S.vision.goals.map(x=>x.area).filter(Boolean))];
  const areas = [...new Set([...used, ...YG_AREAS])];
  const y = new Date().getFullYear(), years = [...new Set([y-1, y, y+1, y+2, visYear, g ? g.year : visYear])].sort();
  openSheet(`
    <h3>${ico("target")} ${g ? "Edit goal" : "New goal"}</h3>
    <label class="fld">My goal</label>
    <input id="ygText" value="${escapeHtml(g ? g.text : "")}" placeholder="e.g. Save 1 000 000 FCFA" maxlength="160" />
    <label class="fld">Area</label>
    <input id="ygArea" value="${escapeHtml(g ? (g.area||"") : (area||""))}" placeholder="e.g. Money" list="ygAreas" autocomplete="off" maxlength="40" />
    <datalist id="ygAreas">${areas.map(a=>`<option value="${escapeHtml(a)}">`).join("")}</datalist>
    <div class="vi-cats">${areas.map(a=>`<button type="button" data-c="${escapeHtml(a)}">${escapeHtml(a)}</button>`).join("")}</div>
    <label class="fld">Why it matters (optional)</label>
    <textarea id="ygWhy" class="pl-ta" style="min-height:70px;" placeholder="e.g. To buy my own land">${escapeHtml(g ? (g.why||"") : "")}</textarea>
    <label class="fld">Year</label>
    <select id="ygYear">${years.map(v=>`<option value="${v}"${v===(g?g.year:visYear)?" selected":""}>${v}</option>`).join("")}</select>
    <div style="height:14px;"></div>
    <button class="btn" id="ygSave">${g ? "Save" : "Add this goal"}</button>
    ${g ? `<div style="text-align:center;margin-top:12px;"><button class="danger-link" id="ygDel">${ico("trash")} Delete this goal</button></div>` : ""}`);
  $$(".vi-cats button").forEach(b=>b.addEventListener("click",()=>{ $("#ygArea").value = b.dataset.c; }));
  setTimeout(()=>{ if(!g) $("#ygText").focus(); }, 50);
  $("#ygSave").addEventListener("click", ()=>{
    const text = $("#ygText").value.trim();
    if(!text){ shake($("#ygText")); return; }
    const data = {text, area:$("#ygArea").value.trim(), why:$("#ygWhy").value.trim(), year:+$("#ygYear").value};
    if(g) Object.assign(g, data);
    else S.vision.goals.push({id:uid(), ...data, done:false, doneAt:"", createdAt:todayISO()});
    visYear = data.year; visNav = "goals";
    save(); closeSheet(); toast(g ? "Goal saved" : "Goal added"); renderVision();
  });
  if(g) $("#ygDel").addEventListener("click", ()=>{
    S.vision.goals = S.vision.goals.filter(x=>x.id!==id);
    save(); closeSheet(); toast("Goal deleted"); renderVision();
  });
}
const currentVisList = () => S.vision.items.filter(i=>visCat==="all" || i.cat===visCat);

/* ----- visionneuse plein écran (flèches, glisser, diaporama) ----- */
function openViewer(id, play){
  visList = currentVisList(); visIdx = Math.max(0, visList.findIndex(i=>i.id===id));
  $("#visViewer").style.display = "flex";
  if(play) startVisPlay(); else paintViewer();
}
function closeViewer(){ stopVisPlay(); $("#visViewer").style.display = "none"; }
function paintViewer(){
  const i = visList[visIdx]; if(!i) return closeViewer();
  $("#visViewer").innerHTML = `
    <div class="vv-top"><span>${visIdx+1} / ${visList.length}</span>
      <div><button data-vv="play" aria-label="${visTimer?"Pause":"Slideshow"}">${ico(visTimer?"pause":"play")}</button>
        <button data-vv="edit" aria-label="Edit">${ico("edit")}</button>
        <button data-vv="close" aria-label="Close">×</button></div></div>
    <div class="vv-stage" id="vvStage">
      ${visList.length>1 ? `<button class="vv-nav prev" data-vv="prev" aria-label="Previous">‹</button>` : ""}
      <img src="${escapeHtml(i.src)}" alt="${escapeHtml(i.caption||"Vision")}" />
      ${visList.length>1 ? `<button class="vv-nav next" data-vv="next" aria-label="Next">›</button>` : ""}
    </div>
    <div class="vv-cap">${escapeHtml(i.caption||"")}${i.cat ? `<span class="vv-cat">${escapeHtml(i.cat)}</span>` : ""}</div>`;
}
const visStep = d => { if(!visList.length) return; visIdx = (visIdx + d + visList.length) % visList.length; paintViewer(); };
function startVisPlay(){ stopVisPlay(); visTimer = setInterval(()=>visStep(1), 4000); paintViewer(); }
function stopVisPlay(){ if(visTimer){ clearInterval(visTimer); visTimer = null; } }
$("#visViewer").addEventListener("click", e=>{
  const b = e.target.closest("[data-vv]"); if(!b) return;
  const k = b.dataset.vv;
  if(k==="close") return closeViewer();
  if(k==="prev"){ stopVisPlay(); return visStep(-1); }
  if(k==="next"){ stopVisPlay(); return visStep(1); }
  if(k==="play"){ visTimer ? (stopVisPlay(), paintViewer()) : startVisPlay(); return; }
  if(k==="edit"){ stopVisPlay(); paintViewer(); return openVisionItemSheet(visList[visIdx].id); }
});
let vvX = null;
$("#visViewer").addEventListener("touchstart", e=>{ vvX = e.touches[0].clientX; }, {passive:true});
$("#visViewer").addEventListener("touchend", e=>{
  if(vvX===null) return; const dx = e.changedTouches[0].clientX - vvX; vvX = null;
  if(Math.abs(dx) > 45){ stopVisPlay(); visStep(dx<0 ? 1 : -1); }
});
document.addEventListener("keydown", e=>{
  if($("#visViewer").style.display!=="flex" || $("#sheet").style.display==="block") return;
  if(e.key==="ArrowRight"){ stopVisPlay(); visStep(1); }
  else if(e.key==="ArrowLeft"){ stopVisPlay(); visStep(-1); }
  else if(e.key==="Escape") closeViewer();
});

/* ----- fiches : phrase de vision, légende / catégorie / suppression d'une image ----- */
function openVisionStatement(){
  openSheet(`
    <h3>${ico("image")} My vision</h3>
    <div class="small">One sentence that sums up the life you're building. It stays at the top of your board.</div>
    <label class="fld">My vision</label>
    <textarea id="vsText" class="pl-ta" style="min-height:110px;" placeholder="e.g. Free, healthy, surrounded by the people I love, building my own company.">${escapeHtml(S.vision.statement||"")}</textarea>
    <div style="height:14px;"></div>
    <button class="btn" id="vsSave">Save</button>`);
  $("#vsSave").addEventListener("click", ()=>{ S.vision.statement = $("#vsText").value.trim(); save(); closeSheet(); renderVision(); });
}
function openVisionItemSheet(id){
  const it = S.vision.items.find(x=>x.id===id); if(!it) return;
  const cats = [...new Set(S.vision.items.map(i=>i.cat).filter(Boolean))].sort();
  openSheet(`
    <h3>${ico("edit")} Edit image</h3>
    <img class="vs-thumb" src="${escapeHtml(it.src)}" alt="" />
    <label class="fld">Caption (optional)</label>
    <input id="viCap" value="${escapeHtml(it.caption||"")}" placeholder="e.g. My future office" />
    <label class="fld">Category (optional)</label>
    <input id="viCat" value="${escapeHtml(it.cat||"")}" placeholder="e.g. Lifestyle, Business, Love" list="viCats" autocomplete="off" />
    <datalist id="viCats">${cats.map(c=>`<option value="${escapeHtml(c)}">`).join("")}</datalist>
    ${cats.length ? `<div class="vi-cats">${cats.map(c=>`<button type="button" data-c="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join("")}</div>` : ""}
    <div style="height:14px;"></div>
    <button class="btn" id="viSave">Save</button>
    <div style="text-align:center;margin-top:12px;"><button class="danger-link" id="viDel">${ico("trash")} Remove from my board</button></div>`);
  $$(".vi-cats button").forEach(b=>b.addEventListener("click",()=>{ $("#viCat").value = b.dataset.c; }));
  $("#viSave").addEventListener("click", ()=>{
    it.caption = $("#viCap").value.trim(); it.cat = $("#viCat").value.trim();
    save(); closeSheet(); renderVision();
    if($("#visViewer").style.display==="flex") paintViewer();
  });
  $("#viDel").addEventListener("click", ()=>{
    S.vision.items = S.vision.items.filter(x=>x.id!==id);
    if(it.src.startsWith("/api/vision")) fetch(it.src, {method:"DELETE"}).catch(()=>{});   // photo ajoutée : on libère la place
    save(); closeSheet(); toast("Image removed"); renderVision();
    if($("#visViewer").style.display==="flex"){
      visList = visList.filter(x=>x.id!==id); visIdx = Math.min(visIdx, visList.length-1);
      visList.length ? paintViewer() : closeViewer();
    }
  });
}

/* ----- ajout de photos : réduites dans le téléphone (1200 px, JPEG) puis envoyées au serveur ----- */
function shrinkImage(file, max, q){
  return new Promise((res, rej)=>{
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = ()=>{
      const k = Math.min(1, max/Math.max(img.width, img.height));
      const w = Math.round(img.width*k), h = Math.round(img.height*k);
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h); URL.revokeObjectURL(url);
      c.toBlob(b=> b ? res({blob:b, w, h}) : rej(new Error("encode")), "image/jpeg", q);
    };
    img.onerror = ()=>{ URL.revokeObjectURL(url); rej(new Error("read")); };
    img.src = url;
  });
}
$("#visFile").addEventListener("change", async e=>{
  const files = [...e.target.files]; e.target.value = "";
  if(!files.length) return;
  toast(`Adding ${files.length} image${files.length>1?"s":""}…`);
  let ok = 0;
  for(const f of files){
    try{
      const {blob, w, h} = await shrinkImage(f, 1200, .82);
      const id = uid().replace(/[^a-z0-9]/gi,"");
      const r = await fetch("/api/vision?id="+id, {method:"PUT", headers:{"Content-Type":"image/jpeg"}, body:blob});
      if(!r.ok) throw new Error("upload");
      S.vision.items.unshift({id, src:"/api/vision?id="+id, w, h, caption:"", cat: visCat!=="all" ? visCat : "", createdAt:todayISO()});
      ok++;
    }catch(_){ /* image suivante */ }
  }
  if(ok) save();
  renderVision();
  toast(ok===files.length ? `Added to your vision board` : ok ? `${ok} added, ${files.length-ok} failed` : "Couldn't add the image — check your connection");
});

/* ============================================================
   RÉGLAGES (bouton ⚙️ de l'écran de choix des apps)
   Thème : "light" | "dark" | "auto" (suit le téléphone). Gardé sur cet appareil (localStorage),
   appliqué avant l'affichage par le petit script du <head>.
============================================================ */
const THEME_KEY = "monbudget_theme";
function getThemePref(){ try{ return localStorage.getItem(THEME_KEY) || "light"; }catch(e){ return "light"; } }
function applyTheme(){
  const m = getThemePref();
  const dark = m==="dark" || (m==="auto" && window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  const meta = document.querySelector('meta[name="theme-color"]'); if(meta) meta.setAttribute("content", dark ? "#000000" : "#f2f2f2");
}
function setThemePref(m){
  try{ localStorage.setItem(THEME_KEY, m); }catch(e){}
  applyTheme();
  if(S) renderAll();   // graphiques redessinés aux nouvelles couleurs
}
if(window.matchMedia) matchMedia("(prefers-color-scheme: dark)").addEventListener("change", ()=>{ if(getThemePref()==="auto"){ applyTheme(); if(S) renderAll(); } });
applyTheme();

function openSettings(){
  const m = getThemePref(), hasPin = !!(S && S.pin && S.pin.length);
  const opt = (k, label) => `<button type="button" class="th-opt${m===k?" on":""}" data-th="${k}">
      <span class="th-prev ${k}"><i></i><i></i><i></i></span>${label}</button>`;
  openSheet(`
    <h3>${ico("settings")} Settings</h3>
    <label class="fld">Theme</label>
    <div class="th-opts">${opt("light","Light")}${opt("dark","Dark")}${opt("auto","Auto")}</div>
    <div class="small" style="margin-top:8px;">Auto follows your phone's light / dark mode. Saved on this device.</div>
    <div class="set-row">
      <div><b>PIN code</b><div class="small">${hasPin ? "Asked every time you open the app." : "Off — anyone with your phone can open the app."}</div></div>
      <button class="btn sm${hasPin?" ghost":""}" id="setPin">${hasPin ? "Change" : "Turn on"}</button>
    </div>
    ${hasPin ? `<div style="text-align:right;"><button class="danger-link" id="setPinOff">Turn off PIN</button></div>` : ""}`);
  $$(".th-opt").forEach(b=>b.addEventListener("click", ()=>{
    setThemePref(b.dataset.th);
    $$(".th-opt").forEach(x=>x.classList.toggle("on", x===b));
  }));
  $("#setPin").addEventListener("click", ()=>{ closeSheet(); showLock("create"); });
  if(hasPin) $("#setPinOff").addEventListener("click", ()=>{ S.pin = ""; save(); closeSheet(); toast("PIN turned off"); });
}
$("#lnSettings").addEventListener("click", openSettings);

// Démarrage : on charge les données depuis le serveur AVANT d'afficher
(async function init(){
  S = await load();   // marche même hors-ligne (cache local)
  // attention : pas de court-circuit, les deux doivent tourner
  const salOk = ensureSalary(), recOk = ensureRecurrents();
  if(salOk || recOk || needsSave) save();   // salaire + dépenses récurrentes + migrations
  renderCatGrid();
  if(S.pin && S.pin.length){
    showLock("enter");         // un code existe -> on le demande
  } else {
    showLock("create");        // pas encore de code -> on propose d'en créer un (avec « Ignorer »)
  }
})();

// Service Worker : permet d'OUVRIR l'app sans connexion (cache de la page)
if("serviceWorker" in navigator && location.protocol.startsWith("http")){
  navigator.serviceWorker.register("/sw.js").catch(()=>{});
}

