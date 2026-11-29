param([Parameter(Mandatory=$true)][int]$TargetProcessId)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class OpenFlowBenchmarkControl {
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetProcessInformation(IntPtr handle, int informationClass, ref MemoryPriority information, uint size);
  [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr handle);
  [DllImport("ntdll.dll")] static extern int NtResumeProcess(IntPtr handle);
  static IntPtr process;
  static bool paused;
  [StructLayout(LayoutKind.Sequential)] struct MemoryPriority { public uint Value; }
  public static void Open(int pid) {
    process = OpenProcess(0x0800 | 0x0200 | 0x100000, false, pid);
    if (process == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    // Trim benchmark pages before the warm dictation model under RAM pressure.
    var memory = new MemoryPriority { Value = 1 };
    if (!SetProcessInformation(process, 0, ref memory, 4)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
  }
  public static void SetPaused(bool value) {
    if (value == paused) return;
    int result = value ? NtSuspendProcess(process) : NtResumeProcess(process);
    if (result < 0) throw new InvalidOperationException("Benchmark process control failed: " + result);
    paused = value;
  }
  public static void Close() {
    if (process == IntPtr.Zero) return;
    if (paused) NtResumeProcess(process);
    CloseHandle(process); process = IntPtr.Zero;
  }
}
'@
try {
  [OpenFlowBenchmarkControl]::Open($TargetProcessId)
  [Console]::Out.WriteLine('{"ready":true}')
  while ($null -ne ($line = [Console]::In.ReadLine())) {
    $request = $line | ConvertFrom-Json
    try {
      [OpenFlowBenchmarkControl]::SetPaused([bool]$request.paused)
      [Console]::Out.WriteLine((@{id=$request.id; paused=[bool]$request.paused} | ConvertTo-Json -Compress))
    } catch {
      [Console]::Out.WriteLine((@{id=$request.id; error=$_.Exception.Message} | ConvertTo-Json -Compress))
    }
  }
} finally { [OpenFlowBenchmarkControl]::Close() }
