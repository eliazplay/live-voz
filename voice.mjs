import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const engine = [
  process.resourcesPath ? join(process.resourcesPath, 'espeak-ng', 'espeak-ng.exe') : undefined,
  fileURLToPath(new URL('./build/espeak-ng/espeak-ng.exe', import.meta.url))
].find(path => path && existsSync(path));

export const latinVoices = engine ? ['f1', 'f2', 'f3', 'f4', 'f5', 'm1', 'm2', 'm3', 'm4', 'm5'].map(id => ({
  id: 'builtin:' + id,
  name: `${id[0] === 'f' ? 'Femenina' : 'Masculina'} ${id[1]}`,
  locale: 'es-419'
})) : [];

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
    if ($request.voiceName) {
        $voice = $spanish | Where-Object { $_.VoiceInfo.Name -ceq $request.voiceName } | Select-Object -First 1
        if (-not $voice) { throw 'La voz elegida no está instalada.' }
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

const listScript = Buffer.from(`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$speech = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $voices = @($speech.GetInstalledVoices() | Where-Object {
        $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq 'es'
    } | ForEach-Object {
        @{ id = ('system:' + $_.VoiceInfo.Name); name = $_.VoiceInfo.Name; locale = $_.VoiceInfo.Culture.Name }
    })
    ConvertTo-Json -InputObject $voices -Compress
} finally {
    $speech.Dispose()
}
`, 'utf16le').toString('base64');

export async function listWindowsVoices() {
  const { stdout } = await exec('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', listScript], {
    timeout: 5000, windowsHide: true
  });
  return JSON.parse(stdout.replace(/^\uFEFF/, ''));
}

async function synthesizeLatin(text, speed, voice, signal) {
  const dir = await mkdtemp(join(tmpdir(), 'live-voz-audio-'));
  const output = join(dir, 'speech.wav');
  try {
    let child;
    const complete = new Promise((resolve, reject) => {
      child = execFile(engine, ['-v', `es-419+${voice.id.slice(8)}`, '-s', String(Math.round(175 * speed)),
        '-b', '1', '-w', output, '--stdin'], {
        cwd: dirname(engine), env: { ...process.env, ESPEAK_DATA_PATH: join(dirname(engine), 'espeak-ng-data') },
        signal, timeout: 12000, windowsHide: true
      }, error => error ? reject(error) : resolve());
    });
    child.stdin.on('error', () => {});
    child.stdin.end(text, 'utf8');
    await complete;
    const wav = await readFile(output);
    if (wav.length < 45 || wav.length > 4_000_000 || wav.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error('El motor de voz integrado devolvió audio no válido.');
    }
    return { wav, voiceLocale: voice.locale };
  } finally {
    await rm(dir, { force: true, recursive: true }).catch(() => {});
  }
}

export function synthesize(text, speed, locale, signal, voiceId = '') {
  if (voiceId.startsWith('builtin:')) {
    const voice = latinVoices.find(item => item.id === voiceId);
    if (!voice) throw new Error('La voz integrada no está disponible.');
    return synthesizeLatin(text, speed, voice, signal);
  }
  const voiceName = voiceId.startsWith('system:') ? voiceId.slice(7) : '';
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
    child.stdin.end(JSON.stringify({ text, rate, locale, voiceName }));
  });
}
