"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {createRequire}=require("node:module");
function fixture({blocked=false,drift=false,speedFactor=1}={}) {
  const filename=path.resolve(__dirname,"../src/parakeet.js"),realRequire=createRequire(filename),hosts=[];
  const files=JSON.parse(fs.readFileSync(filename,"utf8").match(/const REQUIRED_FILES = (\[[\s\S]*?\n\]);/)[1]);
  let clock=0;
  const module={exports:{}};
  const localRequire=name=>{
    if(name==="node:fs")return {...fs,existsSync:()=>true,statSync:file=>({size:files.find(f=>file.endsWith(f.name))?.expectedBytes||1,mtimeMs:1})};
    if(name==="node:perf_hooks")return {performance:{now:()=>++clock*10000}};
    if(name==="./benchmark-telemetry")return {cpuTimes:()=>({total:1,idle:1}),cpuUsage:()=>12,gpuTelemetry:async()=>null};
    if(name==="./parakeet-host")return {createHost(config,nativePath,deviceId,options){
      let rejectPending;
      const host={config,nativePath,deviceId,options,lengths:[],measured:[],iterations:[],stopped:false,ready:async()=>{},isRunning:()=>!host.stopped,
        transcribe:async samples=>{host.lengths.push(samples.length);if(blocked)return new Promise((_,reject)=>{rejectPending=reject;});return {text:"discard this benchmark transcript"};},
        measure:async(samples,rate,iterations)=>{const factor=drift?1+Math.floor(host.measured.length/(config.modelConfig.provider==='cpu'?9:15))*.3:1;host.measured.push(samples.length);host.iterations.push(iterations);return {elapsedMs:({160000:1000,480000:2000,960000:10000})[samples.length]/factor/speedFactor};},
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
  assert.deepEqual(hosts[0].lengths,[160000,480000,960000]);
  assert.equal(hosts[0].measured.length,33,"three GPU pilot calls are untimed warm-up");
  for(const length of [160000,480000,960000])assert.equal(hosts[0].measured.slice(3).filter(n=>n===length).length,10);
  assert.notDeepEqual(hosts[0].measured.slice(3,6),hosts[0].measured.slice(6,9));
  assert.equal(result.speedX,10);
  assert.equal(result.stable,true);
  assert.equal(result.samples[0].count,10);
  assert.equal(result.blocks[0].samples[0].roundTripMs,10000,"parent IPC time is recorded separately from worker time");
  assert.equal(hosts[0].config.modelConfig.provider,"cuda");
  assert.equal(hosts[0].options,undefined,"same priority as ordinary dictation");
  assert.equal(hosts[0].stopped,true);
  assert.equal(model.getStatus("profile").device,"cpu");
  assert.equal(model.getStatus("profile").benchmarking,false);
});
test("inconsistent blocks get one additional block and remain explicitly provisional",async()=>{
  const {model,hosts}=fixture({drift:true});
  const result=await model.measureSpeed("cpu","profile");
  assert.equal(result.stable,false);assert.equal(result.blocks.length,3);
  assert.equal(hosts[0].measured.length,27);assert.equal(hosts[0].stopped,true);
});

test("CPU work is roughly halved while retaining all lengths and two consistent blocks",async()=>{
  const {model,hosts}=fixture();
  const result=await model.measureSpeed("cpu","profile"),host=hosts[0];
  assert.deepEqual(host.lengths,[160000],"one short CPU warm-up outside the timed samples");
  assert.equal(host.measured.length,18);assert.equal(result.blocks.length,2);assert.equal(result.stable,true);
  for(const sample of result.samples)assert.equal(sample.count,6);
  const work=[...host.lengths,...host.measured].reduce((sum,length)=>sum+length/16000,0);
  assert.ok(work/1100>=.45&&work/1100<=.6,`CPU audio work ratio ${work/1100}`);
  assert.equal(result.speedX,10);assert.equal(host.stopped,true);
});
test("fast GPU samples use an adaptive native timing window without adding IPC to speed",async()=>{
  const {model,hosts}=fixture({speedFactor:10});
  const result=await model.measureSpeed("gpu","profile");
  assert.equal(result.speedX,100);assert.equal(result.stable,true);
  const byLength={160000:20,480000:10,960000:2};
  hosts[0].measured.slice(3).forEach((length,i)=>assert.equal(hosts[0].iterations[i+3],byLength[length]));
});

test("worker times native recognition and returns no benchmark transcript",async()=>{
  const handlers={},sent=[];let time=10,decoded=0;
  const recognizer={createStream:()=>({acceptWaveform:()=>{}}),decodeAsync:async()=>{decoded++;return {text:"private benchmark text",lang:"en"};}};
  const filename=path.resolve(__dirname,"../src/parakeet-worker.js");
  vm.runInNewContext(fs.readFileSync(filename,"utf8"),{Buffer,Float32Array,process:{on:(event,fn)=>handlers[event]=fn,send:message=>sent.push(message)},require:name=>name==="node:perf_hooks"?{performance:{now:()=>{const value=time;time+=15;return value;}}}:{OfflineRecognizer:{createAsync:async()=>recognizer}}});
  await handlers.message({id:1,type:"load",config:{}});
  const audio={type:"transcribe",samples:Buffer.from(new Float32Array(160).buffer).toString("base64"),sampleRate:16000};
  await handlers.message({...audio,id:2,benchmark:true});
  assert.equal(sent[1].result.elapsedMs,15);assert.equal(sent[1].result.text,undefined);
  await handlers.message({...audio,id:3});
  assert.equal(sent[2].result.text,"private benchmark text");assert.equal(sent[2].result.elapsedMs,undefined);assert.equal(decoded,3);
  await handlers.message({...audio,id:4,benchmark:true,iterations:5});
  assert.equal(sent[3].result.elapsedMs,3);assert.equal(sent[3].result.totalElapsedMs,15);assert.equal(decoded,8);
});

test("optional NVIDIA telemetry is cancelled without probing another executable",async()=>{
  const filename=path.resolve(__dirname,"../src/benchmark-telemetry.js"),actual=createRequire(filename),module={exports:{}};
  let calls=0;
  vm.runInNewContext(fs.readFileSync(filename,"utf8"),{module,process:{platform:"win32",env:{SystemRoot:"C:\\Windows",ProgramW6432:"C:\\Program Files"}},require:name=>name==="node:child_process"?{execFile:(_file,_args,options,callback)=>{calls++;options.signal.addEventListener("abort",()=>callback(new Error("aborted")),{once:true});}}:actual(name)});
  const controller=new AbortController();
  const pending=module.exports.gpuTelemetry({index:0},controller.signal);controller.abort();
  assert.equal(await pending,null);assert.equal(calls,1);
});
test("cancelling a running native benchmark stops its worker and leaves no measured state",async()=>{
  const {model,hosts}=fixture({blocked:true});
  const run=model.measureSpeed("cpu","profile");
  const rejected=assert.rejects(run,/worker stopped|aborted/);
  for(let n=0;n<10&&!hosts[0]?.lengths.length;n++)await Promise.resolve();
  await model.cancelBenchmark();await rejected;
  assert.equal(hosts[0].stopped,true);assert.equal(model.getStatus("profile").benchmarking,false);
});
