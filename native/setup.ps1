param([switch]$BuildOnly, [switch]$Unregister)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cache = Join-Path $root '.local\packages'
$bin = Join-Path $root '.local\bin'
$name = 'dev.yt2mp3.host'
$manifest = Join-Path $bin "$name.json"
$registry = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$name"

if ($Unregister) {
    if ((Test-Path -LiteralPath $registry) -and (Get-Item -LiteralPath $registry).GetValue('') -eq $manifest) {
        Remove-Item -LiteralPath $registry
        Write-Host 'Unregistered the YT2MP3 helper.'
    }
    return
}

$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not [Environment]::Is64BitOperatingSystem -or -not (Test-Path -LiteralPath $compiler)) {
    throw 'This installer requires 64-bit Windows with .NET Framework 4.8.'
}
New-Item -ItemType Directory -Force -Path $bin, $cache | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Install-PackageFiles([string]$File, [string]$Url, [string]$Hash, [string[]]$Entries) {
    $path = Join-Path $cache $File
    if (-not (Test-Path -LiteralPath $path) -or (Get-FileHash -LiteralPath $path).Hash -ne $Hash) {
        Write-Host "Downloading $File ..."
        & "$env:WINDIR\System32\curl.exe" --fail --location --proto '=https' --retry 2 --output $path $Url
        if ($LASTEXITCODE -ne 0) { throw "Could not download $File." }
        if ((Get-FileHash -LiteralPath $path).Hash -ne $Hash) { throw "SHA-256 mismatch for $File." }
    }
    if (-not $Entries) {
        Copy-Item -LiteralPath $path -Destination $bin -Force
        return
    }
    $zip = [IO.Compression.ZipFile]::OpenRead($path)
    try {
        foreach ($entry in $Entries) {
            $item = $zip.GetEntry($entry)
            if (-not $item) { throw "Missing $entry in $File." }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($item, (Join-Path $bin $item.Name), $true)
        }
    } finally { $zip.Dispose() }
}

Write-Host 'Building the YT2MP3 helper ...'
$exe = Join-Path $bin 'YT2MP3.exe'
& $compiler /nologo /target:exe /optimize+ /reference:System.Web.Extensions.dll "/out:$exe" (Join-Path $PSScriptRoot 'Host.cs') (Join-Path $PSScriptRoot 'FolderPicker.cs')
if ($LASTEXITCODE -ne 0) { throw 'Could not build the helper.' }

Install-PackageFiles -File 'yt-dlp.exe' -Url 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp.exe' -Hash '4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6'
Install-PackageFiles -File 'deno.zip' -Url 'https://github.com/denoland/deno/releases/download/v2.9.9/deno-x86_64-pc-windows-msvc.zip' -Hash 'efdeb5d780faba02b4af2dddaaae6b360c188f97f0e43774df56e0240b7aeade' -Entries 'deno.exe'
Install-PackageFiles -File 'ffmpeg.zip' -Url 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip' -Hash 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd' -Entries @(
    'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe',
    'ffmpeg-9.1-essentials_build/bin/ffprobe.exe'
)

$config = @{
    name = $name
    description = 'YT2MP3 local video and audio downloader'
    path = $exe
    type = 'stdio'
    allowed_origins = @('chrome-extension://mhkiegbhiogfdlpgoembcgodldpembkf/')
}
[IO.File]::WriteAllText($manifest, ($config | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
if ($BuildOnly) { return }

New-Item -Path $registry -Force | Out-Null
Set-Item -LiteralPath $registry -Value $manifest
Write-Host 'Ready! Open chrome://extensions, enable Developer mode, and click Load unpacked.'
Write-Host "Choose the folder $(Join-Path $root 'extension')"
