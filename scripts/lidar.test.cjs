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
