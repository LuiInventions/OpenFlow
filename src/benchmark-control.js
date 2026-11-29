"use strict";
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{spawn}=require("node:child_process");

// The controller owns one handle to our benchmark child, never an arbitrary PID
// supplied by renderer input. Closing its stdin resumes a suspended child even
// when the application exits unexpectedly.
function createBenchmarkControl(pid) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"openflow-benchmark-control-"));
  const script=path.join(directory,"control.ps1");
  fs.writeFileSync(script,fs.readFileSync(path.join(__dirname,"../electron/benchmark-control.ps1")));
  const child=spawn(path.join(process.env.SystemRoot||"C:\\Windows","System32/WindowsPowerShell/v1.0/powershell.exe"),["-NoLogo","-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",script,"-TargetProcessId",String(pid)],{windowsHide:true,stdio:["pipe","pipe","pipe"]});
  try{os.setPriority(child.pid,os.constants.priority.PRIORITY_LOW);}catch{}
  let buffer="",nextId=0,closed=false,serial=Promise.resolve(),readyResolve,readyReject;
  const pending=new Map();
  const ready=new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
  const deadline=setTimeout(()=>readyReject(new Error("Benchmark controller did not start")),15000);
  const fail=error=>{clearTimeout(deadline);readyReject(error);for(const item of pending.values()){clearTimeout(item.timer);item.reject(error);}pending.clear();};
  child.on("error",fail);
  child.stdin.on("error",error=>{if(!closed)fail(error);});
  child.on("exit",()=>{
    if(!closed)fail(new Error("Benchmark controller stopped"));
    try{fs.unlinkSync(script);fs.rmdirSync(directory);}catch{}
  });
  child.stderr.on("data",()=>{});
  child.stdout.on("data",data=>{
    buffer+=data.toString();
    let end;
    while((end=buffer.indexOf("\n"))>=0){
      const line=buffer.slice(0,end).trim();buffer=buffer.slice(end+1);
      let response;try{response=JSON.parse(line);}catch{continue;}
      if(response.ready){
        // Compilation is background work; the ready controller must promptly
        // acknowledge foreground pauses even when the CPU is saturated.
        try{os.setPriority(child.pid,os.constants.priority.PRIORITY_NORMAL);}catch{}
        clearTimeout(deadline);readyResolve();continue;
      }
      const item=pending.get(response.id);if(!item)continue;
      pending.delete(response.id);clearTimeout(item.timer);
      if(response.error)item.reject(new Error(response.error));else item.resolve();
    }
  });
  function setPaused(paused){
    const operation=serial.then(async()=>{
      await ready;
      if(closed)throw new Error("Benchmark controller is closed");
      return new Promise((resolve,reject)=>{
        const id=++nextId,timer=setTimeout(()=>{pending.delete(id);reject(new Error("Benchmark process control timed out"));},5000);
        pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,paused})+"\n");
      });
    });
    serial=operation.catch(()=>{});return operation;
  }
  async function close(){
    if(closed)return;
    try{await setPaused(false);}catch{}
    closed=true;clearTimeout(deadline);child.stdin.end();
  }
  return {ready,setPaused,close};
}
module.exports={createBenchmarkControl};
