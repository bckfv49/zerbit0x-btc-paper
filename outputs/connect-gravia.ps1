$ErrorActionPreference = 'Stop'
$keyDir = 'C:/Users/Пользователь/Documents/Codex/2026-12-02/new-chat-2/work/keys'
$hostAddress = 'root@2.26.105.116'
$sshOptions = @('-i', "$keyDir/horek.pem", '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', "UserKnownHostsFile=$keyDir/known_hosts")
$key = Read-Host 'Paste Gravia Data API key' -AsSecureString
if ($key.Length -lt 8) { throw 'No Gravia API key provided' }
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($key)
try {
    $credentialText = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    if ($credentialText -notmatch '^[!-~]+$') { throw 'The key must contain printable ASCII without spaces' }
    $remoteCommand = 'set -eu; umask 077; temp=$(mktemp /etc/.zerbit-gravia-key.XXXXXXXX); trap ''rm -f -- "$temp"'' EXIT; tr -d "\r\n" > "$temp"; test -s "$temp"; mv -f -- "$temp" /etc/zerbit-gravia-key; systemctl restart zerbit-gravia-twap.service; systemctl is-active zerbit-gravia-twap.service'
    $remoteCommand = 'bash <(echo ' + [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes($remoteCommand)) + ' | base64 -d)'
    $credentialText | ssh @sshOptions $hostAddress $remoteCommand
    if ($LASTEXITCODE -ne 0) { throw 'Could not install the key or start the TWAP collector' }
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    Remove-Variable credentialText -ErrorAction SilentlyContinue
    $key.Dispose()
}

Start-Sleep -Seconds 10
ssh @sshOptions $hostAddress python3 /opt/zerbit-paper-filters/gravia-check.py