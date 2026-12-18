import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, ImagePlus, RefreshCw, Trash2, Upload } from 'lucide-react';
import { Button, ErrorState, Input, Notice } from './ui';

export interface CapturedPhoto {
  id: string;
  file: File;
  url: string;
  caption: string;
}

const MAX_EDGE = 2000; // px — keeps photos well under the 8 MB upload limit
const MAX_BYTES = 8 * 1024 * 1024;

/** Draws an image/video frame into a canvas, scaled down to MAX_EDGE, and returns a JPEG file. */
function toJpeg(source: CanvasImageSource, w: number, h: number, name: string): Promise<File> {
  const scale = Math.min(1, MAX_EDGE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(new File([blob], name, { type: 'image/jpeg' })) : reject(new Error('Could not process photo'))), 'image/jpeg', 0.85),
  );
}

async function shrinkFile(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) throw new Error(`"${file.name}" is not an image.`);
  try {
    const bmp = await createImageBitmap(file);
    const out = await toJpeg(bmp, bmp.width, bmp.height, file.name.replace(/\.\w+$/, '') + '.jpg');
    bmp.close();
    return out;
  } catch {
    if (file.size > MAX_BYTES) throw new Error(`"${file.name}" is larger than 8 MB and could not be resized.`);
    return file; // e.g. a format the browser cannot decode — the server validates it
  }
}

function cameraErrorMessage(err: unknown): string {
  const name = (err as DOMException)?.name;
  if (!window.isSecureContext) return 'The camera only works on https:// or http://localhost. Use "Choose from device" instead.';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Camera permission was denied. Allow camera access in the browser (the camera icon in the address bar), or use "Choose from device".';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this device. Use "Choose from device".';
  if (name === 'NotReadableError') return 'The camera is being used by another app. Close it and try again, or use "Choose from device".';
  return `Could not start the camera (${name || 'unknown error'}). Use "Choose from device".`;
}

/**
 * Live camera capture with a file-picker fallback.
 * Photos are kept locally until the user presses Upload, so nothing is sent by accident.
 */
export function CameraCapture({ maxPhotos, onUpload, uploading, hint }: { maxPhotos: number; onUpload: (photos: CapturedPhoto[]) => Promise<void>; uploading: boolean; hint?: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');
  const [cameraOn, setCameraOn] = useState(false);
  const [starting, setStarting] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  const remaining = maxPhotos - photos.length;

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraOn(false);
  }, []);

  const start = useCallback(
    async (mode: 'environment' | 'user') => {
      setCameraError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(cameraErrorMessage(new DOMException('', 'NotFoundError')));
        return;
      }
      setStarting(true);
      stop();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: mode }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        setCameraOn(true);
      } catch (err) {
        setCameraError(cameraErrorMessage(err));
      } finally {
        setStarting(false);
      }
    },
    [stop],
  );

  // Always release the camera when the component closes.
  useEffect(() => stop, [stop]);

  const add = (files: File[]) => {
    const room = maxPhotos - photos.length;
    if (files.length > room) setError(`Only ${room} more photo(s) can be added for this step.`);
    const next = files.slice(0, Math.max(0, room)).map((file) => ({ id: crypto.randomUUID(), file, url: URL.createObjectURL(file), caption: '' }));
    setPhotos((p) => [...p, ...next]);
  };

  const capture = async () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    setError(null);
    if (remaining <= 0) return setError(`You can add up to ${maxPhotos} photos for this step.`);
    try {
      const file = await toJpeg(v, v.videoWidth, v.videoHeight, `photo-${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`);
      setFlash(true);
      setTimeout(() => setFlash(false), 150);
      add([file]);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const fromDevice = async (list: FileList | null) => {
    setError(null);
    try {
      add(await Promise.all(Array.from(list ?? []).map(shrinkFile)));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="space-y-4">
      {hint && <Notice>{hint}</Notice>}
      <div className="relative overflow-hidden rounded-xl bg-slate-900">
        <video ref={videoRef} playsInline muted className={cameraOn ? 'aspect-[4/3] w-full object-cover' : 'hidden'} />
        {flash && <div className="absolute inset-0 bg-white/70" />}
        {!cameraOn && (
          <div className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-3 p-6 text-center text-slate-300">
            <Camera className="h-10 w-10" />
            <p className="text-sm">Use your camera to photograph the item from every side, close-ups of any marks, the screen and the accessories.</p>
            <Button variant="teal" loading={starting} onClick={() => void start(facing)}>
              <Camera className="h-4 w-4" /> Open camera
            </Button>
          </div>
        )}
        {cameraOn && (
          <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-6 bg-gradient-to-t from-black/60 to-transparent p-4">
            <button
              type="button"
              aria-label="Switch camera"
              className="rounded-full bg-white/20 p-3 text-white hover:bg-white/30"
              onClick={() => {
                const next = facing === 'environment' ? 'user' : 'environment';
                setFacing(next);
                void start(next);
              }}
            >
              <RefreshCw className="h-5 w-5" />
            </button>
            <button type="button" aria-label="Take photo" disabled={remaining <= 0} onClick={() => void capture()} className="h-16 w-16 rounded-full border-4 border-white bg-white/30 hover:bg-white/50 disabled:opacity-40" />
            <button type="button" className="rounded-full bg-white/20 px-3 py-2 text-xs font-medium text-white hover:bg-white/30" onClick={stop}>
              Close
            </button>
          </div>
        )}
      </div>
      {cameraError && <ErrorState message={cameraError} />}
      {error && <ErrorState message={error} />}

      <div className="flex flex-wrap items-center gap-2">
        <input ref={fileRef} type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => { void fromDevice(e.target.files); e.target.value = ''; }} />
        <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()} disabled={remaining <= 0}>
          <ImagePlus className="h-4 w-4" /> Choose from device
        </Button>
        <span className="text-xs text-slate-500">{photos.length}/{maxPhotos} photos</span>
      </div>

      {photos.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {photos.map((p) => (
            <li key={p.id} className="overflow-hidden rounded-lg border border-slate-200 bg-white">
              <div className="relative">
                <img src={p.url} alt="Captured" className="aspect-[4/3] w-full object-cover" />
                <button type="button" aria-label="Remove photo" className="absolute right-1 top-1 rounded-full bg-black/60 p-1.5 text-white" onClick={() => { URL.revokeObjectURL(p.url); setPhotos((all) => all.filter((x) => x.id !== p.id)); }}>
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <Input className="rounded-none border-0 border-t text-xs" placeholder="What does this show? (optional)" maxLength={300} value={p.caption} onChange={(e) => setPhotos((all) => all.map((x) => (x.id === p.id ? { ...x, caption: e.target.value } : x)))} />
            </li>
          ))}
        </ul>
      )}

      <div className="flex justify-end border-t border-slate-100 pt-3">
        <Button
          variant="teal"
          disabled={!photos.length}
          loading={uploading}
          onClick={async () => {
            stop();
            await onUpload(photos);
            photos.forEach((p) => URL.revokeObjectURL(p.url));
            setPhotos([]);
          }}
        >
          <Upload className="h-4 w-4" /> Upload {photos.length || ''} photo{photos.length === 1 ? '' : 's'}
        </Button>
      </div>
    </div>
  );
}
