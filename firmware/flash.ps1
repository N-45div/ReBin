# Build and flash the ReBin camera firmware.
#   .\firmware\flash.ps1 -Port COM5                     # OceanLabz ESP32-S3 CAM kit (default)
#   .\firmware\flash.ps1 -Board oceanlabz -Port COM3    # OceanLabz AI Explorer S3
#   .\firmware\flash.ps1 -Board s3eye -Port COM3        # ESP32-S3-EYE / Freenove / "N16R8 CAM" boards
#   .\firmware\flash.ps1 -Board xiao  -Port COM3        # Seeed XIAO ESP32S3 Sense
#   .\firmware\flash.ps1 -CompileOnly
# Requires arduino-cli with the esp32:esp32 core (3.x) and the Adafruit ST7735/GFX and ArduinoJson
# libraries. Builds with USBMode=hwcdc, so later uploads reset the board by themselves; on a dual-USB board,
# plug into the native "USB" port (Serial goes there), and keep the "COM"/UART port for recovery.
param(
  [ValidateSet("s3cam", "oceanlabz", "s3eye", "xiao")] [string]$Board = "s3cam",
  [string]$Port,
  [switch]$CompileOnly
)
$ErrorActionPreference = "Stop"
$sketch = Join-Path $PSScriptRoot "rebin-station"
$common = "esp32:esp32:esp32s3:USBMode=hwcdc,CDCOnBoot=cdc,PSRAM=opi"
$fqbn = @{
  s3cam     = "$common,FlashSize=16M,PartitionScheme=app3M_fat9M_16MB"
  oceanlabz = "$common,FlashSize=16M,PartitionScheme=app3M_fat9M_16MB"
  s3eye     = "$common,FlashSize=8M,PartitionScheme=default_8MB"
  xiao      = "$common,FlashSize=8M,PartitionScheme=default_8MB"
}[$Board]
$define = @{
  s3cam     = "-DBOARD_S3_CAM_KIT"
  oceanlabz = "-DBOARD_OCEANLABZ_AI_EXPLORER"
  s3eye     = "-DBOARD_S3_EYE_PINOUT"
  xiao      = "-DBOARD_XIAO_S3_SENSE"
}[$Board]
$out = Join-Path $sketch "build\$Board"

arduino-cli compile --fqbn $fqbn `
  --build-property "compiler.cpp.extra_flags=$define" `
  --output-dir $out $sketch
if ($LASTEXITCODE -ne 0) { throw "compile failed" }
if ($CompileOnly) { return }
if (-not $Port) { throw "pass -Port COMx (see Device Manager → Ports)" }
arduino-cli upload --fqbn $fqbn --port $Port --input-dir $out $sketch
if ($LASTEXITCODE -ne 0) { throw "upload failed" }
