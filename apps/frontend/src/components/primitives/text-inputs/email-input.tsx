import { type FormEvent, useRef, useState, useEffect } from "react";
import Content from "../../../content.ts";
import { checkEmailAllowed } from "../../../api/auth/check-email-allowed.ts";
import { captureError } from "../../../monitoring/capture-error.ts";

const DEBOUNCE_MS = 1_000;

let abortController: AbortController | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

export function EmailInput({
	id,
	placeholder,
	className = "",
	defaultValue = "",
	useEmailAllowedCheck,
	hint,
}: {
	id: string;
	placeholder?: string;
	className?: string;
	defaultValue?: string;
	useEmailAllowedCheck: boolean;
	hint?: string;
}) {
	const inputRef = useRef<HTMLInputElement>(null);
	const [value, setValue] = useState<string>(defaultValue || "");
	const [errorMessage, setErrorMessage] = useState<string>("");

	useEffect(() => {
		// Clean up on unmount
		return () => {
			debounceTimer && clearTimeout(debounceTimer);
			abortController?.abort();
		};
	}, []);

	const cancelEmailAllowedCheck = () => {
		if (debounceTimer) {
			clearTimeout(debounceTimer);
		}
		abortController?.abort();
	};

	const debouncedEmailAllowedCheck = (email: string) => {
		const input = inputRef.current;
		if (!input) {
			return;
		}

		cancelEmailAllowedCheck();

		debounceTimer = setTimeout(async () => {
			abortController = new AbortController();

			const { isAllowed, error } = await checkEmailAllowed(
				email,
				abortController.signal,
			);

			if (abortController.signal.aborted) {
				return;
			}

			if (error) {
				captureError(error);
				return;
			}

			if (!isAllowed) {
				input.setCustomValidity(Content["form.validation.email.customError"]);
				setErrorMessage(getErrorMessage(input));
			} else {
				input.setCustomValidity("");
			}
		}, DEBOUNCE_MS);
	};

	const handleInput = (event: FormEvent<HTMLInputElement>) => {
		const input = event.currentTarget;
		setValue(input.value);
		input.setCustomValidity("");

		// Only hide errors while typing; new errors wait for blur or submit
		if (errorMessage && getErrorMessage(input) !== errorMessage) {
			setErrorMessage("");
		}

		if (!useEmailAllowedCheck) {
			return;
		}

		if (input.value && !input.validity.typeMismatch) {
			debouncedEmailAllowedCheck(input.value);
		} else {
			cancelEmailAllowedCheck();
		}
	};

	const handleBlur = (event: FormEvent<HTMLInputElement>) => {
		const input = event.currentTarget;
		if (input.value) {
			setErrorMessage(getErrorMessage(input));
		}
	};

	const handleInvalid = (event: FormEvent<HTMLInputElement>) => {
		setErrorMessage(getErrorMessage(event.currentTarget));
	};

	return (
		<>
			<input
				ref={inputRef}
				id={id}
				name={id}
				type="email"
				required
				value={value}
				onInput={handleInput}
				onBlur={handleBlur}
				onInvalid={handleInvalid}
				aria-invalid={Boolean(errorMessage)}
				className={`
					peer border border-schwarz-40 rounded-3px p-2.5
					focus-visible:outline-default 
					aria-[invalid=true]:border-berlin-rot
					focus:text-black
					${className}
				`}
				placeholder={placeholder}
			/>
			{hint && <p className="text-xs leading-4 text-dunkelblau-65">{hint}</p>}
			{errorMessage && (
				<div
					className="text-berlin-rot mt-1.5 text-sm"
					dangerouslySetInnerHTML={{
						__html: errorMessage,
					}}
				/>
			)}
		</>
	);
}

function getErrorMessage(input: HTMLInputElement) {
	const validity = input.validity;

	if (validity.typeMismatch) {
		return Content["form.validation.email.typeMismatch"];
	}

	if (validity.valueMissing) {
		return Content["form.validation.general.valueMissing"];
	}

	if (validity.customError) {
		return Content["form.validation.email.customError"];
	}

	return "";
}
