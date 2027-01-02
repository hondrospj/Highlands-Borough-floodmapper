/* Shared North Wildwood street-scale renderer. Generated geometry uses true
 * dimensions in local Mercator metres. Heights and styling are visual only. */
(() => {
"use strict";
const CUTOVER = 15.25, STRIDE = 24;
let signs;
const LAYER = "nw-measured-roofs", ORIGINAL = "nw-3d-buildings";
function need(pass) {
  if (!pass) throw new Error("Building geometry could not be validated");
}

async function readAsset(asset,limit,timeout) {
  need(Number.isSafeInteger(asset.bytes) && asset.bytes>0 && asset.bytes<=limit);
  const response=await fetch(asset.url,{integrity:asset.integrity,signal:AbortSignal.timeout(timeout)});
  if (!response.ok) throw new Error("Building data is unavailable");
  const file=await response.blob();
  need(file.size===asset.bytes);
  return file;
}

async function footprints(config) {
  const file=await readAsset(config.footprints,1800000,35000);
  const json = await new Response(file.stream().pipeThrough(new DecompressionStream("gzip"))).json();
  need(json.version===1 && json.town===config.town && json.rows.length===config.count && json.signs.length===50);
  signs=json.signs;
  const features=[];
  for (let index=0;index<json.rows.length;index++) {
    const [id,lon,lat,rings,height,grade,levels,slot,footprintId,foundationHeightFt,
      localGroundNavd88Ft,modeledFirstFloorNavd88Ft,address,road] = json.rows[index];
    const landmark=typeof slot==="number" ? json.signs[slot][0] : null;
    const coordinates = rings.map(packed => {
      const ring=[];
      for (let j=0; j<packed.length; j+=2)
        ring.push([(lon+packed[j])/1e7,(lat+packed[j+1])/1e7]);
      need(ring.length>=3);
      ring.push(ring[0]);
      return ring;
    });
    const properties={coastIndex:index,roofModelId:id,renderHeightM:height/100,stories:levels,
      visualGroundNavd88Ft:grade/30.48,street:road,landmark,footprintId,foundationHeightFt,
      localGroundNavd88Ft,modeledFirstFloorNavd88Ft,address:landmark || address || road || ""};
    // Preserve the same interior position for a search and a roof tap.
    if (landmark) {
      properties.landmarkLng=lon/1e7;
      properties.landmarkLat=lat/1e7;
    }
    features.push({ type:"Feature", id, properties, geometry:{ type:"Polygon",coordinates } });
    // Yield during the largest towns so the map remains interactive.
    if (index%1400===1399) await new Promise(resolve=>setTimeout(resolve,0));
  }
  return {type:"FeatureCollection",features};
}

let prepared;
async function loadMesh(config) {
  const [code,packed]=await Promise.all([
    readAsset(config.decoder,100000,20000),
    readAsset(config.surfaces,7000000,45000)
  ]);
  const blob=URL.createObjectURL(code.slice(0,code.size,"text/javascript"));
  let worker;
  try {
    worker=new Worker(blob,{name:config.town+" building geometry"});
    return await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(new Error("Building surfaces timed out")),60000);
      worker.onmessage=({data})=>{
        clearTimeout(timeout);
        if (data.error) reject(new Error(data.error));
        else resolve(data);
      };
      worker.onerror=event=>{clearTimeout(timeout);reject(new Error(event.message||"Surface reader failed"));};
      worker.postMessage({asset:config.surfaces,packed,count:config.count,anchor:config.anchor});
    });
  } finally {
    worker?.terminate();
    URL.revokeObjectURL(blob);
  }
}
function prepare(config) {
  if (!prepared) prepared=loadMesh(config).catch(error=>{prepared=null;throw error;});
  return prepared;
}

function signage() {
  const canvas=document.createElement("canvas");
  canvas.width=1024;canvas.height=800;
  const ctx=canvas.getContext("2d",{alpha:false});
  need(ctx);
  const labels={
    "Twin Lights South Tower and Keepers’ Quarters":"TWIN LIGHTS",
    "Wildwood Water Tower":"WILDWOOD","95th Street Water Tower":"STONE HARBOR",
    "Pete & Elda’s and Carmen’s Pizzeria":"Pete & Elda’s",
    "Avalon Elementary School and Free Public Library":"AVALON ELEMENTARY",
    "Jersey Shore University Medical Center":"JERSEY SHORE",
    "Neptune City Borough Hall and Fire Company":"NEPTUNE CITY",
    "Neptune Township Municipal Building":"NEPTUNE TOWNSHIP"
  };
  for(let j=0;j<50;j++) {
    const [name,ink,kind]=signs[j];
    const x=256*(j%4), y=60*Math.floor(j/4);
    ctx.fillStyle="#"+ink;ctx.fillRect(x,y,256,60);
    ctx.fillStyle="#fff8ed";ctx.textBaseline="middle";ctx.textAlign="center";
    if (kind==="water") {
      ctx.fillStyle=name==="Wildwood Water Tower"?"#cee7eb":"#89c0db";
      ctx.fillRect(x,y,256,60);
      ctx.fillStyle="#193a56";ctx.font="900 44px system-ui,sans-serif";
      ctx.fillText(labels[name]||name,x+128,y+30,241);
      continue;
    }
    if (kind==="caribbean") {
      ctx.fillStyle="#eff2d9";ctx.fillRect(x,y,256,60);
      ctx.font="italic bold 49px Georgia,serif";
      ctx.fillStyle="#d03b42";ctx.fillText("Caribbean",x+128,y+29,241);
      continue;
    }
    const period=/^(doowop|diner|cafe|panam|inn|grand|victorian)$/.test(kind);
    const title=labels[name] || name.replace(/ (Volunteer |Oceanfront |Beach )?(Fire Company|Motor Inn|Hotel|Motel|Beach Resort|Resort|Ocean Resort)$/,"");
    const label=period?title:title.toUpperCase();
    ctx.font=period?"italic bold 40px Georgia,serif":"bold 37px system-ui,sans-serif";
    ctx.fillText(label,x+128,y+29,230);
    if (!period) {
      ctx.fillStyle="rgba(255,255,255,.65)";
      ctx.fillRect(x+7,y+4,242,2);ctx.fillRect(x+7,y+54,242,2);
    }
  }
  return canvas;
}

const vertexSource = `#version 300 es
precision highp float;
uniform mat4 u_projection;
layout(location=0) in vec3 a_position;
layout(location=1) in vec4 a_color;
layout(location=2) in vec4 a_wall;
out vec3 world;
out vec4 wall;
flat out vec4 paint;
void main() {
  world=vec3(a_position.x,-a_position.y,a_position.z);
  paint=vec4(a_color.rgb/255.,a_color.w);
  wall=a_wall*.01;
  gl_Position=u_projection*vec4(a_position,1.);
}`;
const fragmentSource = `#version 300 es
precision highp float;
in vec3 world;
in vec4 wall;
flat in vec4 paint;
uniform sampler2D u_signs;
out vec4 outputColor;

float coverage(vec2 p, vec2 halfWidth, vec2 aa) {
  vec2 a=1.-smoothstep(halfWidth-aa,halfWidth+aa,abs(p));
  return a.x*a.y;
}
void main() {
  vec3 n=normalize(cross(dFdx(world),dFdy(world)));
  vec3 base=paint.rgb;
  vec3 sun=normalize(vec3(-.53,-.39,.79));
  float px=max(.002,length(fwidth(world)));
  if(paint.a < .5) {
    if(n.z<0.) n=-n;
    if(length(wall.xyz)>.25) n=normalize(mix(n,normalize(wall.xyz),.71));
    float illumination=.64+.414*max(0.,dot(n,sun))+.071*n.z;
    float row=world.z*.83+world.x*.26+world.y*.14;
    float grain=.012*sin(40.*row)*clamp(1.-px*7.,0.,1.);
    base=base*illumination+vec3(grain);
  } else if(paint.a>=118.) {
    float light=.758+.303*max(0.,dot(n,sun))+.04*abs(n.z);
    vec2 span=max(vec2(.001),wall.zw);
    vec2 uv=wall.xy/span;
    float reveal=clamp(1.-px*1.4,0.,1.);
    vec3 trim=vec3(.967,.954,.921);
    vec3 pane=mix(vec3(.15,.26,.323),vec3(.40,.54,.625),smoothstep(.02,.97,uv.y));
    if(paint.a==126.) {
      float index=round(wall.z);
      vec2 start=vec2(256.*mod(index,4.),60.*floor(index*.25));
      vec2 coord=start+vec2(2.,2.)+clamp(vec2(wall.x,1.-wall.y),0.,1.)*vec2(252.,56.);
      base=textureLod(u_signs,coord/vec2(1024.,800.),clamp(log2(max(.001,px*35.)),0.,2.)).rgb;
    } else if(paint.a==125.) {
      float baluster=abs(fract(wall.x*5.8)-.5);
      if(wall.y>.105 && uv.y<.93 && baluster>.105)discard;
    } else if(paint.a==124.) {
      float stripes=step(.5,fract(wall.x*1.845));
      base=mix(base,trim,stripes*.86*reveal);
    } else if(paint.a==123.) {
      float groove=smoothstep(.411,.48,abs(fract(wall.y*2.7)-.5));
      base*=1.-groove*.21*reveal;
      if(uv.y>.52 && uv.y<.74 && abs(fract(uv.x*4.)-.5)<.39)base=pane;
    } else if(paint.a==122. || paint.a==121.) {
      float bays=max(1.,floor(span.x/1.34+.42));
      float left=abs(fract(uv.x*bays)-.5);
      float edge=max(.014,px*.55);
      float mullion=smoothstep(.46-edge,.499,left);
      float frame=max(mullion,1.-smoothstep(.016,.04+edge, min(uv.y,1.-uv.y)));
      if (paint.a==122. && uv.y<.18)frame=1.;
      frame=max(frame,1.-smoothstep(.013,.026+edge,abs(uv.y-.78)));
      base=mix(pane,base,frame);
    } else if(paint.a==120.) {
      vec2 rel=vec2(abs(uv.x-.5),uv.y);
      float radius=min(1.,span.x/span.y)*.43;
      float crown=1.-radius+sqrt(max(0.,.182-rel.x*rel.x))*radius/.43;
      if (rel.x<.439 && rel.y<crown && rel.y>.046) {
        float bars=step(.443,abs(fract(uv.y*4.)-.5));
        bars=max(bars,step(.426,abs(fract(uv.x*3.)-.5)));
        base=mix(pane,trim,bars*reveal*.73);
      }
    } else if(paint.a==119.) {
      base*=1.-.22*step(.72,fract(wall.y*10.))*reveal;
    } else if(paint.a==118.) {
      // Shared panel coordinates preserve pitch and row spacing across roof joins.
      vec2 cell=abs(fract(uv)-.5);
      float edge=max(cell.x,cell.y);
      float rail=smoothstep(.45-min(.085,px*.28),.49,edge);
      base=mix(base,vec3(.72,.76,.78),rail*.84*reveal);
      base+=vec3(.045,.055,.064)*(.5-cell.y);
      light=.83+.22*abs(n.z);
    }
    base*=light;

  } else {
    float u=wall.x,v=wall.y,span=wall.z,level=wall.w;
    float light=.765+.30*max(dot(n,sun),0.);
    float levels=mod(paint.a-1.,24.);
    float style=floor((paint.a-1.)/24.);
    float reveal=clamp(1.-px*2.8,0.,1.);
    float corner=1.-smoothstep(.08,.12+px,min(u,span-u));
    float siding=.022*cos(v*39.27)*clamp(1.-px*8.,0.,1.);
    base=mix(base+vec3(siding),vec3(.97,.964,.93),corner*reveal);
    base*=.86+.14*smoothstep(-.05,1.3,v);
    base=mix(vec3(.69,.69,.66),base,smoothstep(-.1,.04,v));
    // Draw windows on full-height walls in the map and in 3D exports.
    if(levels>.5 && span>1.85 && v>0. && v<level*levels) {
      float spacing=style==4. ? 3.65 : (style==2. ? 2.48 : (style==3. ? 3.64 : 3.05));
      float bays=max(1.,floor((span-.35)/spacing+.5));
      float bay=span/bays;
      float width=style==4. ? 1.14 : (style==3. ? .91 : (style==2. ? .456 : .55));
      vec2 size=vec2(min(width,bay*.325),min(style==1. ? .88 : .733,level*.232));
      vec2 rel=vec2(mod(u,bay)-bay*.5,mod(v,level)-level*.525);
      vec2 aa=max(vec2(.012),.6*fwidth(wall.xy));
      float shadow=coverage(rel+vec2(.04,.075),size+.098,aa);
      float casing=coverage(rel,size+.075,aa);
      float glass=coverage(rel,size,aa);
      float sash=1.-smoothstep(.018,.022+aa.y,abs(rel.y));
      if(style>=3.0) sash=max(sash,1.-smoothstep(.055,.075+aa.x,abs(rel.x)));
      if(style==4.)sash=1.-smoothstep(.026,.044+aa.x,abs(rel.x));
      if(style==1.) {
        float shutter=coverage(rel,size+vec2(.325,.068),aa);
        base=mix(base,vec3(.24,.32,.378),shutter*.86);
      }
      vec3 pane=mix(vec3(.17,.266,.321),vec3(.36,.495,.56),smoothstep(-.7,.7,rel.y));
      float bayId=floor(u/bay)+floor(v/level)*3.;
      float tone=fract(.389*bayId+.235*span);
      float horizon=.08+(.41-tone)*.21;
      float sheen=1.-smoothstep(.0,.13+px,abs(rel.y-horizon-rel.x*.18));
      pane+=vec3(.05,.065,.076)*n.y+vec3(.12,.115,.09)*(tone-.55);
      pane+=vec3(.09,.105,.12)*sheen*reveal;
      if(style==1.) {
        float bars=abs(abs(rel.x)-size.x*.35);
        sash=max(sash,(1.-smoothstep(.012,.021+aa.x,bars))*.76*reveal);
      }
      pane*=.81+.19*smoothstep(.0,.21,min(size.x+rel.x,size.y-rel.y));

      base=mix(base,base*.63,shadow);
      base=mix(base,vec3(.985,.964,.911),casing);
      base=mix(base,pane,glass*(1.-sash*.78));
      float sill=coverage(rel+vec2(0.,size.y+.055),vec2(size.x+.128,.049),aa);
      base=mix(base,vec3(.97,.954,.936),sill);
    }
    base*=light;
  }
  outputColor=vec4(base,1.);
}`;

function shader(gl,type,source) {
  const handle=gl.createShader(type);
  gl.shaderSource(handle,source);gl.compileShader(handle);
  return handle;
}

function visible(m,r) {
  // Positive-vertex bounding box test against each clip plane.
  for(let k=0;k<3;++k) for(const sign of [-1,1]) {
    const x=m[3]+sign*m[k], y=m[7]+sign*m[4+k], z=m[11]+sign*m[8+k];
    if (x*r[x<0?2:5]+y*r[y<0?3:6]+z*r[z<0?4:7]+m[15]+sign*m[12+k]<0) return false;
  }
  return true;
}

// Resolve the nearest actual triangle at a screen pixel. The native MapLibre
// hit target has a level cap and can overhang a sloping eave in a pitched view.
function roofPick(model, m, point, canvas) {
  const sx=2*point.x/canvas.clientWidth-1,sy=1-2*point.y/canvas.clientHeight;
  if(!Number.isFinite(sx+sy))return null;
  const pos=new Float32Array(model.geometry);
  const {indices}=model;
  const u=[0,4,8,12].map(k=>m[k]-sx*m[k+3]);
  const v=[0,4,8,12].map(k=>m[k+1]-sy*m[k+3]);
  function line(plane,i) {
    return plane[0]*pos[i]+plane[1]*pos[i+1]+plane[2]*pos[i+2]+plane[3];
  }
  function cuts(p,b){
    const a=p[0],c=p[1],d=p[2];
    return a*b[a<0?2:5]+c*b[c<0?3:6]+d*b[d<0?4:7]+p[3]>=0 &&
      a*b[a<0?5:2]+c*b[c<0?6:3]+d*b[d<0?7:4]+p[3]<=0;
  }
  let nearest=Infinity,result=null;
  for(const b of model.picks){
    if(!cuts(u,b)||!cuts(v,b))continue;
    for(let j=b[0];j<b[1];j+=3) {
      const a=6*indices[j],h=6*indices[j+1],c=6*indices[j+2];
      const ax=line(u,a),bx=line(u,h),cx=line(u,c);
      const ay=line(v,a),by=line(v,h),cy=line(v,c);
      const i=bx*cy-cx*by,k=cx*ay-ax*cy,l=ax*by-bx*ay;
      const sum=i+k+l;
      if(Math.abs(sum)<1e-14||i*sum<0||k*sum<0||l*sum<0)continue;
      const z=(i*pos[a+2]+k*pos[h+2]+l*pos[c+2])/sum;
      if(z<b[4]-.08)continue;
      const x=(i*pos[a]+k*pos[h]+l*pos[c])/sum;
      const y=(i*pos[a+1]+k*pos[h+1]+l*pos[c+1])/sum;
      const w=m[3]*x+m[7]*y+m[11]*z+m[15];
      if(w<=0)continue;
      const depth=(m[2]*x+m[6]*y+m[10]*z+m[14])/w;
      if(depth<nearest && depth>=-1 && depth<=1){nearest=depth;result=b[8];}
    }
  }
  return result;
}

function createLayer(model, options) {
  let map,vao,vbo,ibo,program,projection,origin,unit,signsTexture,signSampler;
  const m=new Float32Array(16);
  function clear(gl) {
    if(vao)gl.deleteVertexArray(vao);
    if(vbo)gl.deleteBuffer(vbo);
    if(ibo)gl.deleteBuffer(ibo);
    if(signsTexture)gl.deleteTexture(signsTexture);
    if(program)gl.deleteProgram(program);
    vao=vbo=ibo=program=signsTexture=null;
  }
  function initialize(gl) {
    const prior=gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    const priorBuffer=gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    let vs,fs;
    try {
      vs=shader(gl,gl.VERTEX_SHADER,vertexSource);fs=shader(gl,gl.FRAGMENT_SHADER,fragmentSource);
      program=gl.createProgram();gl.attachShader(program,vs);gl.attachShader(program,fs);gl.linkProgram(program);
      // Submit both shaders before synchronizing with the graphics driver.
      if(!gl.getProgramParameter(program,gl.LINK_STATUS))
        throw new Error(gl.getProgramInfoLog(program) || gl.getShaderInfoLog(vs) || gl.getShaderInfoLog(fs));
      projection=gl.getUniformLocation(program,"u_projection");
      signSampler=gl.getUniformLocation(program,"u_signs");
      const oldTexture=gl.getParameter(gl.TEXTURE_BINDING_2D);
      const oldFlip=gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
      function texture(canvas) {
        const handle=gl.createTexture(); need(handle);
        gl.bindTexture(gl.TEXTURE_2D,handle);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,canvas);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
        gl.generateMipmap(gl.TEXTURE_2D);
        return handle;
      }
      try {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
        signsTexture=texture(signage());
      } finally {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,oldFlip);
        gl.bindTexture(gl.TEXTURE_2D,oldTexture);
      }
      vbo=gl.createBuffer();ibo=gl.createBuffer();vao=gl.createVertexArray();
      need(vbo&&ibo&&vao);
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER,vbo);gl.bufferData(gl.ARRAY_BUFFER,model.geometry,gl.STATIC_DRAW);
      need(gl.getBufferParameter(gl.ARRAY_BUFFER,gl.BUFFER_SIZE)===model.geometry.byteLength);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ibo);gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,model.indices,gl.STATIC_DRAW);
      need(gl.getBufferParameter(gl.ELEMENT_ARRAY_BUFFER,gl.BUFFER_SIZE)===model.indices.byteLength);
      for (let k=0;k<3;k++)gl.enableVertexAttribArray(k);
      gl.vertexAttribPointer(0,3,gl.FLOAT,false,STRIDE,0);
      gl.vertexAttribPointer(1,4,gl.UNSIGNED_BYTE,false,STRIDE,12);
      gl.vertexAttribPointer(2,4,gl.SHORT,false,STRIDE,16);
    } catch(e) {clear(gl);throw e;}
    finally {
      if(vs)gl.deleteShader(vs);if(fs)gl.deleteShader(fs);
      gl.bindVertexArray(prior);gl.bindBuffer(gl.ARRAY_BUFFER,priorBuffer);
    }
  }
  return {
    id:LAYER,type:"custom",renderingMode:"3d",
    onAdd(instance,gl) {
      map=instance;
      origin=window.maplibregl.MercatorCoordinate.fromLngLat(model.anchor,0);
      unit=origin.meterInMercatorCoordinateUnits();
      initialize(gl);
      if (!options.exportOnly) options.setPicker(point=>roofPick(model,m,point,map.getCanvas()));
    },
    onRemove(_map,gl) {clear(gl);if (!options.exportOnly) options.setPicker(null);map=null;},
    render(gl,args) {
      if(!map || map.getZoom()<CUTOVER || map.getPitch()<=10 ||
          !map.getLayer(ORIGINAL) || map.getLayoutProperty(ORIGINAL,"visibility")==="none")return;
      const a=args.defaultProjectionData?.mainMatrix || args.projectionMatrix || args;
      if(!a || gl.isContextLost())return;
      if(!program || !gl.isProgram(program))initialize(gl);
      for(let k=0;k<12;++k)m[k]=a[k]*unit;
      for(let k=0;k<4;++k)m[12+k]=a[k]*origin.x+a[4+k]*origin.y+a[12+k];
      gl.useProgram(program);gl.uniformMatrix4fv(projection,false,m);
      gl.uniform1i(signSampler,0);
      const oldUnit=gl.getParameter(gl.ACTIVE_TEXTURE);
      gl.activeTexture(gl.TEXTURE0);
      const oldBinding=gl.getParameter(gl.TEXTURE_BINDING_2D);
      gl.bindTexture(gl.TEXTURE_2D,signsTexture);
      gl.bindVertexArray(vao);
      gl.disable(gl.BLEND);gl.disable(gl.CULL_FACE);gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);gl.depthFunc(gl.LESS);
      let calls=0;
      for(const range of model.drawRanges) {
        if(!visible(m,range))continue;
        gl.drawElements(gl.TRIANGLES,range[1],gl.UNSIGNED_INT,range[0]*4);calls++;
      }
      gl.bindTexture(gl.TEXTURE_2D,oldBinding);
      gl.activeTexture(oldUnit);
      gl.depthMask(false);gl.bindVertexArray(null);
      if(!options.exportOnly && calls>0 && document.body.dataset.nwRoofDraw!=="ready")
        document.body.dataset.nwRoofDraw="ready";
    }
  };
}

async function install(map,config,payload,options) {
  const model=await prepare(config);
  need(payload?.features?.length===model.picks.length && signs?.length===50);
  if (!options.current() || !map.getLayer(ORIGINAL) || map.getLayer(LAYER)) return;
  try {
    map.addLayer(createLayer(model,options),ORIGINAL);
    need(map.getLayer(LAYER));
    // The original layer remains the stable vector-tile hit target and fallback.
    map.setPaintProperty(ORIGINAL,"fill-extrusion-opacity",["step",["zoom"],1,CUTOVER,0]);
    if (!options.exportOnly) {
      document.body.dataset.nwRoofModels=String(model.picks.length);
      document.body.dataset.landmarks3d="50";
    }
    map.triggerRepaint();
  } catch(e) {
    if(map.getLayer(ORIGINAL))map.setPaintProperty(ORIGINAL,"fill-extrusion-opacity",1);
    if(map.getLayer(LAYER))map.removeLayer(LAYER);
    throw e;
  }
}
window.coastRenderer=Object.freeze({footprints,prepare,install});
})();
