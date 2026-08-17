Add-Type -AssemblyName System.Drawing

$srcPath = "C:\Users\Rostand\.gemini\antigravity-ide\brain\0cdf4b6a-f424-4ab8-8a5f-b7fdd5db4daf\.user_uploaded\media_1786936579099.jpg"
$rootDir = Resolve-Path "$PSScriptRoot\.."
$publicDir = Join-Path $rootDir "frontend\public"
$resDir = Join-Path $rootDir "frontend\android\app\src\main\res"

if (-not (Test-Path $srcPath)) {
    Write-Error "Source image not found at $srcPath"
    exit 1
}

$srcImage = [System.Drawing.Image]::FromFile($srcPath)
Write-Host "Source image dimensions: $($srcImage.Width) x $($srcImage.Height)"

# Function to generate high quality square icon
function Generate-SquareIcon {
    param (
        [string]$outputPath,
        [int]$size,
        [double]$paddingRatio = 0.05,
        [System.Drawing.Color]$bgColor = [System.Drawing.Color]::White
    )

    $targetBmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($targetBmp)
    
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality

    # Background fill
    $brush = New-Object System.Drawing.SolidBrush($bgColor)
    $g.FillRectangle($brush, 0, 0, $size, $size)
    $brush.Dispose()

    # Calculate scale to fit with padding
    $availWidth = $size * (1.0 - 2 * $paddingRatio)
    $availHeight = $size * (1.0 - 2 * $paddingRatio)

    $scaleX = $availWidth / $srcImage.Width
    $scaleY = $availHeight / $srcImage.Height
    $scale = [Math]::Min($scaleX, $scaleY)

    $destW = [int]($srcImage.Width * $scale)
    $destH = [int]($srcImage.Height * $scale)
    $destX = [int](($size - $destW) / 2)
    $destY = [int](($size - $destH) / 2)

    $destRect = New-Object System.Drawing.Rectangle($destX, $destY, $destW, $destH)
    $g.DrawImage($srcImage, $destRect, 0, 0, $srcImage.Width, $srcImage.Height, [System.Drawing.GraphicsUnit]::Pixel)
    $g.Dispose()

    $parentDir = Split-Path -Parent $outputPath
    if (-not (Test-Path $parentDir)) {
        New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
    }

    $targetBmp.Save($outputPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $targetBmp.Dispose()
    Write-Host "Generated: $outputPath ($size x $size)"
}

# Generate PWA & Web Icons
Generate-SquareIcon -outputPath (Join-Path $publicDir "pwa-512.png") -size 512 -paddingRatio 0.05
Generate-SquareIcon -outputPath (Join-Path $publicDir "pwa-192.png") -size 192 -paddingRatio 0.05
Generate-SquareIcon -outputPath (Join-Path $publicDir "pwa-maskable-512.png") -size 512 -paddingRatio 0.15
Generate-SquareIcon -outputPath (Join-Path $publicDir "apple-touch-icon.png") -size 180 -paddingRatio 0.05
Generate-SquareIcon -outputPath (Join-Path $publicDir "favicon.png") -size 64 -paddingRatio 0.02

# Android mipmaps
$androidSizes = @{
    "mipmap-mdpi"    = @{ "launcher" = 48; "foreground" = 108 }
    "mipmap-hdpi"    = @{ "launcher" = 72; "foreground" = 162 }
    "mipmap-xhdpi"   = @{ "launcher" = 96; "foreground" = 216 }
    "mipmap-xxhdpi"  = @{ "launcher" = 144; "foreground" = 324 }
    "mipmap-xxxhdpi" = @{ "launcher" = 192; "foreground" = 432 }
}

foreach ($density in $androidSizes.Keys) {
    $dir = Join-Path $resDir $density
    $lSize = $androidSizes[$density]["launcher"]
    $fSize = $androidSizes[$density]["foreground"]

    Generate-SquareIcon -outputPath (Join-Path $dir "ic_launcher.png") -size $lSize -paddingRatio 0.05
    Generate-SquareIcon -outputPath (Join-Path $dir "ic_launcher_round.png") -size $lSize -paddingRatio 0.08
    Generate-SquareIcon -outputPath (Join-Path $dir "ic_launcher_foreground.png") -size $fSize -paddingRatio 0.20 -bgColor ([System.Drawing.Color]::Transparent)
}

$srcImage.Dispose()
Write-Host "All icons generated successfully!"
