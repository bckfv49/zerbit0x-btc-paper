param([switch]$RecentEvents)

$ErrorActionPreference = 'Stop'
$keyDirectory = 'C:/Users/Пользователь/Documents/Codex/2026-12-02/new-chat-2/work/keys'
$identity = Join-Path $keyDirectory 'horek.pem'
$knownHosts = Join-Path $keyDirectory 'known_hosts'
$target = 'root@2.26.105.116'
$sshOptions = @('-i', $identity, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', "UserKnownHostsFile=$knownHosts", '-o', 'ConnectTimeout=8')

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
