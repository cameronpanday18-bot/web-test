// PDF handling: read a PDF in the browser, pull out its text with pdf.js
// (for word counts, the library and as a fallback), and keep the original
// file in IndexedDB so Claude can read the PDF itself, diagrams included.

const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.min.mjs";
const PDFJS_WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.worker.min.mjs";

// Claude accepts up to 32 MB per request and 600 pages per PDF; base64 adds
// a third, so stay well under that across all attached PDFs.
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
export const MAX_PDF_PAGES = 500;

let pdfjsPromise;
function loadPdfJs() {
  pdfjsPromise ||= import(PDFJS).then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
    return lib;
  });
  return pdfjsPromise;
}

function toBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

export async function readPdf(file, onProgress) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const data = toBase64(bytes);
  const pdfjs = await loadPdfJs();
  // pdf.js takes ownership of the buffer it is given, so hand it a copy.
  const task = pdfjs.getDocument({ data: bytes.slice() });
  const doc = await task.promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    let text = "";
    for (const item of content.items) {
      if (!("str" in item)) continue;
      text += item.str + (item.hasEOL ? "\n" : " ");
    }
    pages.push(text.replace(/[ \t]+\n/g, "\n").replace(/[ \t]{2,}/g, " ").trim());
    onProgress?.(n, doc.numPages);
  }
  await task.destroy();
  const text = pages.map((t, i) => `[Page ${i + 1}]\n${t}`).join("\n\n");
  const words = pages.join(" ").trim().split(/\s+/).filter(Boolean).length;
  return {
    id: crypto.randomUUID(),
    name: file.name,
    size: file.size,
    pages: pages.length,
    words,
    text,
    data,
  };
}

// ---------- IndexedDB store for PDF bytes ----------
const DB_NAME = "studyforge";
const STORE = "pdfs";
let dbPromise;
function db() {
  dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
  });
}
export const savePdfData = (id, data) => tx("readwrite", (s) => s.put(data, id)).catch(() => {});
export const loadPdfData = (id) => tx("readonly", (s) => s.get(id)).catch(() => undefined);
export const deletePdfData = (id) => tx("readwrite", (s) => s.delete(id)).catch(() => {});
