import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { z } from "zod";
import { validateJsonBody } from "./validate-json-body";

const givenSchema = z.object({
	name: z.string({ error: "name must be a string" }).max(5, "name too long"),
	count: z.number().int().optional(),
});

function post(body: string, schema: z.ZodType = givenSchema) {
	const app = new Hono().post("/", async (c) => {
		const parsedBody = await validateJsonBody(c, schema);
		if (parsedBody.response) {
			return parsedBody.response;
		}
		return c.json(parsedBody.data);
	});

	return app.request("/", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body,
	});
}

describe("validateJsonBody", () => {
	it("returns the parsed body without unknown keys", async () => {
		const actualResponse = await post(
			JSON.stringify({ name: "a", count: 1, extra: "dropped" }),
		);

		expect(actualResponse.status).toBe(200);
		expect(await actualResponse.json()).toEqual({ name: "a", count: 1 });
	});

	it.each(["not json", ""])("answers 400 when the body is %j", async (body) => {
		const actualResponse = await post(body);

		expect(actualResponse.status).toBe(400);
		expect(await actualResponse.json()).toEqual({
			error: "Invalid JSON in request body",
		});
	});

	it("answers 400 with the message the schema sets", async () => {
		const actualResponse = await post(JSON.stringify({ name: 1 }));

		expect(actualResponse.status).toBe(400);
		expect(await actualResponse.json()).toEqual({
			error: "name must be a string",
		});
	});

	it("answers 400 with the message a check sets", async () => {
		const actualResponse = await post(JSON.stringify({ name: "too long" }));

		expect(actualResponse.status).toBe(400);
		expect(await actualResponse.json()).toEqual({ error: "name too long" });
	});

	it("answers 400 with a generic message that does not echo the input", async () => {
		const actualResponse = await post(
			JSON.stringify({ "<script>": 1 }),
			z.strictObject({}),
		);

		expect(actualResponse.status).toBe(400);
		expect(await actualResponse.json()).toEqual({
			error: "Invalid request body",
		});
	});

	it("answers 400 when the body is JSON null", async () => {
		const actualResponse = await post("null");

		expect(actualResponse.status).toBe(400);
		expect(await actualResponse.json()).toEqual({
			error: "Invalid request body",
		});
	});

	it("validates schemas with async checks", async () => {
		const givenAsyncSchema = z
			.object({ name: z.string() })
			.refine(async ({ name }) => name !== "taken", "name is taken");

		const actualResponse = await post(
			JSON.stringify({ name: "taken" }),
			givenAsyncSchema,
		);

		expect(actualResponse.status).toBe(400);
		expect(await actualResponse.json()).toEqual({ error: "name is taken" });
	});
});
