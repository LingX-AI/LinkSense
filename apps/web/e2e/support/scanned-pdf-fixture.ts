/** A one-page, image-only PDF using a 128×128 CCITT Group 4 bitmap. */
export function createScannedPdfFixture(): Buffer {
  // Concentric black and white squares, compressed as a TIFF Group 4 strip.
  const bitmap = Buffer.from(
    "26a1901bfffffffff2046c0bfffffffffffffffffffff9060cbffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe3fffffffffffffffffffffc7fffffffe002002",
    "hex"
  )
  const drawing = "q 128 0 0 128 0 0 cm /Im1 Do Q"
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Count 1 /Kids [3 0 R] >>"),
    Buffer.from(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 128 128] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>"
    ),
    Buffer.from(`<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`),
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width 128 /Height 128 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 128 /Rows 128 >> /Length ${bitmap.byteLength} >>\nstream\n`
      ),
      bitmap,
      Buffer.from("\nendstream"),
    ]),
  ]
  const file = [Buffer.from("%PDF-1.7\n")]
  let offset = file[0]!.byteLength
  const xref = ["0000000000 65535 f \n"]
  for (const [index, body] of objects.entries()) {
    xref.push(`${String(offset).padStart(10, "0")} 00000 n \n`)
    const object = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`),
      body,
      Buffer.from("\nendobj\n"),
    ])
    file.push(object)
    offset += object.byteLength
  }
  file.push(
    Buffer.from(
      `xref\n0 ${xref.length}\n${xref.join("")}trailer\n<< /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`
    )
  )
  return Buffer.concat(file)
}
