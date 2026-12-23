// A file's size as den-kit's screens write it: in KB up to 1 MB, never less than 1 KB.
export const sizeText = (bytes: number) =>
  bytes >= 1048576
    ? `${(bytes / 1048576).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
