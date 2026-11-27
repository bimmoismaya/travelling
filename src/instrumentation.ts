export async function register() {
  const { loadEnv } = await import('./lib/env');
  const env = loadEnv(); // gagal cepat bila env tidak valid
  if (env.QA_MODE === 'true' && process.env.NODE_ENV === 'production') {
    console.warn('PERINGATAN: QA_MODE=true bersama NODE_ENV=production');
  }
}
