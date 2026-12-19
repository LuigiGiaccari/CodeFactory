[CmdletBinding()]
param([string] $Destination = (Join-Path $env:LOCALAPPDATA 'Programs/CodeFactory'), [switch] $NoShortcut)
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'application'
$exe = Join-Path $source 'CodeFactory.exe'
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Extract the entire CodeFactory package first.' }
$target = [IO.Path]::GetFullPath($Destination)
if ((Test-Path -LiteralPath $target) -and !(Test-Path -LiteralPath (Join-Path $target 'CodeFactory.exe'))) { throw 'Choose an empty installation path or an existing CodeFactory installation.' }
if (Get-Process CodeFactory -ErrorAction SilentlyContinue | Where-Object Path -eq (Join-Path $target 'CodeFactory.exe')) { throw 'Close CodeFactory before updating.' }
$stage = $target + '.staging-' + [Guid]::NewGuid().ToString('N')
$backup = $target + '.previous-' + [Guid]::NewGuid().ToString('N')
New-Item -ItemType Directory -Force -Path ([IO.Path]::GetDirectoryName($target)) | Out-Null
Copy-Item -LiteralPath $source -Destination $stage -Recurse
if (Test-Path -LiteralPath $target) { Move-Item -LiteralPath $target -Destination $backup }
try { Move-Item -LiteralPath $stage -Destination $target } catch {
    if (Test-Path -LiteralPath $backup) { Move-Item -LiteralPath $backup -Destination $target }
    throw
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
