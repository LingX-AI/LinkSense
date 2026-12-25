import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js/lib/zip-core-native.js'

export async function workbook(sheet: string, target = '/xl/worksheets/quotes.xml'): Promise<Uint8Array> {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  const parts = {
    'xl/workbook.xml': `<workbook xmlns:r="test"><sheets>
      <sheet name="Quotes" r:id="rId2" />
      <sheet name="Secret" r:id="rId3" state="veryHidden" />
      <sheet name="Budget" r:id="rId1" />
    </sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>
      <Relationship Id="rId1" Type="test/worksheet" Target="worksheets/sheet1.xml" />
      <Relationship Id="rId2" Type="test/worksheet" Target="${target}" />
      <Relationship Id="rId3" Type="test/worksheet" Target="worksheets/secret.xml" />
      <Relationship Id="rId4" Type="test/hyperlink" TargetMode="External" Target="https://example.invalid" />
    </Relationships>`,
    'xl/sharedStrings.xml': '<sst><si><r><t>Price</t></r><r><t> &amp; Qty</t></r></si></sst>',
    'xl/worksheets/quotes.xml': sheet,
    'xl/worksheets/secret.xml': '<worksheet><sheetData><row><c><v>private</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c t="inlineStr"><is><t>001</t></is></c></row></sheetData></worksheet>',
  }
  for (const [name, xml] of Object.entries(parts)) {
    await writer.add(name, new Uint8ArrayReader(new TextEncoder().encode(xml)))
  }
  return writer.close()
}
