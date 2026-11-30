import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

export const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

export type FixtureName =
  | "small.docx"
  | "small-nda.docx"
  | "counterparty-redlined.docx"
  | "other-agreement.docx"
  | "non-agreement-legal.docx"
  | "not-legal.docx"
  | "text.pdf"
  | "scanned.pdf";

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

export interface DocxCommentInfo {
  id: string;
  author: string;
  text: string;
}

export interface DocxInspection {
  entries: string[];
  documentXml: string;
  commentsXml: string | null;
  hasTrackedChanges: boolean;
  insertionCount: number;
  deletionCount: number;
  trackedChangeAuthors: string[];
  comments: DocxCommentInfo[];
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");

// Precomputed IEEE 802.3 CRC-32 table
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeU16LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
}

function writeU32LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
  buf[offset + 3] = (value >>> 24) & 0xff;
}

function readU16LE(buf: Uint8Array, offset: number): number {
  return buf[offset] | (buf[offset + 1] << 8);
}

function readU32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset] |
      (buf[offset + 1] << 8) |
      (buf[offset + 2] << 16) |
      (buf[offset + 3] << 24)) >>>
    0
  );
}

/**
 * Pure TypeScript PKZIP writer using STORE (compression method 0) and exact IEEE 802.3 CRC-32.
 */
export function buildZip(entries: ZipEntryInput[]): Uint8Array {
  interface PreparedEntry {
    nameBytes: Uint8Array;
    data: Uint8Array;
    crc: number;
    localHeaderOffset: number;
  }

  const prepared: PreparedEntry[] = [];
  let localSectionSize = 0;
  let centralDirSize = 0;

  for (const entry of entries) {
    const nameBytes = textEncoder.encode(entry.name);
    const crc = crc32(entry.data);
    prepared.push({
      nameBytes,
      data: entry.data,
      crc,
      localHeaderOffset: localSectionSize,
    });
    localSectionSize += 30 + nameBytes.length + entry.data.length;
    centralDirSize += 46 + nameBytes.length;
  }

  const eocdSize = 22;
  const totalSize = localSectionSize + centralDirSize + eocdSize;
  const out = new Uint8Array(totalSize);
  let pos = 0;

  // Local File Headers + File Data
  for (const item of prepared) {
    writeU32LE(out, pos, 0x04034b50); // Local file header signature
    writeU16LE(out, pos + 4, 20); // Version needed to extract (2.0)
    writeU16LE(out, pos + 6, 0x0800); // General purpose bit flag (UTF-8)
    writeU16LE(out, pos + 8, 0); // Compression method: STORE
    writeU16LE(out, pos + 10, 0); // Mod time
    writeU16LE(out, pos + 12, 0); // Mod date
    writeU32LE(out, pos + 14, item.crc);
    writeU32LE(out, pos + 18, item.data.length);
    writeU32LE(out, pos + 22, item.data.length);
    writeU16LE(out, pos + 26, item.nameBytes.length);
    writeU16LE(out, pos + 28, 0); // Extra field length
    out.set(item.nameBytes, pos + 30);
    pos += 30 + item.nameBytes.length;
    out.set(item.data, pos);
    pos += item.data.length;
  }

  const centralDirOffset = pos;

  // Central Directory File Headers
  for (const item of prepared) {
    writeU32LE(out, pos, 0x02014b50); // Central directory signature
    writeU16LE(out, pos + 4, 20); // Version made by
    writeU16LE(out, pos + 6, 20); // Version needed
    writeU16LE(out, pos + 8, 0x0800); // UTF-8 flag
    writeU16LE(out, pos + 10, 0); // Compression method: STORE
    writeU16LE(out, pos + 12, 0); // Mod time
    writeU16LE(out, pos + 14, 0); // Mod date
    writeU32LE(out, pos + 16, item.crc);
    writeU32LE(out, pos + 20, item.data.length);
    writeU32LE(out, pos + 24, item.data.length);
    writeU16LE(out, pos + 28, item.nameBytes.length);
    writeU16LE(out, pos + 30, 0); // Extra length
    writeU16LE(out, pos + 32, 0); // Comment length
    writeU16LE(out, pos + 34, 0); // Disk number start
    writeU16LE(out, pos + 36, 0); // Internal attributes
    writeU32LE(out, pos + 38, 0); // External attributes
    writeU32LE(out, pos + 42, item.localHeaderOffset);
    out.set(item.nameBytes, pos + 46);
    pos += 46 + item.nameBytes.length;
  }

  // End of Central Directory Record
  writeU32LE(out, pos, 0x06054b50);
  writeU16LE(out, pos + 4, 0); // Disk number
  writeU16LE(out, pos + 6, 0); // Central dir start disk
  writeU16LE(out, pos + 8, prepared.length);
  writeU16LE(out, pos + 10, prepared.length);
  writeU32LE(out, pos + 12, centralDirSize);
  writeU32LE(out, pos + 16, centralDirOffset);
  writeU16LE(out, pos + 20, 0); // Comment length

  return out;
}

/**
 * Pure TypeScript PKZIP reader supporting STORE (0) and DEFLATE (8 via node:zlib).
 */
export function readZipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  if (
    bytes.length < 22 ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x4b ||
    bytes[2] !== 0x03 ||
    bytes[3] !== 0x04
  ) {
    throw new Error("Invalid ZIP archive: missing PK\\x03\\x04 header signature");
  }

  // Locate EOCD signature 0x06054b50 searching backwards from end (max comment 65535)
  const minOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (readU32LE(bytes, i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid ZIP archive: End of Central Directory record not found");
  }

  const totalEntries = readU16LE(bytes, eocdOffset + 10);
  const centralDirOffset = readU32LE(bytes, eocdOffset + 16);

  const result = new Map<string, Uint8Array>();
  let cdPos = centralDirOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cdPos + 46 > bytes.length || readU32LE(bytes, cdPos) !== 0x02014b50) {
      throw new Error(`Invalid ZIP Central Directory header at offset ${cdPos}`);
    }
    const method = readU16LE(bytes, cdPos + 10);
    const compressedSize = readU32LE(bytes, cdPos + 20);
    const nameLen = readU16LE(bytes, cdPos + 28);
    const extraLen = readU16LE(bytes, cdPos + 30);
    const commentLen = readU16LE(bytes, cdPos + 32);
    const localHeaderOffset = readU32LE(bytes, cdPos + 42);

    const name = textDecoder.decode(bytes.subarray(cdPos + 46, cdPos + 46 + nameLen));
    cdPos += 46 + nameLen + extraLen + commentLen;

    if (
      localHeaderOffset + 30 > bytes.length ||
      readU32LE(bytes, localHeaderOffset) !== 0x04034b50
    ) {
      throw new Error(`Invalid ZIP Local File Header for ${name} at offset ${localHeaderOffset}`);
    }
    const localNameLen = readU16LE(bytes, localHeaderOffset + 26);
    const localExtraLen = readU16LE(bytes, localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compressedSize);

    if (method === 0) {
      result.set(name, new Uint8Array(rawSlice));
    } else if (method === 8) {
      const inflated = inflateRawSync(rawSlice);
      result.set(name, new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength));
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }
  }

  return result;
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function decodeXml(input: string): string {
  return input
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

function buildDocxPackage(bodyXml: string, commentsXml?: string): Uint8Array {
  const hasComments = typeof commentsXml === "string" && commentsXml.length > 0;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${
    hasComments
      ? `\n  <Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>`
      : ""
  }
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
    hasComments
      ? `\n  <Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>`
      : ""
  }
</Relationships>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
${bodyXml}
    <w:sectPr/>
  </w:body>
</w:document>`;

  const entries: ZipEntryInput[] = [
    { name: "[Content_Types].xml", data: textEncoder.encode(contentTypesXml) },
    { name: "_rels/.rels", data: textEncoder.encode(rootRelsXml) },
    { name: "word/_rels/document.xml.rels", data: textEncoder.encode(docRelsXml) },
    { name: "word/document.xml", data: textEncoder.encode(documentXml) },
  ];

  if (hasComments && commentsXml) {
    entries.push({ name: "word/comments.xml", data: textEncoder.encode(commentsXml) });
  }

  return buildZip(entries);
}

function paragraphXml(text: string): string {
  return `    <w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

export function buildSimpleDocx(paragraphs: string[]): Uint8Array {
  const body = paragraphs.map(paragraphXml).join("\n");
  return buildDocxPackage(body);
}

export function generateCleanNdaDocx(): Uint8Array {
  return buildSimpleDocx([
    "MUTUAL NON-DISCLOSURE AGREEMENT",
    "This Mutual Non-Disclosure Agreement (the \"Agreement\") is entered into as of November 1, 2026, by and between Acme Robotics Corporation, a Delaware corporation (\"Acme\"), and Meridian Systems Inc., a California corporation (\"Meridian\").",
    "1. Definition of Confidential Information. \"Confidential Information\" means all non-public business, technical, financial, product roadmap, and customer information disclosed by one party (the \"Disclosing Party\") to the other party (the \"Receiving Party\"), whether orally or in writing, that is designated as confidential or reasonably understood to be confidential.",
    "2. Confidentiality Obligations. The Receiving Party shall hold the Disclosing Party's Confidential Information in strict confidence using at least the same degree of care it uses to protect its own confidential information, and in no event less than reasonable care. The Receiving Party shall not disclose Confidential Information to any third party except to employees and advisors bound by written confidentiality obligations.",
    "3. Exclusions. Confidential Information does not include information that: (a) is or becomes publicly available without breach of this Agreement; (b) was lawfully known to the Receiving Party prior to disclosure; (c) is independently developed without use of Confidential Information; or (d) is rightfully received from a third party without confidentiality restriction.",
    "4. Term and Survival. This Agreement remains in effect for three (3) years from the Effective Date. The confidentiality obligations under Section 2 shall survive expiration or termination for an additional period of three (3) years, and indefinitely with respect to trade secrets.",
    "5. Remedies and Governing Law. The Receiving Party acknowledges that unauthorized disclosure may cause irreparable harm entitling the Disclosing Party to seek equitable relief in addition to monetary damages. This Agreement is governed by the laws of the State of Delaware without regard to conflict-of-laws principles.",
  ]);
}

export function generateCounterpartyRedlinedDocx(): Uint8Array {
  const body = [
    paragraphXml("MUTUAL NON-DISCLOSURE AGREEMENT"),
    paragraphXml(
      "This Mutual Non-Disclosure Agreement (the \"Agreement\") is entered into by and between Acme Robotics Corporation (\"Disclosing Party\") and Meridian Systems Inc. (\"Receiving Party\") for the evaluation of a commercial partnership.",
    ),
    `    <w:p><w:commentRangeStart w:id="0"/><w:r><w:t xml:space="preserve">1. Confidentiality Obligations. Confidential Information shall remain protected by the Receiving Party using commercially reasonable care and shall only be used for evaluating the proposed transaction between the parties.</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`,
    `    <w:p><w:r><w:t xml:space="preserve">2. Term and Survival. The obligations of confidentiality under this Agreement shall remain in effect for </w:t></w:r><w:del w:id="1" w:author="Counterparty Counsel" w:date="2026-11-20T14:30:00Z"><w:r><w:delText xml:space="preserve">two (2) years</w:delText></w:r></w:del><w:ins w:id="2" w:author="Counterparty Counsel" w:date="2026-11-20T14:30:00Z"><w:r><w:t xml:space="preserve">five (5) years</w:t></w:r></w:ins><w:r><w:t xml:space="preserve"> following the date of disclosure of the applicable Confidential Information.</w:t></w:r></w:p>`,
    `    <w:p><w:r><w:t xml:space="preserve">3. Return or Destruction. Upon written request by the Disclosing Party, the Receiving Party shall promptly return or destroy all tangible copies of Confidential Information</w:t></w:r><w:ins w:id="3" w:author="Counterparty Counsel" w:date="2026-11-20T14:32:00Z"><w:r><w:t xml:space="preserve"> within thirty (30) days</w:t></w:r></w:ins><w:r><w:t xml:space="preserve">, except for routine archival backups maintained in accordance with automated disaster recovery policies.</w:t></w:r></w:p>`,
    paragraphXml(
      "4. Governing Law and Jurisdiction. This Agreement shall be governed by and construed in accordance with the internal laws of the State of New York, and the parties submit to the exclusive jurisdiction of the state and federal courts located in New York County.",
    ),
  ].join("\n");

  const commentsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="0" w:author="Counterparty Counsel" w:date="2026-11-20T14:35:00Z" w:initials="CC">
    <w:p><w:r><w:t>We need a five-year survival period to align with our enterprise policy.</w:t></w:r></w:p>
  </w:comment>
</w:comments>`;

  return buildDocxPackage(body, commentsXml);
}

export function generateOtherAgreementDocx(): Uint8Array {
  return buildSimpleDocx([
    "COMMERCIAL FRANCHISE AND JOINT VENTURE TERRITORY AGREEMENT",
    "This Commercial Franchise Agreement (the \"Franchise Agreement\") is made between Golden Hearth Hospitality LLC (\"Franchisor\") and Pacific Coast Operators Inc. (\"Franchisee\") regarding the operation of branded retail dining locations within the Pacific Northwest Territory.",
    "1. Grant of Territory Franchise. Franchisor grants Franchisee an exclusive right to open and operate up to five (5) retail franchise outlets within Oregon and Washington under Franchisor's proprietary brand standards and operating manual.",
    "2. Initial Franchise Fee and Continuing Royalties. Franchisee shall pay an initial franchise fee of $75,000 per outlet plus a monthly continuing royalty equal to six percent (6%) of gross monthly sales, payable on the tenth business day of each calendar month.",
    "3. Brand Standards and Quality Audits. Franchisee shall adhere strictly to Franchisor's recipes, supplier list, signage guidelines, and cleanliness requirements. Franchisor may conduct unannounced quality audits during regular business hours.",
    "4. Marketing Fund Contribution. Franchisee shall contribute two percent (2%) of gross sales to the National Brand Advertising Fund administered by Franchisor for regional and national promotional campaigns.",
    "5. Term, Renewal, and Transfer. The initial term of this Franchise Agreement is ten (10) years, with one ten-year renewal option conditioned upon compliance with brand standards and remodeling requirements. Franchisee may not assign this Franchise Agreement without Franchisor's prior written consent.",
  ]);
}

export function generateNonAgreementLegalDocx(): Uint8Array {
  return buildSimpleDocx([
    "IN THE UNITED STATES DISTRICT COURT FOR THE SOUTHERN DISTRICT OF NEW YORK",
    "CASE NO. 26-CV-04192 (JSR) — JANE DOE, Plaintiff, v. APEX MANUFACTURING INC., Defendant.",
    "DEFENDANT'S MOTION TO DISMISS PURSUANT TO FEDERAL RULE OF CIVIL PROCEDURE 12(b)(6) AND SUPPORTING MEMORANDUM OF LAW",
    "Defendant Apex Manufacturing Inc., by and through undersigned counsel, respectfully moves this Court for an Order dismissing Plaintiff's First Amended Complaint in its entirety with prejudice pursuant to Rule 12(b)(6) for failure to state a claim upon which relief can be granted.",
    "I. PRELIMINARY STATEMENT. Plaintiff's complaint recites conclusory allegations of statutory violations without pleading factual matter sufficient to establish a plausible entitlement to relief under Bell Atlantic Corp. v. Twombly, 550 U.S. 544 (2007), and Ashcroft v. Iqbal, 556 U.S. 662 (2009).",
    "II. LEGAL STANDARD. To survive a motion to dismiss under Rule 12(b)(6), a complaint must contain sufficient factual matter, accepted as true, to state a claim to relief that is plausible on its face. Threadbare recitals of the elements of a cause of action, supported by mere conclusory statements, do not suffice.",
    "III. CONCLUSION. For the foregoing reasons, Defendant respectfully requests that this Court grant its Motion to Dismiss and enter judgment dismissing the First Amended Complaint with prejudice.",
  ]);
}

export function generateNotLegalDocx(): Uint8Array {
  return buildSimpleDocx([
    "CLASSIC BROWN-BUTTER CHOCOLATE CHIP COOKIE RECIPE",
    "Prep Time: 20 minutes | Bake Time: 11 minutes | Yield: 24 large bakery-style cookies.",
    "Ingredients: 2 and 1/4 cups all-purpose flour, 1 teaspoon baking soda, 1 teaspoon fine sea salt, 1 cup unsalted butter (browned and cooled), 3/4 cup packed dark brown sugar, 1/2 cup granulated white sugar, 2 large eggs at room temperature, 2 teaspoons pure vanilla extract, and 2 cups semisweet chocolate chunks.",
    "Step 1: Preheat your oven to 375 degrees Fahrenheit (190 degrees Celsius) and line two rimmed baking sheets with parchment paper.",
    "Step 2: Whisk the flour, baking soda, and sea salt together in a medium mixing bowl. In a separate large bowl, beat the cooled brown butter with both sugars until glossy, then whisk in the eggs and vanilla extract.",
    "Step 3: Fold the dry flour mixture into the wet ingredients just until no streaks remain, then fold in the chocolate chunks. Scoop two-tablespoon mounds onto the prepared sheets and bake for 10 to 12 minutes until the edges are golden brown and the centers remain soft.",
  ]);
}

/**
 * Generates a realistic SaaS Master Services Agreement with `paragraphCount` distinct ~120-word
 * paragraphs so it reliably splits into multiple ~3k-token chunks (default 60 paragraphs ≈ 7,200 words).
 */
export function buildMultiChunkDocx(paragraphCount = 60): Uint8Array {
  const paragraphs: string[] = [
    "SAAS MASTER SERVICES AGREEMENT AND ENTERPRISE SUBSCRIPTION SCHEDULE",
    "This SaaS Master Services Agreement (the \"MSA\") is entered into by and between CloudScale Software Inc. (\"Provider\") and Horizon Financial Holdings LLC (\"Customer\") governing Customer's subscription access to Provider's hosted enterprise cloud platform, APIs, and related professional services.",
  ];

  const topics = [
    "Subscription Access and Authorized Users",
    "Service Level Availability and Uptime Credits",
    "Fees, Invoicing, and Payment Terms",
    "Customer Data Ownership and Security Controls",
    "Confidentiality and Non-Disclosure Obligations",
    "Intellectual Property Rights and Feedback License",
    "Representations, Warranties, and Disclaimers",
    "Mutual Indemnification and Defense Procedures",
    "Limitation of Liability and Super-Cap Exclusions",
    "Term, Renewal, Termination, and Transition Assistance",
  ];

  for (let i = 1; i <= paragraphCount; i++) {
    const topic = topics[(i - 1) % topics.length];
    paragraphs.push(
      `Section ${i}. ${topic} (Clause Ref MSA-${String(i).padStart(3, "0")}). ` +
        `During the active Subscription Term for Order Schedule ${i}, Provider shall maintain commercially reasonable administrative, physical, and technical safeguards designed to protect Customer Data processed within the SaaS platform against accidental or unlawful destruction, loss, alteration, or unauthorized disclosure. ` +
        `Customer shall designate an authorized technical administrator for Module ${i} who will manage role-based permissions, audit logs, and annual compliance attestations under SOC 2 Type II standards. ` +
        `Any material change to the service level commitments, fee escalations exceeding five percent per renewal year, or liability cap allocations under Clause Ref MSA-${String(i).padStart(3, "0")} requires a written amendment executed by duly authorized officers of both Provider and Customer prior to taking legal effect.`,
    );
  }

  return buildSimpleDocx(paragraphs);
}

function escapePdfString(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function assemblePdf14(objects: string[]): Uint8Array {
  const header = "%PDF-1.4\n";
  const parts: string[] = [header];
  const offsets: number[] = [0]; // Object 0 is free head
  let byteLen = textEncoder.encode(header).length;

  for (let i = 0; i < objects.length; i++) {
    offsets.push(byteLen);
    const objStr = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    parts.push(objStr);
    byteLen += textEncoder.encode(objStr).length;
  }

  const xrefStart = byteLen;
  const xrefLines: string[] = [
    "xref",
    `0 ${objects.length + 1}`,
    "0000000000 65535 f ",
  ];
  for (let i = 1; i <= objects.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n `);
  }
  const trailer =
    xrefLines.join("\n") +
    `\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  parts.push(trailer);

  return textEncoder.encode(parts.join(""));
}

/**
 * Generates a valid PDF 1.4 document with an extractable Helvetica text layer.
 */
export function generateTextPdf(
  title = "MUTUAL NON-DISCLOSURE AGREEMENT",
  lines?: string[],
): Uint8Array {
  const bodyLines = lines ?? [
    title,
    "This Mutual Non-Disclosure Agreement is entered into between Acme Robotics Corp and Meridian Systems Inc.",
    "1. Confidentiality. Each party shall protect the other party's Confidential Information using reasonable care.",
    "2. Use Restriction. Confidential Information shall be used solely to evaluate a business relationship.",
    "3. Term and Survival. This Agreement continues for three years from the Effective Date.",
    "4. Governing Law. This Agreement is governed by the laws of the State of Delaware.",
  ];

  const streamOps: string[] = ["BT", "/F1 11 Tf", "72 740 Td", "16 TL"];
  for (let i = 0; i < bodyLines.length; i++) {
    const escaped = escapePdfString(bodyLines[i]);
    if (i === 0) {
      streamOps.push(`(${escaped}) Tj`);
    } else {
      streamOps.push(`T* (${escaped}) Tj`);
    }
  }
  streamOps.push("ET");
  const streamContent = streamOps.join("\n");
  const streamLength = textEncoder.encode(streamContent).length;

  return assemblePdf14([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${streamLength} >>\nstream\n${streamContent}\nendstream`,
  ]);
}

/**
 * Generates a valid PDF 1.4 document with zero text operators (simulates an image-only scanned PDF).
 */
export function generateScannedPdf(): Uint8Array {
  const graphicsOnly = "q\n0.95 0.95 0.95 rg\n72 72 468 648 re\nf\nQ";
  const streamLength = textEncoder.encode(graphicsOnly).length;

  return assemblePdf14([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>",
    `<< /Length ${streamLength} >>\nstream\n${graphicsOnly}\nendstream`,
  ]);
}

/**
 * Load fixture from `<repo>/fixtures/<name>` if present and non-empty; otherwise generate in-memory.
 */
export function getFixture(name: FixtureName): Uint8Array {
  const diskPath = join(REPO_ROOT, "fixtures", name);
  if (existsSync(diskPath)) {
    const buf = readFileSync(diskPath);
    if (buf.length > 0) {
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
  }

  switch (name) {
    case "small.docx":
    case "small-nda.docx":
      return generateCleanNdaDocx();
    case "counterparty-redlined.docx":
      return generateCounterpartyRedlinedDocx();
    case "other-agreement.docx":
      return generateOtherAgreementDocx();
    case "non-agreement-legal.docx":
      return generateNonAgreementLegalDocx();
    case "not-legal.docx":
      return generateNotLegalDocx();
    case "text.pdf":
      return generateTextPdf();
    case "scanned.pdf":
      return generateScannedPdf();
  }
}

/**
 * Independently unpacks a `.docx` ZIP buffer and inspects tracked changes and comments.
 */
export function inspectDocxZip(bytes: Uint8Array): DocxInspection {
  const entriesMap = readZipEntries(bytes);
  const entries = Array.from(entriesMap.keys());

  const docBytes = entriesMap.get("word/document.xml");
  if (!docBytes) {
    throw new Error(`DOCX archive is missing word/document.xml (entries: ${entries.join(", ")})`);
  }
  const documentXml = textDecoder.decode(docBytes);

  const commentsBytes = entriesMap.get("word/comments.xml");
  const commentsXml = commentsBytes ? textDecoder.decode(commentsBytes) : null;

  const insMatches = [...documentXml.matchAll(/<w:ins\b([^>]*)>/g)];
  const delMatches = [...documentXml.matchAll(/<w:del\b([^>]*)>/g)];
  const insertionCount = insMatches.length;
  const deletionCount = delMatches.length;
  const hasTrackedChanges = insertionCount > 0 || deletionCount > 0;

  const authorSet = new Set<string>();
  for (const m of [...insMatches, ...delMatches]) {
    const attrs = m[1] ?? "";
    const authorMatch = attrs.match(/\bw:author="([^"]*)"/);
    if (authorMatch && authorMatch[1]) {
      authorSet.add(decodeXml(authorMatch[1]));
    }
  }

  const comments: DocxCommentInfo[] = [];
  if (commentsXml) {
    const commentRegex = /<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g;
    for (const m of commentsXml.matchAll(commentRegex)) {
      const attrs = m[1] ?? "";
      const inner = m[2] ?? "";
      const idMatch = attrs.match(/\bw:id="([^"]*)"/);
      const authorMatch = attrs.match(/\bw:author="([^"]*)"/);
      const textRuns: string[] = [];
      for (const t of inner.matchAll(/<w:t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:t>/g)) {
        textRuns.push(decodeXml(t[1] ?? ""));
      }
      comments.push({
        id: idMatch ? idMatch[1] : "",
        author: authorMatch ? decodeXml(authorMatch[1]) : "",
        text: textRuns.join("").trim(),
      });
    }
  }

  return {
    entries,
    documentXml,
    commentsXml,
    hasTrackedChanges,
    insertionCount,
    deletionCount,
    trackedChangeAuthors: Array.from(authorSet),
    comments,
  };
}
