import './load-env';
import { spawn } from 'node:child_process';
import { migrate } from '../db/migrate';
import { seedReference } from '../db/seed';
import { seedEnv, loadEnv } from '../src/lib/env';
import { pool, tx } from '../src/lib/db';

loadEnv();
console.log('Migrasi:', (await migrate()).join(', ') || 'tidak ada yang baru');
// "DB kosong" = belum ada penerbangan (PRD 19 #17)
const empty = (await pool().query('SELECT NOT EXISTS (SELECT 1 FROM flights) AS e')).rows[0].e;
if (empty) {
  const env = seedEnv();
  console.log('Database kosong, menjalankan seed...');
  console.log(await tx((c) => seedReference(c, env.SEED, env.SEED_BASE_DATE)));
}
await pool().end();
spawn('npx', ['next', 'dev'], { stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 0));
