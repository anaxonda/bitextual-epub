import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
	type BatchRequest,
	type BatchResult,
	createDeeplGlossary,
	createDeeplTranslator,
	createGoogleTranslator,
	deeplTargetLanguage,
	FatalLlmError,
	languageCode,
	parseGlossary,
	type Translator,
	translatePassages,
} from "./translate.ts";

function echoTranslator(log: BatchRequest[] = []): Translator {
	return async (request) => {
		log.push(request);
		return {
			translations: request.items.map(({ id, text }) => ({
				id,
				text: `EN ${text}`,
			})),
			storySoFar: `summary up to ${request.items.at(-1)?.id}`,
			// reports every "termN" word in its passages as a term
			newTerms: [
				...new Set(
					request.items.flatMap(({ text }) => text.match(/term\d+/g) ?? []),
				),
			].map((source) => ({ source, target: "t" })),
		};
	};
}

test("translates every passage in order, in batches, carrying context", async () => {
	const passages = ["Uno term0.", "Dos.", "Tres term0.", "Cuatro.", "Cinco."];
	const log: BatchRequest[] = [];
	const pairs = await translatePassages(passages, {
		targetLanguage: "English",
		translator: echoTranslator(log),
		maxItems: 2,
	});
	assert.deepEqual(
		pairs.map(([, target]) => target[0]),
		passages.map((passage) => `EN ${passage}`),
	);
	assert.equal(log.length, 3);
	// the second batch sees the first batch's summary, terms and passages
	assert.equal(log[1]?.storySoFar, "summary up to 1");
	assert.deepEqual(log[1]?.terms, [{ source: "term0", target: "t" }]);
	assert.deepEqual(log[2]?.terms, []);
	assert.deepEqual(
		log[1]?.previous.map((item) => item.source),
		["Uno term0.", "Dos."],
	);
});

test("leaves numbers and ornaments alone, and stops at the limit", async () => {
	const passages = ["XIV", "* * *", "Hola.", "CIVIL", "Más."];
	const pairs = await translatePassages(passages, {
		targetLanguage: "English",
		translator: echoTranslator(),
		// the limit counts passages that get translated: Hola and CIVIL
		limit: 2,
	});
	assert.deepEqual(
		pairs.map(([, target]) => target),
		[[], [], ["EN Hola."], ["EN CIVIL"], []],
	);
	assert.deepEqual(
		pairs.map(([source]) => source[0]),
		passages,
	);
});

test("a batch with a missing passage is split and retried", async () => {
	let calls = 0;
	const translator: Translator = async (request) => {
		calls++;
		const items =
			request.items.length > 1 ? request.items.slice(1) : request.items;
		return {
			translations: items.map(({ id, text }) => ({ id, text: `EN ${text}` })),
			storySoFar: "",
			newTerms: [],
		};
	};
	const pairs = await translatePassages(["Ana.", "Bea.", "Eva."], {
		targetLanguage: "English",
		translator,
	});
	assert.deepEqual(
		pairs.map(([, target]) => target[0]),
		["EN Ana.", "EN Bea.", "EN Eva."],
	);
	assert.ok(calls > 1);
});

test("a passage that never comes back stops the run", async () => {
	const translator: Translator = async () => ({
		translations: [],
		storySoFar: "",
		newTerms: [],
	});
	await assert.rejects(
		translatePassages(["A."], { targetLanguage: "English", translator }),
		/could not translate passage 0/,
	);
});

test("an exhausted account stops at once, without splitting", async () => {
	let calls = 0;
	const translator: Translator = async () => {
		calls++;
		throw new FatalLlmError("out of credit");
	};
	await assert.rejects(
		translatePassages(["A.", "B.", "C."], {
			targetLanguage: "English",
			translator,
		}),
		/out of credit/,
	);
	assert.equal(calls, 1);
});

test("a second run reuses finished batches", async () => {
	const cache = new Map<string, BatchResult>();
	const log: BatchRequest[] = [];
	const options = {
		targetLanguage: "English",
		cache,
		maxItems: 1,
		modelId: "m",
	};
	await translatePassages(["A.", "B."], {
		...options,
		translator: echoTranslator(log),
	});
	assert.equal(log.length, 2);
	const again = await translatePassages(["A.", "B."], {
		...options,
		translator: echoTranslator(log),
	});
	assert.equal(log.length, 2);
	assert.equal(again[1]?.[1][0], "EN B.");
	// another model does not reuse them
	await translatePassages(["A.", "B."], {
		...options,
		modelId: "other",
		translator: echoTranslator(log),
	});
	assert.equal(log.length, 4);
});

test("each request gets the terms its passages use, glossary first", async () => {
	const log: BatchRequest[] = [];
	await translatePassages(
		["Mme Bovary sale.", "Un term0 aquí.", "Nada.", "MME BOVARY y term0."],
		{
			targetLanguage: "English",
			translator: echoTranslator(log),
			glossary: parseGlossary(
				"# names\nMme Bovary = Madame Bovary\nbad line\nLéon = Léon\n",
			),
			maxItems: 1,
		},
	);
	// "Léon" never occurs, so it is never sent; learned terms follow the glossary
	assert.deepEqual(log[0]?.terms, [
		{ source: "Mme Bovary", target: "Madame Bovary" },
	]);
	assert.deepEqual(log[1]?.terms, []);
	assert.deepEqual(log[2]?.terms, []);
	assert.deepEqual(log[3]?.terms, [
		{ source: "Mme Bovary", target: "Madame Bovary" },
		{ source: "term0", target: "t" },
	]);
});

test("terms learned late in a long book are still sent", async () => {
	const log: BatchRequest[] = [];
	const passages = ["Aquí aparece term299 primero."];
	passages.push(...Array.from({ length: 300 }, (_, i) => `Pasaje term${i}.`));
	passages.push("Aparece term299 al final.");
	await translatePassages(passages, {
		targetLanguage: "English",
		translator: echoTranslator(log),
		maxItems: 1,
	});
	const sent = log.at(-1)?.terms.map((term) => term.source) ?? [];
	assert.ok(sent.includes("term299"), sent.join(", "));
	assert.ok(!sent.includes("term1"));
});

test("language names become language tags", () => {
	assert.equal(languageCode("English"), "en");
	assert.equal(languageCode("pt-BR"), "pt-br");
	assert.equal(languageCode("Klingon"), "und");
});

test("passages matching the skip pattern are left out", async () => {
	const log: BatchRequest[] = [];
	const pairs = await translatePassages(
		["Hola.", "Project Gutenberg line.", "Adiós."],
		{
			targetLanguage: "English",
			translator: echoTranslator(log),
			skipPattern: /gutenberg/i,
		},
	);
	assert.deepEqual(
		pairs.map(([, target]) => target),
		[["EN Hola."], [], ["EN Adiós."]],
	);
	assert.deepEqual(
		log.flatMap((request) => request.items.map((item) => item.id)),
		["0", "2"],
	);
});

test("terms the model reports but the passages lack are dropped", async () => {
	const log: BatchRequest[] = [];
	const translator: Translator = async (request) => {
		log.push(request);
		return {
			translations: request.items.map(({ id, text }) => ({
				id,
				text: `EN ${text}`,
			})),
			storySoFar: "",
			newTerms: [
				{ source: "Charles", target: "Charles" },
				{ source: "Invented", target: "x" },
			],
		};
	};
	await translatePassages(
		["Charles entra.", "Charles e Invented salen.", "Charles otra vez."],
		{ targetLanguage: "English", translator, maxItems: 1 },
	);
	assert.deepEqual(log[1]?.terms, [{ source: "Charles", target: "Charles" }]);
	assert.deepEqual(log[2]?.terms, [{ source: "Charles", target: "Charles" }]);
});

test("a translation far shorter than usual is redone on its own", async () => {
	const long = (n: number) =>
		`Frase número ${n} que es bastante larga para medir su traducción.`;
	const passages = [long(1), long(2), long(3), long(4)];
	const warnings: string[] = [];
	const requests: string[][] = [];
	const translator: Translator = async (request) => {
		requests.push(request.items.map((item) => item.id));
		return {
			translations: request.items.map(({ id, text }) => ({
				id,
				// passage 2 comes back cut short in the batch, whole on its own
				text: id === "2" && request.items.length > 1 ? "Short." : `EN ${text}`,
			})),
			storySoFar: "",
			newTerms: [],
		};
	};
	const pairs = await translatePassages(passages, {
		targetLanguage: "English",
		translator,
		onWarning: (message) => warnings.push(message),
	});
	assert.equal(pairs[2]?.[1][0], `EN ${long(3)}`);
	assert.deepEqual(requests, [["0", "1", "2", "3"], ["2"]]);
	assert.deepEqual(warnings, []);
});

test("a very long passage is translated in pieces and joined", async () => {
	const sentence = "Una frase bastante larga para llenar el capítulo entero. ";
	const chapter = sentence.repeat(200).trim();
	const log: BatchRequest[] = [];
	const pairs = await translatePassages(["Antes.", chapter, "Después."], {
		targetLanguage: "English",
		translator: echoTranslator(log),
	});
	const items = log.flatMap((request) => request.items);
	assert.ok(items.every((item) => item.text.length <= 4000));
	assert.ok(items.length > 3);
	const joined = pairs[1]?.[1][0] ?? "";
	assert.equal((joined.match(/EN /g) ?? []).length, items.length - 2);
	assert.equal(pairs[0]?.[1][0], "EN Antes.");
	assert.equal(pairs[2]?.[1][0], "EN Después.");
});

function fakeFetch(
	responses: Array<{ status: number; body: unknown }>,
	calls: Array<{ url: string; init: RequestInit }>,
): typeof fetch {
	return (async (url: string | URL | Request, init?: RequestInit) => {
		calls.push({ url: String(url), init: init ?? {} });
		const next = responses.shift() ?? { status: 500, body: {} };
		return new Response(JSON.stringify(next.body), { status: next.status });
	}) as typeof fetch;
}

test("DeepL: request shape, line breaks, context, and answer", async () => {
	const calls: Array<{ url: string; init: RequestInit }> = [];
	const translator = createDeeplTranslator({
		apiKey: "key:fx",
		targetLang: "EN-US",
		fetchImpl: fakeFetch(
			[
				{
					status: 200,
					body: {
						translations: [
							{
								text: "First line<br/>second &amp; last",
								billed_characters: 30,
							},
						],
					},
				},
			],
			calls,
		),
	});
	const result = await translator({
		targetLanguage: "English",
		storySoFar: "",
		terms: [],
		previous: [{ source: "Antes.", translation: "Before." }],
		items: [{ id: "4", text: "Primera línea\nsegunda & última" }],
	});
	assert.equal(calls[0]?.url, "https://api-free.deepl.com/v2/translate");
	const headers = calls[0]?.init.headers as Record<string, string>;
	// biome-ignore lint/complexity/useLiteralKeys: index signature access
	assert.equal(headers["Authorization"], "DeepL-Auth-Key key:fx");
	const body = JSON.parse(String(calls[0]?.init.body));
	assert.deepEqual(body.text, ["Primera línea<br/>segunda &amp; última"]);
	assert.equal(body.tag_handling, "html");
	assert.equal(body.context, "Antes.");
	assert.equal(body.target_lang, "EN-US");
	assert.deepEqual(result.translations, [
		{ id: "4", text: "First line\nsecond & last" },
	]);
	assert.equal(result.billedCharacters, 30);
});

test("DeepL: a Pro key, retries when busy, stops when the quota is used up", async () => {
	const calls: Array<{ url: string; init: RequestInit }> = [];
	const translator = createDeeplTranslator({
		apiKey: "prokey",
		targetLang: "DE",
		retryDelayMs: 1,
		fetchImpl: fakeFetch(
			[
				{ status: 429, body: {} },
				{ status: 200, body: { translations: [{ text: "Hallo" }] } },
				{ status: 456, body: { message: "Quota exceeded" } },
			],
			calls,
		),
	});
	const request = {
		targetLanguage: "German",
		storySoFar: "",
		terms: [],
		previous: [],
		items: [{ id: "0", text: "Hola" }],
	};
	const result = await translator(request);
	assert.equal(result.translations[0]?.text, "Hallo");
	assert.equal(calls[0]?.url, "https://api.deepl.com/v2/translate");
	assert.equal(calls.length, 2);
	await assert.rejects(translator(request), FatalLlmError);
});

test("DeepL: language codes and glossaries", async () => {
	assert.equal(deeplTargetLanguage("English"), "EN-US");
	assert.equal(deeplTargetLanguage("en-gb"), "EN-GB");
	assert.equal(deeplTargetLanguage("Spanish"), "ES");
	assert.equal(deeplTargetLanguage("Chinese"), "ZH-HANS");
	assert.throws(() => deeplTargetLanguage("Klingon"));
	const calls: Array<{ url: string; init: RequestInit }> = [];
	const id = await createDeeplGlossary(
		"key:fx",
		"FR",
		"EN-US",
		[{ source: "Proviseur", target: "Headmaster" }],
		fakeFetch([{ status: 201, body: { glossary_id: "g1" } }], calls),
	);
	assert.equal(id, "g1");
	const body = JSON.parse(String(calls[0]?.init.body));
	assert.deepEqual(
		[body.source_lang, body.target_lang, body.entries, body.entries_format],
		["fr", "en", "Proviseur\tHeadmaster", "tsv"],
	);
});

test("Google: paragraphs travel together and come back in order", async () => {
	const calls: string[] = [];
	const fetchImpl = (async (_url: string, init: RequestInit) => {
		const q = new URLSearchParams(String(init.body)).get("q") ?? "";
		calls.push(q);
		// echo each line in upper case, as Google returns segments
		const segments = q.split(/(?<=\n)/u).map((line) => [line.toUpperCase()]);
		return new Response(JSON.stringify([segments]), { status: 200 });
	}) as typeof fetch;
	const translate = createGoogleTranslator({
		targetLang: "English",
		fetchImpl,
		pauseMs: 0,
	});
	const result = await translate({
		targetLanguage: "en",
		storySoFar: "",
		terms: [],
		previous: [],
		items: [
			{ id: "1", text: "un" },
			{ id: "2", text: "deux\n\n\ntrois" },
		],
	});
	assert.deepEqual(
		result.translations.map((item) => item.text),
		["UN", "DEUX\nTROIS"],
	);
	assert.equal(calls.length, 1);
});

test("Google: a long paragraph goes in pieces; a lasting 429 stops", async () => {
	const sizes: number[] = [];
	const ok = (async (_url: string, init: RequestInit) => {
		const q = new URLSearchParams(String(init.body)).get("q") ?? "";
		sizes.push(q.length);
		return new Response(JSON.stringify([[["x"]]]), { status: 200 });
	}) as typeof fetch;
	const long = "Une phrase assez longue pour remplir. ".repeat(300);
	await createGoogleTranslator({ targetLang: "en", fetchImpl: ok, pauseMs: 0 })(
		{
			targetLanguage: "en",
			storySoFar: "",
			terms: [],
			previous: [],
			items: [{ id: "1", text: long }],
		},
	);
	assert.ok(sizes.length >= 3 && Math.max(...sizes) <= 4500, String(sizes));
	const limited = (async () =>
		new Response("busy", { status: 429 })) as unknown as typeof fetch;
	await assert.rejects(
		createGoogleTranslator({
			targetLang: "en",
			fetchImpl: limited,
			pauseMs: 0,
			retryDelayMs: 1,
		})({
			targetLanguage: "en",
			storySoFar: "",
			terms: [],
			previous: [],
			items: [{ id: "1", text: "a" }],
		}),
		/free limit/,
	);
});

test("Google: a dropped connection is waited out; a lasting one says so", async () => {
	const item = {
		targetLanguage: "en",
		storySoFar: "",
		terms: [],
		previous: [],
		items: [{ id: "1", text: "a" }],
	};
	const failing = (times: number) => {
		let calls = 0;
		const fetchImpl = (async () => {
			if (calls++ < times) {
				throw new TypeError("Failed to fetch");
			}
			return new Response(JSON.stringify([[["ok"]]]), { status: 200 });
		}) as unknown as typeof fetch;
		return { fetchImpl, calls: () => calls };
	};
	const blip = failing(3);
	const options = { targetLang: "en", pauseMs: 0, retryDelayMs: 1 };
	const result = await createGoogleTranslator({
		...options,
		fetchImpl: blip.fetchImpl,
	})(item);
	assert.equal(result.translations[0]?.text, "ok");
	const down = failing(99);
	await assert.rejects(
		createGoogleTranslator({ ...options, fetchImpl: down.fetchImpl })(item),
		/too many requests.*Finished paragraphs are kept/,
	);
	assert.equal(down.calls(), 5);
	const stop = new AbortController();
	stop.abort();
	const stopped = failing(99);
	await assert.rejects(
		createGoogleTranslator({
			...options,
			fetchImpl: stopped.fetchImpl,
			signal: stop.signal,
		})(item),
	);
	assert.equal(stopped.calls(), 1);
});
