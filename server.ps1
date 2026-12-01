# Drum Chart Hero PC - tiny local web server (Windows PowerShell, nothing to install).
# Serves this folder at http://localhost:47615/ so Chrome treats the app like a real website:
# permissions (microphone -> audio output list) are remembered and every output device can be listed.
# Keep this window open while you use the app. Close it to stop.

$ErrorActionPreference = 'Stop'
$port   = 47615
$prefix = "http://localhost:$port/"
$root   = [IO.Path]::GetFullPath($PSScriptRoot)
if (-not $root.EndsWith('\')) { $root += '\' }

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)
try {
    $listener.Start()
} catch {
    # Most likely it's already running in another window: just open the app.
    Write-Host "Drum Chart Hero is already running (or port $port is busy). Opening $prefix"
    Start-Process $prefix
    Start-Sleep -Seconds 3
    exit
}

$mime = @{
    '.html' = 'text/html; charset=utf-8'
    '.js'   = 'text/javascript; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.webmanifest' = 'application/manifest+json'
    '.png'  = 'image/png'
    '.jpg'  = 'image/jpeg'
    '.svg'  = 'image/svg+xml'
    '.ico'  = 'image/x-icon'
    '.md'   = 'text/plain; charset=utf-8'
}

$Host.UI.RawUI.WindowTitle = 'Drum Chart Hero PC - keep this window open while you play'
Write-Host ''
Write-Host '  Drum Chart Hero PC is running at' $prefix -ForegroundColor Cyan
Write-Host '  Keep this window open while you play. Close it to stop.' -ForegroundColor Gray
Write-Host ''
Start-Process $prefix

while ($listener.IsListening) {
    try { $ctx = $listener.GetContext() } catch { break }
    $res = $ctx.Response
    try {
        $path = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath)
        if ($path -eq '/' -or $path -eq '') { $path = '/index.html' }
        $file = [IO.Path]::GetFullPath((Join-Path $root ($path.TrimStart('/') -replace '/', '\')))
        if (-not $file.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $file -PathType Leaf)) {
            $res.StatusCode = 404
            $bytes = [Text.Encoding]::UTF8.GetBytes('Not found')
        } else {
            $ext = [IO.Path]::GetExtension($file).ToLower()
            $type = $mime[$ext]
            if (-not $type) { $type = 'application/octet-stream' }
            $res.ContentType = $type
            $res.Headers.Add('Cache-Control', 'no-cache')
            $bytes = [IO.File]::ReadAllBytes($file)
        }
        $res.ContentLength64 = $bytes.Length
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
    } catch {
        try { $res.StatusCode = 500 } catch { }
    } finally {
        try { $res.OutputStream.Close() } catch { }
        try { $res.Close() } catch { }
    }
}
