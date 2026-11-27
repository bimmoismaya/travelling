import './load-env';
import { migrate } from '../db/migrate';
import { pool } from '../src/lib/db';

const ran = await migrate();
console.log(ran.length ? `Migrasi dijalankan: ${ran.join(', ')}` : 'Tidak ada migrasi baru');
await pool().end();
