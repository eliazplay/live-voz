import { spawn } from 'node:child_process';

export const windowsVoiceAvailable = process.platform === 'win32';

const script = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName System.Speech
$speech = New-Object System.Speech.Synthesis.SpeechSynthesizer
$stream = New-Object System.IO.MemoryStream
try {
    $spanish = @($speech.GetInstalledVoices() |
        Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq 'es' })
    if ($request.locale -eq 'es-419') {
        $voice = $spanish | Where-Object { $_.VoiceInfo.Culture.Name -eq 'es-MX' } | Select-Object -First 1
        if (-not $voice) {
            $voice = $spanish | Where-Object { $_.VoiceInfo.Culture.Name -match '^es-' -and $_.VoiceInfo.Culture.Name -notmatch '^es-ES($|[-_])' } | Select-Object -First 1
        }
    } else {
        $voice = $spanish | Where-Object { $_.VoiceInfo.Culture.Name -eq 'es-ES' } | Select-Object -First 1
    }
    if (-not $voice) { $voice = $spanish | Select-Object -First 1 }
    if ($voice) { $speech.SelectVoice($voice.VoiceInfo.Name) }
    $cultureBytes = [System.Text.Encoding]::ASCII.GetBytes($speech.Voice.Culture.Name + [char]10)
    $speech.Rate = $request.rate
    $speech.SetOutputToWaveStream($stream)
    $speech.Speak([string]$request.text)
    $speech.SetOutputToNull()
    $bytes = $stream.ToArray()
    $stdout = [Console]::OpenStandardOutput()
    $stdout.Write($cultureBytes, 0, $cultureBytes.Length)
    $stdout.Write($bytes, 0, $bytes.Length)
    $stdout.Flush()
} finally {
    $speech.Dispose()
    $stream.Dispose()
}
`;
const encodedScript = Buffer.from(script, 'utf16le').toString('base64');

export function synthesize(text, speed, locale, signal) {
  const rate = Math.round(10 * Math.log2(speed));
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedScript
    ], {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true
    });
    let total = 0;
    const buffers = [];
    child.stdout.on('data', chunk => {
      total += chunk.length;
      if (total > 4_000_000) {
        child.kill();
        return;
      }
      buffers.push(chunk);
    });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0 || total < 44 || total > 4_000_000) {
        return reject(new Error('Windows no pudo generar la voz.'));
      }
      const result = Buffer.concat(buffers);
      const separator = result.indexOf(10);
      if (separator < 0 || separator > 48) return reject(new Error('Windows devolvió un audio no válido.'));
      const culture = result.toString('ascii', 0, separator);
      const wav = result.subarray(separator + 1);
      if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
        return reject(new Error('Windows devolvió un audio no válido.'));
      }
      const voiceLocale = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(culture) ? culture : undefined;
      resolve({ wav, voiceLocale });
    });
    child.stdin.end(JSON.stringify({ text, rate, locale }));
  });
}
