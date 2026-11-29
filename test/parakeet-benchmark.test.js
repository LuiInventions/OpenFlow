"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {createRequire}=require("node:module");
function fixture({blocked=false,drift=false,speedFactor=1,onMeasure}={}) {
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
        transcribe:async()=>({text:"foreground dictation"}),
        warmup:async samples=>{host.lengths.push(samples.length);if(blocked)return new Promise((_,reject)=>{rejectPending=reject;});return {};},
        setBenchmarkPaused:async paused=>{host.paused=paused;},
        measure:async(samples,rate,iterations)=>{const factor=drift?1+Math.floor(host.measured.length/(config.modelConfig.provider==='cpu'?9:15))*.3:1;host.measured.push(samples.length);host.iterations.push(iterations);await onMeasure?.(host);return {elapsedMs:({160000:1000,480000:2000,960000:10000})[samples.length]/factor/speedFactor};},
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
  const host=hosts[1];
  assert.deepEqual(host.lengths,[160000,480000,960000]);
  assert.equal(host.measured.length,33,"three GPU pilot calls are untimed warm-up");
  for(const length of [160000,480000,960000])assert.equal(host.measured.slice(3).filter(n=>n===length).length,10);
  assert.notDeepEqual(host.measured.slice(3,6),host.measured.slice(6,9));
  assert.equal(result.speedX,10);
  assert.equal(result.stable,true);
  assert.equal(result.samples[0].count,10);
  assert.equal(result.blocks[0].samples[0].roundTripMs,10000,"parent IPC time is recorded separately from worker time");
  assert.equal(host.config.modelConfig.provider,"cuda");
  assert.equal(host.options.benchmarkOnly,true,"dedicated measurement has background priority and native pause control");
  assert.equal(host.stopped,true);assert.equal(hosts[0].stopped,false,"foreground remains loaded");
  assert.equal(model.getStatus("profile").device,"cpu");
  assert.equal(model.getStatus("profile").benchmarking,false);
});
test("inconsistent blocks get one additional block and remain explicitly provisional",async()=>{
  const {model,hosts}=fixture({drift:true});
  const result=await model.measureSpeed("cpu","profile");
  assert.equal(result.stable,false);assert.equal(result.blocks.length,3);
  assert.equal(hosts[1].measured.length,27);assert.equal(hosts[1].stopped,true);assert.equal(hosts[0].stopped,false);
});

test("CPU work is roughly halved while retaining all lengths and two consistent blocks",async()=>{
  const {model,hosts}=fixture();
  const result=await model.measureSpeed("cpu","profile"),host=hosts[1];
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
  hosts[1].measured.slice(3).forEach((length,i)=>assert.equal(hosts[1].iterations[i+3],byLength[length]));
});

test("worker times native recognition and returns no benchmark transcript",async()=>{
  const handlers={},sent=[];let time=10,decoded=0;
  const recognizer={createStream:()=>({acceptWaveform:()=>{}}),decodeAsync:async()=>{decoded++;return {text:"private benchmark text",lang:"en"};}};
  const filename=path.resolve(__dirname,"../src/parakeet-worker.js");
  vm.runInNewContext(fs.readFileSync(filename,"utf8"),{Buffer,Float32Array,setImmediate,process:{on:(event,fn)=>handlers[event]=fn,send:message=>sent.push(message)},require:name=>name==="node:perf_hooks"?{performance:{now:()=>{const value=time;time+=15;return value;}}}:{OfflineRecognizer:{createAsync:async()=>recognizer}}});
  await handlers.message({id:1,type:"load",config:{}});
  const audio={type:"transcribe",samples:Buffer.from(new Float32Array(160).buffer).toString("base64"),sampleRate:16000};
  await handlers.message({...audio,id:2,benchmark:true});
  assert.equal(sent[1].result.elapsedMs,15);assert.equal(sent[1].result.text,undefined);
  await handlers.message({...audio,id:3});
  assert.equal(sent[2].result.text,"private benchmark text");assert.equal(sent[2].result.elapsedMs,undefined);assert.equal(decoded,3);
  await handlers.message({...audio,id:4,benchmark:true,iterations:5});
  assert.equal(sent[3].result.elapsedMs,15);assert.equal(sent[3].result.totalElapsedMs,75);assert.equal(decoded,8);
});

test("shared GPU worker yields short inference slices for dictation and excludes overlap",async()=>{
 const handlers={},sent=[],lengths=[];let finishNative,block=false,decodes=0;
 const recognizer={createStream:()=>({acceptWaveform:audio=>lengths.push(audio.samples.length)}),decodeAsync:async()=>{decodes++;if(block){block=false;await new Promise(resolve=>finishNative=resolve);}return {text:"dictation result",lang:"en"};}};
 const filename=path.resolve(__dirname,"../src/parakeet-worker.js");
 vm.runInNewContext(fs.readFileSync(filename,"utf8"),{Buffer,Float32Array,setImmediate,process:{on:(event,fn)=>handlers[event]=fn,send:message=>sent.push(message)},require:name=>name==="node:perf_hooks"?{performance:{now:()=>performance.now()}}:{OfflineRecognizer:{createAsync:async()=>recognizer}}});
 await handlers.message({id:1,type:"load",config:{modelConfig:{provider:"cuda"}}});
 const audio={type:"transcribe",samples:Buffer.from(new Float32Array(160).buffer).toString("base64"),sampleRate:16000};
 const long={...audio,samples:Buffer.from(new Float32Array(960000).buffer).toString("base64")};
 block=true;const measurement=handlers.message({...long,id:2,benchmark:true,iterations:32});
 for(let n=0;n<20&&!finishNative;n++)await Promise.resolve();
 await handlers.message({type:"benchmark.activity",paused:true});
 const dictation=handlers.message({...audio,id:3});finishNative();
 await Promise.all([measurement,dictation]);
 assert.equal(sent.find(message=>message.id===2).result.interrupted,true);
 assert.equal(sent.find(message=>message.id===3).result.text,"dictation result");
 assert.equal(decodes,3,"only the load probe, active five-second GPU slice, and dictation run");
 assert.equal(lengths[1],80000);
 await handlers.message({type:"benchmark.activity",paused:false});
 await handlers.message({...long,id:4,benchmark:true});
 assert.ok(sent.find(message=>message.id===4).result.elapsedMs>=0);
 assert.equal(lengths.slice(3).length,12);assert.equal(lengths.slice(3).reduce((sum,n)=>sum+n,0),960000);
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
  for(let n=0;n<100&&!hosts[1]?.lengths.length;n++)await Promise.resolve();
  await model.cancelBenchmark();await rejected;
  assert.equal(hosts[1].stopped,true);assert.equal(hosts[0].stopped,false);assert.equal(model.getStatus("profile").benchmarking,false);
});

test("dictation retains the warm CPU host and the benchmark's completed samples",async()=>{
 let release,blocked=false;
 const {model,hosts}=fixture({onMeasure:async host=>{if(!blocked&&host.measured.length===2){blocked=true;await new Promise(resolve=>release=resolve);}}});
 const run=model.measureSpeed("cpu","profile");
 for(let n=0;n<200&&!release;n++)await Promise.resolve();
 assert.ok(release);assert.equal(model.getStatus("profile").benchmarkSamples,1);
 await model.setForegroundBusy(true);
 assert.equal(hosts[1].paused,true);assert.equal(hosts[0].stopped,false);
 const wav=require("../src/audio").encodeWav(new Float32Array(16000),16000);
 assert.equal((await model.transcribeWav(wav,"profile")).text,"foreground dictation");
 release();for(let n=0;n<20;n++)await Promise.resolve();
 assert.equal(model.getStatus("profile").benchmarkSamples,1);assert.equal(hosts.length,2);
 await model.setForegroundBusy(false);const result=await run;
 assert.equal(result.stable,true);assert.equal(hosts[1].measured.length,19,"only the overlapped sample is retried");
 assert.equal(hosts[0].stopped,false);
});

test("GPU measurement reuses the resident foreground GPU model",async()=>{
 const {model,hosts}=fixture();model.configureDevice("gpu");
 await model.measureSpeed("gpu","profile");
 assert.equal(hosts.length,1);assert.equal(hosts[0].config.modelConfig.provider,"cuda");
 assert.equal(hosts[0].stopped,false);assert.equal(model.getStatus("profile").state,"ready");
});
