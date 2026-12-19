import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
	type AlignmentConfig,
	type AlignmentReport,
	alignTextSectionsWithReport,
	alignTexts,
	mergeTargetChapterRangesForSource,
	splitSectionsAtChapterHeadings,
	withoutGutenbergLicense,
} from "@bitextual/core/align.ts";
import {
	type BilingualEpubMode,
	createBilingualEpub,
	createTranslatedEpub,
	repairSourceEpub,
	translationUnits,
} from "@bitextual/core/bilingual-epub.ts";
import {
	epubSections,
	epubSpineDocuments,
	epubToText,
} from "@bitextual/core/epub.ts";
import { createAlignmentSidecar } from "@bitextual/core/sidecar.ts";
import {
	type BatchResult,
	cacheWriter,
	createDeeplGlossary,
	createDeeplTranslator,
	createLlmTranslator,
	deeplTargetLanguage,
	deleteDeeplGlossary,
	languageCode,
	loadCache,
	parseGlossary,
	type Translator,
	translatePassages,
} from "@bitextual/core/translate.ts";
import { franc } from "franc-min";
import pkg from "./package.json" with { type: "json" };

export { go, goTranslate };

async function main() {
	try {
		const out = await go(process.argv.slice(2));
		process.stdout.write(out);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}

async function go(args: string[]): Promise<Uint8Array> {
	if (args[0] === "--translate") {
		return goTranslate(args.slice(1));
	}
	if (args.length !== 3) {
		throw new Error(`Invalid number of arguments: ${args.length}`);
	}

	const [outFormat, sourcePath, targetPath] = args as [string, string, string];
	if (outFormat === "--html") {
		const html = await goHtml(sourcePath, targetPath);
		return new TextEncoder().encode(html);
	}
	if (outFormat === "--epub") {
		return goEpub(sourcePath, targetPath, "footnotes");
	}
	if (outFormat === "--inline-epub") {
		return goEpub(sourcePath, targetPath, "inline");
	}
	if (outFormat === "--repair-epub") {
		return goRepairEpub(sourcePath, targetPath);
	}
	if (outFormat === "--sidecar") {
		const sidecar = await goSidecar(sourcePath, targetPath);
		return new TextEncoder().encode(sidecar);
	}
	throw new Error(`Invalid output format: ${outFormat}`);
}

async function goRepairEpub(sourcePath: string, targetPath: string) {
	const ctx = await alignmentContext(sourcePath, targetPath);
	const { alignedParagraphs, report } = await alignTextSectionsWithReport(
		ctx.sourceText.text,
		ctx.targetText.text,
		ctx.sourceSections,
		ctx.targetSections,
		ctx.alignConfig,
	);
	writeAlignmentReport(report);
	const repaired = await repairSourceEpub(
		ctx.sourceEpubBytes,
		alignedParagraphs,
		ctx.sourceSpineDocuments,
	);
	console.error(
		`bitextual chapter repair report:\n${JSON.stringify(
			{
				recovered_chapters: repaired.recovered.map((repair) => ({
					chapter: repair.chapter,
					path: repair.path,
					anchor_id: repair.anchorId,
					source_paragraph: repair.sourceParagraph,
					confidence: 1,
				})),
			},
			null,
			2,
		)}`,
	);
	return repaired.epub;
}

async function goHtml(sourcePath: string, targetPath: string) {
	const ctx = await alignmentContext(sourcePath, targetPath);
	return alignTexts(
		ctx.sourceText.title,
		ctx.sourceText.text,
		ctx.targetText.text,
		ctx.alignConfig,
	);
}

async function goEpub(
	sourcePath: string,
	targetPath: string,
	mode: BilingualEpubMode,
) {
	const ctx = await alignmentContext(sourcePath, targetPath);
	const { alignedParagraphs, report } = await alignTextSectionsWithReport(
		ctx.sourceText.text,
		ctx.targetText.text,
		ctx.sourceSections,
		ctx.targetSections,
		ctx.alignConfig,
	);
	writeAlignmentReport(report);
	return createBilingualEpub(
		ctx.sourceEpubBytes,
		ctx.sourceText.title,
		ctx.alignConfig.targetLang,
		alignedParagraphs,
		ctx.sourceSpineDocuments,
		mode,
	);
}

async function goSidecar(sourcePath: string, targetPath: string) {
	const ctx = await alignmentContext(sourcePath, targetPath);
	const { alignedParagraphs, report } = await alignTextSectionsWithReport(
		ctx.sourceText.text,
		ctx.targetText.text,
		ctx.sourceSections,
		ctx.targetSections,
		ctx.alignConfig,
	);
	writeAlignmentReport(report);
	return createAlignmentSidecar(
		ctx.sourceText.title,
		ctx.alignConfig.sourceLang,
		ctx.alignConfig.targetLang,
		alignedParagraphs,
		ctx.sourceSections,
	);
}

async function alignmentContext(sourcePath: string, targetPath: string) {
	const [sourceEpub, targetEpub] = await Promise.all([
		readFile(sourcePath),
		readFile(targetPath),
	]);
	const sourceArr = Uint8Array.from(sourceEpub).buffer;
	const targetArr = Uint8Array.from(targetEpub).buffer;
	const [sourceText, targetText, sourceSections, targetSections] =
		await Promise.all([
			epubToText(sourceArr),
			epubToText(targetArr),
			epubSections(sourceArr),
			epubSections(targetArr),
		]);
	const sourceSpineDocuments = await epubSpineDocuments(sourceArr);

	const sourceLang = franc(sourceText.text);
	const targetLang = franc(targetText.text);

	const dictPath = fileURLToPath(
		import.meta.resolve(
			`@bitextual/core/dictionaries/${targetLang}-${sourceLang}.dic`,
		),
	);

	const hunalignDictData: Buffer = await (async () => {
		try {
			return await readFile(dictPath);
		} catch (_e) {
			console.error(`No dictionary found for ${sourceLang}-${targetLang}`);
			return Buffer.from([]);
		}
	})();

	const version = `${pkg.name}@${pkg.version}`;
	const meta = new Map([["version", version]]);

	const alignConfig: AlignmentConfig = {
		sourceLang,
		targetLang,
		hunalignDictData,
		meta,
	};
	const splitSourceSections = splitSectionsAtChapterHeadings(
		withoutGutenbergLicense(sourceSections),
	);
	const splitTargetSections = splitSectionsAtChapterHeadings(
		withoutGutenbergLicense(targetSections),
	);
	return {
		sourceEpubBytes: sourceArr,
		sourceText,
		targetText,
		sourceSections: splitSourceSections,
		targetSections: mergeTargetChapterRangesForSource(
			splitSourceSections,
			splitTargetSections,
		),
		sourceSpineDocuments,
		alignConfig,
	};
}

const TRANSLATE_HELP = `Usage: main.ts --translate BOOK.epub [options] > BOOK-translated.epub

Machine-translates a book that has no published translation, passage by
passage, into a footnote EPUB (or an inline one with --inline). Each note is
marked as machine translation.

Options:
  --to LANGUAGE        language to translate into (default: English)
  --provider NAME      openrouter (default), openai, compatible, or deepl
  --model MODEL        any model the provider offers; default openai/gpt-6-luna
                       (openrouter), gpt-6-luna (openai). For deepl, the model
                       type: quality_optimized or latency_optimized
  --from LANGUAGE      the book's language (detected if not given)
  --base-url URL       for "compatible": the server's /v1 URL, e.g. a local Ollama
  --env-file PATH      file with OPENROUTER_API_KEY=, OPENAI_API_KEY=, LLM_API_KEY=
                       or DEEPL_API_KEY= lines
  --glossary PATH      "source = target" lines the translation must follow
  --limit N            translate only the first N passages, to try a model or prompt
  --skip REGEX         leave out paragraphs matching this (e.g. licence text);
                       text outside any paragraph element is always left out
  --cache PATH         where finished batches are kept, so an interrupted run
                       resumes (default: ~/.cache/bitextual-epub/<book>.jsonl)
  --inline             write each translation after its passage instead of as a note
`;

async function goTranslate(
	args: string[],
	translatorOverride?: Translator,
): Promise<Uint8Array> {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			to: { type: "string", default: "English" },
			provider: { type: "string", default: "openrouter" },
			from: { type: "string" },
			model: { type: "string" },
			"base-url": { type: "string" },
			"env-file": { type: "string" },
			glossary: { type: "string" },
			limit: { type: "string" },
			skip: { type: "string" },
			cache: { type: "string" },
			inline: { type: "boolean", default: false },
			help: { type: "boolean", default: false },
		},
	});
	if (values.help || positionals.length !== 1) {
		throw new Error(TRANSLATE_HELP);
	}
	const bookPath = positionals[0] as string;
	const bookBytes = Uint8Array.from(await readFile(bookPath)).buffer;
	const [book, spine] = await Promise.all([
		epubToText(bookBytes),
		epubSpineDocuments(bookBytes),
	]);
	// One unit per paragraph element of the book, the elements the notes
	// attach to; text outside any paragraph has nowhere to go.
	const units = gutenbergBody(translationUnits(spine));
	const passages = units.map((unit) => unit.text);
	const glossary = values.glossary
		? parseGlossary(await readFile(values.glossary, "utf8"))
		: [];
	let billedCharacters = 0;
	let deeplGlossary: { apiKey: string; id: string } | undefined;
	let translator: Translator;
	if (translatorOverride) {
		translator = translatorOverride;
	} else if (values.provider === "deepl") {
		const env = await loadEnv(values["env-file"]);
		const apiKey = requireKey(env, "DEEPL_API_KEY", "DEEPL_AUTH_KEY");
		const targetLang = deeplTargetLanguage(values.to);
		const sourceLang = values.from
			? deeplTargetLanguage(values.from).split("-")[0]
			: deeplSourceLanguage(book.text);
		if (glossary.length > 0) {
			if (!sourceLang) {
				throw new Error(
					"a DeepL glossary needs the book's language: give it with --from",
				);
			}
			deeplGlossary = {
				apiKey,
				id: await createDeeplGlossary(apiKey, sourceLang, targetLang, glossary),
			};
		}
		const deepl = createDeeplTranslator({
			apiKey,
			targetLang,
			...(sourceLang && deeplGlossary ? { sourceLang } : {}),
			...(deeplGlossary ? { glossaryId: deeplGlossary.id } : {}),
			...(values.model ? { modelType: values.model } : {}),
		});
		translator = async (request) => {
			const result: BatchResult = await deepl(request);
			billedCharacters += result.billedCharacters ?? 0;
			return result;
		};
	} else {
		translator = createLlmTranslator(await llmConfig(values));
	}
	const modelId = `${values.provider}:${values.model ?? ""}:${values["base-url"] ?? ""}`;
	const cachePath =
		values.cache ??
		join(
			homedir(),
			".cache",
			"bitextual-epub",
			`${sanitize(book.title || "book")}.${languageCode(values.to)}.jsonl`,
		);
	await mkdir(dirname(cachePath), { recursive: true });
	const cache = await loadCache(cachePath);
	const limit = values.limit === undefined ? undefined : Number(values.limit);
	if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) {
		throw new Error(
			`--limit must be a positive whole number, not ${values.limit}`,
		);
	}
	const skipPattern = values.skip ? new RegExp(values.skip, "iu") : undefined;
	const started = Date.now();
	const pairs = await translatePassages(passages, {
		...(skipPattern ? { skipPattern } : {}),
		onWarning: (message) => console.error(`warning: ${message}`),
		targetLanguage: values.to,
		translator,
		glossary,
		...(limit === undefined ? {} : { limit }),
		cache,
		onResult: cacheWriter(cachePath),
		modelId,
		onProgress: (done, total, cost) => {
			const costText =
				cost > 0
					? `, $${cost.toFixed(4)}`
					: billedCharacters > 0
						? `, ${billedCharacters} characters billed`
						: "";
			console.error(
				`translated ${done}/${total} passages (${Math.round((Date.now() - started) / 1000)} s${costText})`,
			);
		},
	});
	if (deeplGlossary) {
		await deleteDeeplGlossary(deeplGlossary.apiKey, deeplGlossary.id);
	}
	return createTranslatedEpub(
		bookBytes,
		spine,
		units,
		pairs.map(([, translation]) => translation[0] ?? ""),
		languageCode(values.to),
		values.inline ? "inline" : "footnotes",
		{ machineTranslation: true },
	);
}

async function llmConfig(values: {
	provider: string;
	model?: string | undefined;
	"base-url"?: string | undefined;
	"env-file"?: string | undefined;
}) {
	const env = await loadEnv(values["env-file"]);
	const provider = values.provider;
	if (provider === "openrouter") {
		return {
			url: "https://openrouter.ai/api/v1/chat/completions",
			apiKey: requireKey(env, "OPENROUTER_API_KEY"),
			model: values.model ?? "openai/gpt-6-luna",
			reportCost: true,
		};
	}
	if (provider === "openai") {
		return {
			url: "https://api.openai.com/v1/chat/completions",
			apiKey: requireKey(env, "OPENAI_API_KEY", "OPENAI_KEY"),
			model: values.model ?? "gpt-6-luna",
		};
	}
	if (provider === "compatible") {
		if (!values["base-url"] || !values.model) {
			throw new Error("--provider compatible needs --base-url and --model");
		}
		return {
			url: `${values["base-url"].replace(/\/$/, "")}/chat/completions`,
			apiKey: env["LLM_API_KEY"] ?? "none",
			model: values.model,
		};
	}
	throw new Error(
		`unknown --provider ${provider}: use openrouter, openai, compatible or deepl`,
	);
}

async function loadEnv(envFile: string | undefined) {
	const env: Record<string, string | undefined> = { ...process.env };
	if (envFile) {
		for (const line of (await readFile(envFile, "utf8")).split("\n")) {
			const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
			if (match?.[1] && env[match[1]] === undefined) {
				env[match[1]] = match[2]?.replace(/^["']|["']$/g, "");
			}
		}
	}
	return env;
}

// The book's language as a DeepL source code, from franc's detection.
const FRANC_TO_DEEPL: Record<string, string> = {
	eng: "EN",
	fra: "FR",
	spa: "ES",
	deu: "DE",
	ita: "IT",
	por: "PT",
	nld: "NL",
	rus: "RU",
	pol: "PL",
	jpn: "JA",
	cmn: "ZH",
	kor: "KO",
	swe: "SV",
	dan: "DA",
	fin: "FI",
	ces: "CS",
	ell: "EL",
	tur: "TR",
	ukr: "UK",
	hun: "HU",
	ron: "RO",
	bul: "BG",
	slk: "SK",
	slv: "SL",
	lit: "LT",
	lav: "LV",
	est: "ET",
	ind: "ID",
	nob: "NB",
	arb: "AR",
};

function deeplSourceLanguage(text: string): string | undefined {
	return FRANC_TO_DEEPL[franc(text.slice(0, 20000))];
}

// Project Gutenberg books carry a licence before "*** START OF THE PROJECT
// GUTENBERG EBOOK …" and after "*** END OF …": not part of the book.
function gutenbergBody<T extends { text: string }>(units: T[]): T[] {
	const start = units.findIndex((unit) =>
		/\*\*\*\s*START OF (THE|THIS) PROJECT GUTENBERG/i.test(unit.text),
	);
	const end = units.findIndex((unit) =>
		/\*\*\*\s*END OF (THE|THIS) PROJECT GUTENBERG/i.test(unit.text),
	);
	if (start < 0 && end < 0) {
		return units;
	}
	return units.slice(start + 1, end < 0 ? units.length : end);
}

function requireKey(
	env: Record<string, string | undefined>,
	...names: string[]
) {
	for (const name of names) {
		if (env[name]) {
			return env[name] as string;
		}
	}
	throw new Error(
		`no API key: set ${names[0]} in the environment or in a file given with --env-file`,
	);
}

function sanitize(name: string): string {
	return name.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80);
}

function writeAlignmentReport(report: AlignmentReport): void {
	console.error(
		`bitextual alignment report:\n${JSON.stringify(report, null, 2)}`,
	);
}

const currentFile = fileURLToPath(import.meta.url);
const isDirectlyExecuted = currentFile === process.argv[1];
if (isDirectlyExecuted) {
	await main();
}
