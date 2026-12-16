import './load-env';
import { refreshSchedule } from '../db/seed/refresh';
import { pool, tx } from '../src/lib/db';
import { loadEnv } from '../src/lib/env';

const env = loadEnv();
const today = new Date().toISOString().slice(0, 10); // hari ini (UTC), bukan SEED_BASE_DATE statis
const t0 = Date.now();
const r = await tx((c) => refreshSchedule(c, env.SEED, today));
console.log(`Refresh jadwal selesai (${Date.now() - t0} ms), base=${today}:`, r);
await pool().end();
