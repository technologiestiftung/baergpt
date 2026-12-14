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
