import './load-env';
import { seedReference } from '../db/seed';
import { seedEnv } from '../src/lib/env';
import { pool, tx } from '../src/lib/db';

const env = seedEnv();
const t0 = Date.now();
const r = await tx((c) => seedReference(c, env.SEED, env.SEED_BASE_DATE));
console.log(`Seed selesai (${Date.now() - t0} ms):`, r);
await pool().end();
