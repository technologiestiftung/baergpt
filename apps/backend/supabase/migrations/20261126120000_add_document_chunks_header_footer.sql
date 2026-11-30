-- Running header and footer of a page, stored on the first chunk of that page
-- (DOCX: the whole document is one page). Not part of the embedding or the
-- full-text search.
ALTER TABLE "public"."document_chunks"
ADD COLUMN IF NOT EXISTS "header" TEXT,
ADD COLUMN IF NOT EXISTS "footer" TEXT;
