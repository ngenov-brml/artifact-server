import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import type { ArtifactVersion } from "@/api/client";
import {formatBytes} from "@/lib/presentation";
import { isOpenableUrl, type ReviewLink } from "@/review-frame/protocol";

import {
  PreviewState,
  ReviewDocumentFrame,
  TerminalPreviewState,
  canRetryPreview,
  type PreviewActions,
  type PreviewDocument,
  type PreviewEntry,
  type ReviewFrameBindings,
} from "./review-document-frame.tsx";
import {documentSource, versionLeaseBase} from "./review-document-source.ts";

/** Markdown previews are rendered only up to this many source bytes. */
const markdownPreviewByteLimit = 1_048_576;

type RenderState =
  | {readonly status: "loading"}
  | {readonly status: "ready"; readonly previewDocument: PreviewDocument}
  | {readonly status: "error"; readonly error: Error};

interface DocumentTarget {
  readonly actions: PreviewActions;
  readonly entry: PreviewEntry;
  readonly markdown: boolean;
  readonly version: ArtifactVersion;
}

/**
 * HTML and Markdown share a warm outer frame. Each new document gets a fresh
 * opaque sandbox, even if two versions have identical bytes and filenames.
 * Keep the renderer, highlighter and diagrams behind the Markdown import.
 */
export function DocumentPreview({
  artifactId,
  bindings,
  children,
  onSelectPath,
  onSourceViewChange,
  projectId,
  sourceView: requestedSourceView,
  target,
}: {
  readonly artifactId: string;
  readonly bindings: ReviewFrameBindings;
  readonly children?: ReactNode;
  readonly onSelectPath: (path: string) => void;
  readonly onSourceViewChange: (sourceView: boolean) => void;
  readonly projectId: string;
  readonly sourceView: boolean;
  readonly target: DocumentTarget | null;
}) {
  const sourceView = target?.markdown === true && requestedSourceView;
  const [source, setSource] = useState<{readonly text: string} | {readonly error: Error} | null>(null);
  const [render, setRender] = useState<RenderState>({status: "loading"});
  const [attempt, setAttempt] = useState(0);
  const [sourceVisited, setSourceVisited] = useState(sourceView);
  const [started, setStarted] = useState(false);
  const [reading, setReading] = useState(target);
  const isLightRef = useRef(bindings.isLight);
  const ids = useId();

  // Invalidate synchronously, before a paint or a message from the old page.
  // A refresh of mutable metadata alone must preserve the live document.
  if (reading?.version.version.id !== target?.version.version.id || reading?.entry.path !== target?.entry.path) {
    setReading(target);
    setRender({status: "loading"});
    setSource(null);
    setSourceVisited(sourceView);
  }
  if (!started && target !== null) setStarted(true);
  if (sourceView && !sourceVisited) setSourceVisited(true);

  useEffect(() => {
    isLightRef.current = bindings.isLight;
  }, [bindings.isLight]);

  useEffect(() => {
    if (reading === null) return undefined;
    const {entry, markdown, version} = reading;
    const controller = new AbortController();
    const {signal} = controller;
    if (markdown && entry.size > markdownPreviewByteLimit) {
      setRender({
        error: new Error("Markdown preview supports files up to 1 MiB. Download this file to read it."),
        status: "error",
      });
      return undefined;
    }
    void (async () => {
      try {
        const sourceRequest = documentSource(projectId, artifactId, version, entry);
        if (markdown) {
          // Keep Source usable even when the lease or the renderer fails.
          void sourceRequest.then(
            (text) => {
              if (!signal.aborted) setSource({text});
              return undefined;
            },
            (cause: unknown) => {
              if (!signal.aborted) {
                setSource({error: cause instanceof Error ? cause : new Error("The source could not be read.")});
              }
              return undefined;
            },
          );
        }
        const [text, base, renderer] = await Promise.all([
          sourceRequest,
          versionLeaseBase(projectId, artifactId, version),
          markdown ? import("./markdown-renderer.ts") : null,
        ]);
        if (signal.aborted) return;
        const html = renderer === null ? text : await renderer.renderMarkdownDocument(text, {
          baseHref: base,
          entryPath: entry.path,
          isLight: isLightRef.current,
          manifestPaths: version.manifest.entries.map((candidate) => candidate.path),
          signal,
        });
        if (signal.aborted) return;
        setRender({
          previewDocument: {
            baseHref: markdown ? null : documentBaseUrl(base, entry.path),
            documentId: crypto.randomUUID(),
            entryPath: entry.path,
            html,
          },
          status: "ready",
        });
      } catch (cause) {
        if (signal.aborted) return;
        setRender({
          error: cause instanceof Error ? cause : new Error("Artifact preview failed."),
          status: "error",
        });
      }
    })();
    return () => controller.abort();
  }, [artifactId, attempt, projectId, reading]);

  const openLink = useCallback((link: ReviewLink): void => {
    if (link.kind === "path") {
      if (reading?.version.manifest.entries.some(({path}) => path === link.path)) onSelectPath(link.path);
      return;
    }
    if (isOpenableUrl(link.href)) window.open(link.href, "_blank", "noopener,noreferrer");
  }, [onSelectPath, reading]);

  const oversized = target?.markdown === true && target.entry.size > markdownPreviewByteLimit;
  const preview = (
    <>
      {started ? (
        <ReviewDocumentFrame
          bindings={bindings}
          linkRelay={target?.markdown ?? false}
          onOpenLink={openLink}
          previewDocument={render.status === "ready" ? render.previewDocument : null}
          suspended={sourceView}
          title={target === null ? "Artifact preview" : `${artifactId} version ${target.version.version.number}`}
        />
      ) : null}
      {children ?? (target === null || render.status === "loading" ? (
        <PreviewState
          description={target === null ? "Reading the selected immutable version."
            : `${target.markdown ? "Rendering" : "Reading"} ${target.entry.path} from the selected version.`}
          title="Loading preview"
        />
      ) : render.status === "error" ? (
        <TerminalPreviewState
          actions={target.actions}
          description={render.error.message}
          mediaType={target.entry.mediaType}
          onRetry={oversized || (!target.markdown && !canRetryPreview(render.error)) ? undefined : () => {
            setRender({status: "loading"});
            setAttempt((value) => value + 1);
          }}
          path={target.entry.path}
          size={target.entry.size}
          title="Preview unavailable"
        />
      ) : null)}
    </>
  );
  const sourcePanel = !sourceVisited || !target?.markdown ? null : oversized ? (
    <PreviewState
      description="Source is shown for Markdown files up to 1 MiB. Download this file to read it."
      title="Source unavailable"
    />
  ) : source === null ? (
    <PreviewState description={`Reading ${target.entry.path} from the selected version.`} title="Loading source" />
  ) : "error" in source ? (
    <TerminalPreviewState
      actions={target.actions}
      description={source.error.message}
      mediaType={target.entry.mediaType}
      path={target.entry.path}
      size={target.entry.size}
      title="Source unavailable"
    />
  ) : (
    <MarkdownSource text={source.text} />
  );

  return (
    <DocumentViews
      ids={ids}
      meta={target?.markdown ? `${target.entry.path} · ${formatBytes(target.entry.size)}` : null}
      onViewChange={onSourceViewChange}
      preview={preview}
      source={sourcePanel}
      sourceView={sourceView}
    />
  );
}

function documentBaseUrl(versionBaseUrl: string, entryPath: string): string {
  const entryUrl = new URL(
    entryPath.split("/").map(encodeURIComponent).join("/"),
    versionBaseUrl,
  );
  return new URL(".", entryUrl).toString();
}

/** Lines per independently laid-out block of the Source view. */
const sourceChunkLines = 200;

/**
 * The original text, split on line boundaries into blocks the browser lays out
 * only near the viewport. A 1 MiB file opens without a long layout pause, and
 * the concatenated text is byte-for-byte the decoded source.
 */
function MarkdownSource({text}: {readonly text: string}) {
  const [chunks] = useState(() => {
    const blocks: {readonly lines: number; readonly start: number; readonly text: string}[] = [];
    let start = 0;
    while (start < text.length) {
      let end = start;
      let lines = 0;
      while (end < text.length && lines < sourceChunkLines) {
        const newline = text.indexOf("\n", end);
        end = newline === -1 ? text.length : newline + 1;
        lines += 1;
      }
      blocks.push({lines, start, text: text.slice(start, end)});
      start = end;
    }
    return blocks;
  });
  return (
    <pre className="as-markdown-source">
      <code>
        {chunks.map((chunk) => (
          <span
            className="as-markdown-source__chunk"
            key={chunk.start}
            style={{containIntrinsicBlockSize: `auto calc(${chunk.lines} * 1lh)`}}
          >
            {chunk.text}
          </span>
        ))}
      </code>
    </pre>
  );
}

function DocumentViews({
  ids,
  meta,
  onViewChange,
  preview,
  source,
  sourceView,
}: {
  readonly ids: string;
  readonly meta: string | null;
  readonly onViewChange: (sourceView: boolean) => void;
  readonly preview: ReactNode;
  readonly source: ReactNode;
  readonly sourceView: boolean;
}) {
  const sourceTabRef = useRef<HTMLButtonElement | null>(null);
  const previewTabRef = useRef<HTMLButtonElement | null>(null);
  const previewTabId = `${ids}-preview-tab`;
  const sourceTabId = `${ids}-source-tab`;
  const previewPanelId = `${ids}-preview-panel`;
  const sourcePanelId = `${ids}-source-panel`;
  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const showSource = event.key === "Home" ? false : event.key === "End" ? true : !sourceView;
    onViewChange(showSource);
    (showSource ? sourceTabRef : previewTabRef).current?.focus();
  };
  return (
    <div className={meta === null ? "as-html-preview" : "as-markdown-preview"} data-view={sourceView ? "source" : "preview"}>
      {meta === null ? null : (
        <div className="as-markdown-preview__toolbar">
          <div
            aria-label="Markdown views"
            className="as-tabs as-markdown-preview__tabs"
            onKeyDown={onTabKeyDown}
            role="tablist"
          >
            <button
              aria-controls={previewPanelId}
              aria-selected={!sourceView}
              className="as-tab"
              data-active={!sourceView}
              id={previewTabId}
              onClick={() => onViewChange(false)}
              ref={previewTabRef}
              role="tab"
              tabIndex={sourceView ? -1 : 0}
              type="button"
            >
              Preview
            </button>
            <button
              aria-controls={sourcePanelId}
              aria-selected={sourceView}
              className="as-tab"
              data-active={sourceView}
              id={sourceTabId}
              onClick={() => onViewChange(true)}
              ref={sourceTabRef}
              role="tab"
              tabIndex={sourceView ? 0 : -1}
              type="button"
            >
              Source
            </button>
          </div>
          <span className="as-markdown-preview__meta" title={meta}>{meta}</span>
        </div>
      )}
      <div className="as-document-panels">
        <div
          aria-labelledby={meta === null ? undefined : previewTabId}
          className="as-document-panel"
          data-active={!sourceView}
          id={previewPanelId}
          inert={sourceView}
          role={meta === null ? undefined : "tabpanel"}
        >
          {preview}
        </div>
        {source === null ? null : (
          <div
            aria-labelledby={sourceTabId}
            className="as-document-panel as-document-panel--source"
            data-active={sourceView}
            id={sourcePanelId}
            inert={!sourceView}
            role="tabpanel"
            tabIndex={sourceView ? 0 : -1}
          >
            {source}
          </div>
        )}
      </div>
    </div>
  );
}
