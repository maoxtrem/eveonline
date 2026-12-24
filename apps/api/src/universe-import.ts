import { pool, query } from './db.js';

const SDE=process.env.SDE_BASE_URL??'https://sde.evetech.net/tranquility/latest';
const DAY=86_400_000;

type SolarRecord={
 _key?:number;solarSystemID?:number;securityStatus?:number;
 name?:string|{en?:string;es?:string};
};
type GateRecord={
 _key?:number;solarSystemID?:number;
 destination?:{solarSystemID?:number};
};

async function downloadTable<T>(table:string):Promise<T[]>{
 const response=await fetch(`${SDE}/${table}.jsonl`,{
  headers:{'User-Agent':process.env.ESI_USER_AGENT??'EVEMI/1.0 (offline route map)'},
  signal:AbortSignal.timeout(180_000)
 });
 if(!response.ok)throw new Error(`Official SDE ${table}: HTTP ${response.status}`);
 const text=await response.text();
 const records:T[]=[];
 for(const line of text.split('\n')){
  const trimmed=line.trim();
  if(trimmed)records.push(JSON.parse(trimmed) as T);
 }
 return records;
}
const chunks=<T>(values:T[],size:number):T[][]=>{
 const output:T[][]=[];for(let i=0;i<values.length;i+=size)output.push(values.slice(i,i+size));return output;
};

// Official SDE is fetched once per day, not once per route or market search.
// Keep the previous complete graph if a download or transaction fails.
export async function refreshUniverseGraphIfDue():Promise<void>{
 const status=await query<{age:number}>(`
  SELECT EXTRACT(EPOCH FROM (now()-updated_at))*1000 AS age
  FROM eve_universe_graph_status WHERE id=1`);
 if(status.rows[0]&&Number(status.rows[0].age)<DAY)return;
 const [solar,gates]=await Promise.all([
  downloadTable<SolarRecord>('mapSolarSystems'),
  downloadTable<GateRecord>('mapStargates')
 ]);
 const systems=solar.map(row=>{
  const id=Number(row.solarSystemID??row._key);
  const name=typeof row.name==='string'?row.name:row.name?.en??row.name?.es??`System ${id}`;
  return {system_id:id,system_name:name,security:Number(row.securityStatus??-1)};
 }).filter(row=>Number.isInteger(row.system_id)&&row.system_id>0&&Number.isFinite(row.security));
 const known=new Set(systems.map(row=>row.system_id));
 const links=new Map<string,{origin_system_id:number;destination_system_id:number}>();
 for(const gate of gates){
  const a=Number(gate.solarSystemID),b=Number(gate.destination?.solarSystemID);
  if(!known.has(a)||!known.has(b)||a===b)continue;
  links.set(`${a}:${b}`,{origin_system_id:a,destination_system_id:b});
  links.set(`${b}:${a}`,{origin_system_id:b,destination_system_id:a});
 }
 if(systems.length<5000||links.size<8000){
  throw new Error(`Incomplete SDE universe graph: ${systems.length} systems, ${links.size} links`);
 }
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  // Atomic: nobody sees a partially imported universe.
  await client.query('DELETE FROM eve_universe_links');
  await client.query('DELETE FROM eve_universe_systems');
  for(const group of chunks(systems,1000)){
   await client.query(`INSERT INTO eve_universe_systems(system_id,system_name,security)
     SELECT system_id,system_name,security FROM jsonb_to_recordset($1::jsonb)
     AS r(system_id integer,system_name text,security double precision)`,[JSON.stringify(group)]);
  }
  for(const group of chunks([...links.values()],1500)){
   await client.query(`INSERT INTO eve_universe_links(origin_system_id,destination_system_id)
     SELECT origin_system_id,destination_system_id FROM jsonb_to_recordset($1::jsonb)
     AS r(origin_system_id integer,destination_system_id integer)`,[JSON.stringify(group)]);
  }
  await client.query(`INSERT INTO eve_universe_graph_status(id,updated_at,system_count,link_count)
    VALUES(1,now(),$1,$2) ON CONFLICT(id) DO UPDATE SET
    updated_at=now(),system_count=excluded.system_count,link_count=excluded.link_count`,
    [systems.length,links.size]);
  await client.query('COMMIT');
  console.log(JSON.stringify({event:'sde-universe-ready',systems:systems.length,links:links.size}));
 }catch(e){await client.query('ROLLBACK');throw e}
 finally{client.release()}
}
