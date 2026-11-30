import {
	ContentLayer,
	extract,
	ExtractInputKind,
	type DocumentNode,
	type ExtractedDocument,
	type ExtractionConfig,
} from "@xberg-io/xberg";
import type { ParsedPage } from "../types/common";
import { captureError } from "../monitoring/capture-error";
import { countTokens } from "./token-utils";

const BYTES_PER_MB = 1024 * 1024;

/**
 * Limits for untrusted uploads. xberg's defaults allow 500 MB of unpacked data
 * but only 100,000 table cells. 200,000 cells keep xberg at roughly 130 MB
 * (measured: about 650 MB per million cells); of the existing XLSX/CSV files
 * only a few have more. A file over a limit is rejected as a whole
 * ("failed.tooComplex"), never stored in part.
 */
const BASE_CONFIG: ExtractionConfig = {
	outputFormat: "markdown",
	escapeMarkdown: false,
	useCache: false,
	disableOcr: true,
	securityLimits: {
		maxArchiveSize: 100 * BYTES_PER_MB,
		maxCompressionRatio: 100,
		maxTableCells: 200_000,
	},
};

// xberg reports limit violations as generic "Parsing error"s; these parts of
// the message identify them, including files that lie about their unpacked size
const LIMIT_VIOLATION_PATTERN =
	/Security limit exceeded|Security violation|ZIP bomb|larger than its declared uncompressed size/i;

export type WordExtraction = {
	content: string;
	headerText: string | null;
	footerText: string | null;
};

async function extractWithXberg({
	fileBytes,
	fileName,
	includeDocumentStructure = false,
	extractPages = false,
}: {
	fileBytes: Uint8Array;
	fileName: string;
	/** DOCX: needed for headers and footers */
	includeDocumentStructure?: boolean;
	/** XLSX: one page per sheet. Not for DOCX, whose page numbers don't match Word's */
	extractPages?: boolean;
}): Promise<ExtractedDocument> {
	let result;
	try {
		result = await extract(
			{ kind: ExtractInputKind.Bytes, bytes: fileBytes, filename: fileName },
			{
				...BASE_CONFIG,
				includeDocumentStructure,
				...(extractPages ? { pages: { extractPages: true } } : {}),
			},
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const status = LIMIT_VIOLATION_PATTERN.test(message)
			? "failed.tooComplex"
			: "failed.format";
		throw new Error(status, { cause: error });
	}

	const errorMessages = (result.errors ?? []).map(({ message }) => message);
	if (errorMessages.length > 0) {
		throw new Error("failed.format", { cause: errorMessages.join("; ") });
	}

	const [document] = result.results ?? [];
	if (!document) {
		throw new Error("failed.format", { cause: "xberg returned no document" });
	}
	return document;
}

/**
 * Word comments are reviewers' remarks, not document content. xberg puts a
 * marker "[cmt:0]" into the text and a definition block at the end:
 *
 *   [^cmt0]:
 *       KOMMENTAR: Zahl bitte prüfen
 *
 * Footnotes ("[^1]") use the same format and stay.
 */
export function removeWordComments(content: string): string {
	const keptLines: string[] = [];
	let isInCommentDefinition = false;

	for (const line of content.split("\n")) {
		if (/^\[\^cmt\d+\]:/.test(line)) {
			isInCommentDefinition = true;
			continue;
		}
		const isDefinitionContinuation = line.startsWith("    ") || line === "";
		if (isInCommentDefinition && isDefinitionContinuation) {
			continue;
		}
		isInCommentDefinition = false;
		keptLines.push(line.replace(/\[cmt:\d+\]/g, ""));
	}

	return keptLines
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

const FOOTNOTE_DEFINITION_START = /^\[\^([^\]]+)\]:\s*(.*)$/;
const FOOTNOTE_REFERENCE = /\[\^([^\]]+)\](?!:)/g;

/** Footnote definitions ("[^1]:" plus indented lines) and the text without them */
function splitFootnoteDefinitions(content: string): {
	text: string;
	definitions: Map<string, string>;
} {
	const definitions = new Map<string, string>();
	const textLines: string[] = [];
	let currentLabel: string | null = null;

	for (const line of content.split("\n")) {
		const definitionStart = FOOTNOTE_DEFINITION_START.exec(line);
		if (definitionStart) {
			const [, label, firstLine] = definitionStart;
			currentLabel = label;
			definitions.set(label, firstLine.trim());
			continue;
		}
		const isDefinitionContinuation = line.startsWith("    ") || line === "";
		if (currentLabel !== null && isDefinitionContinuation) {
			const previousText = definitions.get(currentLabel) ?? "";
			definitions.set(currentLabel, `${previousText} ${line.trim()}`.trim());
			continue;
		}
		currentLabel = null;
		textLines.push(line);
	}

	return { text: textLines.join("\n"), definitions };
}

/**
 * xberg puts all footnote definitions at the end of the document, far from the
 * text that cites them, so a chunk with that text misses the note. Writes each
 * footnote's text in place of its marker:
 *
 *   Absatz mit Fußnote[^1]  →  Absatz mit Fußnote (Fußnote 1: Quelle Amt für Statistik.)
 *
 * Pipes are escaped so a footnote inside a table cell doesn't split the cell.
 * Definitions that are never referenced stay at the end.
 */
export function inlineFootnotes(content: string): string {
	const { text, definitions } = splitFootnoteDefinitions(content);
	if (definitions.size === 0) {
		return content;
	}

	const referencedLabels = new Set<string>();
	const inlinedText = text.replace(
		FOOTNOTE_REFERENCE,
		(marker: string, label: string) => {
			const definition = definitions.get(label);
			if (definition === undefined) {
				return marker;
			}
			referencedLabels.add(label);
			return ` (Fußnote ${label}: ${definition.replace(/\|/g, "\\|")})`;
		},
	);

	const unreferencedFootnotes = [...definitions]
		.filter(([label]) => !referencedLabels.has(label))
		.map(([label, definition]) => `Fußnote ${label}: ${definition}`);

	return [inlinedText.trim(), ...unreferencedFootnotes].join("\n\n").trim();
}

/**
 * Header/footer line as plain text, or "" if it carries no content: drops
 * underline tags and bold markers, empty formatting runs ("**\t\t**") and
 * bare page numbers ("2").
 */
function toPlainFurnitureLine(line: string): string {
	const plainLine = line
		.replace(/<\/?u>/g, "")
		.replace(/\*\*/g, "")
		.trim();
	const hasLetterOrDigit = /[\p{L}\p{N}]/u.test(plainLine);
	const isPageNumber = /^\d+$/.test(plainLine);
	return hasLetterOrDigit && !isPageNumber ? plainLine : "";
}

/** Distinct texts of one content layer (header or footer), one per line */
function readLayerText(
	nodes: DocumentNode[],
	layer: ContentLayer,
): string | null {
	const lines = nodes
		.filter(({ contentLayer }) => contentLayer === layer)
		.flatMap(({ content }) =>
			"text" in content ? content.text.split("\n") : [],
		)
		.map(toPlainFurnitureLine)
		.filter((line) => line !== "");
	const distinctLines = [...new Set(lines)];
	return distinctLines.length > 0 ? distinctLines.join("\n") : null;
}

export async function extractWordWithXberg(
	fileBytes: Uint8Array,
	fileName: string,
): Promise<WordExtraction> {
	const document = await extractWithXberg({
		fileBytes,
		fileName,
		includeDocumentStructure: true,
	});
	// Headers and footers are not part of `content`, only of the structure
	const nodes = document.document?.nodes ?? [];

	return {
		content: inlineFootnotes(removeWordComments(document.content ?? "")),
		headerText: readLayerText(nodes, ContentLayer.Header),
		footerText: readLayerText(nodes, ContentLayer.Footer),
	};
}

/**
 * xberg doesn't throw when a spreadsheet exceeds the table-cell limit, it only
 * warns: an XLSX sheet is skipped (stored empty), and a CSV falls back to plain
 * text without line breaks. Both warnings mention `max_table_cells`.
 */
function isCellLimitWarning({ message }: { message: string }): boolean {
	return message.includes("max_table_cells");
}

/**
 * XLSX: one page per sheet ("## Sheet name" + table). CSV: a single page.
 * A file that exceeds the cell limit is rejected as a whole instead of being
 * stored with sheets missing or as unusable plain text.
 */
export async function extractSpreadsheetWithXberg(
	fileBytes: Uint8Array,
	fileName: string,
): Promise<ParsedPage[]> {
	const document = await extractWithXberg({
		fileBytes,
		fileName,
		extractPages: true,
	});

	const warnings = document.processingWarnings ?? [];
	const cellLimitWarnings = warnings.filter(isCellLimitWarning);
	if (cellLimitWarnings.length > 0) {
		throw new Error("failed.tooComplex", {
			cause: cellLimitWarnings.map(({ message }) => message).join("; "),
		});
	}
	if (warnings.length > 0) {
		captureError(
			new Error(
				`Spreadsheet extraction warnings: ${warnings
					.map(({ source, message }) => `${source}: ${message}`)
					.join("; ")}`,
			),
		);
	}

	// CSV has no pages in xberg's result, so its whole content is one page
	const xbergPages: { pageNumber: number; content?: string }[] =
		document.pages && document.pages.length > 0
			? document.pages
			: [{ pageNumber: 1, content: document.content ?? "" }];

	return xbergPages.map(({ pageNumber, content }) => {
		const pageContent = (content ?? "").trim();
		return {
			content: pageContent,
			pageNumber,
			tokenCount: countTokens(pageContent),
		};
	});
}
