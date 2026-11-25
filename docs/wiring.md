# Wiring the ReBin camera

No soldering: every connection is a female-to-female jumper wire between header pins.
Unplug the USB cable while wiring.

**Parts:** OceanLabz ESP32-S3 WROOM N16R8 CAM board (with its camera ribbon), 1.8" ST7735 SPI screen
(128×160), MAX98357A I2S amplifier and a small 4–8 Ω speaker. The INMP441 microphone is optional and not
used yet.

## 1. Screen (1.8" ST7735): 8 wires

| Screen pin | Board pin | What it is |
|---|---|---|
| VCC | 3V3 | power (3.3 V) |
| GND | GND | ground |
| CS | GPIO 14 | chip select |
| RESET (RST) | GPIO 1 | reset |
| A0 (DC, RS) | GPIO 2 | data / command |
| SDA (MOSI, DIN) | GPIO 47 | data |
| SCK (CLK) | GPIO 21 | clock |
| LED (BL) | 3V3 (the second 3V3 pin) | backlight, always on |

The screen's SD-card pins (SD_CS, SD_MOSI, SD_MISO, SD_SCK) stay unconnected.

## 2. Amplifier (MAX98357A): 5 wires + speaker

| Amp pin | Board pin | What it is |
|---|---|---|
| VIN | 5V | power |
| GND | GND | ground |
| LRC | GPIO 38 | left/right clock |
| BCLK | GPIO 39 | bit clock |
| DIN | GPIO 40 | audio data |
| GAIN, SD | nothing | defaults: 9 dB, on |

Speaker wires go to the amp's **+** and **−** output (screw terminal or pins). Keep the **SD card slot on
the camera board empty**: GPIO 38–40 are shared with it.

## 3. Microphone (INMP441), optional, for later: 6 wires

| Mic pin | Board pin |
|---|---|
| VDD | 3V3 |
| GND | GND |
| SCK | GPIO 42 |
| WS | GPIO 41 |
| SD | GPIO 3 |
| L/R | GND |

## Pins we keep away from

| Pins | Why |
|---|---|
| 0, 45, 46 | boot-mode straps: a wire here can stop the board from starting or from being flashed |
| 4–18 | the camera |
| 19, 20 | native USB |
| 35, 36, 37 | the 8 MB PSRAM |
| 43, 44 | the board's USB-serial port |
| 48 | the board's RGB LED |

## Flash and test

1. Plug the laptop into the board's **native USB** port (in Device Manager it appears as *USB JTAG/serial
   debug unit*, vendor 303A). The other port (*USB-SERIAL CH343*) is the recovery port: if the board ever
   stops taking uploads, plug in there, hold **BOOT**, tap **RST**, let go, and flash again.
2. `.\firmware\flash.ps1 -Port COMx` (the native port's COM number).
3. The screen shows **REBIN · ready** and the speaker plays two rising notes.
4. On the station page, press **Connect ReBin camera (USB)**. The chip shows the board and its camera sensor.

## If something's off

| Symptom | Fix |
|---|---|
| Screen stays white | Check VCC, GND, CS, A0, SDA, SCK. A loose RESET also does this. |
| Screen shows shifted colours or a noisy border | It's another factory variant: in the station page's browser console run `rebin.send({cmd:"tfttab",tab:1})` (or `tab:2`). The board restarts and remembers. |
| No sound | VIN to 5V (not 3V3), LRC/BCLK/DIN not swapped, speaker on the output terminal |
| Chip says "no camera" | Reseat the camera ribbon (contacts facing the board), then press RST |
| Pins on your board differ | Each pin is one line in `firmware/rebin-station/board_config.h` (profile `BOARD_S3_CAM_KIT`) |
