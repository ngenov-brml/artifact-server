import { useEffect, useRef, useState } from "react";

import {api, type ArtifactVersion} from "@/api/client";

import {
  canRetryPreview,
  TerminalPreviewState,
  type PreviewActions,
  type PreviewEntry,
  type ReviewFrameBindings,
} from "./review-document-frame.tsx";

import {DocumentPreview} from "./document-preview.tsx";

/** Render one exact immutable manifest entry in the Artifact Server preview surface. */
export function ReviewPreview({
  annotateModeActive,
  annotations,
  artifactId,
  artifactName,
  isLight,
  markdownSourceView,
  onAnnotateModeChange,
  onMarkdownSourceViewChange,
  onOpenRawArtifact,
  onSelectAnnotation,
  onSelectPath,
  onViewFiles,
  onSelectionChange,
  selectionRequest,
  onUnanchoredChange,
  opening,
  projectId,
  readOnly,
  selectedThreadId,
  selectedPath,
  version,
}: ReviewFrameBindings & {
  readonly artifactId: string;
  readonly artifactName: string;
  readonly markdownSourceView: boolean;
  readonly onMarkdownSourceViewChange: (sourceView: boolean) => void;
  readonly onOpenRawArtifact: () => void;
  readonly onSelectPath: (path: string) => void;
  readonly onViewFiles: () => void;
  readonly opening: boolean;
  readonly projectId: string;
  readonly selectedPath: string | null;
  readonly version: ArtifactVersion | null;
}) {
  const bindings: ReviewFrameBindings = {
    annotateModeActive,
    annotations,
    isLight,
    onAnnotateModeChange,
    onSelectAnnotation,
    onSelectionChange,
    selectionRequest,
    onUnanchoredChange,
    readOnly,
    selectedThreadId,
  };
  const documentProps = {
    artifactId, bindings, onSelectPath, onSourceViewChange: onMarkdownSourceViewChange,
    projectId, sourceView: markdownSourceView,
  };
  if (version === null) {
    return <DocumentPreview {...documentProps} target={null} />;
  }
  const path = selectedPath ?? version.manifest.entryPath;
  const entry = version.manifest.entries.find(
    (candidate) => candidate.path === path,
  );
  const commonActions: PreviewActions = {
    downloadUrl: entry === undefined
      ? null
      : api.versionFileUrl(projectId, artifactId, version.version.id, entry.path),
    entryPath: version.manifest.entryPath,
    onOpenRawArtifact,
    onViewFiles,
    opening,
  };
  if (entry === undefined) {
    return (
      <TerminalPreviewState
        actions={commonActions}
        description={`This path isn’t in v${version.version.number}. Choose another file in this version.`}
        mediaType="unknown"
        path={path}
        size={null}
        title="File not found"
      />
    );
  }
  const mediaType = mediaTypeEssence(entry.mediaType);
  const identity = `${version.version.id}:${entry.path}`;
  if (mediaType === "text/html" || mediaType === "text/markdown") {
    return (
      <DocumentPreview
        {...documentProps}
        target={{actions: commonActions, entry, markdown: mediaType === "text/markdown", version}}
      />
    );
  }
  return (
    <DocumentPreview {...documentProps} target={null}>
      {mediaType.startsWith("image/") || mediaType.startsWith("video/") ? (
        <NativeMediaPreview
          actions={commonActions}
          artifactName={artifactName}
          entry={entry}
          key={identity}
          kind={mediaType.startsWith("image/") ? "image" : "video"}
          onProbe={() => api.probeVersionMedia(
            projectId,
            artifactId,
            version.version.id,
            entry.path,
          )}
          source={api.versionMediaUrl(
            projectId,
            artifactId,
            version.version.id,
            entry.path,
          )}
        />
      ) : (
        <TerminalPreviewState
          actions={commonActions}
          description="This type of file has no preview. Download it to open it in a suitable app."
          mediaType={entry.mediaType}
          path={entry.path}
          size={entry.size}
          title="Preview not supported"
        />
      )}
    </DocumentPreview>
  );
}

function NativeMediaPreview({
  actions,
  artifactName,
  entry,
  kind,
  onProbe,
  source,
}: {
  readonly actions: PreviewActions;
  readonly artifactName: string;
  readonly entry: PreviewEntry;
  readonly kind: "image" | "video";
  readonly onProbe: () => Promise<void>;
  readonly source: string;
}) {
  const [status, setStatus] = useState<"error" | "loading" | "ready">("loading");
  const [retry, setRetry] = useState(0);
  const [actualSize, setActualSize] = useState(false);
  const [failure, setFailure] = useState<Error | null>(null);
  const mountedRef = useRef(true);
  const probeInFlightRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const accessibleName = `${artifactName} — ${entry.path}`;

  useEffect(() => () => {
    mountedRef.current = false;
    const video = videoRef.current;
    if (video !== null) {
      video.removeAttribute("src");
      video.load();
    }
  }, []);

  const handleMediaError = (): void => {
    if (probeInFlightRef.current) return;
    probeInFlightRef.current = true;
    void (async () => {
      try {
        await onProbe();
      } catch (caught) {
        if (mountedRef.current) {
          setFailure(caught instanceof Error ? caught : new Error("The file could not be loaded."));
        }
      } finally {
        if (mountedRef.current) setStatus("error");
        probeInFlightRef.current = false;
      }
    })();
  };

  if (status === "error") {
    return (
      <TerminalPreviewState
        actions={actions}
        description={failure === null
          ? `The browser couldn’t display this ${kind}. Try again or download the original file.`
          : `The server couldn’t deliver this ${kind}. ${failure.message}`}
        mediaType={entry.mediaType}
        onRetry={canRetryPreview(failure) ? () => {
          setRetry((current) => current + 1);
          setFailure(null);
          setStatus("loading");
        } : undefined}
        path={entry.path}
        size={entry.size}
        title={`${kind === "image" ? "Image" : "Video"} preview unavailable`}
      />
    );
  }
  const mediaSource = `${source}#preview-${retry}`;
  return (
    <div className="as-media-preview" data-kind={kind} data-status={status}>
      {kind === "image" ? (
        <>
          <div
            aria-label="Image preview"
            className="as-image-viewport"
            data-actual={actualSize}
            role="region"
            tabIndex={actualSize ? 0 : -1}
          >
            <img
              alt={accessibleName}
              key={retry}
              onError={handleMediaError}
              onLoad={() => setStatus("ready")}
              src={mediaSource}
            />
          </div>
          {status === "ready" ? (
            <div aria-label="Image size" className="as-image-sizing" role="group">
              <button aria-pressed={!actualSize} onClick={() => setActualSize(false)} type="button">Fit</button>
              <button aria-pressed={actualSize} onClick={() => setActualSize(true)} type="button">Actual size</button>
            </div>
          ) : null}
        </>
      ) : (
        <video
          aria-label={accessibleName}
          controls
          key={retry}
          onError={handleMediaError}
          onLoadedMetadata={() => setStatus("ready")}
          playsInline
          preload="metadata"
          ref={videoRef}
          src={mediaSource}
        />
      )}
      {status === "loading" ? (
        <div className="as-media-preview__loading" role="status">
          <span aria-hidden="true" className="as-preview-state__mark" />
          <strong>Loading preview</strong>
          <small>{entry.path}</small>
        </div>
      ) : null}
    </div>
  );
}

function mediaTypeEssence(mediaType: string): string {
  return mediaType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}
