// ReBin station firmware (ESP32-S3).
// The board is the station's eyes and voice: it captures a JPEG when the button is
// pressed (or when Chrome asks), streams it over USB to the ReBin web app, and plays
// a chime for the bin category that Gemini (on-device or cloud) picked.
//
// USB protocol: newline-delimited JSON + raw JPEG payloads (see web/src/serial.ts).
//   board → Chrome: {"evt":"hello",...}  {"evt":"button"}  {"evt":"jpeg","len":N}\n<N bytes>
//   Chrome → board: {"cmd":"ping"}  {"cmd":"snap"}  {"cmd":"result","cat":"...","tones":[f,ms,...]}

#include <Arduino.h>
#include "esp_camera.h"
#include "ESP_I2S.h"
#include "board_config.h"

static bool camOk = false;
static bool i2sOk = false;
static I2SClass i2s;
static String line;

static void sendJson(const String &s) {
  Serial.print(s);
  Serial.print('\n');
}

static void logMsg(const String &m) {
  String esc = m;
  esc.replace("\"", "'");
  sendJson("{\"evt\":\"log\",\"msg\":\"" + esc + "\"}");
}

static void sendHello() {
  sendJson(String("{\"evt\":\"hello\",\"board\":\"") + BOARD_NAME + "\",\"cam\":" + (camOk ? "true" : "false") +
           ",\"spk\":" + ((i2sOk || BUZZER_PIN >= 0) ? "true" : "false") + ",\"psram\":" +
           (psramFound() ? "true" : "false") + "}");
}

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
    c.frame_size = FRAMESIZE_VGA;   // 640x480 — plenty for Nano, small over USB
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
  if (s && s->id.PID == OV3660_PID) { s->set_vflip(s, 1); s->set_brightness(s, 1); }
  return true;
}

static void snapAndSend() {
  if (!camOk) { logMsg("no camera"); return; }
  // Drop a stale frame so the photo reflects what's in front of the lens right now.
  camera_fb_t *fb = esp_camera_fb_get();
  if (fb) esp_camera_fb_return(fb);
  fb = esp_camera_fb_get();
  if (!fb) { logMsg("capture failed"); return; }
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

// Minimal parsing — the host only ever sends three small, fixed-shape messages.
static void handleLine(const String &l) {
  if (l.indexOf("\"cmd\":\"ping\"") >= 0) {
    sendHello();
  } else if (l.indexOf("\"cmd\":\"snap\"") >= 0) {
    snapAndSend();
  } else if (l.indexOf("\"cmd\":\"result\"") >= 0) {
    int a = l.indexOf("\"tones\":[");
    if (a < 0) return;
    a += 9;
    int b = l.indexOf(']', a);
    int vals[16], n = 0;
    String arr = l.substring(a, b);
    while (arr.length() && n < 16) {
      int comma = arr.indexOf(',');
      vals[n++] = (comma < 0 ? arr : arr.substring(0, comma)).toInt();
      if (comma < 0) break;
      arr = arr.substring(comma + 1);
    }
    playTones(vals, n);
  }
}

void setup() {
  Serial.setRxBufferSize(1024);
  Serial.begin(921600);
#if ARDUINO_USB_CDC_ON_BOOT
  Serial.setTxTimeoutMs(50);
#endif
  pinMode(SCAN_BUTTON, INPUT_PULLUP);
#if STATUS_LED >= 0
  pinMode(STATUS_LED, OUTPUT);
  digitalWrite(STATUS_LED, HIGH);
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
    else if (line.length() < 512) line += ch;
  }
  delay(2);
}
