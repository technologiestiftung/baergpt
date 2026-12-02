import type { Context } from "hono";
import type { z } from "zod";

type ValidateJsonBodyResult<T> =
	{ data: T; response: null } | { data: null; response: Response };

const INVALID_JSON_MESSAGE = "Invalid JSON in request body";
const FALLBACK_ISSUE_MESSAGE = "Invalid request body";

export async function validateJsonBody<Schema extends z.ZodType>(
	c: Context,
	schema: Schema,
): Promise<ValidateJsonBodyResult<z.output<Schema>>> {
	let body: unknown;
	try {
		body = await c.req.json();
	} catch {
		return rejectWith(c, INVALID_JSON_MESSAGE);
	}

	const result = await schema.safeParseAsync(body, {
		error: () => FALLBACK_ISSUE_MESSAGE,
	});
	if (!result.success) {
		return rejectWith(c, result.error.issues[0].message);
	}

	return { data: result.data, response: null };
}

function rejectWith(c: Context, message: string) {
	return { data: null, response: c.json({ error: message }, 400) };
}
