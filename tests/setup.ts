import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');
// Tes selalu memakai flight_sandbox_test, apa pun isi DATABASE_URL.
process.env.DATABASE_URL = process.env.DATABASE_URL!.replace(/\/[^/?]+(\?|$)/, '/flight_sandbox_test$1');
process.env.BUGS = '';
