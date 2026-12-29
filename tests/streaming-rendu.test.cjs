/* tests/streaming-rendu.test.cjs — régression du rendu progressif du chat.
 *
 * LE BUG (audit 2026-12-24) : docs/chat-demo.js référençait `curseur` dans
 * `afficherProgressif()` alors que cette variable avait été supprimée. Un
 * ReferenceError était levé à chaque frame puis avalé par un `catch {}` vide :
 * la zone de diffusion restait VIDE pendant tout le stream, le texte
 * n'apparaissant qu'à la fin, d'un seul bloc. Aucun test ne couvrait ce chemin.
 *
 * Ce test monte un flux NDJSON contrôlé par une « porte » : on vérifie que le
 * texte est visible dans le DOM AVANT la fin du flux. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const REPO = path.join(__dirname, '..');
let echecs = 0;
const V = (ok, txt, det) => {
  console.log((ok ? '  OK  ' : '  ECHEC  ') + txt + (det ? ' :: ' + det : ''));
  if (!ok) echecs++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function attendre(cond, ms) {
  const t0 = Date.now();
  for (;;) {
    let v = false;
    try { v = cond(); } catch (_) {}
    if (v) return true;
    if (Date.now() - t0 > (ms || 6000)) return v;
    await sleep(30);
  }
}

async function main() {
  const html = fs.readFileSync(path.join(REPO, 'docs', 'index.html'), 'utf8');
  const dom = new JSDOM(html, {
    url: 'http://localhost:3000/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  w.localStorage.setItem('chat-preferences', JSON.stringify({
    executionAuto: false, raisonnementVisible: false, defilementAuto: false,
    outilsWeb: true, confirmationEnvoi: false,
  }));
  if (!w.ResizeObserver) w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  if (!w.IntersectionObserver) w.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  if (!w.Response) w.Response = Response;
  if (!w.Headers) w.Headers = Headers;
  if (!w.ReadableStream) w.ReadableStream = ReadableStream;
  if (!w.TextDecoder) w.TextDecoder = TextDecoder;
  if (!w.TextEncoder) w.TextEncoder = TextEncoder;
  if (!w.HTMLElement.prototype.scrollIntoView) w.HTMLElement.prototype.scrollIntoView = function () {};
  w.scrollTo = () => {};

  /* Flux NDJSON en deux temps : la 2e moitié ne part que quand le test ouvre
     la porte, ce qui garantit qu'on inspecte le DOM PENDANT le stream. */
  let ouvrirPorte;
  const porte = new Promise((r) => { ouvrirPorte = r; });
  const encodeur = new TextEncoder();
  const corps = new ReadableStream({
    async start(control) {
      control.enqueue(encodeur.encode(JSON.stringify({ type: 'jeton', canal: 'reponse', texte: 'Bonjour **monde** ' }) + '\n'));
      await porte;
      control.enqueue(encodeur.encode(JSON.stringify({ type: 'jeton', canal: 'reponse', texte: 'et la suite.' }) + '\n'));
      control.enqueue(encodeur.encode(JSON.stringify({ type: 'final', reponse: 'Bonjour **monde** et la suite.' }) + '\n'));
      control.close();
    },
  });

  const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
    status, headers: { 'Content-Type': 'application/json' },
  });
  w.fetch = (input, opts) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const meth = (opts && opts.method) || 'GET';
    if (url.indexOf('/api/chat') === 0) {
      if (meth === 'GET') return Promise.resolve(json({ modele_charge: true }));
      return Promise.resolve(new Response(corps, {
        status: 200,
        headers: { 'Content-Type': 'application/x-ndjson' },
      }));
    }
    if (url.indexOf('/api/modeles') === 0) return Promise.resolve(json([]));
    return Promise.resolve(json({}));
  };

  const ctx = dom.getInternalVMContext();
  for (const mod of ['chat-context-hud.js', 'chat-demo.js', 'chat-settings-view.js', 'chat-markdown.js', 'chat-tools-exec.js', 'chat-streaming.js', 'chat-files-panel.js', 'chat-hud-selectors.js', 'browser-hud.js', 'chat-init.js']) {
    vm.runInContext(fs.readFileSync(path.join(REPO, 'docs', mod), 'utf8'), ctx, { filename: mod });
  }

  const co = w.conversationOuverte();
  co.messages.push({ role: 'user', content: 'test streaming' });
  const fin = w.genererReponse(co).catch((e) => { console.log('genererReponse err', e); });

  const visible = await attendre(() => {
    const zones = w.document.querySelectorAll('.diffusion-texte');
    for (const z of zones) if (z.textContent && z.textContent.indexOf('Bonjour') >= 0) return true;
    return false;
  }, 5000);
  V(visible, 'pendant le stream, le premier jeton est visible dans .diffusion-texte (zone non vide)');

  if (ouvrirPorte) ouvrirPorte();
  await Promise.race([fin, sleep(4000)]);
  const finalVisible = await attendre(() => {
    const zones = w.document.querySelectorAll('.diffusion-texte, .md');
    for (const z of zones) if (z.textContent && z.textContent.indexOf('et la suite') >= 0) return true;
    return false;
  }, 4000);
  V(finalVisible, 'après le final, le texte complet est rendu');

  console.log(echecs ? ('ECHEC streaming : ' + echecs + ' assertion(s)') : 'OK streaming : rendu progressif opérationnel');
  process.exit(echecs ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
