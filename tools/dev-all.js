#!/usr/bin/env node
'use strict';
/**
 * Athéna — orchestrateur de développement multi-OS (Windows / macOS / Linux).
 * Lance les services locaux actifs avec un jeton partagé et arrêt propre (Ctrl+C) :
 *   1. local-agent  (:3020, Node — shell, FS, navigateur Playwright)
 *   2. Next.js      (:3000, npm run dev — frontend & proxy API)
 *
 * Usage :
 *   npm run dev:all
 *   node tools/dev-all.js --no-agent
 */
const { spawn } = require('child_process');
const crypto = require('crypto');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const args = new Set(process.argv.slice(2));
const isWin = process.platform === 'win32';

const token = (process.env.ATHENA_AGENT_TOKEN || '').trim() || crypto.randomBytes(16).toString('hex');
const envCommun = {
  ...process.env,
  ATHENA_AGENT_TOKEN: token,
};

const services = [
  ...(args.has('--no-agent') ? [] : [{
    nom: 'agent',
    couleur: '\x1b[33m',
    cmd: process.execPath,
    args: [path.join(ROOT, 'mini-services', 'local-agent', 'index.js'), '--auto'],
    cwd: ROOT,
  }]),
  {
    nom: 'next',
    couleur: '\x1b[32m',
    cmd: isWin ? 'npm.cmd' : 'npm',
    args: ['run', 'dev'],
    cwd: ROOT,
  },
];

const RESET = '\x1b[0m';
const enfants = [];

function prefixer(nom, couleur, stream, cible) {
  let buf = '';
  stream.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lignes = buf.split(/\r?\n/);
    buf = lignes.pop() || '';
    for (const l of lignes) {
      if (l.trim()) cible.write(`${couleur}[${nom}]${RESET} ${l}\n`);
    }
  });
}

console.log(`\n[dev:all] Démarrage du stack Athéna (local-agent :3020 + Next.js :3000)…\n`);

for (const svc of services) {
  try {
    const p = spawn(svc.cmd, svc.args, {
      cwd: svc.cwd,
      env: envCommun,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: isWin && svc.cmd.endsWith('.cmd'),
    });
    enfants.push({ svc, p });
    prefixer(svc.nom, svc.couleur, p.stdout, process.stdout);
    prefixer(svc.nom, svc.couleur, p.stderr, process.stderr);
    p.on('error', (err) => {
      console.error(`${svc.couleur}[${svc.nom}]${RESET} impossible de lancer ${svc.cmd} : ${err.message}`);
    });
    p.on('exit', (code) => {
      console.log(`${svc.couleur}[${svc.nom}]${RESET} arrêté (code ${code ?? 'signal'})`);
    });
  } catch (err) {
    console.error(`[dev:all] échec ${svc.nom} : ${err.message}`);
  }
}

let arretEnCours = false;
function arreterTout() {
  if (arretEnCours) return;
  arretEnCours = true;
  console.log('\n[dev:all] Arrêt propre des services…');
  for (const { p } of enfants) {
    try { p.kill('SIGTERM'); } catch (_) {}
  }
  setTimeout(() => process.exit(0), 1200);
}

process.on('SIGINT', arreterTout);
process.on('SIGTERM', arreterTout);
