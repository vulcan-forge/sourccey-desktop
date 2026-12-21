import {expect, test} from "bun:test";
import {alcoveReturns} from "../../src/workspace/components/manual-instruments";

// Near returns from a stationary scan with the left shoulder at -35.13.
const raw = [
  [96.575,0.03,12],
  [97.292,0.029,14],
  [98.009,0.029,16],
  [98.726,0.029,17],
  [99.444,0.029,20],
  [100.161,0.028,22],
  [100.878,0.028,23],
  [101.595,0.028,25],
  [102.313,0.028,27],
  [103.03,0.028,28],
  [103.71,0.028,30],
  [104.379,0.028,30],
  [105.048,0.028,30],
  [105.717,0.028,30],
  [106.386,0.028,30],
  [107.055,0.029,29],
  [107.725,0.029,28],
  [108.394,0.029,27],
  [109.063,0.03,27],
  [109.732,0.03,26],
  [110.401,0.03,25],
  [111.07,0.03,23],
  [111.79,0.03,22],
  [112.504,0.03,21],
  [113.217,0.029,19],
  [113.931,0.029,17],
  [114.645,0.029,16],
  [115.358,0.029,14],
  [116.072,0.029,13],
  [116.785,0.029,11],
  [199.403,0.209,60],
  [200.119,0.209,86],
  [200.835,0.202,63],
  [201.552,0.196,45],
  [202.268,0.195,48],
  [202.985,0.193,58],
  [203.701,0.192,68],
  [204.417,0.192,65],
  [205.134,0.192,68],
  [205.85,0.194,63],
  [206.6,0.196,71],
  [207.308,0.197,91],
  [208.016,0.192,78],
  [208.725,0.178,33],
  [338.109,0.225,35],
  [338.826,0.224,91],
  [339.544,0.223,106],
  [340.261,0.221,96],
  [340.978,0.218,78],
  [341.695,0.215,76],
  [342.413,0.214,70],
  [343.13,0.214,62],
  [343.88,0.215,53],
  [344.589,0.217,44],
  [345.298,0.22,45],
  [346.007,0.224,48],
  [346.716,0.228,58],
  [347.425,0.237,47],
] as const;
const rays = raw.map(([angle,d,intensity])=>({angle,d,intensity}));

test("a weak edge ray only matches with the adjacent shoulder profile",()=>{
  expect(alcoveReturns(rays,-35.13).size).toBe(rays.length);
  const edge=rays.find(p=>p.angle===208.725)!;
  expect(alcoveReturns([edge],-35.13).has(edge)).toBe(false);
  expect(alcoveReturns(rays,60).has(edge)).toBe(false);
  const strong={...edge,intensity:80};
  expect(alcoveReturns([...rays,strong],-35.13).has(strong)).toBe(false);
});

test("a real return nearer the shoulder or straight ahead stays in view",()=>{
  for (const angle of [180,192,204,208.7,254,270,285,344]) {
    for(const d of [.08,.15,.18,.32,.49]){
      const point={angle,d,intensity:70};
      expect(alcoveReturns([...rays,point],-35.13).has(point)).toBe(false);
    }
  }
});

test("only weak, adjacent right-edge returns are part of the alcove",()=>{
  const base=rays.filter(p=>p.angle<346.7);
  const preceding={angle:346.6,d:.23,intensity:60};
  for(const [angle,d,intensity] of [[347.3,.246,35],[347.2,.257,30],[347.5,.262,26]] as const){
    const edge={angle,d,intensity};
    const strong={...edge,intensity:55};
    const object={...edge,d:.27};
    const filtered=alcoveReturns([...base,preceding,edge,strong,object],-35.13);
    expect(filtered.has(edge)).toBe(true);
    expect(filtered.has(strong)).toBe(false);
    expect(filtered.has(object)).toBe(false);
    expect(alcoveReturns([preceding,edge],-35.13).has(edge)).toBe(false);
  }
});
