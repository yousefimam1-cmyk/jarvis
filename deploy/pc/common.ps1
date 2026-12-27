# Server address and key, asked once and kept in %APPDATA%\Jarvis\server.json. ASCII only.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Get-JarvisServer {
    $dir = Join-Path $env:APPDATA 'Jarvis'
    [void][System.IO.Directory]::CreateDirectory($dir)
    $file = Join-Path $dir 'server.json'
    if (Test-Path -LiteralPath $file) { $cfg = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json }
    else {
        $address = (Read-Host 'Server IP address').Trim()
        $user = (Read-Host 'Server user name (the name you chose for the SSH key, often jarvis)').Trim()
        $cfg = [pscustomobject]@{ host = $address; user = $user; key = (Join-Path $env:USERPROFILE '.ssh\jarvis_ed25519') }
    }
    if ($cfg.host -notmatch '^[A-Za-z0-9][A-Za-z0-9.:-]*$' -or $cfg.user -notmatch '^[a-z_][a-z0-9_-]*$') {
        throw "Bad server address or user name. Delete $file and run again."
    }
    if (-not (Test-Path -LiteralPath $cfg.key)) { throw "SSH key not found: $($cfg.key)  (see docs\SETUP.md, step B)" }
    $cfg | ConvertTo-Json | Set-Content -LiteralPath $file -Encoding UTF8
    $cfg | Add-Member -NotePropertyName dir -NotePropertyValue $dir
    return $cfg
}
