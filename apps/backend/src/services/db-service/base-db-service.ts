import { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@repo/db-schema";

import { StorageApiError, StorageUnknownError } from "@supabase/storage-js";

import {
	type Document,
	type ExtractionResult,
	type StoredChunk,
	type HybridSearchResult,
	type KnowledgeBaseDocument,
	DocumentNotFoundError,
	DefaultDocumentDeletionError,
	DuplicateDocumentError,
} from "../../types/common";
import {
	DOCUMENT_PROCESSING_VERSION,
	ragSearchDefaults,
} from "../../constants";
import {
	DocumentExtractionService,
	WordDocumentExtractionService,
} from "../document-extraction-service";
import { captureError } from "../../monitoring/capture-error";
const documentExtraction = new DocumentExtractionService();
const wordExtractionService = new WordDocumentExtractionService();

const IN_PROGRESS_UPLOAD_TIMEOUT_MS = 120_000;
const IN_PROGRESS_UPLOAD_POLL_INTERVAL_MS = 1_000;
const ABANDONED_UPLOAD_AGE_MS = 30 * 60_000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export abstract class BaseContentDbService {
	protected abstract client: SupabaseClient<Database>;

	async logSummarizedDocument(
		summaryData: {
			summary: string;
			shortSummary: string;
			tags: string[];
		},
		documentData: Document,
	): Promise<void> {
		const { error } = await this.client.from("document_summaries").insert({
			owned_by_user_id: documentData.owned_by_user_id || null,
			summary: summaryData.summary,
			short_summary: summaryData.shortSummary,
			tags: summaryData.tags,
			document_id: documentData.id,
			folder_id: documentData.folder_id,
			access_group_id: documentData.access_group_id || null,
		});

		if (error) {
			throw error;
		}
		return;
	}
	async retrieveSummaries(documentIds: number[], folderIds: number[]) {
		const { data: summaries, error: summariesError } = await this.client.rpc(
			"get_document_summaries",
			{ input_document_ids: documentIds, input_folder_ids: folderIds },
		);

		if (summariesError) {
			throw summariesError;
		}

		return summaries;
	}

	/**
	 * Performs a hybrid search combining full-text and semantic vector search.
	 */
	async performHybridChunkSearch(
		embedding: number[],
		filterOptions: {
			queryText: string;
			allowed_document_ids?: number[];
			allowed_folder_ids?: number[];
		},
		maxChunks: number = ragSearchDefaults.chunk_limit,
	): Promise<HybridSearchResult[]> {
		const procedure = "hybrid_chunk_search";
		const { error, data } = await this.client.rpc(procedure, {
			query_text: filterOptions.queryText,
			query_embedding: JSON.stringify(embedding),
			match_count: maxChunks,
			allowed_document_ids: filterOptions.allowed_document_ids,
			allowed_folder_ids: filterOptions.allowed_folder_ids,
		});

		if (error) {
			throw error;
		}

		return data;
	}

	async uploadFileToStorage(
		sourceUrl: string,
		file: File,
		bucket: string,
	): Promise<void> {
		const { error: uploadError } = await this.client.storage
			.from(bucket)
			.upload(sourceUrl, file);

		if (uploadError) {
			throw uploadError;
		}

		if (/\.(docx?)$/i.test(sourceUrl)) {
			await this.savePdfPreview({ file, sourceUrl, bucket });
		}
	}

	// Word documents also have a PDF preview
	protected getStoragePaths(source_url: string): string[] {
		const paths = [source_url];
		if (/\.(docx?)$/i.test(source_url)) {
			paths.push(source_url.replace(/\.(docx?)$/i, ".pdf"));
		}
		return paths;
	}

	async deleteFileFromStorage(
		source_url: string,
		bucket: string,
	): Promise<void> {
		const { error: deletionError } = await this.client.storage
			.from(bucket)
			.remove(this.getStoragePaths(source_url));

		if (!deletionError) {
			return;
		}

		if (
			deletionError instanceof StorageApiError &&
			deletionError.status === 404
		) {
			console.warn(
				`Attempted to delete ${bucket}/${source_url}, but it was already gone.`,
			);
			return;
		}

		if (deletionError instanceof StorageUnknownError) {
			console.warn(
				`Transient storage error while deleting ${bucket}/${source_url}`,
				deletionError.originalError ?? deletionError,
			);
			return;
		}

		throw deletionError;
	}

	abstract updateUserColumnValue(
		userId: string,
		columnName: string,
		amount: number,
	): Promise<void>;

	abstract updateUsage(userId: string, tokenAmount: number): Promise<void>;

	/**
	 * Creates a complete document record with all metadata, summary, and embeddings in the database.
	 * Pass `processing_finished_at: null` to keep the document hidden from users
	 * until the caller sets it.
	 */
	async logProcessedDocument(
		document: Document,
		summaryData: {
			summary: string;
			shortSummary: string;
			tags: string[];
		},
		chunks: StoredChunk[],
	): Promise<number> {
		// 1. Insert Document
		const insertDocument = () =>
			this.client
				.from("documents")
				.insert({
					owned_by_user_id: document.owned_by_user_id || null,
					file_checksum: document.file_checksum,
					file_size: document.file_size,
					num_pages: document.num_pages,
					processing_finished_at:
						document.processing_finished_at === null
							? null
							: new Date().toISOString(),
					folder_id: document.folder_id || null,
					source_url: document.source_url,
					source_type: document.source_type,
					file_name:
						document.file_name ?? document.source_url?.split("/").pop(),
					created_at: document.created_at || new Date().toISOString(),
					access_group_id: document.access_group_id || null,
					uploaded_by_user_id: document.uploaded_by_user_id || null,
					processing_version: DOCUMENT_PROCESSING_VERSION,
				})
				.select("*");

		let { data, error } = await insertDocument();

		while (
			error?.code === "23505" &&
			error.message.includes("idx_documents_personal_checksum_unique") &&
			document.owned_by_user_id &&
			document.file_checksum
		) {
			const existingDocument = await this.findAvailableDocumentByChecksum(
				document.owned_by_user_id,
				document.file_checksum,
			);
			if (existingDocument) {
				throw new DuplicateDocumentError(
					existingDocument.file_name ?? undefined,
				);
			}
			({ data, error } = await insertDocument());
		}

		if (error) {
			throw error;
		}

		const newDocument = data[0];
		const documentId = newDocument.id;

		try {
			// 2. Insert Summary
			await this.logSummarizedDocument(summaryData, {
				...document,
				id: documentId,
			});

			// 3. Insert Embeddings
			await this.logEmbeddings(chunks, { ...document, id: documentId });

			// 4. Update user document count
			const userId = document.owned_by_user_id || document.uploaded_by_user_id;
			if (userId) {
				await this.updateUserDocumentCount(userId);
			}
		} catch (innerError) {
			await this.deleteDocumentById(documentId);
			throw innerError;
		}

		return documentId;
	}

	/**
	 * Cleanup helper for `logProcessedDocument`.
	 * Deletes a document by its ID after a partial save failure.
	 * Only logs errors rather than throwing them to avoid masking the original error.
	 */
	async deleteDocumentById(documentId: number): Promise<void> {
		const { bucket, sourceUrl } =
			await this.getStorageInformationForDocumentId(documentId);
		await this.deleteFileFromStorage(sourceUrl, bucket);

		const { error } = await this.client
			.from("documents")
			.delete()
			.eq("id", documentId);

		/**
		 * We are intentionally not throwing errors from this cleanup function to avoid masking
		 * the original error that caused the cleanup to be necessary.
		 */
		if (error) {
			captureError(error);
		}
	}

	async logEmbeddings(
		chunks: StoredChunk[],
		document: Document,
	): Promise<void> {
		const { error } = await this.client.from("document_chunks").insert(
			chunks.map(
				({ content, embedding, chunkIndex, page, headerText, footerText }) => ({
					owned_by_user_id: document.owned_by_user_id || null,
					content,
					chunk_mistral_embedding: JSON.stringify(embedding),
					chunk_index: chunkIndex,
					document_id: document.id,
					folder_id: document.folder_id,
					page,
					access_group_id: document.access_group_id || null,
					header: headerText ?? null,
					footer: footerText ?? null,
				}),
			),
		);

		if (error) {
			throw error;
		}
	}

	async extractDocument(
		document: Document,
		file: File,
	): Promise<ExtractionResult> {
		const fileBytes = await file.bytes();

		const extractionResult = await documentExtraction.extractDocument(
			fileBytes,
			document,
		);

		return extractionResult;
	}

	async savePdfPreview({
		file,
		bucket,
		sourceUrl,
	}: {
		file: File;
		bucket: string;
		sourceUrl: string;
	}) {
		const pdfPreviewUrl = sourceUrl.replace(/\.(docx?)$/i, ".pdf");

		const pdfBuffer = await wordExtractionService.convertWordToPdf({
			fileName: file.name,
			wordDoc: Buffer.from(await file.bytes()),
		});

		await this.uploadFileToStorage(
			pdfPreviewUrl,
			new File([pdfBuffer], file.name, {
				type: "application/pdf",
			}),
			bucket,
		);
	}

	// Updates the user's document count in the profiles table
	async updateUserDocumentCount(userId: string): Promise<void> {
		const { count, error: countError } = await this.client
			.from("documents")
			.select("*", { count: "exact", head: true })
			.eq("owned_by_user_id", userId);

		if (countError) {
			throw countError;
		}

		const documentCount = count || 0;
		const { error: updateError } = await this.client
			.from("profiles")
			.update({ num_documents: documentCount })
			.eq("id", userId);

		if (updateError) {
			throw updateError;
		}
	}

	async getUserAdminStatus(): Promise<boolean> {
		const { data: isAdmin } = await this.client.rpc("is_application_admin");
		return isAdmin;
	}

	async getMaintenanceModeStatus(): Promise<{ is_enabled: boolean }> {
		const { data, error } = await this.client.rpc(
			"get_maintenance_mode_status",
		);

		if (error) {
			throw error;
		}

		return { is_enabled: data };
	}

	async deleteDocument(documentId: number, userId: string): Promise<void> {
		const isAdmin = await this.getUserAdminStatus();

		let selectQuery = this.client
			.from("documents")
			.select("source_url, source_type, owned_by_user_id")
			.eq("id", documentId);

		// This security check is added in addition to an existing RLS policy which enforces this as well to make the logic more explicit
		// and also block deletion if a service role key is used bypassing RLS policies
		if (isAdmin) {
			// Admin can access their own docs OR docs with null owned_by_user_id
			selectQuery = selectQuery.or(
				`owned_by_user_id.eq.${userId},owned_by_user_id.is.null`,
			);
		} else {
			// Regular users can only access their own documents
			selectQuery = selectQuery.eq("owned_by_user_id", userId);
		}

		const { data: documentData, error: selectError } =
			await selectQuery.single();

		if (selectError || !documentData) {
			throw new DocumentNotFoundError(documentId);
		}
		if (documentData.source_type === "default_document") {
			throw new DefaultDocumentDeletionError(documentId);
		}

		let deleteQuery = this.client
			.from("documents")
			.delete({ count: "exact" })
			.eq("id", documentId);

		// This security check is added in addition to an existing RLS policy which enforces this as well to make the logic more explicit
		// and also block deletion if a service role key is used bypassing RLS policies
		if (isAdmin) {
			// Admin can delete their own docs OR docs with null owned_by_user_id
			deleteQuery = deleteQuery.or(
				`owned_by_user_id.eq.${userId},owned_by_user_id.is.null`,
			);
		} else {
			// Regular users can only delete their own documents
			deleteQuery = deleteQuery.eq("owned_by_user_id", userId);
		}

		const { error: deleteError, count: deletedDocumentsCount } =
			await deleteQuery;

		if (deleteError) {
			throw deleteError;
		}

		// Verify that the document was actually deleted
		if (!deletedDocumentsCount) {
			throw new DocumentNotFoundError(documentId);
		}

		const bucket = ["public_document", "default_document"].includes(
			documentData.source_type,
		)
			? "public_documents"
			: "documents";

		if ((isAdmin && bucket === "public_documents") || bucket === "documents") {
			await this.deleteFileFromStorage(documentData.source_url, bucket);
		}

		// Update the user's document count
		if (documentData.owned_by_user_id) {
			const documentCount = await this.getDocumentCountPerUser(
				documentData.owned_by_user_id,
			);

			const { error: updateError } = await this.client
				.from("profiles")
				.update({ num_documents: documentCount })
				.eq("id", documentData.owned_by_user_id);

			if (updateError) {
				throw updateError;
			}
		}
	}

	async getDocumentCountPerUser(userId: string): Promise<number> {
		const { count, error: countingError } = await this.client
			.from("documents")
			.select("*", { count: "exact", head: true })
			.eq("owned_by_user_id", userId);

		if (countingError) {
			throw countingError;
		}

		return count || 0;
	}

	async findDocumentByChecksum(
		userId: string,
		checksum: string,
	): Promise<{
		id: number;
		file_name: string | null;
		processing_finished_at: string | null;
		created_at: string | null;
	} | null> {
		const { data, error } = await this.client
			.from("documents")
			.select("id, file_name, processing_finished_at, created_at")
			.eq("owned_by_user_id", userId)
			.eq("file_checksum", checksum)
			.eq("source_type", "personal_document")
			.limit(1)
			.maybeSingle();

		if (error) {
			throw error;
		}

		return data;
	}

	/**
	 * Returns the finished document with this checksum, or null if there is none.
	 * Waits while a matching upload is still in progress, because it may still fail and be deleted.
	 */
	async findAvailableDocumentByChecksum(
		userId: string,
		checksum: string,
	): Promise<{ file_name: string | null } | null> {
		const deadline = Date.now() + IN_PROGRESS_UPLOAD_TIMEOUT_MS;

		while (Date.now() < deadline) {
			const document = await this.findDocumentByChecksum(userId, checksum);
			if (!document || document.processing_finished_at !== null) {
				return document;
			}
			if (isAbandonedUpload(document)) {
				try {
					if (await this.deleteAbandonedUpload(document.id)) {
						await this.updateUserDocumentCount(userId);
					}
					continue;
				} catch (deleteError) {
					captureError(deleteError);
				}
			}
			await wait(IN_PROGRESS_UPLOAD_POLL_INTERVAL_MS);
		}

		throw new Error("Timed out waiting for an in-progress upload");
	}

	async deleteAbandonedUpload(documentId: number): Promise<boolean> {
		const { data, error } = await this.client
			.from("documents")
			.delete()
			.eq("id", documentId)
			.is("processing_finished_at", null)
			.select("source_url");

		if (error) {
			throw error;
		}
		if (!data.length) {
			return false;
		}

		await this.deleteFileFromStorage(data[0].source_url, "documents");
		return true;
	}

	async markDocumentProcessed(documentId: number): Promise<void> {
		const { error } = await this.client
			.from("documents")
			.update({ processing_finished_at: new Date().toISOString() })
			.eq("id", documentId)
			.select("id")
			.single();

		if (error) {
			throw error;
		}
	}

	async getBaseKnowledgeDocuments(
		user_id: string,
	): Promise<KnowledgeBaseDocument[]> {
		const { data, error } = await this.client.rpc(
			"get_base_knowledge_documents",
			{
				input_user_id: user_id,
			},
		);

		if (error) {
			throw error;
		}

		return (data as KnowledgeBaseDocument[]) || [];
	}

	/**
	 * Validates that a folder belongs to a specific user.
	 * Returns true if the folder exists and belongs to the user, false otherwise.
	 */
	async validateFolderOwnership(
		folderId: number,
		userId: string,
	): Promise<boolean> {
		const { data, error } = await this.client
			.from("document_folders")
			.select("id")
			.eq("id", folderId)
			.eq("user_id", userId)
			.single();

		if (error) {
			// PGRST116 = no rows returned (folder doesn't exist or doesn't belong to user)
			if (error.code === "PGRST116") {
				return false;
			}
			throw error;
		}

		return data !== null;
	}

	/**
	 * Validates that a file exists in storage at the specified path.
	 * Returns true if the file exists, false otherwise.
	 */
	async validateFileExistsInStorage(
		sourceUrl: string,
		bucket: string,
	): Promise<boolean> {
		// Extract the folder (user_id or access_group_id) and filename from the path
		const pathParts = sourceUrl.split("/");
		if (pathParts.length < 2) {
			return false;
		}

		const folder = pathParts.slice(0, -1).join("/");
		const fileName = pathParts[pathParts.length - 1];

		const { data, error } = await this.client.storage
			.from(bucket)
			.list(folder, {
				search: fileName,
			});

		if (error) {
			captureError(error);
			return false;
		}

		return data?.some((file) => file.name === fileName) ?? false;
	}

	async getStorageInformationForDocumentId(
		documentId: number,
	): Promise<{ bucket: string; sourceUrl: string }> {
		const { data, error } = await this.client
			.from("documents")
			.select("source_url, source_type")
			.eq("id", documentId)
			.single();
		if (error) {
			throw error;
		}

		const bucket = ["public_document", "default_document"].includes(
			data.source_type,
		)
			? "public_documents"
			: "documents";

		return { bucket, sourceUrl: data.source_url };
	}
}

// created_at is set by the server when the upload request starts
function isAbandonedUpload({ created_at }: { created_at: string | null }) {
	return (
		created_at !== null &&
		Date.now() - Date.parse(created_at) > ABANDONED_UPLOAD_AGE_MS
	);
}
