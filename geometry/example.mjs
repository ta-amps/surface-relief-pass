import * as T from 'three';
import {createRelief} from './relief.mjs';

// An original, gently dipping shelf. The macro profile, tide line and UVs are
// authored here. The relief pass can add the smaller, broken stone surface.
export function makeShelf(width=8,depth=5) {
  if (![width,depth].every(x=>Number.isFinite(x) && x>0)) throw new RangeError('Choose positive shelf dimensions');
  const geo=new T.PlaneGeometry(width,depth,16,10).rotateX(-Math.PI*.5);
  const verts=geo.attributes.position;
  const color=new T.Color(), high=new T.Color(0xb59e84), low=new T.Color(0x34434a);
  const pigment=new T.BufferAttribute(new Float32Array(verts.count*3),3);
  for (let i=0;i<verts.count;i++) {
    const x=verts.getX(i)/width, z=verts.getZ(i)/depth;
    const ledge=.014*Math.tanh(18*(.08-z-.07*Math.sin(8*x)));
    const ridge=.007*Math.sin(14*z+3*x)*Math.cos(5*x-.7);
    const h=ledge+ridge-.058*z+.004*Math.cos(22*x+3*z);
    verts.setY(i,depth*h);
    const dry=T.MathUtils.smoothstep(h,-.023,.024);
    color.copy(low).lerp(high,.1+.7*dry).multiplyScalar(.89+.12*Math.cos(24*x+17*z));
    pigment.setXYZ(i,color.r,color.g,color.b);
  }
  geo.setAttribute('color',pigment);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  const mesh=new T.Mesh(geo,new T.MeshStandardMaterial({color:0xffffff,vertexColors:true,roughness:.82}));
  mesh.name='Basalt shelf'; mesh.castShadow=true; mesh.receiveShadow=true;
  return mesh;
}

export const shelfSettings={
  levels:3,maxVertices:20000,maxTriangles:30000,maxBytes:1024*1024,
  seed:5,direction:'normal',pinEdges:true,
  layers:[{wavelength:1.4,amplitude:.075},{wavelength:.37,amplitude:.018}]
};

export function shelfStudy() {
  const mesh=makeShelf();
  const relief=createRelief(mesh,shelfSettings);
  if (!relief.ok) throw new Error(relief.reason);
  return {mesh,relief};
}
