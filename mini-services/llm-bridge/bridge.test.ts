import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { spawn, type Subprocess } from 'bun';
import path from 'node:path';

const PORT = 3097;
const TOKEN = 'bridge-test-secret-' + Date.now();
const BASE = `http://127.0.0.1:${PORT}`;

let proc: Subprocess | null = null;

async function attendreBridge(timeoutMs = 8000): Promise<void> {
  const fin = Date.now() + timeoutMs;
  while (Date.now() < fin) {
    try {
      const r = await fetch(`${BASE}/sante`, { headers: { 'x-athena-token': TOKEN } });
      if (r.ok) return;
    } catch { /* démarrage */ }
    await Bun.sleep(100);
  }
  throw new Error('llm-bridge non démarré à temps');
}

describe('llm-bridge HTTP & validation', () => {
  beforeAll(async () => {
    proc = spawn([process.execPath, 'run', path.join(import.meta.dir, 'index.ts')], {
      env: {
        ...process.env,
        ATHENA_BRIDGE_PORT: String(PORT),
        ATHENA_BRIDGE_TOKEN: TOKEN,
      },
      stdout: 'ignore',
      stderr: 'ignore',
    });
    await attendreBridge(12000);
  }, 15000);

  afterAll(async () => {
    if (proc) {
      proc.kill();
      await proc.exited.catch(() => {});
      proc = null;
    }
  });

  test('refuse les requêtes sans jeton lorsque ATHENA_BRIDGE_TOKEN est défini', async () => {
    const r = await fetch(`${BASE}/sante`);
    expect(r.status).toBe(401);
  });

  test('GET /sante renvoie ok avec le bon jeton', async () => {
    const r = await fetch(`${BASE}/sante`, { headers: { 'x-athena-token': TOKEN } });
    expect(r.status).toBe(200);
    const d = (await r.json()) as { ok?: boolean; version?: string };
    expect(d.ok).toBe(true);
    expect(typeof d.version).toBe('string');
  });

  test('POST /complete rejette max_tokens > 32768 et messages vides en 400', async () => {
    const rMax = await fetch(`${BASE}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-athena-token': TOKEN },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 32769 }),
    });
    expect(rMax.status).toBe(400);

    const rVide = await fetch(`${BASE}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-athena-token': TOKEN },
      body: JSON.stringify({ messages: [] }),
    });
    expect(rVide.status).toBe(400);
  });

  test('POST /complete/stream rejette max_tokens invalide (> 32768) en 400', async () => {
    const r = await fetch(`${BASE}/complete/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-athena-token': TOKEN },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 99999 }),
    });
    expect(r.status).toBe(400);
  });
});
