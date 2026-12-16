-- Raise the personal system prompt limit from 500 to 1500 characters.
ALTER TABLE public.profiles
DROP CONSTRAINT IF EXISTS personal_system_prompt_length;

ALTER TABLE public.profiles
ADD CONSTRAINT personal_system_prompt_length CHECK (CHAR_LENGTH(personal_system_prompt) <= 1500);
