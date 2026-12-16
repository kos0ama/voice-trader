# Create a self-signed HTTPS certificate for VoiceTrader (certs\voice-trader.pfx).
# A phone can only use the microphone over HTTPS, so run this once and then:
#   $env:HOST='0.0.0.0'; $env:HTTPS='1'; npm start
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$certs = Join-Path $root 'certs'
New-Item -ItemType Directory -Force $certs | Out-Null

$lanIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object {
    $_.IPAddress -notlike '127.*' -and
    $_.IPAddress -notlike '169.254.*' -and
    $_.InterfaceAlias -notlike '*WSL*' -and
    $_.InterfaceAlias -notlike '*Tailscale*'
  } | Select-Object -First 1).IPAddress

$rsa = [System.Security.Cryptography.RSA]::Create(2048)
$request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
  'CN=VoiceTrader',
  $rsa,
  [System.Security.Cryptography.HashAlgorithmName]::SHA256,
  [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
)

$san = [System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
$san.AddDnsName('localhost')
$san.AddIpAddress([System.Net.IPAddress]::Loopback)
if ($lanIp) { $san.AddIpAddress([System.Net.IPAddress]::Parse($lanIp)) }
$request.CertificateExtensions.Add($san.Build())
$request.CertificateExtensions.Add(
  [System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new(
    [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature,
    $false
  )
)

$cert = $request.CreateSelfSigned([DateTimeOffset]::Now.AddDays(-1), [DateTimeOffset]::Now.AddYears(2))
$pfx = $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, 'voice-trader')
[System.IO.File]::WriteAllBytes((Join-Path $certs 'voice-trader.pfx'), $pfx)

Write-Host "Created certs\voice-trader.pfx"
Write-Host "  hosts: localhost, 127.0.0.1$(if ($lanIp) { ", $lanIp" })"
Write-Host ""
Write-Host "Start the server for phone access:"
Write-Host "  `$env:HOST='0.0.0.0'; `$env:HTTPS='1'; npm start"
if ($lanIp) {
  Write-Host "Open on the phone: https://$lanIp`:5173  (accept the certificate warning once)"
}
