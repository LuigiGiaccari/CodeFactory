import { spawn } from "node:child_process";
import { findExecutable, toolEnvironment } from "./program.js";
import path from "node:path";

const windows = process.platform === "win32";
const outputLimit = 32 * 1024;
const unsafeDisplay = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export const commandTool = {
  type: "function",
  function: {
    name: "run_command",
    description: "Run a program on the workspace host with command approval. It starts in the workspace and can access absolute paths on other local drives under the host account's permissions. Supply the executable and literal arguments separately. Returns exit status and bounded output.",
    parameters: {
      type: "object",
      properties: { command: { type: "string" }, args: { type: "array", items: { type: "string" } } },
      required: ["command", "args"],
      additionalProperties: false,
    },
  },
};

// A kill-on-close Windows job owns even descendants which outlive the requested
// executable. The supervisor joins the job before creating any workspace process.
// The job handle remains open until the supervisor exits or is cancelled.
const supervisor = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class ForegroundJob {
    public static System.Threading.Tasks.Task Forward(System.IO.Stream source, System.IO.Stream destination) {
        return System.Threading.Tasks.Task.Factory.StartNew(delegate() {
            try {
                byte[] buffer = new byte[4096];
                int count;
                while ((count = source.Read(buffer, 0, buffer.Length)) > 0) {
                    destination.Write(buffer, 0, count);
                    destination.Flush();
                }
            } catch (System.IO.IOException) {
                // A pipe was closed during shutdown.
            } finally { destination.Close(); }
        }, System.Threading.Tasks.TaskCreationOptions.LongRunning);
    }
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters {
        public ulong Reads, Writes, Other, ReadBytes, WriteBytes, OtherBytes;
    }
    [StructLayout(LayoutKind.Sequential)] struct Limits {
        public BasicLimits Basic;
        public IoCounters Io;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [DllImport("kernel32", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int type, ref Limits info, uint length);
    [DllImport("kernel32", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    public static void Join() {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        Limits limits = new Limits();
        limits.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits)) ||
            !AssignProcessToJobObject(job, System.Diagnostics.Process.GetCurrentProcess().Handle))
            throw new Win32Exception(Marshal.GetLastWin32Error());
    }
}
'@
[ForegroundJob]::Join()
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $env:CODEFACTORY_CHILD_FILE
$start.Arguments = $env:CODEFACTORY_CHILD_ARGS
$start.WorkingDirectory = $env:CODEFACTORY_CHILD_WORKSPACE
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.RedirectStandardInput = $true
$start.EnvironmentVariables.Remove('CODEFACTORY_CHILD_FILE')
$start.EnvironmentVariables.Remove('CODEFACTORY_CHILD_ARGS')
$start.EnvironmentVariables.Remove('CODEFACTORY_CHILD_WORKSPACE')
if ($env:CODEFACTORY_CHILD_OWNER) {
    $start.EnvironmentVariables.Remove('CODEFACTORY_CHILD_OWNER')
    $ownerProcess = [System.Diagnostics.Process]::GetProcessById([int]$env:CODEFACTORY_CHILD_OWNER)
    [void]$ownerProcess.Handle
}
$start.EnvironmentVariables.Remove('CODEFACTORY_CHILD_STDIN')
$childProcess = [System.Diagnostics.Process]::Start($start)
if ($env:CODEFACTORY_CHILD_STDIN) {
    [void][ForegroundJob]::Forward([Console]::OpenStandardInput(), $childProcess.StandardInput.BaseStream)
    $outStream = [ForegroundJob]::Forward($childProcess.StandardOutput.BaseStream, [Console]::OpenStandardOutput())
    $errStream = [ForegroundJob]::Forward($childProcess.StandardError.BaseStream, [Console]::OpenStandardError())
} else {
    $childProcess.StandardInput.Close()
    $outStream = $childProcess.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput())
    $errStream = $childProcess.StandardError.BaseStream.CopyToAsync([Console]::OpenStandardError())
}
if ($ownerProcess) {
    while (!$childProcess.WaitForExit(250)) { if ($ownerProcess.HasExited) { exit 1 } }
} else { $childProcess.WaitForExit() }
# A background descendant may still hold a pipe open after its parent exits.
[void][System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]@($outStream, $errStream), 500)
exit $childProcess.ExitCode
`;

// Win32 CreateProcess receives a single argument string. Quote using the CRT
// parsing rules, including backslashes before quotes and the closing delimiter.
function windowsArgument(value) {
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
}

export function startProcess(executable, args, root, { monitorOwner = false, pipeInput = false, extraEnv } = {}) {
  const env = {...toolEnvironment(), ...extraEnv};
  const options = { cwd: root, env, shell: false, windowsHide: true, stdio: [pipeInput ? "pipe" : "ignore", "pipe", "pipe"] };
  if (!windows) return spawn(executable, args, { ...options, detached: true });
  env.CODEFACTORY_CHILD_FILE = executable;
  env.CODEFACTORY_CHILD_ARGS = args.map(windowsArgument).join(" ");
  env.CODEFACTORY_CHILD_WORKSPACE = root;
  if (pipeInput) env.CODEFACTORY_CHILD_STDIN = "1";
  if (monitorOwner) env.CODEFACTORY_CHILD_OWNER = String(process.pid);
  const powershell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  return spawn(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", supervisor],
    { ...options, cwd: path.dirname(powershell) });
}

export function killGroup(child) {
  if (!child.pid) return;
  if (windows) { child.kill(); return; }
  try { process.kill(-child.pid, "SIGKILL"); }
  catch (error) { if (error.code !== "ESRCH") throw error; }
}

export function commandProposal(input, root) {
  const { command, args } = input || {};
  if (typeof command !== "string" || !command.trim() || !Array.isArray(args) ||
      args.length > 128 || args.some(arg => typeof arg !== "string") ||
      [command, ...args].some(arg => unsafeDisplay.test(arg)) ||
      [command, ...args].reduce((length, arg) => length + arg.length, 0) > 12_000 ||
      Object.keys(input).some(key => key !== "command" && key !== "args")) {
    throw new Error("Supply an executable and literal arguments without control characters.");
  }
  const argv = Object.freeze([...args]);
  return Object.freeze({ command, args: argv, workspace: root });
}

export async function runCommand(input, root, approveCommand, signal, timeoutMs = 120_000, onResult, observe) {
  const proposal = commandProposal(input, root);
  signal?.throwIfAborted();
  if (!approveCommand || await approveCommand(proposal) !== true) return "The user did not approve this command.";
  signal?.throwIfAborted();
  const executable = await findExecutable(proposal.command, root);
  const observation=await observe?.();
  signal?.throwIfAborted();
  const startedAt = new Date().toISOString();
  const child = startProcess(executable, proposal.args, root);
  const stdout = [], stderr = [];
  let total = 0, truncated = false, timedOut = false;
  function collect(chunks, data) {
    const kept = Math.min(data.length, outputLimit - total);
    if (kept) chunks.push(data.subarray(0, kept));
    total += kept;
    if (kept !== data.length) truncated = true;
  }
  child.stdout.on("data", data => collect(stdout, data));
  child.stderr.on("data", data => collect(stderr, data));
  const stop = () => killGroup(child);
  if (!windows) child.once("exit", stop);
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
  try {
    const result = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (exitCode, terminationSignal) => resolve({ exitCode, terminationSignal }));
    });
    const receipt={ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString(), truncated, timedOut };
    await onResult?.(proposal,receipt,signal?.aborted,startedAt,observation?.receipt);
    await observation?.finish();
    signal?.throwIfAborted();
    return JSON.stringify(receipt);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}
