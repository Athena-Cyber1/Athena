/* Athéna — docs/chat-init.js
   Initialisation synchrone après chargement de tous les modules chat-*.js et
   browser-hud.js (évite toute TDZ / ReferenceError inter-scripts). */

(function initHudContexte() {
  const bouton = document.getElementById('btn-contexte');
  const panneau = document.getElementById('hud-contexte');
  if (!bouton || !panneau) return;
  majBadgeContexte();
  bouton.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!panneau.hidden) { fermerHudContexte(); return; }
    fermerHud();
    rendreHudContexte();
    panneau.hidden = false;
    bouton.setAttribute('aria-expanded', 'true');
  });
  panneau.addEventListener('click', (e) => e.stopPropagation());
  tacheFond(() => { try { majBadgeContexte(); } catch (_) {} }, 5000);
})();

appliquerPreferences();
ajusterSaisie();
ouvrirConversation(idConversation);
