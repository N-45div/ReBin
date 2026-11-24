// ESP32 ↔ Chrome over USB using the Web Serial API (no WiFi, no server, works offline).
//
// Protocol (newline-delimited JSON, plus raw JPEG payloads):
//   ESP32 → browser:  {"evt":"hello","board":"...","cam":true,"sensor":"OV2640","spk":true,"screen":true}
//                     {"evt":"button"}                 user pressed the station button
//                     {"evt":"jpeg","len":12345,"why":"stream|snap|button"}\n<12345 raw bytes>
//                     {"evt":"log","msg":"..."}
//   browser → ESP32:  {"cmd":"ping"}
//                     {"cmd":"stream","fps":3}         live frames for drop detection (0 stops)
//                     {"cmd":"snap"}                   take a photo now
//                     {"cmd":"show","bg":"#2563eb","title":"...","big":"...","sub":"...","foot":"...","tones":[...]}
// Non-JSON lines (boot logs etc.) are ignored.

export type FrameReason = "stream" | "snap" | "button";

export type StationEvent =
  | { evt: "hello"; board?: string; cam?: boolean; sensor?: string; spk?: boolean; screen?: boolean; psram?: boolean }
  | { evt: "button" }
  | { evt: "log"; msg: string }
  | { evt: "jpeg"; jpeg: Uint8Array; why: FrameReason };

type Listener = (e: StationEvent) => void;

export class Station {
  private port: any = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private listeners: Listener[] = [];
  private buf = new Uint8Array(0);
  private pendingJpeg = 0;
  private pendingWhy: FrameReason = "snap";
  connected = false;

  static supported() { return "serial" in navigator; }

  on(fn: Listener) { this.listeners.push(fn); }
  private emit(e: StationEvent) { this.listeners.forEach((l) => l(e)); }

  async connect() {
    const serial = (navigator as any).serial;
    // Espressif native USB (ESP32-S3/C3/C6) and common USB-UART bridges.
    this.port = await serial.requestPort({
      filters: [{ usbVendorId: 0x303a }, { usbVendorId: 0x10c4 }, { usbVendorId: 0x1a86 }],
    });
    await this.port.open({ baudRate: 921600, bufferSize: 1 << 16 });
    this.connected = true;
    this.readLoop();
    await this.send({ cmd: "ping" });
  }

  async disconnect() {
    this.connected = false;
    try { await this.reader?.cancel(); } catch {}
    try { await this.port?.close(); } catch {}
  }

  async send(obj: object) {
    if (!this.port?.writable) return;
    const w = this.port.writable.getWriter();
    try { await w.write(new TextEncoder().encode(JSON.stringify(obj) + "\n")); }
    finally { w.releaseLock(); }
  }

  private async readLoop() {
    while (this.connected && this.port?.readable) {
      this.reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader!.read();
          if (done) break;
          if (value) this.ingest(value);
        }
      } catch (e) {
        console.warn("serial read error", e);
      } finally {
        this.reader?.releaseLock();
      }
    }
  }

  private ingest(chunk: Uint8Array) {
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf); merged.set(chunk, this.buf.length);
    this.buf = merged;

    for (;;) {
      if (this.pendingJpeg > 0) {
        if (this.buf.length < this.pendingJpeg) return;
        const jpeg = this.buf.slice(0, this.pendingJpeg);
        this.buf = this.buf.slice(this.pendingJpeg);
        this.pendingJpeg = 0;
        this.emit({ evt: "jpeg", jpeg, why: this.pendingWhy });
        continue;
      }
      const nl = this.buf.indexOf(10);
      if (nl < 0) {
        if (this.buf.length > 8192) this.buf = new Uint8Array(0); // garbage guard
        return;
      }
      const line = new TextDecoder().decode(this.buf.slice(0, nl)).trim();
      this.buf = this.buf.slice(nl + 1);
      // After a frame cut short, a header can arrive glued to leftover image bytes: find the real one.
      const evtAt = line.lastIndexOf('{"evt"');
      const start = evtAt >= 0 ? evtAt : line.indexOf("{");
      if (start < 0) continue;
      let msg: any;
      try { msg = JSON.parse(line.slice(start)); } catch { continue; }
      if (msg.evt === "jpeg" && Number(msg.len) > 0) {
        this.pendingJpeg = Number(msg.len);
        this.pendingWhy = msg.why === "stream" || msg.why === "button" ? msg.why : "snap";
      } else if (msg.evt) this.emit(msg);
    }
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
