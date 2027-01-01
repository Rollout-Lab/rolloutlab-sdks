/**
 * --at for scheduled changes (ROL-355): ISO-8601 with a zone, epoch ms, a local time on this machine
 * ("2026-12-22 09:00", read in this machine's zone), or "+30m" / "+2h" / "+1d" from now. Sent to the API in UTC.
 */
export function parseAt(v: string, now = Date.now()): string {
  const rel = /^\+(\d+)\s*([mhd])$/i.exec(v.trim());
  if (rel) return new Date(now + Number(rel[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[rel[2]!.toLowerCase() as "m" | "h" | "d"]).toISOString();
  if (/^\d{12,}$/.test(v)) return new Date(Number(v)).toISOString();
  const d = new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(v.trim()) ? v : v.trim().replace(" ", "T"));
  if (Number.isNaN(d.getTime())) throw new Error(`can't read --at "${v}": use "2026-12-22 09:00" (your local time), an ISO time with a zone, or +2h`);
  return d.toISOString();
}
