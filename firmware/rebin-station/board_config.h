// Board profiles for the ReBin station. Pick ONE with -DBOARD_xxx or by editing below.
#pragma once

#if !defined(BOARD_S3_EYE_PINOUT) && !defined(BOARD_XIAO_S3_SENSE)
#define BOARD_S3_EYE_PINOUT   // Freenove ESP32-S3 WROOM CAM, ESP32-S3-EYE and most "N16R8 CAM" boards
#endif

// ---------------- Camera pins ----------------
#if defined(BOARD_S3_EYE_PINOUT)
  #define BOARD_NAME "ESP32-S3 CAM (S3-EYE pinout)"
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
  // MAX98357A-style I2S amp (set to the pins you wired; -1 disables I2S audio)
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

// Passive buzzer fallback (used only when SPK_I2S_DOUT is -1). -1 = no sound.
#ifndef BUZZER_PIN
#define BUZZER_PIN -1
#endif

// Scan button: the BOOT button (GPIO0) exists on every ESP32-S3 board.
#ifndef SCAN_BUTTON
#define SCAN_BUTTON 0
#endif
