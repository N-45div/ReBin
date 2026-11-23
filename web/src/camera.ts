// Webcam / phone camera / file-upload capture → base64 JPEG.
// Used when no ESP32 is attached (judges' laptops, the J7 display page).

export async function startCamera(video: HTMLVideoElement, facing: "user" | "environment" = "environment") {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: facing, width: { ideal: 640 }, height: { ideal: 480 } },
    audio: false,
  });
  video.srcObject = stream;
  await video.play();
  return () => stream.getTracks().forEach((t) => t.stop());
}

export function captureJpeg(video: HTMLVideoElement, maxW = 640): string {
  const scale = Math.min(1, maxW / (video.videoWidth || maxW));
  const c = document.createElement("canvas");
  c.width = Math.round((video.videoWidth || maxW) * scale);
  c.height = Math.round((video.videoHeight || 480) * scale);
  c.getContext("2d")!.drawImage(video, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.85).split(",")[1];
}

// Re-encode any image file as a ≤640px JPEG (on-device Nano accepts JPEG/PNG only).
export async function fileToJpeg(file: File, maxW = 640): Promise<string> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxW / bmp.width);
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.85).split(",")[1];
}

export function speak(text: string) {
  if (!("speechSynthesis" in window) || !text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-IN";
  u.rate = 1.02;
  speechSynthesis.speak(u);
}
