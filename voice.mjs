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
    $spanish = $speech.GetInstalledVoices() |
        Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq 'es' } |
        Select-Object -First 1
    if ($spanish) { $speech.SelectVoice($spanish.VoiceInfo.Name) }
    $speech.Rate = $request.rate
    $speech.SetOutputToWaveStream($stream)
    $speech.Speak([string]$request.text)
    $speech.SetOutputToNull()
    $bytes = $stream.ToArray()
    $stdout = [Console]::OpenStandardOutput()
    $stdout.Write($bytes, 0, $bytes.Length)
    $stdout.Flush()
} finally {
    $speech.Dispose()
    $stream.Dispose()
}
`;
const encodedScript = Buffer.from(script, 'utf16le').toString('base64');

export function synthesize(text, speed, signal) {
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
      if (result.toString('ascii', 0, 4) !== 'RIFF' || result.toString('ascii', 8, 12) !== 'WAVE') {
        return reject(new Error('Windows devolvió un audio no válido.'));
      }
      resolve(result);
    });
    child.stdin.end(JSON.stringify({ text, rate }));
  });
}
