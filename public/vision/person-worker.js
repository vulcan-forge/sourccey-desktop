// One frame at a time, on-device. This worker has no control channel.
self.exports={};
importScripts("./engine.js");
const {ObjectDetector}=self.exports;
const detector=ObjectDetector.createFromOptions({
  wasmLoaderPath:new URL("./vision_wasm_internal.js",self.location.href).href,
  wasmBinaryPath:new URL("./vision_wasm_internal.wasm",self.location.href).href
},{
  baseOptions:{modelAssetPath:new URL("./person.tflite",self.location.href).href,delegate:"CPU"},
  runningMode:"IMAGE",categoryAllowlist:["person"],scoreThreshold:.50,maxResults:6
});
detector.then(()=>postMessage({ready:true}),()=>postMessage({failed:true}));
self.onmessage=async({data:frame})=>{
  try{
    const model=await detector;
    const {width,height}=frame;
    const people=model.detect(frame).detections.flatMap(({categories,boundingBox:b})=>
      b && categories[0]?.categoryName==="person" ? [{
        x:b.originX/width,y:b.originY/height,w:b.width/width,h:b.height/height,score:categories[0].score
      }]:[]);
    postMessage({people});
  }catch{postMessage({failed:true});}
  finally{frame.close();}
};
