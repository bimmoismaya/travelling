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
  // Seed otomatis memakai hari ini supaya jendela 30 hari tidak basi; nilai SEED_BASE_DATE di .env dipakai `npm run db:seed`.
  const today = new Date().toISOString().slice(0, 10);
  console.log(`Database kosong, menjalankan seed (SEED_BASE_DATE=${today})...`);
  console.log(await tx((c) => seedReference(c, env.SEED, today)));
} else {
  const d = (await pool().query("SELECT (current_date - seed_base_date) AS age FROM qa_settings WHERE id = 1")).rows[0]?.age as number | undefined;
  if (d !== undefined && d > 25) console.warn(`Peringatan: jadwal seed sudah ${d} hari dari tanggal acuan (jendela 30 hari). Jalankan seed ulang (/admin/qa atau npm run db:seed).`);
}
await pool().end();
spawn('npx', ['next', 'dev'], { stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 0));
