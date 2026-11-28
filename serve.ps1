param(
    [int]$Port = 8765
)

$ErrorActionPreference = 'Stop'

$rootPath = [System.IO.Path]::GetFullPath($PSScriptRoot)
if (-not $rootPath.EndsWith([System.IO.Path]::DirectorySeparatorChar)) {
    $rootPath += [System.IO.Path]::DirectorySeparatorChar
}

$mimeTypes = @{
    '.html' = 'text/html; charset=utf-8'
    '.htm'  = 'text/html; charset=utf-8'
    '.js'   = 'application/javascript; charset=utf-8'
    '.mjs'  = 'application/javascript; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.svg'  = 'image/svg+xml'
    '.png'  = 'image/png'
    '.jpg'  = 'image/jpeg'
    '.jpeg' = 'image/jpeg'
    '.ico'  = 'image/x-icon'
    '.woff2' = 'font/woff2'
}

$prefix = "http://localhost:$Port/"
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)

try {
    $listener.Start()
} catch {
    Write-Error "Failed to start HttpListener on $prefix. Error: $($_.Exception.Message)"
    exit 1
}

Write-Host "FThrustCheck Mission Control Server listening at $prefix" -ForegroundColor Cyan
Write-Host "Serving directory: $rootPath" -ForegroundColor DarkGray
Write-Host "Press Ctrl+C to stop." -ForegroundColor DarkGray

$cancelHandler = [ConsoleCancelEventHandler]{
    param($sender, $e)
    $e.Cancel = $true
    if ($listener.IsListening) {
        $listener.Stop()
    }
}
[Console]::add_CancelKeyPress($cancelHandler)

try {
    while ($listener.IsListening) {
        $context = $null
        try {
            $context = $listener.GetContext()
        } catch [System.Net.HttpListenerException] {
            break
        } catch [System.ObjectDisposedException] {
            break
        }

        if ($null -eq $context) {
            continue
        }

        $request = $context.Request
        $response = $context.Response
        $response.Headers['Cache-Control'] = 'no-store, no-cache, must-revalidate'
        $response.Headers['Pragma'] = 'no-cache'

        try {
            $rawPath = $request.Url.AbsolutePath
            $decodedPath = [System.Uri]::UnescapeDataString($rawPath)
            if ([string]::IsNullOrWhiteSpace($decodedPath) -or $decodedPath -eq '/') {
                $relativePath = 'index.html'
            } else {
                $relativePath = $decodedPath.TrimStart('/') -replace '/', '\'
            }

            $candidatePath = [System.IO.Path]::GetFullPath((Join-Path $rootPath $relativePath))

            if (-not $candidatePath.StartsWith($rootPath, [System.StringComparison]::OrdinalIgnoreCase)) {
                $response.StatusCode = 403
                $bytes = [System.Text.Encoding]::UTF8.GetBytes('403 Forbidden')
                $response.ContentType = 'text/plain; charset=utf-8'
                $response.ContentLength64 = $bytes.Length
                $response.OutputStream.Write($bytes, 0, $bytes.Length)
                $response.OutputStream.Close()
                continue
            }

            if ((Test-Path -LiteralPath $candidatePath -PathType Container)) {
                $candidatePath = Join-Path $candidatePath 'index.html'
            }

            if (-not (Test-Path -LiteralPath $candidatePath -PathType Leaf)) {
                $response.StatusCode = 404
                $bytes = [System.Text.Encoding]::UTF8.GetBytes('404 Not Found')
                $response.ContentType = 'text/plain; charset=utf-8'
                $response.ContentLength64 = $bytes.Length
                $response.OutputStream.Write($bytes, 0, $bytes.Length)
                $response.OutputStream.Close()
                continue
            }

            $ext = [System.IO.Path]::GetExtension($candidatePath).ToLowerInvariant()
            if ($mimeTypes.ContainsKey($ext)) {
                $response.ContentType = $mimeTypes[$ext]
            } else {
                $response.ContentType = 'application/octet-stream'
            }

            $fileBytes = [System.IO.File]::ReadAllBytes($candidatePath)
            $response.StatusCode = 200
            $response.ContentLength64 = $fileBytes.Length
            $response.OutputStream.Write($fileBytes, 0, $fileBytes.Length)
            $response.OutputStream.Close()
        } catch {
            try {
                $response.StatusCode = 500
                $errBytes = [System.Text.Encoding]::UTF8.GetBytes("500 Internal Server Error: $($_.Exception.Message)")
                $response.ContentType = 'text/plain; charset=utf-8'
                $response.ContentLength64 = $errBytes.Length
                $response.OutputStream.Write($errBytes, 0, $errBytes.Length)
                $response.OutputStream.Close()
            } catch {
                # Ignore stream errors on aborted client connections
            }
        }
    }
} finally {
    [Console]::remove_CancelKeyPress($cancelHandler)
    if ($listener.IsListening) {
        $listener.Stop()
    }
    $listener.Close()
    Write-Host "`nServer stopped cleanly." -ForegroundColor Yellow
}
