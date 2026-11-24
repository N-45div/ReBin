// ReBin station firmware (ESP32-S3).
// The board is the station's eyes and voice: it captures a JPEG when the button is
// pressed (or when Chrome asks), streams it over USB to the ReBin web app, and shows and
// chimes the bin that Gemini (on-device or cloud) picked.
//
// USB protocol: newline-delimited JSON + raw JPEG payloads (see web/src/serial.ts).
//   board → Chrome: {"evt":"hello",...}  {"evt":"button"}  {"evt":"jpeg","len":N}\n<N bytes>  {"evt":"log",...}
//   Chrome → board: {"cmd":"ping"}  {"cmd":"snap"}
//                   {"cmd":"result","cat":"...","tones":[f,ms,...],"title":"...","sub":"...","item":"...",
//                    "color":"#rrggbb","src":"on-device|cloud|escalated"}
//                   {"cmd":"tftmap","map":0|1}   (switch the screen wiring and restart)

#include <Arduino.h>
#include <ArduinoJson.h>
#include "esp_camera.h"
#include "ESP_I2S.h"
#include "board_config.h"

static bool camOk = false;
static bool i2sOk = false;
static const char *sensorName = "none";
static I2SClass i2s;
static String line;

static void sendJson(const String &s) {
  Serial.print(s);
  Serial.print('\n');
}

static void logMsg(const String &m) {
  JsonDocument d;
  d["evt"] = "log";
  d["msg"] = m;
  String out;
  serializeJson(d, out);
  sendJson(out);
}

static void sendHello() {
  JsonDocument d;
  d["evt"] = "hello";
  d["board"] = BOARD_NAME;
  d["cam"] = camOk;
  d["sensor"] = sensorName;
  d["spk"] = i2sOk || BUZZER_PIN >= 0;
  d["screen"] = (bool)HAS_TFT;
  d["psram"] = psramFound();
  String out;
  serializeJson(d, out);
  sendJson(out);
}

// ---------------- RGB LED ----------------
static void led(uint8_t r, uint8_t g, uint8_t b) {
#ifdef RGB_LED_PIN
  rgbLedWrite(RGB_LED_PIN, r, g, b);
#endif
}

// ---------------- Screen (ST7735 128x160, portrait) ----------------
#if HAS_TFT
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ST7735.h>
#include <Preferences.h>

struct TftPins { int8_t cs, dc, rst, bl, mosi, sclk; };
static const TftPins TFT_MAPS[2] = TFT_MAPS_INIT;
static Adafruit_ST7735 *tft = nullptr;
static constexpr uint16_t BG = 0x10A5, INK = 0xEF7F, MUTED = 0xAD7A, DIM = 0x6B95, MINT = 0x6F35;

static uint16_t rgb565(uint32_t rgb) {
  return ((rgb >> 8) & 0xF800) | ((rgb >> 5) & 0x07E0) | ((rgb >> 3) & 0x001F);
}

// The built-in font is ASCII only, so drop anything else ("·", "—") rather than draw junk.
static String ascii(const String &s) {
  String out;
  for (size_t i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c >= 32 && c < 127) out += c;
  }
  return out;
}

// Centred and word-wrapped to the screen's width. Returns the y just below the text.
static int wrapped(String s, int y, uint8_t size, uint16_t color) {
  s = ascii(s);
  s.trim();
  const int perLine = 128 / (6 * size);
  tft->setTextSize(size);
  tft->setTextColor(color);
  while (s.length() && y < 156) {
    int cut = s.length();
    if (cut > perLine) {
      cut = s.lastIndexOf(' ', perLine);
      if (cut <= 0) cut = perLine;
    }
    String part = s.substring(0, cut);
    part.trim();
    tft->setCursor(max(0, (128 - (int)part.length() * 6 * size) / 2), y);
    tft->print(part);
    y += 8 * size + 3;
    s = s.substring(cut);
    s.trim();
  }
  return y;
}

static int tftMapInUse() {
  Preferences p;
  int m = -1;
  if (p.begin("rebin", true)) { m = p.getInt("tft", -1); p.end(); }
  // Fall back to the wiring PureStrings found working on this same board.
  if (m < 0 && p.begin("purestrings", true)) { m = p.getInt("tft", 0); p.end(); }
  return m == 1 ? 1 : 0;
}

static void setupScreen() {
  const TftPins &p = TFT_MAPS[tftMapInUse()];
  pinMode(p.bl, OUTPUT);
  digitalWrite(p.bl, HIGH);
  SPIClass *spi = new SPIClass(FSPI);
  spi->begin(p.sclk, -1, p.mosi, p.cs);
  tft = new Adafruit_ST7735(spi, p.cs, p.dc, p.rst);
  tft->initR(INITR_BLACKTAB);
  tft->setRotation(0);
  tft->fillScreen(BG);
}

static void screenIdle(const String &status) {
  tft->fillScreen(BG);
  wrapped("ReBin", 36, 3, MINT);
  wrapped("waste sorting station", 70, 1, MUTED);
  wrapped(status, 100, 1, INK);
  wrapped("press BOOT to scan", 144, 1, DIM);
}

static void screenLooking() {
  tft->fillScreen(BG);
  wrapped("Looking...", 70, 2, INK);
}

static void screenResult(const String &title, const String &sub, const String &item, const String &src, uint32_t color) {
  tft->fillScreen(rgb565(color));
  int y = wrapped(title, 12, 2, ST77XX_WHITE);
  y = wrapped(sub, y + 4, 2, ST77XX_WHITE);
  wrapped(item, y + 8, 1, ST77XX_WHITE);
  // Where Gemini ran, along the bottom edge.
  tft->fillRect(0, 146, 128, 14, ST77XX_BLACK);
  wrapped(src, 149, 1, ST77XX_WHITE);
}
#else
static void screenIdle(const String &) {}
static void screenLooking() {}
static void screenResult(const String &, const String &, const String &, const String &, uint32_t) {}
#endif

// ---------------- Camera ----------------
static bool initCamera() {
  camera_config_t c = {};
  c.ledc_channel = LEDC_CHANNEL_0;
  c.ledc_timer = LEDC_TIMER_0;
  c.pin_d0 = Y2_GPIO_NUM; c.pin_d1 = Y3_GPIO_NUM; c.pin_d2 = Y4_GPIO_NUM; c.pin_d3 = Y5_GPIO_NUM;
  c.pin_d4 = Y6_GPIO_NUM; c.pin_d5 = Y7_GPIO_NUM; c.pin_d6 = Y8_GPIO_NUM; c.pin_d7 = Y9_GPIO_NUM;
  c.pin_xclk = XCLK_GPIO_NUM; c.pin_pclk = PCLK_GPIO_NUM; c.pin_vsync = VSYNC_GPIO_NUM;
  c.pin_href = HREF_GPIO_NUM; c.pin_sccb_sda = SIOD_GPIO_NUM; c.pin_sccb_scl = SIOC_GPIO_NUM;
  c.pin_pwdn = PWDN_GPIO_NUM; c.pin_reset = RESET_GPIO_NUM;
  c.xclk_freq_hz = 20000000;
  c.pixel_format = PIXFORMAT_JPEG;
  c.grab_mode = CAMERA_GRAB_LATEST;
  if (psramFound()) {
    c.frame_size = FRAMESIZE_VGA;   // 640x480: plenty for Nano, small over USB
    c.jpeg_quality = 12;
    c.fb_count = 2;
    c.fb_location = CAMERA_FB_IN_PSRAM;
  } else {
    c.frame_size = FRAMESIZE_QVGA;
    c.jpeg_quality = 14;
    c.fb_count = 1;
    c.fb_location = CAMERA_FB_IN_DRAM;
  }
  esp_err_t err = esp_camera_init(&c);
  if (err != ESP_OK) {
    logMsg(String("camera init failed 0x") + String(err, HEX));
    return false;
  }
  sensor_t *s = esp_camera_sensor_get();
  if (s) {
    switch (s->id.PID) {
      case OV2640_PID: sensorName = "OV2640"; break;
      case OV3660_PID: sensorName = "OV3660"; s->set_vflip(s, 1); s->set_brightness(s, 1); break;
      case OV5640_PID: sensorName = "OV5640"; break;
      default: sensorName = "unknown"; break;
    }
  }
  return true;
}

static void snapAndSend() {
  if (!camOk) { logMsg("no camera"); return; }
  screenLooking();
  led(0, 0, 40);
  // Drop a stale frame so the photo reflects what's in front of the lens right now.
  camera_fb_t *fb = esp_camera_fb_get();
  if (fb) esp_camera_fb_return(fb);
  fb = esp_camera_fb_get();
  if (!fb) { logMsg("capture failed"); led(0, 0, 0); return; }
#if STATUS_LED >= 0
  digitalWrite(STATUS_LED, LOW);
#endif
  sendJson(String("{\"evt\":\"jpeg\",\"len\":") + fb->len + "}");
  size_t sent = 0;
  while (sent < fb->len) {
    size_t n = Serial.write(fb->buf + sent, min((size_t)4096, fb->len - sent));
    if (n == 0) delay(1);
    sent += n;
  }
  Serial.flush();
  esp_camera_fb_return(fb);
#if STATUS_LED >= 0
  digitalWrite(STATUS_LED, HIGH);
#endif
}

// ---------------- Sound ----------------
static void tone_i2s(int freq, int ms) {
  const int rate = 16000;
  const int total = rate * ms / 1000;
  int16_t buf[256];
  int done = 0;
  while (done < total) {
    int n = min(256, total - done);
    for (int i = 0; i < n; i++) {
      float t = (float)(done + i) / rate;
      float env = min(1.0f, min((done + i) / 160.0f, (total - done - i) / 160.0f)); // click-free edges
      buf[i] = (int16_t)(sinf(2 * PI * freq * t) * 9000 * env);
    }
    i2s.write((uint8_t *)buf, n * sizeof(int16_t));
    done += n;
  }
}

static void playTones(const int *pairs, int count) {
  for (int i = 0; i + 1 < count; i += 2) {
    int f = pairs[i], ms = constrain(pairs[i + 1], 10, 1000);
    if (i2sOk) tone_i2s(f, ms);
#if BUZZER_PIN >= 0
    else { ledcWriteTone(BUZZER_PIN, f); delay(ms); ledcWriteTone(BUZZER_PIN, 0); }
#endif
    delay(30);
  }
}

// ---------------- Commands from Chrome ----------------
static void handleLine(const String &l) {
  JsonDocument doc;
  if (deserializeJson(doc, l)) return;
  String cmd = doc["cmd"] | "";
  if (cmd == "ping") {
    sendHello();
    screenIdle(camOk ? "connected to Chrome" : "connected - no camera!");
    led(0, 20, 0);
  } else if (cmd == "snap") {
    snapAndSend();
  } else if (cmd == "result") {
    const char *hex = doc["color"] | "#71717a";
    if (*hex == '#') hex++;
    uint32_t color = strtoul(hex, nullptr, 16);
    screenResult(doc["title"] | "", doc["sub"] | "", doc["item"] | "", doc["src"] | "", color);
    led(((color >> 16) & 0xFF) / 4, ((color >> 8) & 0xFF) / 4, (color & 0xFF) / 4);
    int vals[16], n = 0;
    for (int v : doc["tones"].as<JsonArrayConst>()) {
      if (n < 16) vals[n++] = v;
    }
    playTones(vals, n);
  }
#if HAS_TFT
  else if (cmd == "tftmap") {
    Preferences p;
    p.begin("rebin", false);
    p.putInt("tft", (doc["map"] | 0) == 1 ? 1 : 0);
    p.end();
    delay(50);
    ESP.restart();
  }
#endif
}

void setup() {
  Serial.setRxBufferSize(2048);
  Serial.begin(921600);
#if ARDUINO_USB_CDC_ON_BOOT
  Serial.setTxTimeoutMs(50);
#endif
  pinMode(SCAN_BUTTON, INPUT_PULLUP);
#if STATUS_LED >= 0
  pinMode(STATUS_LED, OUTPUT);
  digitalWrite(STATUS_LED, HIGH);
#endif
  led(20, 10, 0);
#if HAS_TFT
  setupScreen();
#endif
  camOk = initCamera();
#if SPK_I2S_DOUT >= 0
  i2s.setPins(SPK_I2S_BCLK, SPK_I2S_LRCK, SPK_I2S_DOUT);
  i2sOk = i2s.begin(I2S_MODE_STD, 16000, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO);
#endif
#if BUZZER_PIN >= 0
  ledcAttach(BUZZER_PIN, 2000, 8);
#endif
  sendHello();
  screenIdle(camOk ? "open ReBin in Chrome" : "camera not found");
  led(0, 0, 0);
  const int boot[] = {523, 90, 784, 120};
  playTones(boot, 4);
}

void loop() {
  // Button (debounced, falling edge) → photo goes straight to Chrome.
  static int last = HIGH;
  static uint32_t lastChange = 0;
  int now = digitalRead(SCAN_BUTTON);
  if (now != last && millis() - lastChange > 40) {
    lastChange = millis();
    last = now;
    if (now == LOW) {
      sendJson("{\"evt\":\"button\"}");
      snapAndSend();
    }
  }

  while (Serial.available()) {
    char ch = (char)Serial.read();
    if (ch == '\n') { handleLine(line); line = ""; }
    else if (line.length() < 1024) line += ch;
  }
  delay(2);
}
