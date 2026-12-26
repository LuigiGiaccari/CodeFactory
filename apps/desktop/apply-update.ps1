$ErrorActionPreference = 'Stop'
$directory = [IO.Path]::GetFullPath($PSScriptRoot)
$request = [IO.File]::ReadAllText((Join-Path $directory 'request.json')) | ConvertFrom-Json
$Archive = $request.archive
$Digest = $request.digest
$Version = $request.version
$CurrentVersion = $request.currentVersion
$Destination = $request.destination
$ResultFile = $request.resultFile
$data = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($ResultFile))
if ([IO.Path]::GetDirectoryName($directory) -ne $data -or
    [IO.Path]::GetFileName($directory) -notmatch '^update-[a-zA-Z0-9]{6}$' -or
    [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Archive)) -ne $directory -or
    [IO.Path]::GetFileName($ResultFile) -ne 'update-result.json') {
    throw 'Invalid update staging directory.'
}
$ready = $false
$stream = $null
$parent = $null
$restart = $false
try {
    $parent = [Diagnostics.Process]::GetProcessById($request.parentProcessId)
    # Keep the verified bytes locked against writes and replacements until extraction is complete.
    $stream = [IO.File]::Open($Archive, 'Open', 'Read', 'Read')
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $actual = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') } finally { $sha.Dispose() }
    if ($actual -ne $Digest) { throw 'The downloaded file failed SHA-256 verification.' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.File]::WriteAllText((Join-Path $directory 'ready'), '')
    $ready = $true
    $parent.WaitForExit()
    $handoff = Join-Path $directory 'install-on-exit'
    if (!(Test-Path -LiteralPath $handoff -PathType Leaf)) { throw 'Desktop exited before confirming a normal shutdown.' }
    $restart = [IO.File]::ReadAllText($handoff) -eq 'restart'
    $metadata = 'resources/app/package.json'
    while ((& (Join-Path $directory 'update-worker.ps1') -Destination $Destination) -eq 'active') {
        # A turn can launch a worker between the last Desktop probe and quit.
        if ($restart) { Start-Sleep -Seconds 2; continue }
        $result = @{ ok = $false; deferred = $true; version = $Version; message = 'Update deferred while a background job is running.' }
        return
    }
    $current = Get-Content -LiteralPath (Join-Path $Destination $metadata) -Raw | ConvertFrom-Json
    if ($current.name -ne 'codefactory-desktop' -or $current.version -ne $CurrentVersion) { throw 'The installed application changed. Recheck for updates.' }
    $expanded = Join-Path $directory 'unpacked'
    [IO.Compression.ZipFile]::ExtractToDirectory($Archive, $expanded)
    $source = Join-Path $expanded 'application'
    $package = Get-Content -LiteralPath (Join-Path $source $metadata) -Raw | ConvertFrom-Json
    if ($package.name -ne 'codefactory-desktop' -or $package.version -ne $Version) { throw 'Unexpected application identity or version in the release.' }
    # Electron subprocesses can still be exiting after the main process has stopped.
    & (Join-Path $directory 'install.ps1') -Source $source -Destination $Destination -NoShortcut -WaitForExitSeconds 15 | Out-Null
    $result = @{ ok = $true; version = $Version; message = "Installed CodeFactory $Version." }
} catch {
    if (!$ready) {
        [IO.File]::WriteAllText((Join-Path $directory 'error.txt'), $_.Exception.Message)
        throw
    }
    $result = @{ ok = $false; version = $Version; message = $_.Exception.Message }
} finally {
    if ($stream) { $stream.Dispose() }
    if ($parent) { $parent.Dispose() }
    if ($ready) {
        $tempResult = Join-Path $data ('update-result-' + [Guid]::NewGuid().ToString('N') + '.tmp')
        [IO.File]::WriteAllText($tempResult, ($result | ConvertTo-Json -Compress))
        Move-Item -LiteralPath $tempResult -Destination $ResultFile -Force
        Set-Location -LiteralPath $data
        Remove-Item -LiteralPath $directory -Recurse -Force
        # Publish the receipt first so the reopened application can report success or a failed installation.
        if ($restart -and $result.ok) {
            $executable = Join-Path $Destination 'CodeFactory.exe'
            try { Start-Process -FilePath $executable -WorkingDirectory $Destination -ErrorAction Stop }
            catch {
                $result = @{ ok = $false; version = $Version; message = "Installed CodeFactory $Version, but Windows could not reopen it: $($_.Exception.Message)" }
                [IO.File]::WriteAllText($tempResult, ($result | ConvertTo-Json -Compress))
                Move-Item -LiteralPath $tempResult -Destination $ResultFile -Force
            }
        }
    }
}
