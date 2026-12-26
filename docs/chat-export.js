// @ts-check
/**
 * Athéna — Export et import Markdown des conversations.
 * Extrait de docs/chat-demo.js (module autonome et typé via checkJs).
 */
(function () {
  'use strict';

  /** @param {string} titre */
  function slugFichier(titre) {
    const base = (titre || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    return base || 'conversation';
  }

  function horodatageFichier() {
    const d = new Date();
    /** @param {number} n */
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }

  /** @param {number | undefined} ms */
  function dateLisible(ms) {
    try { return new Date(ms || Date.now()).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' }); }
    catch { return ''; }
  }

  /** @param {any} m */
  function extrasMessageMarkdown(m) {
    const notes = [];
    if (m && m.outil && m.outil.nom) {
      /** @type {Record<string, string>} */
      const noms = { curl: 'requête curl', recherche_web: 'recherche web', lecture_page: 'lecture de page' };
      const hote = (m.outil.sources && m.outil.sources[0])
        ? String(m.outil.sources[0]).replace(/^https?:\/\//, '').split('/')[0]
        : '';
      notes.push('Outil : ' + (noms[m.outil.nom] || m.outil.nom) + (hote ? ' — ' + hote : ''));
    }
    if (m && m.verification && m.verification.statut && m.verification.statut !== 'ok') {
      notes.push('Vérification : ' + (m.verification.detail || m.verification.statut));
    }
    if (m && m.rag && m.rag.utilise) notes.push('Réponse appuyée sur la base de connaissances locale');
    return notes;
  }

  /**
   * @param {any} c
   * @param {(r: any[]) => { transitions: string[], texte: string }} [agregerRaisonnement]
   */
  function conversationVersMarkdown(c, agregerRaisonnement) {
    const lignes = [];
    lignes.push('# ' + (c.titre || 'Conversation'));
    lignes.push('');
    const dateMaj = dateLisible(c.maj);
    const n = (c.messages || []).length;
    lignes.push('*Exportée le ' + dateLisible(Date.now()) + ' · ' + n + ' message' + (n > 1 ? 's' : '') + (dateMaj ? ' · dernière activité le ' + dateMaj : '') + '*');
    lignes.push('');
    lignes.push('---');
    lignes.push('');
    (c.messages || []).forEach((/** @type {any} */ m) => {
      lignes.push('## ' + (m.role === 'user' ? 'Vous' : 'Assistant'));
      lignes.push('');
      lignes.push(m.content || '');
      lignes.push('');
      const notes = extrasMessageMarkdown(m);
      notes.forEach((note) => lignes.push('> ' + note));
      if (notes.length) lignes.push('');
      if (Array.isArray(m.raisonnement) && m.raisonnement.length && typeof agregerRaisonnement === 'function') {
        const agg = agregerRaisonnement(m.raisonnement);
        lignes.push('<details><summary>Raisonnement</summary>');
        lignes.push('');
        if (agg.transitions.length) {
          agg.transitions.forEach((t) => lignes.push('- ' + t));
          lignes.push('');
        }
        if (agg.texte) {
          lignes.push(agg.texte);
          lignes.push('');
        }
        lignes.push('</details>');
        lignes.push('');
      }
      lignes.push('---');
      lignes.push('');
    });
    return lignes.join('\n');
  }

  /**
   * @param {string} nomFichier
   * @param {string} contenu
   */
  function telechargerMarkdown(nomFichier, contenu) {
    const blob = new Blob([contenu], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nomFichier;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /**
   * Parse un fichier Markdown exporté (individuel ou groupé) en conversations.
   * @param {string} texte
   * @returns {Array<{ titre: string, messages: Array<any> }>}
   */
  function importerConversationsDepuisTexte(texte) {
    const lignes = String(texte || '').split(/\r?\n/);
    /** @type {Array<{ titre: string, lignes: string[] }>} */
    const blocs = [];
    /** @type {{ titre: string, lignes: string[] } | null} */
    let bloc = null;
    for (const ligne of lignes) {
      const h1 = /^# (.+)$/.exec(ligne);
      if (h1) { bloc = { titre: h1[1].trim(), lignes: [] }; blocs.push(bloc); }
      else if (bloc) bloc.lignes.push(ligne);
    }
    const crees = [];
    for (const b of blocs) {
      if (b.titre === 'Athéna — export des conversations' || b.titre === 'Atelier IA — export des conversations') continue;
      /** @type {Array<any>} */
      const messages = [];
      /** @type {string | null} */
      let role = null;
      /** @type {string[]} */
      let contenu = [];
      /** @type {Array<any> | null} */
      let raisonnement = null;
      let dansDetails = false;
      const pousser = () => {
        if (!role) return;
        while (contenu.length && (/^(---|\s*)$/.test(contenu[contenu.length - 1]))) contenu.pop();
        /** @type {any} */
        const msg = { role, content: contenu.join('\n').trim() };
        if (raisonnement && raisonnement.length) msg.raisonnement = raisonnement;
        messages.push(msg);
      };
      for (const ligne of b.lignes) {
        const h2 = /^## (Vous|Assistant)\s*$/.exec(ligne.trim());
        if (h2 && !dansDetails) {
          pousser();
          role = h2[1] === 'Vous' ? 'user' : 'assistant';
          contenu = [];
          raisonnement = null;
          continue;
        }
        const t = ligne.trim();
        if (/^<details/i.test(t)) { dansDetails = true; continue; }
        if (/^<\/details>/i.test(t)) { dansDetails = false; continue; }
        if (dansDetails) {
          const puce = /^- (.+)$/.exec(t);
          if (puce) {
            if (!raisonnement) raisonnement = [];
            raisonnement.push({ etape: 'import', message: puce[1] });
          } else if (!/^<summary/i.test(t)) {
            if (!raisonnement) raisonnement = [];
            if (!t) {
              const prec0 = raisonnement[raisonnement.length - 1];
              if (prec0 && prec0.etape === 'texte' && !prec0.message.endsWith('\n\n')) prec0.message += '\n\n';
            } else {
              const prec = raisonnement[raisonnement.length - 1];
              if (prec && prec.etape === 'texte') prec.message += (prec.message.endsWith('\n\n') ? '' : '\n') + t;
              else raisonnement.push({ etape: 'texte', message: t });
            }
          }
          continue;
        }
        if (role && t.startsWith('>')) continue;
        contenu.push(ligne);
      }
      pousser();
      if (!messages.some((m) => m.role === 'user' && m.content)) continue;
      crees.push({ titre: b.titre || 'Conversation importée', messages });
    }
    return crees;
  }

  /** @type {any} */ (window).AthenaExport = {
    slugFichier,
    horodatageFichier,
    dateLisible,
    extrasMessageMarkdown,
    conversationVersMarkdown,
    telechargerMarkdown,
    importerConversationsDepuisTexte,
  };
})();
