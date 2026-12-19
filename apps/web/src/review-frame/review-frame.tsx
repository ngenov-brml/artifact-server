import {
  HtmlViewer,
  type Annotation,
  type HtmlDraft,
  type ViewerHandle,
} from "@plannotator/ui/components/html-viewer";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import { withBaseHref } from "./base-href.ts";
import {
  hostMessageSchema,
  reviewAnchorFrom,
  reviewLinkSchema,
  reviewProtocolVersion,
  type FrameMessage,
  type ReviewAnnotation,
  type ReviewInit,
  type ReviewTheme,
} from "./protocol.ts";

interface ReviewSession {
  readonly annotateModeActive: boolean;
  readonly annotations: Annotation[];
  readonly documentId: string;
  readonly entryPath: string;
  readonly html: string;
  readonly linkRelay: boolean;
  readonly readOnly: boolean;
  readonly supportsAnnotateMode: boolean;
}

/** The click a generated Markdown document reports from its opaque sandbox. */
const documentLinkSchema = z.object({
  kind: z.enum(["external", "path"]),
  target: z.string(),
  type: z.literal("as-markdown-link"),
}).strict();

/** Project one host thread into the record the viewer paints and numbers. */
function toAnnotation(review: ReviewAnnotation): Annotation {
  const annotation: Annotation = {
    blockId: "",
    createdA: 0,
    endOffset: 0,
    id: review.threadId,
    originalText: review.anchor?.originalText ?? "",
    startOffset: 0,
    text: review.body,
    type: review.anchor === null ? "GLOBAL_COMMENT" : "COMMENT",
  };
  const anchor = review.anchor;
  if (anchor === null) return annotation;
  if (anchor.htmlAnchor !== null) annotation.htmlAnchor = anchor.htmlAnchor;
  if (anchor.htmlAdditionalTargets !== undefined) {
    annotation.htmlAdditionalTargets = anchor.htmlAdditionalTargets;
  }
  return annotation;
}

function sessionFrom(init: ReviewInit): ReviewSession {
  return {
    annotateModeActive: init.annotateModeActive ?? true,
    annotations: init.annotations.map(toAnnotation),
    documentId: init.documentId,
    entryPath: init.entryPath,
    html: withBaseHref(init.html, init.baseHref),
    linkRelay: init.linkRelay ?? false,
    readOnly: init.readOnly,
    supportsAnnotateMode: init.annotateModeActive !== undefined,
  };
}

/** Adopt the host's palette so the viewer chrome and the sandbox agree. */
function applyTheme(theme: ReviewInit | ReviewTheme): void {
  const root = document.documentElement;
  for (const [token, value] of Object.entries(theme.themeTokens)) {
    root.style.setProperty(token, value);
  }
  root.classList.toggle("light", theme.isLight);
}

function send(message: FrameMessage): void {
  window.parent.postMessage(message, window.location.origin);
}

/**
 * The review frame: a same-origin document whose only job is to host
 * `@plannotator/ui`'s sandboxed HTML annotation surface and relay its events
 * to the application shell. It holds no credential, makes no request, and
 * learns everything it renders from one validated `as-review-init` message.
 */
export function ReviewFrame(): React.ReactNode {
  const [session, setSession] = useState<ReviewSession | null>(null);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const viewerRef = useRef<ViewerHandle | null>(null);
  const draftRef = useRef<HtmlDraft | null>(null);
  const selectedRef = useRef<string | null>(null);
  const paintedIdsRef = useRef<ReadonlySet<string>>(new Set<string>());

  const activeDocument = useRef<string | null>(null);
  const documentId = session?.documentId;
  useLayoutEffect(() => {
    if (documentId !== undefined) {
      send({documentId, type: "as-review-mounted", v: reviewProtocolVersion});
    }
  }, [documentId]);

  useEffect(() => {
    // Framed by the application shell or nothing: a top-level review frame has
    // no host to authenticate against, so it never listens and never speaks.
    const framed = window.parent !== window;
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (event.source !== window.parent) return;
      if (event.origin !== window.location.origin) return;
      const parsed = hostMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type !== "as-review-init" && message.documentId !== activeDocument.current) return;
      if (message.type === "as-review-init" || message.type === "as-review-reset") {
        draftRef.current = null;
        selectedRef.current = null;
        setSelectedThreadId(null);
        if (message.type === "as-review-reset") {
          activeDocument.current = null;
          paintedIdsRef.current = new Set();
          setSession(null);
          return;
        }
        activeDocument.current = message.documentId;
        applyTheme(message);
        paintedIdsRef.current = new Set(
          message.annotations.filter((item) => item.anchor !== null).map((item) => item.threadId),
        );
        setSession(sessionFrom(message));
        return;
      }
      if (message.type === "as-review-theme") {
        applyTheme(message);
        return;
      }
      if (message.type === "as-review-annotations") {
        const annotations = message.annotations.map(toAnnotation);
        setSession((current) =>
          current === null ? current : {...current, annotations}
        );
        return;
      }
      if (message.type === "as-review-annotate-mode") {
        setSession((current) =>
          current === null
            ? current
            : {...current, annotateModeActive: message.active}
        );
        return;
      }
      if (message.type === "as-review-edit-selection") {
        const draft = draftRef.current;
        if (draft === null || draft.serial !== message.serial) return;
        if (message.action === "clear") viewerRef.current?.cancelDraft();
        else if (message.key !== undefined && draft.targets.some(({key}) => key === message.key)) {
          if (message.action === "remove") viewerRef.current?.removeDraftTarget(message.key);
          else if (message.action === "flash") viewerRef.current?.flashDraftTarget(message.key);
          else viewerRef.current?.pickDraftTarget(message.key, message.action === "pick");
        }
        return;
      }
      if (message.threadId !== null && message.threadId === selectedRef.current) {
        viewerRef.current?.scrollToAnnotation(message.threadId);
      }
      selectedRef.current = message.threadId;
      setSelectedThreadId(message.threadId);
    };
    if (framed) {
      window.addEventListener("message", onMessage);
      send({type: "as-review-ready", v: reviewProtocolVersion});
    }
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, []);

  // Only a generated Markdown document carries the link relay script. Any
  // other document's messages are ignored, and every relayed link is
  // revalidated here and again by the host before it is opened or selected.
  const linkRelay = session?.linkRelay ?? false;
  useEffect(() => {
    if (!linkRelay || documentId === undefined) return undefined;
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (event.origin !== "null") return;
      const fromViewer = Array.from(document.querySelectorAll("iframe"))
        .some((frame) => frame.contentWindow === event.source);
      if (!fromViewer) return;
      const parsed = documentLinkSchema.safeParse(event.data);
      if (!parsed.success) return;
      const link = reviewLinkSchema.safeParse(parsed.data.kind === "external"
        ? {href: parsed.data.target, kind: "external"}
        : {kind: "path", path: parsed.data.target});
      if (!link.success) return;
      send({documentId, link: link.data, type: "as-review-open-link", v: reviewProtocolVersion});
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [documentId, linkRelay]);

  // The viewer paints marks for its initial prop set when the bridge reports
  // ready. Reconcile subsequent changes by id, including resolved threads.
  const annotations = session?.annotations;
  useEffect(() => {
    const viewer = viewerRef.current;
    if (viewer === null || annotations === undefined) return;
    const painted = paintedIdsRef.current;
    const placed = annotations.filter((annotation) => annotation.type !== "GLOBAL_COMMENT");
    const next = new Set(placed.map((annotation) => annotation.id));
    for (const id of painted) {
      if (!next.has(id)) viewer.removeHighlight(id);
    }
    const added = placed.filter(
      (annotation) => !painted.has(annotation.id),
    );
    if (added.length > 0) viewer.applySharedAnnotations(added);
    paintedIdsRef.current = next;
  }, [annotations]);

  const handleDraft = useCallback((draft: HtmlDraft | null): void => {
    if (documentId !== activeDocument.current) return;
    if (draft === null && draftRef.current === null) return;
    draftRef.current = draft;
    send({
      documentId,
      selection: draft === null ? null : {
        anchor: reviewAnchorFrom(
          draft.text,
          draft.anchor ?? undefined,
          draft.targets.slice(1).map(({anchor, label, text}) => {
            if (anchor !== null && label !== undefined) return {anchor, label, text};
            if (anchor !== null) return {anchor, text};
            if (label !== undefined) return {label, text};
            return {text};
          }),
        ),
        draftPositions: draft.targets.map(({draftPosition}) => draftPosition ?? null),
        keys: draft.targets.map(({key}) => key),
        label: draft.targets[0]?.label,
        serial: draft.serial,
      },
      type: "as-review-selection",
      v: reviewProtocolVersion,
    });
  }, [documentId]);

  const handleSelect = useCallback((threadId: string | null): void => {
    if (documentId !== activeDocument.current) return;
    selectedRef.current = threadId;
    setSelectedThreadId(threadId);
    send({documentId, threadId, type: "as-review-select", v: reviewProtocolVersion});
  }, [documentId]);

  const handleUnanchored = useCallback((threadIds: string[]): void => {
    if (documentId !== activeDocument.current) return;
    send({documentId, threadIds, type: "as-review-unanchored", v: reviewProtocolVersion});
  }, [documentId]);

  const requestAnnotateMode = useCallback((active: boolean): void => {
    if (documentId !== activeDocument.current) return;
    send({
      active,
      documentId,
      type: "as-review-annotate-mode-request",
      v: reviewProtocolVersion,
    });
  }, [documentId]);

  if (session === null) {
    return (
      <p className="p-4 text-sm text-muted-foreground" role="status">
        Waiting for the artifact to load.
      </p>
    );
  }

  return (
    <HtmlViewer
      annotateModeActive={session.annotateModeActive}
      annotations={session.annotations}
      fullViewport
      hideControls
      inputMethod="pinpoint"
      key={session.documentId}
      mode="selection"
      onDraftChange={handleDraft}
      onAnnotateModeExit={session.supportsAnnotateMode
        ? () => requestAnnotateMode(false)
        : undefined}
      onAnnotateModeToggle={session.supportsAnnotateMode
        ? () => requestAnnotateMode(!session.annotateModeActive)
        : undefined}
      onSelectAnnotation={handleSelect}
      onUnanchoredChange={handleUnanchored}
      rawHtml={session.html}
      readOnly={session.readOnly}
      ref={viewerRef}
      selectedAnnotationId={selectedThreadId}
      title={`Artifact review: ${session.entryPath}`}
    />
  );
}
