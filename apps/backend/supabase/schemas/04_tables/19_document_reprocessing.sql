-- One-off tables for scripts/reprocess-documents.ts. Service role only: RLS
-- without policies. The backups hold document text; drop the tables once the
-- reprocessing is verified.
-- No foreign key to documents: the log row survives a deleted document.
CREATE TABLE IF NOT EXISTS "public"."document_reprocessing_log" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    "run_id" "uuid" NOT NULL,
    "document_id" INTEGER NOT NULL,
    -- reprocessed, restored, skipped_no_text or failed
    "status" "text" NOT NULL,
    "error_message" "text",
    "old_chunk_count" INTEGER,
    "new_chunk_count" INTEGER,
    "old_num_pages" INTEGER,
    "created_at" TIMESTAMP WITH TIME ZONE DEFAULT "now" () NOT NULL
);

CREATE INDEX IF NOT EXISTS "idx_document_reprocessing_log_document_id" ON "public"."document_reprocessing_log" USING "btree" ("document_id");

-- ordinal: position of the chunk in the document, starting at 1
CREATE TABLE IF NOT EXISTS "public"."document_reprocessing_new_chunks" (
    "document_id" INTEGER NOT NULL REFERENCES "public"."documents" ("id") ON DELETE CASCADE,
    "ordinal" INTEGER NOT NULL,
    "content" "text" NOT NULL,
    "page" INTEGER NOT NULL,
    "chunk_index" INTEGER NOT NULL,
    "chunk_mistral_embedding" "extensions"."vector" (1024) NOT NULL,
    "header" "text",
    "footer" "text",
    PRIMARY KEY ("document_id", "ordinal")
);

-- id: the original document_chunks.id / document_summaries.id
CREATE TABLE IF NOT EXISTS "public"."document_reprocessing_chunk_backups" (
    "id" INTEGER PRIMARY KEY,
    "document_id" INTEGER NOT NULL REFERENCES "public"."documents" ("id") ON DELETE CASCADE,
    "content" "text" NOT NULL,
    "page" INTEGER NOT NULL,
    "chunk_index" INTEGER NOT NULL,
    "chunk_mistral_embedding" "extensions"."vector" (1024),
    "header" "text",
    "footer" "text"
);

CREATE INDEX IF NOT EXISTS "idx_document_reprocessing_chunk_backups_document_id" ON "public"."document_reprocessing_chunk_backups" USING "btree" ("document_id");

CREATE TABLE IF NOT EXISTS "public"."document_reprocessing_summary_backups" (
    "id" INTEGER PRIMARY KEY,
    "document_id" INTEGER NOT NULL REFERENCES "public"."documents" ("id") ON DELETE CASCADE,
    "summary" "text" NOT NULL,
    "short_summary" "text",
    "tags" "text" [] NOT NULL,
    "summary_jina_embedding" "extensions"."vector" (1024)
);

CREATE INDEX IF NOT EXISTS "idx_document_reprocessing_summary_backups_document_id" ON "public"."document_reprocessing_summary_backups" USING "btree" ("document_id");

ALTER TABLE "public"."document_reprocessing_log" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."document_reprocessing_new_chunks" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."document_reprocessing_chunk_backups" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."document_reprocessing_summary_backups" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."document_reprocessing_log",
"public"."document_reprocessing_new_chunks",
"public"."document_reprocessing_chunk_backups",
"public"."document_reprocessing_summary_backups"
FROM
    "anon",
    "authenticated";

GRANT ALL ON TABLE "public"."document_reprocessing_log",
"public"."document_reprocessing_new_chunks",
"public"."document_reprocessing_chunk_backups",
"public"."document_reprocessing_summary_backups" TO "service_role";
