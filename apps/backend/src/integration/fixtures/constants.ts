import { resolve } from "path";

export const defaultDocumentName = "default_document.pdf";
export const defaultDocumentPath = resolve(
	process.cwd(),
	`./src/integration/fixtures/${defaultDocumentName}`,
);

// 3 blank pages, AES-256 encrypted (PDF 2.0, /V 5 /R 6) with an empty user password
export const encryptedDocumentPath = resolve(
	process.cwd(),
	"./src/integration/fixtures/encrypted_document.pdf",
);
export const encryptedDocumentNumPages = 3;

// Word file with a footnote, a comment, a header with a table and a footer
export const docxEdgeCasesPath = resolve(
	process.cwd(),
	"./src/integration/fixtures/docx-edge-cases.docx",
);

// Word file with one table of 300,000 cells
export const docxOverCellLimitPath = resolve(
	process.cwd(),
	"./src/integration/fixtures/docx-over-cell-limit.docx",
);

// Semicolon CSV with German decimal commas ("12,5")
export const csvDecimalCommaPath = resolve(
	process.cwd(),
	"./src/integration/fixtures/csv-decimal-delimiter.csv",
);

// DOCX whose ZIP directory declares 1,000 bytes for an XML part of 7.8 MB
export const forgedSizeWordPath = resolve(
	process.cwd(),
	"./src/integration/fixtures/forged-size.docx",
);

// defaultDocument data for `documents` table
export const file_size = 36884;
export const num_pages = 1;
export const folder_id = null;
export const created_at = new Date().toISOString();
export const processing_finished_at = new Date().toISOString();

// defaultDocument data for `document_summaries`table
export const summary = `**Zusammenfassung:**

Das Dokument "UI Test Doc" enthält einen Platzhaltext (Lorem Ipsum), der typischerweise in der Druck- und Designbranche verwendet wird, um Layouts zu testen. Der Text selbst hat keine inhaltliche Bedeutung und dient lediglich als Platzhalter. Er beginnt mit den bekannten Worten "Lorem ipsum dolor sit amet" und setzt sich mit weiteren lateinisch anmutenden Wörtern fort, die keinen sinnvollen Inhalt tragen. Der Text dient dazu, die visuelle Darstellung und das Layout von Dokumenten oder Benutzeroberflächen zu überprüfen, ohne dass der eigentliche Inhalt ablenkt.`;
export const tags = [
	"UI Test Doc",
	"Lorem ipsum",
	"Dolor sit amet",
	"Consetetur",
	"Sadipscing",
	"Elitr",
	"Diam",
	"Nonumy",
	"Eirmod",
	"Tempor",
];
export const short_summary = `Lorem Ipsum Platzhaltertext`;
export const chunk_mistral_embedding = `[${Array(1024).fill(0.0001).join(",")}]`;

// defaultDocument data for `document_chunks` table
export const content = `# UI Test Doc 
 Lorem ipsum dolor sit amet, consetetur sadipscing elitr, sed diam nonumy eirmod tempor invidunt ut labore et dolore magna aliquyam erat, sed diam voluptua. At vero eos et accusam et justo duo dolores et ea rebum. Stet clita kasd gubergren, no sea takimata sanctus est Lorem ipsum dolor sit amet.`;
export const page = 1;
export const chunk_index = 0;
