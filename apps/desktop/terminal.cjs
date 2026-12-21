const childProcess = require("node:child_process");
const { stat } = require("node:fs/promises");
const path = require("node:path");

async function openProjectTerminal(workspace, platform = process.platform) {
  if (!(await stat(workspace).catch(() => undefined))?.isDirectory())
    throw Error("The project folder is no longer available.");

  if (platform === "win32") {
    const powershell = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32",
      "WindowsPowerShell", "v1.0", "powershell.exe");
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

module.exports = { openProjectTerminal };
