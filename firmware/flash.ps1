# Build and flash the ReBin station firmware.
#   .\firmware\flash.ps1 -Board s3eye -Port COM3
#   .\firmware\flash.ps1 -Board xiao  -Port COM3
# Requires arduino-cli with the esp32:esp32 core (3.x).
param(
  [ValidateSet("s3eye", "xiao")] [string]$Board = "s3eye",
  [string]$Port,
  [switch]$CompileOnly
)
$ErrorActionPreference = "Stop"
$sketch = Join-Path $PSScriptRoot "rebin-station"
$fqbn = "esp32:esp32:esp32s3:CDCOnBoot=cdc,PSRAM=opi,FlashSize=8M,PartitionScheme=default_8MB"
$define = @{ s3eye = "-DBOARD_S3_EYE_PINOUT"; xiao = "-DBOARD_XIAO_S3_SENSE" }[$Board]
$out = Join-Path $sketch "build\$Board"

arduino-cli compile --fqbn $fqbn `
  --build-property "compiler.cpp.extra_flags=$define" `
  --output-dir $out $sketch
if ($LASTEXITCODE -ne 0) { throw "compile failed" }
if ($CompileOnly) { return }
if (-not $Port) { throw "pass -Port COMx (see Device Manager → Ports)" }
arduino-cli upload --fqbn $fqbn --port $Port --input-dir $out $sketch
