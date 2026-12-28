import { query } from './db.js';

const url=process.env.SDE_TYPES_URL??'https://sde.evetech.net/tranquility/latest/types.jsonl';
type SyncStatus={state:'idle'|'running'|'complete'|'error'; processed:number; imported:number; updatedAt:string; error?:string};
let status:SyncStatus={state:'idle',processed:0,imported:0,updatedAt:new Date().toISOString()};
let current:Promise<void>|null=null;

function normalize(record:any){
  const id=Number(record.typeID??record.typeId??record.type_id??record._key);
  const raw=record.name??record.typeName;
  const name=typeof raw==='string'?raw:(raw?.en??raw?.en_US??raw?.['en-us']??null);
  const groupId=Number(record.groupID??record.groupId??record.group_id);
  const marketId=Number(record.marketGroupID??record.marketGroupId??record.market_group_id);
  const volume=Number(record.packagedVolume??record.volume??0);
  const packagedVolumeVerified=Number(record.packagedVolume)>0&&Number.isFinite(Number(record.packagedVolume));
  if(!Number.isSafeInteger(id)||id<=0||typeof name!=='string'||!name.trim()||!Number.isInteger(marketId)||marketId<=0)return null;
  return {id,name:name.trim(),groupId:Number.isInteger(groupId)?groupId:null,marketId,volume:volume>0&&Number.isFinite(volume)?volume:null,packagedVolumeVerified};
}
async function save(batch:ReturnType<typeof normalize>[]){
  const rows=batch.filter((r):r is NonNullable<typeof r>=>r!==null);
  if(!rows.length)return;
  const ids=rows.map(x=>x.id),names=rows.map(x=>x.name),groups=rows.map(x=>x.groupId),markets=rows.map(x=>x.marketId),volumes=rows.map(x=>x.volume),packaged=rows.map(x=>x.packagedVolumeVerified);
  await query(`INSERT INTO item_types(type_id,name,group_id,market_group_id,volume_m3,packaged_volume_verified)
    SELECT * FROM UNNEST($1::integer[],$2::text[],$3::integer[],$4::integer[],$5::float8[],$6::boolean[])
    ON CONFLICT(type_id) DO UPDATE SET name=excluded.name,group_id=excluded.group_id,market_group_id=excluded.market_group_id,volume_m3=excluded.volume_m3,packaged_volume_verified=excluded.packaged_volume_verified,updated_at=now()`,
    [ids,names,groups,markets,volumes,packaged]);
  status.imported+=rows.length;
}

async function syncGroups(){
  const groupsUrl=process.env.SDE_MARKET_GROUPS_URL??'https://sde.evetech.net/tranquility/latest/marketGroups.jsonl';
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),120_000);
  try{
    const r=await fetch(groupsUrl,{signal:controller.signal,headers:{'User-Agent':'EVE-Market-Intelligence/1.0'}});
    if(!r.ok)throw new Error(`SDE market groups HTTP ${r.status}`);
    const raw=await r.text();const rows:{id:number;name:string;parent:number|null}[]=[];
    for(const line of raw.split('\n')){
      if(!line.trim())continue;
      const v=JSON.parse(line);
      const id=Number(v.marketGroupID??v.market_group_id??v._key);
      const n=v.name??v.marketGroupName;
      const name=typeof n==='string'?n:n?.en??n?.en_US??null;
      const parent=Number(v.parentGroupID??v.parentGroupId??v.parent_group_id);
      if(Number.isSafeInteger(id)&&id>0&&name)rows.push({id,name,parent:Number.isSafeInteger(parent)&&parent>0?parent:null});
    }
    for(let n=0;n<rows.length;n+=300){
      const batch=rows.slice(n,n+300);
      await query(`INSERT INTO market_groups(group_id,name,parent_group_id)
        SELECT * FROM UNNEST($1::integer[],$2::text[],$3::integer[])
        ON CONFLICT(group_id) DO UPDATE SET name=excluded.name,parent_group_id=excluded.parent_group_id,updated_at=now()`,
        [batch.map(x=>x.id),batch.map(x=>x.name),batch.map(x=>x.parent)]);
    }
  }finally{clearTimeout(timeout)}
}

export function catalogStatus(){return {...status};}
export function startCatalogSync(){
  if(current)return {started:false,...status};
  status={state:'running',processed:0,imported:0,updatedAt:new Date().toISOString()};
  current=(async()=>{
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),15*60_000);
    try{
      await syncGroups();
      const response=await fetch(url,{signal:controller.signal,headers:{'User-Agent':'EVE-Market-Intelligence/1.0'}});
      if(!response.ok||!response.body)throw new Error(`SDE catálogo HTTP ${response.status}`);
      const decoder=new TextDecoder();let buffer='';let batch:ReturnType<typeof normalize>[]=[];
      for await (const chunk of response.body){
        buffer+=decoder.decode(chunk,{stream:true});let index=buffer.indexOf('\n');
        while(index>=0){
          const line=buffer.slice(0,index).trim();buffer=buffer.slice(index+1);
          if(line){status.processed++;const rec=normalize(JSON.parse(line));if(rec)batch.push(rec);}
          if(batch.length>=500){await save(batch);batch=[];status.updatedAt=new Date().toISOString();}
          index=buffer.indexOf('\n');
        }
      }
      if(buffer.trim()){status.processed++;const rec=normalize(JSON.parse(buffer.trim()));if(rec)batch.push(rec);}
      await save(batch);status.state='complete';status.updatedAt=new Date().toISOString();
    }catch(e){status.state='error';status.error=e instanceof Error?e.message:String(e);status.updatedAt=new Date().toISOString();}
    finally{clearTimeout(timer);current=null;}
  })();
  return {started:true,...status};
}
