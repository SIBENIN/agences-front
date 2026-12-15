import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api/client.js';
import { useReferentiels } from '../context/ReferentielsContext.jsx';
import { Dropzone, Field, Status } from '../components/FormControls.jsx';
import { EXPERIENCES_MAX_DEFAUT, PIECES, PIECES_MULTIPLES, piecesRequises } from '../lib/pieces.js';
import { jetonRecaptcha, prechargerRecaptcha } from '../lib/recaptcha.js';
import { ouvrirPaiement } from '../lib/fedapay.js';
import PhoneInput, { isValidPhoneNumber } from 'react-phone-number-input';
import libellesPays from 'react-phone-number-input/locale/fr';
// Drapeaux embarqués dans le bundle : par défaut, la bibliothèque les charge
// depuis purecatamphetamine.github.io, que la CSP du site bloque (à raison).
import drapeaux from 'react-phone-number-input/flags';
import 'react-phone-number-input/style.css';

/**
 * Formulaire public de recensement des agences de voyage et de tourisme :
 * demande de licence d'agence de voyage et de tourisme.
 *
 * Les chapitres reprennent ceux du scénario de demande de licence (étape 3,
 * « Ouverture et remplissage du formulaire ») : information sur la demande,
 * représentant légal, agence de voyage, implantation, statut vis-à-vis de
 * l'administration et documents à joindre, puis l'engagement.
 *
 * Le dossier part vers l'API (`POST /api/public/demandes`), les pièces
 * suivent par l'URL signée renvoyée par ce dépôt, puis l'API envoie
 * l'accusé de réception (`finalisationUrl`).
 */

const DRAFT_KEY = 'bj_av_public_draft';

const STEP_INFO = [
  'Représentant légal et gérant',
  "Informations sur l'agence",
  "Implantation de l'agence",
  'Pièces et casier',
  'Engagement et envoi'
];
const STEP_COUNT = STEP_INFO.length;

/**
 * Consentement au partage des données, à la suite des engagements du
 * référentiel : une mention de conformité du formulaire, pas un engagement
 * métier. Coché dans le même tableau `engagements`, en dernière position.
 */
const CONSENTEMENT_APDP =
  "J'autorise le partage des données de ce dossier avec les administrations concernées pour les besoins du recensement, conformément à la réglementation sur la protection des données à caractère personnel (APDP).";

/** Identité du gérant quand ce n'est pas le représentant légal (RNPP). */
const GERANT_VIDE = {
  gerantNpi: '', gerantNom: '', gerantPrenom: '', gerantNaissance: '', gerantSexe: '', gerantNationalite: '',
  gerantTel: '', gerantAdresse: '', gerantEmail: '', gerantPhoto: '', gerantNpiVerification: ''
};

function emptyData(nbEngagements = 2) {
  return {
    // Représentant légal (RNPP)
    npi: '', nom: '', prenom: '', naissance: '', sexe: '', nationalite: '', tel: '', adresse: '', email: '',
    photoRnpp: '', npiVerification: '',
    // Gérant : '' (pas encore répondu) | 'oui' (le représentant légal) |
    // 'non' (une autre personne, identifiée à son tour au RNPP).
    gerantEstRepresentant: '',
    ...GERANT_VIDE,
    // Agence. Le RCCM saisi est recherché à l'APIEX ; `entrepriseApiex` est
    // l'identifiant de l'entreprise retrouvée (vide : RCCM inconnu de
    // l'APIEX ou service indisponible, la raison sociale est alors saisie).
    entrepriseApiex: '',
    // Année de création reprise de l'APIEX : l'année de démarrage n'est
    // alors plus modifiable.
    anneeApiex: '',
    raisonSociale: '', rccm: '', ifu: '', nomCommercial: '', telAgence: '', anneeDemarrage: '',
    categorie: '', regime: '', regimeAutre: '',
    // Implantation
    typeStructure: '', departement: '', commune: '', arrondissement: '', quartier: '', carreMaison: '',
    lotReference: '', gpsLatitude: '', gpsLongitude: '', indicationGeo: '', siteWeb: '', adressePostale: '',
    engagements: Array(nbEngagements).fill(false),
    // Fichiers, par clé de pièce : toujours une liste (un fichier pour les
    // pièces simples). Ils ne survivent pas au brouillon.
    uploads: {}
  };
}

const EMAIL_RE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;
const vide = (v) => v === undefined || v === null || !String(v).trim();

/** RCCM tel que l'API l'interroge : majuscules, espaces simples. */
const normaliserRccm = (v) => String(v || '').trim().replace(/\s+/g, ' ').toUpperCase();

/** Recherche APIEX vide. phase : idle | loading | trouvee | introuvable | echec | invalide | sans-npi */
const APIEX_VIDE = { phase: 'idle', rccm: '', entreprise: null, message: '' };

/** Le RCCM saisi a-t-il été recherché à l'APIEX (avec ou sans résultat) ? */
const rccmRecherche = (apiex, rccm) =>
  ['trouvee', 'introuvable', 'echec'].includes(apiex?.phase) && apiex.rccm === normaliserRccm(rccm);


/** Champs sans lesquels on ne peut pas quitter une étape. */
function champsRequisManquants(n, d, ctx) {
  const m = [];
  const exiger = (champ) => { if (vide(d[champ])) m.push(champ); };

  if (n === 1) {
    if (!d.npiVerification) m.push('npi');
    exiger('email');
    // Gérant : demandé dès l'étape 1, juste après le représentant légal.
    if (!d.gerantEstRepresentant) m.push('gerant');
    if (d.gerantEstRepresentant === 'non' && !d.gerantNpiVerification) m.push('gerantNpi');
  } else if (n === 2) {
    if (ctx.apiex?.phase === 'loading') m.push('apiex');
    exiger('rccm');
    if (!vide(d.rccm) && !rccmRecherche(ctx.apiex, d.rccm)) m.push('rccmRecherche');
    ['raisonSociale', 'nomCommercial', 'telAgence', 'anneeDemarrage', 'categorie', 'regime'].forEach(exiger);
    if (d.regime === 'autre') exiger('regimeAutre');
  } else if (n === 3) {
    exiger('typeStructure');
    if (d.typeStructure === 'physique') {
      ['departement', 'commune', 'arrondissement', 'quartier'].forEach(exiger);
      exiger('indicationGeo');
    }
    if (d.typeStructure === 'en_ligne') exiger('siteWeb');
  } else if (n === 4) {
    if (ctx.casier?.phase !== 'done') m.push('casier');
    piecesRequises(d).forEach((cle) => {
      if (!(d.uploads[cle] || []).length) m.push('piece-' + cle);
    });
  } else if (n === 5) {
    for (let i = 0; i < ctx.nbEngagements; i++) {
      if (!d.engagements[i]) m.push('engagement-' + i);
    }
  }
  return m;
}

/** Valeurs saisies mais malformées. */
function validateStep(n, d) {
  const err = {};
  if (n === 1 && !vide(d.email) && !EMAIL_RE.test(String(d.email).trim())) err.email = 'Adresse email invalide';
  if (n === 1 && d.gerantEstRepresentant === 'non') {
    if (!vide(d.gerantEmail) && !EMAIL_RE.test(String(d.gerantEmail).trim())) err.gerantEmail = 'Adresse email invalide';
    if (!vide(d.gerantNpi) && String(d.gerantNpi).trim() === String(d.npi).trim()) {
      err.gerantNpi = 'Ce NPI est celui du représentant légal : répondez « Oui » à la question précédente.';
    }
  }
  // Numéro au format international (+229…), contrôlé selon le plan de
  // numérotation du pays choisi.
  if (n === 2 && !vide(d.telAgence) && !isValidPhoneNumber(String(d.telAgence))) err.telAgence = 'Numéro de téléphone invalide pour ce pays';
  if (n === 3) {
    const lat = Number(String(d.gpsLatitude).replace(',', '.'));
    const lng = Number(String(d.gpsLongitude).replace(',', '.'));
    if (!vide(d.gpsLatitude) && (Number.isNaN(lat) || lat < -90 || lat > 90)) err.gpsLatitude = 'Latitude invalide';
    if (!vide(d.gpsLongitude) && (Number.isNaN(lng) || lng < -180 || lng > 180)) err.gpsLongitude = 'Longitude invalide';
    if (vide(d.gpsLatitude) !== vide(d.gpsLongitude)) err.gpsLatitude = 'Renseignez la latitude et la longitude';
    if (!vide(d.siteWeb) && !/^(https?:\/\/)?[^\s.]+\.[^\s]{2,}$/i.test(String(d.siteWeb).trim())) err.siteWeb = 'Adresse de site invalide';
  }
  return err;
}

const nombre = (v) => (vide(v) ? null : Number(String(v).replace(',', '.')));

/** Choix exclusif rendu en cartes (catégorie, régime, type de structure…). */
function Choix({ name, options, value, onChange, colonnes }) {
  return (
    <div className={'choice-row choice-row--wrap' + (colonnes ? ` choice-row--${colonnes}` : '')} role="radiogroup">
      {options.map((opt) => (
        <label className={'choice-card choice-card--boxed' + (value === opt.value ? ' is-checked' : '')} key={opt.value}>
          <input type="radio" name={name} value={opt.value} checked={value === opt.value} onChange={() => onChange(opt.value)} />
          {opt.label}
        </label>
      ))}
    </div>
  );
}

const formatMontant = (n) => (n || n === 0 ? new Intl.NumberFormat('fr-FR').format(n) + ' FCFA' : '—');

const libelle = (options, valeur) => (options.find((o) => o.value === valeur) || {}).label || valeur || '—';

export default function InscriptionPage() {
  const {
    departements, communesParDepartement, engagements: engagementsRef, categories, regimes,
    typesStructure, anneeDemarrageMin, experiencesMax, parametres
  } = useReferentiels();

  const engagementsAffiches = [...engagementsRef, CONSENTEMENT_APDP];
  const maxExperiences = Number(experiencesMax) || EXPERIENCES_MAX_DEFAUT;

  const [step, setStep] = useState(1);
  const [maxStepReached, setMaxStepReached] = useState(1);
  const [data, setData] = useState(() => emptyData(engagementsAffiches.length));
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState(null);
  const [submitError, setSubmitError] = useState('');
  const [created, setCreated] = useState(null);

  // NPI / RNPP
  const [npiPhase, setNpiPhase] = useState('idle'); // idle | loading | otp | verifying | verified
  const [npiStatus, setNpiStatus] = useState(null);
  const [npiSession, setNpiSession] = useState(null);
  const [otpValue, setOtpValue] = useState('');
  // NPI du gérant, quand ce n'est pas le représentant légal : même parcours
  // (code envoyé au téléphone du gérant inscrit au RNPP).
  const [gerantPhase, setGerantPhase] = useState('idle'); // idle | loading | otp | verifying | verified
  const [gerantStatus, setGerantStatus] = useState(null);
  const [gerantSession, setGerantSession] = useState(null);
  const [gerantOtp, setGerantOtp] = useState('');
  // IFU / DGI : dernier IFU réellement soumis à la DGI.
  const [ifuStatus, setIfuStatus] = useState(null);
  const [ifuLoading, setIfuLoading] = useState(false);
  const [ifuVerifie, setIfuVerifie] = useState('');
  const [gpsStatus, setGpsStatus] = useState(null);
  // APIEX : entreprise retrouvée à partir du RCCM saisi (cf. APIEX_VIDE).
  const [apiex, setApiex] = useState(APIEX_VIDE);
  // Casier judiciaire du gérant (CNCJ) et frais dus.
  // phase : idle | loading | done | echec | sans-npi | gerant-expire
  const [casier, setCasier] = useState({ phase: 'idle' });
  const [montants, setMontants] = useState(null);
  // Frais réglés et vérifiés par l'API ({ montant, reference, … }) : le
  // dépôt l'exige. Relu à l'API à chaque reprise, jamais du brouillon.
  const [paiement, setPaiement] = useState(null);
  const [paiementStatus, setPaiementStatus] = useState(null);
  // Transaction FedaPay ouverte et pas encore conclue : gardée au brouillon
  // pour la reprendre (onglet fermé pendant la confirmation de l'opérateur,
  // retour d'un 3-D Secure bancaire) au lieu d'en ouvrir une seconde.
  const [transactionEnCours, setTransactionEnCours] = useState(null);
  const paiementRepris = useRef(false);

  const restored = useRef(false);
  const recaptchaSiteKey = parametres.recaptchaSiteKey;
  useEffect(() => { prechargerRecaptcha(recaptchaSiteKey); }, [recaptchaSiteKey]);

  const anneeCourante = new Date().getFullYear();
  const annees = [];
  for (let a = anneeCourante; a >= (Number(anneeDemarrageMin) || 1960); a--) annees.push(a);

  const communesProposees = communesParDepartement[data.departement] || [];
  const pieces = piecesRequises(data);

  // --- brouillon local ------------------------------------------------------

  useEffect(() => {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        const base = emptyData(engagementsAffiches.length);
        const merged = {
          ...base,
          ...saved.data,
          uploads: {},
          engagements: (saved.data && saved.data.engagements) || base.engagements
        };
        setData(merged);
        setStep(Math.min(saved.step || 1, STEP_COUNT));
        setMaxStepReached(Math.min(saved.maxStepReached || 1, STEP_COUNT));
        if (saved.ifuVerifie) setIfuVerifie(saved.ifuVerifie);
        if (saved.apiex && ['trouvee', 'introuvable'].includes(saved.apiex.phase)) {
          setApiex({ ...APIEX_VIDE, ...saved.apiex });
        } else if (merged.entrepriseApiex) {
          // Brouillon d'une version précédente du formulaire : la recherche
          // du RCCM est à refaire.
          setData((d) => ({ ...d, entrepriseApiex: '', raisonSociale: '', ifu: '' }));
        }
        if (saved.transactionEnCours) setTransactionEnCours(saved.transactionEnCours);
        if (saved.npiVerified && merged.npi && merged.npiVerification) {
          setNpiPhase('verified');
          setNpiStatus({ kind: 'success', text: '✓ Identité confirmée et retrouvée au RNPP (ANIP).' });
        }
        if (merged.gerantEstRepresentant === 'non' && merged.gerantNpiVerification) {
          setGerantPhase('verified');
          setGerantStatus({ kind: 'success', text: '✓ Identité du gérant confirmée et retrouvée au RNPP (ANIP).' });
        }
      }
    } catch (err) {
      // brouillon illisible -> on repart de zéro
    }
    restored.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!restored.current || created) return;
    const { uploads, photoRnpp, gerantPhoto, ...sansFichiers } = data;
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        step, maxStepReached, data: sansFichiers, ifuVerifie, npiVerified: npiPhase === 'verified',
        apiex: ['trouvee', 'introuvable'].includes(apiex.phase) ? apiex : null,
        transactionEnCours
      }));
    } catch (err) {
      // stockage indisponible (navigation privée) : pas de brouillon
    }
  }, [step, maxStepReached, data, ifuVerifie, npiPhase, apiex, transactionEnCours, created]);

  // --- helpers d'état -------------------------------------------------------

  function patch(fields) {
    setData((d) => ({ ...d, ...fields }));
  }

  function setUpload(cle, fichiers) {
    setData((d) => ({ ...d, uploads: { ...d.uploads, [cle]: fichiers } }));
  }

  function toggleEngagement(i) {
    setData((d) => {
      const next = [...d.engagements];
      next[i] = !next[i];
      return { ...d, engagements: next };
    });
  }

  function reinitialiserFormulaire({ remonter = true } = {}) {
    setData(emptyData(engagementsAffiches.length));
    setStep(1);
    setMaxStepReached(1);
    setErrors({});
    setSubmitting(false);
    setSubmitError('');
    setSubmitStatus(null);
    setCreated(null);
    setNpiPhase('idle');
    setNpiSession(null);
    setOtpValue('');
    setNpiStatus(null);
    setGerantPhase('idle');
    setGerantSession(null);
    setGerantOtp('');
    setGerantStatus(null);
    setIfuStatus(null);
    setIfuVerifie('');
    setGpsStatus(null);
    setApiex(APIEX_VIDE);
    setCasier({ phase: 'idle' });
    setMontants(null);
    setPaiement(null);
    setPaiementStatus(null);
    setTransactionEnCours(null);
    try { localStorage.removeItem(DRAFT_KEY); } catch (err) { /* rien */ }
    if (remonter) window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // --- RNPP / ANIP ----------------------------------------------------------

  const npiLocked = npiPhase === 'verified';

  function messageOtp(session) {
    const base = `Un code à 6 chiffres vient d'être envoyé au ${session.telephoneMasque}, numéro rattaché à ce NPI au RNPP.`;
    return session.otpDemo ? `${base} Code de démonstration : ${session.otpDemo}.` : base;
  }

  async function npiLookup() {
    const npi = data.npi.trim();
    if (!/^\d{10}$/.test(npi)) {
      setNpiStatus({ kind: 'error', text: 'Le NPI du représentant légal doit comporter exactement 10 chiffres.' });
      return;
    }
    setNpiPhase('loading');
    setNpiStatus({ kind: 'loading', text: 'Interrogation du RNPP (ANIP)…' });
    try {
      const session = await api.npiLookup(npi, await jetonRecaptcha(recaptchaSiteKey, 'npi_lookup'));
      setNpiSession(session);
      setOtpValue('');
      setNpiPhase('otp');
      setNpiStatus({ kind: 'info', hint: messageOtp(session), text: '' });
    } catch (err) {
      setNpiPhase('idle');
      setNpiStatus({ kind: 'error', text: err.message });
    }
  }

  async function npiResendOtp() {
    if (!npiSession) return;
    setNpiStatus({ kind: 'loading', text: 'Envoi d’un nouveau code…' });
    try {
      const session = await api.npiResend(npiSession.requestId);
      const suivante = { ...npiSession, ...session };
      setNpiSession(suivante);
      setOtpValue('');
      setNpiStatus({ kind: 'info', hint: messageOtp(suivante), text: '' });
    } catch (err) {
      if (err.status === 410) annulerVerificationNpi();
      setNpiStatus({ kind: 'error', text: err.message });
    }
  }

  async function npiVerifyOtp() {
    if (!npiSession) return;
    setNpiPhase('verifying');
    setNpiStatus({ kind: 'loading', text: 'Vérification du code…' });
    try {
      const { identite, photo, verificationToken } = await api.npiConfirm(npiSession.requestId, otpValue.trim());
      patch({
        nom: identite.nom,
        prenom: identite.prenom,
        naissance: identite.naissance,
        sexe: identite.sexe,
        nationalite: identite.nationalite || '',
        tel: identite.tel,
        adresse: identite.adresse,
        photoRnpp: photo || '',
        npiVerification: verificationToken
      });
      setNpiPhase('verified');
      setNpiSession(null);
      setOtpValue('');
      setNpiStatus({ kind: 'success', text: '✓ Identité confirmée et retrouvée au RNPP (ANIP).' });
    } catch (err) {
      if (err.status === 410 || err.status === 429) {
        annulerVerificationNpi();
        setNpiStatus({ kind: 'error', text: err.message });
        return;
      }
      setNpiPhase('otp');
      setNpiStatus({ kind: 'error', hint: npiSession ? messageOtp(npiSession) : '', text: err.message });
    }
  }

  function annulerVerificationNpi() {
    setNpiPhase('idle');
    setNpiSession(null);
    setOtpValue('');
    setNpiStatus(null);
    patch({ photoRnpp: '', npiVerification: '' });
  }

  /**
   * Le NPI change : l'entreprise retrouvée était gardée par l'API pour
   * l'ancienne vérification, la recherche du RCCM est à refaire.
   */
  function oublierEntreprises() {
    setApiex(APIEX_VIDE);
    if (data.entrepriseApiex) {
      patch({
      entrepriseApiex: '', raisonSociale: '', ifu: '', anneeApiex: '',
      // L'année venait de l'APIEX : elle redevient à choisir.
      ...(data.anneeApiex ? { anneeDemarrage: '' } : {})
    });
      setIfuVerifie('');
      setIfuStatus(null);
    }
  }

  /** « Modifier le NPI » : le représentant change, l'identité est à refaire. */
  function npiEdit() {
    annulerVerificationNpi();
    oublierEntreprises();
    setCasier({ phase: 'idle' });
    setMontants(null);
    setPaiement(null);
    setPaiementStatus(null);
    setTransactionEnCours(null);
    patch({ nom: '', prenom: '', naissance: '', sexe: '', nationalite: '', tel: '', adresse: '' });
  }

  // --- Gérant ---------------------------------------------------------------

  const gerantLocked = gerantPhase === 'verified';

  function messageOtpGerant(session) {
    const base = `Un code à 6 chiffres vient d'être envoyé au ${session.telephoneMasque}, numéro du gérant au RNPP. Demandez-le au gérant pour confirmer son identité.`;
    return session.otpDemo ? `${base} Code de démonstration : ${session.otpDemo}.` : base;
  }

  /**
   * Le gérant change : son casier judiciaire, et donc les frais, sont à
   * reconsulter. Un paiement déjà réglé reste acquis.
   */
  function oublierCasier() {
    setCasier({ phase: 'idle' });
    setMontants(null);
  }

  /** « Le représentant légal est-il aussi le gérant ? » */
  function choisirGerant(valeur) {
    if (valeur === data.gerantEstRepresentant) return;
    if (valeur === 'oui') annulerVerificationGerant({ effacerNpi: true });
    patch({ gerantEstRepresentant: valeur });
    oublierCasier();
    setErrors((e) => ({ ...e, gerantNpi: undefined, gerantEmail: undefined }));
  }

  /** NPI et preuve du gérant pour l'API, quand ce n'est pas le représentant. */
  function gerantPourCasier() {
    return data.gerantEstRepresentant === 'non'
      ? { gerantNpi: data.gerantNpi.trim(), gerantVerificationToken: data.gerantNpiVerification || null }
      : {};
  }

  async function gerantLookup() {
    const npi = data.gerantNpi.trim();
    if (!/^\d{10}$/.test(npi)) {
      setGerantStatus({ kind: 'error', text: 'Le NPI du gérant doit comporter exactement 10 chiffres.' });
      return;
    }
    if (npi === data.npi.trim()) {
      setGerantStatus({ kind: 'error', text: 'Ce NPI est celui du représentant légal : répondez « Oui » à la question précédente.' });
      return;
    }
    setGerantPhase('loading');
    setGerantStatus({ kind: 'loading', text: 'Interrogation du RNPP (ANIP)…' });
    try {
      const session = await api.npiLookup(npi, await jetonRecaptcha(recaptchaSiteKey, 'npi_lookup'));
      setGerantSession(session);
      setGerantOtp('');
      setGerantPhase('otp');
      setGerantStatus({ kind: 'info', hint: messageOtpGerant(session), text: '' });
    } catch (err) {
      setGerantPhase('idle');
      setGerantStatus({ kind: 'error', text: err.message });
    }
  }

  async function gerantResendOtp() {
    if (!gerantSession) return;
    setGerantStatus({ kind: 'loading', text: 'Envoi d’un nouveau code…' });
    try {
      const session = await api.npiResend(gerantSession.requestId);
      const suivante = { ...gerantSession, ...session };
      setGerantSession(suivante);
      setGerantOtp('');
      setGerantStatus({ kind: 'info', hint: messageOtpGerant(suivante), text: '' });
    } catch (err) {
      if (err.status === 410) annulerVerificationGerant();
      setGerantStatus({ kind: 'error', text: err.message });
    }
  }

  async function gerantVerifyOtp() {
    if (!gerantSession) return;
    setGerantPhase('verifying');
    setGerantStatus({ kind: 'loading', text: 'Vérification du code…' });
    try {
      const { identite, photo, verificationToken } = await api.npiConfirm(gerantSession.requestId, gerantOtp.trim());
      patch({
        gerantNom: identite.nom,
        gerantPrenom: identite.prenom,
        gerantNaissance: identite.naissance,
        gerantSexe: identite.sexe,
        gerantNationalite: identite.nationalite || '',
        gerantTel: identite.tel,
        gerantAdresse: identite.adresse,
        gerantPhoto: photo || '',
        gerantNpiVerification: verificationToken
      });
      setGerantPhase('verified');
      setGerantSession(null);
      setGerantOtp('');
      oublierCasier();
      setGerantStatus({ kind: 'success', text: '✓ Identité du gérant confirmée et retrouvée au RNPP (ANIP).' });
    } catch (err) {
      if (err.status === 410 || err.status === 429) {
        annulerVerificationGerant();
        setGerantStatus({ kind: 'error', text: err.message });
        return;
      }
      setGerantPhase('otp');
      setGerantStatus({ kind: 'error', hint: gerantSession ? messageOtpGerant(gerantSession) : '', text: err.message });
    }
  }

  /** Repart de zéro pour le gérant ; `effacerNpi` vide aussi le NPI saisi. */
  function annulerVerificationGerant({ effacerNpi = false } = {}) {
    setGerantPhase('idle');
    setGerantSession(null);
    setGerantOtp('');
    setGerantStatus(null);
    oublierCasier();
    // eslint-disable-next-line no-unused-vars
    const { gerantNpi, gerantEmail, ...identite } = GERANT_VIDE;
    patch(effacerNpi ? GERANT_VIDE : identite);
  }

  // --- APIEX : entreprise retrouvée par son RCCM ----------------------------

  /** Reprend dans le formulaire les informations de l'entreprise retrouvée. */
  /** Département et commune correspondant à une ville de l'APIEX (« Cotonou »). */
  function lieuDeLaVille(ville) {
    const cle = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
    if (!cle(ville)) return null;
    for (const [departement, communes] of Object.entries(communesParDepartement)) {
      const commune = communes.find((c) => cle(c) === cle(ville));
      if (commune) return { departement, commune };
    }
    return null;
  }

  /**
   * Préremplit l'agence et son implantation avec la fiche de l'APIEX. Tout
   * reste modifiable, sauf l'année (création au RCCM) ; ce que le demandeur
   * a déjà saisi n'est pas écrasé.
   *
   * Commune : un quartier qui porte le nom d'une commune (« Sèmè-Kpodji »),
   * sinon la ville de l'APIEX (à défaut, celle du greffe du RCCM). Le
   * département en découle. L'arrondissement reste à saisir.
   */
  function appliquerEntreprise(entreprise) {
    const lieu = !data.commune ? (lieuDeLaVille(entreprise.quartier) || lieuDeLaVille(entreprise.ville)) : null;
    patch({
      entrepriseApiex: entreprise.id,
      raisonSociale: entreprise.raisonSociale,
      rccm: entreprise.rccm,
      ifu: entreprise.ifu || '',
      // L'APIEX ne donne le nom commercial que dans sa fiche détaillée : à
      // défaut, la raison sociale le propose.
      nomCommercial: data.nomCommercial || entreprise.nomCommercial || entreprise.raisonSociale || '',
      telAgence: data.telAgence || entreprise.telephone || '',
      anneeApiex: entreprise.anneeCreation ? String(entreprise.anneeCreation) : '',
      anneeDemarrage: entreprise.anneeCreation ? String(entreprise.anneeCreation) : data.anneeDemarrage,
      quartier: data.quartier || entreprise.quartier || '',
      lotReference: data.lotReference || entreprise.lotReference || '',
      carreMaison: data.carreMaison || entreprise.carreMaison || '',
      ...(lieu || {})
    });
    // Un IFU fourni par l'APIEX n'a pas à être revérifié à la DGI.
    setIfuVerifie(entreprise.ifu || '');
    setIfuStatus(null);
  }

  /** L'entreprise retrouvée ne vaut plus (autre RCCM) : ses données repartent. */
  function oublierEntrepriseRetrouvee() {
    if (!data.entrepriseApiex) return;
    patch({
      entrepriseApiex: '', raisonSociale: '', ifu: '', anneeApiex: '',
      // L'année venait de l'APIEX : elle redevient à choisir.
      ...(data.anneeApiex ? { anneeDemarrage: '' } : {})
    });
    setIfuVerifie('');
    setIfuStatus(null);
  }

  /** Saisie du RCCM : un autre numéro que celui recherché relance la recherche. */
  function modifierRccm(valeur) {
    patch({ rccm: valeur });
    if (apiex.phase !== 'idle' && apiex.phase !== 'loading' && normaliserRccm(valeur) !== apiex.rccm) {
      setApiex(APIEX_VIDE);
      oublierEntrepriseRetrouvee();
    }
  }

  /**
   * Recherche le RCCM saisi à l'APIEX (via l'API). Retrouvée : raison
   * sociale, IFU… sont repris et verrouillés. Inconnue, ou service
   * indisponible : le demandeur saisit la raison sociale lui-même.
   */
  async function rechercherEntreprise() {
    const rccm = normaliserRccm(data.rccm);
    if (!rccm) {
      setApiex({ ...APIEX_VIDE, phase: 'invalide', message: 'Saisissez le numéro RCCM de votre entreprise.' });
      return;
    }
    if (!data.npiVerification) {
      setApiex({ ...APIEX_VIDE, phase: 'sans-npi', rccm });
      return;
    }

    setApiex({ ...APIEX_VIDE, phase: 'loading', rccm });
    try {
      const { entreprise } = await api.apiexEntreprise(rccm, data.npi.trim(), data.npiVerification);
      setApiex({ ...APIEX_VIDE, phase: 'trouvee', rccm: normaliserRccm(entreprise.rccm), entreprise });
      appliquerEntreprise(entreprise);
    } catch (err) {
      oublierEntrepriseRetrouvee();
      const phase = { 404: 'introuvable', 403: 'sans-npi', 422: 'invalide' }[err.status] || 'echec';
      setApiex({ ...APIEX_VIDE, phase, rccm, message: err.message });
    }
  }

  /** Preuve du NPI expirée : retour à l'étape 1 pour la reprendre. */
  function reprendreVerificationNpi() {
    annulerVerificationNpi();
    oublierEntreprises();
    setCasier({ phase: 'idle' });
    setStep(1);
  }

  /** Preuve du NPI du gérant expirée : retour à l'étape 1 pour la reprendre. */
  function reprendreVerificationGerant() {
    annulerVerificationGerant();
    setStep(1);
  }

  // --- IFU / DGI ------------------------------------------------------------

  async function ifuVerify() {
    const ifu = data.ifu.trim();
    if (!/^\d{12,13}$/.test(ifu)) {
      setIfuStatus({ kind: 'error', text: "L'IFU doit comporter 12 ou 13 chiffres." });
      return;
    }
    setIfuLoading(true);
    setIfuStatus({ kind: 'loading', text: 'Vérification auprès de la DGI…' });
    try {
      const resultat = await api.ifuVerify(ifu);
      setIfuVerifie(ifu);
      setIfuStatus(resultat.actif
        ? { kind: 'success', text: resultat.message }
        : { kind: 'warning', text: resultat.message });
    } catch (err) {
      if (err.status === 404) {
        setIfuVerifie(ifu);
        setIfuStatus({ kind: 'warning', text: err.message });
      } else if (err.status === 503) {
        // DGI indisponible : l'IFU est gardé et sera contrôlé par l'administration.
        setIfuVerifie(ifu);
        setIfuStatus({ kind: 'warning', text: 'Le service de la DGI est momentanément indisponible. Vous pouvez continuer : votre IFU sera vérifié par l’administration.' });
      } else {
        setIfuStatus({ kind: 'error', text: err.message });
      }
    } finally {
      setIfuLoading(false);
    }
  }

  // IFU donné par l'APIEX, donc verrouillé. Lu dans la fiche retrouvée et non
  // dans `data.ifu`, qui porte aussi l'IFU que le demandeur est en train de saisir.
  const ifuApiex = (data.entrepriseApiex && apiex.entreprise?.ifu) || '';
  const ifuAVerifier = data.ifu.trim() !== '' && data.ifu.trim() !== ifuVerifie;

  // --- Géolocalisation ------------------------------------------------------

  function localiser() {
    if (!navigator.geolocation) {
      setGpsStatus({ kind: 'error', text: "Votre navigateur ne permet pas la géolocalisation : saisissez les coordonnées." });
      return;
    }
    setGpsStatus({ kind: 'loading', text: 'Recherche de votre position…' });
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        patch({ gpsLatitude: pos.coords.latitude.toFixed(6), gpsLongitude: pos.coords.longitude.toFixed(6) });
        setGpsStatus({ kind: 'success', text: "✓ Position relevée. Vérifiez qu'il s'agit bien de l'emplacement de l'agence." });
      },
      () => setGpsStatus({ kind: 'error', text: "Position indisponible : autorisez la localisation ou saisissez les coordonnées." }),
      { enableHighAccuracy: true, timeout: 15000 }
    );
  }

  // --- Casier judiciaire et frais ---------------------------------------------

  /** « du représentant légal (Prénom NOM) », « du gérant (…) ». */
  function titulaireCasier(role) {
    if (role === 'representant') {
      return `du représentant légal${data.nom ? ` (${data.prenom} ${data.nom})` : ''}`;
    }
    if (data.gerantEstRepresentant === 'non') {
      return `du gérant${data.gerantNom ? ` (${data.gerantPrenom} ${data.gerantNom})` : ''}`;
    }
    return 'du représentant légal, gérant de l’agence';
  }

  /**
   * Le CNCJ détient-il un casier valide pour le gérant et, s'il est une
   * autre personne, pour le représentant légal ? Chaque casier manquant
   * ajoute son tarif aux frais de dossier. L'API rend aussi un paiement déjà
   * réglé (reprise du formulaire).
   */
  async function chargerCasier(force = false) {
    if (!data.npiVerification) {
      setCasier({ phase: 'sans-npi' });
      return;
    }
    if (data.gerantEstRepresentant === 'non' && !data.gerantNpiVerification) {
      setCasier({ phase: 'gerant-expire' });
      return;
    }
    if (!force && casier.phase === 'loading') return;

    setCasier({ phase: 'loading' });
    try {
      const resultat = await api.casierVerify(data.npi.trim(), data.npiVerification, gerantPourCasier(), force);
      setCasier({ phase: 'done', ...resultat.casier, liste: resultat.casiers || [] });
      setMontants(resultat.montants);
      if (resultat.paiement) setPaiement(resultat.paiement);
    } catch (err) {
      const phase = err.status !== 403 ? 'echec' : err.data?.code === 'gerant_non_verifie' ? 'gerant-expire' : 'sans-npi';
      setCasier({ phase, message: err.message });
    }
  }

  // Brouillon repris aux étapes 4 ou 5 : la consultation part d'elle-même.
  useEffect(() => {
    if ((step === 4 || step === 5) && casier.phase === 'idle') chargerCasier();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * Redemande le verdict à l'API — c'est elle qui reconsulte FedaPay et
   * recompare le montant. Un débit Mobile Money met parfois quelques
   * secondes à être confirmé : on réessaie tant que l'opérateur n'a pas conclu.
   */
  /**
   * Redemande le verdict à l'API, `essais` fois au plus tant que l'opérateur
   * n'a pas conclu. Rend `{ statut, resultat }` : `confirme`, `en_attente`,
   * `echoue` ou `inconnu`. Une transaction perdue est oubliée — un nouveau
   * clic en rouvrira une.
   */
  async function verdictPaiement(transactionId, essais = 10) {
    for (let reste = essais; ; reste--) {
      const resultat = await api.paiementVerifier(data.npi.trim(), data.npiVerification, transactionId);

      if (resultat.paiementStatut === 'confirme') {
        setTransactionEnCours(null);
        setPaiement(resultat.paiement);
        if (resultat.casier) {
          setCasier((c) => ({
            ...c,
            ...resultat.casier,
            phase: 'done',
            liste: (c.liste || []).map((p) => (resultat.casiers?.[p.npi] ? { ...p, ...resultat.casiers[p.npi] } : p)),
          }));
        }
        setPaiementStatus(resultat.message
          ? { kind: 'warning', text: resultat.message }
          : { kind: 'success', text: `✓ Paiement de ${formatMontant(resultat.paiement?.montant)} confirmé (réf. ${resultat.paiement?.reference}).` });
        return 'confirme';
      }

      if (resultat.paiementStatut !== 'en_attente') {
        setTransactionEnCours(null);
        setPaiementStatus({ kind: 'error', text: resultat.message || "Le paiement n'a pas abouti. Vous pouvez réessayer." });
        return resultat.paiementStatut;
      }

      if (reste <= 0) {
        // Toujours pas encaissé : la transaction reste ouverte côté API, le
        // formulaire la garde pour la reprendre.
        setTransactionEnCours(transactionId);
        setPaiementStatus({
          kind: 'warning',
          text: "Votre opérateur n'a pas encore confirmé le paiement. Reprenez dans quelques instants : rien ne vous sera débité une seconde fois."
        });
        return 'en_attente';
      }

      setPaiementStatus({ kind: 'loading', text: 'Vérification du statut de votre paiement…' });
      await pause(3000);
    }
  }

  /**
   * Règlement des frais chez FedaPay, puis dépôt du dossier. Le navigateur
   * n'est maître de rien : l'API crée la transaction pour le montant qu'elle
   * calcule, la fenêtre FedaPay encaisse (Mobile Money ou carte), puis l'API
   * redemande le statut à FedaPay — c'est son verdict qui compte.
   */
  async function payerPuisSoumettre() {
    // Ce paiement est conduit d'ici : la reprise automatique n'a plus lieu d'être.
    paiementRepris.current = true;
    setSubmitting(true);
    setSubmitError('');

    try {
      // Transaction laissée ouverte : le verdict d'abord. Elle a pu être
      // payée sans que le formulaire l'apprenne.
      if (transactionEnCours) {
        setPaiementStatus({ kind: 'loading', text: 'Vérification de votre paiement…' });
        const issue = await verdictPaiement(transactionEnCours, 0);
        if (issue === 'confirme') {
          await submit();
          return;
        }
      }

      setPaiementStatus({ kind: 'loading', text: 'Ouverture du paiement sécurisé…' });
      const checkout = await api.paiementOuvrir({
        npi: data.npi.trim(),
        verificationToken: data.npiVerification,
        email: data.email.trim(),
        telephone: data.tel || null,
        // Le casier compris dans les frais est celui du gérant.
        ...gerantPourCasier()
      });

      // Frais déjà réglés (webhook arrivé avant le navigateur, double clic) :
      // rien à repayer.
      if (checkout.dejaRegle) {
        setTransactionEnCours(null);
        setPaiement(checkout.paiement);
        setPaiementStatus({ kind: 'success', text: `✓ Paiement de ${formatMontant(checkout.paiement?.montant)} déjà enregistré.` });
        await submit();
        return;
      }

      setTransactionEnCours(checkout.transactionId);

      // Mode de démonstration de l'API (FEDAPAY_FAKE) : aucune fenêtre à
      // ouvrir, la transaction est réputée réglée.
      if (!checkout.simule) {
        const issue = await ouvrirPaiement(checkout);
        if (issue.ferme) {
          setPaiementStatus({ kind: 'info', text: 'Paiement interrompu. Vous pouvez le reprendre quand vous le souhaitez.' });
          setSubmitting(false);
          return;
        }
      }

      setPaiementStatus({ kind: 'loading', text: checkout.simule ? 'Paiement simulé — vérification…' : 'Vérification du paiement auprès de FedaPay…' });
      if (await verdictPaiement(checkout.transactionId) !== 'confirme') {
        setSubmitting(false);
        return;
      }
    } catch (err) {
      setPaiementStatus({ kind: 'error', text: err.message });
      setSubmitting(false);
      return;
    }

    await submit();
  }

  /**
   * Paiement ouvert lors d'une visite précédente et jamais conclu : onglet
   * fermé pendant la confirmation de l'opérateur, ou retour d'un 3-D Secure
   * bancaire (FedaPay renvoie alors le navigateur sur `?id=…&status=…`).
   *
   * Le `status` de l'URL n'est pas cru — il suffirait de le taper : seul
   * l'identifiant en est repris, et le verdict se redemande à l'API. Les
   * pièces jointes ne survivent pas à un rechargement : le formulaire
   * ramène à l'étape 4 pour les rejoindre, le paiement reste acquis.
   */
  useEffect(() => {
    if (paiementRepris.current || paiement || !data.npiVerification || step < 4) return;

    const params = new URLSearchParams(window.location.search);
    const transactionId = params.get('id') || transactionEnCours;
    if (!transactionId) return;

    paiementRepris.current = true;
    if (params.get('id')) {
      // L'adresse de retour de FedaPay ne doit pas être rejouée au prochain rechargement.
      window.history.replaceState(null, '', window.location.pathname);
    }

    setPaiementStatus({ kind: 'loading', text: 'Reprise de votre paiement en cours…' });
    verdictPaiement(String(transactionId))
      .then((issue) => {
        if (issue === 'confirme' && pieces.some((cle) => !(data.uploads[cle] || []).length)) {
          setStep(4);
          setPaiementStatus({
            kind: 'success',
            text: '✓ Paiement confirmé. Joignez à nouveau vos pièces (elles ne sont pas conservées au rechargement de la page), puis soumettez votre demande.'
          });
        }
      })
      .catch((err) => setPaiementStatus({ kind: 'error', text: err.message }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, transactionEnCours, data.npiVerification]);

  // --- navigation -----------------------------------------------------------

  const ctx = { nbEngagements: engagementsAffiches.length, apiex, casier };
  const requisManquants = [
    ...champsRequisManquants(step, data, ctx),
    ...(step === 2 && ifuAVerifier ? ['ifu'] : [])
  ];
  const manque = (champ) => requisManquants.includes(champ);

  function goPrev() {
    setStep((s) => Math.max(1, s - 1));
    setErrors({});
  }

  function goToStep(n) {
    if (n <= maxStepReached) {
      setStep(n);
      setErrors({});
    }
  }

  function goNext(event) {
    event.preventDefault();
    if (requisManquants.length) return;

    const err = validateStep(step, data);
    if (Object.keys(err).length) {
      setErrors(err);
      return;
    }

    if (step === STEP_COUNT) {
      // Une étape antérieure a pu rester incomplète (brouillon repris).
      for (let i = 1; i < STEP_COUNT; i++) {
        const e = validateStep(i, data);
        if (champsRequisManquants(i, data, ctx).length || Object.keys(e).length) {
          setStep(i);
          setMaxStepReached((m) => Math.max(m, i));
          setErrors(e);
          return;
        }
      }
      if (paiement) submit();
      else payerPuisSoumettre();
      return;
    }

    if (step === 3) chargerCasier();

    setStep((s) => s + 1);
    setMaxStepReached((m) => Math.max(m, step + 1));
    setErrors({});
    window.scrollTo({ top: document.getElementById('form-start')?.offsetTop || 0, behavior: 'smooth' });
  }

  async function submit() {
    setSubmitting(true);
    setSubmitError('');
    setSubmitStatus({ kind: 'loading', text: 'Envoi du dossier…' });

    const physique = data.typeStructure === 'physique';

    try {
      const recaptchaToken = await jetonRecaptcha(recaptchaSiteKey, 'depot_demande');
      const recu = await api.deposerDemande({
        recaptchaToken,
        // Représentant légal
        npi: data.npi,
        nom: data.nom,
        prenom: data.prenom,
        naissance: data.naissance,
        sexe: data.sexe,
        nationalite: data.nationalite,
        tel: data.tel,
        email: data.email.trim(),
        adresse: data.adresse,
        npiVerification: data.npiVerification || null,
        // Gérant : son état civil est relu par l'API dans sa copie RNPP.
        gerantEstRepresentant: data.gerantEstRepresentant === 'oui',
        ...(data.gerantEstRepresentant === 'non' ? {
          gerantNpi: data.gerantNpi.trim(),
          gerantNpiVerification: data.gerantNpiVerification || null,
          gerantEmail: data.gerantEmail.trim()
        } : {}),
        // Agence
        // Identifiant seulement : l'API reprend raison sociale, RCCM et IFU
        // de sa propre copie de la réponse APIEX.
        entrepriseApiex: data.entrepriseApiex || '',
        raisonSociale: data.raisonSociale.trim(),
        rccm: data.rccm.trim(),
        ifu: data.ifu.trim(),
        nomCommercial: data.nomCommercial.trim(),
        telAgence: data.telAgence.trim(),
        anneeDemarrage: Number(data.anneeDemarrage),
        categorie: data.categorie,
        regime: data.regime,
        regimeAutre: data.regime === 'autre' ? data.regimeAutre.trim() : '',
        // Implantation
        typeStructure: data.typeStructure,
        departement: physique ? data.departement : '',
        commune: physique ? data.commune : '',
        arrondissement: physique ? data.arrondissement.trim() : '',
        quartier: physique ? data.quartier.trim() : '',
        carreMaison: physique ? data.carreMaison.trim() : '',
        lotReference: physique ? data.lotReference.trim() : '',
        gpsLatitude: physique ? nombre(data.gpsLatitude) : null,
        gpsLongitude: physique ? nombre(data.gpsLongitude) : null,
        indicationGeo: physique ? data.indicationGeo.trim() : '',
        siteWeb: data.siteWeb.trim(),
        adressePostale: data.adressePostale.trim(),
        // Situation et engagement
        engagements: data.engagements
      });

      // Les pièces, une à une, par l'URL signée remise par l'API.
      const aTeleverser = pieces.flatMap((cle) => (data.uploads[cle] || []).map((file) => [cle, file]));
      const echecs = [];
      for (let i = 0; i < aTeleverser.length; i++) {
        const [cle, file] = aTeleverser[i];
        setSubmitStatus({ kind: 'loading', text: `Envoi des pièces jointes (${i + 1}/${aTeleverser.length})…` });
        try {
          await api.televerserPiece(recu.uploadUrl, cle, file);
        } catch (err) {
          echecs.push(`${PIECES[cle]?.titre || cle} (${file.name})`);
        }
      }

      // Accusé de réception : son échec ne remet pas le dossier en cause.
      try {
        await api.finaliser(recu.finalisationUrl);
      } catch (err) {
        // le dossier est enregistré, le numéro de suivi est affiché
      }

      try { localStorage.removeItem(DRAFT_KEY); } catch (err) { /* rien */ }
      setCreated({ ...recu, piecesEnEchec: echecs });
      window.scrollTo({ top: document.getElementById('form-start')?.offsetTop || 0, behavior: 'smooth' });
    } catch (err) {
      if (err.errors?.paiement) setPaiement(null);
      // Vérification du gérant expirée : elle est à refaire à l'étape 1.
      if (err.errors?.gerantNpi) {
        annulerVerificationGerant();
        setStep(1);
      }
      setSubmitError(err.message || "Échec de l'envoi du dossier. Réessayez dans quelques instants.");
    } finally {
      setSubmitting(false);
      setSubmitStatus(null);
    }
  }

  const done = !!created;
  const progress = Math.round(((done ? STEP_COUNT : step - 1) / STEP_COUNT) * 100);

  // --- rendu ----------------------------------------------------------------

  return (
    <main className="page-main form-layout" id="contenu">

      <aside className="form-aside">
        <div className="form-aside__intro">
          <span className="eyebrow">Agences de voyage et de tourisme</span>
          <h2>Demande de licence d'agence de voyage et de tourisme</h2>
          <p>
            Renseignez les informations de votre agence et joignez les pièces demandées. Votre
            identité de représentant légal, et celle du gérant, sont vérifiées auprès du RNPP.
          </p>
        </div>

        <div className="progress-track">
          <div className="progress-track__fill" style={{ width: progress + '%' }} />
        </div>

        <nav className="step-list" aria-label="Étapes du formulaire">
          {STEP_INFO.map((label, i) => {
            const n = i + 1;
            const locked = n > maxStepReached;
            const cls = 'step-list__item' +
              (!done && n === step ? ' is-active' : '') +
              (done || n < step ? ' is-done' : '') +
              (locked ? ' is-locked' : '');
            return (
              <button
                type="button"
                className={cls}
                key={n}
                aria-current={!done && n === step ? 'step' : undefined}
                aria-disabled={locked || undefined}
                onClick={() => goToStep(n)}
              >
                <span className="step-list__dot" aria-hidden="true">{done || n < step ? '✓' : n}</span>
                <span>Étape {n} — {label}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      <section className="form-panel" id="form-start">
        <div className="form-panel__header">
          <span className="form-panel__step-num">{Math.min(step, STEP_COUNT)}/{STEP_COUNT}</span>
          <h2 className="form-panel__title">{done ? 'Dossier transmis' : STEP_INFO[step - 1]}</h2>
        </div>

        <form onSubmit={goNext} noValidate>
          <div className="form-panel__body">

            {!done && Object.keys(errors).length > 0 && (
              <div className="form-banner" role="alert">
                Certains champs comportent une erreur de format. Corrigez-les avant de continuer.
              </div>
            )}
            {!done && submitError && <div className="form-banner" role="alert">{submitError}</div>}

            {/* Étape 1 — Représentant légal et gérant */}
            {!done && step === 1 && (
              <div className="form-step">
                <p className="step-intro">
                  Le représentant légal (ou promoteur) est la personne physique qui représente
                  l'agence. Son identité est récupérée au Registre National des Personnes Physiques
                  à partir de son NPI, après confirmation par un code reçu par SMS. Indiquez ensuite
                  qui est le gérant de l'agence ; s'il s'agit d'une autre personne, son identité est
                  vérifiée de la même façon.
                </p>
                <div className="npi-lookup">
                  <div className="npi-lookup__header">
                    <span className="npi-lookup__title">Identification du représentant légal via le RNPP (ANIP)</span>
                  </div>
                  {npiPhase !== 'otp' && npiPhase !== 'verifying' && (
                    <div className="npi-lookup__row">
                      <input
                        inputMode="numeric"
                        maxLength={10}
                        placeholder="NPI du représentant légal — ex. 0123456789"
                        autoComplete="off"
                        aria-label="NPI du représentant légal"
                        value={data.npi}
                        disabled={npiLocked || npiPhase === 'loading'}
                        onChange={(e) => patch({ npi: e.target.value })}
                      />
                      <button type="button" className="btn btn-primary" disabled={npiLocked || npiPhase === 'loading'} onClick={npiLookup}>
                        Vérifier le NPI
                      </button>
                    </div>
                  )}
                  {(npiPhase === 'otp' || npiPhase === 'verifying') && (
                    <div className="npi-lookup__otp">
                      <p className="npi-lookup__otp-npi">NPI du représentant légal : {data.npi}</p>
                      <p className="npi-lookup__hint">{npiStatus?.hint}</p>
                      <div className="npi-lookup__row">
                        <input
                          inputMode="numeric"
                          maxLength={6}
                          placeholder="Code de vérification"
                          autoComplete="one-time-code"
                          aria-label="Code de vérification"
                          value={otpValue}
                          disabled={npiPhase === 'verifying'}
                          onChange={(e) => setOtpValue(e.target.value)}
                        />
                        <button type="button" className="btn btn-primary" disabled={npiPhase === 'verifying'} onClick={npiVerifyOtp}>
                          Valider le code
                        </button>
                      </div>
                      <div className="npi-lookup__otp-actions">
                        <button type="button" className="npi-lookup__link" onClick={npiResendOtp}>Renvoyer le code</button>
                        <button type="button" className="npi-lookup__link" onClick={npiEdit}>Modifier le NPI du représentant légal</button>
                      </div>
                    </div>
                  )}
                  {npiStatus && npiStatus.kind && <Status status={npiStatus} />}
                  {npiLocked && (
                    <div className="npi-lookup__otp-actions">
                      <button type="button" className="npi-lookup__link" onClick={npiEdit}>Modifier le NPI du représentant légal</button>
                    </div>
                  )}
                  {manque('npi') && npiPhase === 'idle' && !npiStatus && (
                    <span className="field-hint">Vérifiez le NPI du représentant légal pour continuer.</span>
                  )}
                </div>

                <fieldset className={'rnpp-card' + (npiLocked ? ' rnpp-card--verified' : '')}>
                  <legend className="rnpp-card__legend">
                    Informations sur le représentant légal
                    {npiLocked && <span className="rnpp-card__badge">Vérifié</span>}
                  </legend>
                  <div className="form-grid">
                    <Field label="Nom"><span className="form-field__readonly">{data.nom}</span></Field>
                    <Field label="Prénom(s)"><span className="form-field__readonly">{data.prenom}</span></Field>
                    <Field label="Date de naissance"><input type="date" value={data.naissance} disabled /></Field>
                    <Field label="Sexe"><input value={data.sexe} disabled /></Field>
                    <div className="rnpp-final span-2">
                      <Field label="Nationalité"><input value={data.nationalite} disabled /></Field>
                      <Field label="Téléphone"><input type="tel" value={data.tel} disabled /></Field>
                      <Field label="Adresse de résidence" className="rnpp-final__adresse">
                        <span className="form-field__readonly">{data.adresse}</span>
                      </Field>
                      <figure className="rnpp-final__photo">
                        {npiLocked && data.photoRnpp ? (
                          <img src={data.photoRnpp} alt={`Photo d'identité transmise par le RNPP pour ${data.prenom} ${data.nom}`} />
                        ) : (
                          <figcaption className="rnpp-final__photo-vide">Photo d’identité</figcaption>
                        )}
                      </figure>
                    </div>
                  </div>
                </fieldset>

                <div className="form-grid">
                  <Field label="Adresse email du représentant légal" required error={errors.email}>
                    <input
                      type="email"
                      required
                      aria-invalid={errors.email || manque('email') ? 'true' : undefined}
                      placeholder="nom@exemple.bj"
                      value={data.email}
                      onChange={(e) => patch({ email: e.target.value })}
                    />
                  </Field>
                </div>
                <span className="field-hint">
                  Les notifications relatives au dossier (accusé de réception, demandes de
                  complément, décision) sont envoyées à cette adresse.
                </span>

                {/* Gérant : pas forcément le représentant légal. Deux boutons
                    plutôt qu'une question à cocher : le cas courant — le
                    représentant gère lui-même l'agence — se règle d'un clic. */}
                <div className={'field-group gerant-choix' + (manque('gerant') ? ' gerant-choix--manquant' : '')}>
                  <span className="field-group__label" id="gerant-question">
                    Gérant de l'agence{' '}
                    <span className="form-field__required" aria-hidden="true">*</span>
                  </span>
                  <div className="gerant-rapide" role="group" aria-labelledby="gerant-question">
                    <button
                      type="button"
                      className={'gerant-rapide__btn' + (data.gerantEstRepresentant === 'oui' ? ' is-active' : '')}
                      aria-pressed={data.gerantEstRepresentant === 'oui'}
                      onClick={() => choisirGerant('oui')}
                    >
                      <span className="gerant-rapide__coche" aria-hidden="true">✓</span>
                      <span className="gerant-rapide__texte">
                        <strong>Le gérant est le représentant légal</strong>
                        <small>
                          {data.nom ? `${data.prenom} ${data.nom} gère lui-même l'agence` : "Le représentant gère lui-même l'agence"}
                        </small>
                      </span>
                    </button>
                    <button
                      type="button"
                      className={'gerant-rapide__btn' + (data.gerantEstRepresentant === 'non' ? ' is-active' : '')}
                      aria-pressed={data.gerantEstRepresentant === 'non'}
                      onClick={() => choisirGerant('non')}
                    >
                      <span className="gerant-rapide__coche" aria-hidden="true">✓</span>
                      <span className="gerant-rapide__texte">
                        <strong>Le gérant est une autre personne</strong>
                        <small>Son identité sera vérifiée au RNPP par code SMS</small>
                      </span>
                    </button>
                  </div>
                  {manque('gerant') && (
                    <span className="field-hint field-hint--error">Indiquez qui gère l'agence pour continuer.</span>
                  )}
                  <span className="field-hint">
                    Le gérant dirige l'activité de l'agence au quotidien. Son curriculum vitae et ses
                    attestations d'expérience sont demandés au dossier ; son casier judiciaire est
                    consulté auprès du Ministère de la Justice.
                  </span>
                </div>

                {data.gerantEstRepresentant === 'non' && (
                  <>
                    <div className="npi-lookup">
                      <div className="npi-lookup__header">
                        <span className="npi-lookup__title">Identification du gérant via le RNPP (ANIP)</span>
                      </div>
                      <p className="npi-lookup__hint">
                        Un code de confirmation est envoyé par SMS au numéro du gérant inscrit au RNPP :
                        le gérant doit être joignable pour vous le communiquer.
                      </p>
                      {gerantPhase !== 'otp' && gerantPhase !== 'verifying' && (
                        <div className="npi-lookup__row">
                          <input
                            inputMode="numeric"
                            maxLength={10}
                            placeholder="NPI du gérant — ex. 0123456789"
                            autoComplete="off"
                            aria-label="NPI du gérant"
                            aria-invalid={errors.gerantNpi ? 'true' : undefined}
                            value={data.gerantNpi}
                            disabled={gerantLocked || gerantPhase === 'loading'}
                            onChange={(e) => patch({ gerantNpi: e.target.value })}
                          />
                          <button type="button" className="btn btn-primary" disabled={gerantLocked || gerantPhase === 'loading'} onClick={gerantLookup}>
                            Vérifier le NPI
                          </button>
                        </div>
                      )}
                      {(gerantPhase === 'otp' || gerantPhase === 'verifying') && (
                        <div className="npi-lookup__otp">
                          <p className="npi-lookup__otp-npi">NPI du gérant : {data.gerantNpi}</p>
                          <p className="npi-lookup__hint">{gerantStatus?.hint}</p>
                          <div className="npi-lookup__row">
                            <input
                              inputMode="numeric"
                              maxLength={6}
                              placeholder="Code de vérification"
                              autoComplete="one-time-code"
                              aria-label="Code de vérification du gérant"
                              value={gerantOtp}
                              disabled={gerantPhase === 'verifying'}
                              onChange={(e) => setGerantOtp(e.target.value)}
                            />
                            <button type="button" className="btn btn-primary" disabled={gerantPhase === 'verifying'} onClick={gerantVerifyOtp}>
                              Valider le code
                            </button>
                          </div>
                          <div className="npi-lookup__otp-actions">
                            <button type="button" className="npi-lookup__link" onClick={gerantResendOtp}>Renvoyer le code</button>
                            <button type="button" className="npi-lookup__link" onClick={() => annulerVerificationGerant()}>Modifier le NPI du gérant</button>
                          </div>
                        </div>
                      )}
                      {gerantStatus && gerantStatus.kind && <Status status={gerantStatus} />}
                      {errors.gerantNpi && <Status status={{ kind: 'error', text: errors.gerantNpi }} />}
                      {gerantLocked && (
                        <div className="npi-lookup__otp-actions">
                          <button type="button" className="npi-lookup__link" onClick={() => annulerVerificationGerant()}>Modifier le NPI du gérant</button>
                        </div>
                      )}
                      {manque('gerantNpi') && gerantPhase === 'idle' && !gerantStatus && (
                        <span className="field-hint">Vérifiez le NPI du gérant pour continuer.</span>
                      )}
                    </div>

                    <fieldset className={'rnpp-card' + (gerantLocked ? ' rnpp-card--verified' : '')}>
                      <legend className="rnpp-card__legend">
                        Informations sur le gérant
                        {gerantLocked && <span className="rnpp-card__badge">Vérifié</span>}
                      </legend>
                      <div className="form-grid">
                        <Field label="Nom"><span className="form-field__readonly">{data.gerantNom}</span></Field>
                        <Field label="Prénom(s)"><span className="form-field__readonly">{data.gerantPrenom}</span></Field>
                        <Field label="Date de naissance"><input type="date" value={data.gerantNaissance} disabled /></Field>
                        <Field label="Sexe"><input value={data.gerantSexe} disabled /></Field>
                        <div className="rnpp-final span-2">
                          <Field label="Nationalité"><input value={data.gerantNationalite} disabled /></Field>
                          <Field label="Téléphone"><input type="tel" value={data.gerantTel} disabled /></Field>
                          <Field label="Adresse de résidence" className="rnpp-final__adresse">
                            <span className="form-field__readonly">{data.gerantAdresse}</span>
                          </Field>
                          <figure className="rnpp-final__photo">
                            {gerantLocked && data.gerantPhoto ? (
                              <img src={data.gerantPhoto} alt={`Photo d'identité transmise par le RNPP pour ${data.gerantPrenom} ${data.gerantNom}`} />
                            ) : (
                              <figcaption className="rnpp-final__photo-vide">Photo d’identité</figcaption>
                            )}
                          </figure>
                        </div>
                      </div>
                    </fieldset>

                    <div className="form-grid">
                      <Field label="Adresse email du gérant" error={errors.gerantEmail}>
                        <input
                          type="email"
                          aria-invalid={errors.gerantEmail ? 'true' : undefined}
                          placeholder="nom@exemple.bj"
                          value={data.gerantEmail}
                          onChange={(e) => patch({ gerantEmail: e.target.value })}
                        />
                      </Field>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Étape 2 — Information sur la demande et sur l'agence */}
            {!done && step === 2 && (
              <div className="form-step">
                <p className="step-intro">
                  Saisissez le numéro RCCM de votre entreprise, tel qu'il figure sur son extrait du
                  Registre du commerce et du crédit mobilier : ses informations sont reprises de
                  l'APIEX.
                </p>
                <div className="npi-lookup">
                  <div className="npi-lookup__header">
                    <span className="npi-lookup__title">
                      Numéro RCCM de l'entreprise <span className="form-field__required" aria-hidden="true">*</span>
                    </span>
                  </div>
                  <div className="npi-lookup__row">
                    <input
                      placeholder="RCCM — ex. RB/COT/24 B 12345"
                      autoComplete="off"
                      aria-label="Numéro RCCM de l'entreprise"
                      required
                      aria-required="true"
                      aria-invalid={manque('rccmRecherche') || apiex.phase === 'invalide' ? 'true' : undefined}
                      value={data.rccm}
                      disabled={apiex.phase === 'loading'}
                      onChange={(e) => modifierRccm(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); rechercherEntreprise(); } }}
                    />
                    <button type="button" className="btn btn-primary" disabled={apiex.phase === 'loading'} onClick={rechercherEntreprise}>
                      Rechercher
                    </button>
                  </div>

                  {apiex.phase === 'loading' && (
                    <Status status={{ kind: 'loading', text: 'Recherche de votre entreprise auprès de l’APIEX…' }} />
                  )}

                  {apiex.phase === 'trouvee' && (
                    <Status status={{ kind: 'success', text: `✓ Entreprise retrouvée à l'APIEX : ${apiex.entreprise?.raisonSociale}. Ses informations ont été reprises.` }} />
                  )}

                  {apiex.phase === 'introuvable' && (
                    <Status status={{ kind: 'warning', text: apiex.message }} />
                  )}

                  {apiex.phase === 'invalide' && (
                    <Status status={{ kind: 'error', text: apiex.message }} />
                  )}

                  {apiex.phase === 'echec' && (
                    <>
                      <Status status={{ kind: 'error', text: apiex.message }} />
                      <div className="npi-lookup__otp-actions">
                        <button type="button" className="npi-lookup__link" onClick={rechercherEntreprise}>
                          Réessayer
                        </button>
                      </div>
                    </>
                  )}

                  {apiex.phase === 'sans-npi' && (
                    <>
                      <p className="npi-lookup__hint">
                        {apiex.message || 'Le NPI du représentant légal doit être vérifié pour rechercher votre entreprise.'}
                      </p>
                      <div className="npi-lookup__row">
                        <button type="button" className="btn btn-ghost" onClick={reprendreVerificationNpi}>
                          Reprendre la vérification du NPI du représentant légal
                        </button>
                      </div>
                    </>
                  )}

                  {manque('rccm') && apiex.phase === 'idle' && (
                    <span className="field-hint">Le numéro RCCM est obligatoire pour continuer.</span>
                  )}

                  {manque('rccmRecherche') && apiex.phase === 'idle' && (
                    <span className="field-hint">Recherchez ce RCCM à l'APIEX pour continuer.</span>
                  )}
                </div>

                {apiex.phase === 'trouvee' && apiex.entreprise
                  && (apiex.entreprise.formeJuridique || apiex.entreprise.dateImmatriculation || apiex.entreprise.adresse) && (
                  <dl className="recap__list entreprise-apiex">
                    {apiex.entreprise.formeJuridique && <div><dt>Forme juridique</dt><dd>{apiex.entreprise.formeJuridique}</dd></div>}
                    {apiex.entreprise.dateImmatriculation && <div><dt>Immatriculée le</dt><dd>{new Date(apiex.entreprise.dateImmatriculation).toLocaleDateString('fr-FR')}</dd></div>}
                    {apiex.entreprise.adresse && <div><dt>Siège</dt><dd>{apiex.entreprise.adresse}</dd></div>}
                  </dl>
                )}

                <fieldset className={'rnpp-card' + (data.entrepriseApiex ? ' rnpp-card--verified' : '')}>
                  <legend className="rnpp-card__legend">
                    Informations sur l'agence de voyage
                    {data.entrepriseApiex && <span className="rnpp-card__badge">APIEX</span>}
                  </legend>
                  <div className="form-grid">
                    <Field label="Raison sociale" required>
                      <input
                        value={data.raisonSociale}
                        disabled={!!data.entrepriseApiex || !['introuvable', 'echec'].includes(apiex.phase)}
                        placeholder={['introuvable', 'echec'].includes(apiex.phase) ? 'Dénomination de la société' : 'Reprise de l’APIEX après la recherche du RCCM'}
                        onChange={(e) => patch({ raisonSociale: e.target.value })}
                      />
                    </Field>
                    <Field label="Nom commercial de l'établissement" required hint={data.entrepriseApiex ? 'Proposé à partir de l’APIEX : modifiable.' : null}>
                      <input value={data.nomCommercial} placeholder="Nom sous lequel l'agence est connue" onChange={(e) => patch({ nomCommercial: e.target.value })} />
                    </Field>
                    <Field label="Téléphone de l'agence" required error={errors.telAgence} hint={data.entrepriseApiex ? 'Repris de l’APIEX : modifiable.' : null}>
                      {/* Indicatif choisi par drapeau (Bénin par défaut) ; la
                          valeur est gardée au format international (+229…). */}
                      <PhoneInput
                        flags={drapeaux}
                        international
                        countryCallingCodeEditable={false}
                        defaultCountry="BJ"
                        labels={libellesPays}
                        value={data.telAgence ? String(data.telAgence).replace(/[^\d+]/g, '') : undefined}
                        placeholder="01 00 00 00 00"
                        className={'phone-input' + (errors.telAgence ? ' is-invalid' : '')}
                        aria-invalid={errors.telAgence ? 'true' : undefined}
                        onChange={(valeur) => patch({ telAgence: valeur || '' })}
                      />
                    </Field>
                  </div>
                  <span className="field-hint">
                    Il s'agit du numéro de l'agence, et non des contacts personnels du promoteur ou du gérant.
                  </span>
                </fieldset>

                {ifuApiex ? (
                  <div className="form-grid">
                    <Field label="IFU de l'entreprise (fourni par l'APIEX)">
                      <input value={ifuApiex} disabled />
                    </Field>
                  </div>
                ) : (
                <div className="npi-lookup">
                  <div className="npi-lookup__header">
                    <span className="npi-lookup__title">IFU de l'entreprise (DGI)</span>
                  </div>
                  <p className="npi-lookup__hint">
                    {data.entrepriseApiex ? "L'APIEX n'a pas transmis l'IFU de votre entreprise : saisissez-le. " : ''}
                    Facultatif. Un IFU saisi doit être vérifié auprès de la DGI.
                  </p>
                  <div className="npi-lookup__row">
                    <input
                      inputMode="numeric"
                      maxLength={13}
                      placeholder="Ex. 3202012345678"
                      autoComplete="off"
                      aria-label="IFU de l'entreprise"
                      value={data.ifu}
                      onChange={(e) => { patch({ ifu: e.target.value }); if (ifuStatus) setIfuStatus(null); }}
                    />
                    <button type="button" className="btn btn-primary" disabled={ifuLoading} onClick={ifuVerify}>Vérifier l'IFU</button>
                  </div>
                  <Status status={ifuStatus} />
                  {manque('ifu') && !ifuLoading && (
                    <span className="field-hint">Vérifiez cet IFU pour continuer, ou laissez le champ vide.</span>
                  )}
                </div>
                )}

                <div className="form-grid">
                  <Field
                    label="Année de création de l'entreprise"
                    required
                    hint={data.anneeApiex ? 'Année de création enregistrée au RCCM (APIEX) : non modifiable.' : null}
                  >
                    <select
                      value={data.anneeDemarrage}
                      disabled={!!data.anneeApiex}
                      onChange={(e) => patch({ anneeDemarrage: e.target.value })}
                    >
                      <option value="">—</option>
                      {data.anneeApiex && !annees.includes(Number(data.anneeApiex)) && (
                        <option value={data.anneeApiex}>{data.anneeApiex}</option>
                      )}
                      {annees.map((a) => <option key={a} value={a}>{a}</option>)}
                    </select>
                  </Field>
                </div>

                <div className="field-group">
                  <span className="field-group__label">Catégorie d'agence <span className="form-field__required" aria-hidden="true">*</span></span>
                  <Choix name="categorie" options={categories} value={data.categorie} onChange={(v) => patch({ categorie: v })} />
                </div>

                <div className="field-group">
                  <span className="field-group__label">Régime de l'entreprise <span className="form-field__required" aria-hidden="true">*</span></span>
                  <Choix name="regime" options={regimes} value={data.regime} onChange={(v) => patch({ regime: v })} colonnes={4} />
                </div>
                {data.regime === 'autre' && (
                  <div className="form-grid">
                    <Field label="Précisez le régime concerné" required>
                      <input value={data.regimeAutre} onChange={(e) => patch({ regimeAutre: e.target.value })} />
                    </Field>
                  </div>
                )}
              </div>
            )}

            {/* Étape 3 — Implantation */}
            {!done && step === 3 && (
              <div className="form-step">
                <div className="field-group">
                  <span className="field-group__label">Type de structure <span className="form-field__required" aria-hidden="true">*</span></span>
                  <Choix name="typeStructure" options={typesStructure} value={data.typeStructure} onChange={(v) => patch({ typeStructure: v })} />
                </div>

                {data.typeStructure === 'physique' && (
                  <>
                    <div className="form-grid">
                      <Field label="Département" required>
                        <select value={data.departement} onChange={(e) => patch({ departement: e.target.value, commune: '' })}>
                          <option value="">—</option>
                          {departements.map((d) => <option key={d}>{d}</option>)}
                        </select>
                      </Field>
                      <Field label="Commune" required hint={data.entrepriseApiex && data.commune ? 'Proposée d’après l’APIEX : vérifiez-la.' : null}>
                        <select value={data.commune} disabled={!data.departement} onChange={(e) => patch({ commune: e.target.value })}>
                          <option value="">{data.departement ? '—' : "Choisissez d'abord le département"}</option>
                          {communesProposees.map((c) => <option key={c}>{c}</option>)}
                        </select>
                      </Field>
                      <Field label="Arrondissement" required>
                        <input value={data.arrondissement} onChange={(e) => patch({ arrondissement: e.target.value })} />
                      </Field>
                      <Field label="Quartier / village" required hint={data.entrepriseApiex && data.quartier ? 'Repris du siège enregistré à l’APIEX : modifiable.' : null}>
                        <input value={data.quartier} onChange={(e) => patch({ quartier: e.target.value })} />
                      </Field>
                      <Field label="Carré / maison">
                        <input value={data.carreMaison} onChange={(e) => patch({ carreMaison: e.target.value })} />
                      </Field>
                      <Field label="Références du lot" hint={data.entrepriseApiex && data.lotReference ? 'Îlot repris de l’APIEX : modifiable.' : null}>
                        <input value={data.lotReference} onChange={(e) => patch({ lotReference: e.target.value })} />
                      </Field>
                    </div>

                    <div className="npi-lookup">
                      <div className="npi-lookup__header">
                        <span className="npi-lookup__title">Localisation de l'agence</span>
                      </div>
                      <p className="npi-lookup__hint">
                        Donnez une brève indication géographique avec un repère facile à retrouver
                        (obligatoire). Les coordonnées GPS sont facultatives.
                      </p>
                      <div className="form-grid">
                        <Field label="Latitude" error={errors.gpsLatitude}>
                          <input inputMode="decimal" placeholder="Ex. 6.365360" value={data.gpsLatitude} onChange={(e) => patch({ gpsLatitude: e.target.value })} />
                        </Field>
                        <Field label="Longitude" error={errors.gpsLongitude}>
                          <input inputMode="decimal" placeholder="Ex. 2.418310" value={data.gpsLongitude} onChange={(e) => patch({ gpsLongitude: e.target.value })} />
                        </Field>
                      </div>
                      <div className="npi-lookup__otp-actions">
                        <button type="button" className="npi-lookup__link" onClick={localiser}>Utiliser ma position actuelle</button>
                      </div>
                      <Status status={gpsStatus} />
                      <Field label="Indication géographique" required>
                        <textarea
                          rows={2}
                          placeholder="Ex. Face à la pharmacie du carrefour, 2e rue à gauche"
                          value={data.indicationGeo}
                          aria-invalid={manque('indicationGeo') ? 'true' : undefined}
                          onChange={(e) => patch({ indicationGeo: e.target.value })}
                        />
                      </Field>
                    </div>
                  </>
                )}

                {data.typeStructure && (
                  <div className="form-grid">
                    <Field label="Site internet" required={data.typeStructure === 'en_ligne'} error={errors.siteWeb}>
                      <input
                        type="url"
                        placeholder="https://www.mon-agence.bj"
                        value={data.siteWeb}
                        aria-invalid={errors.siteWeb ? 'true' : undefined}
                        onChange={(e) => patch({ siteWeb: e.target.value })}
                      />
                    </Field>
                    <Field label="Adresse postale">
                      <input placeholder="Ex. 01 BP 1234 Cotonou" value={data.adressePostale} onChange={(e) => patch({ adressePostale: e.target.value })} />
                    </Field>
                  </div>
                )}
                {data.typeStructure === 'en_ligne' && (
                  <span className="field-hint">Pour une agence en ligne, l'adresse du site internet est obligatoire.</span>
                )}
              </div>
            )}

            {/* Étape 4 — Situation et pièces */}
            {!done && step === 4 && (
              <div className="form-step">
                {/* Retour de paiement (3-D Secure, page rechargée) : le
                    règlement est acquis, il ne manque que les pièces. */}
                {paiement && paiementStatus && <Status status={paiementStatus} />}
                {pieces.length > 0 && (
                  <>
                    <p className="step-intro">
                      Documents à joindre
                      {data.regime === 'A' ? ' — les statuts ne sont pas demandés au régime A' : ''}.
                      Formats PDF, JPG, PNG ou WEBP, 5 Mo maximum par fichier.
                      {' '}Les pièces « du gérant » concernent{' '}
                      {data.gerantEstRepresentant === 'non'
                        ? (data.gerantNom ? <strong>{data.gerantPrenom} {data.gerantNom}</strong> : 'le gérant indiqué à l’étape 1')
                        : data.gerantEstRepresentant === 'oui'
                          ? 'le représentant légal, qui est aussi le gérant'
                          : 'le gérant de l’agence indiqué à l’étape 1'}.
                    </p>
                    {pieces.map((cle) => {
                      const multiple = PIECES_MULTIPLES.includes(cle);
                      const max = multiple ? maxExperiences : 1;
                      return (
                        <div className="upload-card" key={cle}>
                          <div className="upload-card__title-row">
                            <span className="upload-card__title">{PIECES[cle]?.titre || cle}</span>
                            <span className="badge-required">Obligatoire</span>
                          </div>
                          {PIECES[cle]?.aide && (
                            <p className="upload-card__desc">
                              {PIECES[cle].aide}{multiple ? ` ${max} fichiers maximum.` : ''}
                            </p>
                          )}
                          <Dropzone
                            id={'upload-' + cle}
                            files={data.uploads[cle] || []}
                            onChange={(liste) => setUpload(cle, liste)}
                            max={max}
                            invalid={manque('piece-' + cle)}
                          />
                        </div>
                      );
                    })}
                  </>
                )}

                <div className="npi-lookup">
                  <div className="npi-lookup__header">
                    <span className="npi-lookup__title">Casier judiciaire — Ministère de la Justice</span>
                  </div>
                  <p className="npi-lookup__hint">
                    {data.gerantEstRepresentant === 'non'
                      ? 'Les casiers judiciaires du représentant légal et du gérant sont consultés'
                      : 'Le casier judiciaire du représentant légal, qui est aussi le gérant, est consulté'}
                    {' '}directement auprès du Ministère de la Justice à partir du NPI : vous n'avez aucun
                    document à fournir. Chaque casier absent est établi après le paiement de{' '}
                    {formatMontant(montants?.tarifCasier ?? parametres?.tarifCasier)} au récapitulatif.
                  </p>
                  {casier.phase === 'loading' && (
                    <Status status={{ kind: 'loading', text: 'Consultation du casier judiciaire…' }} />
                  )}
                  {casier.phase === 'done' && (casier.liste?.length ? casier.liste : [{ role: 'gerant', ...casier }]).map((p) => (
                    <Status key={p.role} status={p.valide ? {
                      kind: 'success',
                      text: `✓ Casier judiciaire ${titulaireCasier(p.role)} : en cours de validité${p.dateExpiration ? ` (jusqu'au ${p.dateExpiration})` : ''}, il sera joint à votre dossier.`
                    } : {
                      kind: 'info',
                      text: `Casier judiciaire ${titulaireCasier(p.role)} : aucun en cours de validité, il sera établi auprès du Ministère de la Justice après le paiement de ${formatMontant(montants?.tarifCasier)}.`
                    }} />
                  ))}
                  {casier.phase === 'echec' && (
                    <>
                      <Status status={{ kind: 'error', text: casier.message }} />
                      <div className="npi-lookup__otp-actions">
                        <button type="button" className="npi-lookup__link" onClick={() => chargerCasier(true)}>Réessayer</button>
                      </div>
                    </>
                  )}
                  {casier.phase === 'sans-npi' && (
                    <div className="npi-lookup__row">
                      <button type="button" className="btn btn-ghost" onClick={reprendreVerificationNpi}>
                        Reprendre la vérification du NPI du représentant légal
                      </button>
                    </div>
                  )}
                  {casier.phase === 'gerant-expire' && (
                    <>
                      <p className="npi-lookup__hint">
                        {casier.message || 'La vérification du NPI du gérant a expiré : reprenez-la à l’étape 1.'}
                      </p>
                      <div className="npi-lookup__row">
                        <button type="button" className="btn btn-ghost" onClick={reprendreVerificationGerant}>
                          Reprendre la vérification du gérant
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Étape 5 — Engagement et envoi */}
            {!done && step === 5 && (
              <div className="form-step">
                <div className="recap">
                  <h3 className="recap__title">Récapitulatif</h3>
                  <dl className="recap__list">
                    <div><dt>Représentant légal</dt><dd>{data.prenom} {data.nom} · {data.email}</dd></div>
                    <div>
                      <dt>Gérant</dt>
                      <dd>
                        {data.gerantEstRepresentant === 'non'
                          ? `${data.gerantPrenom} ${data.gerantNom} (NPI ${data.gerantNpi})`
                          : 'Le représentant légal'}
                      </dd>
                    </div>
                    <div><dt>Agence</dt><dd>{data.nomCommercial} — {data.raisonSociale} ({data.rccm})</dd></div>
                    <div><dt>Catégorie · régime</dt><dd>{libelle(categories, data.categorie)} · {data.regime === 'autre' ? data.regimeAutre : libelle(regimes, data.regime)}</dd></div>
                    <div>
                      <dt>Implantation</dt>
                      <dd>
                        {data.typeStructure === 'physique'
                          ? [data.quartier, data.arrondissement, data.commune, data.departement].filter(Boolean).join(', ')
                          : `Agence en ligne — ${data.siteWeb}`}
                      </dd>
                    </div>
                    {(casier.liste?.length ? casier.liste : [{ role: 'gerant', ...casier }]).map((p) => (
                      <div key={p.role}>
                        <dt>Casier judiciaire {titulaireCasier(p.role)}</dt>
                        <dd>{p.valide ? 'Disponible au Ministère de la Justice' : 'À établir après paiement'}</dd>
                      </div>
                    ))}
                    <div>
                      <dt>Pièces jointes</dt>
                      <dd>{pieces.reduce((n, cle) => n + (data.uploads[cle] || []).length, 0)} fichier(s) pour {pieces.length} pièce(s)</dd>
                    </div>
                  </dl>
                </div>

                <div className="engagement-list">
                  {engagementsAffiches.map((label, i) => (
                    <label className="engagement-item" key={i}>
                      <input type="checkbox" checked={!!data.engagements[i]} onChange={() => toggleEngagement(i)} />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                <div className="recap frais">
                  <h3 className="recap__title">Frais à régler</h3>
                  {montants ? (
                    <dl className="recap__list">
                      <div><dt>Frais de dossier</dt><dd>{formatMontant(montants.fraisDossier)}</dd></div>
                      {montants.fraisCasier > 0 && (
                        <div>
                          <dt>
                            {(montants.casiersAEtablir?.length ?? 1) > 1
                              ? `Établissement de ${montants.casiersAEtablir.length} casiers judiciaires (${montants.casiersAEtablir.length} × ${formatMontant(montants.tarifCasier)})`
                              : 'Établissement du casier judiciaire'}
                          </dt>
                          <dd>{formatMontant(montants.fraisCasier)}</dd>
                        </div>
                      )}
                      <div className="frais__total"><dt>Total</dt><dd>{formatMontant(montants.montant)}</dd></div>
                    </dl>
                  ) : (
                    <Status status={{ kind: 'loading', text: 'Calcul des frais…' }} />
                  )}
                  {paiement ? (
                    <p className="field-hint">
                      ✓ Frais réglés{paiement.operateur ? ` par ${paiement.operateur}` : ''} — référence {paiement.reference}.
                      Il ne reste qu'à soumettre votre demande.
                    </p>
                  ) : (
                    <p className="field-hint">
                      Paiement par Mobile Money (MTN, Moov, Celtiis) ou carte bancaire. Votre demande est
                      soumise dès le paiement confirmé.
                    </p>
                  )}
                </div>
                {paiementStatus && <Status status={paiementStatus} />}
                {submitStatus && <Status status={submitStatus} />}
              </div>
            )}

            {/* Confirmation */}
            {done && (
              <div className="form-step">
                <div className="confirm-panel">
                  <div className="confirm-panel__check">✓</div>
                  <h3 className="confirm-panel__title">Dossier transmis</h3>
                  <p className="confirm-panel__text">
                    Votre demande est consignée. Un récapitulatif vous a été envoyé par email. Le dossier
                    ne sera déclaré reçu qu'après examen de la conformité des pièces par les services
                    compétents de l'administration du tourisme.
                  </p>
                  <div className="confirm-panel__tracking">
                    <span className="confirm-panel__tracking-label">Suivi</span>
                    <span className="confirm-panel__tracking-value">{created.trackingId}</span>
                  </div>
                  <p className="confirm-panel__text">
                    <a href={`/?suivi=${encodeURIComponent(created.trackingId)}`}>Suivre l'état de mon dossier →</a>
                  </p>
                  {created.piecesEnEchec?.length > 0 && (
                    <p className="confirm-panel__text">
                      Ces pièces n'ont pas pu être transmises : {created.piecesEnEchec.join(', ')}. Vous
                      pourrez les ajouter depuis la page de suivi de votre dossier.
                    </p>
                  )}
                  <div className="confirm-panel__actions">
                    <p className="confirm-panel__text">
                      Vous enregistrez une autre agence ? Notez d'abord ce numéro de suivi : il ne sera plus affiché.
                    </p>
                    <button type="button" className="btn btn-ghost" onClick={() => reinitialiserFormulaire()}>
                      Nouvelle demande
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {!done && (
            <div className="form-nav">
              <button type="button" className="btn btn-ghost" onClick={goPrev} disabled={step === 1 || submitting}>
                Précédent
              </button>
              <span className="form-nav__spacer"></span>
              <button type="submit" className="btn btn-primary" disabled={submitting || requisManquants.length > 0}>
                {step !== STEP_COUNT
                  ? 'Continuer'
                  : submitting
                    ? 'Traitement en cours…'
                    : paiement || !montants
                      ? 'Soumettre ma demande'
                      : `Payer ${formatMontant(montants.montant)} et soumettre`}
              </button>
            </div>
          )}
        </form>
      </section>
    </main>
  );
}
