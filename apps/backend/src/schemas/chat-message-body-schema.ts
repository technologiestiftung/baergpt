import { z } from "zod";

const MAX_MESSAGE_CONTENT_LENGTH = 4 * 1024 * 1024;
const MAX_MESSAGES = 10_000;
const MAX_ALLOWED_DOCUMENT_IDS = 10_000;
const MAX_ALLOWED_FOLDER_IDS = 1_000;
const MAX_ACTIVE_TOOLS = 20;
const MAX_IDENTIFIER_LENGTH = 64;

const LLM_MODEL_MESSAGE =
	"Invalid request: llm_model is required and must be a string";
const LLM_MODEL_TOO_LONG_MESSAGE = `Invalid request: llm_model must be at most ${MAX_IDENTIFIER_LENGTH} characters`;
const EMPTY_MESSAGES_MESSAGE =
	"Invalid request: empty messages array or last message has no content";
const TOO_MANY_MESSAGES_MESSAGE = `Invalid request: at most ${MAX_MESSAGES} messages are allowed`;
const EXTENDED_THINKING_MESSAGE =
	"Invalid request: extended_thinking must be a boolean";

const idSchema = z.number().int().positive();

const lastMessageHasContent = (messages: { content: string }[]) =>
	Boolean(messages.at(-1)?.content);

const chatMessageSchema = z.object({
	role: z.enum(["user", "assistant"]),
	content: z.string().max(MAX_MESSAGE_CONTENT_LENGTH),
	external_tool_context: z.boolean().optional(),
});

export const chatMessageBodySchema = z.object({
	llm_model: z
		.string({ error: LLM_MODEL_MESSAGE })
		.min(1)
		.max(MAX_IDENTIFIER_LENGTH, LLM_MODEL_TOO_LONG_MESSAGE),
	messages: z
		.array(chatMessageSchema, { error: EMPTY_MESSAGES_MESSAGE })
		.min(1)
		.max(MAX_MESSAGES, TOO_MANY_MESSAGES_MESSAGE)
		.refine(lastMessageHasContent),
	extended_thinking: z.boolean({ error: EXTENDED_THINKING_MESSAGE }).optional(),
	active_tools: z
		.array(z.string().max(MAX_IDENTIFIER_LENGTH))
		.max(MAX_ACTIVE_TOOLS)
		.optional(),
	chat_id: idSchema.nullable().optional(),
	allowed_document_ids: z
		.array(idSchema)
		.max(MAX_ALLOWED_DOCUMENT_IDS)
		.optional(),
	allowed_folder_ids: z.array(idSchema).max(MAX_ALLOWED_FOLDER_IDS).optional(),
	is_addressed_formal: z.boolean().nullable().optional(),
});

export type ChatMessageBody = z.infer<typeof chatMessageBodySchema>;
