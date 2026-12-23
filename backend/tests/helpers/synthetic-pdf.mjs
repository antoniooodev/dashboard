export function syntheticPdf(text = "Synthetic PDF", ...additionalPages) {
  const pages = [text, ...additionalPages];
  const children = pages.map((_, index) => `${4 + 2 * index} 0 R`);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${children.join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [index, title] of pages.entries()) {
    const escaped = title.replace(/[\\()]/g, "\\$&");
    const stream = `BT /F1 12 Tf 24 120 Td (${escaped}) Tj ET\n`;
    const content = 5 + 2 * index;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 144] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
    );
  }
  let pdf = "%PDF-1.4\n";
  const entries = ["0000000000 65535 f \n"];
  for (const [index, object] of objects.entries()) {
    const offset = Buffer.byteLength(pdf).toString().padStart(10, "0");
    entries.push(offset + " 00000 n \n");
    pdf += index + 1 + " 0 obj\n" + object + "\nendobj\n";
  }
  const crossReference = Buffer.byteLength(pdf);
  pdf +=
    "xref\n0 " +
    entries.length +
    "\n" +
    entries.join("") +
    "trailer\n<< /Size " +
    entries.length +
    " /Root 1 0 R >>\n" +
    "startxref\n" +
    crossReference +
    "\n%%EOF\n";
  return Buffer.from(pdf);
}
