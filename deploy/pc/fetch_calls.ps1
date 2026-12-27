# Copies finished call folders and marker files from the server to Videos\OBS Streams\calls.
# Checks SHA-256. Never deletes or overwrites anything on the PC or the server. ASCII only.
. (Join-Path $PSScriptRoot 'common.ps1')
$cfg = Get-JarvisServer
$target = "$($cfg.user)@$($cfg.host)"
$remoteRoot = '/opt/jarvis/data/calls'
$videos = [Environment]::GetFolderPath('MyVideos')
$localRoot = Join-Path (Join-Path $videos 'OBS Streams') 'calls'
[void][System.IO.Directory]::CreateDirectory($localRoot)

Write-Host "Asking $target for finished calls..."
$list = & ssh -i $cfg.key -o ConnectTimeout=20 $target 'bash /opt/jarvis/current/deploy/list-calls.sh'
if ($LASTEXITCODE -ne 0) { throw 'Could not reach the server.' }

function Get-Hash([string]$path) { (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() }

$wanted = @()
foreach ($line in @($list)) {
    if ($line -notmatch '^([0-9a-f]{64})  \./(.+)$') { continue }
    $hash = $Matches[1]; $rel = $Matches[2]
    # Names come from the server: refuse anything that could leave the calls folder.
    $parts = $rel.Split('/')
    if ($rel -match '[<>:"\\|?*\x00-\x1f]' -or @($parts | Where-Object { $_ -eq '' -or $_ -eq '..' -or $_ -eq '.' }).Count) {
        Write-Warning "Skipped unsafe file name: $rel"; continue
    }
    $local = Join-Path $localRoot ($parts -join [System.IO.Path]::DirectorySeparatorChar)
    if (Test-Path -LiteralPath $local) {
        if ((Get-Hash $local) -eq $hash) { continue }
        # A different file is already there (maybe edited): keep it, save the server's copy beside it.
        $ext = [System.IO.Path]::GetExtension($local)
        $local = $local.Substring(0, $local.Length - $ext.Length) + '.server-' + $hash.Substring(0, 8) + $ext
        if ((Test-Path -LiteralPath $local) -and (Get-Hash $local) -eq $hash) { continue }
    }
    $wanted += [pscustomobject]@{ rel = $rel; hash = $hash; local = $local; part = "$local.part" }
}
if (-not $wanted.Count) { Write-Host 'Nothing new.'; exit 0 }

Write-Host "Copying $($wanted.Count) file(s)..."
$batch = foreach ($f in $wanted) {
    [void][System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($f.local))
    $remote = "$remoteRoot/$($f.rel)" -replace '([\[\]])', '\$1'
    $part = $f.part.Replace('\', '/')
    "-get `"$remote`" `"$part`""
}
$batchFile = Join-Path $cfg.dir 'sftp-batch.txt'
[System.IO.File]::WriteAllLines($batchFile, [string[]]@($batch), [System.Text.UTF8Encoding]::new($false))
# BatchMode=no must come before -b so a key passphrase can still be typed.
& sftp -q -o BatchMode=no -i $cfg.key -b $batchFile $target | Out-Null

$ok = 0; $bad = @()
foreach ($f in $wanted) {
    if ((Test-Path -LiteralPath $f.part) -and (Get-Hash $f.part) -eq $f.hash) {
        Move-Item -LiteralPath $f.part -Destination $f.local
        $ok++
    } else { $bad += $f.rel }
}
Write-Host "Copied and verified: $ok   Folder: $localRoot"
if ($bad.Count) {
    Write-Warning ("Failed (run again to retry):`n  " + ($bad -join "`n  "))
    exit 1
}
