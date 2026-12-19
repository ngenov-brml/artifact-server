import {api, type ArtifactVersion} from "@/api/client";
import type {PreviewEntry} from "./review-document-frame.tsx";

// Scope reuse to the exact version object returned by an authorized read.
// Navigating to a new artifact, signing out or reloading drops that scope.
// Neither bytes nor lease URLs are persisted by the application.
const documents = new WeakMap<ArtifactVersion, Map<string, Promise<string>>>();
const leases = new WeakMap<ArtifactVersion, {
  readonly base: Promise<string>;
  expiresAt: number;
}>();
const maxCachedFiles = 4;
const maxCachedFileBytes = 1_048_576;
const leaseRenewalMarginMs = 30_000;

/** Share small immutable sources, including requests still in flight. */
export function documentSource(
  projectId: string,
  artifactId: string,
  version: ArtifactVersion,
  entry: PreviewEntry,
): Promise<string> {
  const files = documents.get(version) ?? new Map<string, Promise<string>>();
  const cached = files.get(entry.path);
  if (cached !== undefined) return cached;
  const request = api.versionFile(projectId, artifactId, version.version.id, entry.path);
  if (entry.size > maxCachedFileBytes) return request;
  if (files.size >= maxCachedFiles) {
    const oldest = files.keys().next();
    if (!oldest.done) files.delete(oldest.value);
  }
  files.set(entry.path, request);
  documents.set(version, files);
  void request.catch(() => {
    if (files.get(entry.path) === request) files.delete(entry.path);
  });
  return request;
}

/** One-file documents have no subresources. A multi-file lease covers the
 * whole immutable version, so navigating its paths need not mint new ones. */
export function versionLeaseBase(
  projectId: string,
  artifactId: string,
  version: ArtifactVersion,
): Promise<string> {
  if (version.manifest.entries.length === 1) return Promise.resolve(version.links.version);
  const cached = leases.get(version);
  if (cached !== undefined && cached.expiresAt > Date.now() + leaseRenewalMarginMs) return cached.base;
  const base = api.previewLease(projectId, artifactId, version.version.id).then((lease) => {
    if (lease.versionId !== version.version.id) {
      throw new Error("The preview lease resolved a different version.");
    }
    const current = leases.get(version);
    if (current?.base === base) current.expiresAt = Date.parse(lease.expiresAt);
    return lease.baseUrl;
  });
  leases.set(version, {base, expiresAt: Infinity});
  void base.catch(() => {
    if (leases.get(version)?.base === base) leases.delete(version);
  });
  return base;
}
