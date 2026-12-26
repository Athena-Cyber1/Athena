/* ============================================================================
 * Athéna — Moteur Harnais Avancé (docs/harness-pruner.js)
 * 1. Élagage sélectif du contexte (déduplication lectures + décroissance snapshots
 *    navigateur + troncature tête/queue des anciens retours d'outils).
 * 2. Cache automatique de la Repo Map Rust (/api/repo-map) par dossier actif.
 * 3. Sous-agent recherche isolé en lecture seule (delegate_research).
 * 4. Helpers de formatage natif tool_calls / role: "tool".
 * ============================================================================ */
(function () {
  'use strict';

  var repoMapCache = { cwd: '', carte: '', ts: 0 };

  function extraireCheminLecture(texte) {
    var m = String(texte || '').match(/athena-read\s+[^\n]*?(?:fichier|chemin|path)=["']?([^"'\s\n]+)/i);
    if (m) return m[1].trim().toLowerCase();
    var m2 = String(texte || '').match(/^\[([^\]]+)\]\s+\d+\s+entrees/m);
    if (m2) return 'list:' + m2[1].trim().toLowerCase();
    return null;
  }

  function estRetourOutil(m) {
    if (!m || m.role !== 'user' || typeof m.content !== 'string') return false;
    var c = m.content;
    return c.indexOf('<resultat_lecture>') >= 0
      || c.indexOf('<resultat_commande>') >= 0
      || c.indexOf('<resultat_navigateur>') >= 0
      || c.indexOf('<verification_ecriture>') >= 0;
  }

  function tronquerTeteQueue(str, maxLen) {
    var s = String(str || '');
    if (s.length <= maxLen) return s;
    var head = Math.floor(maxLen * 0.58);
    var tail = maxLen - head - 48;
    return s.slice(0, head)
      + '\n\n[… ' + (s.length - head - tail) + ' caractères anciens élagués …]\n\n'
      + s.slice(-Math.max(0, tail));
  }

  /* Élagage sélectif sans perte d'information utile :
     - Déduplique les lectures répétées d'un même fichier (seule la plus récente reste complète).
     - Compresse les anciens snapshots navigateur (seul le dernier reste complet).
     - Plafonne les anciens retours d'outils (> 2 tours en arrière) à 6 000 caractères. */
  function elaguerHistoriqueOutils(messages) {
    if (!Array.isArray(messages) || messages.length < 4) return messages;
    var out = messages.slice();
    var derniereLectureParFichier = {};
    var dernierSnapNav = -1;

    for (var i = 0; i < out.length; i++) {
      var m = out[i];
      if (!estRetourOutil(m)) continue;
      if (m.content.indexOf('<resultat_lecture>') >= 0) {
        var f = extraireCheminLecture(m.content);
        if (f) derniereLectureParFichier[f] = i;
      }
      if (m.content.indexOf('<resultat_navigateur>') >= 0) {
        dernierSnapNav = i;
      }
    }

    var seuilRecent = Math.max(0, out.length - 3);
    for (var j = 0; j < seuilRecent; j++) {
      var msg = out[j];
      if (!estRetourOutil(msg)) continue;
      var c = msg.content;

      if (c.indexOf('<resultat_lecture>') >= 0) {
        var fKey = extraireCheminLecture(c);
        if (fKey && derniereLectureParFichier[fKey] > j) {
          out[j] = {
            role: msg.role,
            content: '<resultat_lecture>[Ancienne lecture de ' + fKey + ' remplacée par une version plus récente dans l\'historique]</resultat_lecture>',
          };
          continue;
        }
      }

      if (c.indexOf('<resultat_navigateur>') >= 0 && dernierSnapNav > j && c.length > 600) {
        var uMatch = c.match(/URL:\s*(\S+)/i);
        var tMatch = c.match(/Titre:\s*([^\n]+)/i);
        out[j] = {
          role: msg.role,
          content: '<resultat_navigateur>[Ancien snapshot navigateur condensé — '
            + (uMatch ? ('URL: ' + uMatch[1] + ' ') : '')
            + (tMatch ? ('Titre: ' + tMatch[1].trim()) : '')
            + ']</resultat_navigateur>',
        };
        continue;
      }

      if (c.length > 6500) {
        out[j] = {
          role: msg.role,
          content: tronquerTeteQueue(c, 6000),
        };
      }
    }
    return out;
  }

  /* Protocole natif tool_calls + role:"tool" : si des paires tool_calls/tool
     structurées sont présentes sur les messages, on les conserve intactes
     (au lieu de tout aplatir en role:"user") pour les providers compatibles FC. */
  function normaliserMessagesNatifs(messages, supporteFC) {
    if (!Array.isArray(messages)) return [];
    if (!supporteFC) {
      return messages.map(function (m) {
        if (!m) return m;
        if (m.role === 'tool') {
          return { role: 'user', content: String(m.content || '') };
        }
        return m;
      });
    }
    return messages;
  }

  /* Précharge et met en cache la Repo Map Rust du projet actif (< 30 ms). */
  async function rafraichirRepoMap(cwd, force) {
    var dir = String(cwd || '').trim();
    if (!dir) {
      repoMapCache = { cwd: '', carte: '', ts: 0 };
      if (typeof window !== 'undefined') window.__athenaRepoMap = '';
      return '';
    }
    if (!force && repoMapCache.cwd === dir && repoMapCache.carte && (Date.now() - repoMapCache.ts) < 20000) {
      return repoMapCache.carte;
    }
    try {
      var r = await fetch('/api/repo-map?cwd=' + encodeURIComponent(dir) + (force ? '&force=1' : ''));
      if (!r.ok) return repoMapCache.cwd === dir ? repoMapCache.carte : '';
      var d = await r.json();
      if (d && d.ok && typeof d.carte === 'string') {
        repoMapCache = { cwd: dir, carte: d.carte, ts: Date.now() };
        if (typeof window !== 'undefined') window.__athenaRepoMap = d.carte;
        return d.carte;
      }
    } catch (_) {}
    return '';
  }

  /* Sous-agent recherche isolé en lecture seule (delegate_research) :
     explore les fichiers pertinents du projet actif via /api/search-files,
     /api/grep et /api/read et retourne un condensé factuel au modèle principal. */
  async function deleguerRecherche(question, chemin, cwd) {
    var q = String(question || '').trim();
    if (!q) return { ok: false, erreur: 'question requise pour delegate_research' };
    var dir = String(cwd || (typeof window !== 'undefined' && typeof window.athenaDossierActif === 'function' ? window.athenaDossierActif() : '') || '').trim();
    var cwdQ = dir ? ('&cwd=' + encodeURIComponent(dir)) : '';
    var mots = q.toLowerCase().replace(/[^a-z0-9_.\-/À-ÿ\s]/gi, ' ').split(/\s+/)
      .filter(function (w) { return w.length >= 3 && !/^(les|des|une|pour|dans|avec|comment|quels?|tout|tous|est|que|qui|sur|par|pas|plus|the|and|for|how|what)$/.test(w); })
      .slice(0, 4);

    var lignes = ['=== RAPPORT SOUS-AGENT RECHERCHE (lecture seule) ===', 'Question : ' + q];
    try {
      // 1. Recherche floue de fichiers
      var qFich = mots[0] || '';
      var rSearch = await fetch('/api/search-files?q=' + encodeURIComponent(qFich) + cwdQ + '&limit=12');
      var dSearch = rSearch.ok ? await rSearch.json().catch(function () { return null; }) : null;
      var fichiers = (dSearch && Array.isArray(dSearch.entrees)) ? dSearch.entrees : [];
      if (fichiers.length) {
        lignes.push('\nFichiers candidats (' + fichiers.length + ') :');
        fichiers.slice(0, 10).forEach(function (f) {
          lignes.push('  - ' + (f.chemin_rel || f.nom) + (f.taille ? (' (' + f.taille + ' o)') : ''));
        });
      }

      // 2. Grep sur les 2 premiers mots-clés
      for (var mi = 0; mi < Math.min(2, mots.length); mi++) {
        var rGrep = await fetch('/api/grep', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            motif: mots[mi],
            chemin: chemin || '.',
            cwd: dir || undefined,
            max_occurrences: 15,
          }),
        });
        var dGrep = rGrep.ok ? await rGrep.json().catch(function () { return null; }) : null;
        if (dGrep && Array.isArray(dGrep.occurrences) && dGrep.occurrences.length) {
          lignes.push('\nOccurrences « ' + mots[mi] + ' » (' + dGrep.occurrences.length + ') :');
          dGrep.occurrences.slice(0, 12).forEach(function (o) {
            lignes.push('  ' + o.fichier + ':' + o.n + ': ' + String(o.ligne || '').slice(0, 140));
          });
        }
      }

      // 3. Lecture ciblée des 2 premiers fichiers candidats
      for (var fi = 0; fi < Math.min(2, fichiers.length); fi++) {
        var cible = fichiers[fi].chemin_rel || fichiers[fi].nom;
        var rRead = await fetch('/api/read?chemin=' + encodeURIComponent(cible) + '&debut=1&fin=60' + cwdQ);
        var dRead = rRead.ok ? await rRead.json().catch(function () { return null; }) : null;
        if (dRead && dRead.ok !== false) {
          var txt = String(dRead.texte != null ? dRead.texte : (dRead.contenu || '')).slice(0, 1800);
          if (txt) {
            lignes.push('\nExtrait ' + cible + ' (L1–L60) :\n' + txt);
          }
        }
      }
    } catch (e) {
      lignes.push('Note : erreur partielle recherche (' + String(e && e.message || e) + ')');
    }
    return { ok: true, stdout: lignes.join('\n') };
  }

  if (typeof window !== 'undefined') {
    window.AthenaHarness = {
      elaguerHistoriqueOutils: elaguerHistoriqueOutils,
      normaliserMessagesNatifs: normaliserMessagesNatifs,
      rafraichirRepoMap: rafraichirRepoMap,
      deleguerRecherche: deleguerRecherche,
      repoMapActuelle: function () { return repoMapCache.carte || ''; },
    };
    window.addEventListener('athena:folder-changed', function (ev) {
      var d = ev && ev.detail ? String(ev.detail) : '';
      rafraichirRepoMap(d, true);
    });
    setTimeout(function () {
      if (typeof window.athenaDossierActif === 'function') {
        var d0 = window.athenaDossierActif();
        if (d0) rafraichirRepoMap(d0, false);
      }
    }, 600);
  }
})();
