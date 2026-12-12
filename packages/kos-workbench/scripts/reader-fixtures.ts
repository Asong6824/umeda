/** Tiny synthetic books. No personal documents enter UI tests or screenshots. */
import JSZip from 'jszip';

export function samplePdf(pageHeights = [792]): Uint8Array {
  const kids = pageHeights.map((_, index) => (4 + index * 2) + ' 0 R').join(' ');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${kids}] /Count ${pageHeights.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for (const [index, height] of pageHeights.entries()) {
    const title = pageHeights.length === 1 ? 'Portable KOS reading test' : `PDF navigation fixture - Page ${index + 1}`;
    const content = `BT /F1 18 Tf 72 ${height - 52} Td (${title}) Tj 0 -30 Td /F1 12 Tf (Highlight this sentence and keep the note.) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 ${height}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }
  let pdf = '%PDF-1.4\n', offsets = [0];
  for (const [index, object] of objects.entries()) { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = pdf.length; pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
export async function sampleEpub(withCover = false): Promise<Uint8Array> {
  const zip = new JSZip(); zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('OEBPS/content.opf', '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">umeda-reader-fixture</dc:identifier><dc:title>KOS Reading</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-11-20T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>');
  if (withCover) {
    const opf = await zip.file('OEBPS/content.opf')!.async('string');
    zip.file('OEBPS/content.opf', opf.replace('</manifest>', '<item id="cover" href="cover.svg" media-type="image/svg+xml" properties="cover-image"/></manifest>'));
    zip.file('OEBPS/cover.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="480" viewBox="0 0 360 480"><rect width="360" height="480" fill="#fff"/><text x="30" y="150" font-family="sans-serif" font-size="28" fill="#111">Portable reading</text><text x="30" y="190" font-family="sans-serif" font-size="18" fill="#111">Synthetic EPUB cover</text></svg>');
  }
  zip.file('OEBPS/nav.xhtml', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">First chapter</a></li></ol></nav></body></html>');
  zip.file('OEBPS/chapter.xhtml', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>First chapter</title></head><body><h1>Portable reading</h1><p>Highlight this EPUB sentence and keep the note.</p><p>Reading stays continuous across devices.</p></body></html>');
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
