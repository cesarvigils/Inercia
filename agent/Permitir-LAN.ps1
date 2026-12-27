# Ejecutar en PowerShell como administrador solo en una LAN privada de confianza.
param(
    [ValidateRange(1024,65535)][int]$UdpPort = 9600,
    [ValidateRange(1024,65535)][int]$TcpPort = 9600,
    [ValidateRange(1024,65535)][int]$HttpPort = 8085,
    [string]$ServerDir = 'C:\Program Files (x86)\Steam\steamapps\common\assettocorsa\server'
)
$ErrorActionPreference = 'Stop'
$exe = (Get-Item -LiteralPath (Join-Path $ServerDir 'acServer.exe')).FullName
if (!(Get-NetConnectionProfile | Where-Object NetworkCategory -eq 'Private')) {
    throw 'No hay una red privada activa. Verifica el perfil de red del local.'
}
$rules = @{UDP=@($UdpPort); TCP=@($TcpPort,$HttpPort)}
foreach ($protocol in $rules.Keys) {
    $ports = $rules[$protocol]
    $id = "Inercia-AC-$protocol-$($ports -join '-')"
    if (!(Get-NetFirewallRule -Name $id -ErrorAction SilentlyContinue)) {
        New-NetFirewallRule -Name $id -DisplayName $id -Program $exe -Direction Inbound -Action Allow -Protocol $protocol -LocalPort $ports -Profile Private -RemoteAddress LocalSubnet | Out-Null
    }
    Write-Host "$id - red privada, subred local"
}
