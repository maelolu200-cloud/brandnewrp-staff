"use strict";
// Dépôt GitHub qui reçoit les données chiffrées (séparé du code du site).
const DEPOT = "maelolu200-cloud/brandnewrp-staff-data";
const FICHIER = "data.json";
const DEPOT_LOGS = "maelolu200-cloud/brandnewrp-staff-logs";
// Essai sur le PC : http://localhost:…/?demo garde tout dans le navigateur.
const DEMO = ["localhost", "127.0.0.1"].includes(location.hostname) && new URLSearchParams(location.search).has("demo");

const ROLES = ["Fondateur", "Manager", "Gérant staff", "Gérant légal", "Gérant illégal", "Gérant événementiel", "Administrateur", "Modérateur", "Support", "Helper", "Perm Ami"];
const TYPES = ["Report", "Ticket Discord", "Candidature", "Warn", "Kick", "Ban"];
const PERIODES = { jour: "Aujourd'hui", semaine: "7 jours", mois: "30 jours", tout: "Tout" };
const OUBLI = 12 * 3600e3; // un service ouvert depuis plus de 12 h est un oubli

const $ = (s, r = document) => r.querySelector(s);
const e = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const lire = (cle, s = localStorage) => { try { return s.getItem(cle) || ""; } catch { return ""; } };
const garder = (cle, val, s = localStorage) => { try { val ? s.setItem(cle, val) : s.removeItem(cle); } catch {} };

let db = null, motDePasse = "", jeton = lire("bn_jeton"), vue = "tableau", periode = "semaine", filtre = "";

/* ---------- Chiffrement ---------- */
const b64 = o => { const u = new Uint8Array(o); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const deb64 = s => Uint8Array.from(atob(s.replace(/\s/g, "")), c => c.charCodeAt(0));

async function cle(mdp, sel) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(mdp), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt: sel, iterations: 600000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function chiffrer(objet, mdp) {
  const sel = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const corps = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await cle(mdp, sel), new TextEncoder().encode(JSON.stringify(objet)));
  return JSON.stringify({ v: 1, sel: b64(sel), iv: b64(iv), corps: b64(corps) });
}
async function dechiffrer(texte, mdp) {
  const f = JSON.parse(texte);
  const clair = await crypto.subtle.decrypt({ name: "AES-GCM", iv: deb64(f.iv) }, await cle(mdp, deb64(f.sel)), deb64(f.corps));
  return JSON.parse(new TextDecoder().decode(clair));
}

/* ---------- Stockage (GitHub) ---------- */
async function api(chemin, options = {}) {
  const entetes = { Accept: "application/vnd.github+json" };
  if (jeton) entetes.Authorization = "Bearer " + jeton;
  return fetch(`https://api.github.com/repos/${DEPOT}${chemin && "/" + chemin}`, { ...options, headers: entetes, cache: "no-store" });
}

// Rend { texte, sha } ; texte vaut null si le fichier n'existe pas encore.
async function telecharger() {
  if (DEMO) return { texte: lire("bn_demo") || null, sha: null };
  const r = await api("contents/" + FICHIER);
  if (r.ok) {
    const j = await r.json();
    let contenu = j.content;
    if (!contenu) contenu = (await (await api("git/blobs/" + j.sha)).json()).content; // plus de 1 Mo
    return { texte: new TextDecoder().decode(deb64(contenu)), sha: j.sha };
  }
  if (r.status === 404) return { texte: null, sha: null };
  if (r.status === 401) throw new Error("Jeton refusé ou expiré. Onglet Gestion : retire-le et mets-en un nouveau.");
  const brut = await fetch(`https://raw.githubusercontent.com/${DEPOT}/main/${FICHIER}`, { cache: "no-store" });
  if (brut.ok) return { texte: await brut.text(), sha: null };
  throw new Error("GitHub ne répond pas (" + r.status + "). Réessaie dans quelques minutes.");
}

async function envoyer(texte, sha, note) {
  if (DEMO) { garder("bn_demo", texte); return true; }
  const r = await api("contents/" + FICHIER, { method: "PUT", body: JSON.stringify({ message: note, content: b64(new TextEncoder().encode(texte)), ...(sha && { sha }) }) });
  if (r.ok) return true;
  if (r.status === 409 || r.status === 422) return false; // quelqu'un a écrit entre-temps
  if ([401, 403, 404].includes(r.status)) throw new Error("Ce jeton n'a pas le droit d'écrire dans le dépôt des données.");
  throw new Error("Enregistrement refusé par GitHub (" + r.status + ").");
}

// Toute modification repart de la dernière version en ligne, une à la fois.
let file = Promise.resolve();
function modifier(changer, note = "Mise à jour staff") {
  const tache = file.then(async () => {
    for (let essai = 0; essai < 4; essai++) {
      const { texte, sha } = await telecharger();
      if (!texte) throw new Error("Données introuvables.");
      if (!DEMO && !sha) throw new Error("Jeton absent ou limite GitHub atteinte, réessaie.");
      let frais;
      try { frais = await dechiffrer(texte, motDePasse); }
      catch { throw new Error("Le mot de passe staff a changé. Recharge la page."); }
      changer(frais);
      if (await envoyer(await chiffrer(frais, motDePasse), sha, note)) { db = frais; return; }
      await new Promise(r => setTimeout(r, 700 * (essai + 1)));
    }
    throw new Error("Plusieurs personnes écrivent en même temps, réessaie.");
  });
  file = tache.catch(() => {});
  return tache;
}

async function agir(changer, ok) {
  if (!peutEcrire()) return dire("Mode lecture : ajoute le jeton dans l'onglet Gestion.", true);
  dire("Enregistrement…");
  try { await modifier(changer, ok); dire(ok); dessiner(); }
  catch (err) { dire(err.message, true); }
}

let minuteur;
function dire(texte, rate) {
  const m = $("#message");
  m.textContent = texte; m.className = rate ? "rate" : ""; m.hidden = false;
  clearTimeout(minuteur); minuteur = setTimeout(() => (m.hidden = true), rate ? 6000 : 2500);
}
const peutEcrire = () => DEMO || !!jeton;

/* ---------- Calculs ---------- */
const nouvelId = () => crypto.randomUUID().slice(0, 8);
const debutDe = p => {
  if (p === "tout") return 0;
  const d = new Date(); d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ({ jour: 0, semaine: 6, mois: 29 }[p]));
  return d.getTime();
};
const fin = s => s.fin ? Date.parse(s.fin) : Math.min(Date.now(), Date.parse(s.debut) + OUBLI);
const ouvert = id => db.services.find(s => s.staff === id && !s.fin);
const duree = ms => `${Math.floor(ms / 3600e3)} h ${String(Math.floor(ms / 60e3) % 60).padStart(2, "0")}`;
const quand = t => new Date(t).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

function bilan(id, p = periode) {
  const depuis = debutDe(p);
  const actions = db.actions.filter(a => a.staff === id && Date.parse(a.date) >= depuis);
  const temps = db.services.filter(s => s.staff === id).reduce((t, s) => t + Math.max(0, fin(s) - Math.max(Date.parse(s.debut), depuis)), 0);
  return { reports: actions.filter(a => a.type === "Report").length, actions: actions.length, temps };
}
function derniere(id) {
  let t = 0;
  for (const a of db.actions) if (a.staff === id) t = Math.max(t, Date.parse(a.date));
  for (const s of db.services) if (s.staff === id) t = Math.max(t, fin(s));
  return t;
}
function etat(id) {
  const s = ouvert(id);
  if (s) return Date.now() - Date.parse(s.debut) > OUBLI ? ["peu", "Service oublié ?"] : ["service", "En service"];
  const t = derniere(id);
  if (!t) return ["inactif", "Aucune activité"];
  const jours = Math.floor((Date.now() - t) / 86400e3);
  if (jours < 3) return ["actif7", "Actif"];
  if (jours < 7) return ["peu", `Peu actif (${jours} j)`];
  return ["inactif", `Inactif (${jours} j)`];
}
const equipe = () => db.staff.filter(s => !s.parti).sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role) || a.pseudo.localeCompare(b.pseudo, "fr"));
const nom = id => db.staff.find(s => s.id === id)?.pseudo || "?";

/* ---------- Logs du serveur (écrits par la ressource bn_logs) ---------- */
const TYPES_LOG = { connexion: "Connexion", deconnexion: "Déconnexion", chat: "Chat", mort: "Mort", admin: "Admin", systeme: "Système" };
const aujourdhui = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 10);
const logs = { jour: aujourdhui(), type: "", cherche: "", liste: null, pour: "", erreur: "" };

async function activerLogs() {
  const paire = await crypto.subtle.generateKey({ name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["encrypt", "decrypt"]);
  const publique = b64(await crypto.subtle.exportKey("spki", paire.publicKey));
  const privee = await crypto.subtle.exportKey("jwk", paire.privateKey);
  agir(d => { d.logs ||= { publique, privee }; }, "Logs activés");
}

async function lireBloc(bloc, privee) {
  const brut = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, privee, deb64(bloc.cle));
  const aes = await crypto.subtle.importKey("raw", brut, "AES-GCM", false, ["decrypt"]);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: deb64(bloc.iv) }, aes, deb64(bloc.corps))));
}

// Un fichier par heure (heure universelle) : on demande les heures de la journée choisie.
async function chargerLogs() {
  const jour = logs.jour;
  logs.pour = jour; logs.liste = null; logs.erreur = "";
  try {
    const privee = await crypto.subtle.importKey("jwk", db.logs.privee, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]);
    const debut = new Date(jour + "T00:00:00").getTime(), chemins = new Set();
    for (let h = 0; h < 25; h++) {
      const t = debut + Math.min(h * 3600e3, 24 * 3600e3 - 1);
      if (t - 3600e3 < Date.now()) { const u = new Date(t).toISOString(); chemins.add(`logs/${u.slice(0, 10)}/${u.slice(11, 13)}.json`); }
    }
    let illisibles = 0;
    const paquets = await Promise.all([...chemins].map(async c => {
      const r = await fetch(`https://raw.githubusercontent.com/${DEPOT_LOGS}/main/${c}`, { cache: "no-store" });
      if (r.status === 404) return [];
      if (!r.ok) throw new Error("GitHub ne répond pas (" + r.status + ").");
      const blocs = await Promise.all((await r.json()).blocs.map(b => lireBloc(b, privee).catch(() => { illisibles++; return []; })));
      return blocs.flat();
    }));
    if (logs.pour !== jour) return;
    logs.liste = paquets.flat().filter(x => new Date(x.t).toLocaleDateString("fr-FR") === new Date(debut).toLocaleDateString("fr-FR"))
      .sort((a, b) => Date.parse(b.t) - Date.parse(a.t));
    if (illisibles) logs.erreur = illisibles + " paquet(s) illisible(s).";
  } catch (err) { if (logs.pour !== jour) return; logs.liste = []; logs.erreur = err.message; }
  if (vue === "logs") dessiner();
}

function lignesLogs() {
  if (!logs.liste) return '<div class="carte vide">Chargement…</div>';
  const q = logs.cherche.toLowerCase();
  const l = logs.liste.filter(x => (!logs.type || x.type === logs.type) && (!q || (x.qui + " " + x.detail).toLowerCase().includes(q)));
  if (!l.length) return '<div class="carte vide">Aucun log pour ce choix.</div>';
  return `<div class="table"><table><tr><th>Heure</th><th>Type</th><th>Qui</th><th>Détail</th></tr>
    ${l.slice(0, 500).map(x => `<tr><td>${new Date(x.t).toLocaleTimeString("fr-FR")}</td><td>${e(TYPES_LOG[x.type] || x.type)}</td><td>${e(x.qui)}</td><td>${e(x.detail)}</td></tr>`).join("")}
  </table></div>${l.length > 500 ? `<p class="sous">500 plus récentes sur ${l.length}. Utilise la recherche pour affiner.</p>` : ""}`;
}

const configHebergeur = () => `set bn_logs_jeton "COLLER_LE_JETON_DES_LOGS"\nset bn_logs_cle "${db.logs.publique}"\nensure bn_logs`;

/* ---------- Affichage ---------- */
const badge = id => { const [c, t] = etat(id); return `<span class="badge ${c}">${t}</span>`; };
const pilules = () => `<div class="pilules">${Object.entries(PERIODES).map(([k, v]) => `<button data-periode="${k}" class="${k === periode ? "actif" : ""}">${v}</button>`).join("")}</div>`;
const sansEquipe = () => `<div class="carte vide">Personne dans l'équipe pour l'instant.<br>${peutEcrire() ? '<br><button class="btn plein" data-faire="nouveau">+ Ajouter un staff</button>' : "Un responsable doit l'ajouter depuis l'onglet Gestion."}</div>`;

function carte(s) {
  const b = bilan(s.id), en = ouvert(s.id), t = derniere(s.id);
  return `<article class="carte personne">
    <div class="tete"><span class="avatar">${e([...s.pseudo][0].toUpperCase())}</span><div><h3>${e(s.pseudo)}</h3><small>${e(s.role)}${s.discord ? " · " + e(s.discord) : ""}</small></div></div>
    ${badge(s.id)}
    <div class="stats"><div><b>${b.reports}</b><span>reports</span></div><div><b>${b.actions}</b><span>actions</span></div><div><b>${Math.floor(b.temps / 3600e3)} h</b><span>service</span></div></div>
    <small class="etiquette">${en ? "Depuis " + quand(en.debut) : t ? "Vu le " + quand(t) : "Jamais vu"}</small>
    <div class="boutons">
      ${peutEcrire() ? `<button class="btn mini ${en ? "rouge" : "vert"}" data-faire="service" data-id="${s.id}">${en ? "Fin de service" : "Prise de service"}</button>
      <button class="btn mini plein" data-faire="report" data-id="${s.id}">+1 report</button>` : ""}
      <button class="btn mini" data-faire="fiche" data-id="${s.id}">Fiche</button>
    </div></article>`;
}

function graphique() {
  const jours = [...Array(14)].map((_, i) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - 13 + i); return d; });
  const n = jours.map(d => db.actions.filter(a => a.type === "Report" && new Date(a.date).toDateString() === d.toDateString()).length);
  const max = Math.max(1, ...n);
  return `<div class="carte"><div class="barres">${jours.map((d, i) => `<div title="${n[i]} report(s)"><span>${n[i] || ""}</span><i style="height:${Math.round(n[i] / max * 80)}%"></i><span>${d.getDate()}</span></div>`).join("")}</div></div>`;
}

const VUES = {
  tableau() {
    const gens = equipe(), depuis = debutDe(periode);
    const actions = db.actions.filter(a => Date.parse(a.date) >= depuis);
    const lignes = gens.map(s => ({ s, ...bilan(s.id) })).sort((a, b) => b.reports - a.reports || b.actions - a.actions || b.temps - a.temps);
    const absents = gens.filter(s => etat(s.id)[0] === "inactif");
    const chiffre = (n, t) => `<div class="carte"><div class="chiffre">${n}</div><div class="etiquette">${t}</div></div>`;
    return `<h1>Tableau <span>de bord</span></h1><p class="sous">L'activité de l'équipe en un coup d'œil.</p>${pilules()}
      <div class="grille" style="margin-top:16px">
        ${chiffre(gens.filter(s => etat(s.id)[0] === "service").length + " / " + gens.length, "en service maintenant")}
        ${chiffre(actions.filter(a => a.type === "Report").length, "reports traités")}
        ${chiffre(actions.length, "actions au total")}
        ${chiffre(absents.length, "inactifs depuis 7 jours")}
      </div>
      <h2>Classement</h2>
      ${gens.length ? `<div class="table"><table><tr><th>#</th><th>Staff</th><th>État</th><th>Reports</th><th>Actions</th><th>Service</th></tr>
        ${lignes.map((l, i) => `<tr><td>${i + 1}</td><td><b>${e(l.s.pseudo)}</b><br><small class="etiquette">${e(l.s.role)}</small></td><td>${badge(l.s.id)}</td><td><b>${l.reports}</b></td><td>${l.actions}</td><td>${duree(l.temps)}</td></tr>`).join("")}
      </table></div>` : sansEquipe()}
      <h2>Reports sur 14 jours</h2>${graphique()}`;
  },
  equipe() {
    const gens = equipe();
    return `<h1>L'<span>équipe</span></h1><p class="sous">Admins, modérateurs, support : qui est là et ce que chacun a fait.</p>${pilules()}
      ${gens.length ? "" : sansEquipe()}
      ${ROLES.map(r => { const l = gens.filter(s => s.role === r); return `<h2>${r} · ${l.length}</h2>${l.length ? `<div class="grille">${l.map(carte).join("")}</div>` : '<p class="sous">Personne pour l\'instant.</p>'}`; }).join("")}`;
  },
  journal() {
    const l = db.actions.filter(a => !filtre || a.staff === filtre).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    return `<h1>Reports <span>et actions</span></h1><p class="sous">Chaque report, ticket et sanction, avec son auteur.</p>
      <div class="boutons">${peutEcrire() && equipe().length ? '<button class="btn plein" data-faire="action">+ Nouvelle entrée</button>' : ""}
      <button class="btn" data-faire="csv">Exporter (CSV)</button></div>
      <label style="max-width:300px;margin-top:14px">Voir le staff<select id="filtre"><option value="">Tout le monde</option>${db.staff.map(s => `<option value="${s.id}" ${s.id === filtre ? "selected" : ""}>${e(s.pseudo)}</option>`).join("")}</select></label>
      ${l.length ? `<div class="table"><table><tr><th>Date</th><th>Staff</th><th>Type</th><th>Joueur</th><th>Note</th><th></th></tr>
      ${l.slice(0, 200).map(a => `<tr><td>${quand(a.date)}</td><td>${e(nom(a.staff))}</td><td>${e(a.type)}</td><td>${e(a.joueur)}</td><td>${e(a.note)}</td><td>${peutEcrire() ? `<button class="btn mini rouge" data-faire="effacer" data-id="${a.id}" title="Supprimer">✕</button>` : ""}</td></tr>`).join("")}
      </table></div>${l.length > 200 ? `<p class="sous">200 plus récentes sur ${l.length}. Le CSV contient tout.</p>` : ""}` : '<div class="carte vide">Aucune entrée.</div>'}`;
  },
  logs() {
    const titre = `<h1>Logs du <span>serveur</span></h1><p class="sous">Connexions, chat, morts et actions txAdmin. Ils arrivent avec environ 10 minutes de retard.</p>`;
    if (!db.logs) return titre + `<div class="carte vide">Les logs ne sont pas encore activés.<br><br>${peutEcrire() ? '<button class="btn plein" data-faire="activerLogs">Activer les logs</button>' : "Un responsable doit les activer."}</div>`;
    if (logs.pour !== logs.jour) chargerLogs();
    return titre + `<div class="boutons" style="align-items:flex-end"><label>Jour<input type="date" id="logJour" value="${logs.jour}" max="${aujourdhui()}"></label>
        <label>Type<select id="logType"><option value="">Tout</option>${Object.entries(TYPES_LOG).map(([k, v]) => `<option value="${k}" ${k === logs.type ? "selected" : ""}>${v}</option>`).join("")}</select></label>
        <label>Chercher<input id="logCherche" value="${e(logs.cherche)}" placeholder="pseudo, mot…"></label>
        <button class="btn" data-faire="actualiserLogs">Actualiser</button></div>
      ${logs.erreur ? `<p class="erreur">${e(logs.erreur)}</p>` : ""}<div id="logLignes">${lignesLogs()}</div>
      ${peutEcrire() ? `<details class="carte"><summary>Installation chez l'hébergeur</summary>
        <p class="sous">Envoie-lui le dossier bn_logs et ces 3 lignes pour son server.cfg. Le jeton des logs se crée sur GitHub, limité au dépôt ${DEPOT_LOGS.split("/")[1]} : remplace le texte en majuscules dans ton message privé, jamais ailleurs.</p>
        <textarea readonly rows="6">${e(configHebergeur())}</textarea>
        <div class="boutons"><button class="btn mini" data-faire="copierConfig">Copier les 3 lignes</button></div></details>` : ""}`;
  },
  gestion() {
    const connecte = `<div class="carte">
        <p>${DEMO ? "Mode essai : les données restent dans ce navigateur." : "✅ Ce navigateur peut modifier les données."}</p><br>
        <div class="boutons"><button class="btn plein" data-faire="nouveau">+ Ajouter un staff</button>
        <button class="btn" data-faire="mdp">Changer le mot de passe staff</button>
        ${DEMO ? "" : '<button class="btn rouge" data-faire="oublier">Retirer le jeton</button>'}</div></div>
      ${db.staff.length ? `<h2>Membres</h2><div class="table"><table><tr><th>Pseudo</th><th>Grade</th><th>Discord</th><th></th></tr>
      ${db.staff.map(s => `<tr><td>${e(s.pseudo)}${s.parti ? " (parti)" : ""}</td><td>${e(s.role)}</td><td>${e(s.discord)}</td><td><button class="btn mini" data-faire="modifierStaff" data-id="${s.id}">Modifier</button></td></tr>`).join("")}</table></div>` : ""}`;
    const lecture = `<form class="carte" id="ajoutJeton" style="max-width:520px">
        <p class="sous">Mode lecture. Les responsables collent ici le jeton GitHub pour pouvoir modifier.</p>
        <label>Jeton GitHub<input type="password" name="jeton" required autocomplete="off"></label>
        <button class="btn plein">Activer</button><p class="erreur"></p></form>`;
    return `<h1>Gestion <span>staff</span></h1><p class="sous">Réservé aux responsables.</p>${peutEcrire() ? connecte : lecture}
      <br><button class="btn" data-faire="sortir">Se déconnecter</button>`;
  }
};

function dessiner() {
  $("#onglets").hidden = false;
  for (const b of $("#onglets").children) b.classList.toggle("actif", b.dataset.vue === vue);
  $("#vue").innerHTML = VUES[vue]();
}

/* ---------- Fenêtres ---------- */
function fenetre(titre, contenu, valider) {
  const d = $("#fenetre");
  d.innerHTML = `<form><h2>${titre}</h2>${contenu}<div class="boutons">${valider ? '<button class="btn plein">Enregistrer</button>' : ""}<button type="button" class="btn" data-fermer>Fermer</button></div></form>`;
  $("[data-fermer]", d).onclick = () => d.close();
  $("form", d).onsubmit = ev => { ev.preventDefault(); d.close(); valider?.(Object.fromEntries(new FormData(ev.target))); };
  d.showModal();
}
const champ = (nom, titre, val = "", extra = "") => `<label>${titre}<input name="${nom}" value="${e(val)}" maxlength="80" ${extra}></label>`;
const choix = (nom, titre, options, val) => `<label>${titre}<select name="${nom}">${options.map(([v, t]) => `<option value="${e(v)}" ${v === val ? "selected" : ""}>${e(t)}</option>`).join("")}</select></label>`;

function formAction(staffId, type = "Report") {
  fenetre("Nouvelle entrée",
    choix("staff", "Staff", equipe().map(s => [s.id, s.pseudo]), staffId) + choix("type", "Type", TYPES.map(t => [t, t]), type) +
    champ("joueur", "Joueur concerné") + champ("note", "Note"),
    v => agir(d => d.actions.push({ id: nouvelId(), staff: v.staff, type: v.type, joueur: v.joueur.trim(), note: v.note.trim(), date: new Date().toISOString() }), "Entrée ajoutée"));
}
function formStaff(s) {
  fenetre(s ? "Modifier" : "Ajouter un staff",
    champ("pseudo", "Pseudo", s?.pseudo, "required") + choix("role", "Grade", ROLES.map(r => [r, r]), s?.role || "Support") +
    champ("discord", "Pseudo Discord", s?.discord) +
    (s ? `<label><input type="checkbox" name="parti" ${s.parti ? "checked" : ""}>A quitté le staff (l'historique est gardé)</label>` : ""),
    v => {
      const fiche = { pseudo: v.pseudo.trim(), role: v.role, discord: v.discord.trim(), parti: !!v.parti };
      if (!fiche.pseudo) return dire("Il faut un pseudo.", true);
      const id = s?.id || nouvelId();
      agir(d => {
        const deja = d.staff.find(x => x.id === id);
        deja ? Object.assign(deja, fiche) : d.staff.push({ id, ...fiche, depuis: new Date().toISOString() });
        if (fiche.parti) for (const x of d.services) if (x.staff === id && !x.fin) x.fin = new Date(fin(x)).toISOString();
      }, s ? "Membre modifié" : "Membre ajouté");
    });
}
function fiche(id) {
  const s = db.staff.find(x => x.id === id);
  const services = db.services.filter(x => x.staff === id).sort((a, b) => Date.parse(b.debut) - Date.parse(a.debut)).slice(0, 10);
  const total = ["jour", "semaine", "mois", "tout"].map(p => { const b = bilan(id, p); return `<tr><td>${PERIODES[p]}</td><td>${b.reports}</td><td>${b.actions}</td><td>${duree(b.temps)}</td></tr>`; }).join("");
  const parType = TYPES.map(t => [t, db.actions.filter(a => a.staff === id && a.type === t).length]).filter(x => x[1]).map(x => `${x[0]} : ${x[1]}`).join(" · ");
  fenetre(e(s.pseudo), `${badge(id)}<p class="sous">${e(s.role)} · dans le staff depuis le ${new Date(s.depuis).toLocaleDateString("fr-FR")}</p>
    <div class="table"><table><tr><th></th><th>Reports</th><th>Actions</th><th>Service</th></tr>${total}</table></div>
    <p class="sous">${parType || "Aucune action enregistrée."}</p>
    ${services.length ? `<div class="table"><table><tr><th>Début</th><th>Fin</th><th>Durée</th></tr>${services.map(x => `<tr><td>${quand(x.debut)}</td><td>${x.fin ? quand(x.fin) : "en cours"}</td><td>${duree(fin(x) - Date.parse(x.debut))}</td></tr>`).join("")}</table></div><br>` : ""}`);
}

function csv() {
  const cellule = v => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  const lignes = [["Date", "Staff", "Type", "Joueur", "Note"], ...db.actions.map(a => [quand(a.date), nom(a.staff), a.type, a.joueur, a.note])];
  const lien = document.createElement("a");
  lien.href = URL.createObjectURL(new Blob(["﻿" + lignes.map(l => l.map(cellule).join(";")).join("\r\n")], { type: "text/csv" }));
  lien.download = "reports-brandnew.csv"; lien.click();
  setTimeout(() => URL.revokeObjectURL(lien.href), 1000);
}

const FAIRE = {
  service: id => agir(d => {
    // l'intention vient de ce que le bouton affichait, pas de l'état rechargé
    const en = d.services.find(s => s.staff === id && !s.fin), finir = !!ouvert(id);
    if (finir && en) en.fin = new Date(fin(en)).toISOString();
    if (!finir && !en) d.services.push({ id: nouvelId(), staff: id, debut: new Date().toISOString(), fin: null });
  }, ouvert(id) ? "Fin de service" : "Prise de service"),
  report: id => formAction(id),
  action: () => formAction(filtre),
  fiche,
  nouveau: () => formStaff(),
  modifierStaff: id => formStaff(db.staff.find(s => s.id === id)),
  effacer: id => confirm("Supprimer cette entrée ?") && agir(d => (d.actions = d.actions.filter(a => a.id !== id)), "Entrée supprimée"),
  csv,
  activerLogs,
  actualiserLogs: () => { logs.pour = ""; dessiner(); },
  copierConfig: () => navigator.clipboard.writeText(configHebergeur()).then(() => dire("Copié"), () => dire("Copie impossible : sélectionne le texte à la main.", true)),
  oublier: () => { jeton = ""; garder("bn_jeton", ""); dessiner(); },
  sortir: () => { garder("bn_mdp", ""); garder("bn_mdp", "", sessionStorage); location.reload(); },
  mdp: () => fenetre("Nouveau mot de passe staff",
    champ("a", "Nouveau mot de passe (12 caractères ou plus)", "", 'type="password" required minlength="12"') + champ("b", "Encore une fois", "", 'type="password" required'),
    async v => {
      if (v.a !== v.b) return dire("Les deux mots de passe sont différents.", true);
      const ancien = motDePasse;
      try {
        const { texte, sha } = await telecharger();
        const frais = await dechiffrer(texte, ancien);
        if (!await envoyer(await chiffrer(frais, v.a), sha, "Mot de passe changé")) throw new Error("Réessaie.");
        motDePasse = v.a; db = frais;
        garder("bn_mdp", lire("bn_mdp") && v.a); garder("bn_mdp", v.a, sessionStorage);
        dire("Mot de passe changé : donne-le à l'équipe.");
      } catch (err) { dire(err.message, true); }
    })
};

document.addEventListener("click", ev => {
  const b = ev.target.closest("button");
  if (!b || !db) return;
  if (b.dataset.vue) { vue = b.dataset.vue; dessiner(); }
  else if (b.dataset.periode) { periode = b.dataset.periode; dessiner(); }
  else if (b.dataset.faire) FAIRE[b.dataset.faire](b.dataset.id);
});
document.addEventListener("change", ev => {
  if (ev.target.id === "filtre") { filtre = ev.target.value; dessiner(); }
  if (ev.target.id === "logJour" && ev.target.value) { logs.jour = ev.target.value; dessiner(); }
  if (ev.target.id === "logType") { logs.type = ev.target.value; $("#logLignes").innerHTML = lignesLogs(); }
});
document.addEventListener("input", ev => { if (ev.target.id === "logCherche") { logs.cherche = ev.target.value; $("#logLignes").innerHTML = lignesLogs(); } });
document.addEventListener("submit", async ev => {
  if (ev.target.id !== "ajoutJeton") return;
  ev.preventDefault();
  jeton = ev.target.jeton.value.trim();
  try {
    const r = await api("");
    const j = r.ok ? await r.json() : null;
    if (!j?.permissions?.push) throw new Error("Jeton refusé, ou sans droit d'écriture sur le dépôt des données.");
    garder("bn_jeton", jeton); dessiner(); dire("Jeton accepté");
  } catch (err) { jeton = ""; $(".erreur", ev.target).textContent = err.message; }
});

/* ---------- Démarrage ---------- */
function ecranConnexion(texte) {
  $("#vue").innerHTML = `<form class="carte formulaire"><h1>Espace <span>staff</span></h1><p class="sous">Réservé à l'équipe BrandNew RP.</p>
    <label>Mot de passe staff<input type="password" name="mdp" required autocomplete="current-password"></label>
    <label><input type="checkbox" name="rester">Rester connecté sur cet appareil</label>
    <button class="btn plein">Entrer</button><p class="erreur"></p></form>`;
  $("form").onsubmit = async ev => {
    ev.preventDefault();
    const f = ev.target, mdp = f.mdp.value;
    try { db = await dechiffrer(texte, mdp); }
    catch { $(".erreur", f).textContent = "Mot de passe incorrect."; return; }
    motDePasse = mdp;
    garder("bn_mdp", mdp, sessionStorage); garder("bn_mdp", f.rester.checked ? mdp : "");
    dessiner();
  };
}

function ecranInstallation() {
  $("#vue").innerHTML = `<form class="carte formulaire"><h1>Première <span>installation</span></h1><p class="sous">À faire une seule fois, par le fondateur.</p>
    ${DEMO ? "" : `<ol><li>Ouvre <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">la page des jetons GitHub</a>.</li>
      <li>Nom : <b>staff brandnew</b>. Expiration : 1 an.</li>
      <li>Repository access : <b>Only select repositories</b>, puis <b>${DEPOT.split("/")[1]}</b>.</li>
      <li>Permissions, « Add permissions » : <b>Contents</b>, en <b>Read and write</b>.</li>
      <li>« Generate token », copie-le et colle-le ci-dessous. Ne l'envoie à personne d'autre qu'aux responsables.</li></ol>
      <label>Jeton GitHub<input type="password" name="jeton" required autocomplete="off"></label>`}
    <label>Mot de passe staff à créer (12 caractères ou plus)<input type="password" name="a" required minlength="12" autocomplete="new-password"></label>
    <label>Encore une fois<input type="password" name="b" required autocomplete="new-password"></label>
    <button class="btn plein">Créer l'espace staff</button><p class="erreur"></p></form>`;
  $("form").onsubmit = async ev => {
    ev.preventDefault();
    const f = ev.target, erreur = $(".erreur", f);
    if (f.a.value !== f.b.value) { erreur.textContent = "Les deux mots de passe sont différents."; return; }
    erreur.textContent = "Création…";
    jeton = DEMO ? "" : f.jeton.value.trim();
    try {
      const vide = { staff: [], services: [], actions: [] };
      if (!await envoyer(await chiffrer(vide, f.a.value), null, "Création de l'espace staff")) throw new Error("L'espace existe déjà : recharge la page.");
      db = vide; motDePasse = f.a.value;
      garder("bn_jeton", jeton); garder("bn_mdp", motDePasse, sessionStorage);
      vue = "gestion"; dessiner(); dire("Espace staff créé");
    } catch (err) { jeton = ""; erreur.textContent = err.message; }
  };
}

async function demarrer() {
  try {
    const { texte } = await telecharger();
    if (!texte) return ecranInstallation();
    const connu = lire("bn_mdp", sessionStorage) || lire("bn_mdp");
    if (connu) {
      try { db = await dechiffrer(texte, connu); motDePasse = connu; return dessiner(); } catch {}
    }
    ecranConnexion(texte);
  } catch (err) {
    $("#vue").innerHTML = `<div class="carte vide">${e(err.message)}<br><br><button class="btn" id="reessayer">Réessayer</button></div>`;
    $("#reessayer").onclick = () => location.reload();
  }
}
demarrer();

// Rafraîchit tout seul toutes les 2 minutes.
setInterval(async () => {
  if (!db || document.hidden || $("#fenetre").open || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) return;
  try {
    const { texte } = await telecharger();
    if (texte) { db = await dechiffrer(texte, motDePasse); dessiner(); }
  } catch {}
}, 120000);
