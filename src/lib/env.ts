import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET minimal 32 karakter'),
  QA_MODE: z.enum(['true', 'false']).default('false'),
  SEED: z.coerce.number().int().default(42),
  // Wajib untuk seed; format YYYY-MM-DD.
  SEED_BASE_DATE: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'SEED_BASE_DATE harus YYYY-MM-DD')
    .refine((s) => !Number.isNaN(Date.parse(s + 'T00:00:00Z')), 'SEED_BASE_DATE bukan tanggal valid')
    .optional(),
  DYNAMIC_PRICING: z.enum(['true', 'false']).default('false'),
  BUGS: z.string().default(''),
  NEXT_PUBLIC_APP_URL: z.string().default('http://localhost:3000'),
});

export type Env = z.infer<typeof schema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const r = schema.safeParse(source);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Env tidak valid: ${msg}`);
  }
  return r.data;
}

/** Seed menolak SEED_BASE_DATE kosong atau salah format. */
export function seedEnv(source: Record<string, string | undefined> = process.env) {
  const e = loadEnv(source);
  if (!e.SEED_BASE_DATE) throw new Error('Env tidak valid: SEED_BASE_DATE wajib untuk seed (YYYY-MM-DD)');
  return { ...e, SEED_BASE_DATE: e.SEED_BASE_DATE };
}

export const qaMode = () => process.env.QA_MODE === 'true';
