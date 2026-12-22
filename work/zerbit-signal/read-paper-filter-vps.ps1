param([switch]$RecentEvents)

$ErrorActionPreference = 'Stop'
$target = $env:PULSE_SSH_TARGET
$identity = $env:PULSE_SSH_KEY
$knownHosts = $env:PULSE_SSH_KNOWN_HOSTS
if ($target -notmatch '^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9_.-]*$') {
    throw 'Set PULSE_SSH_TARGET to a trusted SSH host or user@host.'
}
if (!$identity -or !$knownHosts -or !(Test-Path -LiteralPath $identity -PathType Leaf) -or !(Test-Path -LiteralPath $knownHosts -PathType Leaf)) {
    throw 'Set PULSE_SSH_KEY and PULSE_SSH_KNOWN_HOSTS to your local file paths.'
}
$sshOptions = @('-i', $identity, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', "UserKnownHostsFile=$knownHosts", '-o', 'ConnectTimeout=12')

$result = [ordered]@{}
foreach ($leg in 'maker', 'taker') {
    $state = "/var/lib/zerbit-paper-filter-$leg"
    $raw = ssh @sshOptions $target "cat $state/status.json"
    if ($LASTEXITCODE -ne 0) { throw "Could not read the $leg paper status" }
    $result[$leg] = [ordered]@{ status = ($raw -join "`n") | ConvertFrom-Json }
    if ($RecentEvents) {
        $entries = ssh @sshOptions $target "tail -n 24 $state/journal.jsonl"
        if ($LASTEXITCODE -ne 0) { throw "Could not read the $leg paper journal" }
        $result[$leg].recentEvents = @($entries | ForEach-Object { $_ | ConvertFrom-Json })
    }
}
$result | ConvertTo-Json -Depth 12
