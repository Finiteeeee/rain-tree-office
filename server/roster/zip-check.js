const {inflateRawSync}=require('node:zlib');
const LIMIT=40*1024*1024;
function checkXlsxZip(buffer){
 let end=-1;for(let i=buffer.length-22;i>=Math.max(0,buffer.length-65557);i--)if(buffer.readUInt32LE(i)===0x06054b50&&i+22+buffer.readUInt16LE(i+20)===buffer.length){end=i;break;}
 if(end<0)throw new Error('Invalid ZIP directory');
 const count=buffer.readUInt16LE(end+10),offset=buffer.readUInt32LE(end+16);let cursor=offset,total=0;
 if(count>2000 || offset>=end || buffer.readUInt16LE(end+4)!==0 || buffer.readUInt16LE(end+6)!==0)throw new Error('Archive too complex');
 for(let i=0;i<count;i++){
  if(cursor+46>end||buffer.readUInt32LE(cursor)!==0x02014b50)throw new Error('Invalid ZIP entry');
  const flags=buffer.readUInt16LE(cursor+8),method=buffer.readUInt16LE(cursor+10),compressed=buffer.readUInt32LE(cursor+20),size=buffer.readUInt32LE(cursor+24),local=buffer.readUInt32LE(cursor+42);
  if((flags&1)||total+size>LIMIT||local+30>offset||buffer.readUInt32LE(local)!==0x04034b50)throw new Error('Encrypted or excessive ZIP entry');
  const start=local+30+buffer.readUInt16LE(local+26)+buffer.readUInt16LE(local+28);
  if(start+compressed>offset)throw new Error('Invalid ZIP data');
  const data=buffer.subarray(start,start+compressed);
  const actual=method===0?data.length:method===8?inflateRawSync(data,{maxOutputLength:Math.max(1,LIMIT-total)}).length:-1;
  if(actual!==size)throw new Error('Invalid ZIP size');total+=actual;
  cursor+=46+buffer.readUInt16LE(cursor+28)+buffer.readUInt16LE(cursor+30)+buffer.readUInt16LE(cursor+32);
 }
 if(cursor> end)throw new Error('Invalid ZIP directory length');
}
module.exports={checkXlsxZip};
