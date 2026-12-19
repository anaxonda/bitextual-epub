import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
	type AlignmentConfig,
	alignTextParagraphs,
	alignTexts,
} from "@bitextual/core/align.ts";
import { createBilingualEpub } from "@bitextual/core/bilingual-epub.ts";
import { epubSections, epubToText } from "@bitextual/core/epub.ts";
import { createAlignmentSidecar } from "@bitextual/core/sidecar.ts";
import { franc } from "franc-min";
import pkg from "./package.json" with { type: "json" };

export { go };

async function main() {
	const out = await go(process.argv.slice(2));
	process.stdout.write(out);
}

async function go(args: string[]): Promise<Uint8Array> {
	if (args.length !== 3) {
		throw new Error(`Invalid number of arguments: ${args.length}`);
	}

	const [outFormat, sourcePath, targetPath] = args as [string, string, string];
	if (outFormat === "--html") {
		const html = await goHtml(sourcePath, targetPath);
		return new TextEncoder().encode(html);
	}
	if (outFormat === "--epub") {
		return goEpub(sourcePath, targetPath);
	}
	if (outFormat === "--sidecar") {
		const sidecar = await goSidecar(sourcePath, targetPath);
		return new TextEncoder().encode(sidecar);
	}
	throw new Error(`Invalid output format: ${outFormat}`);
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

async function goEpub(sourcePath: string, targetPath: string) {
	const ctx = await alignmentContext(sourcePath, targetPath);
	const alignedParagraphs = await alignTextParagraphs(
		ctx.sourceText.text,
		ctx.targetText.text,
		ctx.alignConfig,
	);
	return createBilingualEpub(
		ctx.sourceText.title,
		ctx.alignConfig.sourceLang,
		ctx.alignConfig.targetLang,
		alignedParagraphs,
		ctx.sourceSections,
		ctx.alignConfig.meta,
	);
}

async function goSidecar(sourcePath: string, targetPath: string) {
	const ctx = await alignmentContext(sourcePath, targetPath);
	const alignedParagraphs = await alignTextParagraphs(
		ctx.sourceText.text,
		ctx.targetText.text,
		ctx.alignConfig,
	);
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
	const [sourceText, targetText, sourceSections] = await Promise.all([
		epubToText(sourceArr),
		epubToText(targetArr),
		epubSections(sourceArr),
	]);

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
	return { sourceText, targetText, sourceSections, alignConfig };
}

const currentFile = fileURLToPath(import.meta.url);
const isDirectlyExecuted = currentFile === process.argv[1];
if (isDirectlyExecuted) {
	await main();
}
