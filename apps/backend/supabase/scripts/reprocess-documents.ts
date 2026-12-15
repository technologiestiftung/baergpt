/* eslint-disable no-console */
/**
 * Reprocesses existing DOCX, MD, XLSX and CSV documents. Dry run unless
 * --execute is set; --limit=N stops after N documents. One run at a time.
 *
 * Undo: SELECT document_id, restore_document_reprocessing(run_id, document_id)
 *       FROM document_reprocessing_log WHERE run_id = '<run id>' AND status = 'reprocessed';
 */
import { randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { config } from "../../src/config";
import { DOCUMENT_PROCESSING_VERSION } from "../../src/constants";
import { serviceRoleDbClient as supabase } from "../../src/supabase";
import { PrivilegedDbService } from "../../src/services/db-service/privileged-db-service";
import { DocumentExtractionService } from "../../src/services/document-extraction-service";
import { EmbeddingService } from "../../src/services/embedding-service";
import { GenerationService } from "../../src/services/generation-service";
import type { Document } from "../../src/types/common";

// No PDFs: they would go through OCR again
const FILE_TYPES = ["docx", "md", "xlsx", "csv"];
const CANDIDATES_PER_QUERY = 100;
const CONCURRENCY = 3;
const INSERT_BATCH_SIZE = 100;
const MARKDOWN_IMAGE = /!\[[^\][]*\]\([^()]*\)/g;

const options = process.argv.slice(2);
const isDryRun = !options.includes("--execute");
const limitOption = options.find((option) => option.startsWith("--limit="));
const limit = limitOption ? Number(limitOption.split("=")[1]) : Infinity;
const runId = randomUUID();
// One CSV row per document: ids and numbers only, no document text
const startedAt = new Date().toISOString().slice(0, 19).replace(/:/g, "-");
const reportPath = `reprocessing-report-${isDryRun ? "dry-run" : "run"}-${startedAt}Z-${runId}.csv`;

const dbService = new PrivilegedDbService(supabase);
const extractionService = new DocumentExtractionService();
const embeddingService = new EmbeddingService(dbService);
const generationService = new GenerationService(dbService);

type StoredDocument = Document & { id: number };

type Result = {
	status: "reprocessed" | "would_reprocess" | "skipped_no_text" | "failed";
	oldChunks?: number;
	newChunks?: number;
	shortestChunk?: number;
	longestChunk?: number;
	error?: string;
};

async function assertSafeToRun(): Promise<void> {
	const hasUnknownOption = options.some(
		(option) => option !== "--execute" && !/^--limit=[1-9]\d*$/.test(option),
	);
	if (hasUnknownOption) {
		throw new Error(
			`Usage: [--execute] [--limit=N], got "${options.join(" ")}".`,
		);
	}

	const { hostname } = new URL(config.supabaseUrl);
	const isLocal = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].includes(
		hostname,
	);
	if (!isLocal && process.env.ALLOW_REMOTE_REPROCESSING !== "true") {
		throw new Error(
			`Refusing to run against "${config.supabaseUrl}". Set ALLOW_REMOTE_REPROCESSING=true if this is intended.`,
		);
	}
	console.log(
		`Target: ${config.supabaseUrl}, NODE_ENV: ${config.nodeEnv}, summary model: ${config.defaultDocumentProcessingModel}, embedding model: ${config.mistralEmbeddingModel}`,
	);
	if (isDryRun) {
		return;
	}

	// NODE_ENV=test replaces Mistral with mocks, which would overwrite real documents
	if (config.nodeEnv === "test" || !config.defaultDocumentProcessingModel) {
		throw new Error(
			"Refusing to write with NODE_ENV=test or without a summary model.",
		);
	}
	// Fails here, before any model call, if the migration is missing
	const { error } = await supabase
		.from("document_reprocessing_new_chunks")
		.select("document_id", { head: true });
	if (error) {
		throw error;
	}
}

/** Reprocessed documents get a version, so an interrupted run resumes here */
async function listCandidates(
	afterId: number,
	candidatesPerQuery: number,
): Promise<StoredDocument[]> {
	const { data, error } = await supabase
		.from("documents")
		.select("id, source_url, source_type, created_at")
		.is("processing_version", null)
		.not("processing_finished_at", "is", null)
		.or(
			FILE_TYPES.map((fileType) => `source_url.ilike."%.${fileType}"`).join(
				",",
			),
		)
		.gt("id", afterId)
		.order("id", { ascending: true })
		.limit(candidatesPerQuery);
	if (error) {
		throw error;
	}
	// Without user ids, so no token usage is booked on the owner's account
	return data.map(({ created_at, ...document }) => ({
		...document,
		created_at: created_at ?? new Date().toISOString(),
	}));
}

async function download({
	source_url,
	source_type,
}: StoredDocument): Promise<Uint8Array> {
	const bucket = ["public_document", "default_document"].includes(source_type)
		? "public_documents"
		: "documents";
	const { data, error } = await supabase.storage
		.from(bucket)
		.download(source_url);
	if (error) {
		throw new Error("Download from storage failed", { cause: error.message });
	}
	return new Uint8Array(await data.arrayBuffer());
}

const ZIP_END_RECORD = 0x06054b50;
const ZIP_DIRECTORY_ENTRY = 0x02014b50;
const ZIP_END_RECORD_BYTES = 22;
const ZIP_DIRECTORY_ENTRY_BYTES = 46;
const ZIP_MAX_COMMENT_BYTES = 65535;

/** Total size the ZIP directory declares (DOCX, XLSX), which is what xberg checks */
function readUnpackedBytes(fileBytes: Uint8Array): number | null {
	const view = new DataView(
		fileBytes.buffer,
		fileBytes.byteOffset,
		fileBytes.byteLength,
	);
	// The end record is the last thing in the file, before an optional comment
	const lowestStart = Math.max(
		0,
		view.byteLength - ZIP_END_RECORD_BYTES - ZIP_MAX_COMMENT_BYTES,
	);
	let endRecord = view.byteLength - ZIP_END_RECORD_BYTES;
	while (
		endRecord >= lowestStart &&
		view.getUint32(endRecord, true) !== ZIP_END_RECORD
	) {
		endRecord--;
	}
	if (endRecord < lowestStart) {
		return null;
	}

	const entryCount = view.getUint16(endRecord + 10, true);
	let entry = view.getUint32(endRecord + 16, true);
	let total = 0;
	for (let index = 0; index < entryCount; index++) {
		if (
			entry + ZIP_DIRECTORY_ENTRY_BYTES > view.byteLength ||
			view.getUint32(entry, true) !== ZIP_DIRECTORY_ENTRY
		) {
			return null;
		}
		total += view.getUint32(entry + 24, true);
		// Fixed part, then file name, extra field and comment
		entry +=
			ZIP_DIRECTORY_ENTRY_BYTES +
			view.getUint16(entry + 28, true) +
			view.getUint16(entry + 30, true) +
			view.getUint16(entry + 32, true);
	}
	return total;
}

async function clearNewChunks(documentId: number): Promise<void> {
	const { error } = await supabase
		.from("document_reprocessing_new_chunks")
		.delete()
		.eq("document_id", documentId);
	if (error) {
		throw error;
	}
}

async function reprocess(
	document: StoredDocument,
	fileBytes: Uint8Array,
): Promise<Result> {
	const { parsedPages, numPages, headerText, footerText } =
		await extractionService.extractDocument(fileBytes, document);

	// Image-only documents still contain a placeholder per image
	const hasText = parsedPages.some(({ content }) =>
		/[\p{L}\p{N}]/u.test(content.replace(MARKDOWN_IMAGE, "")),
	);
	if (!hasText) {
		return { status: "skipped_no_text" };
	}

	const { count: oldChunks, error: countError } = await supabase
		.from("document_chunks")
		.select("id", { count: "exact", head: true })
		.eq("document_id", document.id);
	if (countError) {
		throw countError;
	}
	const measure = (chunks: { content: string }[]) => {
		const lengths = chunks.map(({ content }) => content.length);
		return {
			oldChunks: oldChunks ?? 0,
			newChunks: chunks.length,
			shortestChunk: Math.min(...lengths),
			longestChunk: Math.max(...lengths),
		};
	};
	if (isDryRun) {
		const chunks = embeddingService.chunkPages(parsedPages, document);
		return { status: "would_reprocess", ...measure(chunks) };
	}

	// Waits for both, so a failed summary never leaves the embedding call running
	const [summaryResult, embeddingResult] = await Promise.allSettled([
		generationService.summarize(
			parsedPages,
			config.defaultDocumentProcessingModel,
			document,
		),
		embeddingService.batchEmbed(parsedPages, document),
	]);
	if (summaryResult.status === "rejected") {
		throw summaryResult.reason;
	}
	if (embeddingResult.status === "rejected") {
		throw embeddingResult.reason;
	}
	const { summary, shortSummary, tags } = summaryResult.value;
	const chunks = embeddingResult.value;

	// New chunks go to a side table first, so the search never sees old and new together
	await clearNewChunks(document.id);
	const rows = chunks.map(
		({ content, page, chunkIndex, embedding }, index) => ({
			document_id: document.id,
			ordinal: index + 1,
			content,
			page,
			chunk_index: chunkIndex,
			chunk_mistral_embedding: JSON.stringify(embedding),
			header: index === 0 ? headerText : null,
			footer: index === 0 ? footerText : null,
		}),
	);
	try {
		for (let start = 0; start < rows.length; start += INSERT_BATCH_SIZE) {
			const { error: insertError } = await supabase
				.from("document_reprocessing_new_chunks")
				.insert(rows.slice(start, start + INSERT_BATCH_SIZE));
			if (insertError) {
				throw insertError;
			}
		}

		// One transaction: backs up the old rows, reuses the chunk ids, writes the log row
		const { error: swapError } = await supabase.rpc(
			"apply_document_reprocessing",
			{
				p_run_id: runId,
				p_document_id: document.id,
				p_chunk_count: chunks.length,
				p_summary: summary,
				p_short_summary: shortSummary,
				p_tags: tags,
				p_num_pages: numPages,
				p_processing_version: DOCUMENT_PROCESSING_VERSION,
			},
		);
		if (swapError) {
			throw swapError;
		}
	} finally {
		await clearNewChunks(document.id).catch(console.error);
	}
	return { status: "reprocessed", ...measure(chunks) };
}

/** Full messages can quote document text, so only a code is stored */
function toErrorCode(error: {
	message?: string;
	code?: string;
	name?: string;
}) {
	if (error.message?.startsWith("failed.")) {
		return error.message;
	}
	return error.code ?? error.name ?? "unknown";
}

/** A document that fails keeps its old state */
async function reprocessAndReport(document: StoredDocument): Promise<Result> {
	let fileBytes: Uint8Array | undefined;
	let result: Result;
	try {
		fileBytes = await download(document);
		result = await reprocess(document, fileBytes);
	} catch (error) {
		console.error(`document ${document.id}:`, error);
		result = { status: "failed", error: toErrorCode(error ?? {}) };
	}
	const unpackedBytes = fileBytes ? readUnpackedBytes(fileBytes) : null;

	if (!isDryRun && result.status !== "reprocessed") {
		const { error } = await supabase.from("document_reprocessing_log").insert({
			run_id: runId,
			document_id: document.id,
			status: result.status,
			error_message: result.error,
		});
		if (error) {
			console.error(`document ${document.id}: log row not written`, error);
		}
	}
	const row = [
		document.id,
		document.source_url.split(".").pop(),
		result.status,
		result.oldChunks,
		result.newChunks,
		result.shortestChunk,
		result.longestChunk,
		unpackedBytes === null ? null : (unpackedBytes / 1024 / 1024).toFixed(1),
		`"${(result.error ?? "").replace(/"/g, '""')}"`,
	];
	await appendFile(reportPath, `${row.join(",")}\n`);
	console.log(`document ${document.id}: ${result.status}`);
	return result;
}

const statusCounts: Record<string, number> = {};
let afterId = 0;
let remaining = limit;

async function reprocessPage(documents: StoredDocument[]): Promise<void> {
	while (remaining > 0) {
		const document = documents.shift();
		if (!document) {
			return;
		}
		remaining--;
		afterId = Math.max(afterId, document.id);
		const { status, error } = await reprocessAndReport(document);
		statusCounts[status] = (statusCounts[status] ?? 0) + 1;

		// Documents without usable text don't count, or a run with --limit
		// would get stuck on them: they stay candidates forever
		const hasNoUsableText =
			status === "skipped_no_text" || error?.startsWith("failed.");
		if (hasNoUsableText) {
			remaining++;
		}
	}
}

async function reprocessDocuments(): Promise<void> {
	await assertSafeToRun();
	console.log(
		`${isDryRun ? "Dry run" : "Run"} ${runId}, report: ${reportPath}`,
	);
	await appendFile(
		reportPath,
		"document_id,file_type,status,old_chunks,new_chunks,shortest_chunk_characters,longest_chunk_characters,unpacked_mb,error\n",
	);

	while (remaining > 0) {
		const documents = await listCandidates(afterId, CANDIDATES_PER_QUERY);
		if (documents.length === 0) {
			break;
		}
		await Promise.all(
			Array.from({ length: CONCURRENCY }, () => reprocessPage(documents)),
		);
	}

	console.table(statusCounts);
	process.exit(statusCounts.failed ? 1 : 0);
}

reprocessDocuments().catch((error) => {
	console.error(error);
	process.exit(1);
});
