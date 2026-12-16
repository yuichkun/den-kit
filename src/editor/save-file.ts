/** Hands a file to the person: a browser downloads it, and the desktop app asks where to save it. */
export function saveFile(name: string, file: Blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
