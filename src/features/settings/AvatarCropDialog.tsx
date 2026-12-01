import * as React from 'react';
import { Minus, Plus } from 'lucide-react';
import { Button, Dialog, DialogContent, DialogFooter, RangeSlider } from '@/components/ui';

const VIEW = 280;     // on-screen crop square (px)
const OUT = 512;      // exported avatar (px)

/**
 * Avatar "Change": pan (drag / arrow keys) and zoom the photo under a circular mask,
 * then export the circle's bounding square as a 512px JPEG. Avatars always render round.
 */
export function AvatarCropDialog({ file, onCancel, onConfirm, saving }: {
  file: File | null; onCancel: () => void; onConfirm: (blob: Blob) => void; saving?: boolean;
}) {
  const [img, setImg] = React.useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = React.useState(1);
  const [off, setOff] = React.useState({ x: 0, y: 0 });
  const drag = React.useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  React.useEffect(() => {
    if (!file) { setImg(null); return; }
    const url = URL.createObjectURL(file);
    const i = new Image();
    i.onload = () => {
      const b = Math.max(VIEW / i.naturalWidth, VIEW / i.naturalHeight);
      setImg(i); setZoom(1); setOff({ x: (VIEW - i.naturalWidth * b) / 2, y: (VIEW - i.naturalHeight * b) / 2 });
    };
    i.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // the image always covers the circle: base scale = cover, user zoom on top
  const base = img ? Math.max(VIEW / img.naturalWidth, VIEW / img.naturalHeight) : 1;
  const scale = base * zoom;
  const w = img ? img.naturalWidth * scale : VIEW, h = img ? img.naturalHeight * scale : VIEW;
  const clamp = React.useCallback((o: { x: number; y: number }) => ({
    x: Math.min(0, Math.max(VIEW - w, o.x)), y: Math.min(0, Math.max(VIEW - h, o.y)),
  }), [w, h]);

  const setZoomAround = (z: number) => {
    const nz = Math.min(3, Math.max(1, z));
    // zoom around the centre of the circle
    const k = nz / zoom, c = VIEW / 2;
    setZoom(nz);
    setOff((o) => ({ x: c - (c - o.x) * k, y: c - (c - o.y) * k }));
  };
  React.useEffect(() => { setOff((o) => clamp(o)); }, [zoom, clamp]);

  async function confirm() {
    if (!img) return;
    const canvas = document.createElement('canvas');
    canvas.width = OUT; canvas.height = OUT;
    const ctx = canvas.getContext('2d')!;
    const r = OUT / VIEW;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, OUT, OUT);
    ctx.drawImage(img, off.x * r, off.y * r, w * r, h * r);
    canvas.toBlob((b) => b && onConfirm(b), 'image/jpeg', 0.9);
  }

  return (
    <Dialog open={!!file} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent title="Crop your photo" subtitle="Drag to reposition. Use the slider to zoom." size="sm">
        <div className="flex flex-col items-center gap-5 px-6 pb-2 pt-4">
          <div role="application" aria-label="Photo position. Use arrow keys to move, plus and minus to zoom." tabIndex={0}
            className="relative cursor-grab touch-none select-none overflow-hidden rounded-[12px] bg-surface-muted active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            style={{ width: VIEW, height: VIEW }}
            onPointerDown={(e) => { (e.target as Element).setPointerCapture?.(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, ox: off.x, oy: off.y }; }}
            onPointerMove={(e) => { const d = drag.current; if (d) setOff(clamp({ x: d.ox + e.clientX - d.x, y: d.oy + e.clientY - d.y })); }}
            onPointerUp={() => { drag.current = null; }}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 20 : 6;
              const mv: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
              if (mv[e.key]) { e.preventDefault(); setOff((o) => clamp({ x: o.x + mv[e.key][0], y: o.y + mv[e.key][1] })); }
              if (e.key === '+' || e.key === '=') setZoomAround(zoom + 0.1);
              if (e.key === '-') setZoomAround(zoom - 0.1);
            }}>
            {img && <img src={img.src} alt="" draggable={false} className="pointer-events-none absolute max-w-none"
              style={{ left: off.x, top: off.y, width: w, height: h }} />}
            {/* circular mask */}
            <div aria-hidden className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_9999px_rgba(255,255,255,0.72)] ring-1 ring-white" />
          </div>
          <div className="flex w-full max-w-[280px] items-center gap-3">
            <button type="button" aria-label="Zoom out" onClick={() => setZoomAround(zoom - 0.2)}
              className="grid h-9 w-9 place-items-center rounded-full text-ink hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"><Minus className="h-4 w-4" /></button>
            <RangeSlider aria-label="Zoom" min={1} max={3} step={0.01} value={[zoom]} onValueChange={([z]) => setZoomAround(z)} />
            <button type="button" aria-label="Zoom in" onClick={() => setZoomAround(zoom + 0.2)}
              className="grid h-9 w-9 place-items-center rounded-full text-ink hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"><Plus className="h-4 w-4" /></button>
          </div>
        </div>
        <DialogFooter>
          <Button variant="link" size="none" className="min-h-[44px] px-2" onClick={onCancel}>Cancel</Button>
          <Button size="lg" loading={saving} disabled={!img} onClick={confirm}>Save photo</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
