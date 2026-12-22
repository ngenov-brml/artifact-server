import {z} from "zod";

import {uploadStatuses} from "../core/model.js";
import type {StagedUploadSlot} from "../core/ports.js";

const uploadStateFields = {
  expiresAt: z.string(),
  status: z.enum([uploadStatuses.open, uploadStatuses.committed]),
};

/** One upload row left-joined to one declared file, shared by every SQL store. */
export const stagedUploadSlotRowSchema = z.union([
  z.object({
    ...uploadStateFields,
    path: z.string(),
    sha256: z.string(),
    // Postgres returns BIGINT columns as strings.
    size: z.coerce.number().int().nonnegative(),
  }).transform(({expiresAt, path, sha256, size, status}): StagedUploadSlot =>
    ({expiresAt, file: {path, sha256, size}, status})),
  // The join leaves every file column null when the token was never declared.
  z.object({
    ...uploadStateFields,
    path: z.null(),
    sha256: z.null(),
    size: z.null(),
  }).transform(({expiresAt, status}): StagedUploadSlot =>
    ({expiresAt, file: null, status})),
]);
