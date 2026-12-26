const childProcess = require("node:child_process");
const { stat } = require("node:fs/promises");
const path = require("node:path");

// Only fixed system locations are eligible. Never resolve a shell through the project or PATH.
function windowsTerminals() {
  const system=path.win32.join(process.env.SystemRoot || "C:\\Windows","System32");
  const programs=process.env.ProgramFiles || "C:\\Program Files";
  return [
    {id:"powershell",label:"Windows PowerShell",file:path.win32.join(system,"WindowsPowerShell","v1.0","powershell.exe")},
    {id:"pwsh",label:"PowerShell 7",file:path.win32.join(programs,"PowerShell","7","pwsh.exe")},
    {id:"cmd",label:"Command Prompt",file:path.win32.join(system,"cmd.exe")},
    ...(process.env.LOCALAPPDATA ? [{id:"wt",label:"Windows Terminal",
      file:path.win32.join(process.env.LOCALAPPDATA,"Microsoft","WindowsApps","wt.exe")}] : [])
  ];
}

async function terminalChoices() {
  const result=[];
  if (process.platform==="win32") for (const {id,label,file} of windowsTerminals()) {
    if ((await stat(file).catch(()=>undefined))?.isFile()) result.push({id,label});
  }
  return result;
}

async function openProjectTerminal(workspace, platform = process.platform, choice="powershell") {
  if (!(await stat(workspace).catch(() => undefined))?.isDirectory())
    throw Error("The project folder is no longer available.");

  if (platform === "win32") {
    const powershell = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32",
      "WindowsPowerShell", "v1.0", "powershell.exe");
    if (choice!=="powershell") {
      const match=windowsTerminals().find(item=>item.id===choice);
      if (!match || !(await stat(match.file).catch(()=>undefined))?.isFile())
        throw Error("The selected terminal is unavailable. Choose an installed terminal in Settings → Files.");
      await new Promise((resolve,reject)=>{
        const args=choice==="wt" ? ["-d","."] : choice==="cmd" ? ["/d"] : [];
        const child=childProcess.spawn(match.file,args,{cwd:workspace,detached:true,stdio:"ignore"});
        child.once("error",()=>reject(Error("Could not start "+match.label+". Check Settings → Files.")));
        child.once("spawn",()=>{child.unref();resolve();});
      });
      return;
    }
    // Keep the project path out of PowerShell source, including for UNC workspaces.
    const command = "Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') " +
      "-WorkingDirectory ([Management.Automation.WildcardPattern]::Escape([Environment]::CurrentDirectory)) " +
      "-WindowStyle Normal -ErrorAction Stop";
    await new Promise((resolve, reject) => {
      childProcess.execFile(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
        { cwd: workspace, windowsHide: true }, error => error ? reject(error) : resolve());
    });
    return;
  }

  if (platform !== "linux") throw Error("Opening a terminal is unavailable on this platform.");
  for (const [file, args] of [
    ["x-terminal-emulator", []],
    ["gnome-terminal", ["--working-directory", workspace]],
    ["konsole", ["--workdir", workspace]],
    ["xterm", []],
  ]) {
    try {
      await new Promise((resolve, reject) => {
        const terminal = childProcess.spawn(file, args, { cwd: workspace, detached: true, stdio: "ignore" });
        terminal.once("error", reject);
        terminal.once("spawn", () => { terminal.unref(); resolve(); });
      });
      return;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  throw Error("Install a terminal emulator to open a terminal in this project.");
}

module.exports = { openProjectTerminal, terminalChoices };
