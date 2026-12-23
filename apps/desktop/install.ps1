[CmdletBinding()]
param([string] $Destination = (Join-Path $env:LOCALAPPDATA 'Programs/CodeFactory'), [switch] $NoShortcut,
    [string] $Source, [ValidateRange(0, 30)] [int] $WaitForExitSeconds = 0)
$ErrorActionPreference = 'Stop'
if (!$PSBoundParameters.ContainsKey('Source')) { $Source = Join-Path $PSScriptRoot 'application' }
$source = [IO.Path]::GetFullPath($Source).TrimEnd('\')
$exe = Join-Path $source 'CodeFactory.exe'
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Extract the entire CodeFactory package first.' }
$target = [IO.Path]::GetFullPath($Destination).TrimEnd('\')
$targetParent = [IO.Path]::GetDirectoryName($target)
if (!$targetParent -or $source -eq $target -or $source.StartsWith($target + '\', 'OrdinalIgnoreCase') -or
    $target.StartsWith($source + '\', 'OrdinalIgnoreCase')) { throw 'Choose a separate application installation directory.' }
if ((Test-Path -LiteralPath $target) -and !(Test-Path -LiteralPath (Join-Path $target 'CodeFactory.exe'))) { throw 'Choose an empty installation path or an existing CodeFactory installation.' }
$stage = $target + '.staging-' + [Guid]::NewGuid().ToString('N')
$backup = $target + '.previous-' + [Guid]::NewGuid().ToString('N')
New-Item -ItemType Directory -Force -Path $targetParent | Out-Null
try {
    Copy-Item -LiteralPath $source -Destination $stage -Recurse
    $targetExe = Join-Path $target 'CodeFactory.exe'
    $existing = Test-Path -LiteralPath $target
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        $running = @(Get-Process CodeFactory -ErrorAction SilentlyContinue | Where-Object Path -eq $targetExe)
        if (!$running.Count) {
            if (!$existing) { break }
            try {
                [IO.Directory]::Move($target, $backup)
                break
            } catch {
                # The exiting process can disappear from Get-Process before Windows
                # releases its image. Retry only the original, atomic backup rename.
                $code = $_.Exception.GetBaseException().HResult -band 0xffff
                if ($code -notin 5,32,33 -or $timer.Elapsed.TotalSeconds -ge $WaitForExitSeconds -or
                    (Test-Path -LiteralPath $backup) -or !(Test-Path -LiteralPath $target)) { throw }
            }
        } elseif ($timer.Elapsed.TotalSeconds -ge $WaitForExitSeconds) {
            $ids = ($running.Id | Sort-Object) -join ', '
            throw "CodeFactory.exe is still running from $target (process IDs: $ids). Close its windows and wait for those processes to exit before retrying."
        }
        Start-Sleep -Milliseconds 250
    }
    try { [IO.Directory]::Move($stage, $target) } catch {
        if (Test-Path -LiteralPath $backup) { [IO.Directory]::Move($backup, $target) }
        throw
    }
} finally {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
if (!$NoShortcut) {
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Programs')) 'CodeFactory.lnk'))
    $link.TargetPath = Join-Path $target 'CodeFactory.exe'
    $link.WorkingDirectory = $target
    $link.IconLocation = (Join-Path $target 'resources/app/media/factory-c.ico') + ',0'
    $link.Save()
}
Write-Output ("Installed " + (Join-Path $target 'CodeFactory.exe'))
if (Test-Path -LiteralPath $backup) { Write-Output ("Previous application preserved in " + $backup) }
