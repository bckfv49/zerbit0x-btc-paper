$ErrorActionPreference = 'Stop'
$hostAddress = $env:PULSE_SSH_TARGET
$identity = $env:PULSE_SSH_KEY
$knownHosts = $env:PULSE_SSH_KNOWN_HOSTS
if ($hostAddress -notmatch '^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9_.-]*$') {
    throw 'Set PULSE_SSH_TARGET to a trusted SSH host or user@host.'
}
if (!$identity -or !$knownHosts -or !(Test-Path -LiteralPath $identity -PathType Leaf) -or !(Test-Path -LiteralPath $knownHosts -PathType Leaf)) {
    throw 'Set PULSE_SSH_KEY and PULSE_SSH_KNOWN_HOSTS to your local file paths.'
}
$sshOptions = @('-i', $identity, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', "UserKnownHostsFile=$knownHosts", '-o', 'ConnectTimeout=12')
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