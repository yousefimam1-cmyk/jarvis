# Sends this bot folder to the server, then installs it (first time) or updates it. ASCII only.
. (Join-Path $PSScriptRoot 'common.ps1')
$cfg = Get-JarvisServer
$target = "$($cfg.user)@$($cfg.host)"
$bot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$pack = Join-Path $cfg.dir 'jarvis-upload.tgz'

Write-Host 'Packing...'
& tar -czf $pack --exclude=node_modules --exclude=.env --exclude=data --exclude=.git --exclude=.venv -C $bot .
if ($LASTEXITCODE -ne 0) { throw 'Packing failed.' }
Write-Host 'Uploading...'
& scp -i $cfg.key $pack "${target}:jarvis-upload.tgz"
if ($LASTEXITCODE -ne 0) { throw 'Upload failed.' }
Write-Host 'Installing on the server...'
$remote = 'set -e; d=$(mktemp -d ~/jarvis-upload.XXXXXX); tar -xzf ~/jarvis-upload.tgz -C $d; ' +
    'if [ -L /opt/jarvis/current ]; then sudo bash $d/deploy/update.sh $d; else sudo bash $d/deploy/install.sh; fi; rm -rf $d'
& ssh -t -i $cfg.key $target $remote
if ($LASTEXITCODE -ne 0) { throw 'The server reported a problem, read the lines above.' }
Write-Host 'Done.'
