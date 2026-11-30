import type { Document, ExtractionResult, ParsedPage } from "../types/common";
import { config } from "../config";
import { Mistral } from "@mistralai/mistralai";
import { createBufferView, getHash } from "../utils";
import { countTokens } from "./token-utils";
import { captureError } from "../monitoring/capture-error";
import {
	extractSpreadsheetWithXberg,
	extractWordWithXberg,
	type WordExtraction,
} from "./xberg-extraction";
import { definePDFJSModule, getDocumentProxy } from "unpdf";
import { ocrTempFileName } from "../constants";
import { mockOcrPages, mockWordToPdf } from "./external-mocks";

const isTestMode = config.nodeEnv === "test";

// unpdf bundles the modern pdf.js build, which relies on JS features Node lacks
// (e.g. Math.sumPrecise). The legacy build ships polyfills for them.
const pdfjsReady = definePDFJSModule(
	() => import("pdfjs-dist/legacy/build/pdf.mjs"),
);

export class DocumentExtractionService {
	async extractDocument(
		fileBytes: Uint8Array,
		document: Document,
	): Promise<ExtractionResult> {
		const fileName = document.source_url.split("/").pop();
		const checksum = getHash(fileBytes);
		const fileSize = fileBytes.byteLength;
		const lowerCaseFileName = fileName.toLowerCase();

		if (lowerCaseFileName.endsWith(".docx")) {
			const wordExtractor = new WordDocumentExtractionService();
			const { content, headerText, footerText } =
				await wordExtractor.extractWordDocument(fileBytes, fileName);

			// xberg's DOCX page numbers don't match Word's, so the text stays one page
			return {
				document: document,
				fileSize: fileSize,
				numPages: 1,
				checksum: checksum,
				parsedPages: [
					{
						content,
						pageNumber: 1,
						tokenCount: countTokens(content),
					},
				],
				headerText,
				footerText,
			};
		}

		if (
			lowerCaseFileName.endsWith(".xlsx") ||
			lowerCaseFileName.endsWith(".csv")
		) {
			const spreadsheetExtractor = new ExcelExtractionService();
			const pages = await spreadsheetExtractor.extractExcelDocument(
				fileBytes,
				fileName,
			);

			return {
				document: document,
				fileSize: fileSize,
				numPages: pages.length,
				checksum: checksum,
				parsedPages: pages,
			};
		}

		if (lowerCaseFileName.endsWith(".md")) {
			const markdownContent = extractMarkdownDocument(fileBytes);

			return {
				document: document,
				fileSize: fileSize,
				numPages: 1,
				checksum: checksum,
				parsedPages: [
					{
						content: markdownContent,
						pageNumber: 1,
						tokenCount: countTokens(markdownContent),
					},
				],
			};
		}

		// Use lightweight parsing to determine page count without leaving memory footprint
		const numPages = await this.getPdfPageCount(fileBytes);
		const parsedPages = await this.extractPdfAsMarkdownPages(fileBytes);

		return {
			document: document,
			fileSize: fileSize,
			numPages: numPages,
			checksum: checksum,
			parsedPages: parsedPages,
		};
	}

	/**
	 * Extracts markdown content from a PDF file without writing to disk and returns it as pages
	 * @returns An array of parsed PDF pages, each containing its markdown content, page number and tokenCount
	 */
	async extractPdfAsMarkdownPages(pdfBytes: Uint8Array): Promise<ParsedPage[]> {
		const fileSizeMb = pdfBytes.byteLength / (1024 * 1024);
		if (fileSizeMb > config.fileUploadLimitMb) {
			throw new Error(
				`PDF file size ${fileSizeMb.toFixed(2)} MB exceeds upload limit of ${config.fileUploadLimitMb} MB.`,
			);
		}

		const ocrService = new MistralOCRService();

		return ocrService.extractTextFromPdfWithMistral(pdfBytes);
	}

	/**
	 * Lightweight PDF page counter using unpdf.
	 */
	async getPdfPageCount(pdfBytes: Uint8Array): Promise<number> {
		// Create a copy to avoid detaching the original ArrayBuffer
		const pdfBytesCopy = new Uint8Array(pdfBytes);
		await pdfjsReady;
		const pdf = await getDocumentProxy(pdfBytesCopy);
		const numPages = pdf.numPages;
		return numPages;
	}
}

function decodeMarkdownText(fileBytes: Uint8Array): string {
	if (fileBytes[0] === 0xff && fileBytes[1] === 0xfe) {
		return new TextDecoder("utf-16le").decode(fileBytes);
	}
	if (fileBytes[0] === 0xfe && fileBytes[1] === 0xff) {
		return new TextDecoder("utf-16be").decode(fileBytes);
	}
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(fileBytes);
	} catch {
		return new TextDecoder("windows-1252").decode(fileBytes);
	}
}

const MAX_CONTROL_CHARACTER_RATIO = 0.01;

function countBinaryControlCharacters(text: string): number {
	let count = 0;
	for (let index = 0; index < text.length; index++) {
		const charCode = text.charCodeAt(index);
		const isAllowedWhitespace = [0x09, 0x0a, 0x0c, 0x0d].includes(charCode);
		const isC0 = charCode < 0x20;
		const isC1 = charCode >= 0x80 && charCode <= 0x9f;
		if ((isC0 || isC1) && !isAllowedWhitespace) {
			count++;
		}
	}
	return count;
}

export function extractMarkdownDocument(fileBytes: Uint8Array): string {
	const text = decodeMarkdownText(fileBytes);

	if (
		text.includes("\u0000") ||
		countBinaryControlCharacters(text) >
			text.length * MAX_CONTROL_CHARACTER_RATIO
	) {
		throw new Error("failed.format", {
			cause: "markdown file contains binary content",
		});
	}

	const content = text.trim();
	if (!content) {
		throw new Error("failed.format", { cause: "markdown file is empty" });
	}

	return content;
}

/**
 * XLSX and CSV via xberg: Markdown tables, one page per sheet.
 * A class so tests can stub `extractExcelDocument`.
 */
export class ExcelExtractionService {
	async extractExcelDocument(
		fileBytes: Uint8Array,
		fileName: string,
	): Promise<ParsedPage[]> {
		return extractSpreadsheetWithXberg(fileBytes, fileName);
	}
}

export class WordDocumentExtractionService {
	/** DOCX via xberg: Markdown with tables, lists and footnotes, without comments */
	async extractWordDocument(
		fileBytes: Uint8Array,
		fileName: string,
	): Promise<WordExtraction> {
		return extractWordWithXberg(fileBytes, fileName);
	}

	async convertWordToPdf(args: {
		fileName: string;
		wordDoc: Buffer;
	}): Promise<Uint8Array> {
		const { fileName, wordDoc } = args;

		if (isTestMode) {
			return mockWordToPdf();
		}

		const form = new FormData();
		const bytes = new Uint8Array(
			wordDoc.buffer,
			wordDoc.byteOffset,
			wordDoc.byteLength,
		);
		const blob = new Blob([bytes]);
		form.append("files", blob, fileName);

		const endpoint = new URL(
			"/forms/libreoffice/convert",
			config.gotenbergUrl,
		).toString();
		const authHeader = `Basic ${Buffer.from(
			`${config.gotenbergApiBasicAuthUsername}:${config.gotenbergApiBasicAuthPassword}`,
		).toString("base64")}`;

		const res = await fetch(endpoint, {
			method: "POST",
			headers: {
				Authorization: authHeader,
				Accept: "application/pdf",
			},
			body: form,
		});
		if (!res.ok) {
			throw new Error(`HTTP ${res.status} ${await res.text()}`);
		}
		return new Uint8Array(await res.arrayBuffer());
	}
}

export class MistralOCRService {
	/**
	 * A function (not a const) so it can be mocked in tests
	 * that assert the real internal logic of specific
	 * methods, e.g. `extractTextFromPdfWithMistral()`.
	 */
	shouldMockExternalServices(): boolean {
		return config.nodeEnv === "test";
	}

	async extractTextFromPdfWithMistral(
		pdfBytes: Uint8Array,
	): Promise<ParsedPage[]> {
		if (this.shouldMockExternalServices()) {
			return mockOcrPages();
		}

		const client = new Mistral({ apiKey: config.mistralApiKey });

		const buffer = createBufferView(pdfBytes);

		const uploaded_pdf = await client.files.upload({
			file: {
				fileName: ocrTempFileName,
				content: buffer as Uint8Array<ArrayBuffer>,
			},
			purpose: "ocr",
		});

		try {
			const ocrResponse = await client.ocr.process({
				model: "mistral-ocr-latest",
				document: {
					type: "file",
					fileId: uploaded_pdf.id,
				},
			});

			if (!ocrResponse.pages || ocrResponse.pages.length === 0) {
				throw new Error("No pages found in OCR response");
			}

			return ocrResponse.pages.map((page, index) => ({
				content: page.markdown,
				pageNumber: index + 1,
				tokenCount: countTokens(page.markdown),
			}));
		} finally {
			try {
				await client.files.delete({ fileId: uploaded_pdf.id });
			} catch (error) {
				if (error?.status !== 404 && error?.statusCode !== 404) {
					captureError(error);
				}
			}
		}
	}
}
