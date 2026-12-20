param([Parameter(Mandatory)][string] $Destination)
$ErrorActionPreference = 'Stop'
$executable = Join-Path $Destination 'CodeFactory.exe'
$worker = [Regex]::Escape((Join-Path $Destination 'resources\app\engine\job-worker.js'))
$workerCommand = '^\s*(?:"[^"]+"|\S+)\s+(?:"' + $worker + '"|' + $worker + ')(?:\s|$)'
# Match only a detached job belonging to this copy of Desktop. Other Electron
# processes can use the same executable while the window is open.
$running = Get-CimInstance Win32_Process -Filter "Name = 'CodeFactory.exe'" |
    Where-Object { $_.ExecutablePath -eq $executable -and $_.CommandLine -match $workerCommand } |
    Select-Object -First 1
if ($running) { 'active' } else { 'idle' }
