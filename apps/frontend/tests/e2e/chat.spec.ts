import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import {
	fulfillProcessedDocumentSse,
	mockDocumentProcessing,
	mockDocumentUpload,
	getListItemAction,
	openDocumentsPanel,
	uploadFileViaDragAndDropAndWait,
} from "../fixtures/test-with-documents.ts";
import { expect, test } from "@playwright/test";
import {
	mockLlmCompletion,
	sendAndWaitForLLMResponse,
} from "../fixtures/mock-llm.ts";
import { testWithMockedLlm } from "../fixtures/test-with-mocked-llm.ts";
import {
	deleteDocumentsUploadedBy,
	signInWithOtp,
} from "../fixtures/test-with-registered-user.ts";
import {
	defaultDocumentName,
	defaultDocumentPath,
	secondaryDocumentName,
	secondaryDocumentPath,
	secondaryDocumentType,
} from "../constants.ts";
import { testDesktopOnly } from "../fixtures/test-desktop-only.ts";
import { supabaseAdminClient } from "../supabase.ts";
import { testDesktopOnlyWithManyChats } from "../fixtures/test-desktop-only-with-many-chats.ts";
import { testWithLoggedInUser } from "../fixtures/test-with-logged-in-user.ts";
import { testWithChatSearch } from "../fixtures/test-with-chat-search.ts";

test.describe("Chat", () => {
	testWithMockedLlm(
		"Chat without documents and copy answer",
		async ({ page, browserName }) => {
			await page.goto("/");

			const chatInput = page.getByPlaceholder("Stellen Sie eine Frage");
			await chatInput.fill("hallo");

			await sendAndWaitForLLMResponse(page);

			const question = page.getByTestId("user-message-markdown-container");
			await expect(question).toBeVisible();

			if (browserName === "webkit") {
				return;
			}

			const answer = page.getByTestId("assistant-message-markdown-container");
			await expect(answer).not.toBeEmpty();

			await page.getByAltText("Kopieren").last().click();

			// Verify the answer is copied to clipboard
			const clipboardText = await page.evaluate(() =>
				navigator.clipboard.readText(),
			);
			expect(clipboardText).toBeDefined();
		},
	);

	testWithMockedLlm(
		"Stop generating aborts stream without error banner",
		async ({ page }) => {
			await page.goto("/");
			let hangingStream: Readable | undefined;

			// Mock the LLM API to return a partial response
			await page.route("**/llm/just-chatting", async (route) => {
				hangingStream = new Readable({
					read() {},
				});
				hangingStream.push(
					`data: ${JSON.stringify({
						type: "text-delta",
						id: "1",
						delta: "Partial ",
					})}\n\n`,
				);

				await route.fulfill({
					status: 200,
					headers: {
						"Content-Type": "text/event-stream; charset=utf-8",
					},
					// @ts-expect-error Playwright Node accepts Readable for streaming bodies; public types omit it.
					body: hangingStream,
				});
			});

			try {
				await page.getByPlaceholder("Stellen Sie eine Frage").fill("hallo");
				await page.getByRole("button", { name: "Nachricht senden" }).click();

				const stopButton = page.getByRole("button", {
					name: "Textgenerierung stoppen",
				});
				await expect(stopButton).toBeVisible();

				await stopButton.click();

				await expect(
					page.getByText("Ihre Anfrage konnte gerade nicht bearbeitet werden."),
				).not.toBeVisible();

				await expect(
					page.getByRole("button", { name: "Nachricht senden" }),
				).toBeVisible();
			} finally {
				hangingStream?.destroy();
			}
		},
	);

	testWithMockedLlm(
		"Error before any answer text shows error banner",
		async ({ page }) => {
			await page.goto("/");

			await mockLlmCompletion(page, {
				events: [
					{ type: "reasoning-delta", id: "1", delta: "Ich sollte suchen." },
					{ type: "error", errorText: "An error occurred." },
				],
			});

			const chatInput = page.getByPlaceholder("Stellen Sie eine Frage");
			await chatInput.fill("hallo");
			await sendAndWaitForLLMResponse(page);

			const errorBanner = page.getByText(
				"Ihre Anfrage konnte gerade nicht bearbeitet werden.",
			);
			await expect(errorBanner).toBeVisible();

			const answer = page.getByTestId("assistant-message-markdown-container");
			await expect(answer).toHaveCount(0);
		},
	);

	testWithMockedLlm(
		"Error after partial answer keeps text and shows error banner",
		async ({ page }) => {
			await page.goto("/");

			await mockLlmCompletion(page, {
				events: [
					{ type: "text-delta", id: "1", delta: "Teilantwort" },
					{ type: "error", errorText: "An error occurred." },
				],
			});

			const chatInput = page.getByPlaceholder("Stellen Sie eine Frage");
			await chatInput.fill("hallo");
			await sendAndWaitForLLMResponse(page);

			const errorBanner = page.getByText(
				"Ihre Anfrage konnte gerade nicht bearbeitet werden.",
			);
			await expect(errorBanner).toBeVisible();

			const answer = page.getByTestId("assistant-message-markdown-container");
			await expect(answer).toHaveText("Teilantwort");
		},
	);

	testWithMockedLlm(
		"Copy text with markdown formatting as rich text and plain text",
		async ({ page, browserName }) => {
			await page.goto("/");

			// Fill in the chat question
			await page.getByPlaceholder("Stellen Sie eine Frage").fill("**hallo**");

			await sendAndWaitForLLMResponse(page);

			if (browserName === "webkit") {
				return;
			}

			// Copy user message with markdown formatting
			await page.getByAltText("Kopieren").first().click();

			// Wait for clipboard write to complete
			await page.waitForTimeout(100);

			// Verify the answer is copied to clipboard
			const clipboardContent = await page.evaluate(async () => {
				const types = await navigator.clipboard.read();
				const type = types[0];
				const htmlBlob = await type.getType("text/html");
				const plainBlob = await type.getType("text/plain");
				return {
					html: await htmlBlob.text(),
					plain: await plainBlob.text(),
				};
			});

			// Verify text/html contains HTML bold tags and not markdown **
			expect(clipboardContent.html).toContain("<strong>hallo</strong>");
			expect(clipboardContent.html).not.toContain("**");

			// Verify text/plain contains markdown ** syntax
			expect(clipboardContent.plain).toContain("**hallo**");
		},
	);

	testDesktopOnly("Chat with documents", async ({ page }) => {
		await page.goto("/");

		await openDocumentsPanel(page);

		// Find the add-to-chat button for the specific document
		const addButton = await getListItemAction(
			page,
			defaultDocumentName,
			"In den Chat",
		);
		await expect(addButton).toBeVisible();

		// Click the add-to-chat button
		await addButton.click();

		// Verify the document is added to the chat
		await expect(
			page.getByTestId(`remove-item-${defaultDocumentName}`),
		).toBeVisible();

		// Fill in the chat question
		await page
			.getByPlaceholder("Stellen Sie eine Frage")
			.fill("Worum geht es?");

		await sendAndWaitForLLMResponse(page);

		const question = page.getByTestId("user-message-markdown-container");
		await expect(question).toBeVisible();

		const answer = page.getByTestId("assistant-message-markdown-container");
		await expect(answer).not.toBeEmpty();
	});

	testDesktopOnly(
		"Chat submit is disabled while a newly attached document is still processing",
		async ({ page, account }) => {
			await page.goto("/");

			// The server generates the storage path now, so we fabricate one to key
			// the mocked document rows on; the client no longer sends a source_url.
			const sourceUrl = `${account.id}/${randomUUID()}.pdf`;

			// Hold /documents/process open so we can control exactly when processing
			// "finishes". The route responds with a 200 SSE stream ending in a
			// `successful` event whose documentId must match the inserted row so the
			// client can auto-select the freshly uploaded document into the chat.
			let releaseProcessing: (() => void) | undefined;
			// eslint-disable-next-line prefer-const
			let processedDocumentId: number | undefined;
			await page.route("**/documents/process", async (route) => {
				await new Promise<void>((resolve) => {
					releaseProcessing = resolve;
				});
				await fulfillProcessedDocumentSse(route, processedDocumentId ?? 0);
			});

			// Attach a brand-new file via the chat input's own "+" menu,
			// the same path a user takes when attaching a document directly to a message.
			await page
				.getByRole("button", { name: "Weitere Funktionen aktivieren" })
				.click();
			await page
				.locator("#chat-form input[type='file']")
				.setInputFiles(secondaryDocumentPath);

			// Wait until the upload is in flight (/documents/process request held)
			await expect
				.poll(() => releaseProcessing !== undefined, { timeout: 15_000 })
				.toBe(true);

			const uploadPill = page.getByTestId(
				`file-upload-pill-${secondaryDocumentName}`,
			);
			await expect(uploadPill).toBeVisible();
			await expect(page.locator("#chat-form").getByRole("status")).toHaveText(
				"Hochladen läuft",
			);

			const chatInput = page.getByPlaceholder("Stellen Sie eine Frage");
			await chatInput.fill("Worum geht es?");

			const sendButton = page.getByRole("button", { name: "Nachricht senden" });

			// Submit must be blocked while the document is still processing
			await expect(sendButton).toBeDisabled();

			await chatInput.press("Enter");
			await expect(
				page.getByTestId("user-message-markdown-container"),
			).not.toBeVisible();

			// Simulate the backend finishing processing (insert matching document
			// rows), then let the held request resolve with the new document's id so
			// the client's post-success refetch can find and auto-select it.
			await mockDocumentProcessing({
				userId: account.id,
				sourceUrl,
				accessGroupId: null,
				fileName: secondaryDocumentName,
				sourceType: "personal_document",
			});
			const { data: insertedDocument, error: insertedDocumentError } =
				await supabaseAdminClient
					.from("documents")
					.select("id")
					.eq("source_url", sourceUrl)
					.single();
			expect(insertedDocumentError).toBeNull();
			processedDocumentId = insertedDocument?.id;
			releaseProcessing?.();

			// Once processing settles, the document is auto-selected into the chat
			await expect(
				page.getByTestId(`remove-item-${secondaryDocumentName}`),
			).toBeVisible();
			await expect(uploadPill).not.toBeVisible();

			// Submit is unblocked again
			await expect(sendButton).toBeEnabled();

			await sendAndWaitForLLMResponse(page);
			await expect(
				page.getByTestId("user-message-markdown-container"),
			).toBeVisible();
		},
	);

	testDesktopOnly(
		"Add document and user folder to chat via dropdown",
		async ({ page }) => {
			const givenFolderName = "test-folder";

			await page.goto("/");

			await openDocumentsPanel(page);

			const menuButtonDocument = await getListItemAction(
				page,
				defaultDocumentName,
				"Menü öffnen",
			);
			await expect(menuButtonDocument).toBeVisible();

			await menuButtonDocument.click();

			// Expect add to chat button in dropdown to be visible and click it
			await expect(
				page.getByRole("option", { name: "In den Chat" }),
			).toBeVisible();
			await page.getByRole("option", { name: "In den Chat" }).click();

			// Verify the document is added to the chat
			await expect(
				page.getByTestId(`remove-item-${defaultDocumentName}`),
			).toBeVisible();

			// Create a new folder
			await page
				.getByRole("button", { name: "Ordner-Icon Ordner erstellen" })
				.click();
			await page
				.getByRole("textbox", { name: "Neuer Ordner" })
				.fill(givenFolderName);
			await page
				.getByRole("button", { name: "Erstellen", exact: true })
				.click();

			// Verify the folder is created
			await expect(
				page.getByRole("listitem").filter({ hasText: givenFolderName }),
			).toBeVisible();

			// Add the folder and documents to the chat
			const menuButtonFolder = await getListItemAction(
				page,
				givenFolderName,
				"Menü öffnen",
			);
			await expect(menuButtonFolder).toBeVisible();
			await menuButtonFolder.click();

			// Expect add to chat button in dropdown to be visible and click it
			await expect(
				page.getByRole("option", { name: "In den Chat" }),
			).toBeVisible();
			await page.getByRole("option", { name: "In den Chat" }).click();

			// Verify the folder and document are added to the chat
			await expect(
				page.getByTestId(`remove-item-${givenFolderName}`),
			).toBeVisible();
			await expect(
				page.getByTestId(`remove-item-${defaultDocumentName}`),
			).toBeVisible();
		},
	);

	testDesktopOnly(
		"Add multiple documents / folders to chat",
		async ({ page }) => {
			const givenFolderName = "test-folder";

			await page.goto("/");

			await openDocumentsPanel(page);

			await uploadFileViaDragAndDropAndWait({
				page,
				fileName: secondaryDocumentName,
				filePath: secondaryDocumentPath,
				fileType: secondaryDocumentType,
			});

			// Create a new folder
			await page
				.getByRole("button", { name: "Ordner-Icon Ordner erstellen" })
				.click();
			await page
				.getByRole("textbox", { name: "Neuer Ordner" })
				.fill(givenFolderName);
			await page
				.getByRole("button", { name: "Erstellen", exact: true })
				.click();

			// Verify the folder is created
			await expect(
				page.getByRole("listitem").filter({ hasText: givenFolderName }),
			).toBeVisible();

			// Add the folder and documents to the chat
			await (
				await getListItemAction(page, givenFolderName, "In den Chat")
			).click();
			await (
				await getListItemAction(page, defaultDocumentName, "In den Chat")
			).click();

			await expect(
				page.getByTestId(`remove-item-${givenFolderName}`),
			).toBeVisible();
			await expect(
				page.getByTestId(`remove-item-${defaultDocumentName}`),
			).toBeVisible();
			await expect(
				page.getByTestId(`remove-item-${secondaryDocumentName}`),
			).toBeVisible();

			// Remove the folder from the chat
			await page.getByTestId(`remove-item-${givenFolderName}`).click();
			await page.getByTestId(`remove-item-${defaultDocumentName}`).click();
			await page.getByTestId(`remove-item-${secondaryDocumentName}`).click();

			// Verify the folder and documents are removed from the chat
			await expect(
				page.getByTestId(`remove-item-${givenFolderName}`),
			).not.toBeVisible();
			await expect(
				page.getByTestId(`remove-item-${defaultDocumentName}`),
			).not.toBeVisible();
			await expect(
				page.getByTestId(`remove-item-${secondaryDocumentName}`),
			).not.toBeVisible();
		},
	);

	testDesktopOnly(
		"Chat with personal document citations",
		async ({ page, documentChunkId }) => {
			await page.goto("/");

			await openDocumentsPanel(page);

			const content = `Das Dokument \\"UI Test Doc\\" enthält einen Platzhaltext (Lorem Ipsum).`;
			const citations = [documentChunkId];

			await mockLlmCompletion(page, { textDelta: content, citations });

			// Find the add-to-chat button for the specific document
			const addButton = await getListItemAction(
				page,
				defaultDocumentName,
				"In den Chat",
			);

			// Click the add-to-chat button
			await addButton.click();

			// Fill in the chat question
			await page
				.getByPlaceholder("Stellen Sie eine Frage")
				.fill("Worum geht es?");

			await sendAndWaitForLLMResponse(page);

			// Wait for the citations button to appear (after stream finishes and citations are loaded)
			const allCitationsButton = page.getByRole("button", { name: "Quellen" });
			await expect(allCitationsButton).toBeVisible();

			await allCitationsButton.click();

			const citationsDialogHeader = page.getByRole("heading", {
				name: "Quellen",
			});
			await expect(citationsDialogHeader).toBeVisible();

			const citationDetail = page.getByRole("button", {
				name: "default_document.pdf Seite 1",
			});
			await expect(citationDetail).toBeVisible();

			const citationDialogClosingButton = page.getByTestId(
				/(close-citations-dialog-button-).+/,
			);
			await citationDialogClosingButton.click();

			await expect(citationsDialogHeader).not.toBeVisible();
		},
	);

	testDesktopOnly("Chat with public document citations", async ({ page }) => {
		// Create an admin user to upload the public document
		const adminEmail = `admin.test+${crypto.randomUUID()}@ts.berlin`;

		const { data: adminUserData, error: createAdminError } =
			await supabaseAdminClient.auth.admin.createUser({
				email: adminEmail,
				email_confirm: true,
				user_metadata: {
					first_name: "Admin",
					last_name: "Test",
				},
			});

		expect(createAdminError).toBeNull();

		if (createAdminError !== null) {
			throw createAdminError;
		}

		const adminUserId = adminUserData.user.id;

		try {
			// Grant admin role by adding to application_admins table
			const { error: adminRoleError } = await supabaseAdminClient
				.from("application_admins")
				.insert({ user_id: adminUserId });

			expect(adminRoleError).toBeNull();

			// Sign in the admin user to get their access token
			const adminSession = await signInWithOtp(adminEmail);

			const adminAccessToken = adminSession.access_token;

			const { data: accessGroupData, error: accessGroupError } =
				await supabaseAdminClient
					.from("access_groups")
					.select()
					.eq("name", "Alle")
					.single();

			expect(accessGroupError).toBeNull();

			if (accessGroupError !== null) {
				throw accessGroupError;
			}

			const defaultAccessGroupId = accessGroupData.id;

			const publicDocumentChunkId = await mockDocumentUpload({
				userId: adminUserId,
				accessToken: adminAccessToken,
				accessGroupId: defaultAccessGroupId,
				fileName: defaultDocumentName,
				filePath: defaultDocumentPath,
				sourceType: "public_document",
				bucketName: "public_documents",
			});

			await page.goto("/");

			await openDocumentsPanel(page);

			const content = `Das Dokument \\"UI Test Doc\\" enthält einen Platzhaltext (Lorem Ipsum).`;
			const citations = [publicDocumentChunkId];

			await mockLlmCompletion(page, { textDelta: content, citations });

			// Find the add-to-chat button
			const addButton = await getListItemAction(
				page,
				defaultDocumentName,
				"In den Chat",
			);

			// Click the add-to-chat button
			await addButton.click();

			// Fill in the chat question
			await page
				.getByPlaceholder("Stellen Sie eine Frage")
				.fill("Worum geht es?");

			await sendAndWaitForLLMResponse(page);

			// Wait for the citations button to appear (after stream finishes and citations are loaded)
			const allCitationsButton = page.getByRole("button", {
				name: "Quellen",
			});
			await expect(allCitationsButton).toBeVisible();

			await allCitationsButton.click();

			const citationsDialogHeader = page.getByRole("heading", {
				name: "Quellen",
			});
			await expect(citationsDialogHeader).toBeVisible();

			const citationDetail = page.getByRole("button", {
				name: "default_document.pdf baer-",
			});
			await expect(citationDetail).toBeVisible();

			const publicDocumentPill = page
				.getByTestId("public-document-pill")
				.first();
			await expect(publicDocumentPill).toBeVisible();

			const citationDialogClosingButton = page.getByTestId(
				/(close-citations-dialog-button-).+/,
			);
			await citationDialogClosingButton.click();

			await expect(citationsDialogHeader).not.toBeVisible();
		} finally {
			if (adminUserId) {
				// Remove the "Alle" public document uploaded above before deleting the
				// user (uploaded_by_user_id is ON DELETE SET NULL, so deleting the user
				// first would orphan the document).
				await deleteDocumentsUploadedBy(adminUserId);
				await supabaseAdminClient.auth.admin.deleteUser(adminUserId);
			}
		}
	});

	testDesktopOnly(
		"Export chat messages as Word and PDF document",
		async ({ page, browserName }) => {
			await page.goto("/");

			// Fill in the chat question
			await page.getByPlaceholder("Stellen Sie eine Frage").fill("hallo");

			await sendAndWaitForLLMResponse(page);

			const question = page.getByTestId("user-message-markdown-container");
			await expect(question).toBeVisible();

			const answer = page.getByTestId("assistant-message-markdown-container");
			await expect(answer).not.toBeEmpty();

			if (browserName === "webkit") {
				return;
			}

			// Find the export button for the latest message
			const exportChatButton = page
				.locator('button[data-testid^="export-chat-message-button-"]')
				.last();
			await expect(exportChatButton).toBeVisible();

			// Click the export chat button
			await exportChatButton.click();

			// Find the docx export button corresponding to the same message (last one)
			const exportToDocxButton = page
				.locator('button[data-testid^="export-chat-message-docx-button-"]')
				.last();
			await expect(exportToDocxButton).toBeVisible();

			// Click the export button and wait for download
			const [downloadDocx] = await Promise.all([
				page.waitForEvent("download"),
				exportToDocxButton.click(),
			]);
			expect(downloadDocx).toBeTruthy();

			// Verify suggested filename matches expected format: dd.MM.yyyy - BärGPT Chat.docx
			const suggestedDocxFilename = downloadDocx.suggestedFilename();

			expect(suggestedDocxFilename).toMatch(/^\d{8}_\d{4}_BaerGPT-Chat\.docx$/);

			// Click the export chat button
			await exportChatButton.click();

			// Find the pdf export button corresponding to the same message (last one)
			const exportToPdfButton = page
				.locator('button[data-testid^="export-chat-message-pdf-button-"]')
				.last();
			await expect(exportToPdfButton).toBeVisible();

			// Click the export button and wait for download
			const [downloadPdf] = await Promise.all([
				page.waitForEvent("download"),
				exportToPdfButton.click(),
			]);

			expect(downloadPdf).toBeTruthy();

			// Verify suggested filename matches expected format: yyyyMMdd_HHmm_BaerGPT-Chat.pdf
			// Example: 20231005_1430_BaerGPT-Chat.pdf
			const suggestedFilename = downloadPdf.suggestedFilename();

			expect(suggestedFilename).toMatch(/^\d{8}_\d{4}_BaerGPT-Chat\.pdf$/);
		},
	);

	testDesktopOnly("Open / Close chat history", async ({ page }) => {
		await page.goto("/");

		// Check if the chat history is open
		await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();

		// Close the chat history
		await page.getByRole("button", { name: "Chat-Verlauf schließen" }).click();

		// Check if the chat history is closed
		await expect(
			page.getByRole("heading", { name: "Chats" }),
		).not.toBeVisible();

		// Open the chat history again
		await page.getByRole("button", { name: "Chat-Verlauf öffnen" }).click();

		// Check if the chat history is open again
		await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();
	});

	testDesktopOnlyWithManyChats("Chat history loading", async ({ page }) => {
		const isNextChatsPageRequest = (url: URL) =>
			url.pathname.includes("/rest/v1/chats") &&
			url.searchParams.get("id")?.startsWith("lt.") === true;

		const createDeferredPromise = () => {
			let resolveDeferredPromise: (value?: unknown) => void = () => {};
			const deferredPromise = new Promise((resolve) => {
				resolveDeferredPromise = resolve;
			});
			return { deferredPromise, resolveDeferredPromise };
		};

		const { deferredPromise, resolveDeferredPromise } = createDeferredPromise();

		const requestPromise = page.route(isNextChatsPageRequest, async (route) => {
			await deferredPromise;
			await route.continue();
		});

		await page.goto("/");

		const sidebar = page.getByRole("complementary", { name: "Sidebar" });

		const firstChatInHistory = sidebar.getByRole("button", {
			name: "Test Chat 30",
			exact: true,
		});

		await expect(firstChatInHistory).toBeVisible();

		const loadingSpinner = sidebar.getByTestId("load-more-chats-spinner");

		await expect(loadingSpinner).toBeVisible();

		resolveDeferredPromise();

		const lastChatInHistory = sidebar.getByRole("button", {
			name: "Test Chat 11",
			exact: true,
		});

		await lastChatInHistory.scrollIntoViewIfNeeded();

		await requestPromise;

		await expect(loadingSpinner).not.toBeVisible();

		const allChatsLoadedMessage = sidebar.getByText("Alle Chats geladen");

		await expect(allChatsLoadedMessage).toBeVisible();
	});

	testDesktopOnlyWithManyChats(
		"History - Group By - switches grouping to 'Datum' then switch grouping back to 'Keine'",
		async ({ page }) => {
			await page.goto("/");

			// Date-Groups should not be visible by default
			const dateGroupHeader = page
				.getByRole("complementary", { name: "Sidebar" })
				.getByTestId("history-date-group-label")
				.filter({ hasText: "Heute" });
			await expect(dateGroupHeader).not.toBeVisible();

			const groupByDropdown = page.getByRole("button", {
				name: "Dropdown-Menü zum Gruppieren von Chats",
			});
			const groupByMenuItem = page.getByRole("menuitem", {
				name: "Gruppieren nach",
			});
			const noneOption = page.getByRole("menuitemradio", { name: "Keine" });
			const dateOption = page.getByRole("menuitemradio", { name: "Datum" });

			await groupByDropdown.click();
			await groupByMenuItem.click();

			// "Keine" is default — it should have aria-checked="true"
			await expect(noneOption).toHaveAttribute("aria-checked", "true");

			await dateOption.click();

			// Dropdown closes after selection
			await expect(noneOption).not.toBeVisible();

			// At least one date group label should be visible (e.g. "Heute")
			await expect(dateGroupHeader).toBeVisible();

			// Reload to check localStorage persistence
			await page.reload();

			// check the preference is still active
			await expect(dateGroupHeader).toBeVisible();

			// Switch back to none
			await groupByDropdown.click();
			await groupByMenuItem.click();

			// The "Datum" option should now be selected
			await expect(dateOption).toHaveAttribute("aria-checked", "true");

			// Reset to "Keine"
			await noneOption.click();

			await expect(dateGroupHeader).not.toBeVisible();
		},
	);

	testDesktopOnly(
		"Toggle base knowledge folder on and off",
		async ({ page }) => {
			await page.goto("/");

			await openDocumentsPanel(page);

			await (
				await getListItemAction(page, "Verwaltungswissen", "In den Chat")
			).click();

			const baseKnowledgeFolderInChat = page.getByTestId(
				"remove-item-Verwaltungswissen",
			);
			await expect(baseKnowledgeFolderInChat).toBeVisible();

			await baseKnowledgeFolderInChat.click();
			await expect(baseKnowledgeFolderInChat).not.toBeVisible();
		},
	);

	testDesktopOnly("Toggle Parla Berlin MCP", async ({ page }) => {
		const isMcpParlaAllowed =
			process.env.VITE_FEATURE_FLAG_MCP_PARLA_ALLOWED === "true";

		if (!isMcpParlaAllowed) {
			testDesktopOnly.skip();
		}

		await page.goto("/");

		// Open the chat options dropdown ("Wissen erweitern")
		const chatOptionsButton = page.getByRole("button", {
			name: "Weitere Funktionen aktivieren",
		});
		await expect(chatOptionsButton).toBeVisible();
		await chatOptionsButton.click();

		const connectorsOption = page.getByRole("menuitem", {
			name: "Konnektoren auswählen",
		});

		// Open the connectors submenu via hover
		await connectorsOption.hover();

		const connectorsSubmenu = page.getByTestId("chat-menu-connectors-submenu");
		await expect(connectorsSubmenu).toBeVisible();

		// locate the Parla Berlin option inside the submenu
		const parlaBerlinOption = connectorsSubmenu.getByRole("menuitemcheckbox", {
			name: /Parla Berlin/,
		});
		await expect(parlaBerlinOption).toBeVisible();

		if (process.env.VITE_FEATURE_FLAG_MCP_OPEN_DATA_ALLOWED === "true") {
			const openDataOption = connectorsSubmenu.getByRole("menuitemcheckbox", {
				name: /Berlin Open Data/,
			});
			await expect(openDataOption).toBeVisible();
		}

		// Select Parla Berlin and assert the check icon is visible
		// Assert the resulting context pill is visible
		const contextPill = page.getByRole("button", {
			name: /Parla Berlin entfernen/,
		});

		await test.step("Select Parla Berlin", async () => {
			await parlaBerlinOption.click();
			await expect(connectorsSubmenu).toBeHidden();
			await expect(contextPill).toBeVisible();
		});

		// Re-open the menu + submenu to verify the persisted "checked" state.
		await test.step("Re-opened submenu shows Parla Berlin as checked", async () => {
			await chatOptionsButton.click();
			await connectorsOption.hover();
			await expect(connectorsSubmenu).toBeVisible();
			await expect(parlaBerlinOption).toHaveAttribute("aria-checked", "true");
			await expect(
				parlaBerlinOption.getByAltText("Ein blaues Häkchen-Icon"),
			).toBeVisible();
		});

		// Toggling again in the submenu deselects it and closes the menu.
		await test.step("Deselect Parla Berlin", async () => {
			await parlaBerlinOption.click();
			await expect(connectorsSubmenu).toBeHidden();
			await expect(contextPill).not.toBeVisible();
			await expect(page.getByText("Parla Berlin")).not.toBeVisible();
		});
	});

	testDesktopOnly(
		"Activating web search shows privacy warning banner",
		async ({ page }) => {
			if (process.env.VITE_FEATURE_FLAG_WEB_SEARCH_ALLOWED !== "true") {
				testDesktopOnly.skip();
			}

			await page.goto("/");

			const chatOptionsButton = page.getByRole("button", {
				name: "Weitere Funktionen aktivieren",
			});
			await chatOptionsButton.click();

			await page
				.getByRole("menuitemcheckbox", { name: "Websuche auswählen" })
				.click();

			await expect(
				page.getByText(
					"Externe Datenquellen sind aktiv. Ihre Eingaben werden extern verarbeitet. Keine vertraulichen Daten eingeben.",
				),
			).toBeVisible();

			await page.getByRole("button", { name: "Websuche entfernen" }).click();

			await expect(
				page.getByText(
					"Externe Datenquellen sind aktiv. Ihre Eingaben werden extern verarbeitet. Keine vertraulichen Daten eingeben.",
				),
			).not.toBeVisible();
		},
	);

	testDesktopOnly(
		"Adding document while web search active deactivates web search",
		async ({ page }) => {
			if (process.env.VITE_FEATURE_FLAG_WEB_SEARCH_ALLOWED !== "true") {
				testDesktopOnly.skip();
			}
			await page.goto("/");

			await openDocumentsPanel(page);

			const chatOptionsButton = page.getByRole("button", {
				name: "Weitere Funktionen aktivieren",
			});
			await chatOptionsButton.click();

			await page
				.getByRole("menuitemcheckbox", { name: "Websuche auswählen" })
				.click();

			const webSearchPill = page.getByRole("button", {
				name: "Websuche entfernen",
			});
			await expect(webSearchPill).toBeVisible();

			await (
				await getListItemAction(page, defaultDocumentName, "In den Chat")
			).click();

			await expect(webSearchPill).not.toBeVisible();

			await expect(
				page.getByText("Websuche wurde automatisch deaktiviert."),
			).toBeVisible();
		},
	);

	testDesktopOnly(
		"Adding folder while web search active deactivates web search",
		async ({ page }) => {
			if (process.env.VITE_FEATURE_FLAG_WEB_SEARCH_ALLOWED !== "true") {
				testDesktopOnly.skip();
			}
			const givenFolderName = "test-folder";

			await page.goto("/");

			await openDocumentsPanel(page);

			// Create a new folder
			await page
				.getByRole("button", { name: "Ordner-Icon Ordner erstellen" })
				.click();
			await page
				.getByRole("textbox", { name: "Neuer Ordner" })
				.fill(givenFolderName);
			await page
				.getByRole("button", { name: "Erstellen", exact: true })
				.click();

			// Verify the folder is created
			await expect(
				page.getByRole("listitem").filter({ hasText: givenFolderName }),
			).toBeVisible();

			const chatOptionsButton = page.getByRole("button", {
				name: "Weitere Funktionen aktivieren",
			});
			await chatOptionsButton.click();

			await page
				.getByRole("menuitemcheckbox", { name: "Websuche auswählen" })
				.click();

			const webSearchPill = page.getByRole("button", {
				name: "Websuche entfernen",
			});
			await expect(webSearchPill).toBeVisible();

			await (
				await getListItemAction(page, givenFolderName, "In den Chat")
			).click();

			await expect(webSearchPill).not.toBeVisible();

			await expect(
				page.getByText("Websuche wurde automatisch deaktiviert."),
			).toBeVisible();
		},
	);

	testWithMockedLlm(
		"Activating web search shows chat history paused info message in a chat with history",
		async ({ page, isMobile }) => {
			testWithMockedLlm.skip(isMobile === true, "desktop-only menu flow");

			if (process.env.VITE_FEATURE_FLAG_WEB_SEARCH_ALLOWED !== "true") {
				testWithMockedLlm.skip();
			}

			await page.goto("/");

			const chatInput = page.getByPlaceholder("Stellen Sie eine Frage");
			await chatInput.fill("Hallo, wie geht es dir?");
			await sendAndWaitForLLMResponse(page);

			const answer = page.getByTestId("assistant-message-markdown-container");
			await expect(answer).not.toBeEmpty();

			const chatOptionsButton = page.getByRole("button", {
				name: "Weitere Funktionen aktivieren",
			});
			await chatOptionsButton.click();

			const webSearchOption = page.getByRole("menuitemcheckbox", {
				name: "Websuche auswählen",
			});
			await webSearchOption.click();

			const historyScopedInfoMessage = page.getByText("Chatverlauf pausiert");
			await expect(historyScopedInfoMessage).toBeVisible();
		},
	);

	testWithMockedLlm(
		"Activating web search does not show chat history paused info message in a fresh chat",
		async ({ page, isMobile }) => {
			testWithMockedLlm.skip(isMobile === true, "desktop-only menu flow");

			if (process.env.VITE_FEATURE_FLAG_WEB_SEARCH_ALLOWED !== "true") {
				testWithMockedLlm.skip();
			}

			await page.goto("/");

			const chatOptionsButton = page.getByRole("button", {
				name: "Weitere Funktionen aktivieren",
			});
			await chatOptionsButton.click();

			const webSearchOption = page.getByRole("menuitemcheckbox", {
				name: "Websuche auswählen",
			});
			await webSearchOption.click();

			const chatInput = page.getByPlaceholder("Das Web durchsuchen");
			await expect(chatInput).toBeVisible();

			const historyScopedInfoMessage = page.getByText("Chatverlauf pausiert");
			await expect(historyScopedInfoMessage).not.toBeVisible();
		},
	);

	testWithMockedLlm(
		"Manually deactivating web search clears chat history paused info message",
		async ({ page, isMobile }) => {
			testWithMockedLlm.skip(isMobile === true, "desktop-only menu flow");

			if (process.env.VITE_FEATURE_FLAG_WEB_SEARCH_ALLOWED !== "true") {
				testWithMockedLlm.skip();
			}

			await page.goto("/");

			const chatInput = page.getByPlaceholder("Stellen Sie eine Frage");
			await chatInput.fill("Hallo, wie geht es dir?");
			await sendAndWaitForLLMResponse(page);

			const answer = page.getByTestId("assistant-message-markdown-container");
			await expect(answer).not.toBeEmpty();

			const chatOptionsButton = page.getByRole("button", {
				name: "Weitere Funktionen aktivieren",
			});
			await chatOptionsButton.click();

			const webSearchOption = page.getByRole("menuitemcheckbox", {
				name: "Websuche auswählen",
			});
			await webSearchOption.click();

			const historyScopedInfoMessage = page.getByText("Chatverlauf pausiert");
			await expect(historyScopedInfoMessage).toBeVisible();

			const webSearchPill = page.getByRole("button", {
				name: "Websuche entfernen",
			});
			await webSearchPill.click();

			await expect(historyScopedInfoMessage).not.toBeVisible();
		},
	);

	testWithMockedLlm(
		"Activating a second external tool does not show chat history paused info message again",
		async ({ page, isMobile }) => {
			testWithMockedLlm.skip(isMobile === true, "desktop-only menu flow");

			if (
				process.env.VITE_FEATURE_FLAG_WEB_SEARCH_ALLOWED !== "true" ||
				process.env.VITE_FEATURE_FLAG_MCP_PARLA_ALLOWED !== "true"
			) {
				testWithMockedLlm.skip();
			}

			// Allows fast-forwarding the info message auto-hide timer
			await page.clock.install();
			await page.goto("/");

			const chatInput = page.getByPlaceholder("Stellen Sie eine Frage");
			await chatInput.fill("Hallo, wie geht es dir?");
			await sendAndWaitForLLMResponse(page);

			const answer = page.getByTestId("assistant-message-markdown-container");
			await expect(answer).not.toBeEmpty();

			const chatOptionsButton = page.getByRole("button", {
				name: "Weitere Funktionen aktivieren",
			});
			await chatOptionsButton.click();

			const webSearchOption = page.getByRole("menuitemcheckbox", {
				name: "Websuche auswählen",
			});
			await webSearchOption.click();

			const historyScopedInfoMessage = page.getByText("Chatverlauf pausiert");
			await expect(historyScopedInfoMessage).toBeVisible();

			await page.clock.runFor(20_000);
			await expect(historyScopedInfoMessage).not.toBeVisible();

			await chatOptionsButton.click();

			const connectorsOption = page.getByRole("menuitem", {
				name: "Konnektoren auswählen",
			});
			await connectorsOption.hover();

			const connectorsSubmenu = page.getByTestId(
				"chat-menu-connectors-submenu",
			);
			const parlaBerlinOption = connectorsSubmenu.getByRole(
				"menuitemcheckbox",
				{
					name: /Parla Berlin/,
				},
			);
			await parlaBerlinOption.click();

			const parlaPill = page.getByRole("button", {
				name: /Parla Berlin entfernen/,
			});
			await expect(parlaPill).toBeVisible();

			await expect(historyScopedInfoMessage).not.toBeVisible();
		},
	);

	testDesktopOnly(
		"Adding document replaces chat history paused info message with auto-deactivation info message",
		async ({ page }) => {
			if (process.env.VITE_FEATURE_FLAG_WEB_SEARCH_ALLOWED !== "true") {
				testDesktopOnly.skip();
			}

			await page.goto("/");

			await openDocumentsPanel(page);

			const chatInput = page.getByPlaceholder("Stellen Sie eine Frage");
			await chatInput.fill("Hallo, wie geht es dir?");
			await sendAndWaitForLLMResponse(page);

			const answer = page.getByTestId("assistant-message-markdown-container");
			await expect(answer).not.toBeEmpty();

			const chatOptionsButton = page.getByRole("button", {
				name: "Weitere Funktionen aktivieren",
			});
			await chatOptionsButton.click();

			const webSearchOption = page.getByRole("menuitemcheckbox", {
				name: "Websuche auswählen",
			});
			await webSearchOption.click();

			const historyScopedInfoMessage = page.getByText("Chatverlauf pausiert");
			await expect(historyScopedInfoMessage).toBeVisible();

			const addDocumentToChatButton = await getListItemAction(
				page,
				defaultDocumentName,
				"In den Chat",
			);
			await addDocumentToChatButton.click();

			const toolDeactivatedInfoMessage = page.getByText(
				"Websuche wurde automatisch deaktiviert.",
			);
			await expect(toolDeactivatedInfoMessage).toBeVisible();
			await expect(historyScopedInfoMessage).not.toBeVisible();
		},
	);

	testWithLoggedInUser(
		"Should not be able to send another message with enter while waiting for a response",
		async ({ page }) => {
			await page.goto("/");
			let hangingStream: Readable | undefined;

			// Mock the LLM API to return a partial response
			await page.route("**/llm/just-chatting", async (route) => {
				hangingStream = new Readable({
					read() {},
				});
				hangingStream.push(
					`data: ${JSON.stringify({
						type: "text-delta",
						id: "1",
						delta: "Partial ",
					})}\n\n`,
				);

				await route.fulfill({
					status: 200,
					headers: {
						"Content-Type": "text/event-stream; charset=utf-8",
					},
					// @ts-expect-error Playwright Node accepts Readable for streaming bodies; public types omit it.
					body: hangingStream,
				});
			});

			try {
				const chatInput = page.getByPlaceholder("Stellen Sie eine Frage");
				await chatInput.fill("hallo123");

				const submitButton = page.getByRole("button", {
					name: "Nachricht senden",
				});
				await submitButton.click();

				const question = page.getByTestId("user-message-markdown-container");
				await expect(question).toBeVisible();

				const stopButton = page.getByRole("button", {
					name: "Textgenerierung stoppen",
				});
				await expect(stopButton).toBeVisible();

				const userMessages = page.getByTestId(
					"user-message-markdown-container",
				);
				const userMessageCountBefore = await userMessages.count();

				await chatInput.fill("hallo456");
				await chatInput.focus();

				await page.keyboard.press("Enter");

				await expect(userMessages).toHaveCount(userMessageCountBefore);
			} finally {
				await page.unroute("**/llm/just-chatting");
				hangingStream?.destroy();
			}
		},
	);

	testWithMockedLlm(
		"New message scrolls to top and scroll-to-bottom button works",
		async ({ page }) => {
			await page.goto("/");

			// A long answer so the conversation overflows the viewport, to
			// make the scroll-to-top behavior and the scroll button observable.
			const longAnswer = Array.from(
				{ length: 80 },
				(_, index) => `Absatz ${index + 1}: Lorem ipsum dolor sit amet.`,
			).join("\n\n");
			await mockLlmCompletion(page, { textDelta: longAnswer });

			await page.getByPlaceholder("Stellen Sie eine Frage").fill("hallo");
			await sendAndWaitForLLMResponse(page);

			const answer = page.getByTestId("assistant-message-markdown-container");
			await expect(answer).not.toBeEmpty();

			const messagesContainer = page.getByTestId("chat-scroll-container");
			const question = page.getByTestId("user-message-markdown-container");

			// The freshly sent question should be pinned near the top of the
			// scrollable messages container rather than at the bottom.
			await expect
				.poll(async () => {
					const containerBox = await messagesContainer.boundingBox();
					const questionBox = await question.boundingBox();
					if (!containerBox || !questionBox) {
						return Number.POSITIVE_INFINITY;
					}
					return questionBox.y - containerBox.y;
				})
				.toBeLessThan(100);

			// Because the answer overflows, the scroll-to-bottom button is shown.
			const scrollToBottomButton = page.getByRole("button", {
				name: "Zum Ende des Chats scrollen",
			});
			await expect(scrollToBottomButton).toBeVisible();

			// Clicking it jumps to the bottom, which hides the button again.
			await scrollToBottomButton.click();
			await expect(scrollToBottomButton).toBeHidden();
		},
	);

	testWithChatSearch(
		"Opening an existing chat with history scrolls to the bottom, not the top",
		async ({ page, insertChat, insertMessages }) => {
			const chatId = await insertChat(
				"Alter Testchat",
				new Date(Date.now() - 60_000),
			);

			const baseTime = new Date(Date.now() - 50_000);
			const messages = Array.from({ length: 10 }, (_, index) => [
				{
					role: "user" as const,
					content: `Frage ${index + 1}: Was ist die Hauptstadt von Bundesland ${index + 1}? Lorem ipsum dolor sit amet.`,
					createdAt: new Date(baseTime.getTime() + index * 2000),
				},
				{
					role: "assistant" as const,
					content: `Antwort ${index + 1}: Lorem ipsum dolor sit amet, consectetur adipiscing elit.`,
					createdAt: new Date(baseTime.getTime() + index * 2000 + 1000),
				},
			]).flat();
			await insertMessages(chatId, messages);

			await page.goto("/");

			await page
				.getByRole("complementary", { name: "Sidebar" })
				.getByRole("button", { name: "Alter Testchat", exact: true })
				.click();

			const lastAnswer = page
				.getByTestId("assistant-message-markdown-container")
				.last();
			await expect(lastAnswer).toBeVisible();
			await expect(lastAnswer).toContainText("Antwort 10");

			// Already at the bottom, so the scroll-to-bottom button should not appear.
			await expect(
				page.getByRole("button", { name: "Zum Ende des Chats scrollen" }),
			).not.toBeVisible();
		},
	);

	testWithMockedLlm(
		"Links in assistant messages open in new tab",
		async ({ page }) => {
			await page.goto("/");

			// Mock LLM to return a message with a link
			await mockLlmCompletion(page, {
				textDelta: "Check [this link](https://example.com) for details.",
			});

			await page.getByPlaceholder("Stellen Sie eine Frage").fill("hallo");
			await sendAndWaitForLLMResponse(page);

			const link = page
				.getByTestId("assistant-message-markdown-container")
				.locator("a");

			await expect(link).toHaveAttribute("target", "_blank");
			await expect(link).toHaveAttribute("rel", /(^|\s)noopener(\s|$)/);
			await expect(link).toHaveAttribute("rel", /(^|\s)noreferrer(\s|$)/);
		},
	);

	testDesktopOnly(
		"Web and Parla citations render together in the sources dialog",
		async ({ page }) => {
			await page.goto("/");

			// A single response carrying both web and Parla citations exercises the
			// multi-tool path where all citation types are preserved simultaneously.
			await mockLlmCompletion(page, {
				textDelta: "Antwort mit gemischten Quellen.",
				webCitations: [
					{
						url: "https://www.rbb24.de/berlin-baeume",
						title: "Berliner Stadtbäume 2026",
						snippet: "Aktuelle Zahlen zu Baumfällungen in Berlin.",
					},
				],
				parlaCitations: [
					{
						url: "https://parla.berlin/dokument-123",
						title: "Berliner Straßenbaumkonzept",
						source_type: "Drucksache",
						content: "Regelungen zur Pflanzung von Straßenbäumen.",
						page: 4,
					},
				],
			});

			await page
				.getByPlaceholder("Stellen Sie eine Frage")
				.fill("Bäume in Berlin?");
			await sendAndWaitForLLMResponse(page);

			const allCitationsButton = page.getByRole("button", { name: "Quellen" });
			await expect(allCitationsButton).toBeVisible();
			await allCitationsButton.click();

			// Both citation types are present in the same dialog.
			await expect(
				page.getByRole("link", { name: /Berliner Stadtbäume 2026/ }),
			).toBeVisible();
			await expect(
				page.getByRole("link", { name: /Berliner Straßenbaumkonzept/ }),
			).toBeVisible();
		},
	);

	testWithMockedLlm(
		"Arrow keys browse previously sent prompts",
		async ({ page }) => {
			await page.goto("/");

			const chatInput = page.getByPlaceholder("Stellen Sie eine Frage");
			for (const prompt of ["erste Frage", "zweite Frage"]) {
				await chatInput.fill(prompt);
				await sendAndWaitForLLMResponse(page);
				await expect(
					page.getByTestId("assistant-message-markdown-container").last(),
				).not.toBeEmpty();
			}

			await chatInput.fill("Entwurf");

			await chatInput.press("ArrowUp");
			await expect(chatInput).toHaveValue("Entwurf");

			await chatInput.evaluate((textarea: HTMLTextAreaElement) =>
				textarea.setSelectionRange(0, 0),
			);
			await chatInput.press("ArrowUp");
			await expect(chatInput).toHaveValue("zweite Frage");
			await expect(chatInput).toHaveJSProperty("selectionStart", 12);

			await chatInput.press("ArrowUp");
			await expect(chatInput).toHaveValue("erste Frage");

			await chatInput.press("ArrowUp");
			await expect(chatInput).toHaveValue("erste Frage");

			await chatInput.press("ArrowDown");
			await expect(chatInput).toHaveValue("zweite Frage");

			await chatInput.press("ArrowDown");
			await expect(chatInput).toHaveValue("Entwurf");
		},
	);
});
