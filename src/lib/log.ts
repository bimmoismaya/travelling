/** Log terstruktur. Jangan masukkan data pribadi (selain email) dan jangan isi BUGS. */
export function log(level: 'info' | 'warn' | 'error', msg: string, fields: Record<string, unknown> = {}) {
  console[level === 'info' ? 'log' : level](JSON.stringify({ level, msg, ...fields }));
}
