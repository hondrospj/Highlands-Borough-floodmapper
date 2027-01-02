/* One bounded decode per town. Share an immutable compressed Blob with
 * the worker and transfer only the final indexed buffers to the renderer. */
"use strict";
self.onmessage = async ({ data }) => {
  const requireValid = pass => { if (!pass) throw new Error("Invalid building mesh"); };
  try {
    const { asset, packed, count, anchor } = data;
    requireValid(packed.size === asset.bytes && packed.size <= 7e6);
    requireValid(Number.isSafeInteger(asset.raw) && asset.raw >= 16 && asset.raw <= 35e6);
    // Avoid a second town-sized allocation while joining inflated chunks.
    const bytes = new Uint8Array(asset.raw), buffer = bytes.buffer;
    const reader = packed.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    let written = 0;
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      requireValid(written + value.length <= bytes.length);
      bytes.set(value,written);
      written += value.length;
    }
    requireValid(written === bytes.length);
    const v = new DataView(buffer);
    const records = v.getUint32(4, true), nv = v.getUint32(8, true), ni = v.getUint32(12, true);
    requireValid(v.getUint32(0, false) === 0x42334431 && records === count && records <= 12000 &&
      nv <= 900000 && ni <= 3300000 && 16 + 16 * records + 18 * nv + 2 * ni === buffer.byteLength);
    const geometry = new ArrayBuffer(24 * nv);
    const xyz = new Float32Array(geometry), words = new Int16Array(geometry);
    const indices = new Uint32Array(ni), picks = [], drawRanges = [];
    let start = 16, vertex = 0, next = 0, group = null;
    for (let n = 0; n < records; n++) {
      const x = v.getInt32(start, true), y = v.getInt32(start + 4, true);
      const ground = v.getInt16(start + 8, true) / 100;
      const length = v.getUint16(start + 10, true), elements = v.getUint32(start + 12, true);
      requireValid(length >= 3 && elements > 0 && !(elements % 3) &&
        length + vertex <= nv && next + elements <= ni && Math.max(Math.abs(x),Math.abs(y)) < 1800000);
      start += 16;
      const columns = new Int16Array(buffer, start, 9 * length);
      let left = Infinity, far = Infinity, top = -Infinity, right = -Infinity, near = -Infinity, bottom = Infinity;
      for (let j = 0; j < length; ++j) {
        const a = (x + columns[j]) * .01, b = (y + columns[length+j]) * .01, z = columns[2*length+j] * .01;
        const offset = 6 * (vertex+j);
        xyz[offset] = a;
        xyz[offset+1] = b;
        xyz[offset+2] = z;
        for (let k = 0; k < 6; ++k) words[2*offset+6+k] = columns[(3+k)*length+j];
        left = Math.min(left,a); right = Math.max(right,a);
        far = Math.min(far,b); near = Math.max(near,b);
        bottom = Math.min(bottom,z); top = Math.max(top,z);
      }
      start += length * 18;
      const faces = new Uint16Array(buffer,start,elements);
      for (let j=0; j<elements; j++) {
        requireValid(faces[j] < length);
        indices[next+j] = vertex+faces[j];
      }
      picks.push([next,next+elements,left,far,ground,right,near,top,n]);
      // The file is ordered in neighbourhoods. Merge contiguous draws within
      // one block so that looking along a street only submits nearby geometry.
      if (!group || left < group[2]-205 || right > group[5]+205 || far < group[3]-205 ||
          near > group[6]+205 || group[5]-group[2] > 345 || group[6]-group[3] > 345 || group[1]>45000) {
        group = [next,0,left,far,bottom,right,near,top];
        drawRanges.push(group);
      }
      group[1] += elements;
      group[2] = Math.min(group[2],left); group[3] = Math.min(group[3],far); group[4] = Math.min(group[4],bottom);
      group[5] = Math.max(group[5],right); group[6] = Math.max(group[6],near); group[7] = Math.max(group[7],top);
      start += elements * 2;
      vertex += length;
      next += elements;
    }
    requireValid(start===buffer.byteLength && vertex===nv && next===ni);
    self.postMessage({geometry,indices,picks,drawRanges,anchor},[geometry,indices.buffer]);
    self.close();
  } catch (error) {
    self.postMessage({error:String(error.message || error)});
    self.close();
  }
};
