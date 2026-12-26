#!/usr/bin/env node
'use strict';
/**
 * Athéna — orchestrateur de développement multi-OS (Windows / macOS / Linux).
 * Lance les 4 services locaux avec un jeton partagé et arrêt propre (Ctrl+C) :
 *   1. llm-bridge   (:3015, Bun)
 *   2. llm-chat     (:3010, Python uvicorn)
 *   3. local-agent  (:3020, Node)
 *   4. Next.js      (:3000, npm run dev)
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
  ATHENA_BRIDGE_TOKEN: (process.env.ATHENA_BRIDGE_TOKEN || token).trim(),
};

const services = [
  ...(args.has('--full') ? [
    {
      nom: 'bridge',
      couleur: '\x1b[36m',
      cmd: isWin ? 'bun.exe' : 'bun',
      args: ['run', 'index.ts'],
      cwd: path.join(ROOT, 'mini-services', 'llm-bridge'),
    },
    {
      nom: 'chat',
      couleur: '\x1b[35m',
      cmd: isWin ? 'python.exe' : 'python3',
      args: ['-m', 'uvicorn', 'serveur:app', '--host', '127.0.0.1', '--port', '3010'],
      cwd: path.join(ROOT, 'mini-services', 'llm-chat'),
    },
  ] : []),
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

console.log(`\n[dev:all] Démarrage du stack Athéna (jeton local partagé actif)…\n`);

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
