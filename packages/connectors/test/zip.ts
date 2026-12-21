/** A minimal .docx (ZIP with `word/document.xml`, deflated) for tests. */
export function docx(paragraphs: readonly { readonly style?: string; readonly text: string }[], deflate: (data: Buffer) => Buffer): Buffer {
  const body = paragraphs.map((p) => `<w:p>${p.style === undefined ? "" : `<w:pPr><w:pStyle w:val="${p.style}"/></w:pPr>`}<w:r><w:t xml:space="preserve">${p.text}</w:t></w:r></w:p>`).join("");
  const data = Buffer.from(`<?xml version="1.0"?><w:document><w:body>${body}</w:body></w:document>`, "utf8");
  const packed = deflate(data);
  const name = Buffer.from("word/document.xml");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + packed.length, 16);
  return Buffer.concat([local, name, packed, central, name, end]);
}
