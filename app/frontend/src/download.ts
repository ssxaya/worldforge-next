export function downloadFile(file: Blob, filename: string) {
  const href = URL.createObjectURL(file);
  try {
    const link = document.createElement('a');
    link.href = href;
    link.download = filename;
    link.click();
  } finally { setTimeout(() => URL.revokeObjectURL(href), 1000); }
}
