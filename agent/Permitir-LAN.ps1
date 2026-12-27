# Run in an elevated PowerShell on the bot, with the chosen profile running.
[CmdletBinding(SupportsShouldProcess)]
param(
    [ValidateRange(1024,65535)][int]$UdpPort,
    [ValidateRange(1024,65535)][int]$TcpPort,
    [ValidateRange(1024,65535)][int]$HttpPort,
    [string]$ServerDir
)
$ErrorActionPreference = 'Stop'
if (!(Get-NetConnectionProfile | Where-Object NetworkCategory -eq 'Private')) {
    throw 'No hay una red privada activa. Verifica el perfil de red del local.'
}
$servers = @(Get-CimInstance Win32_Process -Filter "Name='acServer.exe'" |
    Where-Object { $_.CommandLine -match '(?:^|\s)-c\s+"?cfg[\\/]inercia-[a-f0-9cm-]+[\\/]server_cfg\.ini"?(?:\s|$)' })
$found = 0
foreach ($server in $servers) {
    $exe = $server.ExecutablePath
    if (!$exe -or ($ServerDir -and $exe -ne (Join-Path $ServerDir 'acServer.exe'))) { continue }
    $cfg = [regex]::Match($server.CommandLine, '(?i)(?:^|\s)-c\s+"?(cfg[\\/]inercia-[a-f0-9cm-]+[\\/]server_cfg\.ini)').Groups[1].Value
    $lines = Get-Content -LiteralPath (Join-Path (Split-Path $exe) $cfg)
    $ports = @{}
    $section = $false
    foreach ($line in $lines) {
        if ($line -match '^\s*\[') { $section = $line.Trim() -eq '[SERVER]' }
        if ($section -and $line -match '^\s*(TCP_PORT|UDP_PORT|HTTP_PORT)\s*=\s*(\d+)\s*$') {
            $ports[$Matches[1]] = [int]$Matches[2]
        }
    }
    $udp = $ports.UDP_PORT
    $tcp = $ports.TCP_PORT
    $http = $ports.HTTP_PORT
    if (($UdpPort -and $udp -ne $UdpPort) -or ($TcpPort -and $tcp -ne $TcpPort) -or ($HttpPort -and $http -ne $HttpPort)) { continue }
    $listeners = @(Get-NetTCPConnection -State Listen -OwningProcess $server.ProcessId | Where-Object LocalAddress -notin '127.0.0.1','::1')
    $datagrams = @(Get-NetUDPEndpoint -OwningProcess $server.ProcessId | Where-Object LocalAddress -notin '127.0.0.1','::1')
    if ($tcp -notin $listeners.LocalPort -or $http -notin $listeners.LocalPort -or $udp -notin $datagrams.LocalPort -or
        ($udp,$tcp,$http | Where-Object { $_ -lt 1024 -or $_ -gt 65535 })) {
        Write-Warning "Revisa los puertos activos de $cfg. No se cambio el firewall."
        continue
    }
    $found++
    $rules = @{UDP=@($udp); TCP=@($tcp,$http)}
    foreach ($protocol in $rules.Keys) {
        $selected = $rules[$protocol]
        $id = "Inercia-AC-$protocol-$($selected -join '-')"
        if (Get-NetFirewallRule -Name $id -ErrorAction SilentlyContinue) {
            Write-Host "$id ya existe. Revisa las reglas de bloqueo si sigue fallando."
        } elseif ($PSCmdlet.ShouldProcess("$exe / $id / Private / LocalSubnet", 'Permitir conexiones LAN')) {
            New-NetFirewallRule -Name $id -DisplayName $id -Program $exe -Direction Inbound -Action Allow -Protocol $protocol -LocalPort $selected -Profile Private -RemoteAddress LocalSubnet | Out-Null
            Write-Host "Creada $id - solo red privada, subred local"
        }
    }
}
if (!$found) { throw 'No hay un servidor del agente con esos puertos activos. Inicia el perfil en el panel.' }
