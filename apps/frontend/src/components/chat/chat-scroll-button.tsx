import Content from "../../content";
import { useChatScrollingStore } from "../../store/use-chat-scrolling-store";

export const ChatScrollButton = () => {
	const scrollToBottom = useChatScrollingStore((state) => state.scrollToBottom);
	return (
		<button
			type="button"
			onClick={() => scrollToBottom()}
			className="absolute bottom-full mb-5 left-1/2 -translate-x-1/2 rounded-full hover:bg-hellblau-30 transition-colors duration-300 bg-white shadow-lg focus-visible:outline-2px"
			aria-label={Content["chat.scrollToBottomButton.ariaLabel"]}
		>
			<img
				src="/icons/scroll-icon.svg"
				alt=""
				aria-hidden="true"
				className="size-8"
			/>
		</button>
	);
};
