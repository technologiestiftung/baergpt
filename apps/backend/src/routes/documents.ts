import crypto from "crypto";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { UserScopedDbService } from "../services/db-service/user-scoped-db-service";
import { EmbeddingService } from "../services/embedding-service";
import { GenerationService } from "../services/generation-service";
import { captureError } from "../monitoring/capture-error";
import {
	Document,
	DefaultDocumentDeletionError,
	DocumentNotFoundError,
	DuplicateDocumentError,
} from "../types/common";
import { ZodError } from "zod";
import { ValidationService } from "../services/validation-service";
import { logMemory } from "../monitoring/memory-logger";
import { config } from "../config";

const documents = new Hono();

documents.post("/process", async (c: Context) =>
	streamSSE(c, async (stream) => {
		const userClient = c.get("UserScopedDbClient");
		const userScopedDbService = new UserScopedDbService(userClient);
		const embeddingService = new EmbeddingService(userScopedDbService);
		const generationService = new GenerationService(userScopedDbService);
		const validationService = new ValidationService(userScopedDbService);

		let documentId: number | null = null;

		const userId: string = c.get("authenticatedUserId");
		const reqId =
			config.nodeEnv === "production"
				? crypto.randomUUID().slice(0, 8)
				: (userId?.slice(0, 8) ?? "no-user");

		try {
			logMemory("doc:start", reqId);
			// Parse and validate request body
			const body = await c.req.parseBody();

			// Validate document request (path, folder ownership, file existence)
			const {
				sourceUrl,
				sourceType,
				createdAt,
				llmModel,
				bucket,
				file,
				folderId,
				accessGroupId,
			} = await validationService.validateDocumentRequest({
				body,
				userId,
			});

			await stream.writeSSE({
				data: JSON.stringify({
					status: "processing",
				}),
			});

			// Step 1: Extract document content (no DB record created yet)
			const documentForExtraction = {
				source_url: sourceUrl,
				source_type: sourceType,
				created_at: createdAt,
			};

			const extractionResult = await userScopedDbService.extractDocument(
				documentForExtraction,
				file,
			);

			logMemory(
				`doc:after-extract (pages=${extractionResult.numPages}, size=${extractionResult.fileSize})`,
				reqId,
			);

			if (sourceType === "personal_document") {
				const existingDocument =
					await userScopedDbService.findAvailableDocumentByChecksum(
						userId,
						extractionResult.checksum,
					);
				if (existingDocument) {
					throw new DuplicateDocumentError(
						existingDocument.file_name ?? undefined,
					);
				}
			}

			// Step 2: Process document (embed and summarize)
			// Always use authenticated user ID, never trust client input for owned_by_user_id
			const documentForProcessing: Document = {
				folder_id: folderId ?? undefined,
				owned_by_user_id:
					sourceType === "personal_document" ? userId : undefined,
				created_at: createdAt,
				access_group_id: accessGroupId,
				uploaded_by_user_id:
					sourceType !== "personal_document" ? userId : undefined,
				source_url: sourceUrl,
				file_name: file.name,
				source_type: sourceType,
				file_checksum: extractionResult.checksum,
				file_size: extractionResult.fileSize,
				num_pages: extractionResult.numPages,
				processing_finished_at:
					sourceType === "personal_document" ? null : undefined,
			};

			const parsedPages = extractionResult.parsedPages;
			const [summaryData, embeddings] = await Promise.all([
				generationService.summarize(
					parsedPages,
					llmModel,
					documentForProcessing,
				),
				embeddingService.batchEmbed(parsedPages, documentForProcessing),
			]);

			logMemory(
				`doc:after-embed+summarize (chunks=${embeddings.length})`,
				reqId,
			);

			// The chunk rows to store: text and embedding vector per chunk. Header and
			// footer (DOCX only) are added to the first row afterwards, so they are
			// stored in their own columns but are part of neither the embedding vector
			// nor the chunk text, and therefore not of the full-text search either.
			const { headerText = null, footerText = null } = extractionResult;
			const chunksToStore = embeddings.map((chunk, index) =>
				index === 0 ? { ...chunk, headerText, footerText } : chunk,
			);

			// Step 3: Create complete document record
			documentId = await userScopedDbService.logProcessedDocument(
				documentForProcessing,
				summaryData,
				chunksToStore,
			);

			// Step 4: Upload file to storage
			await userScopedDbService.uploadFileToStorage(sourceUrl, file, bucket);

			if (c.req.raw.signal.aborted) {
				await cleanup({
					userScopedDbService,
					userId,
					documentId,
				});
				return stream.writeSSE({
					data: JSON.stringify({
						status: "canceled",
					}),
				});
			}

			// Users can't update public documents
			if (sourceType === "personal_document") {
				await userScopedDbService.markDocumentProcessed(documentId);
			}

			return stream.writeSSE({
				data: JSON.stringify({
					status: "successful",
					documentId,
				}),
			});
		} catch (error) {
			logMemory("doc:error", reqId);
			captureError(error);

			if (isFileFailure(error)) {
				return stream.writeSSE({
					data: JSON.stringify({
						status: error.message,
					}),
				});
			}

			if (error instanceof DuplicateDocumentError) {
				return stream.writeSSE({
					data: JSON.stringify({
						status: "failed.duplicate",
						existingFileName: error.existingFileName,
					}),
				});
			}

			// Handle Zod validation errors separately
			if (error instanceof ZodError) {
				const errors = error.issues
					.map((e) => `${e.path.join(".")}: ${e.message}`)
					.join("; ");
				return stream.writeSSE({
					data: JSON.stringify({
						status: "failed.generic",
						error: `Validation failed: ${errors}`,
					}),
				});
			}

			await cleanup({
				userScopedDbService,
				userId,
				documentId,
			});

			return stream.writeSSE({
				data: JSON.stringify({
					status: "failed.generic",
					error: "Internal Server Error",
				}),
			});
		}
	}),
);

documents.delete("/:documentId", async (c: Context) => {
	const userClient = c.get("UserScopedDbClient");
	const userScopedDbService = new UserScopedDbService(userClient);
	const documentId = c.req.param("documentId");
	const authenticatedUserId = c.get("authenticatedUserId");

	if (!authenticatedUserId) {
		return c.json({ error: "Unauthorized" }, 401);
	}
	const parsedDocumentId = Number(documentId);
	if (isNaN(parsedDocumentId)) {
		return c.json({ error: "Invalid document ID" }, 400);
	}

	try {
		await userScopedDbService.deleteDocument(
			parsedDocumentId,
			authenticatedUserId,
		);
		return c.body(null, 204);
	} catch (error) {
		if (error instanceof DocumentNotFoundError) {
			return c.json({ error: "Document not found" }, 404);
		}
		if (error instanceof DefaultDocumentDeletionError) {
			return c.json({ error: "Default documents cannot be deleted" }, 403);
		}
		captureError(error);
		return c.json({ error: "Internal Server Error" }, 500);
	}
});

async function cleanup(args: {
	userScopedDbService: UserScopedDbService;
	userId: string;
	documentId: number | null;
}) {
	const { userScopedDbService, userId, documentId } = args;

	if (documentId !== null) {
		try {
			await userScopedDbService.deleteDocument(documentId, userId);
		} catch (deleteDocumentError) {
			captureError(deleteDocumentError);
		}
	}
}

/**
 * Problems with the file itself, sent to the client as their own status:
 * - failed.format: not a supported or readable file
 * - failed.size: over the upload size limit
 * - failed.tooComplex: over xberg's limits (unpacked size, compression ratio,
 *   table cells, or a file that forges its size)
 */
const FILE_FAILURE_STATUSES = [
	"failed.format",
	"failed.size",
	"failed.tooComplex",
];

function isFileFailure(error: unknown): error is Error {
	return (
		error instanceof Error && FILE_FAILURE_STATUSES.includes(error.message)
	);
}

export default documents;
