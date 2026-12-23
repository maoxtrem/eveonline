export type Region = { id: number; name: string; regionId: number };
export type MarketSummary = { typeId: number; name: string; regionId: number; regionName: string; buy: number | null; sell: number | null; buyVolume: number; sellVolume: number; stationNames: { buy: string | null; sell: string | null }; updatedAt: string | null; stale: boolean };
export type HistoryPoint = { date: string; average: number; highest: number; lowest: number; volume: number; orderCount: number };
export type SearchResult = { typeId: number; name: string; groupId?: number; marketGroupId?: number };
