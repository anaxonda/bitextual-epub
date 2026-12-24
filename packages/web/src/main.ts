// The website's page: choosing books and settings, the chapter picker, API
// keys (memory only unless remembered), progress and results. The heavy
// work happens in worker.ts.

import type { ParagraphBreaks } from "@bitextual/core/bilingual-epub.ts";
import type { GapKind } from "@bitextual/core/book.ts";
import type { LlmConfig } from "@bitextual/core/translate.ts";
import {
	initLibrary,
	keepBooks,
	onAddTranslation,
	readInOverlay,
	replaceBook,
	saveBook,
	saveFile,
	withBookId,
} from "./library.ts";
import { initShare, type Prepared, wireShare } from "./share.ts";
import {
	type LibraryBook,
	libraryDelete,
	libraryGet,
	libraryGetOriginal,
	libraryList,
	pendingPut,
	pendingTake,
} from "./store.ts";
import type { ChapterInfo, FromWorker, Output, ToWorker } from "./worker.ts";

type Source = "published" | "machine";
type Provider = "openrouter" | "openai" | "local";
type Prices = { input: number; output: number };

const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;

const els = {
	form: $<HTMLFormElement>("app"),
	original: $<HTMLInputElement>("original"),
	translation: $<HTMLInputElement>("translation"),
	dropOriginal: $("drop-original"),
	dropTranslation: $("drop-translation"),
	sourceSeg: $("source-seg"),
	into: $("into"),
	intoTitle: $("into-title"),
	intoCancel: $("into-cancel"),
	gapsBox: $("gaps-box"),
	gapsWhich: $<HTMLSelectElement>("gaps-which"),
	publishedPanel: $("published-panel"),
	machinePanel: $("machine-panel"),
	modelPanel: $("model-panel"),
	repair: $<HTMLInputElement>("repair"),
	keepUnmatched: $<HTMLInputElement>("keep-unmatched"),
	fill: $<HTMLInputElement>("fill"),
	fillWhich: $<HTMLSelectElement>("fill-which"),
	fillHint: $("fill-hint"),
	targetRow: $("target-row"),
	provider: $<HTMLSelectElement>("provider"),
	model: $<HTMLInputElement>("model"),
	models: $<HTMLDataListElement>("models"),
	target: $<HTMLInputElement>("target"),
	baseUrlRow: $("base-url-row"),
	baseUrl: $<HTMLInputElement>("base-url"),
	keyBox: $("key-box"),
	keyConnected: $("key-connected"),
	keyStatus: $("key-status"),
	keyForget: $("key-forget"),
	keyEntry: $("key-entry"),
	key: $<HTMLInputElement>("key"),
	keyOr: $("key-or"),
	connect: $<HTMLButtonElement>("connect"),
	connectHint: $("connect-hint"),
	remember: $<HTMLInputElement>("remember"),
	cap: $<HTMLInputElement>("cap"),
	chaptersBox: $("chapters-box"),
	chapters: $<HTMLOListElement>("chapters"),
	selectAll: $("select-all"),
	selectNone: $("select-none"),
	estimate: $("estimate"),
	needs: $("needs"),
	modelTitle: $("model-title"),
	trial: $<HTMLButtonElement>("trial"),
	make: $<HTMLButtonElement>("make"),
	progressBox: $("progress-box"),
	barFill: $("bar-fill"),
	progressText: $("progress-text"),
	cancel: $("cancel"),
	error: $("error"),
	resultBox: $("result-box"),
	summary: $("summary"),
	download: $<HTMLButtonElement>("download"),
	share: $<HTMLButtonElement>("share"),
	resultFormat: $<HTMLSelectElement>("result-format"),
	resultBreaks: $<HTMLSelectElement>("result-breaks"),
	resultHint: $("result-hint"),
	openReader: $<HTMLButtonElement>("open-reader"),
	overlay: $("reader-overlay"),
	closeReader: $("close-reader"),
	readerTab: $<HTMLAnchorElement>("reader-tab"),
	readerFrame: $<HTMLIFrameElement>("reader-frame"),
	saved: $("saved"),
	update: $("update"),
	updateReload: $<HTMLButtonElement>("update-reload"),
};

const OUTPUT_HINTS: Partial<Record<Output, string>> = {
	footnotes:
		"Tap ↔ after a paragraph to see its translation. Works in KOReader and in Kobo's own reader.",
	inline: "Each paragraph is followed by its translation, in grey italics.",
	reader:
		"One HTML file for any browser: side by side, alternating, or tap a paragraph to reveal its translation. Works offline.",
};

const state = {
	source: "published" as Source,
	/** The kept book a translation is being added to. */
	into: undefined as LibraryBook | undefined,
	/** The book just made: its footnote EPUB, every format is made from it. */
	result: undefined as
		| {
				master: Uint8Array;
				name: string;
				title: string;
				id?: string;
				/** When it was made: a file made for sharing is for this one. */
				made: number;
		  }
		| undefined,
	original: undefined as { name: string; bytes: ArrayBuffer } | undefined,
	translation: undefined as { name: string; bytes: ArrayBuffer } | undefined,
	chapters: [] as ChapterInfo[],
	selected: new Set<number>(),
	anchor: undefined as number | undefined,
	keys: new Map<Provider, string>(),
	prices: new Map<string, Prices>(),
	busy: false,
	reader: undefined as string | undefined,
};

// ------------------------------------------------------------------ worker

let worker = startWorker();
let nextId = 1;
let current: { id: number; resolve: (m: FromWorker) => void } | undefined;
let started = 0;

function startWorker(): Worker {
	const w = new Worker(new URL("worker.js", import.meta.url), {
		type: "module",
	});
	w.addEventListener("message", (event: MessageEvent<FromWorker>) => {
		const message = event.data;
		if (!current || message.id !== current.id) {
			return;
		}
		if (message.type === "progress") {
			showProgress(message);
			return;
		}
		current.resolve(message);
	});
	w.addEventListener("error", (event) => {
		current?.resolve({
			type: "error",
			id: current.id,
			message:
				event.message || "Something went wrong in the background worker.",
		});
	});
	return w;
}

type Request = ToWorker extends infer T
	? T extends { id: number }
		? Omit<T, "id">
		: never
	: never;

function ask(
	request: Request,
	transfer: Transferable[] = [],
): Promise<FromWorker> {
	const id = nextId++;
	return new Promise((resolve) => {
		current = { id, resolve };
		worker.postMessage({ ...request, id } as ToWorker, transfer);
	});
}

function cancel() {
	worker.terminate();
	if (current) {
		current.resolve({
			type: "error",
			id: current.id,
			message: "Cancelled. Finished parts are kept.",
		});
	}
	worker = startWorker();
}

// ------------------------------------------------------------------ choices

function segmented(container: HTMLElement, onChange: (value: string) => void) {
	const buttons = Array.from(
		container.querySelectorAll<HTMLButtonElement>("button"),
	);
	const select = (value: string) => {
		for (const button of buttons) {
			button.setAttribute(
				"aria-checked",
				String(button.getAttribute("data-value") === value),
			);
		}
		onChange(value);
	};
	for (const button of buttons) {
		button.addEventListener("click", () =>
			select(button.getAttribute("data-value") ?? ""),
		);
		button.addEventListener("keydown", (event) => {
			const index = buttons.indexOf(button);
			const step =
				event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
			if (step) {
				const next = buttons[(index + step + buttons.length) % buttons.length];
				next?.focus();
				next?.click();
			}
		});
	}
	return select;
}

const selectSource = segmented(els.sourceSeg, (value) => {
	state.source = value as Source;
	els.resultBox.hidden = true;
	hideError();
	els.publishedPanel.hidden = state.source !== "published";
	els.machinePanel.hidden = state.source !== "machine";
	showModelPanel();
	if (state.source === "machine") {
		void inspect();
	}
	update();
});

/** Model and key: for machine translation, or to fill a published one's gaps. */
function showModelPanel() {
	const filling = state.source === "published" && els.fill.checked;
	els.modelPanel.hidden = state.source !== "machine" && !filling;
	els.targetRow.hidden = filling;
	els.fillHint.hidden = !filling;
	if (!els.modelPanel.hidden) {
		void loadPrices();
	}
}
els.fill.addEventListener("change", () => {
	showModelPanel();
	update();
});
els.fillWhich.addEventListener("change", () => {
	if (!els.fill.checked) {
		els.fill.checked = true;
		showModelPanel();
	}
	update();
});

function showResultFormat() {
	const format = els.resultFormat.value as Output;
	els.resultBreaks.hidden = format === "reader";
	els.resultHint.textContent = OUTPUT_HINTS[format] ?? "";
}
els.resultFormat.addEventListener("change", showResultFormat);
showResultFormat();

function fileInput(
	input: HTMLInputElement,
	drop: HTMLElement,
	onFile: (file: { name: string; bytes: ArrayBuffer }) => void,
) {
	const take = async (file: File | undefined) => {
		if (!file) {
			return;
		}
		onFile({ name: file.name, bytes: await file.arrayBuffer() });
		markChosen(drop, file.name);
	};
	input.addEventListener("change", () => void take(input.files?.[0]));
	drop.addEventListener("dragover", (event) => {
		event.preventDefault();
		drop.classList.add("over");
	});
	drop.addEventListener("dragleave", () => drop.classList.remove("over"));
	drop.addEventListener("drop", (event) => {
		event.preventDefault();
		drop.classList.remove("over");
		void take(event.dataTransfer?.files[0]);
	});
}

function markChosen(drop: HTMLElement, name: string) {
	drop.classList.add("chosen");
	const strong = drop.querySelector("strong");
	if (strong) {
		strong.textContent = name;
	}
	const small = drop.querySelector("small");
	if (small) {
		small.textContent = "Choose another file to replace it";
	}
}

fileInput(els.original, els.dropOriginal, (file) => {
	state.original = file;
	state.chapters = [];
	if (state.source === "machine") {
		void inspect();
	}
	update();
});
fileInput(els.translation, els.dropTranslation, (file) => {
	state.translation = file;
	update();
});

// ------------------------------------------------------------------ chapters

async function inspect() {
	if (
		!state.original ||
		state.chapters.length > 0 ||
		state.busy ||
		intoBilingual()
	) {
		return;
	}
	els.chaptersBox.hidden = false;
	els.chapters.innerHTML = "";
	const loading = document.createElement("li");
	loading.textContent = "Reading the book…";
	els.chapters.append(loading);
	const reply = await ask({
		type: "inspect",
		book: state.original.bytes.slice(0),
	});
	if (reply.type === "inspected") {
		state.chapters = reply.chapters;
		state.selected = new Set(reply.chapters.map((chapter) => chapter.number));
		renderChapters();
	} else if (reply.type === "error") {
		showError(reply.message);
		els.chaptersBox.hidden = true;
	}
	update();
}

function renderChapters() {
	els.chapters.innerHTML = "";
	const prices = currentPrices();
	for (const chapter of state.chapters) {
		const item = document.createElement("li");
		item.setAttribute("role", "checkbox");
		item.tabIndex = 0;
		item.setAttribute("data-number", String(chapter.number));
		const box = document.createElement("span");
		box.className = "box";
		const title = document.createElement("span");
		title.className = "ch-title";
		title.textContent = chapter.title || `Part ${chapter.number}`;
		title.title = title.textContent;
		const meta = document.createElement("span");
		meta.className = "ch-meta";
		const cost = prices ? priceOf(chapter, prices) : undefined;
		meta.textContent = `${chapter.paragraphs} ¶${cost == null ? "" : ` · ${money(cost)}`}`;
		item.append(box, title, meta);
		els.chapters.append(item);
	}
	paintSelection();
}

function paintSelection() {
	for (const item of Array.from(els.chapters.children) as HTMLElement[]) {
		const number = Number(item.getAttribute("data-number"));
		item.setAttribute("aria-checked", String(state.selected.has(number)));
	}
	update();
}

function clickChapter(number: number, shift: boolean) {
	if (shift && state.anchor !== undefined) {
		// a range takes the state of the chapter clicked before it
		const on = state.selected.has(state.anchor);
		const [from, to] = [
			Math.min(state.anchor, number),
			Math.max(state.anchor, number),
		];
		for (let n = from; n <= to; n += 1) {
			if (on) {
				state.selected.add(n);
			} else {
				state.selected.delete(n);
			}
		}
	} else {
		// a plain or Ctrl/Cmd click toggles just this chapter
		if (state.selected.has(number)) {
			state.selected.delete(number);
		} else {
			state.selected.add(number);
		}
		state.anchor = number;
	}
	paintSelection();
}

els.chapters.addEventListener("click", (event) => {
	const item = (event.target as HTMLElement).closest<HTMLElement>(
		"li[data-number]",
	);
	if (item) {
		clickChapter(Number(item.getAttribute("data-number")), event.shiftKey);
	}
});
els.chapters.addEventListener("keydown", (event) => {
	const item = (event.target as HTMLElement).closest<HTMLElement>(
		"li[data-number]",
	);
	if (!item) {
		return;
	}
	if (event.key === " " || event.key === "Enter") {
		event.preventDefault();
		clickChapter(Number(item.getAttribute("data-number")), event.shiftKey);
	} else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
		event.preventDefault();
		const next = (
			event.key === "ArrowDown"
				? item.nextElementSibling
				: item.previousElementSibling
		) as HTMLElement | null;
		next?.focus();
		if (next && event.shiftKey) {
			clickChapter(Number(next.getAttribute("data-number")), true);
		}
	}
});
els.selectAll.addEventListener("click", () => {
	state.selected = new Set(state.chapters.map((chapter) => chapter.number));
	paintSelection();
});
els.selectNone.addEventListener("click", () => {
	state.selected.clear();
	paintSelection();
});

// ------------------------------------------------------------------ prices and estimate

let pricesLoading: Promise<void> | undefined;

function loadPrices(): Promise<void> {
	pricesLoading ??= (async () => {
		try {
			const response = await fetch("https://openrouter.ai/api/v1/models");
			const data = (await response.json()) as {
				data: Array<{
					id: string;
					pricing?: { prompt?: string; completion?: string };
				}>;
			};
			const options = document.createDocumentFragment();
			for (const model of data.data.sort((a, b) => a.id.localeCompare(b.id))) {
				const input = Number(model.pricing?.prompt);
				const output = Number(model.pricing?.completion);
				if (Number.isFinite(input) && Number.isFinite(output) && input >= 0) {
					state.prices.set(model.id, { input, output });
				}
				const option = document.createElement("option");
				option.value = model.id;
				options.append(option);
			}
			els.models.replaceChildren(options);
			renderChapters();
		} catch {
			// prices are only for the estimate; translation works without them
		}
	})();
	return pricesLoading;
}

function currentPrices(): Prices | undefined {
	const provider = els.provider.value as Provider;
	const model = els.model.value.trim();
	if (provider === "local") {
		return { input: 0, output: 0 };
	}
	return (
		state.prices.get(provider === "openai" ? `openai/${model}` : model) ??
		state.prices.get(model)
	);
}

function priceOf(chapter: ChapterInfo, prices: Prices): number {
	return (
		chapter.inputTokens * prices.input + chapter.outputTokens * prices.output
	);
}

function money(cost: number): string {
	if (cost === 0) {
		return "free";
	}
	if (cost < 0.001) {
		return "<$0.001";
	}
	return `$${cost.toFixed(cost < 0.1 ? 3 : 2)}`;
}

function minutes(seconds: number): string {
	return seconds < 90
		? "about a minute"
		: `about ${Math.round(seconds / 60)} min`;
}

function update() {
	const machine = state.source === "machine";
	// a book that has a translation: machine translation fills its gaps
	const filling = machine && intoBilingual();
	els.gapsBox.hidden = !filling;
	if (filling) {
		els.chaptersBox.hidden = true;
	}
	const provider = els.provider.value as Provider;
	els.trial.hidden = !machine || filling;
	els.make.textContent = state.into
		? `Save into “${short(state.into.title)}”`
		: "Make bilingual book";
	let ready = Boolean(state.original) || filling;
	if (filling) {
		els.estimate.textContent = "Priced as the gaps are translated";
		ready &&= provider === "local" || Boolean(keyFor(provider));
	} else if (machine) {
		const chosen = state.chapters.filter((chapter) =>
			state.selected.has(chapter.number),
		);
		const paragraphs = chosen.reduce(
			(sum, chapter) => sum + chapter.paragraphs,
			0,
		);
		const prices = currentPrices();
		const cost = prices
			? chosen.reduce((sum, chapter) => sum + priceOf(chapter, prices), 0)
			: undefined;
		const seconds = chosen.reduce((sum, chapter) => sum + chapter.seconds, 0);
		els.estimate.textContent = state.chapters.length
			? `${chosen.length} of ${state.chapters.length} chapters · ${paragraphs} paragraphs · ${cost == null ? "price unknown for this model" : money(cost)} · ${minutes(seconds)}`
			: "";
		ready &&=
			chosen.length > 0 && (provider === "local" || Boolean(keyFor(provider)));
	} else {
		els.estimate.textContent =
			state.original && state.translation
				? els.fill.checked
					? "Matching is free · the gaps are priced as they are translated"
					: "Free · usually under a minute"
				: "";
		ready &&= Boolean(state.translation);
		if (els.fill.checked) {
			ready &&= provider === "local" || Boolean(keyFor(provider));
		}
	}
	// Say what is missing, rather than only greying out the button.
	const usesModel = machine || els.fill.checked;
	const keyMissing = usesModel && provider !== "local" && !keyFor(provider);
	els.modelTitle.textContent = machine
		? "Model and API key"
		: "Model and API key, for the gaps only (matching the books stays free)";
	els.keyBox.classList.toggle("missing", keyMissing);
	const needs = filling
		? keyMissing
			? `Translating the gaps uses a language model: ${provider === "openrouter" ? "connect OpenRouter or paste an API key" : "paste your OpenAI API key"} in step 2.`
			: provider === "local" && !els.model.value.trim()
				? "Enter the model name your local server runs."
				: ""
		: !state.original
			? "Choose the book in step 1."
			: !machine && !state.translation
				? "Choose the translation in step 2."
				: machine && state.chapters.length > 0 && state.selected.size === 0
					? "Choose at least one chapter."
					: keyMissing
						? `${machine ? "Machine translation" : "Translating the gaps"} uses a language model: ${provider === "openrouter" ? "connect OpenRouter or paste an API key" : "paste your OpenAI API key"} in step 2.`
						: usesModel && provider === "local" && !els.model.value.trim()
							? "Enter the model name your local server runs."
							: "";
	els.needs.textContent = needs;
	els.needs.hidden = !needs || state.busy;
	els.make.disabled = !ready || state.busy;
	els.trial.disabled = !ready || state.busy;
}

// ------------------------------------------------------------------ keys

function keyFor(provider: Provider): string | undefined {
	return state.keys.get(provider);
}

function storageKey(provider: Provider) {
	return `bitextual-epub:key:${provider}`;
}

function setKey(
	provider: Provider,
	key: string | undefined,
	remember: boolean,
) {
	if (key) {
		state.keys.set(provider, key);
	} else {
		state.keys.delete(provider);
	}
	try {
		if (key && remember) {
			localStorage.setItem(storageKey(provider), key);
		} else {
			localStorage.removeItem(storageKey(provider));
		}
	} catch {
		// storage blocked: the key stays in memory only
	}
	renderKey();
}

function renderKey() {
	const provider = els.provider.value as Provider;
	const key = keyFor(provider);
	els.keyBox.hidden = provider === "local";
	els.baseUrlRow.hidden = provider !== "local";
	els.keyConnected.hidden = !key;
	els.keyEntry.hidden = Boolean(key);
	els.connect.hidden = provider !== "openrouter";
	els.keyOr.hidden = provider !== "openrouter";
	els.connectHint.hidden = provider !== "openrouter";
	if (key) {
		let remembered = false;
		try {
			remembered = localStorage.getItem(storageKey(provider)) === key;
		} catch {}
		els.keyStatus.textContent = `${provider === "openai" ? "OpenAI" : "OpenRouter"} key ready (…${key.slice(-4)})${remembered ? ", remembered on this device" : ", for this visit only"}`;
	}
	update();
}

for (const provider of ["openrouter", "openai"] as const) {
	try {
		const saved = localStorage.getItem(storageKey(provider));
		if (saved) {
			state.keys.set(provider, saved);
		}
	} catch {}
}

els.key.addEventListener("change", () => {
	const key = els.key.value.trim();
	els.key.value = "";
	if (key) {
		setKey(els.provider.value as Provider, key, els.remember.checked);
	}
});
els.keyForget.addEventListener("click", () =>
	setKey(els.provider.value as Provider, undefined, false),
);
els.provider.addEventListener("change", () => {
	const provider = els.provider.value as Provider;
	if (provider === "openai" && els.model.value.startsWith("openai/")) {
		els.model.value = els.model.value.slice("openai/".length);
	} else if (provider === "openrouter" && !els.model.value.includes("/")) {
		els.model.value = `openai/${els.model.value}`;
	} else if (provider === "local") {
		els.model.value = "";
		els.model.placeholder = "e.g. qwen3:8b";
	}
	renderKey();
	renderChapters();
});
els.model.addEventListener("input", () => renderChapters());

// OpenRouter's sign-in (OAuth with PKCE): the page sends a hashed secret,
// OpenRouter returns a one-time code to this page, and the page trades the
// code and the secret for a key. The key is never seen by anyone else.
els.connect.addEventListener("click", async () => {
	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
	const challenge = base64url(
		new Uint8Array(
			await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
		),
	);
	sessionStorage.setItem("bitextual-epub:verifier", verifier);
	sessionStorage.setItem(
		"bitextual-epub:settings",
		JSON.stringify({
			model: els.model.value,
			target: els.target.value,
			remember: els.remember.checked,
			into: state.into?.id,
			source: state.source,
			fill: els.fill.checked ? els.fillWhich.value : "",
		}),
	);
	if (state.original && !state.into) {
		await pendingPut(state.original);
	}
	if (state.source === "published" && state.translation) {
		await pendingPut(state.translation, "translation");
	}
	const cap = Math.max(1, Math.round(Number(els.cap.value) || 5));
	const callback = location.origin + location.pathname;
	location.href = `https://openrouter.ai/auth?${new URLSearchParams({
		callback_url: callback,
		code_challenge: challenge,
		code_challenge_method: "S256",
		limit: String(cap),
		expiration: "30-days",
	})}`;
});

async function finishConnect() {
	const params = new URLSearchParams(location.search);
	const code = params.get("code");
	if (!code) {
		return;
	}
	history.replaceState(null, "", location.pathname);
	const verifier = sessionStorage.getItem("bitextual-epub:verifier");
	sessionStorage.removeItem("bitextual-epub:verifier");
	const settings = JSON.parse(
		sessionStorage.getItem("bitextual-epub:settings") ?? "{}",
	) as {
		model?: string;
		target?: string;
		into?: string;
		remember?: boolean;
		source?: Source;
		fill?: string;
	};
	sessionStorage.removeItem("bitextual-epub:settings");
	if (settings.fill) {
		els.fill.checked = true;
		els.fillWhich.value = settings.fill;
	}
	selectSource(settings.source === "published" ? "published" : "machine");
	const translationBook = await pendingTake("translation");
	if (translationBook) {
		state.translation = translationBook;
		markChosen(els.dropTranslation, translationBook.name);
	}
	if (settings.model) {
		els.model.value = settings.model;
	}
	if (settings.target) {
		els.target.value = settings.target;
	}
	els.remember.checked = Boolean(settings.remember);
	const into = settings.into
		? (await libraryList()).find((book) => book.id === settings.into)
		: undefined;
	const book = await pendingTake();
	if (into) {
		await enterInto(into, false);
	} else if (book) {
		state.original = book;
		markChosen(els.dropOriginal, book.name);
		void inspect();
	}
	if (!verifier) {
		showError("The OpenRouter sign-in expired. Connect again.");
		return;
	}
	try {
		const response = await fetch("https://openrouter.ai/api/v1/auth/keys", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				code,
				code_verifier: verifier,
				code_challenge_method: "S256",
			}),
		});
		const data = (await response.json()) as { key?: string };
		if (!response.ok || !data.key) {
			throw new Error();
		}
		els.provider.value = "openrouter";
		setKey("openrouter", data.key, els.remember.checked);
	} catch {
		showError(
			"OpenRouter didn't finish connecting. Try again, or paste a key instead.",
		);
	}
}

function base64url(bytes: Uint8Array): string {
	let text = "";
	for (const byte of bytes) {
		text += String.fromCharCode(byte);
	}
	return btoa(text)
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

// ------------------------------------------------------------------ running

function llmConfig(): LlmConfig {
	const provider = els.provider.value as Provider;
	const model = els.model.value.trim();
	if (provider === "openrouter") {
		return {
			url: "https://openrouter.ai/api/v1/chat/completions",
			apiKey: keyFor(provider) ?? "",
			model: model || "openai/gpt-6-luna",
			reportCost: true,
			headers: {
				"HTTP-Referer": location.origin + location.pathname,
				"X-Title": "bitextual-epub",
			},
		};
	}
	if (provider === "openai") {
		return {
			url: "https://api.openai.com/v1/chat/completions",
			apiKey: keyFor(provider) ?? "",
			model: model || "gpt-6-luna",
			headers: {},
		};
	}
	return {
		url: `${els.baseUrl.value.trim().replace(/\/$/, "")}/chat/completions`,
		apiKey: "none",
		model,
		headers: {},
	};
}

function modelId(): string {
	return `${els.provider.value}:${els.model.value.trim()}:${els.provider.value === "local" ? els.baseUrl.value.trim() : ""}`;
}

async function run(trial: boolean) {
	const filling = state.source === "machine" && intoBilingual();
	if ((!state.original && !filling) || state.busy) {
		return;
	}
	const usesModel =
		state.source === "machine" ||
		(state.source === "published" && els.fill.checked);
	if (usesModel && els.provider.value === "local" && !els.model.value.trim()) {
		showError("Enter the model name your local server runs.");
		return;
	}
	state.busy = true;
	update();
	hideError();
	els.resultBox.hidden = true;
	els.progressBox.hidden = false;
	els.barFill.style.width = "0";
	els.progressText.textContent = "Starting…";
	started = Date.now();
	const into = state.into;
	const working =
		filling && into ? await libraryGet(into.id).catch(() => undefined) : null;
	const reply =
		filling && into
			? working
				? await ask(
						{
							type: "fill",
							book: working.buffer as ArrayBuffer,
							layout: into.layout === "inline" ? "inline" : "footnotes",
							title: into.title,
							fill: {
								which: els.gapsWhich.value as GapKind,
								llm: llmConfig(),
								modelId: modelId(),
							},
						},
						[working.buffer as ArrayBuffer],
					)
				: ({
						type: "error",
						id: 0,
						message: "That book's file is missing from this browser's storage.",
					} as const)
			: state.source === "published" && state.translation && state.original
				? await ask({
						type: "align",
						original: state.original.bytes.slice(0),
						translation: state.translation.bytes.slice(0),
						repair: els.repair.checked,
						keepUnmatched: els.keepUnmatched.checked,
						...(keepBooks() ? {} : { noStorage: true }),
						...(els.fill.checked
							? {
									fill: {
										which: els.fillWhich.value as GapKind,
										llm: llmConfig(),
										modelId: modelId(),
									},
								}
							: {}),
					})
				: await ask({
						type: "translate",
						book: (state.original as { bytes: ArrayBuffer }).bytes.slice(0),
						chapters: [...state.selected].sort((a, b) => a - b),
						...(trial ? { limit: 30 } : {}),
						targetLanguage: els.target.value.trim() || "English",
						llm: llmConfig(),
						modelId: modelId(),
						...(keepBooks() ? {} : { noStorage: true }),
					});
	state.busy = false;
	els.progressBox.hidden = true;
	if (reply.type === "done") {
		await showResult(reply, trial);
	} else if (reply.type === "error") {
		showError(reply.message);
	}
	update();
}

function showProgress(message: Extract<FromWorker, { type: "progress" }>) {
	if (message.total > 0) {
		const fraction = message.done / message.total;
		els.barFill.style.width = `${Math.round(100 * fraction)}%`;
		const elapsed = (Date.now() - started) / 1000;
		const left =
			fraction > 0.02 ? (elapsed / fraction) * (1 - fraction) : undefined;
		els.progressText.textContent = `Translated ${message.done} of ${message.total} paragraphs${message.cost > 0 ? ` · $${message.cost.toFixed(3)} so far` : ""}${left == null ? "" : ` · ${minutes(left)} left`}`;
	} else {
		els.progressText.textContent = `${message.phase}…`;
	}
}

async function showResult(
	reply: Extract<FromWorker, { type: "done" }>,
	trial: boolean,
) {
	const master = reply.master ?? reply.file;
	state.result = {
		master,
		made: performance.now(),
		name: reply.name,
		title: state.into?.title ?? reply.info?.title ?? "",
	};
	els.summary.replaceChildren(
		...[
			...reply.summary,
			...(trial
				? [
						"This was a trial of the first 30 paragraphs; translating the rest reuses them at no cost.",
					]
				: []),
		].map((line) => {
			const item = document.createElement("li");
			item.textContent = line;
			return item;
		}),
	);
	// Kept in the library (unless that's off, or this was a trial): a new
	// book, or the book a translation was added to, updated in place.
	els.saved.replaceChildren();
	let savedId: string | undefined;
	const into = state.into;
	if (!trial && reply.info && into) {
		const undo = await replaceBook(into, master, reply.info, reply.reader);
		if (undo) {
			savedId = into.id;
			const button = undoButton(async () => {
				await undo();
				els.saved.textContent = `“${short(into.title)}” is as it was.`;
			});
			els.saved.append(
				`Saved into “${short(into.title)}” in My books ✓ `,
				button,
			);
			leaveInto();
		}
	} else if (!trial && reply.info) {
		savedId = await saveBook(
			reply.info,
			master,
			state.original
				? { kind: "plain", bytes: new Uint8Array(state.original.bytes) }
				: undefined,
		);
		if (savedId) {
			const id = savedId;
			els.saved.append(
				"Saved to My books ✓ ",
				undoButton(async () => {
					await libraryDelete(id);
					els.saved.textContent = "Removed from My books.";
					window.dispatchEvent(new Event("pageshow"));
				}),
			);
		} else if (!keepBooks()) {
			els.saved.textContent =
				"Not kept: keeping books in this browser is off. Download it to keep it.";
		}
	}
	if (savedId) {
		state.result.id = savedId;
	}
	state.reader = reply.reader
		? savedId
			? withBookId(reply.reader, savedId)
			: reply.reader
		: undefined;
	els.openReader.hidden = !state.reader;
	els.resultBox.hidden = false;
	els.resultBox.scrollIntoView({ behavior: "smooth", block: "start" });
}

function undoButton(onClick: () => Promise<void>): HTMLButtonElement {
	const button = document.createElement("button");
	button.type = "button";
	button.className = "link";
	button.textContent = "Undo";
	button.addEventListener("click", () => void onClick());
	return button;
}

/** The book just made, in the format chosen. */
async function makeResultFile(): Promise<Prepared | undefined> {
	const result = state.result;
	if (!result || state.busy) {
		return undefined;
	}
	const output = els.resultFormat.value as Output;
	const breaks = els.resultBreaks.value as ParagraphBreaks;
	const title = result.title || result.name.replace(/\.epub$/u, "");
	if (output === "footnotes" && breaks === "lines") {
		return {
			blob: new Blob([result.master.slice()], {
				type: "application/epub+zip",
			}),
			name: result.name,
			title,
		};
	}
	const book = result.master.slice().buffer;
	const reply = await ask(
		{
			type: "convert",
			book,
			layout: "footnotes",
			output,
			paragraphBreaks: breaks,
			title,
		},
		[book],
	);
	if (reply.type !== "done") {
		showError(
			reply.type === "error" ? reply.message : "Couldn't make the file.",
		);
		return undefined;
	}
	const file =
		output === "reader" && reply.reader && result.id
			? new TextEncoder().encode(withBookId(reply.reader, result.id))
			: reply.file;
	return {
		blob: new Blob([file as Uint8Array<ArrayBuffer>], { type: reply.mime }),
		name: reply.name,
		title,
	};
}

async function downloadResult() {
	if (!state.result || state.busy) {
		return;
	}
	els.download.disabled = true;
	els.download.textContent = "Preparing…";
	const prepared = await makeResultFile().finally(() => {
		els.download.disabled = false;
		els.download.textContent = "Download";
	});
	if (prepared) {
		saveFile(prepared.blob, prepared.name);
	}
}

// ------------------------------------------------------------------ adding a translation to a kept book

const published = els.sourceSeg.querySelector<HTMLButtonElement>(
	'[data-value="published"]',
) as HTMLButtonElement;
const dropText = {
	strong: els.dropOriginal.querySelector("strong")?.textContent ?? "",
	small: els.dropOriginal.querySelector("small")?.textContent ?? "",
};

/** A translation is being added to a book that already has one. */
function intoBilingual(): boolean {
	return Boolean(state.into && state.into.layout !== "plain");
}

/**
 * The form set up to add a translation to a book in My books: its original
 * as the book in step 1, the result saved into it.
 */
async function enterInto(book: LibraryBook, scroll = true) {
	if (state.busy) {
		return;
	}
	const original =
		book.original === "plain" ? await libraryGetOriginal(book) : undefined;
	if (!original && book.layout === "plain") {
		showError("This book's EPUB is missing from this browser's storage.");
		return;
	}
	hideError();
	els.resultBox.hidden = true;
	state.into = book;
	state.original = original
		? { name: book.title, bytes: original.slice().buffer }
		: undefined;
	state.chapters = [];
	els.chaptersBox.hidden = true;
	els.intoTitle.textContent = book.title;
	els.into.hidden = false;
	els.dropOriginal.hidden = true;
	// pairing needs the book without its translation
	published.disabled = !original;
	published.title = original
		? ""
		: "Pairing needs the book without a translation, and this one came with one.";
	selectSource(original ? state.source : "machine");
	if (scroll) {
		els.form.scrollIntoView({ behavior: "smooth", block: "start" });
	}
}

function leaveInto() {
	state.into = undefined;
	state.original = undefined;
	state.chapters = [];
	els.into.hidden = true;
	els.dropOriginal.hidden = false;
	els.dropOriginal.classList.remove("chosen");
	const strong = els.dropOriginal.querySelector("strong");
	const small = els.dropOriginal.querySelector("small");
	if (strong) {
		strong.textContent = dropText.strong;
	}
	if (small) {
		small.textContent = dropText.small;
	}
	els.original.value = "";
	published.disabled = false;
	published.title = "";
	els.chaptersBox.hidden = true;
	update();
}

function short(title: string): string {
	return title.length > 40 ? `${title.slice(0, 38)}…` : title;
}

onAddTranslation((book) => void enterInto(book));
els.intoCancel.addEventListener("click", leaveInto);
els.download.addEventListener("click", () => void downloadResult());
wireShare(
	els.share,
	() =>
		`${state.result?.made} ${els.resultFormat.value} ${els.resultBreaks.value}`,
	makeResultFile,
);

function showError(message: string) {
	els.error.textContent = message;
	els.error.hidden = false;
}

function hideError() {
	els.error.hidden = true;
}

els.form.addEventListener("submit", (event) => {
	event.preventDefault();
	void run(false);
});
els.trial.addEventListener("click", () => void run(true));
els.cancel.addEventListener("click", cancel);
els.openReader.addEventListener("click", () => {
	if (state.reader) {
		readInOverlay(state.reader, () =>
			window.dispatchEvent(new Event("pageshow")),
		);
	}
});
els.closeReader.addEventListener("click", () => {
	els.overlay.hidden = true;
	els.readerFrame.removeAttribute("src");
	document.body.style.overflow = "";
	window.dispatchEvent(new Event("bitextual:overlay-closed"));
});
window.addEventListener("keydown", (event) => {
	if (event.key === "Escape" && !els.overlay.hidden) {
		els.closeReader.click();
	}
});
window.addEventListener("beforeunload", (event) => {
	if (state.busy) {
		event.preventDefault();
	}
});

// Browsers restore ticked boxes and chosen options on reload or Back
// without a change event: show the panels they call for.
window.addEventListener("pageshow", () => {
	showModelPanel();
	update();
});
showModelPanel();
update();
renderKey();
void finishConnect();
initLibrary();
initShare(saveFile);
registerServiceWorker();

// Installable, and works offline once visited. A new version waits until
// the user reloads, so a page never mixes two versions' files.
function registerServiceWorker() {
	if (!("serviceWorker" in navigator) || location.protocol === "file:") {
		return;
	}
	// Reload only when the user asked for the new version, not when the
	// first service worker takes over on a first visit.
	let updating = false;
	navigator.serviceWorker.addEventListener("controllerchange", () => {
		if (updating) {
			updating = false;
			location.reload();
		}
	});
	navigator.serviceWorker
		.register("sw.js")
		.then((registration) => {
			const offer = () => {
				const waiting = registration.waiting;
				if (waiting && navigator.serviceWorker.controller) {
					els.update.hidden = false;
					els.updateReload.onclick = () => {
						if (
							state.busy &&
							!window.confirm("A book is being made. Reload anyway?")
						) {
							return;
						}
						updating = true;
						waiting.postMessage("skip-waiting");
					};
				}
			};
			offer();
			registration.addEventListener("updatefound", () => {
				registration.installing?.addEventListener("statechange", offer);
			});
		})
		.catch(() => {
			// not available (private browsing, or not served over https)
		});
}
