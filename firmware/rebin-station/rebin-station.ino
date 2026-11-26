// ReBin camera firmware (ESP32-S3).
// Mounted above a bin, it streams what it sees over USB to the ReBin station page in Chrome, which notices
// each item that lands in the bin and asks Gemini (on-device first) which stream it belongs to. The page
// then tells this board what to show on its screen and which tones to play.
//
// USB protocol: newline-delimited JSON + raw JPEG payloads (see web/src/serial.ts).
//   board → Chrome: {"evt":"hello",...}  {"evt":"button"}  {"evt":"log","msg":"..."}
//                   {"evt":"jpeg","len":N,"why":"stream|snap|button"}\n<N bytes>
//   Chrome → board: {"cmd":"ping"}  {"cmd":"snap"}  {"cmd":"stream","fps":3}  (0 stops)
//                   {"cmd":"show","bg":"#rrggbb","title":"..","big":"..","sub":"..","foot":"..","tones":[f,ms,..]}
//                   {"cmd":"tftmap","map":0|1}  {"cmd":"tfttab","tab":0|1|2}  (screen wiring / variant, restarts)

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
static uint32_t streamEveryMs = 0;   // 0 = not streaming
static uint32_t lastFrameAt = 0;
static int failedFrames = 0;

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

static uint32_t parseColor(const char *hex) {
  if (*hex == '#') hex++;
  return strtoul(hex, nullptr, 16);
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
static const uint8_t TFT_TABS[3] = {INITR_BLACKTAB, INITR_GREENTAB, INITR_REDTAB};
static Adafruit_ST7735 *tft = nullptr;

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
static int wrapped(String s, int y, uint8_t size, uint16_t color, int maxY = 156) {
  s = ascii(s);
  s.trim();
  const int perLine = 128 / (6 * size);
  tft->setTextSize(size);
  tft->setTextColor(color);
  while (s.length() && y + 8 * size <= maxY) {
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

static int savedInt(const char *key, int fallback) {
  Preferences p;
  int v = -1;
  if (p.begin("rebin", true)) { v = p.getInt(key, -1); p.end(); }
  // On the AI Explorer, fall back to the wiring PureStrings found working on this same board.
  if (v < 0 && strcmp(key, "tft") == 0 && p.begin("purestrings", true)) { v = p.getInt("tft", -1); p.end(); }
  return v < 0 ? fallback : v;
}

static void saveInt(const char *key, int v) {
  Preferences p;
  p.begin("rebin", false);
  p.putInt(key, v);
  p.end();
}

static void setupScreen() {
  const TftPins &p = TFT_MAPS[savedInt("tft", 0) == 1 ? 1 : 0];
  if (p.bl >= 0) {
    pinMode(p.bl, OUTPUT);
    digitalWrite(p.bl, HIGH);
  }
  SPIClass *spi = new SPIClass(FSPI);
  spi->begin(p.sclk, -1, p.mosi, p.cs);
  tft = new Adafruit_ST7735(spi, p.cs, p.dc, p.rst);
  tft->initR(TFT_TABS[constrain(savedInt("tab", 0), 0, 2)]);
  tft->setRotation(0);
  tft->fillScreen(ST77XX_BLACK);
}

// Title bar, a big line, a smaller line and a footer bar, on a background colour chosen by the page.
static void screenShow(uint32_t bg, const String &title, const String &big, const String &sub, const String &foot) {
  const uint16_t back = rgb565(bg);
  tft->fillScreen(back);
  wrapped(title, 8, 1, ST77XX_WHITE);
  tft->drawFastHLine(10, 22, 108, ST77XX_WHITE);
  const String b = ascii(big);
  const uint8_t size = b.length() <= 6 ? 3 : 2;
  int y = wrapped(b, 34, size, ST77XX_WHITE, 128);
  wrapped(sub, y + 4, 1, ST77XX_WHITE, 142);
  if (foot.length()) {
    tft->fillRect(0, 146, 128, 14, ST77XX_BLACK);
    wrapped(foot, 149, 1, ST77XX_WHITE);
  }
}
#else
static void screenShow(uint32_t, const String &, const String &, const String &, const String &) {}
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
    // Buffers sized for 1024x768 (the photo we classify); the stream then runs at 640x480.
    c.frame_size = FRAMESIZE_XGA;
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
    if (psramFound()) s->set_framesize(s, FRAMESIZE_VGA);
    switch (s->id.PID) {
      case OV2640_PID: sensorName = "OV2640"; break;
      case OV3660_PID: sensorName = "OV3660"; s->set_vflip(s, 1); s->set_brightness(s, 1); break;
      case OV5640_PID: sensorName = "OV5640"; s->set_vflip(s, 1); break;
      default: sensorName = "unknown"; break;
    }
  }
  return true;
}

// Sends one frame. Gives up on a frame if Chrome stops reading (tab closed), and stops streaming after a
// few, so the board doesn't spend its life blocked on USB.
static bool sendFrame(const char *why) {
  if (!camOk) { logMsg("no camera"); return false; }
  const bool still = strcmp(why, "stream") != 0;
  sensor_t *s = esp_camera_sensor_get();
  // A photo to classify: switch to 1024x768 and drop the frames still in the old size, so it shows the
  // scene now at full detail. The stream switches back to 640x480 afterwards.
  const bool hires = still && psramFound() && s;
  if (hires) s->set_framesize(s, FRAMESIZE_XGA);
  camera_fb_t *fb = nullptr;
  for (int i = 0; i < (still ? 3 : 1); i++) {
    if (fb) esp_camera_fb_return(fb);
    fb = esp_camera_fb_get();
  }
  if (hires) s->set_framesize(s, FRAMESIZE_VGA);
  if (!fb) { logMsg("capture failed"); return false; }
  const size_t len = fb->len;
  sendJson(String("{\"evt\":\"jpeg\",\"len\":") + len + ",\"why\":\"" + why + "\"}");
  size_t sent = 0;
  uint32_t lastProgress = millis();
  while (sent < len && millis() - lastProgress < 300) {
    size_t n = Serial.write(fb->buf + sent, min((size_t)4096, len - sent));
    if (n) { sent += n; lastProgress = millis(); }
    else delay(1);
  }
  esp_camera_fb_return(fb);
  if (sent < len) {
    if (++failedFrames >= 3) streamEveryMs = 0;
    return false;
  }
  failedFrames = 0;
  return true;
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
      buf[i] = freq > 0 ? (int16_t)(sinf(2 * PI * freq * t) * 9000 * env) : 0;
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
    failedFrames = 0;
    sendHello();
  } else if (cmd == "snap") {
    sendFrame("snap");
  } else if (cmd == "stream") {
    int fps = constrain((int)(doc["fps"] | 0), 0, 10);
    streamEveryMs = fps ? 1000 / fps : 0;
    failedFrames = 0;
  } else if (cmd == "show") {
    uint32_t bg = parseColor(doc["bg"] | "#10151a");
    screenShow(bg, doc["title"] | "", doc["big"] | "", doc["sub"] | "", doc["foot"] | "");
    bool dark = ((bg >> 16) & 0xFF) + ((bg >> 8) & 0xFF) + (bg & 0xFF) < 120;
    if (dark) led(0, 0, 0);
    else led(((bg >> 16) & 0xFF) / 4, ((bg >> 8) & 0xFF) / 4, (bg & 0xFF) / 4);
    int vals[16], n = 0;
    for (int v : doc["tones"].as<JsonArrayConst>()) {
      if (n < 16) vals[n++] = v;
    }
    playTones(vals, n);
  }
#if HAS_TFT
  else if (cmd == "tftmap" || cmd == "tfttab") {
    if (cmd == "tftmap") saveInt("tft", (doc["map"] | 0) == 1 ? 1 : 0);
    else saveInt("tab", constrain((int)(doc["tab"] | 0), 0, 2));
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
  screenShow(0x10151a, "REBIN", "starting", "", "");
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
  screenShow(0x10151a, "REBIN", camOk ? "ready" : "no camera", camOk ? "open ReBin in Chrome" : "check the ribbon", "");
  led(0, 0, 0);
  const int boot[] = {523, 90, 784, 120};
  playTones(boot, 4);
}

void loop() {
  // Button (debounced, falling edge) → a photo of the whole bin, classified as is.
  static int last = HIGH;
  static uint32_t lastChange = 0;
  int now = digitalRead(SCAN_BUTTON);
  if (now != last && millis() - lastChange > 40) {
    lastChange = millis();
    last = now;
    if (now == LOW) {
      sendJson("{\"evt\":\"button\"}");
      sendFrame("button");
    }
  }

  if (streamEveryMs && millis() - lastFrameAt >= streamEveryMs) {
    lastFrameAt = millis();
    sendFrame("stream");
  }

  while (Serial.available()) {
    char ch = (char)Serial.read();
    if (ch == '\n') { handleLine(line); line = ""; }
    else if (line.length() < 1024) line += ch;
  }
  delay(2);
}
