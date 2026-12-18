import { useState } from 'react';
import { Camera, Info, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { dateTime } from '../lib/format';
import { Badge, Button, EmptyState, ErrorState, Modal, Notice, Spinner } from './ui';
import { CameraCapture, type CapturedPhoto } from './CameraCapture';

interface Photo {
  id: string;
  url: string | null;
  caption: string | null;
  created_at: string;
  is_demo?: boolean;
}
export interface RenterPhotoData {
  booking: { id: string; status: string };
  max_per_phase: number;
  can_upload: { pickup: boolean; return: boolean };
  blockers: { pickup: string | null; return: string | null } | null;
  pickup: Photo[];
  return: Photo[];
}

type Phase = 'pickup' | 'return';
const LABEL: Record<Phase, string> = { pickup: 'At pickup', return: 'At return' };

export function PhotoStrip({ photos, empty }: { photos: Photo[]; empty: string }) {
  const [zoom, setZoom] = useState<Photo | null>(null);
  if (!photos.length) return <p className="py-4 text-center text-sm text-slate-400">{empty}</p>;
  return (
    <>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {photos.map((p) => (
          <button key={p.id} type="button" onClick={() => setZoom(p)} className="text-left">
            {p.url ? <img src={p.url} alt={p.caption ?? 'Renter photo'} className="aspect-square w-full rounded-lg object-cover ring-1 ring-slate-200" loading="lazy" /> : <div className="aspect-square rounded-lg bg-slate-100" />}
            <span className="mt-0.5 block truncate text-[11px] text-slate-500">{p.caption || dateTime(p.created_at)}</span>
          </button>
        ))}
      </div>
      {zoom && (
        <Modal open onClose={() => setZoom(null)} title={zoom.caption || 'Renter photo'} wide>
          {zoom.url && <img src={zoom.url} alt="" className="w-full rounded-lg" />}
          <p className="mt-2 text-xs text-slate-500">Uploaded {dateTime(zoom.created_at)} — timestamp set by the server, not the phone.</p>
        </Modal>
      )}
    </>
  );
}

/** Pickup + return photos taken by the renter. Upload controls appear only for the renter, when allowed. */
export function RenterPhotos({ bookingId, compact, onChanged }: { bookingId: string; compact?: boolean; onChanged?: () => void }) {
  const { data, error, loading, reload } = useAsync(() => api.get<RenterPhotoData>(`/bookings/${bookingId}/renter-photos`), [bookingId]);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (loading && !data) return <Spinner text="Loading photos…" />;
  if (error && !data) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;

  const upload = async (photos: CapturedPhoto[]) => {
    if (!phase) return;
    setUploading(true);
    setUploadError(null);
    try {
      // The server accepts up to 6 files per request.
      for (let i = 0; i < photos.length; i += 6) {
        const chunk = photos.slice(i, i + 6);
        await api.upload(`/bookings/${bookingId}/renter-photos/${phase}`, chunk.map((p) => p.file), chunk.map((p) => p.caption));
      }
      setDone(`${photos.length} ${phase} photo(s) saved. The shop can now see them.`);
      setPhase(null);
      await reload();
      onChanged?.();
    } catch (e) {
      setUploadError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const isRenter = data.blockers !== null;
  return (
    <div className="space-y-4">
      {!compact && isRenter && (
        <Notice>
          <span className="flex gap-2">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
            Photos you take at pickup and return are your own evidence. They are time-stamped by the server and shown to the shop and in any dispute.
          </span>
        </Notice>
      )}
      {done && <Notice tone="success">{done}</Notice>}
      {(['pickup', 'return'] as Phase[]).map((p) => (
        <section key={p}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h4 className="flex items-center gap-2 text-sm font-semibold text-navy-900">
              {LABEL[p]} <Badge value={data[p].length ? 'retained' : 'pending'}>{data[p].length}/{data.max_per_phase}</Badge>
            </h4>
            {isRenter && data.can_upload[p] && (
              <Button size="sm" variant="teal" onClick={() => { setDone(null); setUploadError(null); setPhase(p); }}>
                <Camera className="h-4 w-4" /> {data[p].length ? 'Add more' : `Take ${p} photos`}
              </Button>
            )}
          </div>
          {isRenter && !data.can_upload[p] && data.blockers?.[p] && (
            <p className="mb-2 flex items-start gap-1.5 text-xs text-slate-500"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />{data.blockers[p]}</p>
          )}
          <PhotoStrip photos={data[p]} empty={isRenter ? 'No photos yet.' : 'The renter did not add photos for this step.'} />
        </section>
      ))}
      {!isRenter && !data.pickup.length && !data.return.length && compact && <EmptyState title="No renter photos" />}
      {phase && (
        <Modal open onClose={() => !uploading && setPhase(null)} title={`${LABEL[phase]} photos`} wide>
          {uploadError && <div className="mb-3"><ErrorState message={uploadError} /></div>}
          <CameraCapture
            maxPhotos={data.max_per_phase - data[phase].length}
            uploading={uploading}
            onUpload={upload}
            hint={phase === 'pickup' ? 'Photograph every side, any existing scratches or dents, the screen and all accessories before you take the item away.' : 'Photograph the item from the same angles as at pickup, so the shop can compare.'}
          />
        </Modal>
      )}
    </div>
  );
}
