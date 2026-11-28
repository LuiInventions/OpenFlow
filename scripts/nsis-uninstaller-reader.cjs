"use strict";
// electron-builder already uses this reader on hosts that cannot run the
// temporary 32-bit NSIS uninstaller writer. Use that same build-time path here.
const fs = require("node:fs"), path = require("node:path"), Module = require("node:module");
const root = path.resolve(__dirname,"..");
const readerPath = require.resolve("app-builder-lib/out/targets/nsis/nsisUtil");
let source = fs.readFileSync(readerPath,"utf8");
const anchor = 'case ".rsrc": {';
if (!source.includes(anchor)) throw new Error("The electron-builder NSIS reader changed; review the local build adapter.");
// MinGW-built NSIS adds an import-data section to the PE stub. Preserve it.
source = source.replace(anchor, 'case ".idata":\n                case ".ndata":\n                case ".rsrc": {');
const readerModule = new Module(readerPath,module);
readerModule.filename = readerPath;
readerModule.paths = Module._nodeModulePaths(path.dirname(readerPath));
readerModule._compile(source,readerPath);
const { UninstallerReader } = readerModule.exports;
const { WineVmManager } = require("app-builder-lib/out/vm/WineVm");
const original = WineVmManager.prototype.exec;
const version = require("../package.json").version;
const installers = [path.join(root,"release-local",`OpenFlow-Setup-${version}-local.exe`),path.join(root,"release","nsis-web",`OpenFlow-Setup-${version}.exe`)];
WineVmManager.prototype.exec = function(file,args,options,...rest) {
  const installer = path.resolve(file);
  if (installers.includes(installer) && (!args || args.length === 0)) {
    const uninstaller = installer.slice(0,-4) + ".__uninstaller.exe";
    return UninstallerReader.exec(installer,uninstaller).then(() => {
      console.log("  • extracted NSIS uninstaller with electron-builder's build-time reader");
      return "";
    });
  }
  return original.call(this,file,args,options,...rest);
};
