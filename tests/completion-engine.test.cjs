'use strict';
/**
 * Tests unitaires & d'intégration pour docs/completion-engine.js :
 *  - Détection de complétude (length, coupure flux, fence ``` ouvert,
 *    HTML inachevé, plan [ ], promesse, et zéro faux positif sur réponses finies)
 *  - Couture sans doublon (préambule retiré, fence redondant retiré,
 *    chevauchement suffixe/préfixe supprimé)
 *  - Boucle executerJusquaFin (multi-segments, reprise sur coupure partielle,
 *    streaming sans doublon, arrêt immédiat sur AbortSignal, anti-stagnation)
 *  - Watchdog d'inactivité (touch réarme, silence coupe)
 */
const assert = require('assert');
const CE = require('../docs/completion-engine.js');

async function run() {
  // 1. Détection de complétude
  assert.strictEqual(CE.analyserCompletude('4', 'stop').incomplete, false, 'réponse courte finie');
  assert.strictEqual(CE.analyserCompletude('Bonjour ! Comment puis-je aider ?', 'stop').incomplete, false, 'question courte finie');
  assert.strictEqual(CE.analyserCompletude('```js\nconsole.log(1);\n```', 'stop').incomplete, false, 'bloc code fermé');
  assert.strictEqual(CE.analyserCompletude('<html><body>OK</body></html>', 'stop').incomplete, false, 'HTML complet');

  assert.strictEqual(CE.analyserCompletude('début de réponse', 'length').raison, 'length');
  assert.strictEqual(CE.analyserCompletude('début coupé', null, { coupureFlux: true }).raison, 'coupure_flux');
  assert.strictEqual(CE.analyserCompletude('Voici :\n```html\n<div>hi', 'stop').raison, 'bloc_code_ouvert');
  assert.strictEqual(CE.analyserCompletude('<!DOCTYPE html><html><body><p>ok', 'stop').raison, 'html_inacheve');
  assert.strictEqual(CE.analyserCompletude('```athena-plan\n- [x] Étape 1\n- [ ] Étape 2\n```\nÉtape 1 faite.', 'stop').raison, 'plan_inacheve');
  assert.strictEqual(
    CE.analyserCompletude('```athena-plan\n- [x] Étape 1\n- [ ] Étape 2\n```\nQuel port veux-tu utiliser ?', 'stop').incomplete,
    false,
    'plan avec question bloquante attend l utilisateur'
  );
  assert.strictEqual(
    CE.analyserCompletude('J ai analysé le premier module avec succès et vérifié les types. Je vais maintenant écrire la suite complète :', 'stop').raison,
    'promesse_inachevee'
  );
  assert.strictEqual(
    CE.analyserCompletude('```js\nfunction app() {\n  // ... reste du code inchangé\n}\n```', 'stop').raison,
    'code_abrege',
    'détecte un bloc de code abrégé/stub'
  );
  assert.strictEqual(
    CE.analyserCompletude('```js\nfunction ok(x) {\n  return x * 2;\n}\n```', 'stop').incomplete,
    false,
    'aucun faux positif sur un bloc complet'
  );
  console.log('  OK  analyserCompletude (détections + anti-stub + zéro faux positif)');

  // 2. Couture sans doublon
  const f1 = CE.fusionnerSansCouture('function add(a, b) {\n  return a + ', 'return a + b;\n}');
  assert.strictEqual(f1.texte, 'function add(a, b) {\n  return a + b;\n}');
  assert.strictEqual(f1.ajout, 'b;\n}');
  assert.strictEqual(f1.chevauchement, 'return a + '.length);

  const f2 = CE.fusionnerSansCouture('```html\n<div>\n  <p>Bonjour', 'Voici la suite :\n```html\n  <p>Bonjour</p>\n</div>\n```');
  assert.strictEqual(f2.texte, '```html\n<div>\n  <p>Bonjour</p>\n</div>\n```');
  console.log('  OK  fusionnerSansCouture (overlap, préambule et fence redondant)');

  // 3. Boucle multi-segments (3 segments : length -> bloc_code_ouvert -> stop) + streaming sans doublon
  let appels = 0;
  let streamRecu = '';
  const segmentsMock = [
    { texte: 'Voici le fichier :\n```html\n<html>\n<body>\n  <h1>Tit', fin: 'length' },
    { texte: '  <h1>Titre</h1>\n  <p>Contenu complet', fin: 'stop' }, // fence & html toujours ouverts !
    { texte: 'Voici la suite :\n```html\n  <p>Contenu complet</p>\n</body>\n</html>\n```', fin: 'stop' },
  ];
  const res = await CE.executerJusquaFin({
    messages: [{ role: 'user', content: 'Fais une page HTML' }],
    onJeton: (delta) => { streamRecu += delta; },
    appelerSegment: async (_msgs, ctx) => {
      const s = segmentsMock[appels++];
      ctx.onDelta(s.texte);
      return s;
    },
  });
  assert.strictEqual(appels, 3, 'doit enchaîner exactement 3 segments jusqu à complétude');
  assert.strictEqual(res.tronquee, false);
  const attendu = 'Voici le fichier :\n```html\n<html>\n<body>\n  <h1>Titre</h1>\n  <p>Contenu complet</p>\n</body>\n</html>\n```';
  assert.strictEqual(res.texte, attendu);
  assert.strictEqual(streamRecu, attendu, 'le flux streamé doit être identique au texte final sans aucun doublon');
  console.log('  OK  executerJusquaFin multi-segments + streaming sans couture');

  // 4. Reprise automatique après coupure réseau partielle (err.contenuPartiel)
  let appelsCoup = 0;
  const resCoup = await CE.executerJusquaFin({
    messages: [{ role: 'user', content: 'Explique TCP' }],
    appelerSegment: async () => {
      appelsCoup += 1;
      if (appelsCoup === 1) {
        const e = new Error('flux coupe');
        e.contenuPartiel = 'Le protocole TCP assure une transmission fiable grâce au handshake en trois ';
        throw e;
      }
      return { texte: 'handshake en trois étapes (SYN, SYN-ACK, ACK).', fin: 'stop' };
    },
  });
  assert.strictEqual(appelsCoup, 2);
  assert.strictEqual(resCoup.tronquee, false);
  assert.strictEqual(resCoup.texte, 'Le protocole TCP assure une transmission fiable grâce au handshake en trois étapes (SYN, SYN-ACK, ACK).');
  console.log('  OK  reprise automatique sur coupure de flux partielle');

  // 5. Garde-fou anti-stagnation (le modèle ne progresse plus -> arrêt propre)
  let appelsStag = 0;
  const resStag = await CE.executerJusquaFin({
    messages: [{ role: 'user', content: 'test' }],
    maxSegments: 10,
    appelerSegment: async () => {
      appelsStag += 1;
      if (appelsStag === 1) return { texte: '```js\nconst x = 1;', fin: 'length' };
      return { texte: 'const x = 1;', fin: 'length' }; // répète exactement sans gain
    },
  });
  assert.strictEqual(appelsStag, 3, 'doit stopper après 2 stagnations (1 + 2)');
  assert.strictEqual(resStag.tronquee, true);
  console.log('  OK  garde-fou anti-stagnation');

  // 6. Arrêt immédiat via AbortSignal (bouton Stop ■)
  const ctrl = new AbortController();
  let appelsAb = 0;
  let errAb = null;
  try {
    await CE.executerJusquaFin({
      messages: [{ role: 'user', content: 'test' }],
      signal: ctrl.signal,
      appelerSegment: async () => {
        appelsAb += 1;
        ctrl.abort();
        return { texte: 'début coupé', fin: 'length' };
      },
    });
  } catch (e) {
    errAb = e;
  }
  assert.strictEqual(appelsAb, 1);
  assert.ok(errAb && errAb.name === 'AbortError', 'AbortSignal doit stopper immédiatement la boucle');
  console.log('  OK  arrêt immédiat sur AbortSignal');

  // 7. Watchdog d'inactivité
  const wd = CE.creerWatchdogInactivite(80);
  await new Promise((r) => setTimeout(r, 45));
  wd.touch();
  await new Promise((r) => setTimeout(r, 45));
  assert.strictEqual(wd.estExpire(), false, 'touch() doit maintenir le watchdog actif');
  await new Promise((r) => setTimeout(r, 110));
  assert.strictEqual(wd.estExpire(), true, 'silence réel doit déclencher le watchdog');
  wd.stop();
  console.log('  OK  creerWatchdogInactivite');

  console.log('RESULTAT completion-engine : OK');
}

run().catch((e) => {
  console.error('ECHEC :', e);
  process.exit(1);
});
