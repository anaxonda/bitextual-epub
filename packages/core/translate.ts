// Machine translation of a whole book, passage by passage, for books with no
// published translation. The result has the same shape as an alignment
// (one [source], [translation] pair per passage), so every output format
// works with it unchanged.
//
// Consistency across the book comes from a running context: each request
// carries a short summary of the story so far, the names and terms already
// settled, and the last passages with their translations. The model returns
// an updated summary and any new terms along with the translations.

import type { AlignedParagraphPair } from "./align.ts";

export {
	createDeeplGlossary,
	createDeeplTranslator,
	createGoogleTranslator,
	createLlmTranslator,
	deeplTargetLanguage,
	estimateTranslation,
	deleteDeeplGlossary,
	languageCode,
	parseGlossary,
	translatePassages,
};
export type {
	BatchRequest,
	DeeplConfig,
	BatchResult,
	GlossaryTerm,
	LlmConfig,
	TranslateOptions,
	TranslationEstimate,
	Translator,
};

type GlossaryTerm = { source: string; target: string };

type BatchRequest = {
	targetLanguage: string;
	storySoFar: string;
	terms: GlossaryTerm[];
	previous: Array<{ source: string; translation: string }>;
	items: Array<{ id: string; text: string }>;
};

type BatchResult = {
	translations: Array<{ id: string; text: string }>;
	storySoFar: string;
	newTerms: GlossaryTerm[];
	cost?: number;
	/** Characters billed, for services that charge by character (DeepL). */
	billedCharacters?: number;
};

type Translator = (request: BatchRequest) => Promise<BatchResult>;

type TranslateOptions = {
	targetLanguage: string;
	translator: Translator;
	/** Terms the translation must use, from a glossary file. */
	glossary?: GlossaryTerm[];
	/** Translate only the first N passages (for trying out a model or prompt). */
	limit?: number;
	/** Previous results, keyed by batch; new results are added to it. */
	cache?: Map<string, BatchResult>;
	/** Called with each new result, to persist the cache. */
	onResult?: (key: string, result: BatchResult) => Promise<void>;
	onProgress?: (done: number, total: number, cost: number) => void;
	maxItems?: number;
	maxChars?: number;
	/** Identifies the model, so a cache from another model is not reused. */
	modelId?: string;
	/** Passages matching this are left out (licence text, boilerplate). */
	skipPattern?: RegExp;
	/** Called with a note about a passage that may be incomplete. */
	onWarning?: (message: string) => void;
	/** Only these passages are translated (chosen chapters); the rest stay empty. */
	only?: Set<number>;
	/**
	 * Passages that always start a new batch (chapter starts), so batches,
	 * and so cached results, are the same whichever chapters are chosen.
	 */
	batchBreaks?: Set<number>;
};

const MAX_ITEMS = 30;
const MAX_CHARS = 5000;
const PREVIOUS_PASSAGES = 2;
const MAX_TERMS = 80;
const ATTEMPTS = 3;
// A passage longer than this (a chapter written as one element) is
// translated in pieces, split at line breaks or sentence ends.
const MAX_PASSAGE_CHARS = 4000;
// A translation much shorter than its source, relative to how long
// translations run in this book, may have dropped a sentence.
const SHORT_RATIO = 0.45;
const SHORT_MIN_CHARS = 60;

/**
 * Translates each passage of the book in order. Returns one pair per passage;
 * passages that need no translation (numbers, ornaments) or lie beyond
 * `limit` get an empty translation, which the EPUB writer leaves alone.
 */
async function translatePassages(
	passages: string[],
	givenOptions: TranslateOptions,
): Promise<AlignedParagraphPair[]> {
	const options = limitToOnly(passages, givenOptions);
	const pieces = passages.map((passage) =>
		splitLongPassage(passage, MAX_PASSAGE_CHARS),
	);
	if (pieces.every((parts) => parts.length === 1)) {
		return translateWholePassages(passages, options);
	}
	// Translate the pieces as passages of their own, then join them back.
	const owner = pieces.flatMap((parts, index) => parts.map(() => index));
	const firstPiece = new Map<number, number>();
	for (const [flatIndex, index] of owner.entries()) {
		if (!firstPiece.has(index)) {
			firstPiece.set(index, flatIndex);
		}
	}
	const only = options.only;
	const breaks = options.batchBreaks;
	const translated = await translateWholePassages(pieces.flat(), {
		...options,
		...(only
			? {
					only: new Set(
						owner.flatMap((index, flatIndex) =>
							only.has(index) ? [flatIndex] : [],
						),
					),
				}
			: {}),
		...(breaks
			? {
					batchBreaks: new Set(
						[...breaks].flatMap((index) => {
							const flatIndex = firstPiece.get(index);
							return flatIndex == null ? [] : [flatIndex];
						}),
					),
				}
			: {}),
	});
	return passages.map((passage, index) => {
		const parts = translated
			.filter((_pair, flatIndex) => owner[flatIndex] === index)
			.map(([, target]) => target[0] ?? "");
		const joined = parts.every((part) => part) ? parts.join("\n") : "";
		return [[passage], joined ? [joined] : []];
	});
}

/**
 * `limit` means the first N passages that would be translated (of the chosen
 * chapters, leaving out skipped ones), so a trial run always translates
 * something. It is turned into an `only` set here.
 */
function limitToOnly(
	passages: string[],
	options: TranslateOptions,
): TranslateOptions {
	if (options.limit === undefined) {
		return options;
	}
	const { limit, ...rest } = options;
	const chosen = passages
		.map((text, index) => ({ index, text: text.trim() }))
		.filter(
			({ index, text }) =>
				(!options.only || options.only.has(index)) &&
				needsTranslation(text) &&
				!options.skipPattern?.test(text),
		)
		.slice(0, limit)
		.map(({ index }) => index);
	return { ...rest, only: new Set(chosen) };
}

/** Splits at line breaks, then sentence ends, into pieces of at most `max`. */
function splitLongPassage(passage: string, max: number): string[] {
	if (passage.length <= max) {
		return [passage];
	}
	const lines = passage
		.split("\n")
		.flatMap((line) =>
			line.length <= max
				? [line]
				: (line.match(/[^.!?…]+[.!?…]*\s*/gu) ?? [line]),
		);
	const pieces: string[] = [];
	let current = "";
	for (const line of lines) {
		if (current && current.length + line.length + 1 > max) {
			pieces.push(current);
			current = "";
		}
		current = current ? `${current}\n${line}` : line;
	}
	if (current) {
		pieces.push(current);
	}
	return pieces.map((piece) => piece.trim()).filter((piece) => piece);
}

async function translateWholePassages(
	passages: string[],
	options: TranslateOptions,
): Promise<AlignedParagraphPair[]> {
	const pinned = options.glossary ?? [];
	const learned = new Map<string, string>();
	const translations: string[] = passages.map(() => "");
	let storySoFar = "";
	let cost = 0;

	const batches = planBatches(passages, options);
	const toTranslate = batches.flat();
	// translation length / source length, for every passage so far
	const ratios: number[] = [];

	let done = 0;
	for (const batch of batches) {
		const previous = previousPassages(batch[0]?.index ?? 0);
		// Only the terms these passages use: the full list grows with the
		// book (every character, place and recurring phrase), but a request
		// needs just the ones it will meet.
		const batchText = foldCase(batch.map(({ text }) => text).join("\n"));
		const terms = [
			...pinned,
			...[...learned.entries()]
				.filter(([source]) => !pinned.some((term) => term.source === source))
				.map(([source, target]) => ({ source, target })),
		]
			.filter((term) => mentions(batchText, term.source))
			.slice(0, MAX_TERMS);
		const context = { storySoFar, terms, previous };
		const result = await translateBatch(
			batch.map(({ index, text }) => ({ id: String(index), text })),
			context,
		);
		for (const { id, text } of result.translations) {
			translations[Number(id)] = text;
		}
		await redoShortTranslations(batch, context);
		storySoFar = result.storySoFar || storySoFar;
		for (const term of result.newTerms) {
			// A "term" that is not in these passages was made up; it would
			// steer later passages wrong.
			if (
				term.source &&
				term.target &&
				!learned.has(term.source) &&
				mentions(batchText, term.source)
			) {
				learned.set(term.source, term.target);
			}
		}
		done += batch.length;
		options.onProgress?.(done, toTranslate.length, cost);
	}

	return passages.map((passage, index) => [
		[passage],
		translations[index] ? [translations[index]] : [],
	]);

	// Passages whose translation is much shorter than usual for this book are
	// translated again on their own; the longer version is kept.
	async function redoShortTranslations(
		batch: Array<{ index: number; text: string }>,
		context: Omit<BatchRequest, "items" | "targetLanguage">,
	) {
		const measured = batch.filter(({ text }) => text.length >= SHORT_MIN_CHARS);
		const batchRatios = measured.map(
			({ index, text }) => (translations[index]?.length ?? 0) / text.length,
		);
		const typical = median(ratios.length >= 10 ? ratios : batchRatios);
		for (const [position, { index, text }] of measured.entries()) {
			const ratio = batchRatios[position] ?? 0;
			if (typical > 0 && ratio < typical * SHORT_RATIO) {
				const again = await translateBatch(
					[{ id: String(index), text }],
					context,
					"retry-short",
				);
				const retry = again.translations[0]?.text ?? "";
				if (retry.length > (translations[index]?.length ?? 0)) {
					translations[index] = retry;
				}
				if (retry.length / text.length < typical * SHORT_RATIO) {
					options.onWarning?.(
						`passage ${index} may be incomplete: its translation is much shorter than usual ("${text.slice(0, 60)}…")`,
					);
				}
			}
			ratios.push((translations[index]?.length ?? 0) / text.length);
		}
	}

	function previousPassages(firstIndex: number) {
		const found: Array<{ source: string; translation: string }> = [];
		for (
			let index = firstIndex - 1;
			index >= 0 && found.length < PREVIOUS_PASSAGES;
			index--
		) {
			const translation = translations[index];
			const source = passages[index];
			if (translation && source) {
				found.unshift({ source: source.trim(), translation });
			}
		}
		return found;
	}

	// Translates a batch, checking that every passage came back. A batch with
	// gaps is split in half and each half tried again, down to single
	// passages; a passage that still fails stops the run (the cache keeps
	// everything done so far, so the next run resumes there).
	async function translateBatch(
		items: Array<{ id: string; text: string }>,
		context: Omit<BatchRequest, "items" | "targetLanguage">,
		purpose = "",
	): Promise<BatchResult> {
		const key = await cacheKey(
			`${options.modelId ?? ""}${purpose ? `|${purpose}` : ""}`,
			options.targetLanguage,
			items,
		);
		const cached = options.cache?.get(key);
		if (cached && complete(cached, items)) {
			return cached;
		}
		let lastError: unknown;
		for (
			let attempt = 0;
			attempt < (items.length > 1 ? 1 : ATTEMPTS);
			attempt++
		) {
			try {
				const result = await options.translator({
					targetLanguage: options.targetLanguage,
					...context,
					items,
				});
				cost += result.cost ?? 0;
				if (complete(result, items)) {
					const clean = {
						...result,
						translations: items.map(({ id }) => ({
							id,
							text: (
								result.translations.find((item) => item.id === id)?.text ?? ""
							).trim(),
						})),
					};
					options.cache?.set(key, clean);
					await options.onResult?.(key, clean);
					return clean;
				}
				lastError = new Error("the model left out some passages");
			} catch (error) {
				lastError = error;
				if (error instanceof FatalLlmError) {
					throw error;
				}
			}
		}
		if (items.length === 1) {
			throw new Error(
				`could not translate passage ${items[0]?.id}: ${String(lastError)}`,
			);
		}
		const half = Math.ceil(items.length / 2);
		const first = await translateBatch(items.slice(0, half), context);
		const second = await translateBatch(items.slice(half), {
			...context,
			storySoFar: first.storySoFar || context.storySoFar,
		});
		return {
			translations: [...first.translations, ...second.translations],
			storySoFar: second.storySoFar || first.storySoFar,
			newTerms: [...first.newTerms, ...second.newTerms],
		};
	}
}

// The term starts a word in the text. The end is left open, so inflected
// forms ("Bovary's", a name with a case ending) still count; an occasional
// extra term ("Léon" for "Léonie") costs only a few words.
function mentions(foldedText: string, term: string): boolean {
	const needle = foldCase(term).trim();
	if (!needle) {
		return false;
	}
	let at = foldedText.indexOf(needle);
	while (at >= 0) {
		if (at === 0 || !/[\p{L}\p{N}]/u.test(foldedText[at - 1] ?? "")) {
			return true;
		}
		at = foldedText.indexOf(needle, at + 1);
	}
	return false;
}

function median(values: number[]): number {
	if (values.length === 0) {
		return 0;
	}
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2
		? (sorted[middle] ?? 0)
		: ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function foldCase(text: string): string {
	return text.normalize("NFC").toLocaleLowerCase();
}

function complete(
	result: BatchResult,
	items: Array<{ id: string; text: string }>,
): boolean {
	return items.every(({ id }) =>
		result.translations.some(
			(item) => item.id === id && item.text.trim().length > 0,
		),
	);
}

// Passages with no letters (chapter numbers, "* * *") are left as they are.
function needsTranslation(text: string): boolean {
	if (!/\p{L}/u.test(text)) {
		return false;
	}
	// a chapter number on its own, written as a well-formed Roman numeral
	const roman = text
		.replace(/^(chapter|chapitre|cap[ií]tulo|kapitel)\s+/i, "")
		.replace(/[\s.]/g, "");
	return !(
		roman.length > 0 &&
		roman.length <= 9 &&
		/^M{0,4}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(roman)
	);
}

type BatchPlanOptions = Pick<
	TranslateOptions,
	"limit" | "only" | "batchBreaks" | "skipPattern" | "maxItems" | "maxChars"
>;

/** The passages to translate, grouped into requests. */
function planBatches(
	passages: string[],
	options: BatchPlanOptions,
): Array<Array<{ index: number; text: string }>> {
	const maxItems = options.maxItems ?? MAX_ITEMS;
	const maxChars = options.maxChars ?? MAX_CHARS;
	const toTranslate = passages
		.map((text, index) => ({ index, text: text.trim() }))
		.filter(
			({ index, text }) =>
				(!options.only || options.only.has(index)) &&
				needsTranslation(text) &&
				!options.skipPattern?.test(text),
		)
		.slice(0, options.limit ?? passages.length);
	const breaks = [...(options.batchBreaks ?? [])].sort((a, b) => a - b);
	const batches: Array<typeof toTranslate> = [];
	let current: typeof toTranslate = [];
	let chars = 0;
	for (const passage of toTranslate) {
		const previousIndex = current.at(-1)?.index ?? -1;
		const crossesBreak = breaks.some(
			(start) => start > previousIndex && start <= passage.index,
		);
		if (
			current.length > 0 &&
			(crossesBreak ||
				current.length >= maxItems ||
				chars + passage.text.length > maxChars)
		) {
			batches.push(current);
			current = [];
			chars = 0;
		}
		current.push(passage);
		chars += passage.text.length;
	}
	if (current.length > 0) {
		batches.push(current);
	}
	return batches;
}

type TranslationEstimate = {
	paragraphs: number;
	characters: number;
	requests: number;
	inputTokens: number;
	outputTokens: number;
	/** At the given prices; undefined without them. */
	cost?: number;
	seconds: number;
};

// Calibrated on Voltaire's Candide with openai/gpt-6-luna (December 2026):
// 412 paragraphs, 9 minutes, $0.057.
const CHARS_PER_TOKEN = 3.6;
const PROMPT_TOKENS = Math.round(1900 / CHARS_PER_TOKEN);
const CONTEXT_TOKENS = 450;
const ANSWER_TOKENS = 600;
const SECONDS_PER_REQUEST = 3;
const SECONDS_PER_OUTPUT_TOKEN = 0.005;

/**
 * What translating these passages will take: requests, tokens, time, and
 * cost at the given prices (US dollars per token).
 */
function estimateTranslation(
	passages: string[],
	options: BatchPlanOptions = {},
	prices?: { input: number; output: number },
): TranslationEstimate {
	const batches = planBatches(splitPassages(passages, options), options);
	const characters = batches.flat().reduce((sum, p) => sum + p.text.length, 0);
	const paragraphs = new Set(batches.flat().map((p) => p.index)).size;
	const requests = batches.length;
	const textTokens = characters / CHARS_PER_TOKEN;
	const inputTokens = Math.round(
		requests * (PROMPT_TOKENS + CONTEXT_TOKENS) + textTokens + paragraphs * 8,
	);
	const outputTokens = Math.round(
		requests * ANSWER_TOKENS + textTokens * 1.1 + paragraphs * 10,
	);
	return {
		paragraphs,
		characters,
		requests,
		inputTokens,
		outputTokens,
		...(prices
			? { cost: inputTokens * prices.input + outputTokens * prices.output }
			: {}),
		seconds: Math.round(
			requests * SECONDS_PER_REQUEST + outputTokens * SECONDS_PER_OUTPUT_TOKEN,
		),
	};
}

/** Long passages count as their pieces, as translatePassages sends them. */
function splitPassages(
	passages: string[],
	options: BatchPlanOptions,
): string[] {
	return passages.some((passage) => passage.length > MAX_PASSAGE_CHARS) &&
		!options.only &&
		!options.batchBreaks
		? passages.flatMap((passage) =>
				splitLongPassage(passage, MAX_PASSAGE_CHARS),
			)
		: passages;
}

/** sha256 of the request, so a cache from another model or text is not reused. */
async function cacheKey(
	model: string,
	targetLanguage: string,
	items: Array<{ id: string; text: string }>,
): Promise<string> {
	const data = new TextEncoder().encode(
		JSON.stringify([model, targetLanguage, items]),
	);
	const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

/** Reads `source = target` lines; `#` starts a comment. */
function parseGlossary(text: string): GlossaryTerm[] {
	return text
		.split("\n")
		.map((line) => line.replace(/#.*/, "").trim())
		.filter((line) => line.includes("="))
		.map((line) => {
			const at = line.indexOf("=");
			return {
				source: line.slice(0, at).trim(),
				target: line.slice(at + 1).trim(),
			};
		})
		.filter((term) => term.source && term.target);
}

const LANGUAGE_CODES: Record<string, string> = {
	english: "en",
	spanish: "es",
	french: "fr",
	german: "de",
	italian: "it",
	portuguese: "pt",
	dutch: "nl",
	russian: "ru",
	polish: "pl",
	swedish: "sv",
	danish: "da",
	norwegian: "no",
	finnish: "fi",
	greek: "el",
	turkish: "tr",
	japanese: "ja",
	chinese: "zh",
	korean: "ko",
	arabic: "ar",
	hebrew: "he",
	catalan: "ca",
	czech: "cs",
	hungarian: "hu",
	romanian: "ro",
	ukrainian: "uk",
};

/** The language tag for a language name ("English" → "en"); tags pass through. */
function languageCode(language: string): string {
	const name = language.trim().toLowerCase();
	return (
		LANGUAGE_CODES[name] ??
		(/^[a-z]{2,3}(-[a-z0-9]+)*$/i.test(name) ? name : "und")
	);
}

// ---------------------------------------------------------------- LLM client

type LlmConfig = {
	/** Full URL of an OpenAI-compatible chat completions endpoint. */
	url: string;
	apiKey: string;
	model: string;
	/** OpenRouter: ask for the cost of each request. */
	reportCost?: boolean;
	timeoutMs?: number;
	minIntervalMs?: number;
	/** Extra request headers; set in a browser, which sends its own User-Agent. */
	headers?: Record<string, string>;
	/** Stops the requests (and so the run). */
	signal?: AbortSignal;
	fetchImpl?: typeof fetch;
};

class FatalLlmError extends Error {}
export { FatalLlmError };

const SYSTEM_PROMPT = `You translate a book, passage by passage, for a reader who reads the original and opens your translation when they need help.

Translate each item faithfully and completely into the target language: every sentence, in order, nothing summarised, nothing added, no notes. Keep the author's tone, register and rhythm; keep dialogue punctuation natural for the target language. Keep names as they are unless the terms list gives a translation.

You also get:
- story_so_far: a summary of the book up to here, for context.
- terms: names and expressions from these passages that were already translated earlier in the book; use the same translations.
- previous: the passages just before these, with their translations, for continuity.

Return:
- translations: one entry per item, with the same id.
- story_so_far: the summary updated with these passages, at most 120 words, in the target language: who is who, where we are, what is happening, how characters address each other.
- new_terms: names, places, recurring expressions and forms of address you translated in a way the rest of the book should follow (at most 10, none already in terms; empty if none). Give each source exactly as it appears in the text, in its usual form (a name without case endings), so later passages can be matched to it.`;

const RESPONSE_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["translations", "story_so_far", "new_terms"],
	properties: {
		translations: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["id", "text"],
				properties: { id: { type: "string" }, text: { type: "string" } },
			},
		},
		story_so_far: { type: "string" },
		new_terms: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["source", "target"],
				properties: {
					source: { type: "string" },
					target: { type: "string" },
				},
			},
		},
	},
};

function createLlmTranslator(config: LlmConfig): Translator {
	let nextAt = 0;
	return async (request) => {
		const body = {
			model: config.model,
			messages: [
				{ role: "system", content: SYSTEM_PROMPT },
				{
					role: "user",
					content: JSON.stringify({
						target_language: request.targetLanguage,
						story_so_far: request.storySoFar,
						terms: request.terms,
						previous: request.previous,
						items: request.items,
					}),
				},
			],
			response_format: {
				type: "json_schema",
				json_schema: {
					name: "translations",
					strict: true,
					schema: RESPONSE_SCHEMA,
				},
			},
			...(config.reportCost ? { usage: { include: true } } : {}),
		};
		for (let attempt = 0; ; attempt++) {
			const wait = nextAt - Date.now();
			if (wait > 0) {
				await sleep(wait);
			}
			nextAt = Date.now() + (config.minIntervalMs ?? 200);
			let response: Response;
			try {
				response = await (config.fetchImpl ?? fetch)(config.url, {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						Authorization: `Bearer ${config.apiKey}`,
						...(config.headers ?? { "User-Agent": "bitextual-epub" }),
					},
					body: JSON.stringify(body),
					signal: withTimeout(config.timeoutMs ?? 300_000, config.signal),
				});
			} catch (error) {
				if (attempt < 4 && !config.signal?.aborted) {
					await sleep(2000 * 2 ** attempt);
					continue;
				}
				throw error;
			}
			const text = await response.text();
			if (response.status === 401 || response.status === 403) {
				throw new FatalLlmError(
					`the API key was refused (HTTP ${response.status})`,
				);
			}
			if (
				response.status === 402 ||
				(/insufficient|credit/i.test(text) && response.status === 429)
			) {
				throw new FatalLlmError(
					"the account is out of credit or over its spending limit",
				);
			}
			if (response.status === 429 || response.status >= 500) {
				if (attempt < 5) {
					const retryAfter = Number(response.headers.get("retry-after"));
					await sleep(
						Number.isFinite(retryAfter) && retryAfter > 0
							? retryAfter * 1000
							: 2000 * 2 ** attempt,
					);
					continue;
				}
			}
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
			}
			const data = JSON.parse(text) as {
				choices?: Array<{ message?: { content?: string } }>;
				usage?: { cost?: number };
			};
			const content = data.choices?.[0]?.message?.content ?? "";
			const parsed = JSON.parse(stripFence(content)) as {
				translations?: Array<{ id: unknown; text: unknown }>;
				story_so_far?: unknown;
				new_terms?: Array<{ source: unknown; target: unknown }>;
			};
			const result: BatchResult = {
				translations: (parsed.translations ?? []).map((item) => ({
					id: String(item.id),
					text: String(item.text ?? ""),
				})),
				storySoFar: String(parsed.story_so_far ?? ""),
				newTerms: (parsed.new_terms ?? []).map((term) => ({
					source: String(term.source ?? ""),
					target: String(term.target ?? ""),
				})),
			};
			if (typeof data.usage?.cost === "number") {
				result.cost = data.usage.cost;
			}
			return result;
		}
	};
}

function stripFence(text: string): string {
	return text
		.trim()
		.replace(/^```(?:json)?\s*/, "")
		.replace(/\s*```$/, "");
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A request's signal: aborted after ms, or when the caller's signal is. */
function withTimeout(ms: number, signal?: AbortSignal): AbortSignal {
	const timeout = AbortSignal.timeout(ms);
	if (signal == null) {
		return timeout;
	}
	if (typeof AbortSignal.any === "function") {
		return AbortSignal.any([signal, timeout]);
	}
	const controller = new AbortController();
	const abort = (from: AbortSignal) => () => controller.abort(from.reason);
	signal.addEventListener("abort", abort(signal), { once: true });
	timeout.addEventListener("abort", abort(timeout), { once: true });
	return controller.signal;
}

// ------------------------------------------------- Google Translate (free)
//
// Google's free web endpoint, as used by translate.google.com's widgets: no
// key, no cost, and it allows requests from web pages. It is unofficial and
// rate-limited, so it suits articles and short books; a whole novel may run
// into its limits (it then stops, and the cache resumes later). Like DeepL it
// gets no story summary. Paragraphs travel together, separated by blank
// lines, and are sent one by one if the reply doesn't split back cleanly.

type GoogleConfig = {
	/** An ISO code ("en") or a language name ("English"). */
	targetLang: string;
	sourceLang?: string;
	fetchImpl?: typeof fetch;
	retryDelayMs?: number;
	/** Pause between requests, to stay under the rate limit. */
	pauseMs?: number;
	/** Stops the requests (and so the run). */
	signal?: AbortSignal;
};

const GOOGLE_URL = "https://translate.googleapis.com/translate_a/single";
const GOOGLE_MAX_CHARS = 4500;

function googleLanguage(language: string): string {
	const code = languageCode(language);
	if (code === "und") {
		throw new Error(
			`Google Translate does not know the language "${language}"`,
		);
	}
	return code;
}

function createGoogleTranslator(config: GoogleConfig): Translator {
	const fetchImpl = config.fetchImpl ?? fetch;
	const target = googleLanguage(config.targetLang);
	const source = config.sourceLang ? googleLanguage(config.sourceLang) : "auto";
	let lastRequest = 0;
	const call = async (text: string): Promise<string> => {
		for (let attempt = 0; ; attempt++) {
			const wait = lastRequest + (config.pauseMs ?? 1000) - Date.now();
			if (wait > 0) {
				await sleep(wait);
			}
			lastRequest = Date.now();
			let response: Response;
			try {
				response = await fetchImpl(
					`${GOOGLE_URL}?client=gtx&sl=${source}&tl=${target}&dt=t`,
					{
						method: "POST",
						headers: {
							"Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
						},
						body: new URLSearchParams({ q: text }).toString(),
						signal: withTimeout(60_000, config.signal),
					},
				);
			} catch (error) {
				// Google's "too many requests" (429) carries no CORS header, so in a
				// browser it looks just like a dropped connection: wait for either
				if (config.signal?.aborted) {
					throw error;
				}
				if (attempt < 4) {
					await sleep((config.retryDelayMs ?? 5000) * 2 ** attempt);
					continue;
				}
				throw new FatalLlmError(
					"Google Translate isn't answering. Most often it has had too many requests from your connection for now; otherwise the connection dropped. Finished paragraphs are kept: try again later, or use a language model.",
				);
			}
			if ((response.status === 429 || response.status >= 500) && attempt < 4) {
				await sleep((config.retryDelayMs ?? 5000) * 2 ** attempt);
				continue;
			}
			if (response.status === 429) {
				throw new FatalLlmError(
					"Google Translate's free limit was reached; try again later (finished paragraphs are kept), or use a model",
				);
			}
			if (!response.ok) {
				throw new Error(`Google Translate HTTP ${response.status}`);
			}
			const data = (await response.json()) as [Array<[string]> | null];
			return (data[0] ?? []).map((segment) => segment[0] ?? "").join("");
		}
	};
	// a paragraph longer than one request goes in pieces, split at sentences
	const pieces = (text: string): string[] => {
		if (text.length <= GOOGLE_MAX_CHARS) {
			return [text];
		}
		const out: string[] = [];
		let current = "";
		for (const sentence of text.match(
			/[^.!?…]+[.!?…]+["»”’)\]]*\s*|.+$/gsu,
		) ?? [text]) {
			if (current && current.length + sentence.length > GOOGLE_MAX_CHARS) {
				out.push(current);
				current = "";
			}
			current += sentence;
			while (current.length > GOOGLE_MAX_CHARS) {
				out.push(current.slice(0, GOOGLE_MAX_CHARS));
				current = current.slice(GOOGLE_MAX_CHARS);
			}
		}
		if (current) {
			out.push(current);
		}
		return out;
	};
	const single = async (text: string): Promise<string> => {
		const parts: string[] = [];
		for (const piece of pieces(text)) {
			parts.push((await call(piece)).trim());
		}
		return parts.join(" ");
	};
	return async (request) => {
		const results = new Map<string, string>();
		// group paragraphs into requests of up to GOOGLE_MAX_CHARS
		const groups: Array<Array<{ id: string; text: string }>> = [];
		let group: Array<{ id: string; text: string }> = [];
		let size = 0;
		for (const item of request.items) {
			const text = item.text.replaceAll(/\n{2,}/g, "\n");
			if (group.length && size + text.length + 2 > GOOGLE_MAX_CHARS) {
				groups.push(group);
				group = [];
				size = 0;
			}
			group.push({ id: item.id, text });
			size += text.length + 2;
		}
		if (group.length) {
			groups.push(group);
		}
		for (const items of groups) {
			if (items.length > 1) {
				const joined = await call(items.map((item) => item.text).join("\n\n"));
				const parts = joined.split(/\n\s*\n/u).map((part) => part.trim());
				if (parts.length === items.length) {
					items.forEach((item, index) => {
						results.set(item.id, parts[index] ?? "");
					});
					continue;
				}
			}
			for (const item of items) {
				results.set(item.id, await single(item.text));
			}
		}
		return {
			translations: request.items.map((item) => ({
				id: item.id,
				text: results.get(item.id) ?? "",
			})),
			storySoFar: "",
			newTerms: [],
		};
	};
}

// ------------------------------------------------------------- DeepL client
//
// DeepL translates sentence by sentence: it gets no story summary and learns
// no terms. Each request carries the passages before it as `context` (which
// DeepL does not bill), and a glossary file becomes a DeepL glossary.

type DeeplConfig = {
	apiKey: string;
	/** A DeepL target code, e.g. "EN-US" (see deeplTargetLanguage). */
	targetLang: string;
	/** Needed with a glossary; otherwise DeepL detects it. */
	sourceLang?: string;
	glossaryId?: string;
	/** quality_optimized, prefer_quality_optimized or latency_optimized. */
	modelType?: string;
	fetchImpl?: typeof fetch;
	retryDelayMs?: number;
	/** Stops the requests (and so the run). */
	signal?: AbortSignal;
};

const DEEPL_TARGETS: Record<string, string> = {
	english: "EN-US",
	"british english": "EN-GB",
	"american english": "EN-US",
	portuguese: "PT-PT",
	"brazilian portuguese": "PT-BR",
	chinese: "ZH-HANS",
	norwegian: "NB",
};

/** "English" → "EN-US"; a DeepL code ("EN-GB") passes through. */
function deeplTargetLanguage(language: string): string {
	const name = language.trim().toLowerCase();
	if (DEEPL_TARGETS[name]) {
		return DEEPL_TARGETS[name];
	}
	if (/^[a-z]{2}(-[a-z]+)?$/i.test(language.trim())) {
		return language.trim().toUpperCase();
	}
	const code = languageCode(language);
	if (code === "und") {
		throw new Error(`DeepL does not know the language "${language}"`);
	}
	return code.toUpperCase();
}

function deeplHost(apiKey: string): string {
	return apiKey.endsWith(":fx")
		? "https://api-free.deepl.com"
		: "https://api.deepl.com";
}

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

function unescapeHtml(text: string): string {
	return text
		.replaceAll(/<br\s*\/?>/gi, "\n")
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&amp;", "&");
}

function createDeeplTranslator(config: DeeplConfig): Translator {
	const fetchImpl = config.fetchImpl ?? fetch;
	const url = `${deeplHost(config.apiKey)}/v2/translate`;
	return async (request) => {
		const context = request.previous
			.map((item) => item.source)
			.join("\n")
			.slice(-2000);
		const body = {
			// Line breaks (a poem's lines) travel as <br/>, which DeepL keeps
			// with HTML handling; plain newlines would split sentences.
			text: request.items.map((item) =>
				escapeHtml(item.text).replaceAll("\n", "<br/>"),
			),
			target_lang: config.targetLang,
			tag_handling: "html",
			preserve_formatting: true,
			show_billed_characters: true,
			...(context ? { context } : {}),
			...(config.sourceLang ? { source_lang: config.sourceLang } : {}),
			...(config.glossaryId ? { glossary_id: config.glossaryId } : {}),
			...(config.modelType ? { model_type: config.modelType } : {}),
		};
		for (let attempt = 0; ; attempt++) {
			const response = await fetchImpl(url, {
				method: "POST",
				headers: {
					Authorization: `DeepL-Auth-Key ${config.apiKey}`,
					"Content-Type": "application/json",
					"User-Agent": "bitextual-epub",
				},
				body: JSON.stringify(body),
				signal: withTimeout(120_000, config.signal),
			});
			const text = await response.text();
			if (response.status === 403) {
				throw new FatalLlmError("DeepL refused the API key (HTTP 403)");
			}
			if (response.status === 456) {
				throw new FatalLlmError(
					"the DeepL character quota is used up for this period",
				);
			}
			if (
				(response.status === 429 ||
					response.status === 529 ||
					response.status >= 500) &&
				attempt < 5
			) {
				const retryAfter = Number(response.headers.get("retry-after"));
				await sleep(
					Number.isFinite(retryAfter) && retryAfter > 0
						? retryAfter * 1000
						: (config.retryDelayMs ?? 2000) * 2 ** attempt,
				);
				continue;
			}
			if (!response.ok) {
				throw new Error(`DeepL HTTP ${response.status}: ${text.slice(0, 300)}`);
			}
			const data = JSON.parse(text) as {
				translations?: Array<{ text?: string; billed_characters?: number }>;
			};
			const translations = data.translations ?? [];
			return {
				translations: request.items.map((item, index) => ({
					id: item.id,
					text: unescapeHtml(translations[index]?.text ?? "").trim(),
				})),
				storySoFar: "",
				newTerms: [],
				billedCharacters: translations.reduce(
					(sum, item) => sum + (item.billed_characters ?? 0),
					0,
				),
			};
		}
	};
}

/** Creates a DeepL glossary from terms; returns its id. */
async function createDeeplGlossary(
	apiKey: string,
	sourceLang: string,
	targetLang: string,
	terms: GlossaryTerm[],
	fetchImpl: typeof fetch = fetch,
): Promise<string> {
	const entries = terms
		.map(
			(term) =>
				`${term.source.replaceAll(/[\t\n]/g, " ")}\t${term.target.replaceAll(/[\t\n]/g, " ")}`,
		)
		.join("\n");
	const response = await fetchImpl(`${deeplHost(apiKey)}/v2/glossaries`, {
		method: "POST",
		headers: {
			Authorization: `DeepL-Auth-Key ${apiKey}`,
			"Content-Type": "application/json",
			"User-Agent": "bitextual-epub",
		},
		body: JSON.stringify({
			name: "bitextual-epub",
			// glossary codes have no regional variant: "en", not "en-us"
			source_lang: sourceLang.split("-")[0]?.toLowerCase(),
			target_lang: targetLang.split("-")[0]?.toLowerCase(),
			entries,
			entries_format: "tsv",
		}),
	});
	const text = await response.text();
	if (!response.ok) {
		throw new Error(
			`could not create the DeepL glossary (HTTP ${response.status}): ${text.slice(0, 300)}`,
		);
	}
	return (JSON.parse(text) as { glossary_id: string }).glossary_id;
}

/** Deletes a glossary made by createDeeplGlossary; failures are ignored. */
async function deleteDeeplGlossary(
	apiKey: string,
	glossaryId: string,
	fetchImpl: typeof fetch = fetch,
): Promise<void> {
	try {
		await fetchImpl(`${deeplHost(apiKey)}/v2/glossaries/${glossaryId}`, {
			method: "DELETE",
			headers: { Authorization: `DeepL-Auth-Key ${apiKey}` },
		});
	} catch {
		// an unused glossary is harmless
	}
}
