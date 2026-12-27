param([Parameter(Mandatory)][ipaddress]$Bot,[Parameter(Mandatory)][ValidateRange(1024,65535)][int]$HttpPort)
$ErrorActionPreference = 'Stop'
$base = "http://${Bot}:$HttpPort"
function Read-AssettoData([string]$Path) {
    $request = [Net.HttpWebRequest]::Create("$base/$Path")
    $request.Proxy = $null
    $request.AllowAutoRedirect = $false
    $request.Timeout = 5000
    $request.ReadWriteTimeout = 5000
    $response = $request.GetResponse()
    try {
        $reader = [IO.StreamReader]::new($response.GetResponseStream())
        try { $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
    } finally { $response.Dispose() }
}
try {
    $server = Read-AssettoData 'INFO'
    if (!$server.name -or !$server.port) { throw 'Respuesta inesperada' }
    Write-Host "[OK] $base/INFO - $($server.name)"
} catch { Write-Host "[ERROR] $base/INFO - $($_.Exception.Message)"; exit 1 }
try {
    $grid = Read-AssettoData 'JSON|-1'
    if ($null -eq $grid.Cars) { throw 'Falta Cars' }
    Write-Host "[OK] Lista de autos - $($grid.Cars.Count) plazas"
} catch { Write-Host "[AVISO] Lista de autos sin Steam ID - $($_.Exception.Message)" }
$client = [Net.Sockets.UdpClient]::new()
try {
    $client.Client.ReceiveTimeout = 3000
    $client.Connect($Bot,[int]$server.port)
    [void]$client.Send([byte[]](200,0,0,0),4)
    $from = [Net.IPEndPoint]::new([ipaddress]::Any,0)
    $reply = $client.Receive([ref]$from)
    if ($reply[0] -ne 200 -or [BitConverter]::ToUInt16($reply,1) -ne $HttpPort) { throw 'Puerto HTTP incorrecto' }
    Write-Host "[OK] Descubrimiento UDP $($server.port)"
} catch { Write-Host "[ERROR] UDP $($server.port) - $($_.Exception.Message)" }
finally { $client.Dispose() }
