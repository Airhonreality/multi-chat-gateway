"use client";

import { useState } from "react";
import { mediaUrlFor } from "@/lib/history/media-keys";
import { formatBytes } from "@/lib/history/progress";
import type { MessageMediaView } from "@/lib/history/view-types";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * Render de un medio dentro de una burbuja. Las URLs son /api/media/<key> (redirección firmada).
 * Sin `objectKey` o con `unavailableReason`, muestra "No disponible en WhatsApp" con el motivo.
 */
export function MessageMedia({ media }: { media: MessageMediaView }) {
  if (media.unavailableReason !== null || media.objectKey === null) {
    return <UnavailableMedia reason={media.unavailableReason} />;
  }
  const src = mediaUrlFor(media.objectKey);

  switch (media.kind) {
    case "image":
      return <ImageMedia src={src} alt={strings.media.imageAlt} />;
    case "sticker":
      return (
        <img
          src={src}
          alt={strings.media.stickerAlt}
          loading="lazy"
          className="h-24 w-24 rounded-md object-contain"
        />
      );
    case "audio": {
      const label = media.voiceNote ? strings.media.voiceNote : strings.media.audio;
      return (
        <audio controls preload="none" src={src} aria-label={label} className="w-full max-w-xs">
          {strings.media.unavailableDefault}
        </audio>
      );
    }
    case "video":
      return (
        <video
          controls
          preload="metadata"
          src={src}
          aria-label={strings.media.video}
          className="max-h-80 w-full max-w-sm rounded-md"
        >
          {strings.media.unavailableDefault}
        </video>
      );
    case "document":
      return <DocumentMedia src={src} fileName={media.fileName} fileSize={media.fileSize} />;
  }
}

function UnavailableMedia({ reason }: { reason: string | null }) {
  return (
    <p
      role="note"
      aria-label={strings.media.unavailableLabel}
      className="flex items-start gap-2 rounded-md border border-border px-3 py-2 text-sm"
    >
      <svg className="mt-0.5 h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <path d="M12 8v4M12 16h.01" />
      </svg>
      <span className="min-w-0">
        <span className="block font-medium">{strings.media.unavailable}</span>
        <span className="block text-xs opacity-80">{reason ?? strings.media.unavailableDefault}</span>
      </span>
    </p>
  );
}

function ImageMedia({ src, alt }: { src: string; alt: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`${alt}. ${strings.media.openViewer}`}
        className="block max-w-full overflow-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        <img src={src} alt="" loading="lazy" className="max-h-64 w-auto max-w-full rounded-md object-cover" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[min(95vw,64rem)] p-4">
          <DialogTitle className="sr-only">{strings.media.viewerTitle}</DialogTitle>
          <DialogDescription className="sr-only">{strings.media.viewerDescription}</DialogDescription>
          <img src={src} alt={alt} className="max-h-[75vh] w-full object-contain" />
          <div className="flex justify-end">
            <DialogClose asChild>
              <Button variant="outline" size="sm">
                {strings.media.close}
              </Button>
            </DialogClose>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function DocumentMedia({ src, fileName, fileSize }: { src: string; fileName: string | null; fileSize: number | null }) {
  const name = fileName ?? strings.media.document;
  const size = fileSize === null ? strings.media.sizeUnknown : formatBytes(fileSize);
  return (
    <a
      href={src}
      download={fileName ?? true}
      aria-label={`${strings.media.downloadLabel}: ${name}`}
      className="flex min-w-0 items-center gap-3 rounded-md border border-border px-3 py-2 text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-background text-[10px] font-semibold uppercase text-foreground">
        {strings.media.document.slice(0, 3)}
      </span>
      <span className="min-w-0">
        <span className="block truncate font-medium">{name}</span>
        <span className="block text-xs opacity-80">
          {size} · {strings.media.download}
        </span>
      </span>
    </a>
  );
}
