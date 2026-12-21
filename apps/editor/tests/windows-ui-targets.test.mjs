import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("native QA targets distinguish duplicate UIA rows from distinct windows and pickers", {
  skip: process.platform !== "win32",
}, () => {
  const checks = `
$ErrorActionPreference = 'Stop'
. ./windows-ui-targets.ps1
function Row([int]$Handle) { [pscustomobject]@{ Current = [pscustomobject]@{ NativeWindowHandle = $Handle } } }
function Assert-Ambiguous([scriptblock]$Select) {
    try { & $Select | Out-Null } catch { if ($_.Exception.Message -eq 'ambiguous') { return }; throw }
    throw 'Distinct matching windows must be rejected.'
}
$same = @((Row 34871480),(Row 34871480))
if ((Get-UniqueNativeWindow $same 'ambiguous').Current.NativeWindowHandle -ne 34871480) {
    throw 'Two UIA rows for one HWND should identify the workbench.'
}
Assert-Ambiguous { Get-UniqueNativeWindow ($same + (Row 123)) 'ambiguous' }

# Hidden popup windows exercise Win32 ownership without opening a visible editor.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class HiddenQaWindow {
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr CreateWindowEx(int ex, string cls, string name, uint style, int x, int y, int w, int h,
        IntPtr owner, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll")] public static extern bool DestroyWindow(IntPtr window);
    public static IntPtr Open(IntPtr owner) {
        var window = CreateWindowEx(0, "STATIC", "", 0x80000000, 0, 0, 1, 1, owner, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
        if (window == IntPtr.Zero) throw new Exception("Could not create hidden QA window.");
        return window;
    }
}
'@
$workbench = [HiddenQaWindow]::Open([IntPtr]::Zero)
$other = [HiddenQaWindow]::Open([IntPtr]::Zero)
try {
    $owned = [HiddenQaWindow]::Open($workbench)
    $unrelated = [HiddenQaWindow]::Open($other)
    $peer = [HiddenQaWindow]::Open($workbench)
    $rows = @((Row $unrelated.ToInt32()),(Row $owned.ToInt32()),(Row $owned.ToInt32()))
    if ((Get-OwnedNativePicker $rows $workbench 'ambiguous').Current.NativeWindowHandle -ne $owned.ToInt32()) {
        throw 'Only the verified workbench owns the expected picker.'
    }
    if (Get-OwnedNativePicker (Row $unrelated.ToInt32()) $workbench 'ambiguous') {
        throw 'A picker owned by a different same-process window was accepted.'
    }
    Assert-Ambiguous { Get-OwnedNativePicker ($rows + (Row $peer.ToInt32())) $workbench 'ambiguous' }
} finally {
    [void][HiddenQaWindow]::DestroyWindow($other)
    [void][HiddenQaWindow]::DestroyWindow($workbench)
}
`;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", checks], {
    cwd: import.meta.dirname, encoding: "utf8", windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
