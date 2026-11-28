"use strict";
// OpenFlow's release installers: electron-builder + the existing NSIS targets.
const fs = require("node:fs"), path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { downloadFile } = require("../src/model-download");
const root = path.resolve(__dirname,"..");
function run(file,args,env) {
  const result=spawnSync(file,args,{cwd:root,env,stdio:"inherit",windowsHide:true});
  if(result.error)throw result.error;
  if(result.status!==0)throw new Error(`${path.basename(file)} failed (${result.status})`);
}
(async()=>{
  const cache=path.join(root,".cache","nsis-official"); fs.mkdirSync(cache,{recursive:true});
  const env={...process.env,TEMP:path.join(cache,"temp"),TMP:path.join(cache,"temp"),ELECTRON_BUILDER_CACHE:path.join(root,".cache","electron-builder")};
  fs.mkdirSync(env.TEMP,{recursive:true});
  const compiler=path.join(cache,"nsis-bundle");
  if(!fs.existsSync(path.join(compiler,"windows","makensis.exe"))) {
    const destination=path.join(cache,"bundle.tar.gz");
    await downloadFile({url:"https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis%402.0.4/nsis-bundle-3.13.tar.gz",destination,expectedBytes:6245626,expectedSha256:"c18e9ad9684cf4c5bbd7b768cbf1b056d40771d7bd9ae1b513346452decf89d2"});
    run(path.join(process.env.SystemRoot,"System32","tar.exe"),["-xf",destination,"-C",cache],env);
  }
  env.ELECTRON_BUILDER_NSIS_DIR=compiler;
  env.ELECTRON_BUILDER_NSIS_RESOURCES_DIR=compiler;
  const web=process.argv.includes("--web");
  const output=web?"release":"release-local";
  const prepackaged=process.argv.find(arg=>arg.startsWith("--prepackaged="))?.slice("--prepackaged=".length)
    || (process.argv.includes("--prepackaged")?`${output}/win-unpacked`:null);
  // sherpa ships the matching prebuilt N-API addon; no native compilation is needed.
  const args=[require.resolve("electron-builder/out/cli/cli.js"),...(web?[]:["--config","build/local.cjs"]),"--win",web?"nsis-web":"nsis","--publish","never","--config.npmRebuild=false"];
  if(prepackaged)args.push(`--prepackaged=${prepackaged}`);
  else args.push("--config.electronDist=node_modules/electron/dist");
  run(process.execPath,["--require",path.join(__dirname,"nsis-uninstaller-reader.cjs"),...args],env);
  run(process.execPath,["scripts/verify-package.cjs",prepackaged||`${output}/win-unpacked`],env);
  const setup=path.join(root,output,...(web?["nsis-web"]:[]),`OpenFlow-Setup-${require("../package.json").version}${web?"":"-local"}.exe`);
  const sha256=createHash("sha256").update(fs.readFileSync(setup)).digest("hex");
  fs.writeFileSync(setup+".sha256",`${sha256}  ${path.basename(setup)}\n`);
  console.log(JSON.stringify({setup,sha256,bytes:fs.statSync(setup).size,installer:"NSIS",configuration:web?"package.json":"build/local.cjs"}));
})().catch(error=>{console.error(error);process.exitCode=1;});
