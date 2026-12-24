#!/usr/bin/env node
/**
 * Probe des modèles NVIDIA "free" via le bridge (POST /complete).
 * Ne envoie PAS de `temperature` (l'utilisateur a demandé de l'enlever).
 * Lit la liste depuis GET /modeles et teste chaque modèle provider=nvidia.
 * `--purge` retire ensuite de mini-services/llm-bridge/index.ts les modèles
 * qui échouent (lignes exactes du tableau NVIDIA_MODELES).
 *
 * Usage :
 *   node tools/probe-modees.js [--purge]
 *
 * Prérequis : le bridge doit tourner (ATHENA_BRIDGE_URL, défaut http://127.0.0.1:3015).
 * La clé NVIDIA n'est pas lue ici (elle doit être dans l'environnement du bridge).
 */
const fs = require('fs');
const path = require('path');

const BASE = (process.env.ATHENA_BRIDGE_URL || 'http://127.0.0.1:3015').replace(/\/+$/, '');
const PURGE = process.argv.includes('--purge');
const FILE_BRIDGE = path.join(__dirname, '..', 'mini-services', 'llm-bridge', 'index.ts');

async function getJson(url, init) {
  const r = await fetch(url, init);
  const t = await r.text();
  try { return { ok: r.ok, statut: r.status, json: JSON.parse(t) }; }
  catch { return { ok: r.ok, statut: r.status, json: null }; }
}

async function probeModel(modele) {
  const corps = {
    messages: [{ role: 'user', content: 'ping' }],
    model: modele.id,
    max_tokens: 64,
  };
  // Pas de `temperature` : la remontée demandée est "enlever la température".
  const r = await fetch(`${BASE}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(corps),
  });
  const t = await r.text();
  let json = null;
  try { json = JSON.parse(t); } catch { /* vide */ }
  const ok = r.ok && !!json && (json.ok === true || typeof json.reponse === 'string' || typeof json.texte === 'string');
  return {
    id: modele.id,
    ok,
    statut: r.status,
    erreur: ok ? null : (json && json.erreur) ? json.erreur : `HTTP ${r.status}`,
    reponse: ok ? (json.reponse || json.texte || null) : null,
  };
}

async function main() {
  const liste = await getJson(`${BASE}/modeles`);
  if (!liste.ok || !liste.json || !Array.isArray(liste.json.models)) {
    console.error('Impossible de lire /modeles (bridge injoignable ou réponse invalide).');
    process.exit(1);
  }
  const modeesNvidia = liste.json.models.filter((m) => m && m.provider === 'nvidia');
  const resultats = [];
  for (const m of modeesNvidia) {
    const t0 = Date.now();
    let out;
    try { out = await probeModel(m); } catch (e) { out = { id: m.id, ok: false, erreur: String(e) }; }
    out.duree_ms = Date.now() - t0;
    resultats.push(out);
  }
  const defauts = resultats.filter((r) => !r.ok);
  const fonctionnels = resultats.filter((r) => r.ok);
  console.log(JSON.stringify({ fonctionnels, defauts }, null, 2));
  if (PURGE && defauts.length) {
    let contenu = fs.readFileSync(FILE_BRIDGE, 'utf8');
    for (const d of defauts) {
      const id = d.id.replace(/^nvidia:/, '');
      const lignes = contenu.split('\n');
      const filtres = lignes.filter((l) => !l.trim().startsWith(`'${id}'`));
      contenu = filtres.join('\n');
    }
    fs.writeFileSync(FILE_BRIDGE, contenu);
    console.error(`Purge : ${defauts.length} modèle(s) retiré(s) de ${FILE_BRIDGE}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
