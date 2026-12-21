// @ts-nocheck
import { expect, test } from "bun:test";
import { nativeLinks, mergeDiscovery } from "../../../src/workspace/lib/native-link";
const robot={id:"paired",bridgeId:"desktop-lan",ipAddress:"192.168.1.141"};
test("discovery loss keeps only explicitly connected native links",()=>{
  const list=[robot,{...robot,id:"other"},{id:"cloud",bridgeId:"relay"}];
  expect(nativeLinks(true,list,["paired","cloud"])).toEqual([robot]);
  expect(nativeLinks(false,list,["paired"])).toEqual([]);
  expect(nativeLinks(true,list,[])).toEqual([]);
});
test("empty and changed scans do not drop or retarget a connected robot",()=>{
  expect(mergeDiscovery([], [robot])).toEqual([robot]);
  const changed={...robot,ipAddress:"192.168.1.142"};
  expect(mergeDiscovery([changed],[robot])).toEqual([robot]);
  expect(mergeDiscovery([changed],[])).toEqual([changed]);
});
