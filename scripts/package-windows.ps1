$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

$distribution = Join-Path (Get-Location) 'dist'
$stage = Join-Path $distribution 'Live-Voz'
$runtime = Join-Path $stage 'runtime'
$archive = Join-Path $distribution 'Live-Voz-Windows-x64.zip'
if ((Test-Path $stage) -or (Test-Path $archive)) {
    throw 'La carpeta dist ya tiene una compilacion. Usa un checkout limpio.'
}
New-Item -ItemType Directory -Force -Path $runtime | Out-Null

$node = (Get-Command node.exe).Source
$license = Join-Path (Split-Path $node -Parent) 'LICENSE'
Copy-Item -LiteralPath $node -Destination $runtime
Copy-Item -LiteralPath $license -Destination (Join-Path $runtime 'LICENSE-Node.js.txt')
Copy-Item -Path 'LEEME.md', 'Iniciar-Live-Voz.cmd', 'package.json', 'package-lock.json',
    'server.mjs', 'providers.mjs', 'voice.mjs', 'public' -Destination $stage -Recurse

Push-Location $stage
try {
    & npm.cmd ci --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'npm ci fallo.' }

    $node = Join-Path $runtime 'node.exe'
    foreach ($file in @('server.mjs', 'providers.mjs', 'voice.mjs', 'public/app.js')) {
        & $node --check $file
        if ($LASTEXITCODE -ne 0) { throw "Fallo la validacion de $file." }
    }
    & $node --input-type=module -e "import('tiktok-live-connector')"
    if ($LASTEXITCODE -ne 0) { throw 'El conector de TikTok no esta disponible en el paquete.' }

    $env:LIVE_VOZ_PORT = '38341'
    $env:LIVE_VOZ_KICK_PORT = '38342'
    $server = Start-Process -FilePath $node -ArgumentList 'server.mjs' -WorkingDirectory $stage -PassThru -WindowStyle Hidden
    try {
        $started = $false
        for ($i = 0; $i -lt 30; $i++) {
            if ($server.HasExited) { throw 'El servidor termino antes de iniciar.' }
            try {
                $page = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:38341/' -TimeoutSec 2
                if ($page.StatusCode -eq 200 -and $page.Content.Contains('TikTok LIVE Studio')) {
                    $started = $true
                    break
                }
            } catch {
                Start-Sleep -Milliseconds 500
            }
        }
        if (-not $started) { throw 'El panel incluido en el paquete no respondio.' }

        Add-Type -AssemblyName System.Speech
        $voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
        try {
            if (@($voice.GetInstalledVoices() | Where-Object Enabled).Count -gt 0) {
                $wave = Join-Path $distribution 'voice-test.wav'
                $request = @{ text = 'Prueba de audio para streaming.'; speed = 1 } | ConvertTo-Json
                $webRequest = @{
                    Uri = 'http://127.0.0.1:38341/api/voice'
                    Method = 'Post'
                    ContentType = 'application/json'
                    Body = $request
                    OutFile = $wave
                    UseBasicParsing = $true
                }
                Invoke-WebRequest @webRequest
                $bytes = [IO.File]::ReadAllBytes($wave)
                if ($bytes.Length -lt 44 -or [Text.Encoding]::ASCII.GetString($bytes, 8, 4) -ne 'WAVE') {
                    throw 'El motor de voz no devolvio un WAV valido.'
                }
            } else {
                Write-Host 'El runner no tiene voces SAPI instaladas. Se verifico el panel.'
            }
        } finally {
            $voice.Dispose()
        }
    } finally {
        if (-not $server.HasExited) { Stop-Process -Id $server.Id }
    }
} finally {
    Pop-Location
}

Compress-Archive -Path $stage -DestinationPath $archive -CompressionLevel Optimal
Write-Host "ZIP generado en $archive"
