/* ============================================================================
 * Athéna — api-cascade.js (Budgets d'appels & Bornes temporelles)
 * Extrait de docs/api-shim.js : bornePour, errBudget, debutDeTour,
 * postsRestants, errPostsTour, compterPost, borneRestante, errAucuneTentative.
 * ============================================================================ */
(function (root) {
  'use strict';

  function creerBudgetsCascade(deps) {
    var effortNvidia = deps.effortNvidia;
    var etatDefaut = deps.etatDefaut;
    var gestionPauses = deps.gestionPauses;
    var BUDGET_CASCADE = 1800000;
    var POSTS_MAX_TOUR = 120;
    var CIRCUIT_SEUIL = 3;
    var CIRCUIT_COOLDOWN_MS = 90000;
    var circuitsModele = {};

    function noterEchecModele(id, status) {
      if (!id) return false;
      var retryable = status === 429 || status === 502 || status === 503 || status === 504 || status === 0;
      if (!retryable) return false;
      var rec = circuitsModele[id] || { echecs: 0, jusqua: 0 };
      rec.echecs += 1;
      if (rec.echecs >= CIRCUIT_SEUIL) {
        rec.jusqua = Date.now() + CIRCUIT_COOLDOWN_MS;
        rec.echecs = 0;
      }
      circuitsModele[id] = rec;
      return rec.jusqua > Date.now();
    }
    function noterSuccesModele(id) {
      if (!id || !circuitsModele[id]) return;
      delete circuitsModele[id];
    }
    function modeleEnCircuitOuvert(id) {
      var rec = id ? circuitsModele[id] : null;
      if (!rec || !rec.jusqua) return false;
      if (rec.jusqua <= Date.now()) { delete circuitsModele[id]; return false; }
      return true;
    }
    function resetCircuits() {
      circuitsModele = {};
    }

    function bornePour(entry, et) {
      var ef = 'medium';
      try { ef = effortNvidia(entry, et); } catch (_) {}
      if (entry.providerKey === 'openrouter') {
        if (ef === 'max') return 300000;
        if (ef === 'xhigh' || ef === 'high') return 240000;
        return 150000;
      }
      if (entry.providerKey === 'nvidia') return ef === 'max' ? 1200000 : 300000;
      return 90000;
    }

    function errBudget() {
      return new Error('aucun modèle n\'a répondu en ' + (BUDGET_CASCADE / 60000) + ' min (cascade épuisée) — réessayez plus tard.');
    }
    function debutDeTour(cle, et) {
      var s = et || etatDefaut;
      if (!cle) { s.posts = 0; s.cleTour = ''; return; }
      if (cle !== s.cleTour) { s.cleTour = cle; s.posts = 0; }
    }
    function postsRestants(et) {
      var s = et || etatDefaut;
      return Math.max(0, POSTS_MAX_TOUR - s.posts);
    }
    function errPostsTour() {
      var e = new Error('plafond de ' + POSTS_MAX_TOUR + ' requêtes modèles atteint pour ce tour — choisissez un modèle ou relancez.');
      e.tropDePosts = true;
      return e;
    }
    function compterPost(et) {
      var s = et || etatDefaut;
      s.posts += 1;
      if (s.posts > POSTS_MAX_TOUR) throw errPostsTour();
    }
    function borneRestante(entry, tDebut, et) {
      var restant = BUDGET_CASCADE - (Date.now() - tDebut);
      return Math.max(20000, Math.min(bornePour(entry, et), restant));
    }
    function errAucuneTentative() {
      var maintenant = Date.now();
      var pMap = gestionPauses.pauses;
      var noms = Object.keys(pMap).filter(function (pk) { return pMap[pk] > maintenant; });
      if (!noms.length) return new Error('aucun modèle disponible pour l\'instant — réessayez plus tard.');
      var detail = noms.map(function (pk) {
        return pk + ' (~' + Math.max(1, Math.ceil((pMap[pk] - maintenant) / 60000)) + ' min)';
      });
      return new Error('modèle choisi en pause (quota ou erreur récente) : ' + detail.join(', ') + ' — choisissez un autre modèle.');
    }

    return {
      BUDGET_CASCADE: BUDGET_CASCADE,
      POSTS_MAX_TOUR: POSTS_MAX_TOUR,
      bornePour: bornePour,
      errBudget: errBudget,
      debutDeTour: debutDeTour,
      postsRestants: postsRestants,
      errPostsTour: errPostsTour,
      compterPost: compterPost,
      borneRestante: borneRestante,
      errAucuneTentative: errAucuneTentative,
      noterEchecModele: noterEchecModele,
      noterSuccesModele: noterSuccesModele,
      modeleEnCircuitOuvert: modeleEnCircuitOuvert,
      resetCircuits: resetCircuits,
    };
  }

  var api = { creerBudgetsCascade: creerBudgetsCascade };
  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaApiCascade = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaApiCascade = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
