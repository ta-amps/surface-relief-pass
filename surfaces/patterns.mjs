// Original, tileable surface fields. No DOM or external image files.
// UV deltas are in fractions of a tile. The height field is in the same units.
const clamp = x => Math.max(0, Math.min(1, x));
const mix = (a, b, f) => a + (b - a) * f;
const ease = t => t * t * (3 - 2 * t);
const smooth = (a, b, x) => ease(clamp((x - a) / (b - a)));
const byte = x => Math.round(255 * clamp(x));
const wrap = (i,n) => ((i % n) + n) % n;

function stream(seed) {
  let n = seed >>> 0;
  return () => {
    n = (n + 0x6d2b79f5) >>> 0;
    let t = Math.imul(n ^ (n >>> 15), n | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Repeating value noise. Separate axis periods allow stone bedding and scoring.
function lattice(rng, nx, ny = nx) {
  const grid = Float32Array.from({ length:nx*ny }, () => 2*rng() - 1);
  return (u,v) => {
    const x = nx*u, y = ny*v;
    const i = Math.floor(x), j = Math.floor(y);
    const a = wrap(i,nx), b = (a+1)%nx;
    const p = wrap(j,ny)*nx, q = (p+nx)%grid.length;
    const f = ease(x-i);
    return mix(mix(grid[p+a],grid[p+b],f), mix(grid[q+a],grid[q+b],f), ease(y-j));
  };
}

// Stagger the rows as in a cooled bed of columnar basalt. The distance
// difference between nearest nuclei gives the joint. Each face has its own tilt.
function faults(rng,n) {
  const centres = Float32Array.from({length:n*n*2}, () => .30 + .40*rng());
  const slopes = Float32Array.from({length:n*n*3}, () => 2*rng()-1);
  const out = {edge:0,face:0,tilt:0};
  return (u,v) => {
    const x = u*n, y = v*n, j = Math.floor(y);
    let first = Infinity, second = Infinity;
    for (let yy=j-1; yy<=j+1; yy++) {
      const row = wrap(yy,n), sx = x-.5*(row&1), i = Math.floor(sx);
      for (let xx=i-1; xx<=i+1; xx++) {
        const k = row*n + wrap(xx,n);
        const dx = sx-(xx+centres[2*k]), dy = y-(yy+centres[2*k+1]);
        const d = dx*dx + dy*dy;
        if (d < first) {
          second = first; first = d;
          out.face = slopes[3*k];
          out.tilt = dx*slopes[3*k+1]+dy*slopes[3*k+2];
        } else if (d < second) second = d;
      }
    }
    out.edge = Math.sqrt(second) - Math.sqrt(first);
    return out;
  };
}

// Tiny domes or pits. Radius and offset keep the entire footprint inside its
// own cell. Distance is continuous even across the texture's repeat boundary.
function beads(rng,n,stretch) {
  const cells = Float32Array.from({length:n*n*4},rng);
  return (u,v,coverage) => {
    const x = n*u, y = n*v, i = Math.floor(x), j = Math.floor(y);
    const k = (j*n+i)*4;
    const visible = smooth(cells[k],cells[k]+.13,coverage*1.13);
    if (!visible) return 0;
    const r = .077 + .195*cells[k+1]*cells[k+1];
    const dx = (x-i-.5+(cells[k+2]-.5)*(.96-2*r))/r;
    const ry = r*stretch;
    const dy = (y-j-.5+(cells[k+3]-.5)*(.96-2*ry))/ry;
    const d = dx*dx+dy*dy;
    return visible*(1-smooth(0,1,d));
  };
}

// Each sampler reuses an output record. RGB denotes artist-facing sRGB byte
// values, followed by clear coat, roughness, metallic fraction, water and height.
function basalt(rng,wet,age) {
  const broad = lattice(rng,4), twist = lattice(rng,7), reef = lattice(rng,15);
  const bed = lattice(rng,5,38), strata = lattice(rng,11,92);
  const ridges = lattice(rng,32), chips = lattice(rng,82), grain = lattice(rng,175);
  const fracture = faults(rng,4);
  return (u,v,p) => {
    const a = broad(u,v), b = twist(u,v), c = reef(u,v);
    const r = ridges(u,v), g = grain(u,v), chip = chips(u,v);
    const bend = v+.042*a+.018*b+.006*c+.0018*r;
    const ribbon = bed(u,bend), fleck = strata(u,bend);
    const block = fracture(u+.046*b+.014*c+.005*chip,bend);
    const split = (1-smooth(.004,.076,block.edge))*(.49+.51*smooth(-.57,-.04,c+.16*r));
    const seam = 1-smooth(.02,.21,block.edge);
    const quartz = (1-smooth(.002,.085,Math.abs(ribbon+.12*fleck+.10*chip)))
                   *smooth(.08,.62,b+.23*c+.10*g)*(1-split);
    // Crevices hold water. Lichen favors weathered margins around the crevices.
    const pool = wet*(.32+.68*smooth(-.27,.35,-.46*a-.32*c-.19*r+.73*seam+.13*chip));
    const moss = age*smooth(.06,.56,.41*a-.22*b+.32*c+.26*r+.20*chip+.2*g+.49*seam)
                 *(1-.63*split);
    const key = (1-.27*pool)*(1-.64*split);
    const tone = 94+12*block.face+18*a+10*c+12*ribbon+7*fleck+11*r+11*chip+16*g;
    p[0] = key*mix(tone-8+73*quartz,89+29*g+14*chip,moss);
    p[1] = key*mix(tone-2+68*quartz,109+39*g+21*chip,moss);
    p[2] = key*mix(tone+8+55*quartz,45+18*g+15*chip,moss);
    p[3] = pool*(1-.82*moss);
    p[4] = mix(.76+.08*g-.42*pool,.91-.22*pool,moss);
    p[5] = 0;
    p[6] = pool;
    p[7] = .010*a+.005*c+.007*block.tilt*(1-seam)+.0022*ribbon+.00049*fleck+.00116*r+
           .00092*chip+.00045*g-.0034*split+.0013*quartz+.0026*moss;
  };
}

function concrete(rng,wet,age) {
  const patch = lattice(rng,4), bleed = lattice(rng,16,4), grit = lattice(rng,48);
  const aggregate = lattice(rng,93), dust = lattice(rng,190), swirl = lattice(rng,11);
  const pores = beads(rng,44,1.08), spall = beads(rng,24,1.05), fracture = faults(rng,3);
  return (u,v,p) => {
    const a = patch(u,v), b = bleed(u,v), c = swirl(u,v);
    const r = grit(u,v), g = dust(u,v), chip = aggregate(u,v);
    const d = fracture(u+.058*b+.015*c+.011*r,v+.046*a+.017*c+.008*chip).edge;
    const fissure = (1-smooth(.004,.035,d))*smooth(-.10,.29,c+.28*r)*age;
    const pit = Math.max(pores(u,v,.22+.28*age+.16*c+.12*b),spall(u,v,.18*age));
    const salt = smooth(.60,.96,chip+.14*g);
    const stain = age*smooth(.15,.87,a*.57+b*.64+.20*r+.1*g);
    const pool = wet*(.17+.83*smooth(-.14,.36,.43*c+.21*r-.60*a+.17*chip+
                                      .34*fissure+.28*pit+.90*(wet-.62)));
    const tone = (161+12*a+9*b+10*r+13*chip+16*g+24*salt-42*pit-69*fissure)
                 *(1-.32*pool);
    p[0] = tone+4-12*stain;
    p[1] = tone-1-25*stain;
    p[2] = tone-9-39*stain;
    p[3] = pool*.91;
    p[4] = .84+.07*g-.17*salt+.09*pit-.62*pool;
    p[5] = 0;
    p[6] = pool;
    p[7] = .001*a+.00072*c+.00039*r+.00037*chip+.00018*g+
           .00024*salt-.0012*pit-.0011*fissure;
  };
}

function paint(rng,wet,age) {
  const oxide = lattice(rng,5), run = lattice(rng,18,4), tint = lattice(rng,19);
  const scuff = lattice(rng,5,146), flake = lattice(rng,170);
  const drops = beads(rng,24,1.25), spray = beads(rng,53,1.10), runnels = beads(rng,15,1.54);
  return (u,v,p) => {
    const a = oxide(u,v), b = run(u,v), c = tint(u,v), g = flake(u,v);
    const scratch = age*smooth(.62,.90,scuff(u,v+.006*c)+.16*g);
    const stain = age*smooth(.22,.72,.43*a+.55*b+.13*c+.13*g);
    const wear = age*smooth(.58,.92,.27*b+.39*c+.43*g);
    const density = wet*(.74+.29*a+.22*b+.08*c);
    const water = Math.max(drops(u,v,density), .73*spray(u,v,wet*density),
                           runnels(u,v,.38*wet*wet));
    const film = wet*(.13+.17*smooth(-.5,.45,b+c));
    const shade = 246+7*g+2*c-25*scratch-38*stain-44*wear;
    p[0] = shade;
    p[1] = shade-12*stain;
    p[2] = shade-24*stain;
    p[3] = mix(.87-.28*scratch-.58*wear,1,water);
    p[4] = .34+.054*g+.22*scratch+.20*stain-.09*film-.18*water;
    p[5] = .24+.06*g+.58*wear;
    p[6] = mix(film,1,water);
    p[7] = .000075*g+.00012*c-.00031*scratch-.00067*wear+.00225*water;
  };
}

const samplers = {basalt,concrete,paint};
const salt = {basalt:0x7f4a7c15, concrete:0xa5296145, paint:0x94d049bb};

export function bakeMaps(role, size, seed, wetness, weather) {
  const sample = samplers[role](stream(seed^salt[role]),wetness,weather);
  const count = size*size, height = new Float32Array(count);
  const color = new Uint8Array(count*4), mask = new Uint8Array(count*4);
  const normal = new Uint8Array(count*4), p = new Float64Array(8);
  for (let y=0; y<size; y++) for (let x=0; x<size; x++) {
    const i = x + y*size, k = 4*i;
    sample((x+.5)/size,(y+.5)/size,p);
    color[k] = byte(p[0]/255);
    color[k+1] = byte(p[1]/255);
    color[k+2] = byte(p[2]/255);
    color[k+3] = 255;
    mask[k] = byte(p[3]);
    mask[k+1] = byte(p[4]);
    mask[k+2] = byte(p[5]);
    mask[k+3] = byte(p[6]);
    height[i] = p[7];
  }
  // Wrapped central differences. A steeper surface normal deflects the highlight.
  for (let y=0; y<size; y++) for (let x=0; x<size; x++) {
    const k = (x+y*size)*4;
    const dx = (height[wrap(x-1,size)+size*y]-height[wrap(x+1,size)+size*y])*size*.5;
    const dy = (height[x+size*wrap(y-1,size)]-height[x+size*wrap(y+1,size)])*size*.5;
    const inv = .5/Math.sqrt(dx*dx+dy*dy+1);
    normal[k] = byte(.5+inv*dx);
    normal[k+1] = byte(.5+inv*dy);
    normal[k+2] = byte(.5+inv);
    normal[k+3] = 255;
  }
  return {color,mask,normal};
}
