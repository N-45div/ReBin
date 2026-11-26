# Wiring the ReBin camera

No soldering: every connection is a jumper wire. **Female-to-female** wires go pin to pin (the board, the
screen and the amp all have header pins). Unplug the USB cable while wiring.

**Parts:** OceanLabz ESP32-S3 WROOM N16R8 CAM board (OV3660 camera on its ribbon), 1.8" ST7735 SPI screen
(128×160, red board), MAX98357A I2S amplifier with a small 4–8 Ω speaker. The INMP441 microphone is not
used yet.

The board's headers, as printed on it:

```
top row:     5V 14 13 12 11 10  9 46  3  8 18 17 16 15  7  6  5  4 EN 3V3
bottom row: GND 19 20 21 47 48 45  0 35 36 37 38 39 40 41 42  2  1 RX TX
```

It has **one** 5V, **one** 3V3 and **one** GND pin. The screen takes 3V3 and GND; the amp also needs GND,
so it waits for a mini breadboard (step 2).

## 1. Screen (1.8" ST7735): 8 female-to-female wires

| Screen pin | Board pin | What it is |
|---|---|---|
| VCC | 3V3 | power (3.3 V) |
| GND | GND | ground |
| CS | 14 | chip select |
| RESET | 1 | reset |
| A0 | 2 | data / command (the board's IO2 LED flickers with it: that's fine) |
| SDA | 47 | data |
| SCK | 21 | clock |
| LED | 42 | backlight, switched on by the firmware |

The screen's SD-card pads (SD_CS, SD_MOSI, SD_MISO, SD_SCK) stay unconnected.

## 2. Amplifier (MAX98357A): needs a mini breadboard to share GND

Put the board's GND on a breadboard rail with a male-to-female wire, then take the screen's GND and the
amp's GND from that rail.

| Amp pin | Board pin | What it is |
|---|---|---|
| Vin | 5V | power |
| GND | GND (via the breadboard rail) | ground |
| LRC | 38 | left/right clock |
| BCLK | 39 | bit clock |
| DIN | 40 | audio data |
| GAIN, SD | nothing | defaults: 9 dB, on |

Speaker wires go into the green screw terminal (+ and −). Keep the **board's SD-card slot empty**: pins
38–40 are shared with it. Until the amp is wired, the laptop speaks the results.

## Pins we keep away from

| Pins | Why |
|---|---|
| 0, 45, 46 | boot-mode straps: a wire here can stop the board from starting or from being flashed |
| 4–18 | the camera |
| 19, 20 | the USB-OTG port |
| 35, 36, 37 | the 8 MB PSRAM |
| RX, TX | the USB-UART port |
| 48 | the board's RGB LED |

## Flash and test

1. Plug the laptop into the port marked **USB-OTG** on the back of the board. The other one, **USB-UART**,
   is the recovery port: if the board ever stops taking uploads, plug in there, hold **BOOT**, tap
   **EN/RST**, let go, and flash again.
2. `.\firmware\flash.ps1 -Port COMx` (the USB-OTG port's COM number).
3. The screen shows **REBIN · ready**; with the amp wired, the speaker plays two rising notes.
4. On the station page, press **Connect ReBin camera (USB)**. The chip shows the board and its camera sensor.

## If something's off

| Symptom | Fix |
|---|---|
| Screen stays white | Check VCC, GND, CS, A0, SDA, SCK. A loose RESET also does this. |
| Screen stays dark | The LED wire (pin 42) |
| Shifted colours or a noisy border | Another factory variant of the screen: in the station page's browser console run `rebin.send({cmd:"tfttab",tab:1})` (or `tab:2`). The board restarts and remembers. |
| No sound | Vin to 5V (not 3V3), LRC/BCLK/DIN not swapped, speaker in the screw terminal |
| Chip says "no camera" | Reseat the camera ribbon (contacts facing the board), then press EN/RST |
| Pins on your board differ | Each pin is one line in `firmware/rebin-station/board_config.h` (profile `BOARD_S3_CAM_KIT`) |
