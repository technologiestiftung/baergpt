import { AssistantMessage } from "./assistant-message.tsx";
import ReactMarkdown from "react-markdown";
import { UserMessage } from "./user-message.tsx";
import type { ChatMessage as ChatMessageType } from "../../../common.ts";
import remarkGfm from "remark-gfm";
import { CodeBlock } from "./code-block/code-block.tsx";
import { MarkdownWrapperScrollableTable } from "../../primitives/markdown/markdown-wrapper-scrollable-table.tsx";
import {
	MarkdownExportableTable,
	TableExportVisibleContext,
} from "../../primitives/markdown/markdown-exportable-table.tsx";
import type { PluggableList } from "unified";
import { type JSX, memo, useEffect, useMemo, useState } from "react";
import { createMarkdownLinkWithDatawrapperEmbed } from "../../primitives/markdown/datawrapper-embed.tsx";
import { rehypeForceDisplayMath } from "../../primitives/markdown/force-display-math.ts";
import { normalizeMathDelimiters } from "../../primitives/markdown/normalize-math-delimiters.ts";
import { withFreshMacros } from "../../primitives/markdown/rehype-katex-fresh-macros.ts";
import { ThinkingTraces } from "./thinking-traces.tsx";
import { config } from "../../../config.ts";
import { captureError } from "../../../monitoring/capture-error.ts";
import { useChatButtonsVisibility } from "../hooks/use-chat-buttons-visibility.ts";

interface ChatMessageProps {
	message: ChatMessageType;
}

const CODE_FENCE_PATTERN = /^ {0,3}(`{3,}|~{3,})/m;
const MATH_PATTERN = /\$\$[\s\S]+?\$\$/;

// Loaded lazily, and only for messages that actually contain a code fence,
// so chats without code blocks never pay for the full language grammar
// bundle on the first-paint path. Cached at module scope so it's fetched once.
let rehypeHighlightPluginsPromise: Promise<PluggableList> | null = null;
function loadRehypeHighlightPlugins(): Promise<PluggableList> {
	rehypeHighlightPluginsPromise ??= Promise.all([
		import("rehype-highlight"),
		import("lowlight"),
	])
		.then(([{ default: rehypeHighlight }, { common }]): PluggableList => [
			[rehypeHighlight, { languages: common }],
		])
		.catch((error: unknown) => {
			rehypeHighlightPluginsPromise = null;
			throw error;
		});
	return rehypeHighlightPluginsPromise;
}

interface MathPlugins {
	remark: PluggableList;
	rehype: PluggableList;
}

let mathPluginsPromise: Promise<MathPlugins> | null = null;
function loadMathPlugins(): Promise<MathPlugins> {
	mathPluginsPromise ??= Promise.all([
		import("remark-math"),
		import("rehype-katex"),
	])
		.then(
			([{ default: remarkMath }, { default: rehypeKatex }]): MathPlugins => ({
				remark: [[remarkMath, { singleDollarTextMath: false }]],
				rehype: [rehypeForceDisplayMath, withFreshMacros(rehypeKatex)],
			}),
		)
		.catch((error: unknown) => {
			mathPluginsPromise = null;
			throw error;
		});
	return mathPluginsPromise;
}

/**
 * Memoized: while an answer streams, only the streaming message gets a new
 * object (see `updateMessage`), so the markdown of all others is not re-parsed.
 */
export const ChatMessage = memo(function ChatMessage({
	message,
}: ChatMessageProps): JSX.Element {
	const { role, content, traces } = message;
	// An assistant message with traces but no content yet is still streaming
	// its reasoning, so it has to render before the answer arrives.
	const hasAssistantContent = content !== "" || Boolean(traces);

	const datawrapperChartIds = message.datawrapper_chart_ids;

	// A new link component type on every render would remount (and reload)
	// each embedded chart while streaming, so only rebuild when the ids change
	const customComponents = useMemo(() => {
		// Only ids this message's own `publish_visualization` calls produced may
		// auto-embed — never whatever the model's text happens to reproduce
		const allowedDatawrapperChartIds = config.featureFlagMcpDatawrapperAllowed
			? (datawrapperChartIds ?? [])
			: [];

		return {
			table: MarkdownWrapperScrollableTable,
			a: createMarkdownLinkWithDatawrapperEmbed(allowedDatawrapperChartIds),
			img: () => null,
			pre: CodeBlock,
		};
	}, [datawrapperChartIds]);

	const { isLastMessage, hasChatButtons } = useChatButtonsVisibility(message);
	const assistantComponents = useMemo(
		() => ({ ...customComponents, table: MarkdownExportableTable }),
		[customComponents],
	);

	const hasCodeFence = CODE_FENCE_PATTERN.test(content);
	const [loadedRehypePlugins, setLoadedRehypePlugins] =
		useState<PluggableList | null>(null);
	useEffect(() => {
		if (!hasCodeFence || loadedRehypePlugins) {
			return;
		}
		loadRehypeHighlightPlugins()
			.then(setLoadedRehypePlugins)
			.catch(captureError);
	}, [hasCodeFence, loadedRehypePlugins]);

	const markdown = useMemo(() => normalizeMathDelimiters(content), [content]);
	const hasMath = MATH_PATTERN.test(markdown);
	const [loadedMathPlugins, setLoadedMathPlugins] =
		useState<MathPlugins | null>(null);
	useEffect(() => {
		if (!hasMath || loadedMathPlugins) {
			return;
		}
		loadMathPlugins().then(setLoadedMathPlugins).catch(captureError);
	}, [hasMath, loadedMathPlugins]);

	const remarkPlugins = useMemo<PluggableList>(
		() => [remarkGfm, ...(loadedMathPlugins?.remark ?? [])],
		[loadedMathPlugins],
	);
	const rehypePlugins = useMemo<PluggableList | undefined>(() => {
		const plugins: PluggableList = [
			...(loadedRehypePlugins ?? []),
			...(loadedMathPlugins?.rehype ?? []),
		];
		return plugins.length > 0 ? plugins : undefined;
	}, [loadedRehypePlugins, loadedMathPlugins]);

	return (
		<div className="flex flex-col" data-message-id={message.id}>
			{role === "assistant" && hasAssistantContent && (
				<div className="mb-8">
					<AssistantMessage
						message={message}
						isLastMessage={isLastMessage}
						hasChatButtons={hasChatButtons}
					>
						<ThinkingTraces message={message} />
						{content !== "" && (
							<TableExportVisibleContext.Provider value={hasChatButtons}>
								<ReactMarkdown
									remarkPlugins={remarkPlugins}
									rehypePlugins={rehypePlugins}
									className="markdown-container"
									components={assistantComponents}
								>
									{markdown}
								</ReactMarkdown>
							</TableExportVisibleContext.Provider>
						)}
					</AssistantMessage>
				</div>
			)}

			{role === "user" && (
				<UserMessage message={message}>
					<ReactMarkdown
						remarkPlugins={remarkPlugins}
						rehypePlugins={rehypePlugins}
						className="markdown-container markdown-container-user"
						components={customComponents}
					>
						{markdown}
					</ReactMarkdown>
				</UserMessage>
			)}
		</div>
	);
});
