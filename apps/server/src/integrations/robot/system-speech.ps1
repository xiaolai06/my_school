$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName System.Speech
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
$stream = $null
try {
    $installed = @($speaker.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object {
        @{ name = $_.VoiceInfo.Name; language = $_.VoiceInfo.Culture.Name }
    })
    if ($request.action -eq 'list') {
        ConvertTo-Json -InputObject @($installed) -Compress
    } elseif ($request.action -eq 'synthesize') {
        if ($request.text.Length -lt 1 -or $request.text.Length -gt 260) { throw 'Invalid input length' }
        $chosen = $installed | Where-Object { $_.name -eq $request.voice } | Select-Object -First 1
        if (-not $request.voice) { $chosen = $installed | Where-Object { $_.language -like 'zh-*' } | Select-Object -First 1 }
        if (-not $chosen) { throw 'Requested voice is unavailable' }
        $speaker.SelectVoice($chosen.name)
        $rate = [Math]::Round(([Math]::Log([double]$request.speed, 2)) * 5)
        $speaker.Rate = [Math]::Max(-10, [Math]::Min(10, $rate))
        $stream = New-Object System.IO.MemoryStream
        $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(24000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
        $speaker.SetOutputToAudioStream($stream, $format)
        # Write a standard WAV header around the PCM stream; never use computer speakers.
        $speaker.Speak([string]$request.text)
        $pcm = $stream.ToArray()
        $wav = New-Object System.IO.MemoryStream
        $writer = New-Object System.IO.BinaryWriter($wav)
        $writer.Write([System.Text.Encoding]::ASCII.GetBytes('RIFF'))
        $writer.Write([int](36 + $pcm.Length))
        $writer.Write([System.Text.Encoding]::ASCII.GetBytes('WAVEfmt '))
        $writer.Write([int]16); $writer.Write([int16]1); $writer.Write([int16]1)
        $writer.Write([int]24000); $writer.Write([int]48000)
        $writer.Write([int16]2); $writer.Write([int16]16)
        $writer.Write([System.Text.Encoding]::ASCII.GetBytes('data'))
        $writer.Write([int]$pcm.Length); $writer.Write($pcm)
        $writer.Flush()
        $bytes = $wav.ToArray()
        [Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
        $writer.Dispose(); $wav.Dispose()
    } else { throw 'Unknown operation' }
} finally {
    $speaker.Dispose()
    if ($stream) { $stream.Dispose() }
}
