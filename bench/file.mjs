// Keep this viewer to one self-contained GLB. The browser never resolves asset paths.
const cap=64*1024*1024;
export const modelByteLimit=cap;
const ok=(a,b)=>{if(!a)throw Error(b)};
const num=(n,limit)=>Number.isSafeInteger(n)&&n>=0&&n<limit;
const blocked=new Set(['KHR_draco_mesh_compression','EXT_meshopt_compression','KHR_meshopt_compression','KHR_texture_basisu','EXT_texture_webp','EXT_texture_avif']);
function dimensions(bin,type){
  const v=new DataView(bin.buffer,bin.byteOffset,bin.byteLength);
  if(type==='image/png'){
    ok(v.byteLength>32&&v.getUint32(0)===0x89504e47&&v.getUint32(4)===0x0d0a1a0a&&v.getUint32(12)===0x49484452,'Invalid embedded PNG');
    return [v.getUint32(16),v.getUint32(20)];
  }
  ok(type==='image/jpeg'&&v.byteLength>10&&v.getUint16(0)===0xffd8,'Use embedded PNG or JPEG textures');
  let i=2;
  while(i+9<v.byteLength){
    if(bin[i]!==255)break;
    while(bin[i]===255)i++;
    const t=bin[i++];
    if(t===0xda||t===0xd9)break;
    if(t===1||(t>=0xd0&&t<=0xd7))continue;
    const len=v.getUint16(i);
    if(len<2||i+len>v.byteLength)break;
    if(t>=0xc0&&t<=0xcf&&![0xc4,0xc8,0xcc].includes(t)&&len>=7)return [v.getUint16(i+5),v.getUint16(i+3)];
    i+=len;
  }
  throw Error('Cannot measure an embedded JPEG');
}
export function inspectBuffer(buffer){
  ok(buffer instanceof ArrayBuffer&&buffer.byteLength>=32,'Choose a complete GLB file');
  ok(buffer.byteLength<=cap,'Use a GLB up to 64 MiB');
  const v=new DataView(buffer),word=at=>v.getUint32(at,true);
  ok(word(0)===0x46546c67&&word(4)===2&&word(8)===buffer.byteLength,'Expected a binary glTF 2.0 file');
  const n=word(12),bin=28+n;
  ok(n>0&&n%4===0&&n<=8*1024*1024&&word(16)===0x4e4f534a&&bin<=buffer.byteLength,'Missing GLB model description');
  const size=word(bin-8);
  ok(word(bin-4)===0x004e4942&&size>0&&bin+size===buffer.byteLength,'Use a GLB with one embedded binary chunk');
  let doc;
  try{doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(new Uint8Array(buffer,20,n)))}
  catch{throw Error('Invalid model description')}
  ok(doc?.asset?.version==='2.0','Export a glTF 2.0 binary model');
  const queue=[doc];
  let visited=0;
  while(queue.length){
    const o=queue.pop();
    ok(++visited<300000,'Simplify this file before previewing it');
    for (const [k,x] of Object.entries(o)) {
      ok(k!=='uri','Include every image and buffer in the GLB file');
      ok(k!=='__proto__'&&k!=='constructor'&&k!=='prototype','Unsupported property in the model');
      ok(!blocked.has(k),'Export without compression and embed JPEG or PNG textures');
      if(x&&typeof x==='object')queue.push(x);
    }
  }
  const {buffers,bufferViews,meshes,nodes,scenes,images=[],accessors,animations=[]}=doc;
  for(const a of [buffers,bufferViews,meshes,nodes,scenes,images,accessors,animations])ok(Array.isArray(a),'Invalid or incomplete asset tables');
  ok(buffers.length===1&&num(buffers[0]?.byteLength,size+1)&&size-buffers[0].byteLength<=3,'Unexpected embedded data length');
  ok(nodes.length<=5000&&meshes.length<=2500&&nodes.length>0&&meshes.length>0&&scenes.length>0&&scenes.length<=40,'Preview up to 2,500 meshes and 5,000 nodes');
  ok(images.length<=96,'Preview up to 96 embedded images');
  ok((doc.extensionsRequired??[]).every(k=>!blocked.has(k)),'Export without geometry or texture compression');
  for(const b of bufferViews){
    const off=b.byteOffset??0;
    ok(b.buffer===0&&num(off,size)&&num(b.byteLength,size+1-off)&&b.byteLength>0,'Invalid binary range');
  }
  let pixels=0;
  for(const im of images){
    ok(num(im.bufferView,bufferViews.length),'Embed images in binary buffer views');
    const b=bufferViews[im.bufferView];
    const [w,h]=dimensions(new Uint8Array(buffer,bin+(b.byteOffset??0),b.byteLength),im.mimeType);
    pixels+=w*h;
    ok(w>0&&h>0&&Math.max(w,h)<=8192&&pixels<=56*1024**2,'Reduce source images to 8,192 pixels per side and 56 megapixels in total');
  }
  let elements=0;
  for(const a of accessors){
    ok(num(a.count,12000001),'Accessor exceeds preview limits');
    const stride=({SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:4,MAT3:9,MAT4:16})[a.type];
    ok(Number.isFinite(stride)&&(elements+=a.count*stride)<64000000,'Reduce total attribute data');
  }
  const state=new Uint8Array(nodes.length);
  function visit(i,depth){
    ok(num(i,nodes.length)&&depth<128&&!state[i],'Use a finite model hierarchy with separate child nodes');
    state[i]=1;
    for (const child of nodes[i].children??[])visit(child,depth+1);
    state[i]=2;
  }
  for(const scene of scenes){
    state.fill(0);
    for(const i of scene.nodes??[])visit(i,0);
  }
  return {bytes:buffer.byteLength,meshCount:meshes.length,pixels,images:images.length,animations:animations.length};
}
export async function assetHash(bytes){
  if(!globalThis.crypto?.subtle)throw Error('Open the viewer from a local file or localhost');
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return [...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,'0')).join('');
}
