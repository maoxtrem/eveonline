import { createConnection } from 'node:net';

// Optional, fail-open Redis read-through cache. Only GET and SET EX are needed.
// Single-command connections avoid stale persistent state when Redis restarts.
const host=process.env.REDIS_HOST??'redis';
const port=Number(process.env.REDIS_PORT??6379);
const enabled=process.env.REDIS_ENABLED!=='false';

async function command(parts:string[]):Promise<string|null>{
 if(!enabled)return null;
 return new Promise(resolve=>{
  const socket=createConnection({host,port});
  let settled=false,buffer=Buffer.alloc(0);
  const done=(value:string|null)=>{
    if(settled)return;
    settled=true;socket.destroy();resolve(value);
  };
  socket.setTimeout(450);
  socket.on('timeout',()=>done(null));
  socket.on('error',()=>done(null));
  socket.on('connect',()=>{
    const message='*'+parts.length+'\r\n'+parts.map(p=>'$'+Buffer.byteLength(p)+'\r\n'+p+'\r\n').join('');
    socket.write(message);
  });
  socket.on('data',chunk=>{
    buffer=Buffer.concat([buffer,chunk]);
    if(buffer.length>20_000_000){done(null);return}
    // A GET reply is a bulk string; a SET reply is +OK.
    if(buffer[0]===43){if(buffer.includes(10))done('OK');return}
    if(buffer[0]===45){if(buffer.includes(10))done(null);return}
    if(buffer[0]!==36){done(null);return}
    const end=buffer.indexOf('\r\n');
    if(end<0)return;
    const length=Number(buffer.subarray(1,end).toString());
    if(length===-1){done(null);return}
    if(!Number.isInteger(length)||length<0||length>16_000_000){done(null);return}
    if(buffer.length>=end+2+length+2)done(buffer.subarray(end+2,end+2+length).toString('utf8'));
  });
 });
}

export async function readCache<T>(key:string):Promise<T|null>{
 const raw=await command(['GET',key]);
 if(!raw)return null;
 try{return JSON.parse(raw) as T}catch{return null}
}
export async function writeCache(key:string,value:unknown,seconds=120):Promise<void>{
 try{await command(['SET',key,JSON.stringify(value),'EX',String(seconds)])}catch{/* optional cache */}
}
