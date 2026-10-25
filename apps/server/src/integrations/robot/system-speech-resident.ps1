$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Speech
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $installed = @($speaker.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object {
        @{ name = $_.VoiceInfo.Name; language = $_.VoiceInfo.Culture.Name }
    })
    while ($null -ne ($line = [Console]::ReadLine())) {
        $stream = $null
        $wav = $null
        $writer = $null
        try {
            if ($line.Length -gt 16384) { throw 'Invalid request size' }
            $request = $line | ConvertFrom-Json
            if ($request.action -ne 'synthesize' -or -not $request.text -or $request.text.Length -gt 260) { throw 'Invalid request' }
            $chosen = $installed | Where-Object { $_.name -eq $request.voice } | Select-Object -First 1
            if (-not $request.voice) { $chosen = $installed | Where-Object { $_.language -like 'zh-*' } | Select-Object -First 1 }
            if (-not $chosen) { throw 'Requested voice unavailable' }
            $speaker.SelectVoice($chosen.name)
            $rate = [Math]::Round(([Math]::Log([double]$request.speed, 2)) * 5)
            $speaker.Rate = [Math]::Max(-10, [Math]::Min(10, $rate))
            $stream = New-Object System.IO.MemoryStream
            $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(24000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
            $speaker.SetOutputToAudioStream($stream, $format)
            $speaker.Speak([string]$request.text)
            $pcm = $stream.ToArray()
            if ($pcm.Length -gt 2880000) { throw 'Audio exceeds sixty seconds' }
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
            $result = @{ ok = $true; wav = [Convert]::ToBase64String($wav.ToArray()) }
            [Console]::WriteLine(($result | ConvertTo-Json -Compress))
        } catch {
            # No input text or raw diagnostics appear in the protocol or logs.
            [Console]::WriteLine('{"ok":false}')
        } finally {
            $speaker.SetOutputToNull()
            if ($writer) { $writer.Dispose() }
            if ($wav) { $wav.Dispose() }
            if ($stream) { $stream.Dispose() }
            [Console]::Out.Flush()
        }
    }
} finally {
    $speaker.Dispose()
}
