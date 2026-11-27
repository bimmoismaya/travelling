import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export function GET() {
  const doc = parse(readFileSync(join(process.cwd(), 'openapi.yaml'), 'utf8'));
  return NextResponse.json(doc);
}
