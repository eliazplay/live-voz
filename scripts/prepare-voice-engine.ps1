$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

$stage = Join-Path (Get-Location) 'build\espeak-ng'
$working = Join-Path ([IO.Path]::GetTempPath()) ('livevoz-espeak-' + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $working | Out-Null
try {
    $msi = Join-Path $working 'espeak-ng.msi'
    $source = 'https://github.com/espeak-ng/espeak-ng/releases/download/1.52.0/espeak-ng.msi'
    $hash = '7F673C709EA5DD579D3B5EBB98688CC575328A6AB7438D2BC405B88CEDAEAFB9'
    Invoke-WebRequest -UseBasicParsing -Uri $source -OutFile $msi
    $sha256 = [Security.Cryptography.SHA256]::Create()
    try {
        $actualHash = [BitConverter]::ToString($sha256.ComputeHash([IO.File]::ReadAllBytes($msi))).Replace('-', '')
    } finally {
        $sha256.Dispose()
    }
    if ($actualHash -ne $hash) {
        throw 'El instalador de voz no coincide con la suma SHA-256 publicada.'
    }

    $expanded = Join-Path $working 'expanded'
    $extract = Start-Process msiexec.exe -ArgumentList "/a `"$msi`" /qn TARGETDIR=`"$expanded`"" -Wait -PassThru
    if ($extract.ExitCode -ne 0) { throw "No se pudo extraer el motor de voz ($($extract.ExitCode))." }

    $binary = Get-ChildItem -LiteralPath $expanded -Recurse -Filter 'espeak-ng.exe' | Select-Object -First 1
    $data = Get-ChildItem -LiteralPath $expanded -Recurse -Directory -Filter 'espeak-ng-data' | Select-Object -First 1
    if (-not $binary -or -not $data) { throw 'El paquete del motor de voz no contiene los archivos esperados.' }

    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    Copy-Item -LiteralPath $binary.FullName -Destination $stage -Force
    Get-ChildItem -LiteralPath $binary.DirectoryName -Filter '*.dll' | Copy-Item -Destination $stage -Force
    Copy-Item -LiteralPath $data.FullName -Destination $stage -Force -Recurse
    Invoke-WebRequest -UseBasicParsing -Uri 'https://raw.githubusercontent.com/espeak-ng/espeak-ng/1.52.0/COPYING' -OutFile (Join-Path $stage 'COPYING')
    @'
eSpeak NG 1.52.0, used as an independent command-line WAV generator.
License: GNU GPL version 3 or later. See COPYING.
Corresponding source and voice data: https://github.com/espeak-ng/espeak-ng/tree/1.52.0
Original release: https://github.com/espeak-ng/espeak-ng/releases/tag/1.52.0
'@ | Set-Content -Encoding utf8 -LiteralPath (Join-Path $stage 'SOURCE.txt')
} finally {
    Remove-Item -Force -Recurse -LiteralPath $working
}
