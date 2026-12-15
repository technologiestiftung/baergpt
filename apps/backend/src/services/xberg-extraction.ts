import {
	ContentLayer,
	extract,
	ExtractInputKind,
	type DocumentNode,
	type ExtractedDocument,
	type ExtractionConfig,
} from "@xberg-io/xberg";
import { config } from "../config";
import type { ParsedPage } from "../types/common";
import { countTokens } from "./token-utils";

const BYTES_PER_MB = 1024 * 1024;

const BASE_CONFIG: ExtractionConfig = {
	outputFormat: "markdown",
	escapeMarkdown: false,
	useCache: false,
	disableOcr: true,
	contentFilter: { includeHiddenText: false, includeComments: false },
};

// xberg reports limit violations as generic parsing errors
const CELL_LIMIT_PATTERN = /Table cell limit exceeded/i;
const ARCHIVE_VIOLATION_PATTERN =
	/Security limit exceeded|Security violation|ZIP bomb|larger than its declared uncompressed size/i;

function toFailureStatus(message: string): string {
	if (CELL_LIMIT_PATTERN.test(message)) {
		return "failed.tooManyCells";
	}
	if (ARCHIVE_VIOLATION_PATTERN.test(message)) {
		return "failed.contentSize";
	}
	return "failed.format";
}

export type WordExtraction = {
	content: string;
	headerText: string | null;
	footerText: string | null;
};

async function extractWithXberg({
	fileBytes,
	fileName,
	maxUnpackedMb,
	includeHeadersAndFooters = false,
	extractPages = false,
}: {
	fileBytes: Uint8Array;
	fileName: string;
	maxUnpackedMb: number;
	includeHeadersAndFooters?: boolean;
	extractPages?: boolean;
}): Promise<ExtractedDocument> {
	let result;
	try {
		result = await extract(
			{ kind: ExtractInputKind.Bytes, bytes: fileBytes, filename: fileName },
			{
				...BASE_CONFIG,
				// xberg's defaults are 500 MB unpacked and 100,000 table cells. It needs
				// about 650 MB per million cells (measured with short numeric cells).
				securityLimits: {
					maxArchiveSize: maxUnpackedMb * BYTES_PER_MB,
					maxCompressionRatio: 100,
					maxTableCells: config.maxTableCells,
				},
				...(includeHeadersAndFooters
					? {
							includeDocumentStructure: true,
							contentFilter: {
								...BASE_CONFIG.contentFilter,
								includeHeaders: true,
								includeFooters: true,
							},
						}
					: {}),
				...(extractPages ? { pages: { extractPages: true } } : {}),
			},
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(toFailureStatus(message), { cause: error });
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

/** A warning can mean incomplete text, which is stored anyway */
function logWarnings({ processingWarnings = [] }: ExtractedDocument): void {
	for (const { source, message } of processingWarnings) {
		console.warn(`xberg warning (${source}): ${message}`);
	}
}

const FOOTNOTE_DEFINITION_START = /^\[\^([^\]]+)\]:\s*(.*)$/;
const FOOTNOTE_REFERENCE = /\[\^([^\]]+)\](?!:)/g;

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
 * xberg puts footnote definitions at the end of the document, where a chunk
 * citing them would miss the note:
 *
 *   Absatz mit Fußnote[^1]  →  Absatz mit Fußnote (Fußnote 1: Quelle Amt für Statistik.)
 *
 * Pipes are escaped to keep table cells intact.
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

// xberg returns empty formatting runs ("**\t\t**") and page number fields ("2")
function toPlainFurnitureLine(line: string): string {
	const plainLine = line
		.replace(/<\/?u>/g, "")
		.replace(/\*\*/g, "")
		.trim();
	const hasLetterOrDigit = /[\p{L}\p{N}]/u.test(plainLine);
	const isPageNumber = /^\d+$/.test(plainLine);
	return hasLetterOrDigit && !isPageNumber ? plainLine : "";
}

function readLayerText(
	nodes: DocumentNode[],
	layer: ContentLayer,
): string | null {
	const lines = nodes
		.filter(({ contentLayer }) => contentLayer === layer)
		.flatMap(({ content }) => {
			if (content.node_type === "table") {
				return (content.grid.cells ?? []).map(
					({ content: cellText }) => cellText,
				);
			}
			return "text" in content ? content.text.split("\n") : [];
		})
		.map(toPlainFurnitureLine)
		.filter((line) => line !== "");
	const distinctLines = [...new Set(lines)];
	return distinctLines.length > 0 ? distinctLines.join("\n") : null;
}

export async function extractWordWithXberg(
	fileBytes: Uint8Array,
	fileName: string,
): Promise<WordExtraction> {
	const maxUnpackedMb = config.maxUnpackedMbDocx;
	const document = await extractWithXberg({
		fileBytes,
		fileName,
		maxUnpackedMb,
	});
	logWarnings(document);
	// xberg only returns headers and footers when it also appends them to the
	// text, hence a second extraction
	const documentWithHeadersAndFooters = await extractWithXberg({
		fileBytes,
		fileName,
		maxUnpackedMb,
		includeHeadersAndFooters: true,
	});
	const nodes = documentWithHeadersAndFooters.document?.nodes ?? [];

	return {
		content: inlineFootnotes(document.content ?? ""),
		headerText: readLayerText(nodes, ContentLayer.Header),
		footerText: readLayerText(nodes, ContentLayer.Footer),
	};
}

// Over the cell limit xberg only warns: it cuts the XLSX sheet that crosses the
// limit and skips every sheet after it, or returns the CSV as plain text
function isCellLimitWarning({ message }: { message: string }): boolean {
	return message.includes("max_table_cells");
}

export async function extractSpreadsheetWithXberg(
	fileBytes: Uint8Array,
	fileName: string,
): Promise<ParsedPage[]> {
	const document = await extractWithXberg({
		fileBytes,
		fileName,
		maxUnpackedMb: config.maxUnpackedMbXlsx,
		extractPages: true,
	});

	const cellLimitWarnings = (document.processingWarnings ?? []).filter(
		isCellLimitWarning,
	);
	if (cellLimitWarnings.length > 0) {
		throw new Error("failed.tooManyCells", {
			cause: cellLimitWarnings.map(({ message }) => message).join("; "),
		});
	}
	logWarnings(document);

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
