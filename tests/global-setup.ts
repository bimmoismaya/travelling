import './setup';
import { migrate } from '../db/migrate';
import { pool } from '../src/lib/db';

async function setup() {
  await migrate();
  return async () => {
    await pool().end();
  };
}
export default setup;
