import {
	useChatsStore,
	externalChatTools,
} from "../../store/use-chats-store.ts";
import { useErrorStore } from "../../store/error-store.ts";
import { useAuthStore } from "../../store/auth-store.ts";
import type { ChatTool, ChatWithMessages } from "../../common.ts";
import { useUserDocumentStore } from "../../store/use-user-document-store.ts";
import { useUserFolderStore } from "../../store/use-user-folder-store.ts";
import { useUserStore } from "../../store/user-store.ts";
import { useInferenceLoadingStatusStore } from "../../store/use-inference-loading-status-store.ts";
import { useCitationsStore } from "../../store/use-citations-store.ts";
import { useFaviconStore } from "../../store/favicon-store.ts";
import { useChatStreamingStore } from "../../store/use-chat-streaming-store.ts";
import type { Span } from "@sentry/react";
import { usePublicDocumentsStore } from "../../store/use-public-documents-store.ts";
import { useExtendedThinkingStore } from "../../store/use-extended-thinking-store.ts";
import { useLlmModelStore } from "../../store/use-llm-model-store.ts";
import type { Trace, TraceTool } from "../../common.ts";

export type WebCitationSource = {
	url: string;
	title: string;
	snippet: string;
	age?: string[] | null;
};

export type ParlaCitationSource = {
	url: string;
	title: string;
	source_type: string;
	content: string;
	page: number;
};

export type OpenDataCitationSource = {
	url: string;
	title: string;
	datasetId: string;
};

type StreamEvent =
	| { type: "start-step" }
	| { type: "text-delta"; id: string; delta: string }
	| { type: "reasoning-delta"; id: string; delta: string }
	| { type: "tool-input-start"; toolCallId: string; toolName: string }
	| { type: "tool-output-available"; toolCallId: string }
	| { type: "tool-output-error"; toolCallId: string }
	| { type: "data-citations"; data: number[] }
	| { type: "data-web-citations"; data: WebCitationSource[] }
	| { type: "data-parla-citations"; data: ParlaCitationSource[] }
	| { type: "data-open-data-citations"; data: OpenDataCitationSource[] }
	| { type: "data-datawrapper-chart-ids"; data: string[] }
	// Generic text only, the backend hides error details.
	| { type: "error"; errorText: string };

/**
 * Tool names as they arrive on the stream — ours for the built-in tools, the
 * MCP server's for Parla. Anything not listed here is left out of the trace.
 */
const traceToolByStreamName: Record<string, TraceTool> = {
	webSearchTool: "webSearchTool",
	ragSearchTool: "ragSearchTool",
	parla_vector_search: "parlaMCPTools",
	create_visualization: "datawrapperMCPTools",
	publish_visualization: "datawrapperMCPTools",
};

/** Held-back step text longer than this is shown as the answer. */
const HELD_STEP_TEXT_MAX_LENGTH = 500;

const activeToolsDict: Record<ChatTool, string[]> = {
	parla: ["parlaMCPTools"],
	openData: ["openDataMCPTools"],
	datawrapper: ["datawrapperMCPTools"],
	webSearch: ["webSearchTool"],
};

export async function getCompletion(
	currentChat: ChatWithMessages,
	span: Span,
): Promise<void> {
	const { handleError } = useErrorStore.getState();
	const {
		updateMessage,
		createPendingMessageInMemory,
		persistPendingMessageToDb,
		removePendingMessageFromMemory,
		selectedChatTools,
	} = useChatsStore.getState();

	// Read once up front, so toggling mid-stream cannot affect this turn.
	const { isExtendedThinkingEnabled } = useExtendedThinkingStore.getState();
	const { selectedLlmModel } = useLlmModelStore.getState();
	const { getSelectedUserChatDocumentIds } = useUserDocumentStore.getState();
	const { getSelectedUserChatFolderIds } = useUserFolderStore.getState();
	const { getSelectedPublicChatDocumentIds } =
		usePublicDocumentsStore.getState();

	const { setStatus } = useInferenceLoadingStatusStore.getState();
	const { ensureCached } = useCitationsStore.getState();
	const { ensureFaviconsCached } = useFaviconStore.getState();

	const { session } = useAuthStore.getState();
	const { user } = useUserStore.getState();
	const { setStreamingAbortController, abortStreaming } =
		useChatStreamingStore.getState();

	const isExternalToolContext = selectedChatTools.some((tool) =>
		externalChatTools.includes(tool),
	);

	// Persists or drops the optimistic placeholder, set once it's created —
	// lets the catch block settle it if the stream errors out.
	let settlePendingMessage:
		((options: { keepPartial: boolean }) => Promise<void>) | undefined;

	try {
		// Abort any existing stream before starting a new one
		abortStreaming();

		// Initialize a new AbortController for this stream
		const abortController = new AbortController();
		setStreamingAbortController(abortController);
		const messages = currentChat.messages.map(
			({ role, content, external_tool_context }) => ({
				role,
				content,
				external_tool_context,
			}),
		);

		const selectedDocumentIds = getSelectedUserChatDocumentIds();
		const selectedFolderIds = getSelectedUserChatFolderIds();
		const publicDocumentIds = getSelectedPublicChatDocumentIds();

		// merge document IDs from selected documents and folders
		const allowedDocumentIds = Array.from(
			new Set([...selectedDocumentIds, ...publicDocumentIds]),
		);

		const headers = new Headers();
		headers.set("Content-Type", "application/json");
		headers.set("Authorization", `Bearer ${session?.access_token}`);

		setStatus("waiting-for-response");

		const response: Response = await fetch(
			`${import.meta.env.VITE_API_URL}/llm/just-chatting`,
			{
				method: "POST",
				headers,
				signal: abortController.signal,
				body: JSON.stringify({
					messages,
					user_id: session?.user.id,
					chat_id: currentChat.id ?? undefined,
					search_type: "all_private",
					allowed_document_ids: allowedDocumentIds,
					allowed_folder_ids: selectedFolderIds,
					is_addressed_formal: user?.is_addressed_formal,
					active_tools: selectedChatTools.flatMap(
						(option) => activeToolsDict[option] ?? [],
					),
					llm_model: selectedLlmModel,
					extended_thinking: isExtendedThinkingEnabled,
				}),
			},
		);

		if (!response.ok) {
			const errorResponse = await response.json();
			setStatus("error");
			handleError(new Error(errorResponse.code), span);
			return;
		}

		if (!response.body) {
			setStatus("error");
			handleError(new Error("Response body from API is empty"), span);
			return;
		}

		// Optimistic placeholder — persisted only once the stream settles
		// (see `settlePendingMessage` below).
		const localMessageId = createPendingMessageInMemory(currentChat, {
			content: "",
			type: "text",
			role: "assistant",
			allowed_document_ids: allowedDocumentIds, // Save selected document IDs
			allowed_folder_ids: selectedFolderIds, // Save selected folder IDs
			citations: null,
			web_citations: null,
			parla_citations: null,
			open_data_citations: null,
			datawrapper_chart_ids: null,
			external_tool_context: isExternalToolContext,
			traces: null,
		});

		let currentText = "";
		const traces: Trace[] = [];
		// Tool call that has started but not yet reported a result, so the trace
		// can mark it as running. Never persisted.
		let runningToolCallId: string | undefined;
		let runningTool: TraceTool | undefined;
		let documentCitations: number[] = [];
		let webCitations: WebCitationSource[] = [];
		let parlaCitations: ParlaCitationSource[] = [];
		let openDataCitations: OpenDataCitationSource[] = [];
		let datawrapperChartIds: string[] = [];

		let hasReceivedText = false;
		// The stream still ends with [DONE] after an error event.
		let hasStreamError = false;
		let thinkingStartedAt: number | undefined;
		let thinkingDurationSeconds: number | undefined;
		let hasStepToolCall = false;
		let startsNewTextTrace = false;
		let answerStartedAt: number | undefined;

		// With tools available, a step's first text may be a remark before a
		// tool call rather than the answer. It is held back until that is
		// decided, so it does not flash up as the answer and then disappear.
		const canCallTools =
			selectedChatTools.length > 0 ||
			allowedDocumentIds.length > 0 ||
			selectedFolderIds.length > 0;
		let heldStepText = "";
		let isStepTextReleased = false;

		/**
		 * Appends to the open text trace. Opens a new one at a step boundary, after
		 * demoted step text, or when the last trace is not a text trace (a tool).
		 */
		const appendTraceText = (delta: string) => {
			const lastTrace = traces.at(-1);
			if (!startsNewTextTrace && lastTrace?.type === "text") {
				lastTrace.text += delta;
			} else {
				traces.push({ type: "text", text: delta });
			}
			startsNewTextTrace = false;
		};

		/**
		 * Text is only known to be intermediate once a tool call follows in the
		 * same step. Until then it was held back or already shown as the answer,
		 * so it is moved into the traces here and the answer starts over.
		 */
		const moveStepTextToTraces = () => {
			hasStepToolCall = true;

			const stepText = (currentText + heldStepText).trim();
			heldStepText = "";
			if (stepText) {
				traces.push({ type: "text", text: stepText });
				startsNewTextTrace = true;
				thinkingStartedAt ??= answerStartedAt;
			}

			if (hasReceivedText) {
				currentText = "";
				hasReceivedText = false;
				answerStartedAt = undefined;
				thinkingDurationSeconds = undefined;
				setStatus("waiting-for-response");
			}
		};

		/**
		 * The toggle controls how much the model reasons, not whether a trace is
		 * shown: GLM 5.3 always reasons (lowest effort "low"), while Mistral
		 * models send no reasoning with "none". So a trace is kept whenever
		 * thinking is enabled or the response actually carries reasoning.
		 */
		const getTracesToKeep = () => {
			const hasReasoning = traces.some(({ type }) => type === "text");
			return traces.length && (isExtendedThinkingEnabled || hasReasoning)
				? { traces, durationSeconds: thinkingDurationSeconds }
				: null;
		};

		const writeMessage = () =>
			updateMessage({
				chat: currentChat,
				messageId: localMessageId,
				content: currentText,
				citations: documentCitations.length ? documentCitations : null,
				web_citations: webCitations.length ? webCitations : null,
				parla_citations: parlaCitations.length ? parlaCitations : null,
				open_data_citations: openDataCitations.length
					? openDataCitations
					: null,
				datawrapper_chart_ids: datawrapperChartIds.length
					? datawrapperChartIds
					: null,
				traces: getTracesToKeep(),
				running_tool: runningTool,
			});

		const appendAnswerText = (text: string) => {
			// Set status to loading-text on first answer text
			if (!hasReceivedText) {
				setStatus("loading-text");
				hasReceivedText = true;
				answerStartedAt = Date.now();

				if (thinkingStartedAt !== undefined) {
					thinkingDurationSeconds = Math.max(
						1,
						Math.round((Date.now() - thinkingStartedAt) / 1000),
					);
				}
			}

			currentText += text;
			writeMessage();
		};

		/** Shows the held-back step text as the answer; later text streams directly. */
		const releaseHeldStepText = () => {
			if (!heldStepText) {
				return;
			}

			const text = heldStepText;
			heldStepText = "";
			isStepTextReleased = true;
			appendAnswerText(text);
		};

		let isSettled = false;
		settlePendingMessage = async ({ keepPartial }) => {
			if (isSettled) {
				return;
			}
			isSettled = true;

			if (keepPartial) {
				releaseHeldStepText();
			}

			// Persist whatever non-whitespace answer text has arrived, including
			// text that was still held back, even if the stream broke off later —
			// otherwise drop the placeholder.
			if (!keepPartial || !currentText.trim()) {
				removePendingMessageFromMemory(currentChat, localMessageId);
				return;
			}

			try {
				await persistPendingMessageToDb(currentChat, localMessageId, {
					content: currentText,
					type: "text",
					role: "assistant",
					allowed_document_ids: allowedDocumentIds,
					allowed_folder_ids: selectedFolderIds,
					citations: documentCitations.length ? documentCitations : null,
					web_citations: webCitations.length ? webCitations : null,
					parla_citations: parlaCitations.length ? parlaCitations : null,
					open_data_citations: openDataCitations.length
						? openDataCitations
						: null,
					datawrapper_chart_ids: datawrapperChartIds.length
						? datawrapperChartIds
						: null,
					external_tool_context: isExternalToolContext,
					traces: getTracesToKeep(),
				});
			} catch (error) {
				removePendingMessageFromMemory(currentChat, localMessageId);
				handleError(error, span);
			}
		};

		await parseStream(response.body, {
			onStepStart: () => {
				// Text the previous step left held back had no tool call after it.
				releaseHeldStepText();
				hasStepToolCall = false;
				startsNewTextTrace = true;
				isStepTextReleased = false;
			},
			onTextDelta: (delta: string) => {
				if (hasStepToolCall) {
					appendTraceText(delta);
					writeMessage();
					return;
				}

				if (!canCallTools || isStepTextReleased) {
					appendAnswerText(delta);
					return;
				}

				thinkingStartedAt ??= Date.now();
				heldStepText += delta;

				// Remarks before a tool call are short, but can look just like the
				// start of an answer (heading plus paragraph), so only their length
				// tells them apart. Longer text is taken to be the answer.
				if (heldStepText.length > HELD_STEP_TEXT_MAX_LENGTH) {
					releaseHeldStepText();
				}
			},
			onReasoningDelta: (delta: string) => {
				thinkingStartedAt ??= Date.now();
				appendTraceText(delta);
				writeMessage();
			},
			onToolStart: (toolName: string, toolCallId: string) => {
				moveStepTextToTraces();

				const tool = traceToolByStreamName[toolName];
				if (!tool) {
					writeMessage();
					return;
				}

				thinkingStartedAt ??= Date.now();
				runningToolCallId = toolCallId;
				runningTool = tool;

				// Consecutive calls of the same tool are one step in the trace.
				const lastTrace = traces.at(-1);
				if (lastTrace?.type !== "tool" || lastTrace.tool !== tool) {
					traces.push({ type: "tool", tool });
				}
				writeMessage();
			},
			onToolEnd: (toolCallId: string) => {
				if (toolCallId !== runningToolCallId) {
					return;
				}

				runningToolCallId = undefined;
				runningTool = undefined;
				writeMessage();
			},
			onCitations: (chunkIds: number[]) => {
				documentCitations = chunkIds;
				writeMessage();
				// Cache the citations now
				if (documentCitations.length) {
					ensureCached(documentCitations);
				}
			},
			onWebCitations: (webSources: WebCitationSource[]) => {
				webCitations = webSources;
				writeMessage();
				if (webSources.length) {
					ensureFaviconsCached(webSources.map(({ url }) => url));
				}
			},
			onParlaCitations: (sources: ParlaCitationSource[]) => {
				parlaCitations = sources;
				writeMessage();
			},
			onOpenDataCitations: (sources: OpenDataCitationSource[]) => {
				openDataCitations = sources;
				writeMessage();
			},
			onDatawrapperChartIds: (chartIds: string[]) => {
				datawrapperChartIds = chartIds;
				writeMessage();
			},
			onStreamError: () => {
				hasStreamError = true;
			},
			onFinish: async () => {
				releaseHeldStepText();
				// On error: keep the partial text, show the error banner.
				setStatus(hasStreamError ? "error" : "idle");
				setStreamingAbortController(null);
				await settlePendingMessage?.({ keepPartial: true });
			},
		});
	} catch (error) {
		// Only handle error if it's not an abort error
		const isUserAbort = error instanceof Error && error.name === "AbortError";

		// Stream broke off — keep the partial answer unless the user aborted.
		await settlePendingMessage?.({ keepPartial: !isUserAbort });
		if (isUserAbort) {
			setStatus("idle");
		} else {
			setStatus("error");
			if (error instanceof Error) {
				handleError(error, span);
			}
		}
		setStreamingAbortController(null);
	}
}

async function processStreamLine(
	line: string,
	callbacks: {
		onStepStart: () => void;
		onTextDelta: (delta: string) => void;
		onReasoningDelta: (delta: string) => void;
		onToolStart: (toolName: string, toolCallId: string) => void;
		onToolEnd: (toolCallId: string) => void;
		onCitations: (chunkIds: number[]) => void;
		onWebCitations: (webCitationSources: WebCitationSource[]) => void;
		onParlaCitations: (sources: ParlaCitationSource[]) => void;
		onOpenDataCitations: (sources: OpenDataCitationSource[]) => void;
		onDatawrapperChartIds: (chartIds: string[]) => void;
		onStreamError: () => void;
		onFinish: () => void | Promise<void>;
	},
): Promise<boolean> {
	if (!line.startsWith("data: ")) {
		return false;
	}

	const jsonStr = line.slice(6).trim();

	if (jsonStr === "[DONE]") {
		await callbacks.onFinish();
		return true;
	}

	try {
		const event = JSON.parse(jsonStr) as StreamEvent;

		if (event.type === "start-step") {
			callbacks.onStepStart();
			return false;
		}

		if (event.type === "text-delta") {
			callbacks.onTextDelta(event.delta);
			return false;
		}

		if (event.type === "reasoning-delta") {
			callbacks.onReasoningDelta(event.delta);
			return false;
		}

		if (event.type === "tool-input-start") {
			callbacks.onToolStart(event.toolName, event.toolCallId);
			return false;
		}

		if (
			event.type === "tool-output-available" ||
			event.type === "tool-output-error"
		) {
			callbacks.onToolEnd(event.toolCallId);
			return false;
		}

		if (event.type === "data-citations") {
			callbacks.onCitations(event.data);
			return false;
		}

		if (event.type === "data-web-citations") {
			callbacks.onWebCitations(event.data);
			return false;
		}

		if (event.type === "data-parla-citations") {
			callbacks.onParlaCitations(event.data);
			return false;
		}

		if (event.type === "data-open-data-citations") {
			callbacks.onOpenDataCitations(event.data);
			return false;
		}

		if (event.type === "data-datawrapper-chart-ids") {
			callbacks.onDatawrapperChartIds(event.data);
			return false;
		}

		if (event.type === "error") {
			callbacks.onStreamError();
			return false;
		}

		return false;
	} catch (_e) {
		useErrorStore
			.getState()
			.handleError(new Error("Failed to parse SSE event"));
		return false;
	}
}

async function parseStream(
	body: ReadableStream<Uint8Array>,
	callbacks: {
		onStepStart: () => void;
		onTextDelta: (delta: string) => void;
		onReasoningDelta: (delta: string) => void;
		onToolStart: (toolName: string, toolCallId: string) => void;
		onToolEnd: (toolCallId: string) => void;
		onCitations: (chunkIds: number[]) => void;
		onWebCitations: (webCitationSources: WebCitationSource[]) => void;
		onParlaCitations: (sources: ParlaCitationSource[]) => void;
		onOpenDataCitations: (sources: OpenDataCitationSource[]) => void;
		onDatawrapperChartIds: (chartIds: string[]) => void;
		onStreamError: () => void;
		onFinish: () => void | Promise<void>;
	},
) {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let finishCalled = false;

	while (true) {
		const { done, value } = await reader.read();
		if (done) {
			break;
		}

		buffer += decoder.decode(value, { stream: true });
		const lines = buffer.split("\n");
		buffer = lines.pop() || "";

		for (const line of lines) {
			const isFinished = await processStreamLine(line, callbacks);
			if (isFinished) {
				finishCalled = true;
			}
		}
	}

	if (!finishCalled) {
		useErrorStore
			.getState()
			.handleError(
				new Error(
					"stream was done before reaching the the last streaming line ([DONE])",
				),
			);
		await callbacks.onFinish();
	}
}
