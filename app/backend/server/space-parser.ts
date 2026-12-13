import { parentPort, workerData } from 'node:worker_threads';

// Keep document libraries and untrusted compressed documents off the request thread.
async function parse(bytes: Uint8Array, format: string) {
  if (format === 'docx') {
    const mammoth = await import('mammoth');
    return (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value;
  }
  const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const job = pdf.getDocument({ data: bytes, useSystemFonts: false, disableFontFace: true, verbosity: 0 });
  try {
    const document = await job.promise;
    const pages: string[] = [];
    let length = 0;
    for (let i = 1; i <= document.numPages; i++) {
      const page = await document.getPage(i);
      const text = await page.getTextContent();
      const value = text.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('');
      length += value.length;
      if (length > 100_000_000) throw new Error('text too large');
      pages.push(value);
      page.cleanup();
    }
    return pages.join('\n\f\n');
  } finally { await job.destroy(); }
}
if (parentPort) void parse(workerData.bytes, workerData.format).then(value => parentPort!.postMessage(value));
