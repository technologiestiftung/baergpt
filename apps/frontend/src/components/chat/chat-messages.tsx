import React from "react";
import { useInferenceLoadingStatusStore } from "../../store/use-inference-loading-status-store.ts";
import { useChatsStore } from "../../store/use-chats-store.ts";
import { ChatMessage } from "./chat-message/chat-message.tsx";
import { useCurrentChatIdStore } from "../../store/current-chat-id-store.ts";
import { BlueSquareIcon } from "../primitives/icons/blue-square-icon.tsx";
import Content from "../../content.ts";
import { chatFormId } from "./chat-form/chat-form.tsx";
import { ChatErrorMessage } from "./chat-message/chat-error-message.tsx";
import { ChatInfoMessage } from "./chat-message/chat-info-message.tsx";
import { ChatScrollButton } from "./chat-scroll-button.tsx";
import { useChatScrolling } from "./hooks/use-chat-scrolling.tsx";

export const ChatMessages: React.FC<React.PropsWithChildren> = ({
	children,
}) => {
	const { status } = useInferenceLoadingStatusStore();
	const { currentChatId } = useCurrentChatIdStore();
	const { chats } = useChatsStore();

	const currentChat = chats.find((chat) => chat.id === currentChatId);
	const messages = currentChat?.messages ?? [];
	const userMessageCount = messages.filter(
		(message) => message.role === "user",
	).length;

	const {
		messagesContainerRef,
		contentRef,
		spacerRef,
		footerRef,
		isAtBottom,
		onScroll,
	} = useChatScrolling(currentChatId, userMessageCount);

	// Once reasoning traces stream in, the last message renders its own loading
	// label above the traces — the standalone one below would duplicate it.
	const isThinkingVisible = Boolean(messages.at(-1)?.traces);
	const isWaitingForResponse =
		status === "waiting-for-response" && !isThinkingVisible;
	const hasError = status === "error";

	return (
		<div
			ref={messagesContainerRef}
			onScroll={onScroll}
			data-testid="chat-scroll-container"
			className="chat-scrollbar h-full flex flex-col items-center w-full overflow-y-auto [contain:inline-size] px-4 md:px-8"
		>
			<output
				form={chatFormId}
				role="log"
				className="w-full max-w-[700px] flex-1 flex flex-col gap-y-1 lg:gap-y-3.5 text-dunkelblau-200"
			>
				<h2 className="sr-only">{Content["chat.messages.heading"]}</h2>
				<div
					ref={contentRef}
					className="flex w-full flex-col gap-y-1 lg:gap-y-3.5 first:pt-4"
				>
					{messages.map((message) => (
						<ChatMessage key={message.clientKey} message={message} />
					))}
					{isWaitingForResponse && (
						<div className="text-dunkelblau-50 flex gap-2 w-full items-center">
							<BlueSquareIcon />
							<span className="text-sm">{Content["chat.loadingText"]}</span>
						</div>
					)}
					{hasError && <ChatErrorMessage />}
					<ChatInfoMessage />
				</div>
				<div ref={spacerRef} aria-hidden="true" className="shrink-0" />
			</output>
			<div
				ref={footerRef}
				className="sticky bottom-0 z-10 w-full max-w-[700px] flex flex-col pb-3.5 md:pb-5 bg-[linear-gradient(to_bottom,transparent_8px,white_8px)]"
			>
				{!isAtBottom && <ChatScrollButton />}
				{children}
			</div>
		</div>
	);
};
