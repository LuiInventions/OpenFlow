"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {createRequire}=require("node:module");
function fixture({blocked=false}={}) {
  const filename=path.resolve(__dirname,"../src/parakeet.js"),realRequire=createRequire(filename),hosts=[];
  const files=JSON.parse(fs.readFileSync(filename,"utf8").match(/const REQUIRED_FILES = (\[[\s\S]*?\n\]);/)[1]);
  let clock=0;
  const module={exports:{}};
  const localRequire=name=>{
    if(name==="node:fs")return {...fs,existsSync:()=>true,statSync:file=>({size:files.find(f=>file.endsWith(f.name))?.expectedBytes||1,mtimeMs:1})};
    if(name==="node:perf_hooks")return {performance:{now:()=>[0,1000,2000,4000,6000,16000][clock++]}};
    if(name==="./parakeet-host")return {createHost(config,nativePath,deviceId,options){
      let rejectPending;
      const host={config,nativePath,deviceId,options,lengths:[],stopped:false,ready:async()=>{},isRunning:()=>!host.stopped,
        transcribe:async samples=>{host.lengths.push(samples.length);if(blocked)return new Promise((_,reject)=>{rejectPending=reject;});return {text:"discard this benchmark transcript"};},
        stop:async()=>{host.stopped=true;rejectPending?.(new Error("worker stopped"));}};
      hosts.push(host);return host;
    }};
    if(name==="./gpu")return {status:()=>({available:true,installed:true,device:{build:"cuda11",uuid:"test-gpu"}}),modelDir:()=>"gpu-model",nativeDir:()=>"gpu-native",MODEL_FILES:[]};
    return realRequire(name);
  };
  vm.runInNewContext(fs.readFileSync(filename,"utf8"),{module,require:localRequire,__dirname:path.dirname(filename),Buffer,AbortController,Float32Array,process:{env:{},arch:"x64"}},{filename});
  return {model:module.exports,hosts};
}
test("benchmarks the exact fixtures after an untimed warm-up and keeps the selected device",async()=>{
  const {model,hosts}=fixture();
  const result=await model.measureSpeed("gpu","profile");
  assert.deepEqual(hosts[0].lengths,[160000,160000,480000,960000]);
  assert.equal(result.speedX,10);
  assert.equal(hosts[0].config.modelConfig.provider,"cuda");
  assert.equal(hosts[0].options.background,true);
  assert.equal(hosts[0].stopped,true);
  assert.equal(model.getStatus("profile").device,"cpu");
  assert.equal(model.getStatus("profile").benchmarking,false);
});
test("cancelling a running native benchmark stops its worker and leaves no measured state",async()=>{
  const {model,hosts}=fixture({blocked:true});
  const run=model.measureSpeed("cpu","profile");
  const rejected=assert.rejects(run,/worker stopped|aborted/);
  for(let n=0;n<10&&!hosts[0]?.lengths.length;n++)await Promise.resolve();
  await model.cancelBenchmark();await rejected;
  assert.equal(hosts[0].stopped,true);assert.equal(model.getStatus("profile").benchmarking,false);
});
