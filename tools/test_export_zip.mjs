// Exercise the actual PNG export and independently read its standard ZIP32
// records. Node 22 includes CRC-32 in node:zlib.
import {loadMapperTestSource} from './mapper_test_source.mjs';
import assert from 'node:assert/strict';
import {crc32} from 'node:zlib';
import vm from 'node:vm';

const {runtime} = await loadMapperTestSource();
const ctx = vm.createContext({
  Blob, EXPORT_PNG_SELECTION_LIMIT:337, throwIfExportCancelled() {},
  applyExportStageAspect:()=>({label:'Square'}), getDownloadAspectValue:()=> '1:1',
  setDownloadStatus(){},setExportProgress(){},getExportBaseName:()=>'flood-map',
  getSafeFrameStamp:entry=>entry.stamp,canvasToBlob:async canvas=>canvas,
  async withExportFrames(items,encode){
    for (const [sequence,item] of items.entries()) await encode({...item,sequence});
  },
  downloadBlob(blob,name){outputs.push({blob,name});}
});
for (const name of ['createPngZipWriter','exportPng']) {
  const body = runtime.match(new RegExp('^    (?:async )?function '+name+'\\([\\s\\S]*?\\n    }','m'));
  assert(body,'Missing '+name);
  vm.runInContext(body[0],ctx);
}

const outputs=[];
const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const png=new Blob([bytes],{type:'image/png'});
const entries=Array.from({length:337},(_,i)=>({entry:{stamp:'stamp-'+i},canvas:png}));
await ctx.exportPng(entries.slice(0,1));
assert.equal(outputs.length,1);
assert.equal(outputs[0].name,'flood-map-stamp-0.png');
assert.equal(outputs[0].blob,png);
await ctx.exportPng(entries);
assert.equal(outputs.length,2);
const {blob,name}=outputs.at(-1);
assert.equal(name,'flood-map-pngs.zip');
assert.equal(blob.type,'application/zip');
const data=Buffer.from(await blob.arrayBuffer());
const u16=offset=>data.readUInt16LE(offset);
const u32=offset=>data.readUInt32LE(offset);
const end=data.length-22;
assert.equal(u32(end),0x06054b50);
assert.equal(u16(end+8),337);
assert.equal(u16(end+10),337);
let central=u32(end+16), local=0;
assert.equal(central+u32(end+12),end);
for (const [i,frame] of entries.entries()) {
  const filename=String(i+1).padStart(3,'0')+'-'+frame.entry.stamp+'.png';
  assert.equal(u32(central),0x02014b50);
  assert.equal(u32(central+42),local);
  assert.equal(u32(local),0x04034b50);
  assert.equal(u16(local+8),0,'PNG should be stored without compression');
  assert.equal(u32(local+14),crc32(bytes));
  assert.equal(u32(local+18),bytes.length);
  assert.equal(u32(local+22),bytes.length);
  assert.equal(u16(local+26),filename.length);
  assert.equal(u16(local+28),0);
  assert(data.subarray(local+4,local+30).equals(data.subarray(central+6,central+32)));
  assert.equal(data.toString('ascii',local+30,local+30+filename.length),filename);
  assert.equal(data.toString('ascii',central+46,central+46+filename.length),filename);
  local+=30+filename.length;
  assert(data.subarray(local,local+bytes.length).equals(bytes));
  local+=bytes.length;
  central+=46+filename.length;
}
assert.equal(central,end);
assert.equal(local,u32(end+16));

// Individual images often leave their archive. Keep the UTC stamp and
// identify the forecast without adding one to an observation.
const labels=[undefined,'Best Case','Likely','Worst Case'];
await ctx.exportPng(labels.map((exportForecastLabel,index)=>({
  entry:{stamp:'hour-'+index,exportForecastLabel},canvas:png
})));
const mixed=Buffer.from(await outputs.pop().blob.arrayBuffer());
let offset=0;
for (const expected of ['01-hour-0.png','02-hour-1-best-case.png','03-hour-2-likely.png','04-hour-3-worst-case.png']){
  assert.equal(mixed.readUInt32LE(offset),0x04034b50);
  const length=mixed.readUInt16LE(offset+26);
  assert.equal(mixed.toString('ascii',offset+30,offset+30+length),expected);
  offset+=30+length+mixed.readUInt16LE(offset+28)+mixed.readUInt32LE(offset+18);
}
assert.equal(mixed.readUInt32LE(offset),0x02014b50);

const writer=ctx.createPngZipWriter();
assert.throws(()=>writer.finish(),/No PNG frames/);
for (const name of ['../escape.png','C:\\outside.png','02-a/b.png','03-..png','04-b.png.exe','05-x\0.png']) {
  await assert.rejects(writer.add(name,png),/filename/);
}
await assert.rejects(writer.add('01-empty.png',new Blob()),/empty/);
await assert.rejects(writer.add('01-zip64.png',{size:0xffffffff}),/too large/);
await assert.rejects(writer.add('01-overflow.png',{size:0xffffffff-50}),/too large/);
await assert.rejects(writer.add('01-short.png',{size:500,slice:()=>png}),/complete PNG/);
await writer.add('01-a.png',png);
await assert.rejects(writer.add('01-a.png',png),/duplicate/);
await assert.rejects(writer.add('02-overflow.png',{size:0xffffffff-220}),/too large/);
assert(writer.finish().size);
assert.throws(()=>writer.finish(),/No PNG frames/);

let reads=0, cancelled=false;
class LargeImage extends Blob {
  arrayBuffer(){throw Error('Entire image copied');}
  slice(start,end){
    assert(end-start<=2*1024*1024,'CRC working buffer exceeds 2 MiB');
    reads++;
    return super.slice(start,end);
  }
}
const large=new LargeImage([new Uint8Array(5*1024*1024)]);
const bounded=ctx.createPngZipWriter();
await bounded.add('01-large.png',large);
assert.equal(reads,3);
assert(bounded.finish().size>large.size);
ctx.throwIfExportCancelled=()=>{if (cancelled||reads>3) throw Error('cancelled');};
await assert.rejects(ctx.createPngZipWriter().add('01-cancel.png',large),/cancelled/);
assert.equal(reads,4,'Cancelling a checksum should stop before the next block');
cancelled=true;
await assert.rejects(ctx.exportPng(entries),/cancelled/);
assert.equal(outputs.length,2,'A cancelled export must never download a partial file');
console.log('PASS single PNG, 337 ordered ZIP members, CRC-32, bounded reads, name validation, overflow and cancellation.');
