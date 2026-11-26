// Board profiles for the ReBin camera. Pick ONE with -DBOARD_xxx (flash.ps1 -Board does this).
#pragma once

#if !defined(BOARD_S3_CAM_KIT) && !defined(BOARD_OCEANLABZ_AI_EXPLORER) && !defined(BOARD_S3_EYE_PINOUT) && \
    !defined(BOARD_XIAO_S3_SENSE)
#define BOARD_S3_CAM_KIT
#endif

// Camera parallel bus shared by the ESP32-S3-EYE, OceanLabz's S3 CAM and AI Explorer boards, Freenove's
// ESP32-S3 WROOM CAM and most "N16R8 CAM" boards.
#if defined(BOARD_S3_CAM_KIT) || defined(BOARD_OCEANLABZ_AI_EXPLORER) || defined(BOARD_S3_EYE_PINOUT)
  #define PWDN_GPIO_NUM  -1
  #define RESET_GPIO_NUM -1
  #define XCLK_GPIO_NUM  15
  #define SIOD_GPIO_NUM   4
  #define SIOC_GPIO_NUM   5
  #define Y9_GPIO_NUM    16
  #define Y8_GPIO_NUM    17
  #define Y7_GPIO_NUM    18
  #define Y6_GPIO_NUM    12
  #define Y5_GPIO_NUM    10
  #define Y4_GPIO_NUM     8
  #define Y3_GPIO_NUM     9
  #define Y2_GPIO_NUM    11
  #define VSYNC_GPIO_NUM  6
  #define HREF_GPIO_NUM   7
  #define PCLK_GPIO_NUM  13
#endif

#if defined(BOARD_S3_CAM_KIT)
  // OceanLabz ESP32-S3 WROOM N16R8 CAM (dual USB-C) + 1.8" ST7735 + MAX98357A, wired with jumpers.
  // Left alone: 0/45/46 (boot straps), 19/20 (USB), 35-37 (octal PSRAM), 43/44 (USB-serial port), 48 (RGB LED).
  // 38-40 are the SD slot's: free while no card is in it. The board has one 3V3 pin, so the screen's
  // backlight runs from GPIO 42. GPIO 2 also drives the board's IO2 LED: it flickers with the screen.
  #define BOARD_NAME "ReBin camera (ESP32-S3 CAM)"
  #define SPK_I2S_BCLK   39   // MAX98357A BCLK
  #define SPK_I2S_LRCK   38   // MAX98357A LRC
  #define SPK_I2S_DOUT   40   // MAX98357A DIN
  #define MIC_I2S_WS     41   // INMP441 (not used yet; needs a third ground/3V3 split)
  #define MIC_I2S_SD      3
  #define RGB_LED_PIN    48
  #define STATUS_LED     -1
  #define HAS_TFT 1
  // {cs, dc, rst, bl, mosi, sclk}
  #define TFT_MAPS_INIT {{14, 2, 1, 42, 47, 21}, {14, 2, 1, 42, 47, 21}}
#elif defined(BOARD_OCEANLABZ_AI_EXPLORER)
  // github.com/ocean-labz/OceanLabz-AI-Explorer-S3-Board (tools/pin_configuration/pins_ai_explorer_s3.h)
  #define BOARD_NAME "OceanLabz AI Explorer S3"
  #define SPK_I2S_BCLK   48   // MAX98357A
  #define SPK_I2S_LRCK   21
  #define SPK_I2S_DOUT   47
  #define MIC_I2S_WS     39   // INMP441 (not used yet)
  #define MIC_I2S_SCK    40
  #define MIC_I2S_SD     41
  #define RGB_LED_PIN    14   // WS2812B
  #define STATUS_LED     -1
  // 1.8" ST7735 128x160. OceanLabz changed the wiring once and there's no schematic, so both maps are
  // here. The firmware uses whichever one PureStrings saved as working.
  #define HAS_TFT 1
  #define TFT_MAPS_INIT {{45, 1, 43, 44, 42, 38}, {45, 38, 1, 42, 43, 44}}
#elif defined(BOARD_S3_EYE_PINOUT)
  #define BOARD_NAME "ESP32-S3 CAM (S3-EYE pinout)"
  // MAX98357A-style I2S amp: set to the pins you wired; -1 disables I2S audio.
  #define SPK_I2S_BCLK   21
  #define SPK_I2S_LRCK   47
  #define SPK_I2S_DOUT   14
  #define STATUS_LED     -1
#elif defined(BOARD_XIAO_S3_SENSE)
  #define BOARD_NAME "XIAO ESP32S3 Sense"
  #define PWDN_GPIO_NUM  -1
  #define RESET_GPIO_NUM -1
  #define XCLK_GPIO_NUM  10
  #define SIOD_GPIO_NUM  40
  #define SIOC_GPIO_NUM  39
  #define Y9_GPIO_NUM    48
  #define Y8_GPIO_NUM    11
  #define Y7_GPIO_NUM    12
  #define Y6_GPIO_NUM    14
  #define Y5_GPIO_NUM    16
  #define Y4_GPIO_NUM    18
  #define Y3_GPIO_NUM    17
  #define Y2_GPIO_NUM    15
  #define VSYNC_GPIO_NUM 38
  #define HREF_GPIO_NUM  47
  #define PCLK_GPIO_NUM  13
  #define SPK_I2S_BCLK    7   // D8
  #define SPK_I2S_LRCK    8   // D9
  #define SPK_I2S_DOUT    9   // D10
  #define STATUS_LED     21   // user LED, active low
#endif

#ifndef HAS_TFT
#define HAS_TFT 0
#endif

// Passive buzzer fallback (used only when SPK_I2S_DOUT is -1). -1 = no sound.
#ifndef BUZZER_PIN
#define BUZZER_PIN -1
#endif

// Scan button: the BOOT button (GPIO0) exists on every ESP32-S3 board.
#ifndef SCAN_BUTTON
#define SCAN_BUTTON 0
#endif
