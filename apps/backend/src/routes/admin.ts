import { Hono } from "hono";
import { z } from "zod";
import { PrivilegedDbService } from "../services/db-service/privileged-db-service";
import { captureError } from "../monitoring/capture-error";
import { serviceRoleDbClient } from "../supabase";
import { adminAuth } from "../middleware/admin-auth";
import { RegistrationPendingError } from "../types/common";
import { validateJsonBody } from "../validate-json-body";
import matomo from "./matomo";

const BLANK_NAME_MESSAGE = "firstName and lastName must not be empty";
const nameSchema = z.string({ error: BLANK_NAME_MESSAGE });

const profileBodySchema = z.object({
	firstName: nameSchema.optional(),
	lastName: nameSchema.optional(),
	academic_title: z.string().optional(),
	email: z.string().optional(),
	personal_title: z.string().optional(),
});

const adminStatusBodySchema = z.object({
	isAdmin: z.boolean({ error: "isAdmin must be a boolean value" }),
});

const admin = new Hono();
admin.use(adminAuth);
admin.route("/", matomo);

const serviceRoleAdminService = new PrivilegedDbService(serviceRoleDbClient);

// Route: update user profile (first_name, last_name, academic_title, email, personal_title)
admin.put("/users/:userId/profile", async (c) => {
	try {
		const userId = c.req.param("userId");
		if (!userId) {
			return c.json({ error: "User ID is required" }, 400);
		}

		const parsedBody = await validateJsonBody(c, profileBodySchema);
		if (parsedBody.response) {
			return parsedBody.response;
		}

		const { firstName, lastName, academic_title, email, personal_title } =
			parsedBody.data;

		// At least one field is required
		if (
			!firstName &&
			!lastName &&
			!academic_title &&
			!personal_title &&
			!email
		) {
			return c.json(
				{
					error:
						"At least one field (firstName, lastName, academic_title, personal_title, or email) is required",
				},
				400,
			);
		}

		const isBlankName = [firstName, lastName].some(
			(name) => name !== undefined && !name.trim(),
		);
		if (isBlankName) {
			return c.json({ error: BLANK_NAME_MESSAGE }, 400);
		}

		// Update profile fields (requires service role for auth.admin.updateUserById)
		await serviceRoleAdminService.updateUserProfile({
			userId,
			firstName,
			lastName,
			academic_title,
			email,
			personal_title,
		});

		return c.json({ message: "Profile updated successfully" });
	} catch (error) {
		if (error instanceof RegistrationPendingError) {
			return c.json({ error: error.message }, 409);
		}

		captureError(error);
		return c.json({ error: "Internal Server Error" }, 500);
	}
});

// Route for updating user admin status
admin.put("/users/:userId/admin", async (c) => {
	try {
		const userId = c.req.param("userId");
		if (!userId) {
			return c.json({ error: "User ID is required" }, 400);
		}
		const parsedBody = await validateJsonBody(c, adminStatusBodySchema);
		if (parsedBody.response) {
			return parsedBody.response;
		}

		await serviceRoleAdminService.updateUserAdminStatus(
			userId,
			parsedBody.data.isAdmin,
		);
		return c.json({ message: "User admin status updated successfully" });
	} catch (error) {
		captureError(error);
		return c.json({ error: "Internal Server Error" }, 500);
	}
});

admin.delete("/users/:userId", async (c) => {
	try {
		const userId = c.req.param("userId");
		if (!userId) {
			return c.json({ error: "User ID is required" }, 400);
		}

		await serviceRoleAdminService.deleteUser(userId);
		return c.json({ message: "User permanently deleted successfully" });
	} catch (error) {
		captureError(error);
		return c.json({ error: "Internal Server Error" }, 500);
	}
});

admin.put("/users/:userId/ban", async (c) => {
	try {
		const userId = c.req.param("userId");
		if (!userId) {
			return c.json({ error: "User ID is required" }, 400);
		}

		await serviceRoleAdminService.banUser(userId);
		return c.json({ message: "User banned successfully" });
	} catch (error) {
		captureError(error);
		return c.json({ error: "Internal Server Error" }, 500);
	}
});

admin.put("/users/:userId/unban", async (c) => {
	try {
		const userId = c.req.param("userId");
		if (!userId) {
			return c.json({ error: "User ID is required" }, 400);
		}

		await serviceRoleAdminService.unbanUser(userId);
		return c.json({ message: "User unbanned successfully" });
	} catch (error) {
		captureError(error);
		return c.json({ error: "Internal Server Error" }, 500);
	}
});

export default admin;
