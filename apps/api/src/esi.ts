const base = process.env.ESI_BASE_URL ?? 'https://esi.evetech.net/latest';
const headers = { 'User-Agent': process.env.ESI_USER_AGENT ?? 'EVE-Market-Intelligence/0.5', 'X-Compatibility-Date': process.env.ESI_COMPATIBILITY_DATE ?? '2025-12-16' };
export async function esi<T>(path: string): Promise<{ data: T; headers: Headers }> {
  const res = await fetch(`${base}${path}`, { headers });
  if (!res.ok) throw new Error(`ESI ${res.status}: ${await res.text()}`);
  return { data: await res.json() as T, headers: res.headers };
}
export async function fetchOrders(regionId: number, typeId: number) {
  const all: any[] = []; let page = 1;
  while (true) { const r = await esi<any[]>(`/markets/${regionId}/orders/?type_id=${typeId}&order_type=all&page=${page}`); all.push(...r.data); const pages = Number(r.headers.get('x-pages') ?? 1); if (page >= pages) return { data: all, headers: r.headers }; page++; }
}
