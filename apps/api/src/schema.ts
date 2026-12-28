import { query } from './db.js';

export const MARKET_REGIONS=[
  {id:10000002,name:'The Forge',slug:'the-forge',priority:1},
  {id:10000043,name:'Domain',slug:'domain',priority:1},
  {id:10000032,name:'Sinq Laison',slug:'sinq-laison',priority:1},
  {id:10000030,name:'Heimatar',slug:'heimatar',priority:1},
  {id:10000042,name:'Metropolis',slug:'metropolis',priority:1},
  {id:10000016,name:'Lonetrek',slug:'lonetrek',priority:2},
  {id:10000033,name:'The Citadel',slug:'the-citadel',priority:2},
  {id:10000064,name:'Essence',slug:'essence',priority:2},
  {id:10000068,name:'Verge Vendor',slug:'verge-vendor',priority:2},
  {id:10000037,name:'Everyshore',slug:'everyshore',priority:2},
  {id:10000020,name:'Tash-Murkon',slug:'tash-murkon',priority:2}
] as const;

export async function ensureSchema(){
  await query(`
    CREATE TABLE IF NOT EXISTS item_types (
      type_id INTEGER PRIMARY KEY, name TEXT NOT NULL, group_id INTEGER,
      market_group_id INTEGER, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE item_types ADD COLUMN IF NOT EXISTS volume_m3 DOUBLE PRECISION;
    ALTER TABLE item_types ADD COLUMN IF NOT EXISTS packaged_volume_verified BOOLEAN NOT NULL DEFAULT false;
    CREATE INDEX IF NOT EXISTS item_types_market_group ON item_types(market_group_id);
    CREATE INDEX IF NOT EXISTS item_types_name_idx ON item_types(lower(name));
    CREATE TABLE IF NOT EXISTS market_groups (
      group_id INTEGER PRIMARY KEY, name TEXT NOT NULL,
      parent_group_id INTEGER, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS market_groups_parent ON market_groups(parent_group_id);
    CREATE TABLE IF NOT EXISTS market_regions (
      region_id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL
    );
    CREATE TABLE IF NOT EXISTS market_orders (
      order_id BIGINT PRIMARY KEY, type_id INTEGER NOT NULL REFERENCES item_types(type_id),
      region_id INTEGER NOT NULL REFERENCES market_regions(region_id),
      system_id INTEGER, location_id BIGINT,
      is_buy_order BOOLEAN NOT NULL, price NUMERIC NOT NULL, volume_remain BIGINT NOT NULL,
      issued TIMESTAMPTZ NOT NULL, fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE market_orders ADD COLUMN IF NOT EXISTS duration INTEGER;
    ALTER TABLE market_orders ADD COLUMN IF NOT EXISTS order_range TEXT;
    ALTER TABLE market_orders ADD COLUMN IF NOT EXISTS min_volume INTEGER NOT NULL DEFAULT 1;
    CREATE INDEX IF NOT EXISTS market_orders_lookup ON market_orders(type_id, region_id, is_buy_order, price);
    CREATE INDEX IF NOT EXISTS market_orders_region_location ON market_orders(region_id, location_id, type_id, is_buy_order);
    CREATE TABLE IF NOT EXISTS market_history (
      type_id INTEGER NOT NULL REFERENCES item_types(type_id),
      region_id INTEGER NOT NULL REFERENCES market_regions(region_id),
      date DATE NOT NULL, average NUMERIC NOT NULL, highest NUMERIC NOT NULL,
      lowest NUMERIC NOT NULL, volume BIGINT NOT NULL, order_count INTEGER NOT NULL,
      fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(type_id, region_id, date)
    );
    CREATE INDEX IF NOT EXISTS market_history_lookup ON market_history(type_id, region_id, date DESC);
    CREATE TABLE IF NOT EXISTS sync_status (
      type_id INTEGER NOT NULL, region_id INTEGER NOT NULL, endpoint TEXT NOT NULL,
      status TEXT NOT NULL, last_synced_at TIMESTAMPTZ, expires_at TIMESTAMPTZ, error TEXT,
      PRIMARY KEY(type_id, region_id, endpoint)
    );
    CREATE TABLE IF NOT EXISTS market_location_names (
      location_id BIGINT PRIMARY KEY,
      name TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS market_system_names (
      system_id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS market_order_summary (
      region_id INTEGER NOT NULL REFERENCES market_regions(region_id),
      type_id INTEGER NOT NULL REFERENCES item_types(type_id),
      location_id BIGINT NOT NULL, system_id INTEGER,
      best_ask NUMERIC, best_bid NUMERIC, ask_volume BIGINT NOT NULL DEFAULT 0,
      bid_volume BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY(region_id,type_id,location_id)
    );
    CREATE INDEX IF NOT EXISTS market_order_summary_source
      ON market_order_summary(region_id,location_id,type_id) WHERE best_ask IS NOT NULL;
    CREATE INDEX IF NOT EXISTS market_order_summary_target
      ON market_order_summary(type_id,region_id,best_bid) WHERE best_bid IS NOT NULL;
    CREATE INDEX IF NOT EXISTS market_order_summary_rank_bid ON market_order_summary(type_id,best_bid DESC) WHERE best_bid IS NOT NULL;
    -- The worker maintains a local stargate graph from CCP's Static Data Export.
    CREATE TABLE IF NOT EXISTS eve_universe_systems (
      system_id INTEGER PRIMARY KEY,
      system_name TEXT NOT NULL,
      security DOUBLE PRECISION NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS eve_universe_links (
      origin_system_id INTEGER NOT NULL,
      destination_system_id INTEGER NOT NULL,
      PRIMARY KEY(origin_system_id,destination_system_id)
    );
    CREATE INDEX IF NOT EXISTS eve_universe_links_destination
      ON eve_universe_links(destination_system_id,origin_system_id);
    CREATE TABLE IF NOT EXISTS eve_universe_graph_status (
      id INTEGER PRIMARY KEY CHECK(id=1),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      system_count INTEGER NOT NULL DEFAULT 0,
      link_count INTEGER NOT NULL DEFAULT 0
    );
    -- Reuse expensive security-checked routes across scans and API restarts.
    CREATE TABLE IF NOT EXISTS market_secure_routes (
      origin_system_id INTEGER NOT NULL,
      destination_system_id INTEGER NOT NULL,
      jumps INTEGER NOT NULL,
      high_sec BOOLEAN NOT NULL,
      minimum_security DOUBLE PRECISION NOT NULL,
      systems INTEGER[] NOT NULL,
      checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY(origin_system_id,destination_system_id)
    );
    -- Covering indexes for price discovery and depth verification.
    CREATE INDEX IF NOT EXISTS market_orders_station_asks
      ON market_orders(region_id,location_id,type_id,price ASC)
      INCLUDE (volume_remain,min_volume,system_id) WHERE is_buy_order=false;
    CREATE INDEX IF NOT EXISTS market_orders_station_bids
      ON market_orders(region_id,location_id,type_id,price DESC)
      INCLUDE (volume_remain,min_volume,system_id) WHERE is_buy_order=true;
    CREATE INDEX IF NOT EXISTS market_order_summary_bids_cross_region
      ON market_order_summary(type_id,best_bid DESC,region_id,location_id)
      INCLUDE (bid_volume,system_id) WHERE best_bid IS NOT NULL AND bid_volume>0;
    CREATE TABLE IF NOT EXISTS market_region_sync (
      region_id INTEGER PRIMARY KEY REFERENCES market_regions(region_id),
      status TEXT NOT NULL DEFAULT 'pending',
      last_success_at TIMESTAMPTZ, started_at TIMESTAMPTZ,
      next_sync_at TIMESTAMPTZ, orders_count INTEGER NOT NULL DEFAULT 0,
      page_count INTEGER NOT NULL DEFAULT 0, pages_done INTEGER NOT NULL DEFAULT 0,
      last_error TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    -- Targeted refreshes are queued by the API and handled by the single
    -- worker process. Partial refreshes must not masquerade as full-region sync.
    CREATE TABLE IF NOT EXISTS market_product_refresh_jobs (
      id UUID PRIMARY KEY,
      type_id INTEGER NOT NULL REFERENCES item_types(type_id),
      source_region_id INTEGER NOT NULL REFERENCES market_regions(region_id),
      target_region_id INTEGER NOT NULL REFERENCES market_regions(region_id),
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK(status IN ('queued','running','completed','failed')),
      requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      source_orders INTEGER,
      target_orders INTEGER,
      error TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS market_product_refresh_active
      ON market_product_refresh_jobs(type_id,source_region_id,target_region_id)
      WHERE status IN ('queued','running');
    CREATE INDEX IF NOT EXISTS market_product_refresh_pending
      ON market_product_refresh_jobs(status,requested_at);
    CREATE TABLE IF NOT EXISTS market_product_sync (
      region_id INTEGER NOT NULL REFERENCES market_regions(region_id),
      type_id INTEGER NOT NULL REFERENCES item_types(type_id),
      refreshed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      orders_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(region_id,type_id)
    );
    CREATE INDEX IF NOT EXISTS market_product_sync_latest
      ON market_product_sync(type_id,refreshed_at DESC);

    CREATE TABLE IF NOT EXISTS market_order_stage (
      run_id UUID NOT NULL, region_id INTEGER NOT NULL,
      order_id BIGINT NOT NULL, type_id INTEGER NOT NULL,
      system_id INTEGER, location_id BIGINT,
      is_buy_order BOOLEAN NOT NULL, price NUMERIC NOT NULL,
      volume_remain BIGINT NOT NULL, issued TIMESTAMPTZ NOT NULL,
      PRIMARY KEY(run_id,order_id)
    );
    ALTER TABLE market_order_stage ADD COLUMN IF NOT EXISTS duration INTEGER;
    ALTER TABLE market_order_stage ADD COLUMN IF NOT EXISTS order_range TEXT;
    ALTER TABLE market_order_stage ADD COLUMN IF NOT EXISTS min_volume INTEGER NOT NULL DEFAULT 1;
    CREATE INDEX IF NOT EXISTS market_order_stage_region ON market_order_stage(run_id,region_id);
  `);
  for(const r of MARKET_REGIONS){
    await query(`INSERT INTO market_regions(region_id,name,slug) VALUES($1,$2,$3)
      ON CONFLICT(region_id) DO UPDATE SET name=excluded.name,slug=excluded.slug`,[r.id,r.name,r.slug]);
    await query('INSERT INTO market_region_sync(region_id) VALUES($1) ON CONFLICT DO NOTHING',[r.id]);
  }
}
