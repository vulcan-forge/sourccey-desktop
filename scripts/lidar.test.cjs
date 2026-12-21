const {test} = require("node:test");
const assert = require("node:assert/strict");
const ts = require("typescript");
const {readFileSync} = require("node:fs");
const {resolve} = require("node:path");
const file = resolve(__dirname, "../src/workspace/components/manual-instruments.tsx");
const js = ts.transpileModule(readFileSync(file, "utf8"), {compilerOptions:{
  target:ts.ScriptTarget.ES2020, module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX
}}).outputText;
const out = {};
new Function("require","exports",js)(require,out);
const ray = (angle,mm,intensity=30)=>({angle,d:mm/1000,intensity});
const rear = Array.from({length:30},(_,i)=>ray(96+i*.71,29));
const left = [234,233,231,230,229,227,226,224,222,221,224,227,231,233,227]
  .map((mm,i)=>ray(191.69+i*.705,mm,i===3?135:50));
const right = [244,243,242,241,239,235,233,232,232,233,235,237,250]
  .map((mm,i)=>ray(342.88+i*.724,mm,i===2?150:53));
test("neutral arms need matching telemetry, depth shape and alcove",()=>{
  const scan=[...rear,...left,...right];
  const input=JSON.stringify(scan);
  assert.equal(out.alcoveReturns(scan,-.9,.75).size,scan.length);
  assert.equal(JSON.stringify(scan),input);
  assert.equal(out.alcoveReturns([...left,...right],0,0).size,0);
  assert.ok(!out.alcoveReturns(scan,0,75).has(right.at(-1)));
  const wall=right.map(p=>ray(p.angle,239,145));
  assert.equal(out.alcoveReturns([...rear,...wall],0,0).size,rear.length);
});
test("closer obstacles, front returns and outside surfaces stay visible",()=>{
  for(const angle of [195,270,348,352]){
    for(const mm of [120,180,310,450]){
      const obstacle=ray(angle,mm,145);
      assert.ok(!out.alcoveReturns([...rear,...left,...right,obstacle],0,0).has(obstacle));
    }
  }
  const adjacent=ray(353.2,244,145);
  assert.ok(!out.alcoveReturns([...rear,...left,...right,adjacent],0,0).has(adjacent));
});
test("one mixed edge beam does not unmask a matched arm",()=>{
  const end=ray(351.9,221,56);
  const arm=[...right.slice(0,-2),ray(351.18,238,54),end];
  const scan=[...rear,...arm];
  assert.equal(out.alcoveReturns(scan,0,0).size,scan.length);
  const shifted=[...right.slice(0,-1),ray(351.455,253,55)];
  assert.equal(out.alcoveReturns([...rear,...shifted],0,0).size,rear.length+shifted.length);
  const obstacle=ray(351.9,221,130);
  assert.ok(!out.alcoveReturns([...rear,...arm.slice(0,-1),obstacle],0,0).has(obstacle));
});

test("measured neutral arm curves can shift together without hiding a nearby return",()=>{
  const l=[229,229,228,227,226,224,222,220,219,219,220,222,224]
    .map((d,i)=>ray(191.16+i*.70,d,i===11?197:75));
  const r=[247,246,243,240,238,237,237,237,237,237,239,241,248]
    .map((d,i)=>ray(343.104+i*.716,d,i===2?150:50));
  for(const shift of [-.8,0,.5]){
    const scene=[...rear,...[...l,...r].map(p=>({...p,angle:p.angle+shift}))];
    assert.equal(out.alcoveReturns(scene,-.8,.85).size,scene.length);
    const obstacle=ray(347,209,158);
    assert.ok(!out.alcoveReturns([...scene,obstacle],-.8,.85).has(obstacle));
  }
});

test("one small gap in a dense rear reference still anchors the neutral curves",()=>{
  const scene=[...rear.slice(0,23),...rear.slice(26),...left,...right];
  assert.equal(out.alcoveReturns(scene,0,0).size,scene.length);
  assert.equal(out.alcoveReturns([...rear.slice(0,21),...rear.slice(26),...left,...right],0,0).size,0);
});

test("flat right-arm profiles require the measured intensity gradient",()=>{
  const flat=[247,238,238,239,240,240,239,239,239,239,239,240]
    .map((mm,i)=>ray(342.75+i*.76,mm,[48,119,149,91,79,71,65,58,58,55,56,60][i]));
  const scene=[...rear,...flat];
  assert.equal(out.alcoveReturns(scene,0,0).size,scene.length);
  const wall=flat.map(p=>({...p,intensity:135}));
  assert.equal(out.alcoveReturns([...rear,...wall],0,0).size,rear.length);
  const close=ray(351.81,198,130);
  assert.ok(!out.alcoveReturns([...scene,close],0,0).has(close));
  const far=ray(351.81,279,25);
  assert.ok(out.alcoveReturns([...scene,far],0,0).has(far));
  const solid=ray(351.81,279,140);
  assert.ok(!out.alcoveReturns([...scene,solid],0,0).has(solid));
  const weak=ray(351.81,198,29);
  assert.ok(out.alcoveReturns([...scene,weak],0,0).has(weak));
});
