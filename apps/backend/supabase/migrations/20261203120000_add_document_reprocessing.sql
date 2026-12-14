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

-- Swaps in the new chunks and the new summary in one transaction. Old chunk
-- rows are reused in order, so chunk ids cited in chats stay valid.
CREATE OR REPLACE FUNCTION "public"."apply_document_reprocessing" (
    "p_run_id" "uuid",
    "p_document_id" INTEGER,
    "p_chunk_count" INTEGER,
    "p_summary" "text",
    "p_short_summary" "text",
    "p_tags" "text" [],
    "p_num_pages" INTEGER,
    "p_processing_version" INTEGER
) RETURNS "void" LANGUAGE "plpgsql"
SET
    "search_path" TO ''
SET
    "statement_timeout" TO '60000' AS $$
DECLARE
    v_document public.documents%ROWTYPE;
    v_old_chunk_ids INTEGER[];
    v_old_chunk_count INTEGER;
    v_new_chunk_count INTEGER;
BEGIN
    -- The row lock makes a concurrent run, move or delete of the document wait
    SELECT * INTO v_document
    FROM public.documents
    WHERE id = p_document_id
    FOR UPDATE;

    IF NOT FOUND
        OR v_document.processing_finished_at IS NULL
        OR v_document.processing_version IS NOT NULL THEN
        RAISE EXCEPTION 'Document % is gone, unfinished or already processed', p_document_id;
    END IF;

    SELECT count(*) INTO v_new_chunk_count
    FROM public.document_reprocessing_new_chunks
    WHERE document_id = p_document_id;

    IF p_chunk_count < 1 OR v_new_chunk_count <> p_chunk_count THEN
        RAISE EXCEPTION 'Document %: expected % new chunks, found %',
            p_document_id, p_chunk_count, v_new_chunk_count;
    END IF;

    INSERT INTO public.document_reprocessing_chunk_backups
        (id, document_id, content, page, chunk_index, chunk_mistral_embedding, header, footer)
    SELECT id, document_id, content, page, chunk_index, chunk_mistral_embedding, header, footer
    FROM public.document_chunks
    WHERE document_id = p_document_id;

    INSERT INTO public.document_reprocessing_summary_backups
        (id, document_id, summary, short_summary, tags, summary_jina_embedding)
    SELECT id, document_id, summary, short_summary, tags, summary_jina_embedding
    FROM public.document_summaries
    WHERE document_id = p_document_id;

    v_old_chunk_ids := ARRAY(
        SELECT id FROM public.document_chunks
        WHERE document_id = p_document_id
        ORDER BY page, chunk_index, id
    );
    v_old_chunk_count := cardinality(v_old_chunk_ids);

    -- The n-th old row gets the content of the n-th new chunk
    UPDATE public.document_chunks AS chunk
    SET content = new_chunk.content,
        page = new_chunk.page,
        chunk_index = new_chunk.chunk_index,
        chunk_mistral_embedding = new_chunk.chunk_mistral_embedding,
        header = new_chunk.header,
        footer = new_chunk.footer
    FROM unnest(v_old_chunk_ids) WITH ORDINALITY AS old_chunk (id, ordinal)
    JOIN public.document_reprocessing_new_chunks AS new_chunk
        ON new_chunk.document_id = p_document_id AND new_chunk.ordinal = old_chunk.ordinal
    WHERE chunk.id = old_chunk.id;

    -- More new chunks than old rows: insert the rest
    INSERT INTO public.document_chunks
        (document_id, owned_by_user_id, access_group_id, folder_id, content, page, chunk_index, chunk_mistral_embedding, header, footer)
    SELECT p_document_id, v_document.owned_by_user_id, v_document.access_group_id, v_document.folder_id,
        content, page, chunk_index, chunk_mistral_embedding, header, footer
    FROM public.document_reprocessing_new_chunks
    WHERE document_id = p_document_id AND ordinal > v_old_chunk_count
    ORDER BY ordinal;

    -- Fewer new chunks than old rows: delete the rest
    DELETE FROM public.document_chunks
    WHERE id = ANY (v_old_chunk_ids[p_chunk_count + 1:]);

    -- summary_jina_embedding belonged to the old summary text
    UPDATE public.document_summaries
    SET summary = p_summary,
        short_summary = p_short_summary,
        tags = p_tags,
        summary_jina_embedding = NULL
    WHERE document_id = p_document_id;

    IF NOT FOUND THEN
        INSERT INTO public.document_summaries
            (document_id, owned_by_user_id, access_group_id, folder_id, summary, short_summary, tags)
        VALUES (p_document_id, v_document.owned_by_user_id, v_document.access_group_id, v_document.folder_id,
            p_summary, p_short_summary, p_tags);
    END IF;

    UPDATE public.documents
    SET processing_version = p_processing_version,
        num_pages = p_num_pages
    WHERE id = p_document_id;

    INSERT INTO public.document_reprocessing_log
        (run_id, document_id, status, old_chunk_count, new_chunk_count, old_num_pages)
    VALUES (p_run_id, p_document_id, 'reprocessed', v_old_chunk_count, p_chunk_count, v_document.num_pages);

    DELETE FROM public.document_reprocessing_new_chunks
    WHERE document_id = p_document_id;
END;
$$;

REVOKE ALL ON FUNCTION "public"."apply_document_reprocessing"
FROM
    PUBLIC,
    "anon",
    "authenticated";

GRANT
EXECUTE ON FUNCTION "public"."apply_document_reprocessing" TO "service_role";

-- Undoes apply_document_reprocessing for one document of one run: restores
-- chunks and summary under their original ids.
CREATE OR REPLACE FUNCTION "public"."restore_document_reprocessing" ("p_run_id" "uuid", "p_document_id" INTEGER) RETURNS "text" LANGUAGE "plpgsql"
SET
    "search_path" TO ''
SET
    "statement_timeout" TO '60000' AS $$
DECLARE
    v_document public.documents%ROWTYPE;
    v_log public.document_reprocessing_log%ROWTYPE;
    v_backup_chunk_count INTEGER;
BEGIN
    SELECT * INTO v_document
    FROM public.documents
    WHERE id = p_document_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN 'nothing_to_restore';
    END IF;

    SELECT * INTO v_log
    FROM public.document_reprocessing_log
    WHERE document_id = p_document_id AND status IN ('reprocessed', 'restored')
    ORDER BY id DESC
    LIMIT 1;

    IF v_log.status IS DISTINCT FROM 'reprocessed' OR v_log.run_id <> p_run_id THEN
        RETURN 'nothing_to_restore';
    END IF;

    SELECT count(*) INTO v_backup_chunk_count
    FROM public.document_reprocessing_chunk_backups
    WHERE document_id = p_document_id;

    -- Never empty a document whose backup is gone
    IF v_backup_chunk_count <> v_log.old_chunk_count THEN
        RAISE EXCEPTION 'Document %: backup has % chunks, expected %',
            p_document_id, v_backup_chunk_count, v_log.old_chunk_count;
    END IF;

    -- Ownership and folder from the document row: it may have been moved since
    DELETE FROM public.document_chunks
    WHERE document_id = p_document_id;

    INSERT INTO public.document_chunks
        (id, document_id, owned_by_user_id, access_group_id, folder_id, content, page, chunk_index, chunk_mistral_embedding, header, footer)
    SELECT id, p_document_id, v_document.owned_by_user_id, v_document.access_group_id, v_document.folder_id,
        content, page, chunk_index, chunk_mistral_embedding, header, footer
    FROM public.document_reprocessing_chunk_backups
    WHERE document_id = p_document_id;

    DELETE FROM public.document_summaries
    WHERE document_id = p_document_id;

    INSERT INTO public.document_summaries
        (id, document_id, owned_by_user_id, access_group_id, folder_id, summary, short_summary, tags, summary_jina_embedding)
    SELECT id, p_document_id, v_document.owned_by_user_id, v_document.access_group_id, v_document.folder_id,
        summary, short_summary, tags, summary_jina_embedding
    FROM public.document_reprocessing_summary_backups
    WHERE document_id = p_document_id;

    DELETE FROM public.document_reprocessing_chunk_backups
    WHERE document_id = p_document_id;

    DELETE FROM public.document_reprocessing_summary_backups
    WHERE document_id = p_document_id;

    UPDATE public.documents
    SET processing_version = NULL,
        num_pages = v_log.old_num_pages
    WHERE id = p_document_id;

    INSERT INTO public.document_reprocessing_log (run_id, document_id, status)
    VALUES (v_log.run_id, p_document_id, 'restored');

    RETURN 'restored';
END;
$$;

REVOKE ALL ON FUNCTION "public"."restore_document_reprocessing"
FROM
    PUBLIC,
    "anon",
    "authenticated";

GRANT
EXECUTE ON FUNCTION "public"."restore_document_reprocessing" TO "service_role";
