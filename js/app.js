import { createStore } from "./store.js";

// ------------------------------------------------------------------
//  Constantes
// ------------------------------------------------------------------
const CATEGORIES = ["Fruits & légumes", "Viande & poisson", "Produits laitiers", "Surgelés", "Épicerie salée",
  "Épicerie sucrée", "Boissons", "Pain & viennoiseries", "Hygiène & entretien", "Autre"];
const UNITES = ["pièce", "g", "kg", "mL", "L", "paquet", "boîte", "pot", "sachet", "bouteille"];
const TYPES = { frigo: "Frigo", congelateur: "Congélateur", placard: "Placard", autre: "Autre" };
const ICONES = ["🧊", "❄️", "🥶", "🗄️", "🥫", "🍷", "🧺", "📦"];

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pas = (u) => (u === "g" || u === "mL" ? 100 : u === "kg" || u === "L" ? 0.5 : 1);
const fmtQ = (q) => (Number.isInteger(+q) ? String(+q) : String(+(+q).toFixed(2)).replace(".", ","));
const joursAvant = (d) => (d ? Math.round((new Date(d + "T00:00:00") - new Date(new Date().toDateString())) / 864e5) : null);
const estBas = (p) => p.toujours_stock && +p.quantite <= +p.seuil_min;
const bientotPerime = (p) => { const j = joursAvant(p.peremption); return j !== null && j <= 3; };

// ------------------------------------------------------------------
//  État
// ------------------------------------------------------------------
// Cache des calculs (rapprochements, coûts) : vidé à chaque changement du stock
const CACHE = new Map();
const S = {
  store: null, user: null, foyer: null,
  emplacements: [], produits: [], recettes: [],
  onglet: "stock", filtre: "tout", recherche: "", filtreRecette: "tout", rechercheRecette: "", drive: null,
  bas: new Set(), // ids sous le seuil (pour ne notifier qu'au franchissement)
};

// ------------------------------------------------------------------
//  Démarrage
// ------------------------------------------------------------------
async function demarrer() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  try {
    S.store = await createStore();
    S.user = await S.store.session();
    if (!S.user) return vueConnexion();
    S.foyer = await S.store.getFoyer();
    if (!S.foyer) return vueFoyer();
    await charger();
    S.store.subscribe(debounce(async () => { await charger(); }, 250));
    document.addEventListener("visibilitychange", () => { if (!document.hidden) charger(); });
  } catch (e) {
    $("#app").innerHTML = `<div class="ecran-centre"><h1>Connexion impossible</h1><p>${esc(e.message)}</p><button class="btn" onclick="location.reload()">Réessayer</button></div>`;
  }
}

async function charger() {
  CACHE.clear();
  S.store.listPrix?.().then((x) => { S.prix = x; CACHE.clear(); if (S.onglet === "drive") rendre(); }).catch(() => (S.prix = []));
  [S.emplacements, S.produits, S.foyer, S.recettes, S.drives] = await Promise.all([S.store.listEmplacements(), S.store.listProduits(), S.store.getFoyer(),
    S.store.listRecettes().then((r) => { S.recettesErreur = null; return r; }).catch((e) => { S.recettesErreur = e.message; return []; }),
    S.store.listDrives ? S.store.listDrives().catch(() => []) : []]);
  verifierAlertes();
  rendre();
}

function debounce(f, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; }

// ------------------------------------------------------------------
//  Alertes : badge sur l'icône + notification au franchissement du seuil
// ------------------------------------------------------------------
function verifierAlertes() {
  const bas = S.produits.filter(estBas);
  const nouveaux = bas.filter((p) => !S.bas.has(p.id));
  const premierPassage = S.bas.size === 0 && !S._init;
  S._init = true;
  S.bas = new Set(bas.map((p) => p.id));
  const n = bas.length + S.produits.filter(bientotPerime).length;
  if (navigator.setAppBadge) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
  if (!premierPassage && nouveaux.length && "Notification" in window && Notification.permission === "granted") {
    navigator.serviceWorker?.ready.then((reg) => reg.showNotification("Stock bas", {
      body: nouveaux.map((p) => `${p.nom} : ${fmtQ(p.quantite)} ${p.unite}`).join("\n"),
      icon: "icons/icon-192.png", badge: "icons/icon-192.png", tag: "stock-bas",
    })).catch(() => {});
  }
}

// ------------------------------------------------------------------
//  Écrans de connexion et de foyer
// ------------------------------------------------------------------
function vueConnexion(erreur = "") {
  $("#app").innerHTML = `
  <main class="ecran-centre">
    <div class="logo-grand" aria-hidden="true">${logoSVG()}</div>
    <h1>Stock Maison</h1>
    <p class="sous">Ce qu'il y a dans le frigo, les congélateurs et les placards, sur vos deux téléphones.</p>
    <form id="f-auth" class="form">
      <label>E-mail<input name="email" type="email" autocomplete="email" required></label>
      <label>Mot de passe<input name="password" type="password" autocomplete="current-password" minlength="6" required></label>
      ${erreur ? `<p class="erreur">${esc(erreur)}</p>` : ""}
      <button class="btn" name="action" value="in">Se connecter</button>
      <button class="btn btn-sec" name="action" value="up">Créer un compte</button>
    </form>
  </main>`;
  $("#f-auth").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const action = ev.submitter?.value;
    try {
      S.user = action === "up" ? await S.store.signUp(fd.get("email"), fd.get("password")) : await S.store.signIn(fd.get("email"), fd.get("password"));
      demarrer();
    } catch (e) { vueConnexion(e.message); }
  });
}

function vueFoyer(erreur = "") {
  $("#app").innerHTML = `
  <main class="ecran-centre">
    <h1>Votre foyer</h1>
    <p class="sous">Le premier crée le foyer, le second le rejoint avec le code d'invitation.</p>
    <form id="f-creer" class="form">
      <label>Ton prénom<input name="prenom" required></label>
      <label>Nom du foyer<input name="nom" value="Maison"></label>
      <button class="btn">Créer le foyer</button>
    </form>
    <div class="ou">ou</div>
    <form id="f-rejoindre" class="form">
      <label>Ton prénom<input name="prenom" required></label>
      <label>Code d'invitation<input name="code" required maxlength="6" autocapitalize="characters" class="code"></label>
      <button class="btn btn-sec">Rejoindre le foyer</button>
    </form>
    ${erreur ? `<p class="erreur">${esc(erreur)}</p>` : ""}
  </main>`;
  $("#f-creer").addEventListener("submit", async (ev) => {
    ev.preventDefault(); const fd = new FormData(ev.target);
    try { await S.store.createFoyer(fd.get("nom"), fd.get("prenom")); demarrer(); } catch (e) { vueFoyer(e.message); }
  });
  $("#f-rejoindre").addEventListener("submit", async (ev) => {
    ev.preventDefault(); const fd = new FormData(ev.target);
    try { await S.store.joinFoyer(fd.get("code"), fd.get("prenom")); demarrer(); } catch (e) { vueFoyer(e.message); }
  });
}

// ------------------------------------------------------------------
//  Rendu principal
// ------------------------------------------------------------------
function rendre() {
  const nbAlertes = S.produits.filter((p) => estBas(p) || bientotPerime(p)).length;
  const vues = { stock: vueStock, racheter: vueRacheter, recettes: vueRecettes, drive: vueDrive, reglages: vueReglages };
  $("#app").innerHTML = `
    ${S.store.mode === "demo" ? `<div class="bandeau-demo">Mode démo : données sur ce téléphone uniquement</div>` : ""}
    <main class="contenu">${vues[S.onglet]()}</main>
    <nav class="barre-onglets" aria-label="Navigation">
      ${onglet("stock", "Stock", icStock)}
      ${onglet("racheter", "À racheter", icAlerte, nbAlertes)}
      ${onglet("recettes", "Recettes", icRecette)}
      ${onglet("drive", "Semaine", icPanier)}
      ${onglet("reglages", "Réglages", icReglages)}
    </nav>
`;
  brancher();
}

const onglet = (id, label, ic, n = 0) => `
  <button class="onglet ${S.onglet === id ? "actif" : ""}" data-onglet="${id}" ${S.onglet === id ? 'aria-current="page"' : ""}>
    ${ic}<span>${label}</span>${n ? `<b class="pastille">${n}</b>` : ""}
  </button>`;

// ---------- Onglet Stock ----------
function vueStock() {
  const nbBas = S.produits.filter(estBas).length;
  const emp = S.emplacements.find((e) => e.id === S.filtre);
  const nb = S.produits.filter((p) => S.filtre === "tout" || p.emplacement_id === S.filtre).length;
  return `
  <header class="entete entete-action">
    <div><h1>${emp ? esc(emp.nom) : "Tout le stock"}</h1>
    <p class="compte">${nb} produit${nb > 1 ? "s" : ""}</p></div>
    <button class="btn-ajout" id="btn-ajout">${icPlus}<span>Ajouter</span></button>
  </header>
  ${nbBas ? `<button class="alerte" data-onglet="racheter">${icAlerte}<span>${nbBas} produit${nbBas > 1 ? "s" : ""} à toujours avoir ${nbBas > 1 ? "sont" : "est"} sous le seuil</span></button>` : ""}
  <div class="filtres">
    <button class="puce ${S.filtre === "tout" ? "active" : ""}" data-filtre="tout">Tout</button>
    ${S.emplacements.map((e) => `<button class="puce t-${e.type} ${S.filtre === e.id ? "active" : ""}" data-filtre="${e.id}">${e.icone} ${esc(e.nom)}</button>`).join("")}
  </div>
  <label class="recherche">${icLoupe}<input id="recherche" type="search" placeholder="Chercher un produit" value="${esc(S.recherche)}" aria-label="Chercher un produit"></label>
  <div id="liste-stock">${listeStock()}</div>`;
}

function listeStock() {
  const q = S.recherche.trim().toLowerCase();
  const liste = S.produits.filter((p) => (S.filtre === "tout" || p.emplacement_id === S.filtre) && (!q || p.nom.toLowerCase().includes(q)));
  const groupes = {};
  for (const p of liste.sort((a, b) => a.nom.localeCompare(b.nom, "fr"))) (groupes[p.categorie] ??= []).push(p);
  const ordre = Object.keys(groupes).sort((a, b) => CATEGORIES.indexOf(a) - CATEGORIES.indexOf(b));
  return `
  ${ordre.length ? ordre.map((c) => `
    <section class="groupe">
      <h2>${esc(c)}</h2>
      <ul class="liste">${groupes[c].map(ligneProduit).join("")}</ul>
    </section>`).join("") : `
    <div class="vide">
      <p>${q ? `Aucun produit ne correspond à « ${esc(S.recherche)} ».` : "Rien ici pour l'instant."}</p>
      ${q ? "" : `<button class="btn" id="btn-ajout-vide">Ajouter un produit</button>`}
    </div>`}`;
}

function ligneProduit(p) {
  const e = S.emplacements.find((x) => x.id === p.emplacement_id);
  const j = joursAvant(p.peremption);
  const tags = [];
  if (estBas(p)) tags.push(`<span class="tag tag-bas">Sous le seuil (${fmtQ(p.seuil_min)})</span>`);
  if (j !== null && j < 0) tags.push(`<span class="tag tag-bas">Périmé</span>`);
  else if (j !== null && j <= 3) tags.push(`<span class="tag tag-date">${j === 0 ? "À consommer aujourd'hui" : `À consommer sous ${j} j`}</span>`);
  if (p.toujours_stock && !estBas(p)) tags.push(`<span class="tag">Toujours en stock</span>`);
  return `
  <li class="produit t-${e?.type ?? "autre"} ${estBas(p) ? "est-bas" : ""}" data-id="${p.id}">
    <button class="produit-info" data-edit="${p.id}">
      <span class="nom">${esc(p.nom)}</span>
      <span class="meta">${S.filtre === "tout" && e ? `${e.icone} ${esc(e.nom)}` : ""}${tags.join("")}</span>
    </button>
    <div class="compteur">
      <button class="moins" data-delta="-1" data-id="${p.id}" aria-label="Retirer ${esc(p.nom)}">−</button>
      <output><b>${fmtQ(p.quantite)}</b><small>${esc(p.unite)}</small></output>
      <button class="plus" data-delta="1" data-id="${p.id}" aria-label="Ajouter ${esc(p.nom)}">+</button>
    </div>
  </li>`;
}

// ---------- Onglet À racheter ----------
function vueRacheter() {
  const bas = S.produits.filter(estBas).sort((a, b) => a.nom.localeCompare(b.nom, "fr"));
  const dates = S.produits.filter(bientotPerime).sort((a, b) => a.peremption.localeCompare(b.peremption));
  return `
  <header class="entete"><h1>À racheter</h1>
    <p class="compte">Les produits marqués « toujours en stock » passés sous leur seuil.</p></header>
  ${bas.length ? `<ul class="liste">${bas.map(ligneProduit).join("")}</ul>
    <button class="btn" id="btn-copier-liste">Copier la liste</button>`
    : `<div class="vide"><p>Rien à racheter : tous les produits essentiels sont au-dessus de leur seuil.</p></div>`}
  <section class="groupe"><h2>À consommer vite</h2>
    ${dates.length ? `<ul class="liste">${dates.map(ligneProduit).join("")}</ul>` : `<p class="discret">Aucun produit ne périme dans les 3 jours.</p>`}
  </section>`;
}

// ---------- Onglet Drive (en 3 étapes) ----------
// 1. Paramètres  2. Choix des repas (changer, choisir)  3. Courses comparées au stock  puis texte à copier
const CLE_DRIVE = "stock-maison-drive-v1";
function etatDrive() {
  if (!S.drive) {
    try { S.drive = JSON.parse(localStorage.getItem(CLE_DRIVE)); } catch { S.drive = null; }
    if (!S.drive || !S.drive.params) S.drive = nouveauDrive();
  }
  S.drive.forces ??= []; S.drive.ajouts ??= {}; S.drive.params.mode ??= "magasin";
  for (const id of Object.keys(S.drive.ajouts)) if (S.produits.length && !S.produits.some((p) => p.id === id)) delete S.drive.ajouts[id];
  // Retire les recettes supprimées entre-temps
  const ids = new Set(S.recettes.map((r) => r.id));
  if (S.recettes.length) S.drive.selection = S.drive.selection.filter((id) => ids.has(id));
  return S.drive;
}
function nouveauDrive() {
  const f = S.foyer || {};
  return { etape: 1, params: { personnes: f.nb_personnes || 2, repas: 5, budget: +f.budget_drive || 50, refuses: (f.aliments_refuses || []).join(", "), envies: "", sansVege: true, gamelles: 0, mode: "magasin" },
    selection: [], vus: [], decoches: [], forces: [], ajouts: {}, texte: "" };
}
function sauverDrive() { try { localStorage.setItem(CLE_DRIVE, JSON.stringify(S.drive)); } catch {} }

const refusesDe = (D) => D.params.refuses.split(",").map((x) => norm(x)).filter(Boolean);
function recetteAutorisee(r, refuses) {
  const textes = [r.nom, ...r.ingredients.map((i) => i.nom)].map(norm);
  return !refuses.some((x) => textes.some((t) => (" " + t + " ").includes(" " + x + " ") || t.includes(x)));
}
const estGamelle = (r) => (r.tags || []).includes("gamelle");
// Un dîner = un repas pour le foyer ; un plat gamelle = 2 midis pour le foyer (ex. 4 boîtes à 2)
const facteurDrive = (r, D) => (D.params.personnes * (estGamelle(r) ? 2 : 1)) / (r.portions || 2);
const PROTEINES = ["poisson", "volaille", "viande", "végé"];

// ---------- Calculs du drive : stock partagé entre les repas, coût estimé, budget ----------
const UNITES_COMPTEES = new Set(["pièce", "boîte", "pot", "sachet", "paquet", "bouteille", "tranche"]);
const famille = (u) => ({ g: "g", kg: "g", mL: "mL", cl: "mL", L: "mL" }[u] || u || "pièce");
const recettesDe = (ids) => ids.map((id) => S.recettes.find((r) => r.id === id)).filter(Boolean);

// Bilan de chaque repas, dans l'ordre : chaque repas « réserve » ce qu'il prend dans le stock,
// le suivant ne voit que ce qui reste (2 recettes à 300 g de poulet avec 300 g en stock : la 2e en manque).
function simulerRepas(ids, D, reserveDepart) {
  const reserve = new Map(reserveDepart || []);
  const bilans = new Map();
  for (const r of recettesDe(ids)) {
    const f = facteurDrive(r, D), etats = [];
    for (const ing of r.ingredients) {
      if (ing.quantite == null) continue;
      const besoin = ing.quantite * f;
      const ps = produitsPour(ing).filter((p) => +p.quantite - (reserve.get(p.id) || 0) > 1e-9);
      const comparables = ps.map((p) => ({ p, reste: +p.quantite - (reserve.get(p.id) || 0) }))
        .map((x) => ({ ...x, conv: convertir(x.reste, x.p.unite, ing.unite) })).filter((x) => x.conv != null);
      let etat = "manque", manque = besoin;
      if (comparables.length) {
        let aPrendre = besoin;
        for (const x of comparables) {
          if (aPrendre <= 1e-9) break;
          const pris = Math.min(aPrendre, x.conv);
          reserve.set(x.p.id, (reserve.get(x.p.id) || 0) + convertir(pris, ing.unite, x.p.unite));
          aPrendre -= pris;
        }
        manque = Math.max(aPrendre, 0);
        etat = manque <= 1e-9 ? "ok" : "peu";
      } else if (ps.length) {
        // Unités différentes (« 1 bocal » face à « 300 g ») : on compte un conditionnement par repas
        const p = ps[0];
        reserve.set(p.id, (reserve.get(p.id) || 0) + (UNITES_COMPTEES.has(p.unite) ? 1 : +p.quantite));
        etat = "ok"; manque = 0;
      }
      etats.push({ i: ing, etat, manque, p: ps[0] || produitPour(ing) });
    }
    const ok = etats.filter((e) => e.etat === "ok").length;
    bilans.set(r.id, { etats, ok, total: etats.length, manquants: etats.filter((e) => e.etat !== "ok") });
  }
  return { bilans, reserve };
}

// Prix relevé pour un ingrédient ou un produit (même rapprochement que pour le stock)
function prixPour(nom) {
  const cle = "prix|" + nom;
  if (CACHE.has(cle)) return CACHE.get(cle);
  const mi = mots(nom);
  let res = null;
  if (mi.length) {
    const inclus = (a, b) => a.every((m) => b.includes(m));
    const cands = (S.prix || []).map((x) => ({ x, mp: mots(x.nom) })).filter(({ mp }) => mp.length &&
      ((inclus(mi, mp) && !mp.some((m) => MOTS_TRANSFO.has(m) && !mi.includes(m))) || (inclus(mp, mi) && mp[0] === mi[0] && !mp.some((m) => MOTS_TRANSFO.has(m)))));
    cands.sort((a, b) => Math.abs(a.mp.length - mi.length) - Math.abs(b.mp.length - mi.length));
    res = cands[0]?.x || null;
  }
  CACHE.set(cle, res);
  return res;
}
// Coût d'achat arrondi au conditionnement vendu (300 g de poulet = 1 barquette de 310 g)
function coutAchat(nom, q, unite) {
  const px = prixPour(nom);
  if (!px || !(q > 0)) return null;
  const conv = convertir(q, unite, px.unite);
  if (conv == null) return null;
  const nb = Math.max(1, Math.ceil(conv / +px.quantite - 1e-6));
  return { cout: nb * +px.prix, nb, px };
}
const euros = (x) => x.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";

// Besoins de plusieurs repas additionnés, moins le stock
function besoinsCourses(ids, D) {
  const recettes = recettesDe(ids);
  const besoins = new Map(), basiques = new Set();
  for (const r of recettes) {
    const f = facteurDrive(r, D);
    for (const ing of r.ingredients) {
      if (ing.quantite == null) { basiques.add(ing.nom); continue; }
      const p = produitPour(ing);
      const cle = (p ? "p:" + p.id : "n:" + mots(ing.nom).join(" ")) + "|" + famille(ing.unite);
      const unite = famille(ing.unite) === "g" ? "g" : famille(ing.unite) === "mL" ? "mL" : ing.unite || "pièce";
      const b = besoins.get(cle) || { cle, nom: ing.nom, unite, quantite: 0, recettes: [], ing: { ...ing, unite } };
      b.quantite += convertir(ing.quantite * f, ing.unite, unite) ?? ing.quantite * f;
      b.recettes.push(r.nom);
      besoins.set(cle, b);
    }
  }
  const acheter = [], enStock = [];
  for (const b of besoins.values()) {
    const { q, ps } = dispoPour(b.ing);
    b.produit = ps[0] || null;
    if (ps.length && q == null) {
      // Unités différentes : un conditionnement en stock couvre un repas
      const unitesDispo = ps.reduce((s, p) => s + (UNITES_COMPTEES.has(p.unite) ? +p.quantite : 1), 0);
      const nbRepas = b.recettes.length;
      if (nbRepas <= unitesDispo) { b.dispoTexte = `${qte(+ps[0].quantite, ps[0].unite)}, quantité à vérifier`; enStock.push(b); continue; }
      b.reste = arrondir(b.quantite * (nbRepas - unitesDispo) / nbRepas, b.unite); b.dispo = 0;
      b.dispoTexte = `${qte(+ps[0].quantite, ps[0].unite)} en stock pour ${unitesDispo} repas`;
      acheter.push(b); continue;
    }
    const reste = b.quantite - (q || 0);
    if (reste <= 1e-9) { b.dispoTexte = `${qte(+q.toFixed(2), b.unite)} en stock`; enStock.push(b); }
    else { b.reste = arrondir(reste, b.unite); b.dispo = q || 0; acheter.push(b); }
  }
  for (const a of acheter) { a.recettes = [...new Set(a.recettes)]; a.prix = coutAchat(a.nom, a.reste, a.unite); }
  for (const a of enStock) a.recettes = [...new Set(a.recettes)];
  return { recettes, acheter, enStock, basiques: [...basiques] };
}

// Coût estimé des courses pour une sélection de repas
function coutRepas(ids, D) {
  const cle = "cout|" + ids.join(",") + "|" + D.params.personnes;
  if (CACHE.has(cle)) return CACHE.get(cle);
  const B = besoinsCourses(ids, D);
  const res = { total: B.acheter.reduce((s, a) => s + (a.prix?.cout || 0), 0), inconnus: B.acheter.filter((a) => !a.prix).length };
  CACHE.set(cle, res);
  return res;
}
// Budget restant pour les repas une fois payés les essentiels et les ajouts
function coutAutres(D) {
  const L = listeCourses(D, true);
  const coche = (a) => !D.decoches.includes(a.cle);
  return [...L.essentiels, ...L.ajouts].filter(coche).reduce((s, a) => s + (coutAchat(a.nom, a.reste, a.unite)?.cout || 0), 0);
}

// Choisit le meilleur repas à ajouter à « ids » : note (stock, variété) moins le coût, sans dépasser le budget
// Pour choisir, un article dont on ne connaît pas le prix compte 2 € (évite de croire une recette gratuite)
const PRIX_INCONNU = 2;
const coutPrudent = (ids, D) => { const c = coutRepas(ids, D); return c.total + PRIX_INCONNU * c.inconnus; };
function choisirRepas(D, ids, exclure, nbRestants = 1, type = null) {
  const base = coutPrudent(ids, D);
  const budget = D.params.budget - coutAutres(D);
  const restant = budget - base;
  const cible = Math.max(restant / Math.max(nbRestants, 1), 1);
  const ref = Math.max(D.params.budget / Math.max(D.params.repas + (D.params.gamelles || 0), 1), 1);
  const { reserve } = simulerRepas(ids, D);
  const choisies = recettesDe(ids);
  const evals = candidats(D, [...ids, ...exclure], type).map((r) => {
    const cout = coutPrudent([...ids, r.id], D) - base;
    let note = noteRecette(r, D, choisies, reserve) - 0.5 * (cout / ref);
    if (cout > cible) note -= 1.5 * ((cout - cible) / ref);
    return { r, cout, note, tient: cout <= restant + 0.01 };
  });
  if (!evals.length) return null;
  const tiennent = evals.filter((e) => e.tient);
  if (!tiennent.length) return evals.sort((a, b) => a.cout - b.cout)[0];
  // Tirage au sort parmi les recettes presque aussi bien notées que la meilleure, pour varier les menus
  tiennent.sort((a, b) => b.note - a.note);
  const proches = tiennent.filter((e) => e.note >= tiennent[0].note - 0.5).slice(0, 5);
  return proches[Math.floor(Math.random() * proches.length)];
}

// Note d'une recette : ce qu'on a déjà, ce qui périme bientôt, variété, pas cuisinée récemment
function noteRecette(r, D, choisies, reserve) {
  const b = simulerRepas([r.id], D, reserve).bilans.get(r.id);
  let note = b.total ? (b.ok / b.total) * 1.2 : 0;
  for (const e of b.etats) {
    const j = e.p && joursAvant(e.p.peremption);
    if (e.etat !== "manque" && j !== null && j <= 5) note += 0.6;
  }
  const jours = r.derniere_fois ? (Date.now() - new Date(r.derniere_fois)) / 864e5 : Infinity;
  if (jours < 10) note -= 2; else if (jours < 21) note -= 1.2;
  // Déjà proposée dans les dernières semaines : on la laisse reposer
  const recents = (S.drives || []).filter((d) => d.id !== D.driveId && (Date.now() - new Date(d.cree_le)) / 864e5 < 28).slice(0, 4);
  const k = recents.findIndex((d) => (d.recettes || []).includes(r.id));
  if (k >= 0) note -= [1.5, 1, 0.6, 0.3][k];
  else if (!r.nb_fois) note += 0.3; // jamais proposée ni cuisinée : on la met en avant
  const prot = (r.tags || []).find((t) => PROTEINES.includes(t));
  if (prot) note -= 0.35 * choisies.filter((c) => (c.tags || []).includes(prot)).length;
  note += (D.alea?.[r.id] ?? 0);
  return note;
}
function candidats(D, exclure = [], type = null) {
  const refuses = refusesDe(D);
  const sansVege = D.params.sansVege !== false;
  // Une recette sans ingrédient chiffré (ex. une recette notée sans quantités) ne peut pas être planifiée
  return S.recettes.filter((r) => !exclure.includes(r.id) && r.ingredients.some((i) => i.quantite != null)
    && (type == null || (type === "gamelle") === estGamelle(r))
    && recetteAutorisee(r, refuses) && !(sansVege && (r.tags || []).includes("végé")));
}


function lancerSelection(fd) {
  const D = etatDrive();
  D.params = { personnes: +fd.get("personnes") || 2, repas: Math.max(0, +fd.get("repas") || 0), budget: +fd.get("budget") || 50,
    gamelles: Math.max(0, +fd.get("gamelles") || 0),
    refuses: fd.get("refuses").trim(), envies: fd.get("envies").trim(), sansVege: fd.get("sansVege") === "on",
    mode: fd.get("mode") === "drive" ? "drive" : "magasin" };
  // Garde les aliments refusés pour la prochaine fois, sur les deux téléphones
  const liste = D.params.refuses.split(",").map((x) => x.trim()).filter(Boolean);
  if (liste.join(",") !== (S.foyer.aliments_refuses || []).join(",")) S.store.updateFoyer({ aliments_refuses: liste }).then((f) => (S.foyer = f)).catch(() => {});
  D.alea = Object.fromEntries(S.recettes.map((r) => [r.id, Math.random() * 1.5]));
  D.selection = []; D.vus = []; D.decoches = []; D.forces = [];
  CACHE.clear();
  const ids = [], total = D.params.repas + D.params.gamelles;
  if (!total) return toast("Indique au moins un dîner ou un plat gamelle");
  for (let k = 0; k < total; k++) {
    const type = k < D.params.gamelles ? "gamelle" : "diner";
    const e = choisirRepas(D, ids, [], total - k, type);
    if (e) ids.push(e.r.id);
  }
  D.selection = ids;
  D.vus = [...D.selection];
  D.etape = 2; sauverDrive(); rendre(); scrollTo(0, 0);
  const estim = coutRepas(ids, D).total + coutAutres(D);
  if (D.selection.length < total) toast(`Seulement ${D.selection.length} recettes correspondent à tes critères`);
  else if (estim > D.params.budget) toast(`Impossible de tenir ${D.params.budget} € avec ces repas : estimation ${euros(estim)}`);
}

function actionDrive(action, i) {
  const D = etatDrive();
  const sel = () => D.selection.map((id) => S.recettes.find((r) => r.id === id)).filter(Boolean);
  if (action === "changer") {
    const autres = D.selection.filter((_, k) => k !== +i);
    const actuel = S.recettes.find((r) => r.id === D.selection[+i]);
    const type = actuel && estGamelle(actuel) ? "gamelle" : "diner"; // une gamelle est remplacée par une gamelle
    let e = choisirRepas(D, autres, [...D.selection, ...D.vus], 1, type);
    if (!e) { D.vus = [...D.selection]; e = choisirRepas(D, autres, D.selection, 1, type); } // on a tout vu : on recommence le tour
    if (!e) return toast("Pas d'autre recette disponible");
    D.selection[+i] = e.r.id; D.vus.push(e.r.id); sauverDrive(); rendre();
    if (!e.tient) toast("Aucune autre recette ne tient dans le budget : voici la moins chère");
  } else if (action === "choisir") feuilleChoixRecette(+i);
  else if (action === "ajouter-stock") feuilleAjoutStock();
  else if (action === "ranger") feuilleRanger(articlesARanger(D));
  else if (action === "ranger-libre") feuilleRanger([]);
  else if (action === "retirer") { D.selection.splice(+i, 1); sauverDrive(); rendre(); }
  else if (action === "ajouter") {
    const e = choisirRepas(D, D.selection, [], 1, i === "gamelle" ? "gamelle" : "diner");
    if (!e) return toast("Pas d'autre recette disponible");
    D.selection.push(e.r.id); D.vus.push(e.r.id); sauverDrive(); rendre();
    if (!e.tient) toast("Ce repas fait dépasser le budget");
  } else if (action === "etape") { D.etape = +i; sauverDrive(); rendre(); scrollTo(0, 0); }
  else if (action === "valider") {
    D.texte = texteDrive(D); D.etape = 4;
    if (D.params.mode === "magasin") {
      D.liste = construireListe(D); D.panier = [];
      sauverDrive(); rendre(); scrollTo(0, 0);
      toast("Liste prête, aussi visible sur l'autre téléphone");
    } else {
      sauverDrive(); rendre(); scrollTo(0, 0);
      copier(D.texte, "Demande copiée : colle-la dans Claude");
    }
    enregistrerDrive(D);
  } else if (action === "copier") copier(D.texte, "Demande copiée");
  else if (action === "nouveau") { const params = D.params; S.drive = { ...nouveauDrive(), params }; sauverDrive(); rendre(); scrollTo(0, 0); }
}

function feuilleChoixRecette(i) {
  const D = etatDrive();
  const ids = D.selection.filter((_, k) => k !== i);
  const autres = recettesDe(ids);
  const { reserve } = simulerRepas(ids, D);
  const base = coutRepas(ids, D).total, restant = D.params.budget - coutAutres(D) - base;
  const liste = candidats(D, ids).map((r) => {
    const cout = coutRepas([...ids, r.id], D).total - base;
    return { r, cout, trop: cout > restant + 0.01, n: noteRecette(r, D, autres, reserve), b: simulerRepas([r.id], D, reserve).bilans.get(r.id) };
  }).sort((a, b) => (a.trop - b.trop) || (b.n - a.n));
  const { sh, fermer } = ouvrirFeuille(`
    <form class="form">
      <div class="feuille-tete"><h2>Choisir une recette</h2><button type="button" class="lien" data-fermer>Fermer</button></div>
      <label class="recherche">${icLoupe}<input id="cherche-choix" type="search" placeholder="Chercher" data-pas-focus aria-label="Chercher une recette"></label>
      <ul class="choix">${liste.map(({ r, b, cout, trop }) => `
        <li data-nom="${esc(norm(r.nom + " " + r.ingredients.map((x) => x.nom).join(" ")))}"><button type="button" class="choix-ligne ${D.selection[i] === r.id ? "actuelle" : ""}" data-choix="${r.id}">
          <span class="nom">${esc(r.nom)}</span>
          <span class="meta">${metaRecette(r)}${b.total ? `, ${b.ok}/${b.total} en stock` : ""}</span>
          <span class="meta ${trop ? "trop" : ""}">≈ ${euros(cout)} à acheter${trop ? ", dépasse le budget" : ""}</span>
        </button></li>`).join("")}</ul>
    </form>`, async () => "garder");
  sh.querySelectorAll("[data-choix]").forEach((b) => (b.onclick = () => {
    D.selection[i] = b.dataset.choix; if (!D.vus.includes(b.dataset.choix)) D.vus.push(b.dataset.choix);
    sauverDrive(); fermer(); rendre();
  }));
  $("#cherche-choix", sh).oninput = (ev) => {
    const q = norm(ev.target.value);
    sh.querySelectorAll(".choix li").forEach((li) => (li.hidden = q && !li.dataset.nom.includes(q)));
  };
}

// Feuille : cocher des produits du stock à racheter, avec la quantité
function feuilleAjoutStock() {
  const D = etatDrive();
  const parDefaut = (p) => (+p.seuil_min > +p.quantite ? +(+p.seuil_min - +p.quantite).toFixed(2) : p.unite === "g" ? 500 : p.unite === "mL" ? 1000 : p.unite === "kg" || p.unite === "L" ? 1 : 1);
  const groupes = S.emplacements.map((e) => ({ e, ps: S.produits.filter((p) => p.emplacement_id === e.id) }))
    .concat([{ e: { nom: "Sans emplacement", icone: "📦" }, ps: S.produits.filter((p) => !S.emplacements.some((e) => e.id === p.emplacement_id)) }])
    .filter((g) => g.ps.length);
  const ligne = (p) => {
    const q = D.ajouts[p.id];
    return `
    <li class="ajout-ligne" data-nom="${esc(norm(p.nom))}">
      <label class="ajout-coche"><input type="checkbox" name="c-${p.id}" ${q ? "checked" : ""} data-pas-focus>
        <span><b>${esc(p.nom)}</b><small>en stock : ${qte(+p.quantite, p.unite)}${estBas(p) ? ", sous le seuil" : ""}</small></span></label>
      <label class="ajout-q"><input type="number" name="q-${p.id}" min="0" step="any" value="${q ?? parDefaut(p)}" inputmode="decimal" data-pas-focus aria-label="Quantité à acheter"><span>${esc(p.unite)}</span></label>
    </li>`;
  };
  const { sh, fermer } = ouvrirFeuille(`
    <form class="form">
      <div class="feuille-tete"><h2>Ajouter depuis le stock</h2><button type="button" class="lien" data-fermer>Fermer</button></div>
      <label class="recherche">${icLoupe}<input id="cherche-stock" type="search" placeholder="Chercher un produit" data-pas-focus aria-label="Chercher un produit"></label>
      ${groupes.map((g) => `<section class="ajout-groupe"><h3>${g.e.icone} ${esc(g.e.nom)}</h3><ul class="liste ajouts">${g.ps.sort((a, b) => a.nom.localeCompare(b.nom, "fr")).map(ligne).join("")}</ul></section>`).join("")}
      <div class="barre-feuille"><button class="btn">Ajouter au drive</button></div>
    </form>`,
    async (d) => {
      const ajouts = {};
      for (const p of S.produits) if (d.get("c-" + p.id) === "on") ajouts[p.id] = Math.max(+d.get("q-" + p.id) || 0, 0) || parDefaut(p);
      D.ajouts = ajouts; D.decoches = D.decoches.filter((k) => !k.startsWith("a:"));
      sauverDrive(); fermer(); rendre();
      const n = Object.keys(ajouts).length;
      toast(n ? `${n} produit${n > 1 ? "s" : ""} ajouté${n > 1 ? "s" : ""} au drive` : "Aucun produit ajouté");
      return "garder";
    });
  // Modifier la quantité coche automatiquement le produit
  sh.querySelectorAll(".ajout-q input").forEach((inp) => (inp.oninput = () => { inp.closest("li").querySelector(".ajout-coche input").checked = +inp.value > 0; }));
  $("#cherche-stock", sh).oninput = (ev) => {
    const q = norm(ev.target.value);
    sh.querySelectorAll(".ajout-ligne").forEach((li) => (li.hidden = q && !li.dataset.nom.includes(q)));
    sh.querySelectorAll(".ajout-groupe").forEach((g) => (g.hidden = ![...g.querySelectorAll(".ajout-ligne")].some((li) => !li.hidden)));
  };
}

// ---------- Ranger les courses dans le stock ----------
// Emplacement et catégorie proposés pour un nouveau produit, d'après son nom
const REGLES_RANGEMENT = [
  [/surgele|glace|congele/, "congelateur", "Surgelés"],
  [/concass|concentr|sauce|conserve|bocal|frito|en boite|sardine|thon au naturel/, "placard", "Épicerie salée"],
  [/poulet|dinde|boeuf|bœuf|steak|viande|porc|filet mignon|jambon|lardon|saumon|cabillaud|colin|lieu|truite|maquereau|crevette|poisson|thon frais|steaks de thon/, "frigo", "Viande & poisson"],
  [/yaourt|fromage|feta|emmental|parmesan|creme|crème|lait|beurre|skyr|mozzarella/, "frigo", "Produits laitiers"],
  [/poivron|courgette|tomate|salade|concombre|carotte|brocoli|epinard|épinard|champignon|poireau|avocat|citron|asperge|chou|menthe|persil|fruit|pomme|banane|pamplemousse/, "frigo", "Fruits & légumes"],
  [/oeuf|œuf/, "frigo", "Produits laitiers"],
  [/pain|tortilla|brioche/, "placard", "Pain & viennoiseries"],
  [/eau|jus|soda|vin|biere|bière|cafe|café|the |thé/, "placard", "Boissons"],
];
function rangementPour(nom, unite) {
  const n = String(nom).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  let r = REGLES_RANGEMENT.find(([re]) => re.test(n));
  if (unite === "boîte" && r && r[1] === "frigo") r = [null, "placard", "Épicerie salée"]; // une boîte se range au placard
  const type = r ? r[1] : "placard";
  const emp = S.emplacements.find((e) => e.type === type) || S.emplacements[0];
  return { emplacement_id: emp?.id ?? null, categorie: r ? r[2] : "Épicerie salée" };
}

// Les articles validés dans le drive, avec le produit du stock correspondant
function articlesARanger(D) {
  const L = listeCourses(D);
  const coche = (a) => !D.decoches.includes(a.cle);
  const depuisIngredient = (a, q) => {
    const p = produitPour(a.ing);
    const conv = p ? convertir(q, a.unite, p.unite) : null;
    return p && conv != null ? { cle: a.cle, nom: p.nom, quantite: +conv.toFixed(2), unite: p.unite, produit_id: p.id }
      : { cle: a.cle, nom: a.nom, quantite: q, unite: a.unite, produit_id: null };
  };
  return [
    ...L.acheter.filter(coche).map((a) => depuisIngredient(a, a.reste)),
    ...L.enStock.filter((a) => D.forces.includes(a.cle)).map((a) => depuisIngredient(a, arrondir(a.quantite, a.unite))),
    ...L.essentiels.filter(coche).map((a) => ({ cle: a.cle, nom: a.nom, quantite: a.reste, unite: a.unite, produit_id: a.cle.slice(2) })),
    ...L.ajouts.filter(coche).map((a) => ({ cle: a.cle, nom: a.nom, quantite: a.reste, unite: a.unite, produit_id: a.id })),
  ];
}

// driveId : la liste de courses (magasin) que ce rangement clôture, même ouverte depuis l'autre téléphone
function feuilleRanger(articles, driveId = null) {
  const lignes = articles.map((a, n) => ligneRangement(a, n)).join("");
  const { sh } = ouvrirFeuille(`
    <form class="form">
      <div class="feuille-tete"><h2>Ranger les courses</h2><button type="button" class="lien" data-fermer>Fermer</button></div>
      <p class="discret sans-marge">Décoche ce qui manquait au drive, corrige les quantités réellement achetées et ajoute ce que tu as pris en plus.</p>
      <ul class="liste ajouts rangements">${lignes}</ul>
      <button type="button" class="btn btn-sec" data-ajout-ligne>Ajouter un autre produit</button>
      <datalist id="noms-stock">${[...new Set(S.produits.map((p) => p.nom))].sort((a, b) => a.localeCompare(b, "fr")).map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
      <div class="barre-feuille"><button class="btn">Mettre en stock</button></div>
    </form>`,
    async (d) => {
      const n = await rangerDansStock(sh);
      if (!n) { toast("Aucun produit coché"); return "garder"; }
      const D = etatDrive();
      const local = D.etape === 4 && (!driveId || D.driveId === driveId);
      const id = driveId || (local ? D.driveId : null);
      if (id) await S.store.saveDrive({ id, statut: "range", range_le: new Date().toISOString() }).catch(() => {});
      if (local) { const params = D.params; S.drive = { ...nouveauDrive(), params }; sauverDrive(); }
      S.magasinId = null;
      toast(`${n} produit${n > 1 ? "s" : ""} mis en stock`);
      S.onglet = "stock";
    });
  let compteur = articles.length;
  $("[data-ajout-ligne]", sh).onclick = () => {
    $(".rangements", sh).insertAdjacentHTML("beforeend", ligneRangement({ nom: "", quantite: 1, unite: "pièce", produit_id: null, libre: true }, compteur++));
    brancherLignes(sh);
    const li = $(".rangements", sh).lastElementChild;
    li.scrollIntoView({ block: "center" }); $("input[name^=nom-]", li).focus();
  };
  brancherLignes(sh);
  if (!articles.length) $("[data-ajout-ligne]", sh).click();
}

function ligneRangement(a, n) {
  const p = a.produit_id && S.produits.find((x) => x.id === a.produit_id);
  const emp = p ? S.emplacements.find((e) => e.id === p.emplacement_id) : null;
  const choixEmp = (sel) => S.emplacements.map((e) => `<option value="${e.id}" ${e.id === sel ? "selected" : ""}>${e.icone} ${esc(e.nom)}</option>`).join("");
  const r = rangementPour(a.nom, a.unite);
  return `
  <li class="rangement" data-n="${n}" data-produit="${p ? p.id : ""}">
    <div class="rangement-haut">
      <label class="ajout-coche"><input type="checkbox" name="c-${n}" checked data-pas-focus aria-label="Mettre en stock">
        ${a.libre ? "" : `<span><b>${esc(a.nom)}</b></span>`}</label>
      ${a.libre ? `<input class="rangement-nom" name="nom-${n}" list="noms-stock" placeholder="Nom du produit" autocomplete="off" aria-label="Nom du produit">` : `<input type="hidden" name="nom-${n}" value="${esc(a.nom)}">`}
      <label class="ajout-q"><input type="number" name="q-${n}" min="0" step="any" value="${a.quantite}" inputmode="decimal" data-pas-focus aria-label="Quantité achetée">
        ${p ? `<span>${esc(p.unite)}</span><input type="hidden" name="u-${n}" value="${esc(p.unite)}">`
          : `<select name="u-${n}" class="rangement-unite" aria-label="Unité">${UNITES.map((u) => `<option ${u === a.unite ? "selected" : ""}>${u}</option>`).join("")}</select>`}</label>
    </div>
    <div class="rangement-bas">${p
      ? `<small class="rangement-dest">Ajouté à ${esc(p.nom)}, ${emp ? `${emp.icone} ${esc(emp.nom)}` : "sans emplacement"} (${qte(+p.quantite, p.unite)} actuellement)</small>`
      : `<small class="rangement-dest">Nouveau produit dans</small><select name="e-${n}" class="rangement-emp" aria-label="Emplacement">${choixEmp(r.emplacement_id)}</select>`}
    </div>
  </li>`;
}

// Quand on tape le nom d'un produit déjà en stock, la ligne s'y rattache
function brancherLignes(sh) {
  sh.querySelectorAll("input.rangement-nom").forEach((inp) => {
    if (inp.dataset.branche) return;
    inp.dataset.branche = "1";
    inp.oninput = () => {
      const li = inp.closest("li");
      const p = S.produits.find((x) => norm(x.nom) === norm(inp.value));
      li.dataset.produit = p ? p.id : "";
      const dest = $(".rangement-dest", li), sel = $(".rangement-emp", li), unite = $(".rangement-unite", li);
      if (p) {
        const emp = S.emplacements.find((e) => e.id === p.emplacement_id);
        dest.textContent = `Ajouté à ${p.nom}, ${emp ? `${emp.icone} ${emp.nom}` : "sans emplacement"} (${qte(+p.quantite, p.unite)} actuellement)`;
        if (sel) sel.hidden = true;
        if (unite) unite.value = UNITES.includes(p.unite) ? p.unite : unite.value;
      } else {
        dest.textContent = "Nouveau produit dans";
        if (sel) { sel.hidden = false; const r = rangementPour(inp.value); if (r.emplacement_id) sel.value = r.emplacement_id; }
      }
    };
  });
}

async function rangerDansStock(sh) {
  const fd = new FormData($("form", sh));
  const cumul = {}; // plusieurs lignes peuvent viser le même produit
  let n = 0;
  for (const li of sh.querySelectorAll(".rangement")) {
    const k = li.dataset.n;
    if (fd.get(`c-${k}`) !== "on") continue;
    const nom = String(fd.get(`nom-${k}`) || "").trim();
    const q = +fd.get(`q-${k}`) || 0;
    const unite = fd.get(`u-${k}`) || "pièce";
    if (!nom || q <= 0) continue;
    const p = li.dataset.produit && S.produits.find((x) => x.id === li.dataset.produit);
    const conv = p ? convertir(q, unite, p.unite) : null;
    if (p && conv != null) {
      cumul[p.id] = +((cumul[p.id] ?? +p.quantite) + conv).toFixed(2);
      await S.store.setQuantite(p.id, cumul[p.id]);
    } else {
      const r = rangementPour(nom, unite);
      await S.store.saveProduit({ nom, categorie: r.categorie, quantite: q, unite, emplacement_id: fd.get(`e-${k}`) || r.emplacement_id,
        seuil_min: 0, toujours_stock: false, peremption: null });
    }
    n++;
  }
  return n;
}

// Liste de courses : besoins des recettes moins le stock, plus les essentiels sous le seuil
function listeCourses(D) {
  const B = besoinsCourses(D.selection, D);
  const acheter = B.acheter, enStock = B.enStock;
  const essentiels = S.produits.filter(estBas).filter((p) => !acheter.some((a) => a.produit?.id === p.id))
    .map((p) => ({ cle: "e:" + p.id, nom: p.nom, essentiel: true, reste: Math.max(+p.seuil_min - +p.quantite, 0) || 1, unite: p.unite }));
  const tri = (a, b) => a.nom.localeCompare(b.nom, "fr");
  const ajouts = Object.entries(D.ajouts).map(([id, q]) => ({ p: S.produits.find((x) => x.id === id), q })).filter((x) => x.p)
    .map(({ p, q }) => ({ cle: "a:" + p.id, id: p.id, nom: p.nom, reste: q, unite: p.unite, ajout: true, stock: +p.quantite }));
  // Un essentiel ajouté à la main n'apparaît qu'une fois
  const essentielsFiltres = essentiels.filter((e) => !D.ajouts[e.cle.slice(2)]);
  for (const a of [...essentielsFiltres, ...ajouts]) a.prix = coutAchat(a.nom, a.reste, a.unite);
  for (const a of enStock) if (D.forces.includes(a.cle)) a.prix = coutAchat(a.nom, arrondir(a.quantite, a.unite), a.unite);
  return { recettes: B.recettes, acheter: acheter.sort(tri), essentiels: essentielsFiltres, ajouts: ajouts.sort(tri), enStock: enStock.sort(tri), basiques: B.basiques.sort((a, b) => a.localeCompare(b, "fr")) };
}

const arrondir = (q, u) => (u === "g" || u === "mL" ? Math.ceil(q / 10) * 10 : Math.ceil(q * 2 - 1e-9) / 2);
const PLURIELS = { "boîte": "boîtes", pot: "pots", sachet: "sachets", paquet: "paquets", bouteille: "bouteilles", tranche: "tranches", gousse: "gousses" };
const qte = (q, u) => `${fmtQ(q)}${u && u !== "pièce" ? " " + (+q > 1 && PLURIELS[u] ? PLURIELS[u] : u) : ""}`;

function etapesDrive(n) {
  const noms = ["Paramètres", "Menu", "Liste"];
  return `<ol class="etapes-drive" aria-label="Étapes">${noms.map((x, k) => `<li class="${k + 1 === n ? "en-cours" : k + 1 < n ? "faite" : ""}" ${k + 1 === n ? 'aria-current="step"' : ""}><span>${k + 1}</span>${x}</li>`).join("")}</ol>`;
}

function vueDrive() {
  const D = etatDrive();
  if (S.recettesErreur || !S.recettes.length) return `<header class="entete"><h1>Préparer un drive</h1></header>
    <div class="vide"><p>Il faut des recettes pour préparer un drive. Ajoute-en dans l'onglet Recettes.</p></div>`;
  // Une liste de courses ouverte (celle de ce téléphone ou de l'autre)
  if (S.magasinId) {
    const row = (S.drives || []).find((d) => d.id === S.magasinId);
    if (row && row.statut !== "range") return vueMagasin(row, true);
    S.magasinId = null;
  }
  if (D.etape === 4 && D.params.mode === "magasin") {
    const row = D.driveId && (S.drives || []).find((d) => d.id === D.driveId);
    if (row && row.statut === "range") { const params = D.params; S.drive = { ...nouveauDrive(), params }; sauverDrive(); return vueDrive(); }
    return vueMagasin(row || { id: D.driveId || null, cree_le: new Date().toISOString(), params: { ...D.params, liste: D.liste || [], panier: D.panier || [] } });
  }
  if (D.etape === 2) return vueDriveRepas(D);
  if (D.etape === 3) return vueDriveCourses(D);
  if (D.etape === 4) return vueDriveTexte(D);
  const p = D.params;
  return `
  <header class="entete"><h1>Ma semaine</h1>
    <p class="compte">Comme une box HelloFresh, sans la box : tu choisis tes recettes, l'appli fait la liste par rayon en tenant compte du stock, et tu cuisines pas à pas.</p></header>
  ${sectionMagasinsEnCours(D)}
  ${sectionACuisiner("Cette semaine")}
  <h2 class="titre-section">Nouvelle semaine</h2>
  ${etapesDrive(1)}
  <form id="f-drive" class="form">
    <fieldset class="choix-mode"><legend>Les courses</legend>
      <label><input type="radio" name="mode" value="magasin" ${p.mode !== "drive" ? "checked" : ""}>
        <span><b>🛒 En magasin</b><small>Liste par rayon à cocher</small></span></label>
      <label><input type="radio" name="mode" value="drive" ${p.mode === "drive" ? "checked" : ""}>
        <span><b>🚗 En drive</b><small>Claude remplit le panier Carrefour</small></span></label>
    </fieldset>
    <div class="duo">
      <label>Personnes<input name="personnes" type="number" min="1" max="12" value="${p.personnes}" inputmode="numeric"></label>
      <label>Dîners<input name="repas" type="number" min="0" max="21" value="${p.repas}" inputmode="numeric"></label>
    </div>
    <div class="duo">
      <label><span>Plats gamelle <small>1 plat = 2 midis</small></span><input name="gamelles" type="number" min="0" max="10" value="${p.gamelles || 0}" inputmode="numeric"></label>
      <label>Budget max (€)<input name="budget" type="number" min="5" step="1" value="${p.budget}" inputmode="decimal"></label>
    </div>
    <label><span>Aliments refusés <small>séparés par des virgules</small></span>
      <input name="refuses" value="${esc(p.refuses)}" placeholder="ex : champignons, olives"></label>
    <label class="interrupteur"><input type="checkbox" name="sansVege" ${p.sansVege !== false ? "checked" : ""}>
      <span>Éviter les plats végé<small>Propose seulement des repas avec viande ou poisson</small></span></label>
    <label><span>Envies ou contraintes <small>facultatif, transmis à Claude</small></span>
      <textarea name="envies" rows="2" placeholder="ex : repas rapides le soir">${esc(p.envies)}</textarea></label>
    <button class="btn">Composer mon menu</button>
  </form>
  <section class="groupe"><h2>Courses faites sans l'appli ?</h2>
    <button class="btn btn-sec" data-drive="ranger-libre">Ranger des courses dans le stock</button>
  </section>
  ${sectionHistorique()}`;
}

function jaugeBudget(D, total, inconnus) {
  const b = D.params.budget, trop = total > b + 0.01;
  return `<div class="budget ${trop ? "budget-trop" : ""}">
    <div class="budget-ligne"><span>Courses estimées</span><b>${euros(total)} <small>sur ${b} €</small></b></div>
    <span class="budget-jauge" style="--pc:${Math.min(100, Math.round((total / b) * 100))}%"></span>
    <small>${trop ? `Dépasse le budget de ${euros(total - b)}. Change un repas ou retire-en un.` : `Il reste ${euros(b - total)}.`}${inconnus ? ` Prix inconnu pour ${inconnus} article${inconnus > 1 ? "s" : ""}.` : ""} Prix Carrefour Market Rive-de-Gier.</small>
  </div>`;
}

function resumeRepas(sel, D) {
  const g = sel.filter(estGamelle).length, d = sel.length - g, n = D.params.personnes;
  return [d ? `${d} dîner${d > 1 ? "s" : ""}` : "", g ? `${g} plat${g > 1 ? "s" : ""} gamelle (${g * 2} midis)` : ""].filter(Boolean).join(" et ") + ` pour ${n} personne${n > 1 ? "s" : ""}`;
}

function vueDriveRepas(D) {
  const sel = recettesDe(D.selection);
  const { bilans } = simulerRepas(D.selection, D);
  const c = coutRepas(D.selection, D), autres = coutAutres(D), total = c.total + autres;
  return `
  <header class="entete"><h1>Ton menu</h1>
    <p class="compte">${resumeRepas(sel, D)}. Change les recettes qui ne te plaisent pas.</p></header>
  ${etapesDrive(2)}
  ${jaugeBudget(D, total, c.inconnus)}
  <ul class="liste-recettes">${sel.map((r, i) => {
    const b = bilans.get(r.id);
    const cout = Math.max(c.total - coutRepas(D.selection.filter((_, k) => k !== i), D).total, 0);
    const parts = D.params.personnes * (estGamelle(r) ? 2 : 1);
    return `
    <li class="repas">
      <button class="recette recette-carte" data-recette="${r.id}">
        ${visuelRecette(r)}
        <span class="carte-texte">
          <span class="nom">${esc(r.nom)}</span>
          <span class="meta">${metaRecette(r)}${estGamelle(r) ? `, ${parts} boîtes` : ""}</span>
          <span class="dispo">${b.ok === b.total ? `<span class="tag tag-ok">Tout est en stock</span>` : `${b.ok} sur ${b.total} en stock${b.manquants.length ? ` (manque : ${b.manquants.map((m) => esc(m.i.nom.toLowerCase())).join(", ")})` : ""}`}</span>
          <span class="cout-repas">≈ ${euros(cout)} à acheter${cout > 0 ? ` <small>soit ${euros(cout / parts)} la portion</small>` : ""}</span>
        </span>
        <span class="jauge" style="--pc:${b.total ? Math.round((b.ok / b.total) * 100) : 0}%"></span>
      </button>
      <div class="repas-actions">
        <button class="lien" data-drive="changer" data-i="${i}">Changer</button>
        <button class="lien" data-drive="choisir" data-i="${i}">Choisir</button>
        <button class="lien lien-discret" data-drive="retirer" data-i="${i}" aria-label="Retirer ${esc(r.nom)}">Retirer</button>
      </div>
    </li>`; }).join("")}
  </ul>
  <div class="duo btn-ajouter-repas">
    <button class="btn btn-sec" data-drive="ajouter" data-i="diner">Ajouter un dîner</button>
    <button class="btn btn-sec" data-drive="ajouter" data-i="gamelle">Ajouter une gamelle</button>
  </div>
  <div class="barre-actions">
    <button class="btn btn-sec" data-drive="etape" data-i="1">Retour</button>
    <button class="btn" data-drive="etape" data-i="3" ${sel.length ? "" : "disabled"}>Valider le menu</button>
  </div>`;
}

function vueDriveCourses(D) {
  const L = listeCourses(D);
  const coche = (cle) => !D.decoches.includes(cle);
  const ligne = (a) => `
    <li class="article ${coche(a.cle) ? "" : "decoche"}"><label>
      <input type="checkbox" data-article="${esc(a.cle)}" ${coche(a.cle) ? "checked" : ""}>
      <span class="article-texte"><b>${esc(a.nom)}</b> <span class="article-q">${qte(a.reste, a.unite)}</span>
        <span class="article-prix">${a.prix ? `≈ ${euros(a.prix.cout)}` : "prix ?"}</span>
        ${a.prix && (a.prix.nb > 1 || convertir(a.reste, a.unite, a.prix.px.unite) < +a.prix.px.quantite * 0.8) ? `<small class="article-pack">${a.prix.nb} × ${esc(a.prix.px.produit || a.prix.px.nom)}${a.prix.px.estime ? " (prix estimé)" : ""}</small>` : a.prix?.px.estime ? `<small class="article-pack">prix estimé</small>` : ""}
        <small>${a.ajout ? `Ajouté depuis le stock, il en reste ${qte(a.stock, a.unite)}` : a.essentiel ? "Essentiel sous le seuil" : `${a.dispo ? `déjà ${qte(+a.dispo.toFixed(2), a.unite)} en stock, ` : ""}pour ${a.recettes.map(esc).join(", ")}`}</small></span>
    </label></li>`;
  const retenus = [...L.acheter, ...L.essentiels, ...L.ajouts].filter((a) => coche(a.cle)).concat(L.enStock.filter((a) => D.forces.includes(a.cle)));
  const nb = retenus.length;
  const total = retenus.reduce((s, a) => s + (a.prix?.cout || 0), 0), inconnus = retenus.filter((a) => !a.prix).length;
  return `
  <header class="entete"><h1>Les courses</h1>
    <p class="compte">${nb} article${nb > 1 ? "s" : ""} à acheter. Décoche ce dont tu n'as pas besoin.</p></header>
  ${etapesDrive(3)}
  ${jaugeBudget(D, total, inconnus)}
  <section class="groupe"><h2>À acheter</h2>
    ${L.acheter.length ? `<ul class="liste articles">${L.acheter.map(ligne).join("")}</ul>` : `<p class="discret">Tout ce qu'il faut pour ces repas est déjà en stock.</p>`}
  </section>
  ${L.essentiels.length ? `<section class="groupe"><h2>Essentiels à racheter</h2><ul class="liste articles">${L.essentiels.map(ligne).join("")}</ul></section>` : ""}
  <section class="groupe"><h2>Ajoutés depuis le stock</h2>
    ${L.ajouts.length ? `<ul class="liste articles">${L.ajouts.map(ligne).join("")}</ul>` : `<p class="discret">Rien pour l'instant. Ajoute ici ce que tu veux racheter même si tu en as encore.</p>`}
    <button class="btn btn-sec btn-ajouter-repas" data-drive="ajouter-stock">Ajouter depuis le stock</button>
  </section>
  ${L.enStock.length ? `<section class="groupe"><h2>Déjà en stock pour les repas</h2><ul class="liste articles deja">${L.enStock.map((a) => `
    <li class="article ${D.forces.includes(a.cle) ? "" : "decoche-doux"}"><label>
      <input type="checkbox" data-force="${esc(a.cle)}" ${D.forces.includes(a.cle) ? "checked" : ""} aria-label="Racheter quand même ${esc(a.nom)}">
      <span class="article-texte"><b>${esc(a.nom)}</b> <span class="article-q">${qte(+a.quantite.toFixed(2), a.unite)}</span>
        ${D.forces.includes(a.cle) ? `<span class="article-prix">${a.prix ? `≈ ${euros(a.prix.cout)}` : "prix ?"}</span>` : ""}
        <small>${esc(a.produit?.nom ?? "")} : ${esc(a.dispoTexte)}. ${D.forces.includes(a.cle) ? "Sera racheté." : "Coche pour racheter quand même."}</small></span>
    </label></li>`).join("")}</ul></section>` : ""}
  ${L.basiques.length ? `<section class="groupe"><h2>Basiques à avoir</h2><p class="discret">${L.basiques.map(esc).join(", ")}</p></section>` : ""}
  <div class="barre-actions">
    <button class="btn btn-sec" data-drive="etape" data-i="2">Retour</button>
    <button class="btn" data-drive="valider">${D.params.mode === "magasin" ? "Partir faire les courses" : "Valider la demande"}</button>
  </div>`;
}

function vueDriveTexte(D) {
  return `
  <header class="entete"><h1>Demande prête</h1>
    <p class="compte">Le texte est copié. Colle-le dans une conversation avec Claude : il remplit ton panier Carrefour sans dépasser le budget.</p></header>
  <textarea class="texte-drive" readonly rows="14" aria-label="Texte de la demande">${esc(D.texte)}</textarea>
  <div class="form">
    <button class="btn" data-drive="ranger">J'ai récupéré les courses</button>
    <button class="btn btn-sec" data-drive="copier">Copier à nouveau</button>
    <a class="btn btn-sec" href="https://claude.ai/new" target="_blank" rel="noopener">Ouvrir Claude</a>
    <button class="btn btn-sec" data-drive="etape" data-i="3">Modifier les courses</button>
    <button class="lien" data-drive="nouveau">Commencer un nouveau drive</button>
  </div>`;
}

function texteDrive(D) {
  const L = listeCourses(D), p = D.params;
  const coche = (a) => !D.decoches.includes(a.cle);
  const forces = L.enStock.filter((a) => D.forces.includes(a.cle));
  const achats = [...L.acheter.filter(coche), ...forces.map((a) => ({ ...a, reste: arrondir(a.quantite, a.unite) }))].sort((a, b) => a.nom.localeCompare(b.nom, "fr"));
  const essentiels = [...L.essentiels.filter(coche), ...L.ajouts.filter(coche)];
  const enStock = L.enStock.filter((a) => !D.forces.includes(a.cle));
  const retenus = [...L.acheter.filter(coche), ...forces, ...essentiels];
  const estimation = retenus.reduce((s, a) => s + (a.prix?.cout || 0), 0);
  D.estimation = +estimation.toFixed(2);
  return [
    `Remplis mon panier Drive Carrefour (Carrefour Market Rive-de-Gier) avec cette liste préparée dans l'appli Stock Maison.`,
    ``,
    `Budget maximum : ${p.budget} €. Repas pour ${p.personnes} personne${p.personnes > 1 ? "s" : ""}.`,
    `Estimation de l'appli avec les prix du magasin : ${euros(estimation)}.`,
    p.refuses ? `Aliments refusés : ${p.refuses}.` : null,
    p.envies ? `Envies / contraintes : ${p.envies}.` : null,
    ``,
    `Repas prévus (${L.recettes.length}) :`,
    ...L.recettes.map((r) => `- ${r.nom}${estGamelle(r) ? " (gamelles du midi, à congeler)" : ""}`),
    ``,
    `À acheter :`,
    ...(achats.length ? achats.map((a) => `- ${a.nom} : ${qte(a.reste, a.unite)}`) : ["- rien pour les repas"]),
    essentiels.length ? `` : null,
    essentiels.length ? `Autres produits à racheter :` : null,
    ...essentiels.map((a) => `- ${a.nom} : ${qte(a.reste, a.unite)}`),
    ``,
    enStock.length ? `Déjà en stock, ne pas acheter : ${enStock.map((a) => a.nom).join(", ")}.` : null,
    L.basiques.length ? `Basiques que j'ai normalement (sel, huile, épices…) : ${L.basiques.join(", ")}.` : null,
    ``,
    `Consignes : prends les produits au meilleur rapport qualité-prix (marque Carrefour si possible), arrondis aux conditionnements vendus et ne dépasse pas le budget. Si ça dépasse, dis-moi quoi retirer avant de remplir le panier.`,
  ].filter((l) => l !== null).join("\n");
}

// ---------- Historique des drives ----------
const dateCourte = (d) => new Date(d).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });

async function enregistrerDrive(D) {
  try {
    const params = D.params.mode === "magasin" && D.liste ? { ...D.params, liste: D.liste, panier: D.panier || [] } : D.params;
    D.driveId = await S.store.saveDrive({ ...(D.driveId ? { id: D.driveId } : {}), params, recettes: D.selection,
      texte: D.texte, cout_estime: D.estimation ?? null });
    sauverDrive();
    S.drives = await S.store.listDrives();
  } catch (e) { toast("Historique non enregistré : " + e.message); }
}

// Coche une recette comme cuisinée dans le drive le plus récent qui l'attend
async function marquerCuisinee(rid, driveId) {
  const d = (S.drives || []).find((x) => (!driveId || x.id === driveId) && restantes(x).includes(rid));
  if (!d) return;
  d.cuisinees = [...(d.cuisinees || []), rid];
  await S.store.saveDrive({ id: d.id, cuisinees: d.cuisinees }).catch(() => {});
}

// Recettes d'un drive pas encore cuisinées (une recette prévue deux fois compte deux fois)
function restantes(d) {
  const faites = [...(d.cuisinees || [])], res = [];
  for (const id of d.recettes || []) { const k = faites.indexOf(id); if (k >= 0) faites.splice(k, 1); else res.push(id); }
  return res;
}

function sectionACuisiner(titre = "À cuisiner") {
  const limite = Date.now() - 30 * 864e5;
  const items = (S.drives || []).filter((d) => new Date(d.cree_le) > limite)
    .flatMap((d) => restantes(d).map((rid) => ({ d, r: S.recettes.find((x) => x.id === rid) }))).filter((x) => x.r);
  if (!items.length) return "";
  return `<section class="groupe a-cuisiner"><h2>${titre} (${items.length} à cuisiner)</h2>
    <ul class="liste-recettes">${items.map(({ d, r }) => `
      <li class="repas">
        <button class="recette recette-carte" data-cuisiner="${d.id}|${r.id}">
          ${visuelRecette(r)}
          <span class="carte-texte">
            <span class="nom">${esc(r.nom)}</span>
            <span class="meta">${metaRecette(r)}, ${portionsDrive(r, d)} portions</span>
            <span class="meta">Courses du ${dateCourte(d.cree_le)}</span>
          </span>
        </button>
        <div class="repas-actions"><button class="lien" data-cuisiner="${d.id}|${r.id}">Cuisiner pas à pas</button>
          <button class="lien" data-recette="${r.id}">Fiche</button>
          <button class="lien lien-discret" data-fait="${d.id}|${r.id}">Déjà fait</button></div>
      </li>`).join("")}</ul></section>`;
}
// Portions prévues pour une recette d'un drive (une gamelle = 2 midis)
const portionsDrive = (r, d) => (+d?.params?.personnes || S.foyer?.nb_personnes || r.portions) * (estGamelle(r) ? 2 : 1);

// Visuel d'une recette : un emoji sur la couleur de sa protéine
const EMOJIS = [[/burger/, "🍔"], [/pizza/, "🍕"], [/taco|wrap|fajita|burrito|quesadilla|kebab/, "🌯"], [/curry|tikka|massala|colombo|tajine|couscous/, "🍛"],
  [/pate|spaghetti|lasagne|tagliatelle|penne|carbonara|bolognaise|gnocchi|linguine|macaroni/, "🍝"], [/soupe|veloute|potage|ramen|pho/, "🍲"],
  [/salade|bowl|poke/, "🥗"], [/omelette|oeuf|frittata|shakshuka/, "🍳"], [/riz|risotto|paella|wok|nouille|pad thai|cantonais/, "🍚"],
  [/gratin|hachi|parmentier|chili|mijot|bourguignon|blanquette/, "🥘"], [/saumon|cabillaud|poisson|colin|lieu|thon|crevette|truite|maquereau|merlu/, "🐟"],
  [/poulet|dinde|volaille|canard/, "🍗"], [/boeuf|steak|porc|veau|agneau|saucisse/, "🥩"]];
const PROT_EMOJI = { poisson: "🐟", volaille: "🍗", viande: "🥩", "végé": "🥗" };
function visuelRecette(r) {
  const n = norm(r.nom), tags = r.tags || [];
  const emoji = (EMOJIS.find(([re]) => re.test(n)) || [])[1] || PROT_EMOJI[tags.find((t) => PROT_EMOJI[t])] || "🍽️";
  const prot = tags.find((t) => PROTEINES.includes(t)) || "autre";
  return `<span class="visuel v-${prot === "végé" ? "vege" : prot}" aria-hidden="true">${emoji}</span>`;
}

// ---------- Liste de courses en magasin (façon box, mais c'est toi qui fais les courses) ----------
// Rayons dans l'ordre d'un passage en magasin
const RAYONS = [
  ["Fruits & légumes", "🥦"], ["Boulangerie", "🥖"], ["Boucherie & volaille", "🥩"], ["Poissonnerie", "🐟"], ["Frais & charcuterie", "🥓"],
  ["Crèmerie & œufs", "🧀"], ["Épicerie salée", "🥫"], ["Sauces, épices & huiles", "🧂"], ["Épicerie sucrée", "🍫"], ["Boissons", "🧃"],
  ["Surgelés", "❄️"], ["Hygiène & entretien", "🧴"], ["Autres", "🛍️"],
];
const REGLES_RAYON = [
  [/sel|poivre|epice|cumin|curry|paprika|curcuma|herbe de provence|thym|laurier|origan|cannelle|muscade|huile|vinaigre|moutarde|ketchup|mayonnaise|sauce soja|soja sale|bouillon|miel|tabasco|harissa|piment|pesto|sauce/, "Sauces, épices & huiles"],
  [/thon frai|steak de thon|pave de thon/, "Poissonnerie"],
  [/concass|concentr|coulis|en boite|conserve|bocal|pois chiche|lentille|haricot rouge|haricot blanc|flageolet|mai |mai$|thon|sardine|lait de coco|olive|cornichon|pulpe/, "Épicerie salée"],
  [/jambon|lardon|bacon|chorizo|knacki|saucisson|pate feuillete|pate brisee|pate a pizza|pate sablee|gnocchi|ravioli|tortellini|blanc de poulet|blanc de dinde/, "Frais & charcuterie"],
  [/saumon|cabillaud|colin|lieu|truite|maquereau|crevette|poisson|dorade|merlu|moule|gambas|crabe|surimi/, "Poissonnerie"],
  [/poulet|dinde|boeuf|steak|viande|porc|veau|agneau|canard|escalope|cuisse|filet mignon|saute|hache|merguez|saucisse|chipolata|roti|cote|aiguillette/, "Boucherie & volaille"],
  [/oeuf|yaourt|fromage|feta|emmental|parmesan|mozzarella|creme|lait|beurre|skyr|ricotta|chevre|comte|raclette|mascarpone|burrata|gruyere|cheddar|reblochon/, "Crèmerie & œufs"],
  [/pain|tortilla|wrap|brioche|baguette|bun|pita|naan/, "Boulangerie"],
  [/tomate|poivron|courgette|salade|concombre|carotte|brocoli|epinard|champignon|poireau|avocat|citron|oignon|ail|echalote|pomme de terre|patate|aubergine|chou|haricot vert|asperge|menthe|persil|coriandre|basilic|ciboulette|gingembre|fruit|pomme|banane|poire|orange|mangue|ananas|fraise|framboise|myrtille|raisin|kiwi|pamplemousse|potiron|butternut|courge|radis|fenouil|celeri|navet|betterave|mache|roquette|laitue|endive|legume|petit pois|feve|citronnelle|grenade|melon|pasteque|peche|abricot|cerise|clementine|mandarine/, "Fruits & légumes"],
  [/pate|riz|quinoa|semoule|boulgour|farine|nouille|vermicelle|polenta|chapelure|levure|crouton|cereale|flocon/, "Épicerie salée"],
  [/sucre|chocolat|cafe|the$|the |biscuit|confiture|compote|cacao|vanille|amande|noisette|noix|raisin sec|pate a tartiner/, "Épicerie sucrée"],
  [/eau|jus|soda|vin|biere|sirop/, "Boissons"],
  [/savon|lessive|papier|vaisselle|eponge|shampo|dentifrice|gel douche|sac poubelle|essuie/, "Hygiène & entretien"],
];
const RAYON_CATEGORIE = { "Fruits & légumes": "Fruits & légumes", "Viande & poisson": "Boucherie & volaille", "Produits laitiers": "Crèmerie & œufs",
  "Surgelés": "Surgelés", "Épicerie salée": "Épicerie salée", "Épicerie sucrée": "Épicerie sucrée", "Boissons": "Boissons",
  "Pain & viennoiseries": "Boulangerie", "Hygiène & entretien": "Hygiène & entretien" };
function rayonPour(nom, produit, unite) {
  const px = prixPour(nom);
  if (/surgel/i.test(px?.produit || "") || produit?.categorie === "Surgelés") return "Surgelés";
  const n = norm(nom);
  let r = (REGLES_RAYON.find(([re]) => re.test(n)) || [])[1];
  if (r === "Fruits & légumes" && unite === "boîte") r = "Épicerie salée";
  return r || RAYON_CATEGORIE[produit?.categorie] || "Autres";
}

// Fige la liste au moment de partir : elle est enregistrée avec le drive, donc lisible sur les deux téléphones
function construireListe(D) {
  const L = listeCourses(D);
  const coche = (a) => !D.decoches.includes(a.cle);
  const rangers = new Map(articlesARanger(D).map((x) => [x.cle, x]));
  const items = [
    ...L.acheter.filter(coche).map((a) => ({ a, q: a.reste, pour: a.recettes.join(", ") })),
    ...L.enStock.filter((a) => D.forces.includes(a.cle)).map((a) => ({ a, q: arrondir(a.quantite, a.unite), pour: a.recettes.join(", ") })),
    ...L.essentiels.filter(coche).map((a) => ({ a, q: a.reste, pour: "Essentiel à racheter" })),
    ...L.ajouts.filter(coche).map((a) => ({ a, q: a.reste, pour: "Pour le stock" })),
  ];
  return items.map(({ a, q, pour }) => {
    const p = a.produit || S.produits.find((x) => x.id === a.cle.slice(2));
    const px = coutAchat(a.nom, q, a.unite);
    const pack = px && (px.nb > 1 || convertir(q, a.unite, px.px.unite) < +px.px.quantite * 0.8) ? `${px.nb} × ${px.px.produit || px.px.nom}` : px?.px.produit || null;
    return { cle: a.cle, nom: a.nom, q: qte(q, a.unite), pour, rayon: rayonPour(a.nom, p, a.unite), prix: px ? +px.cout.toFixed(2) : null, pack,
      ranger: rangers.get(a.cle) || { nom: a.nom, quantite: q, unite: a.unite, produit_id: null } };
  });
}

function vueMagasin(row, autreTel = false) {
  const liste = row.params?.liste || [], panier = new Set(row.params?.panier || []);
  const nb = liste.length, pris = liste.filter((x) => panier.has(x.cle)).length;
  const total = liste.reduce((s, x) => s + (x.prix || 0), 0);
  const parRayon = RAYONS.map(([r, ic]) => ({ r, ic, items: liste.filter((x) => (x.rayon || "Autres") === r) })).filter((g) => g.items.length);
  const ligne = (x) => `
    <li class="article ${panier.has(x.cle) ? "pris" : ""}"><label>
      <input type="checkbox" data-caddie="${esc(x.cle)}" data-liste="${row.id || ""}" ${panier.has(x.cle) ? "checked" : ""}>
      <span class="article-texte"><b>${esc(x.nom)}</b> <span class="article-q">${esc(x.q)}</span>
        ${x.prix != null ? `<span class="article-prix">≈ ${euros(x.prix)}</span>` : ""}
        ${x.pack ? `<small class="article-pack">${esc(x.pack)}</small>` : ""}
        <small>${esc(x.pour)}</small></span>
    </label></li>`;
  return `
  <header class="entete"><h1>En magasin</h1>
    <p class="compte">Liste du ${dateCourte(row.cree_le)}, rangée dans l'ordre des rayons. Coche ce que tu mets dans le caddie.</p></header>
  <div class="caddie ${pris === nb && nb ? "caddie-plein" : ""}">
    <div class="budget-ligne"><span id="caddie-compte">${pris} / ${nb} dans le caddie</span><b>≈ ${euros(total)}</b></div>
    <span class="budget-jauge" id="caddie-jauge" style="--pc:${nb ? Math.round((pris / nb) * 100) : 0}%"></span>
  </div>
  ${nb ? parRayon.map((g) => `<section class="groupe rayon"><h2>${g.ic} ${esc(g.r)}</h2><ul class="liste articles">${g.items.map(ligne).join("")}</ul></section>`).join("")
    : `<div class="vide"><p>Rien à acheter : tout est déjà dans le stock.</p></div>`}
  <div class="form fin-courses">
    <button class="btn btn-sec" data-partager="${row.id || ""}">Envoyer la liste</button>
    ${autreTel ? `<button class="btn btn-sec" data-magasin-fermer>Retour</button>` : `<button class="btn btn-sec" data-drive="etape" data-i="3">Modifier la liste</button>`}
    <button class="lien lien-discret" data-abandon="${row.id || ""}">Abandonner cette liste</button>
  </div>
  <div class="barre-actions barre-une">
    <button class="btn" data-fin-courses="${row.id || ""}">J'ai fini les courses</button>
  </div>`;
}

// La liste affichée : celle de l'historique (partagée) ou, avant son enregistrement, celle de ce téléphone
function listeMagasin(id) {
  const row = id && (S.drives || []).find((d) => d.id === id);
  if (row) return row;
  const D = etatDrive();
  return { id: null, local: true, params: { ...D.params, liste: D.liste || [], panier: D.panier || [] } };
}
const pousserPanier = debounce((id, params) => S.store.saveDrive({ id, params }).catch((e) => toast("Liste non synchronisée : " + e.message)), 500);
function cocherCaddie(input) {
  const row = listeMagasin(input.dataset.liste);
  const panier = new Set(row.params.panier || []);
  input.checked ? panier.add(input.dataset.caddie) : panier.delete(input.dataset.caddie);
  row.params = { ...row.params, panier: [...panier] };
  const D = etatDrive();
  if (row.local || D.driveId === row.id) { D.panier = [...panier]; sauverDrive(); }
  if (row.id) pousserPanier(row.id, row.params);
  input.closest("li").classList.toggle("pris", input.checked);
  navigator.vibrate?.(8);
  const nb = row.params.liste.length, pris = row.params.liste.filter((x) => panier.has(x.cle)).length;
  const c = $("#caddie-compte"); if (c) c.textContent = `${pris} / ${nb} dans le caddie`;
  const j = $("#caddie-jauge"); if (j) j.style.setProperty("--pc", `${nb ? Math.round((pris / nb) * 100) : 0}%`);
  $(".caddie")?.classList.toggle("caddie-plein", pris === nb && nb > 0);
  if (pris === nb && nb && input.checked) toast("Tout est dans le caddie 🎉");
}
function finirCourses(id) {
  const row = listeMagasin(id);
  const panier = new Set(row.params.panier || []);
  const liste = row.params.liste || [];
  const pris = liste.filter((x) => panier.has(x.cle));
  if (!pris.length && liste.length && !confirm("Rien n'est coché. Ranger quand même toute la liste ?")) return;
  feuilleRanger((pris.length ? pris : liste).map((x) => x.ranger), row.id || null);
}
function texteListe(row) {
  const liste = row.params?.liste || [], panier = new Set(row.params?.panier || []);
  return [`Courses du ${dateCourte(row.cree_le || Date.now())}`,
    ...RAYONS.map(([r, ic]) => {
      const items = liste.filter((x) => (x.rayon || "Autres") === r);
      return items.length ? `\n${ic} ${r}\n` + items.map((x) => `${panier.has(x.cle) ? "✓" : "☐"} ${x.nom} : ${x.q}`).join("\n") : "";
    }).filter(Boolean)].join("\n");
}
async function partagerListe(id) {
  const txt = texteListe(listeMagasin(id));
  if (navigator.share) { try { await navigator.share({ title: "Liste de courses", text: txt }); return; } catch (e) { if (e.name === "AbortError") return; } }
  copier(txt, "Liste copiée");
}

async function abandonnerListe(id) {
  if (!confirm("Abandonner cette liste de courses ? Elle disparaîtra aussi de l'autre téléphone.")) return;
  const D = etatDrive();
  if (id) await S.store.deleteDrive(id).catch(() => {});
  if (D.etape === 4 && (!id || D.driveId === id)) { const params = D.params; S.drive = { ...nouveauDrive(), params }; sauverDrive(); }
  S.magasinId = null; toast("Liste abandonnée"); await charger(); scrollTo(0, 0);
}

// Listes en cours visibles sur les deux téléphones (sauf celle que ce téléphone affiche déjà)
function sectionMagasinsEnCours(D) {
  const ds = (S.drives || []).filter((d) => d.statut !== "range" && d.params?.liste && !(D.etape === 4 && d.id === D.driveId));
  if (!ds.length) return "";
  return `<section class="groupe"><h2>Courses à faire</h2><ul class="liste historique">${ds.map((d) => {
    const panier = new Set(d.params.panier || []), nb = d.params.liste.length, pris = d.params.liste.filter((x) => panier.has(x.cle)).length;
    return `<li><button class="histo" data-magasin="${d.id}">
      <span class="nom">🛒 Liste du ${dateCourte(d.cree_le)}</span>
      <span class="meta">${nb} article${nb > 1 ? "s" : ""}, ${pris} dans le caddie${d.cout_estime != null ? `, ≈ ${euros(+d.cout_estime)}` : ""}</span>
    </button></li>`; }).join("")}</ul></section>`;
}

function sectionHistorique() {
  const ds = S.drives || [];
  if (!ds.length) return "";
  return `<section class="groupe"><h2>Dernières semaines</h2>
    <ul class="liste historique">${ds.slice(0, 10).map((d) => {
      const n = (d.recettes || []).length, faits = n - restantes(d).length;
      return `<li><button class="histo" data-histo="${d.id}">
        <span class="nom">${d.params?.liste ? "Courses" : "Drive"} du ${dateCourte(d.cree_le)}</span>
        <span class="meta">${n} repas, ${faits} cuisiné${faits > 1 ? "s" : ""}${d.cout_estime != null ? `, ≈ ${euros(+d.cout_estime)}` : ""}</span>
        <span class="tag ${d.statut === "range" ? "tag-ok" : "tag-date"}">${d.statut === "range" ? "Courses rangées" : "Courses à récupérer"}</span>
      </button></li>`; }).join("")}</ul></section>`;
}

function feuilleDrive(id) {
  const d = (S.drives || []).find((x) => x.id === id);
  if (!d) return;
  const aCocher = [...(d.cuisinees || [])]; // les premières occurrences de chaque recette sont les cuisinées
  const lignes = (d.recettes || []).map((rid) => {
    const r = S.recettes.find((x) => x.id === rid);
    const k = aCocher.indexOf(rid), fait = k >= 0;
    if (fait) aCocher.splice(k, 1);
    return r ? `<li><button type="button" class="choix-ligne ${fait ? "fait" : ""}" data-voir="${r.id}">
      <span class="nom">${fait ? "✓ " : ""}${esc(r.nom)}</span><span class="meta">${metaRecette(r)}${fait ? ", cuisinée" : ""}</span></button></li>` : "";
  }).join("");
  const { sh, fermer } = ouvrirFeuille(`
    <form class="form">
      <div class="feuille-tete"><h2>${d.params?.liste ? "Courses" : "Drive"} du ${dateCourte(d.cree_le)}</h2><button type="button" class="lien" data-fermer>Fermer</button></div>
      <p class="discret sans-marge">${d.statut === "range" ? `Courses rangées le ${dateCourte(d.range_le || d.cree_le)}` : "Courses pas encore rangées"}${d.cout_estime != null ? `, estimation ${euros(+d.cout_estime)}` : ""}.</p>
      <ul class="choix">${lignes}</ul>
      ${d.texte ? `<button type="button" class="btn btn-sec" data-copier-drive>Copier à nouveau la demande</button>` : ""}
      <button type="button" class="btn btn-danger" data-supprimer>Supprimer de l'historique</button>
    </form>`, async () => "garder",
    async () => { if (!confirm("Supprimer ce drive de l'historique ?")) return false; await S.store.deleteDrive(d.id); toast("Drive supprimé"); return true; });
  sh.querySelectorAll("[data-voir]").forEach((b) => (b.onclick = () => feuilleRecette(S.recettes.find((r) => r.id === b.dataset.voir))));
  const c = $("[data-copier-drive]", sh); if (c) c.onclick = () => copier(d.texte, "Demande copiée");
}

// ---------- Onglet Réglages ----------
function vueReglages() {
  const f = S.foyer;
  const notifEtat = !("Notification" in window) ? "indispo" : Notification.permission;
  return `
  <header class="entete"><h1>Réglages</h1></header>
  ${S.store.mode === "supabase" ? `
  <section class="groupe"><h2>Partager avec ta copine</h2>
    <p class="discret">Elle installe l'appli, crée son compte, puis choisit « Rejoindre le foyer » avec ce code :</p>
    <p class="code-invit">${esc(f.code_invit)}</p>
  </section>` : `
  <section class="groupe"><h2>Mode démo</h2>
    <p class="discret">Les données restent sur ce téléphone. Pour partager le stock, renseigne Supabase dans <code>config.js</code> (voir le guide d'installation).</p>
  </section>`}

  <section class="groupe"><h2>Emplacements</h2>
    <ul class="liste">${S.emplacements.map((e) => `
      <li class="ligne-emp t-${e.type}"><span>${e.icone} ${esc(e.nom)}</span>
        <button class="lien" data-emp="${e.id}">Modifier</button></li>`).join("")}
    </ul>
    <button class="btn btn-sec" data-emp="nouveau">Ajouter un emplacement</button>
  </section>

  <section class="groupe"><h2>Préférences pour les drives</h2>
    <form id="f-prefs" class="form">
      <div class="duo">
        <label>Personnes<input name="nb_personnes" type="number" min="1" value="${f.nb_personnes}"></label>
        <label>Budget (€)<input name="budget_drive" type="number" min="5" value="${+f.budget_drive}"></label>
      </div>
      <label>Aliments refusés<input name="aliments_refuses" value="${esc((f.aliments_refuses || []).join(", "))}" placeholder="ex : champignons, olives"></label>
      <button class="btn">Enregistrer les préférences</button>
    </form>
  </section>

  <section class="groupe"><h2>Alertes</h2>
    ${notifEtat === "granted" ? `<p class="discret">Alertes activées : une notification apparaît quand un produit passe sous son seuil, et le nombre d'alertes s'affiche sur l'icône.</p>`
      : notifEtat === "denied" ? `<p class="discret">Les notifications sont bloquées. Réactive-les dans Réglages iPhone › Notifications › Stock.</p>`
      : notifEtat === "indispo" ? `<p class="discret">Pour recevoir les alertes, ajoute d'abord l'appli à l'écran d'accueil depuis Safari (bouton Partager › Sur l'écran d'accueil).</p>`
      : `<button class="btn btn-sec" id="btn-notif">Activer les alertes</button>`}
  </section>

  <section class="groupe"><h2>Compte</h2>
    <p class="discret">${esc(S.user?.email ?? "")}</p>
    <button class="btn btn-danger" id="btn-deco">${S.store.mode === "demo" ? "Réinitialiser la démo" : "Se déconnecter"}</button>
  </section>`;
}

// ------------------------------------------------------------------
//  Événements
// ------------------------------------------------------------------
function brancher() {
  const app = $("#app");
  app.onclick = async (ev) => {
    const t = ev.target.closest("button, a");
    if (!t) return;
    if (t.dataset.onglet) { S.onglet = t.dataset.onglet; rendre(); scrollTo(0, 0); return; }
    if (t.dataset.filtre) { S.filtre = t.dataset.filtre; rendre(); return; }
    if (t.dataset.filtreRecette) { S.filtreRecette = t.dataset.filtreRecette; rendre(); return; }
    if (t.dataset.drive) return actionDrive(t.dataset.drive, t.dataset.i);
    if (t.dataset.fait) { const [d, rid] = t.dataset.fait.split("|"); await marquerCuisinee(rid, d); toast("Recette marquée comme cuisinée"); return charger(); }
    if (t.dataset.histo) return feuilleDrive(t.dataset.histo);
    if (t.dataset.cuisiner) {
      const [did, rid] = t.dataset.cuisiner.split("|"), r = S.recettes.find((x) => x.id === rid);
      return r && ouvrirCuisine(r, portionsDrive(r, (S.drives || []).find((d) => d.id === did)), did);
    }
    if (t.dataset.magasin) { S.magasinId = t.dataset.magasin; rendre(); scrollTo(0, 0); return; }
    if ("magasinFermer" in t.dataset) { S.magasinId = null; rendre(); scrollTo(0, 0); return; }
    if ("partager" in t.dataset) return partagerListe(t.dataset.partager);
    if ("finCourses" in t.dataset) return finirCourses(t.dataset.finCourses);
    if ("abandon" in t.dataset) return abandonnerListe(t.dataset.abandon);
    if (t.dataset.delta) return changerQuantite(t.dataset.id, +t.dataset.delta);
    if (t.dataset.edit) return feuilleProduit(S.produits.find((p) => p.id === t.dataset.edit));
    if (t.dataset.emp) return feuilleEmplacement(t.dataset.emp === "nouveau" ? null : S.emplacements.find((e) => e.id === t.dataset.emp));
    if (t.id === "btn-ajout" || t.id === "btn-ajout-vide") return feuilleProduit(null);
    if (t.dataset.recette) return feuilleRecette(S.recettes.find((r) => r.id === t.dataset.recette));
    if (t.id === "btn-ajout-recette") return feuilleEditionRecette(null);
    if (t.id === "btn-deco") return S.store.signOut();
    if (t.id === "btn-notif") { await Notification.requestPermission(); rendre(); return; }
    if (t.id === "btn-copier-liste") {
      const txt = S.produits.filter(estBas).map((p) => `- ${p.nom}`).join("\n");
      return copier(txt, "Liste copiée");
    }
  };
  const rr = $("#recherche-recette");
  if (rr) rr.oninput = debounce(() => { S.rechercheRecette = rr.value; const pos = rr.selectionStart; rendre(); const n = $("#recherche-recette"); n.focus(); n.setSelectionRange(pos, pos); }, 300);
  const r = $("#recherche");
  if (r) r.oninput = debounce(() => { S.recherche = r.value; $("#liste-stock").innerHTML = listeStock(); }, 120);

  const fd = $("#f-drive");
  if (fd) fd.onsubmit = (ev) => { ev.preventDefault(); lancerSelection(new FormData(fd)); };
  app.onchange = (ev) => {
    const cad = ev.target.closest("input[data-caddie]");
    if (cad) return cocherCaddie(cad);
    const f = ev.target.closest("input[data-force]");
    if (f) {
      const D = etatDrive(), k = f.dataset.force;
      D.forces = f.checked ? [...new Set([...D.forces, k])] : D.forces.filter((x) => x !== k);
      sauverDrive(); rendre(); return;
    }
    const c = ev.target.closest("input[data-article]");
    if (!c) return;
    const D = etatDrive(), k = c.dataset.article;
    D.decoches = c.checked ? D.decoches.filter((x) => x !== k) : [...new Set([...D.decoches, k])];
    sauverDrive(); c.closest("li").classList.toggle("decoche", !c.checked);
  };

  const fp = $("#f-prefs");
  if (fp) fp.onsubmit = async (ev) => {
    ev.preventDefault(); const d = new FormData(fp);
    S.foyer = await S.store.updateFoyer({
      nb_personnes: +d.get("nb_personnes"), budget_drive: +d.get("budget_drive"),
      aliments_refuses: d.get("aliments_refuses").split(",").map((s) => s.trim()).filter(Boolean),
    });
    toast("Préférences enregistrées");
  };
}

async function changerQuantite(id, sens) {
  const p = S.produits.find((x) => x.id === id);
  if (!p) return;
  const q = Math.max(0, +(+p.quantite + sens * pas(p.unite)).toFixed(2));
  p.quantite = q;           // mise à jour immédiate à l'écran
  CACHE.clear();
  verifierAlertes(); rendre();
  navigator.vibrate?.(8);
  try { await S.store.setQuantite(id, q); } catch (e) { toast(e.message); charger(); }
}

async function copier(txt, msg) {
  try { await navigator.clipboard.writeText(txt); toast(msg); }
  catch { prompt("Copie ce texte :", txt); }
}

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2600);
}

// ------------------------------------------------------------------
//  Feuilles (ajout / modification)
// ------------------------------------------------------------------
function ouvrirFeuille(html, onSubmit, onDelete) {
  const sh = $("#sheet"), bd = $("#sheet-backdrop");
  sh.innerHTML = `<div class="poignee" aria-hidden="true"></div>${html}`;
  sh.hidden = bd.hidden = false;
  requestAnimationFrame(() => sh.classList.add("ouverte"));
  const fermer = () => { sh.classList.remove("ouverte"); setTimeout(() => (sh.hidden = bd.hidden = true), 200); };
  bd.onclick = fermer;
  $("[data-fermer]", sh).onclick = fermer;
  $("form", sh).onsubmit = async (ev) => {
    ev.preventDefault();
    try { if ((await onSubmit(new FormData(ev.target), ev.submitter)) === "garder") return; fermer(); await charger(); } catch (e) { toast(e.message); }
  };
  const del = $("[data-supprimer]", sh);
  if (del) del.onclick = async () => { try { if (await onDelete()) { fermer(); await charger(); } } catch (e) { toast(e.message); } };
  const premier = $("input:not([data-pas-focus])", sh); if (premier && !premier.value) setTimeout(() => premier.focus(), 220);
  sh.scrollTop = 0;
  return { sh, fermer };
}

function feuilleProduit(p) {
  const n = !p;
  p = p || { nom: "", categorie: "Autre", quantite: 1, unite: "pièce", seuil_min: 0, toujours_stock: false, peremption: "",
    emplacement_id: S.filtre !== "tout" ? S.filtre : S.emplacements[0]?.id };
  ouvrirFeuille(`
    <form class="form">
      <div class="feuille-tete"><h2>${n ? "Ajouter un produit" : "Modifier le produit"}</h2><button type="button" class="lien" data-fermer>Fermer</button></div>
      <label>Nom<input name="nom" required value="${esc(p.nom)}" placeholder="ex : Yaourts nature" autocomplete="off"></label>
      <label>Emplacement<select name="emplacement_id">${S.emplacements.map((e) => `<option value="${e.id}" ${e.id === p.emplacement_id ? "selected" : ""}>${e.icone} ${esc(e.nom)}</option>`).join("")}</select></label>
      <label>Catégorie<select name="categorie">${CATEGORIES.map((c) => `<option ${c === p.categorie ? "selected" : ""}>${c}</option>`).join("")}</select></label>
      <div class="duo">
        <label>Quantité<input name="quantite" type="number" step="any" min="0" value="${+p.quantite}" inputmode="decimal"></label>
        <label>Unité<select name="unite">${UNITES.map((u) => `<option ${u === p.unite ? "selected" : ""}>${u}</option>`).join("")}</select></label>
      </div>
      <label class="interrupteur"><input type="checkbox" name="toujours_stock" ${p.toujours_stock ? "checked" : ""}>
        <span>Toujours en avoir<small>Alerte quand la quantité descend au seuil</small></span></label>
      <label class="champ-seuil"><span>Seuil d'alerte <small>alerte à partir de cette quantité</small></span><input name="seuil_min" type="number" step="any" min="0" value="${+p.seuil_min}" inputmode="decimal"></label>
      <label><span>À consommer avant <small>facultatif</small></span><input name="peremption" type="date" value="${p.peremption || ""}"></label>
      <button class="btn">${n ? "Ajouter au stock" : "Enregistrer"}</button>
      ${n ? "" : `<button type="button" class="btn btn-danger" data-supprimer>Supprimer le produit</button>`}
    </form>`,
    async (d) => S.store.saveProduit({
      ...(n ? {} : { id: p.id }),
      nom: d.get("nom").trim(), emplacement_id: d.get("emplacement_id") || null, categorie: d.get("categorie"),
      quantite: +d.get("quantite") || 0, unite: d.get("unite"), seuil_min: +d.get("seuil_min") || 0,
      toujours_stock: d.get("toujours_stock") === "on", peremption: d.get("peremption") || null,
    }),
    async () => { if (!confirm(`Supprimer « ${p.nom} » ?`)) return false; await S.store.deleteProduit(p.id); toast("Produit supprimé"); return true; });
}

function feuilleEmplacement(e) {
  const n = !e;
  e = e || { nom: "", type: "placard", icone: "📦" };
  ouvrirFeuille(`
    <form class="form">
      <div class="feuille-tete"><h2>${n ? "Ajouter un emplacement" : "Modifier l'emplacement"}</h2><button type="button" class="lien" data-fermer>Fermer</button></div>
      <label>Nom<input name="nom" required value="${esc(e.nom)}" placeholder="ex : Cellier"></label>
      <label>Type<select name="type">${Object.entries(TYPES).map(([k, v]) => `<option value="${k}" ${k === e.type ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      <fieldset class="icones"><legend>Icône</legend>${ICONES.map((i) => `<label><input type="radio" name="icone" value="${i}" ${i === e.icone ? "checked" : ""}><span>${i}</span></label>`).join("")}</fieldset>
      <button class="btn">${n ? "Ajouter l'emplacement" : "Enregistrer"}</button>
      ${n ? "" : `<button type="button" class="btn btn-danger" data-supprimer>Supprimer l'emplacement</button>`}
    </form>`,
    async (d) => S.store.saveEmplacement({ ...(n ? {} : { id: e.id }), nom: d.get("nom").trim(), type: d.get("type"), icone: d.get("icone") || "📦" }),
    async () => {
      const nb = S.produits.filter((p) => p.emplacement_id === e.id).length;
      if (!confirm(`Supprimer « ${e.nom} » ?${nb ? ` Ses ${nb} produits resteront dans le stock, sans emplacement.` : ""}`)) return false;
      await S.store.deleteEmplacement(e.id); if (S.filtre === e.id) S.filtre = "tout"; return true;
    });
}

// ------------------------------------------------------------------
//  Recettes
// ------------------------------------------------------------------
const norm = (t) => String(t ?? "").toLowerCase().replace(/œ/g, "oe").normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).map((m) => (m.length > 3 ? m.replace(/[sx]$/, "") : m)).join(" ");
const UNITES_RECETTE = { g: "g", gr: "g", gramme: "g", grammes: "g", kg: "kg", ml: "mL", cl: "cl", l: "L", litre: "L", litres: "L",
  piece: "pièce", pieces: "pièce", "pièce": "pièce", "pièces": "pièce", paquet: "paquet", paquets: "paquet", boite: "boîte", boites: "boîte",
  "boîte": "boîte", "boîtes": "boîte", pot: "pot", pots: "pot", sachet: "sachet", sachets: "sachet", bouteille: "bouteille", bouteilles: "bouteille",
  tranche: "tranche", tranches: "tranche", gousse: "gousse", gousses: "gousse", cs: "c. à s.", cc: "c. à c." };

// Convertit une quantité d'une unité vers une autre (null si impossible)
function convertir(q, de, vers) {
  if (q == null) return null;
  if ((de || "pièce") === (vers || "pièce")) return +q;
  const base = { g: ["g", 1], kg: ["g", 1000], mL: ["mL", 1], cl: ["mL", 10], L: ["mL", 1000] };
  const a = base[de], b = base[vers];
  return a && b && a[0] === b[0] ? (q * a[1]) / b[1] : null;
}

const MOTS_VIDES = new Set(["de", "du", "des", "d", "au", "aux", "a", "la", "le", "les", "l", "en", "et", "g", "cl", "ml", "kg"]);
// Mots qui indiquent un produit transformé : « Tomates » ne doit pas trouver « Concentré de tomates »
const MOTS_TRANSFO = new Set(["concentre", "sauce", "jus", "puree", "soupe", "coulis", "frito", "gamelle", "friand", "chip", "ketchup", "mayonnaise", "avec", "veloute", "pizza", "gateau", "biscuit"]);
// Synonymes simples : « Steaks hachés » = « Viande hachée »
const SYNONYMES = { steak: "viande", hachee: "hache" };
const MOTS_CACHE = new Map();
const mots = (t) => {
  let r = MOTS_CACHE.get(t);
  if (!r) { r = norm(t).split(" ").filter((m) => m && !MOTS_VIDES.has(m) && !/^\d+$/.test(m)).map((m) => SYNONYMES[m] || m); MOTS_CACHE.set(t, r); }
  return r;
};

// Tous les produits du stock qui correspondent à un ingrédient, du plus proche au moins proche
function produitsPour(ing) {
  const cle = "pp|" + (ing.produit_id || "") + "|" + ing.nom;
  if (!CACHE.has(cle)) CACHE.set(cle, produitsPourSansCache(ing));
  return CACHE.get(cle);
}
function produitsPourSansCache(ing) {
  const lie = ing.produit_id && S.produits.find((p) => p.id === ing.produit_id);
  const mi = mots(ing.nom);
  if (!mi.length) return lie ? [lie] : [];
  const res = [];
  for (const p of S.produits) {
    if (lie && p.id === lie.id) continue;
    const mp = mots(p.nom);
    if (!mp.length) continue;
    const inclus = (a, b) => a.every((m) => b.includes(m));
    let ok = false;
    if (inclus(mi, mp)) ok = !mp.some((m) => MOTS_TRANSFO.has(m) && !mi.includes(m));       // « Thon » -> « Thon au naturel »
    else if (inclus(mp, mi)) ok = mp[0] === mi[0] && !mp.some((m) => MOTS_TRANSFO.has(m));  // « Pâtes complètes » -> « Pâtes »
    if (ok) res.push({ p, ecart: Math.abs(mp.length - mi.length) });
  }
  res.sort((a, b) => (+b.p.quantite > 0) - (+a.p.quantite > 0) || a.ecart - b.ecart);
  return [...(lie ? [lie] : []), ...res.map((x) => x.p)];
}
const produitPour = (ing) => produitsPour(ing)[0] || null;

// Quantité disponible en stock pour un ingrédient, dans l'unité de l'ingrédient
// (null = en stock mais quantité non comparable, ex. « 1 sachet » face à « 150 g »)
function dispoPour(ing) {
  const ps = produitsPour(ing).filter((p) => +p.quantite > 0);
  if (!ps.length) return { q: 0, ps };
  let total = 0, comparable = false;
  for (const p of ps) { const c = convertir(+p.quantite, p.unite, ing.unite); if (c != null) { total += c; comparable = true; } }
  return { q: comparable ? total : null, ps };
}

// État d'un ingrédient : ok | peu | manque
function etatIngredient(ing, facteur = 1) {
  const { q, ps } = dispoPour(ing);
  const p = ps[0] || produitPour(ing);
  if (!ps.length) return { etat: "manque", p };
  if (q == null || ing.quantite == null) return { etat: "ok", p };
  return { etat: q >= ing.quantite * facteur - 1e-9 ? "ok" : "peu", p, dispo: q };
}

function bilanRecette(r, facteur = 1) {
  // Les ingrédients sans quantité (sel, poivre, huile…) ne bloquent pas une recette
  const etats = r.ingredients.filter((i) => i.quantite != null).map((i) => ({ i, ...etatIngredient(i, facteur) }));
  const ok = etats.filter((e) => e.etat === "ok").length;
  return { etats, ok, total: etats.length, manquants: etats.filter((e) => e.etat !== "ok") };
}

function vueRecettes() {
  if (S.recettesErreur) return `
    <header class="entete"><h1>Recettes</h1></header>
    <div class="vide"><p>Les recettes ne sont pas encore activées dans la base de données. Relance le fichier <b>supabase/schema.sql</b> dans le SQL Editor de Supabase, puis rouvre l'appli.</p></div>`;
  const q = norm(S.rechercheRecette);
  const liste = S.recettes.filter((r) => (S.filtreRecette === "tout" || (r.tags || []).includes(S.filtreRecette)) && (!q || norm(r.nom).includes(q) || r.ingredients.some((i) => norm(i.nom).includes(q))))
    .map((r) => ({ r, b: bilanRecette(r) }))
    .sort((x, y) => (y.b.ok / (y.b.total || 1)) - (x.b.ok / (x.b.total || 1)) || x.r.nom.localeCompare(y.r.nom, "fr"));
  const faisables = liste.filter((x) => x.b.total && x.b.ok === x.b.total);
  const autres = liste.filter((x) => !(x.b.total && x.b.ok === x.b.total));
  const carte = ({ r, b }) => `
    <li><button class="recette" data-recette="${r.id}">
      <span class="nom">${esc(r.nom)}</span>
      <span class="meta">${metaRecette(r)}</span>
      <span class="dispo">${b.total ? (b.ok === b.total ? `<span class="tag tag-ok">Tout est en stock</span>`
        : `<span class="manque">Manque : ${b.manquants.map((m) => esc(m.i.nom.toLowerCase())).join(", ")}</span>`) : ""}</span>
      ${b.total ? `<span class="jauge" style="--pc:${Math.round((b.ok / b.total) * 100)}%" aria-label="${b.ok} ingrédients sur ${b.total} en stock"></span>` : ""}
    </button></li>`;
  return `
  <header class="entete entete-action">
    <div><h1>Recettes</h1><p class="compte">${S.recettes.length} recette${S.recettes.length > 1 ? "s" : ""}, triées selon ce que vous avez</p></div>
    <button class="btn-ajout" id="btn-ajout-recette">${icPlus}<span>Ajouter</span></button>
  </header>
  ${sectionACuisiner()}
  <div class="filtres">${[["tout", "Toutes"], ...TAGS].map(([k, v]) => `<button class="puce ${S.filtreRecette === k ? "active" : ""}" data-filtre-recette="${k}">${v}</button>`).join("")}</div>
  <label class="recherche">${icLoupe}<input id="recherche-recette" type="search" placeholder="Chercher une recette ou un ingrédient" value="${esc(S.rechercheRecette)}" aria-label="Chercher une recette"></label>
  ${!liste.length ? `<div class="vide"><p>${S.recettes.length ? "Aucune recette ne correspond." : "Aucune recette pour l'instant. Ajoute les tiennes avec le bouton Ajouter."}</p></div>` : ""}
  ${faisables.length ? `<section class="groupe"><h2>Faisables avec le stock</h2><ul class="liste-recettes">${faisables.map(carte).join("")}</ul></section>` : ""}
  ${autres.length ? `<section class="groupe"><h2>${faisables.length ? "Il manque quelque chose" : "Toutes les recettes"}</h2><ul class="liste-recettes">${autres.map(carte).join("")}</ul></section>` : ""}`;
}

const TAGS = [["gamelle", "Gamelle"], ["rapide", "Rapide"], ["végé", "Végé"], ["poisson", "Poisson"], ["volaille", "Volaille"], ["viande", "Viande"]];
const metaRecette = (r) => [r.temps_min ? `${r.temps_min} min` : "", ...(r.tags || []).filter((t) => t !== "healthy").map((t) => (TAGS.find((x) => x[0] === t) || [, t])[1])].filter(Boolean).join(", ");

function ligneIngredient(ing, facteur) {
  const { etat, p } = etatIngredient(ing, facteur);
  const q = ing.quantite == null ? "" : `${fmtQ(+(ing.quantite * facteur).toFixed(2))} ${ing.unite && ing.unite !== "pièce" ? esc(ing.unite) : ""}`;
  if (ing.quantite == null && etat === "manque") return `<li class="ing ing-base"><span class="point" aria-hidden="true"></span><span class="ing-nom">${esc(ing.nom)}</span><small>Basique, non suivi</small></li>`;
  const info = etat === "manque" ? "Pas en stock" : `${etat === "peu" ? "Pas assez" : "En stock"} : ${esc(p.nom)}, ${fmtQ(p.quantite)} ${esc(p.unite)}`;
  return `<li class="ing ing-${etat}"><span class="point" aria-hidden="true"></span><span class="ing-nom"><b>${q.trim()}</b> ${esc(ing.nom)}</span><small>${info}</small></li>`;
}

function feuilleRecette(r, portions = r.portions) {
  const f = portions / r.portions;
  const etapes = (r.etapes || "").split("\n").map((e) => e.trim()).filter(Boolean);
  const { sh } = ouvrirFeuille(`
    <form class="form">
      <div class="feuille-tete"><h2>${esc(r.nom)}</h2><button type="button" class="lien" data-fermer>Fermer</button></div>
      <p class="discret sans-marge">${[r.temps_min ? `${r.temps_min} min` : "", r.nb_fois ? `cuisinée ${r.nb_fois} fois, la dernière le ${new Date(r.derniere_fois).toLocaleDateString("fr-FR")}` : "jamais cuisinée"].filter(Boolean).join(", ")}</p>
      <div class="portions"><span>Portions</span>
        <div class="compteur"><button type="button" data-portions="-1" aria-label="Moins de portions">−</button><output><b>${portions}</b></output><button type="button" data-portions="1" aria-label="Plus de portions">+</button></div>
      </div>
      <h3>Ingrédients</h3>
      <ul class="ingredients">${r.ingredients.map((i) => ligneIngredient(i, f)).join("")}</ul>
      ${etapes.length ? `<h3>Préparation</h3><ol class="etapes">${etapes.map((e) => `<li>${esc(e)}</li>`).join("")}</ol>` : ""}
      ${etapes.length ? `<button type="button" class="btn" data-pas-a-pas>Cuisiner pas à pas</button>` : ""}
      <button class="btn ${etapes.length ? "btn-sec" : ""}">J'ai cuisiné cette recette</button>
      <button type="button" class="btn btn-sec" data-modifier>Modifier la recette</button>
      <button type="button" class="btn btn-danger" data-supprimer>Supprimer la recette</button>
    </form>`,
    async () => { feuilleCuisine(r, portions); return "garder"; },
    async () => { if (!confirm(`Supprimer la recette « ${r.nom} » ?`)) return false; await S.store.deleteRecette(r.id); toast("Recette supprimée"); return true; });
  sh.querySelectorAll("[data-portions]").forEach((b) => (b.onclick = () => feuilleRecette(r, Math.max(1, portions + +b.dataset.portions))));
  $("[data-modifier]", sh).onclick = () => feuilleEditionRecette(r);
  const pap = $("[data-pas-a-pas]", sh); if (pap) pap.onclick = () => ouvrirCuisine(r, portions);
}

// ------------------------------------------------------------------
//  Mode cuisine pas à pas (comme les fiches HelloFresh) : mise en place, une étape par écran, minuteurs
// ------------------------------------------------------------------
// Durées repérées dans une étape : « 12 min », « 3 à 4 min », « 1 h »
function dureesEtape(txt) {
  const res = [];
  for (const m of String(txt).matchAll(/(\d+)\s*(?:(?:à|a|-)\s*(\d+)\s*)?(min(?:utes?)?|h(?:eures?)?)(?![a-z])/gi)) {
    const v = +(m[2] || m[1]) * (m[3][0].toLowerCase() === "h" ? 60 : 1);
    if (v > 0 && v <= 600 && !res.includes(v)) res.push(v);
  }
  return res;
}
// Ingrédients cités dans une étape
function ingredientsEtape(r, txt) {
  const t = " " + norm(txt) + " ";
  return r.ingredients.filter((i) => mots(i.nom).some((m) => m.length > 2 && t.includes(" " + m + " ")));
}
const qteIng = (i, f) => (i.quantite == null ? "" : qte(+(i.quantite * f).toFixed(2), i.unite));

function ouvrirCuisine(r, portions = r.portions, driveId = null) {
  $("#sheet").classList.remove("ouverte"); $("#sheet").hidden = $("#sheet-backdrop").hidden = true;
  const etapes = (r.etapes || "").split("\n").map((e) => e.trim()).filter(Boolean);
  S.cuisine = { r, portions, driveId, etapes, i: 0, sortis: new Set() };
  S.minuteurs ??= [];
  document.body.classList.add("cuisine-ouverte");
  garderEcranAllume();
  rendreCuisine();
}
async function garderEcranAllume() {
  try { if (S.cuisine && navigator.wakeLock && !S.wake) { S.wake = await navigator.wakeLock.request("screen"); S.wake.addEventListener?.("release", () => (S.wake = null)); } } catch {}
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && S.cuisine) garderEcranAllume(); });

function fermerCuisine(force = false) {
  if (!force && S.minuteurs?.some((m) => !m.fini) && !confirm("Un minuteur tourne encore. Fermer quand même ?")) return false;
  S.minuteurs = []; S.cuisine = null;
  S.wake?.release?.().catch(() => {}); S.wake = null;
  $("#cuisine").hidden = true; $("#cuisine").innerHTML = "";
  document.body.classList.remove("cuisine-ouverte");
  return true;
}

function rendreCuisine() {
  const C = S.cuisine, el = $("#cuisine");
  if (!C) return;
  const { r, etapes, portions } = C, f = portions / r.portions, n = etapes.length, fin = C.i > n;
  const chiffres = r.ingredients.filter((i) => i.quantite != null), basiques = r.ingredients.filter((i) => i.quantite == null);
  let corps;
  if (C.i === 0) {
    corps = `
      <p class="cuisine-sur">Avant de commencer</p>
      <h2 class="cuisine-h">Sors tes ingrédients</h2>
      <p class="discret sans-marge">${r.temps_min ? `${r.temps_min} min, ` : ""}${portions} portion${portions > 1 ? "s" : ""}. Coche au fur et à mesure.</p>
      <ul class="liste articles mise-en-place">${chiffres.map((i, k) => {
        const { etat, p } = etatIngredient(i, f);
        return `<li class="article ${C.sortis.has(k) ? "pris" : ""}"><label>
          <input type="checkbox" data-sorti="${k}" ${C.sortis.has(k) ? "checked" : ""}>
          <span class="article-texte"><b>${esc(i.nom)}</b> <span class="article-q">${esc(qteIng(i, f))}</span>
            <small class="${etat === "manque" ? "rouge" : ""}">${etat === "manque" ? "Pas en stock" : p ? [p.nom, S.emplacements.find((e) => e.id === p.emplacement_id)?.nom].filter(Boolean).map(esc).join(", ") : ""}</small></span>
        </label></li>`; }).join("")}</ul>
      ${basiques.length ? `<p class="discret">À portée de main : ${basiques.map((i) => esc(i.nom.toLowerCase())).join(", ")}.</p>` : ""}`;
  } else if (!fin) {
    const txt = etapes[C.i - 1], ings = ingredientsEtape(r, txt), durees = dureesEtape(txt);
    corps = `
      <p class="cuisine-sur">Étape ${C.i} sur ${n}</p>
      <p class="cuisine-etape">${esc(txt)}</p>
      ${ings.length ? `<div class="cuisine-ings">${ings.map((i) => `<span class="puce-ing">${i.quantite != null ? `<b>${esc(qteIng(i, f))}</b> ` : ""}${esc(i.nom.toLowerCase())}</span>`).join("")}</div>` : ""}
      ${durees.map((d) => `<button class="btn btn-sec btn-minuteur" data-minuteur-lancer="${d}">⏱ Lancer un minuteur de ${d >= 60 && d % 60 === 0 ? `${d / 60} h` : `${d} min`}</button>`).join("")}`;
  } else {
    corps = `
      <div class="cuisine-fin"><span aria-hidden="true">🍽️</span>
      <h2 class="cuisine-h">Bon appétit !</h2>
      <p class="discret">Retire du stock ce que tu as utilisé : l'appli garde le compte juste et coche la recette dans ta semaine.</p></div>
      <button class="btn" data-c="stock">Retirer les ingrédients du stock</button>
      <button class="btn btn-sec" data-c="terminer">Terminer sans toucher au stock</button>`;
  }
  el.innerHTML = `
    <div class="cuisine-tete">
      <button class="lien" data-c="fermer">Fermer</button>
      <span class="cuisine-titre">${esc(r.nom)}</span>
    </div>
    <ol class="cuisine-progres" aria-hidden="true">${Array.from({ length: n + 1 }, (_, k) => `<li class="${k < C.i ? "faite" : k === C.i ? "en-cours" : ""}"></li>`).join("")}</ol>
    <div class="cuisine-minuteurs" id="minuteurs">${puceMinuteurs()}</div>
    <div class="cuisine-corps">${corps}</div>
    ${fin ? "" : `<div class="cuisine-bas">
      <button class="btn btn-sec" data-c="prec" ${C.i === 0 ? "disabled" : ""}>Précédent</button>
      <button class="btn" data-c="suiv">${C.i === 0 ? "C'est parti" : C.i === n ? "Terminé" : "Étape suivante"}</button>
    </div>`}`;
  el.hidden = false;
  el.scrollTop = 0;
  el.onclick = async (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    const a = b.dataset.c;
    if (a === "fermer") return fermerCuisine();
    if (a === "prec") { C.i = Math.max(0, C.i - 1); return rendreCuisine(); }
    if (a === "suiv") { C.i = Math.min(n + 1, C.i + 1); navigator.vibrate?.(6); return rendreCuisine(); }
    if (a === "stock") { if (fermerCuisine()) feuilleCuisine(r, portions); return; }
    if (a === "terminer") { if (!fermerCuisine()) return; await marquerCuisinee(r.id, C.driveId); toast("Recette cochée dans ta semaine"); return charger(); }
    if (b.dataset.minuteurLancer) return lancerMinuteur(+b.dataset.minuteurLancer, etapes[C.i - 1]);
    if (b.dataset.minuteur) return arreterMinuteur(b.dataset.minuteur);
  };
  el.onchange = (ev) => {
    const k = ev.target.dataset.sorti;
    if (k == null) return;
    ev.target.checked ? C.sortis.add(+k) : C.sortis.delete(+k);
    ev.target.closest("li").classList.toggle("pris", ev.target.checked);
  };
}

// ---------- Minuteurs ----------
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
function puceMinuteurs() {
  return (S.minuteurs || []).map((m) => {
    const reste = Math.max(0, Math.round((m.fin - Date.now()) / 1000));
    return `<button class="minuteur ${m.fini ? "sonne" : ""}" data-minuteur="${m.id}" aria-label="${m.fini ? "Minuteur terminé, toucher pour l'enlever" : "Minuteur, toucher pour l'arrêter"}">
      <span>${esc(m.label)}</span><b>${m.fini ? "Terminé" : mmss(reste)}</b></button>`;
  }).join("");
}
function lancerMinuteur(min, etape) {
  try { S.audio ??= new (window.AudioContext || window.webkitAudioContext)(); S.audio.resume(); } catch {} // débloque le son sur iPhone
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {});
  const label = String(etape).replace(/[.,;:].*$/, "").slice(0, 26) || `${min} min`;
  S.minuteurs.push({ id: String(Date.now()), label, fin: Date.now() + min * 60000, fini: false });
  clearInterval(S.tic); S.tic = setInterval(ticMinuteurs, 1000);
  ticMinuteurs();
  toast(`Minuteur lancé : ${min} min`);
}
function arreterMinuteur(id) {
  const m = S.minuteurs.find((x) => x.id === id);
  if (m && !m.fini && !confirm("Arrêter ce minuteur ?")) return;
  S.minuteurs = S.minuteurs.filter((x) => x.id !== id);
  ticMinuteurs();
}
function ticMinuteurs() {
  for (const m of S.minuteurs || []) if (!m.fini && Date.now() >= m.fin) { m.fini = true; sonner(m); }
  const z = $("#minuteurs"); if (z) z.innerHTML = puceMinuteurs();
  if (!(S.minuteurs || []).some((m) => !m.fini)) clearInterval(S.tic);
}
function sonner(m) {
  navigator.vibrate?.([400, 150, 400, 150, 400]);
  try {
    const ctx = S.audio;
    if (ctx) for (let k = 0; k < 3; k++) {
      const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + k * 0.45;
      o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.4, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.start(t); o.stop(t + 0.36);
    }
  } catch {}
  if ("Notification" in window && Notification.permission === "granted")
    navigator.serviceWorker?.ready.then((reg) => reg.showNotification("Minuteur terminé", { body: m.label, tag: "minuteur-" + m.id, icon: "icons/icon-192.png" })).catch(() => {});
  toast(`⏱ ${m.label} : c'est prêt`);
}

// Après avoir cuisiné : on propose quoi retirer du stock, modifiable
function feuilleCuisine(r, portions) {
  const f = portions / r.portions;
  const produitsTries = [...S.produits].sort((a, b) => a.nom.localeCompare(b.nom, "fr"));
  const suggestion = (ing, p) => {
    if (!p) return 0;
    const q = convertir(ing.quantite == null ? null : ing.quantite * f, ing.unite, p.unite);
    return q == null ? 0 : Math.min(+p.quantite, +q.toFixed(2));
  };
  const lignes = r.ingredients.map((ing, n) => {
    const p = produitPour(ing);
    return `
    <li class="retrait" data-n="${n}">
      <div class="retrait-tete"><b>${esc(ing.nom)}</b>${ing.quantite != null ? `<small>recette : ${fmtQ(+(ing.quantite * f).toFixed(2))} ${esc(ing.unite || "")}</small>` : ""}</div>
      <div class="retrait-champs">
        <select name="produit-${n}" aria-label="Produit du stock pour ${esc(ing.nom)}">
          <option value="">Pas dans le stock</option>
          ${produitsTries.map((x) => `<option value="${x.id}" ${p?.id === x.id ? "selected" : ""}>${esc(x.nom)} (${fmtQ(x.quantite)} ${esc(x.unite)})</option>`).join("")}
        </select>
        <label class="retrait-q"><input name="retrait-${n}" type="number" step="any" min="0" value="${suggestion(ing, p)}" inputmode="decimal" data-pas-focus aria-label="Quantité à retirer"><span>${esc(p?.unite ?? "")}</span></label>
      </div>
    </li>`;
  }).join("");
  const { sh } = ouvrirFeuille(`
    <form class="form">
      <div class="feuille-tete"><h2>Retirer du stock</h2><button type="button" class="lien" data-fermer>Annuler</button></div>
      <p class="discret sans-marge">${esc(r.nom)}, ${portions} portion${portions > 1 ? "s" : ""}. Vérifie les quantités utilisées : elles seront retirées du stock.</p>
      <ul class="retraits">${lignes}</ul>
      <button class="btn">Retirer du stock</button>
    </form>`,
    async (d) => {
      const retraits = r.ingredients.map((ing, n) => ({ ingredient_id: ing.id, produit_id: d.get(`produit-${n}`), retrait: +d.get(`retrait-${n}`) || 0 }))
        .filter((t) => t.produit_id);
      await S.store.cuisiner(r.id, retraits);
      await marquerCuisinee(r.id);
      const n = retraits.filter((t) => t.retrait > 0).length;
      toast(n ? `Stock mis à jour : ${n} produit${n > 1 ? "s" : ""}` : "Recette notée comme cuisinée");
    });
  sh.querySelectorAll("select[name^=produit-]").forEach((sel) => (sel.onchange = () => {
    const n = sel.name.split("-")[1], ing = r.ingredients[n], p = S.produits.find((x) => x.id === sel.value);
    const li = sel.closest(".retrait");
    $("input", li).value = suggestion(ing, p);
    $(".retrait-q span", li).textContent = p?.unite ?? "";
  }));
}

// Texte « 250 g pâtes » <-> ingrédient
function lireIngredient(ligne) {
  const t = ligne.trim().replace(/^[-•*]\s*/, "");
  if (!t) return null;
  const m = t.match(/^(\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?)\s*(.*)$/);
  if (!m) return { nom: t, quantite: null, unite: null };
  let q = m[1].includes("/") ? m[1].split("/").map(Number).reduce((a, b) => a / b) : +m[1].replace(",", ".");
  let reste = m[2];
  const mots = reste.split(/\s+/);
  const u = UNITES_RECETTE[(mots[0] || "").toLowerCase().replace(/\.$/, "")];
  let unite = "pièce";
  if (u) { unite = u; reste = mots.slice(1).join(" "); }
  reste = reste.replace(/^(de |d'|d’)/i, "").trim();
  if (unite === "cl") { unite = "mL"; q = q * 10; }
  return { nom: reste ? reste[0].toUpperCase() + reste.slice(1) : t, quantite: q, unite };
}
const ecrireIngredient = (i) => (i.quantite == null ? i.nom : `${fmtQ(i.quantite)}${i.unite && i.unite !== "pièce" ? " " + i.unite : ""} ${i.nom.toLowerCase()}`);

function feuilleEditionRecette(r) {
  const n = !r;
  r = r || { nom: "", portions: S.foyer.nb_personnes || 2, temps_min: "", etapes: "", ingredients: [] };
  ouvrirFeuille(`
    <form class="form">
      <div class="feuille-tete"><h2>${n ? "Ajouter une recette" : "Modifier la recette"}</h2><button type="button" class="lien" data-fermer>Fermer</button></div>
      <label>Nom<input name="nom" required value="${esc(r.nom)}" placeholder="ex : Gratin de pâtes"></label>
      <div class="duo">
        <label>Portions<input name="portions" type="number" min="1" value="${r.portions}" inputmode="numeric"></label>
        <label>Temps (min)<input name="temps_min" type="number" min="0" value="${r.temps_min ?? ""}" inputmode="numeric"></label>
      </div>
      <label><span>Ingrédients <small>un par ligne, ex : 250 g pâtes</small></span>
        <textarea name="ingredients" rows="6" placeholder="250 g pâtes&#10;2 steaks hachés&#10;1 pot sauce tomate">${esc(r.ingredients.map(ecrireIngredient).join("\n"))}</textarea></label>
      <label><span>Préparation <small>une étape par ligne</small></span>
        <textarea name="etapes" rows="5">${esc(r.etapes || "")}</textarea></label>
      <button class="btn">${n ? "Ajouter la recette" : "Enregistrer"}</button>
    </form>`,
    async (d) => {
      const ings = d.get("ingredients").split("\n").map(lireIngredient).filter(Boolean).map((i) => {
        const ancien = r.ingredients.find((a) => norm(a.nom) === norm(i.nom));
        return { ...i, id: ancien?.id, produit_id: ancien?.produit_id ?? null };
      });
      await S.store.saveRecette({ ...(n ? {} : { id: r.id }), nom: d.get("nom").trim(), portions: +d.get("portions") || 1,
        temps_min: +d.get("temps_min") || null, etapes: d.get("etapes").trim() }, ings);
      toast(n ? "Recette ajoutée" : "Recette enregistrée");
    });
}

// ------------------------------------------------------------------
//  Icônes
// ------------------------------------------------------------------
const svg = (p) => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const icStock = svg('<rect x="5" y="2.5" width="14" height="19" rx="2.5"/><path d="M5 9.5h14M8.5 5.5v1.5M8.5 12.5v3"/>');
const icAlerte = svg('<path d="M12 3.5 2.8 19.5h18.4z"/><path d="M12 10v4M12 17h.01"/>');
const icRecette = svg('<path d="M4 11h16v2a7 7 0 0 1-7 7h-2a7 7 0 0 1-7-7z"/><path d="M2.5 11h19M9 7.5c0-1.5 1-1.5 1-3M13.5 7.5c0-1.5 1-1.5 1-3"/>');
const icPanier = svg('<path d="M3 4h2.2l2.3 11h10.8l2-8H6.3"/><circle cx="9" cy="19.5" r="1.3"/><circle cx="17" cy="19.5" r="1.3"/>');
const icReglages = svg('<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>');
const icPlus = svg('<path d="M12 5v14M5 12h14"/>');
const icLoupe = svg('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>');
const logoSVG = () => `<svg viewBox="0 0 64 64" width="72" height="72" aria-hidden="true"><rect x="14" y="4" width="36" height="56" rx="7" fill="var(--frigo)"/><rect x="14" y="4" width="36" height="20" rx="7" fill="var(--congel)"/><rect x="14" y="17" width="36" height="7" fill="var(--congel)"/><path d="M20 12v5M20 31v9" stroke="var(--papier)" stroke-width="3" stroke-linecap="round"/></svg>`;

demarrer();
