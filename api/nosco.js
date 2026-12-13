// NOSCO — api/nosco.js — connaissance du client (v0.1, 11/12/2026 ; v0.8, 13/12/2026 : état du dossier et voyant ; v0.9 : vérification partagée ; v0.10 : durées de validité)
//
// Arbitrages de JFD du 11/12/2026 (vocal) : un MODULE COMMUN, autonome, appelé par les outils maîtres (MARTEAU, VITIS,
// FUSION, COPRO) et par les outils de société (dépôt de capital, augmentation de capital par compensation de créances…),
// comme URBA ou PAINT ; DOUBLE : un volet SOCIÉTÉS (organigramme, dirigeants, bénéficiaires effectifs) et un volet
// PERSONNES PHYSIQUES. Nom : NOSCO (« je connais »). Le criblage Dow Jones n'est PAS dans cette version (en attente du
// contact) ; le criblage sur le REGISTRE NATIONAL DES GELS (DG Trésor, public, gratuit) y est.
//
// Une seule fonction (plafond de douze fonctions du plan gratuit de Vercel) :
//   GET  ?q=TEXTE                      → recherche dans l'annuaire des entreprises (gouv.fr, sans clé)
//   GET  ?siren=123456789              → fiche de la société, organigramme (remontée par les dirigeants personnes morales,
//                                        trois rangs), bénéficiaires effectifs (relais de VITIS vers l'INPI), criblage des noms
//                                        sur le registre des gels, liste des vérifications proposée
//   GET  ?siren=123456789&etat=1       → la même réponse, plus « etat » : l'état des vérifications du dossier lu dans le suivi
//                                        (voyant vert / orange / rouge, compteurs, pièces personne par personne). 13/12/2026 :
//                                        les outils maîtres l'affichent dans leur onglet « Parties à l'acte » (source unique NOSCO)
//   GET  ?gel=1&nom=&prenoms=&nature=  → criblage d'une personne (physique par défaut, « morale » sinon) sur le registre des gels
//   GET  ?suivi=CLE                    → état des vérifications d'un dossier (pièces reçues, dates) ; CLE = SIREN ou référence
//   POST {action:"suivi", cle, pieces} → enregistre cet état (aucune pièce, aucun numéro de document : des cases et des dates)
//   POST {action:"detention", cle, lien:"SIREN>SIREN", pct, piece} → part du capital entre deux sociétés, saisie d'après les statuts
//        (pct null : effacée) ; gardée dans la même ligne que le suivi, avec l'auteur et la date (11/12/2026)
//
// Accès : la personne connectée par CARNET (en-tête X-Carnet-Jeton) qui a NOSCO ou un outil maître ; OU un autre outil de
// l'étude, de serveur à serveur, avec le jeton machine (X-Fidal-Jeton = variable RBE_JETON, même valeur que sur vitis,
// marteau, fusion, redpar) — pour la seule lecture ?siren= (les outils maîtres en tirent l'onglet « Parties à l'acte »).
//
// Variables : RBE_JETON facultative (sans elle, les bénéficiaires passent par la connexion CARNET de la personne ; elle reste
// nécessaire pour les appels d'autres outils de serveur à serveur), DATABASE_URL (suivi des
// vérifications, base Neon commune, table nosco_suivi créée d'office), VITIS_URL et CARNET_URL facultatives.
//
// Données personnelles : les bénéficiaires effectifs sont d'accès réservé (art. L. 561-46 du code monétaire et financier,
// rappelé par VITIS) ; NOSCO ne les garde pas : il les lit à chaque consultation et ne conserve que l'état des vérifications.

import { neon } from '@neondatabase/serverless';
import { timingSafeEqual } from 'node:crypto';
import { verifierPersonne } from './_acces.js';

const API = 'https://recherche-entreprises.api.gouv.fr/search';
const GELS = 'https://gels-avoirs.dgtresor.gouv.fr/ApiPublic/api/v1/publication/derniere-publication-fichier-json';
const VITIS = String(process.env.VITIS_URL || 'https://vitis-pi.vercel.app').replace(/\/+$/, '');
const OUTILS = ['nosco', 'marteau', 'vitis', 'fusion', 'copro'];   // droits CARNET qui ouvrent NOSCO
// 13/12/2026 (v0.8) — pages des outils maîtres autorisées à LIRE NOSCO depuis le navigateur (GET seulement ; la personne
// reste vérifiée par CARNET à chaque appel). NOSCO_ORIGINES (facultative) : adresses en plus, séparées par des virgules.
const ORIGINES = ['https://vitis-pi.vercel.app', 'https://fusion-three-kappa.vercel.app', 'https://marteau-rho.vercel.app', ...String(process.env.NOSCO_ORIGINES || '').split(',').map((x) => x.trim().replace(/\/+$/, '')).filter(Boolean)];
function autoriserOrigine(req, res) {
  const o = String((req.headers && req.headers.origin) || '');
  if (!o || !ORIGINES.includes(o)) return;
  res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS'); res.setHeader('Access-Control-Allow-Headers', 'X-Carnet-Jeton');
  res.setHeader('Access-Control-Expose-Headers', 'X-Acces'); res.setHeader('Access-Control-Max-Age', '600');
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const sansAccent = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

// ---------- annuaire des entreprises (repris de VITIS, api/groupe.js) ----------
let dernier = 0;
async function annuaire(params, essai = 0) {
  const attente = 160 - (Date.now() - dernier); if (attente > 0) await pause(attente);
  dernier = Date.now();
  const url = new URL(API);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
  if (r.status === 429 && essai < 3) { await pause(1200); return annuaire(params, essai + 1); }
  if (!r.ok) throw new Error('annuaire des entreprises — HTTP ' + r.status);
  return r.json();
}
const nomSoc = (x) => x.nom_raison_sociale || x.nom_complet || '';
const siege = (x) => (x.siege ? (x.siege.adresse || [x.siege.code_postal, x.siege.libelle_commune].filter(Boolean).join(' ')) : '') || '';
// un commissaire aux comptes n'est pas un indice de contrôle (constat de VITIS sur Lascombes, 01/12/2026)
const CONTROLE_EXCLU = /commissaire aux comptes|commissaire aux apports|commissaire a la fusion|commissaire à la fusion/i;
async function parSiren(siren) {
  const d = await annuaire({ q: siren, per_page: '5' });
  return (d.results ?? []).find((x) => x.siren === siren) || null;
}
function fiche(x) {
  return { siren: x.siren, denomination: nomSoc(x), siege: siege(x), active: x.etat_administratif === 'A',
    nature_juridique: x.nature_juridique || null, ape: x.activite_principale || null, creation: x.date_creation || null };
}
function dirigeantsDe(x) {
  return (x.dirigeants ?? []).map((p) => {
    const morale = Boolean(p.siren) && (p.type_dirigeant === 'personne morale' || !p.nom);
    return morale
      ? { nature: 'morale', siren: p.siren, denomination: p.denomination || p.nom_complet || '', qualite: p.qualite || '', controle: !CONTROLE_EXCLU.test(p.qualite || '') }
      : { nature: 'physique', nom: p.nom || '', prenoms: p.prenoms || '', qualite: p.qualite || '', naissance: p.annee_de_naissance || (p.date_de_naissance ? String(p.date_de_naissance).slice(0, 4) : null),
          naissance_mois: /^\d{4}-\d{2}/.test(String(p.date_de_naissance || '')) ? String(p.date_de_naissance).slice(5, 7) + '/' + String(p.date_de_naissance).slice(0, 4) : null,
          nationalite: p.nationalite || null };
  });
}

// ---------- organigramme : remontée par les dirigeants personnes morales (indice de contrôle, pas preuve de détention) ----------
async function organigramme(racine, rangs = 3) {
  const noeuds = new Map(), liens = [];
  noeuds.set(racine.siren, { ...fiche(racine), rang: 0, dirigeants: dirigeantsDe(racine) });
  let front = [racine];
  for (let r = 1; r <= rangs && front.length; r++) {
    const suivant = [];
    for (const x of front) {
      for (const d of dirigeantsDe(x).filter((d) => d.nature === 'morale' && d.controle)) {
        liens.push({ de: d.siren, vers: x.siren, nature: 'dirige', qualite: d.qualite });
        if (noeuds.has(d.siren) || noeuds.size >= 25) continue;
        let m = null; try { m = await parSiren(d.siren); } catch (e) { /* société introuvable : nœud réduit */ }
        noeuds.set(d.siren, m ? { ...fiche(m), rang: r, dirigeants: dirigeantsDe(m) } : { siren: d.siren, denomination: d.denomination, rang: r, dirigeants: [], introuvable: true });
        if (m) suivant.push(m);
      }
    }
    front = suivant;
  }
  return { noeuds: [...noeuds.values()], liens };
}

// ---------- bénéficiaires effectifs : relais unique de VITIS vers l'INPI (envoi 150 de VITIS) ----------
async function beneficiaires(siren, req, qui) {
  // 11/12/2026 : le jeton machine (RBE_JETON) est facultatif. Sans lui, NOSCO relaie la connexion CARNET de la personne :
  // VITIS vérifie lui-même auprès de CARNET qu'elle a VITIS, FUSION, MARTEAU ou REDPAR (outils admis par son relais).
  const jeton = String(process.env.RBE_JETON || '');
  const entetes = {};
  if (jeton.length >= 32) Object.assign(entetes, { 'X-Fidal-Jeton': jeton, 'X-Fidal-Outil': 'nosco' });
  else {
    const carnet = String((req && req.headers && req.headers['x-carnet-jeton']) || '');
    if (!carnet) return { erreur: 'bénéficiaires effectifs non lus : connexion CARNET absente' };
    const acces = (qui && qui.acces) || {};
    const outil = ['vitis', 'fusion', 'marteau', 'redpar'].find((o) => Number(acces[o]) > 0);
    if (!outil) return { erreur: 'bénéficiaires effectifs non lus : ils passent par VITIS, et votre compte n’a ni VITIS, ni FUSION, ni MARTEAU, ni REDPAR' };
    Object.assign(entetes, { 'X-Carnet-Jeton': carnet, 'X-Fidal-Outil': outil });
  }
  try {
    const r = await fetch(VITIS + '/api/rne?be=' + siren, { headers: entetes, signal: AbortSignal.timeout(20000) });
    const d = await r.json().catch(() => null);
    if (!r.ok) return { erreur: (d && d.erreur) || 'VITIS — HTTP ' + r.status };
    return d;
  } catch (e) { return { erreur: 'VITIS ne répond pas (' + String(e.message || e).slice(0, 80) + ')' }; }
}

// ---------- registre national des gels (DG Trésor) : fichier public, lu au plus toutes les six heures ----------
let gels = null, gelsLe = 0, gelsDate = null;
function lireGels(brut) {
  // structure tolérante : on cherche les fiches (objets portant « Nom » et « Nature ») où qu'elles soient
  const out = [];
  (function parcourir(x, p) {
    if (!x || typeof x !== 'object' || p > 8) return;
    if (Array.isArray(x)) { x.forEach((y) => parcourir(y, p + 1)); return; }
    if (typeof x.Nom === 'string' && (x.Nature || x.RegistreDetail)) {
      const prenoms = [], alias = [];
      (Array.isArray(x.RegistreDetail) ? x.RegistreDetail : []).forEach((det) => {
        const t = String(det && det.TypeChamp || '').toUpperCase();
        (Array.isArray(det && det.Valeur) ? det.Valeur : []).forEach((v) => {
          if (t === 'PRENOM' && v && v.Prenom) prenoms.push(v.Prenom);
          if (t === 'ALIAS' && v && v.Alias) alias.push(v.Alias);
        });
      });
      out.push({ id: x.IdRegistre || null, nature: String(x.Nature || ''), nom: x.Nom, prenoms, alias });
      return;
    }
    Object.values(x).forEach((y) => parcourir(y, p + 1));
  })(brut, 0);
  return out;
}
async function registreGels() {
  if (gels && Date.now() - gelsLe < 6 * 3600e3) return gels;
  const r = await fetch(GELS, { headers: { Accept: 'application/json', 'User-Agent': 'NOSCO FIDAL Notaires (verification LCB-FT)' }, signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error('registre des gels — HTTP ' + r.status);
  const brut = await r.json();
  gels = lireGels(brut).map((g) => ({ ...g, cleNom: sansAccent(g.nom), clePrenoms: g.prenoms.map(sansAccent), cleAlias: g.alias.map(sansAccent) }));
  gelsLe = Date.now(); gelsDate = (brut && (brut.Publications && brut.Publications.DatePublication)) || null;
  return gels;
}
// Correspondance : même nom (ou alias) ET, pour une personne physique, au moins un prénom commun. Le résultat n'est qu'un
// SIGNAL : un homonyme se lève par la date de naissance et la nationalité, à vérifier à la main sur la fiche du registre.
async function cribler(personne) {
  try {
    const liste = await registreGels();
    const nom = sansAccent(personne.nom || personne.denomination), pren = sansAccent(personne.prenoms || '').split(' ').filter(Boolean);
    if (!nom) return { statut: 'non criblé', motif: 'nom absent' };
    const morale = personne.nature === 'morale';
    const touches = liste.filter((g) => {
      const memeNom = g.cleNom === nom || g.cleAlias.includes(nom) || g.cleAlias.includes((pren.join(' ') + ' ' + nom).trim());
      if (!memeNom) return false;
      if (morale) return !/physique/i.test(g.nature);
      if (/morale/i.test(g.nature)) return false;
      return !pren.length || g.clePrenoms.some((p) => pren.some((q) => p.split(' ').includes(q)));
    }).slice(0, 5).map((g) => ({ id: g.id, nature: g.nature, nom: g.nom, prenoms: g.prenoms.join(' ') }));
    return touches.length ? { statut: 'à vérifier', correspondances: touches, registre_du: gelsDate } : { statut: 'aucune correspondance', registre_du: gelsDate };
  } catch (e) {
    return { statut: 'registre injoignable', motif: String(e.message || e).slice(0, 120) };
  }
}

// ---------- liste des vérifications PROPOSÉE (contenu exact et sources à trancher par JFD ; références à contrôler) ----------
// Chaque pièce : id stable, pour qui, libellé, référence. La liste dépend de ce qui a été trouvé (dirigeants, bénéficiaires).
const REF = {
  ident: 'C. mon. fin., art. L. 561-5 et R. 561-5 (identification et vérification de l\'identité) — à contrôler sur Légifrance',
  be: 'C. mon. fin., art. L. 561-2-2 et R. 561-1 et s. (bénéficiaire effectif) ; art. R. 561-7 — à contrôler sur Légifrance',
  ppe: 'C. mon. fin., art. L. 561-10 et R. 561-18 (personne politiquement exposée) — à contrôler sur Légifrance',
  relation: 'C. mon. fin., art. L. 561-5-1 (objet et nature de la relation d\'affaires) — à contrôler sur Légifrance',
  gel: 'C. mon. fin., art. L. 562-1 et s. (gel des avoirs) ; registre national des gels, DG Trésor',
  conserv: 'C. mon. fin., art. L. 561-12 (conservation cinq ans) — à contrôler sur Légifrance',
};
function listeSociete(soc, dirigeants, bes) {
  const L = [];
  const p = (id, qui, libelle, ref, nature) => L.push({ id, qui, libelle, ref, nature: nature || 'piece' });
  p('soc|kbis', soc.denomination, 'Extrait d\'immatriculation de moins de trois mois', REF.ident);
  p('soc|statuts', soc.denomination, 'Statuts à jour, certifiés conformes par le représentant légal', REF.ident);
  p('soc|rbe', soc.denomination, 'Extrait du registre des bénéficiaires effectifs (ou déclaration à jour)', REF.be);
  p('soc|pouvoirs', soc.denomination, 'Pouvoirs du signataire (délibération, délégation, mandat)', REF.ident);
  p('soc|relation', soc.denomination, 'Objet et nature de l\'opération, origine des fonds engagés', REF.relation, 'question');
  dirigeants.filter((d) => d.nature === 'physique').forEach((d) => {
    const qui = [d.prenoms, d.nom].filter(Boolean).join(' ') + (d.qualite ? ' (' + d.qualite + ')' : '');
    const k = 'pp|' + sansAccent(d.nom) + '|' + sansAccent(d.prenoms).split(' ')[0];
    p(k + '|identite', qui, 'Pièce d\'identité officielle en cours de validité, avec photographie', REF.ident);
    p(k + '|ppe', qui, 'Déclaration sur la qualité de personne politiquement exposée (lui-même ou un proche)', REF.ppe, 'question');
  });
  bes.forEach((b) => {
    const qui = [b.prenoms, b.nom].filter(Boolean).join(' ') + ' (bénéficiaire effectif' + (b.capital_pct != null ? ', ' + String(b.capital_pct).replace('.', ',') + ' % du capital' : '') + ')';
    const k = 'pp|' + sansAccent(b.nom) + '|' + sansAccent(b.prenoms).split(' ')[0];
    if (!L.some((x) => x.id === k + '|identite')) p(k + '|identite', qui, 'Pièce d\'identité officielle en cours de validité, avec photographie', REF.ident);
    if (!L.some((x) => x.id === k + '|ppe')) p(k + '|ppe', qui, 'Déclaration sur la qualité de personne politiquement exposée (lui-même ou un proche)', REF.ppe, 'question');
    p(k + '|detention', qui, 'Justificatif de la détention (registre des mouvements de titres, organigramme certifié)', REF.be);
  });
  p('soc|gel', soc.denomination, 'Criblage de la société, des dirigeants et des bénéficiaires effectifs sur le registre national des gels', REF.gel, 'controle');
  p('soc|conservation', soc.denomination, 'Classement des pièces au dossier (conservation cinq ans après la fin de la relation)', REF.conserv, 'controle');
  return L;
}

// ---------- suivi des vérifications (base Neon commune) ----------
let _sql = null, _table = false;
function base() { if (!process.env.DATABASE_URL) return null; _sql ??= neon(process.env.DATABASE_URL); return _sql; }
async function table(sql) {
  if (_table) return;
  await sql`CREATE TABLE IF NOT EXISTS nosco_suivi (cle text PRIMARY KEY, maj timestamptz NOT NULL DEFAULT now(), par text, etat jsonb NOT NULL DEFAULT '{}'::jsonb)`;
  _table = true;
}
const STATUTS = ['a_demander', 'demandee', 'recue', 'verifiee', 'sans_objet'];
function piecesPropres(x) {
  const out = {};
  Object.entries(x && typeof x === 'object' ? x : {}).slice(0, 300).forEach(([k, v]) => {
    if (!/^[\w|. -]{3,120}$/.test(k) || !v || !STATUTS.includes(v.statut)) return;
    out[k] = { statut: v.statut, le: /^\d{4}-\d{2}-\d{2}$/.test(String(v.le || '')) ? v.le : null, par: String(v.par || '').slice(0, 60), note: String(v.note || '').slice(0, 200) };
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(v.fin || ''))) out[k].fin = v.fin;   // v0.10 : date de fin de validité de la pièce d'identité
  });
  return out;
}

// 13/12/2026 (v0.8, arbitrages vocaux de JFD du 13/12) — état des vérifications d'un dossier, pour le VOYANT de l'onglet
// « Parties à l'acte » des outils maîtres : ROUGE si une correspondance au registre des gels n'est pas levée (la ligne
// « Criblage… » passée à « vérifiée » ou « sans objet » la lève) ; VERT si toutes les vérifications sont faites ; ORANGE sinon.
// 13/12/2026 (v0.10, durées de validité validées par JFD le 13/12) : une pièce d'identité vaut tant qu'elle n'est pas expirée
// (date « valable jusqu'au » saisie dans NOSCO) ; l'extrait d'immatriculation vaut trois mois à compter de sa date. Une pièce
// périmée ne compte plus comme vérifiée : elle repasse « à demander », avec la mention de sa péremption.
const jourISO = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
function perimee(id, e) {
  if (!e || (e.statut !== 'verifiee' && e.statut !== 'recue')) return '';
  const auj = jourISO(new Date());
  if (/\|identite$/.test(id) && e.fin && e.fin < auj) return 'pièce expirée le ' + e.fin.split('-').reverse().join('/');
  if (id === 'soc|kbis' && e.le) { const l = new Date(); l.setMonth(l.getMonth() - 3); if (e.le < jourISO(l)) return 'extrait de plus de trois mois (du ' + e.le.split('-').reverse().join('/') + ')'; }
  return '';
}
function etatDossier(liste, pieces, criblage) {
  const fait = (s) => s === 'verifiee' || s === 'sans_objet';
  const lignes = liste.map((p) => { const e = pieces[p.id] || {}, per = perimee(p.id, e);
    return { id: p.id, qui: p.qui, libelle: p.libelle + (per ? ' — ' + per + ', à redemander' : ''), nature: p.nature, statut: per ? 'a_demander' : STATUTS.includes(e.statut) ? e.statut : 'a_demander', le: e.le || null, ...(per ? { perimee: true } : {}) }; });
  const cribles = Object.values(criblage || {});
  const alertes = cribles.filter((c) => c.statut === 'à vérifier').map((c) => c.nom);
  const injoignable = cribles.some((c) => c.statut === 'registre injoignable');
  const levee = fait((pieces['soc|gel'] || {}).statut);
  const total = lignes.length, faites = lignes.filter((l) => fait(l.statut)).length, recues = lignes.filter((l) => l.statut === 'recue').length;
  const manquantes = total - faites;
  let voyant, motif;
  if (alertes.length && !levee) { voyant = 'rouge'; motif = (alertes.length > 1 ? alertes.length + ' correspondances' : 'Une correspondance') + ' au registre national des gels, à lever : ' + alertes.slice(0, 4).join(', ') + (alertes.length > 4 ? '…' : '') + '.'; }
  else if (!manquantes) { voyant = 'vert'; motif = 'Toutes les vérifications sont faites.'; }
  else { voyant = 'orange'; motif = manquantes + (manquantes > 1 ? ' vérifications restent' : ' vérification reste') + ' à faire sur ' + total + (injoignable ? ' ; registre des gels injoignable à l\'instant' : '') + '.'; }
  const personnes = [];
  lignes.forEach((l) => { let g = personnes.find((x) => x.qui === l.qui); if (!g) personnes.push(g = { qui: l.qui, pieces: [] });
    g.pieces.push({ id: l.id, libelle: l.libelle, nature: l.nature, statut: l.statut, le: l.le }); });
  return { voyant, motif, total, faites, recues, manquantes, alertes, personnes };
}

function jetonMachine(req) {
  const attendu = String(process.env.RBE_JETON || ''), recu = String((req.headers && req.headers['x-fidal-jeton']) || '');
  if (attendu.length < 32 || recu.length !== attendu.length) return false;
  return timingSafeEqual(Buffer.from(recu), Buffer.from(attendu));
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store');
  const q = req.query || {};
  autoriserOrigine(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    const machine = req.method === 'GET' && q.siren != null && jetonMachine(req);
    let qui = null;
    if (!machine) {
      qui = await verifierPersonne(req, OUTILS);
      if (!qui.ok) { if (qui.expire) res.setHeader('X-Acces', 'carnet'); return res.status(qui.code).json({ erreur: qui.message }); }
    }
    const nomQui = qui && qui.personne ? [qui.personne.prenom, qui.personne.nom].filter(Boolean).join(' ') : String(req.headers['x-fidal-outil'] || 'outil').slice(0, 20);

    if (req.method === 'POST') {
      let c = req.body; if (typeof c === 'string') { try { c = JSON.parse(c); } catch { c = null; } }
      if (!c || (c.action !== 'suivi' && c.action !== 'detention')) return res.status(400).json({ erreur: 'action inconnue' });
      const cle = String(c.cle || '').trim().slice(0, 80);
      if (!/^[\w.-]{3,80}$/.test(cle)) return res.status(400).json({ erreur: 'clé de dossier illisible (SIREN ou référence)' });
      const sql = base(); if (!sql) return res.status(503).json({ erreur: 'base non branchée : DATABASE_URL absente du projet nosco' });
      await table(sql);
      if (c.action === 'detention') {
        const lien = String(c.lien || '');
        if (!/^\d{9}>\d{9}$/.test(lien)) return res.status(400).json({ erreur: 'lien illisible (SIREN>SIREN)' });
        const l = await sql`SELECT etat FROM nosco_suivi WHERE cle = ${cle}`;
        const detention = { ...((l[0] && l[0].etat && l[0].etat.detention) || {}) };
        if (c.pct == null) delete detention[lien];
        else {
          const p = Math.round(Number(c.pct) * 100) / 100, piece = String(c.piece || '').trim().slice(0, 160);
          if (!(p > 0 && p <= 100)) return res.status(400).json({ erreur: 'part entre 0,01 et 100 %' });
          if (piece.length < 4) return res.status(400).json({ erreur: 'pièce justificative à citer' });
          detention[lien] = { pct: p, piece, par: nomQui.slice(0, 60), le: new Date().toISOString().slice(0, 10) };
          // 11/12/2026 (v0.4) : associé société ajouté à la main par SIREN (absent des dirigeants) : identité gardée pour le dessin
          const ancien = (l[0] && l[0].etat && l[0].etat.detention && l[0].etat.detention[lien]) || {};
          if (c.ajout || ancien.ajout) Object.assign(detention[lien], { ajout: true, nom: String(c.nom || ancien.nom || '').slice(0, 120),
            nj: String(c.nj || ancien.nj || '').replace(/\D/g, '').slice(0, 6), siege: String(c.siege || ancien.siege || '').slice(0, 160) });
        }
        await sql`INSERT INTO nosco_suivi (cle, maj, par, etat) VALUES (${cle}, now(), ${nomQui}, ${JSON.stringify({ detention })}::jsonb)
          ON CONFLICT (cle) DO UPDATE SET maj = now(), par = EXCLUDED.par, etat = nosco_suivi.etat || EXCLUDED.etat`;
        return res.status(200).json({ ok: true, cle, detention });
      }
      const etat = { pieces: piecesPropres(c.pieces) };
      // 11/12/2026 : fusion des clés (les parts entre sociétés, gardées à côté, ne sont plus écrasées)
      await sql`INSERT INTO nosco_suivi (cle, maj, par, etat) VALUES (${cle}, now(), ${nomQui}, ${JSON.stringify(etat)}::jsonb)
        ON CONFLICT (cle) DO UPDATE SET maj = now(), par = EXCLUDED.par, etat = nosco_suivi.etat || EXCLUDED.etat`;
      return res.status(200).json({ ok: true, cle, n: Object.keys(etat.pieces).length });
    }
    if (req.method !== 'GET') return res.status(405).json({ erreur: 'méthode non admise' });

    if (q.suivi != null) {
      const cle = String(q.suivi).trim().slice(0, 80);
      const sql = base(); if (!sql) return res.status(200).json({ cle, pieces: {}, base: false });
      await table(sql);
      const l = await sql`SELECT maj, par, etat FROM nosco_suivi WHERE cle = ${cle}`;
      return res.status(200).json({ cle, base: true, pieces: l[0] ? (l[0].etat.pieces || {}) : {}, detention: l[0] ? (l[0].etat.detention || {}) : {}, maj: l[0] ? l[0].maj : null, par: l[0] ? l[0].par : null });
    }
    if (q.gel != null) {
      const r = await cribler({ nature: q.nature === 'morale' ? 'morale' : 'physique', nom: String(q.nom || '').slice(0, 120), prenoms: String(q.prenoms || '').slice(0, 120) });
      return res.status(200).json(r);
    }
    if (q.q != null) {
      const t = String(q.q).trim().slice(0, 120);
      if (t.length < 2) return res.status(400).json({ erreur: 'texte de recherche trop court' });
      const d = await annuaire({ q: t, per_page: '10' });
      return res.status(200).json({ resultats: (d.results ?? []).map(fiche) });
    }
    if (q.siren != null) {
      const s = String(q.siren).replace(/\D/g, '');
      if (s.length !== 9) return res.status(400).json({ erreur: 'siren requis (9 chiffres)' });
      const x = await parSiren(s);
      if (!x) return res.status(404).json({ erreur: 'société introuvable dans l\'annuaire des entreprises' });
      const [org, be] = await Promise.all([organigramme(x), beneficiaires(s, req, qui)]);
      const bes = Array.isArray(be && be.beneficiaires) ? be.beneficiaires.filter((b) => b.actif !== false) : [];
      const dirigeants = dirigeantsDe(x);
      // criblage : la société, les sociétés de la chaîne, les dirigeants personnes physiques, les bénéficiaires effectifs
      const aCribler = [
        ...org.noeuds.map((n) => ({ nature: 'morale', denomination: n.denomination, cle: 'pm|' + n.siren })),
        ...dirigeants.filter((d) => d.nature === 'physique').map((d) => ({ nature: 'physique', nom: d.nom, prenoms: d.prenoms, cle: 'pp|' + sansAccent(d.nom) + '|' + sansAccent(d.prenoms).split(' ')[0] })),
        ...bes.map((b) => ({ nature: 'physique', nom: b.nom, prenoms: b.prenoms, cle: 'pp|' + sansAccent(b.nom) + '|' + sansAccent(b.prenoms).split(' ')[0] })),
      ];
      const vus = new Set(), criblage = {};
      for (const p of aCribler) { if (vus.has(p.cle)) continue; vus.add(p.cle); criblage[p.cle] = { nom: p.denomination || [p.prenoms, p.nom].filter(Boolean).join(' '), ...(await cribler(p)) }; }
      // 13/12/2026 (v0.8) : avec &etat=1, l'état des vérifications du dossier (suivi gardé sous le SIREN) et son voyant
      const liste = listeSociete(fiche(x), dirigeants, bes);
      let etat = null;
      if (q.etat != null) {
        let pieces = {}, maj = null, par = null, branchee = false;
        const sql = base();
        if (sql) { await table(sql); branchee = true; const l = await sql`SELECT maj, par, etat FROM nosco_suivi WHERE cle = ${s}`;
          if (l[0]) { pieces = (l[0].etat && l[0].etat.pieces) || {}; maj = l[0].maj; par = l[0].par; } }
        etat = { ...etatDossier(liste, pieces, criblage), maj, par, base: branchee };
      }
      // 13/12/2026 (v0.9, arbitrage vocal de JFD du 13/12 : VÉRIFICATION PARTAGÉE dans l'étude) — une pièce d'identité déjà
      // « vérifiée » pour la même personne dans un AUTRE dossier est SIGNALÉE (dossier, date, auteur) ; rien n'est repris
      // d'office : la personne se reconnaît au nom et au premier prénom, un homonyme est possible, et la validité de la pièce
      // se contrôle à sa date. Le collaborateur confirme d'un clic dans NOSCO. Un échec de cette lecture ne bloque rien.
      const ailleurs = {};
      try {
        const cles = liste.map((p) => p.id).filter((id) => /^pp\|.+\|identite$/.test(id));
        const sqlA = base();
        if (sqlA && cles.length) {
          await table(sqlA);
          const l = await sqlA`SELECT cle, etat->'pieces' AS pieces FROM nosco_suivi WHERE cle <> ${s} AND etat->'pieces' ?| ${cles}::text[] ORDER BY maj DESC LIMIT 40`;
          for (const r of l) for (const k of cles) {
            const e = r.pieces && r.pieces[k];
            if (e && e.statut === 'verifiee' && !perimee(k, e) && (!ailleurs[k] || String(e.le || '') > String(ailleurs[k].le || ''))) ailleurs[k] = { dossier: String(r.cle).slice(0, 80), le: e.le || null, par: String(e.par || '').slice(0, 60), fin: e.fin || null };
          }
        }
      } catch (e) { console.log('[nosco] vérification partagée illisible', String(e && e.message || e).slice(0, 160)); }
      console.log('[nosco] consultation', s, 'par', machine ? 'outil ' + String(req.headers['x-fidal-outil'] || '?').slice(0, 20) : 'CARNET');
      return res.status(200).json({
        societe: fiche(x), dirigeants, organigramme: org,
        beneficiaires: bes, beneficiaires_erreur: be && be.erreur ? be.erreur : null,
        rne: be && be.societe_rne ? be.societe_rne : null,   // 12/12/2026 : capital et dirigeants datés, lus au RNE par VITIS
        criblage, liste, ailleurs, ...(etat ? { etat } : {}),
        interroge_le: new Date().toISOString(),
        sources: ['Annuaire des entreprises (recherche-entreprises.api.gouv.fr)', 'Registre national des entreprises — INPI, bénéficiaires effectifs (accès réservé, par VITIS)', 'Registre national des gels — DG Trésor'],
        avertissement: 'Organigramme reconstitué à partir des dirigeants personnes morales : indice de contrôle, pas preuve de détention du capital. Liste des vérifications : proposition à valider ; références à contrôler sur Légifrance.',
      });
    }
    return res.status(400).json({ erreur: 'paramètre attendu : q, siren, gel ou suivi' });
  } catch (e) {
    console.log('[nosco] erreur', String(e && e.message || e).slice(0, 200));
    return res.status(502).json({ erreur: 'NOSCO : ' + String(e && e.message || e).slice(0, 160) });
  }
}

export const _essai = { lireGels, dirigeantsDe, listeSociete, piecesPropres, sansAccent };
