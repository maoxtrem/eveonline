const root=process.env.SDE_BASE_URL??'https://sde.evetech.net/tranquility/latest';
const memo=new Map<string,{until:number;value:any}>();
async function record(table:string,id:number):Promise<any>{
  const key=`${table}:${id}`;const saved=memo.get(key);if(saved&&saved.until>Date.now())return saved.value;
  const response=await fetch(`${root}/${table}/${id}.json`,{headers:{'User-Agent':'EVE-Market-Intelligence/0.5'}});
  if(!response.ok)throw new Error(`SDE ${table}/${id}: HTTP ${response.status}`);
  const value=await response.json();memo.set(key,{value,until:Date.now()+86_400_000});return value;
}
export async function staticType(id:number){
  const t=await record('types',id);const name=t.name;
  return {type_id:id,name:typeof name==='string'?name:name?.en??name?.en_US??`Type ${id}`,group_id:t.groupID??null,market_group_id:t.marketGroupID??null,volume:Number(t.packagedVolume??t.volume??0)};
}
export async function staticSystem(id:number){
  const s=await record('mapSolarSystems',id);
  return {name:typeof s.name==='string'?s.name:s.name?.en??`System ${id}`,security_status:Number(s.securityStatus??0)};
}
export async function staticStationName(id:number){
  // The official SDE's npcStations table has location data but does not always provide display names.
  // The public ESI universe/names endpoint remains supported for NPC station names.
  const response=await fetch(`${process.env.ESI_BASE_URL??'https://esi.evetech.net/latest'}/universe/names/`,{
    method:'POST',headers:{'User-Agent':'EVE-Market-Intelligence/0.5','X-Compatibility-Date':'2025-12-16','Content-Type':'application/json'},
    body:JSON.stringify([id])
  });
  if(!response.ok)throw new Error(`ESI station name HTTP ${response.status}`);
  const data=await response.json() as Array<{id:number;name:string}>;
  return data.find(r=>r.id===id)?.name??null;
}
