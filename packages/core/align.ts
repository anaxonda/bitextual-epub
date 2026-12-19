import { Hunalign } from "./hunalign.ts";
import { render } from "./render.ts";

export type { AlignmentConfig, AlignedParagraphPair };
export { alignParas, alignTexts, alignTextParagraphs, paragraphs };

type AlignedParagraphPair = [string[], string[]];

type AlignmentConfig = {
	sourceLang: string;
	targetLang: string;
	hunalignDictData: Uint8Array;
	meta?: Map<string, string>;
};

async function alignTexts(
	title: string,
	sourceText: string,
	targetText: string,
	conf: AlignmentConfig,
): Promise<string> {
	const paras = await alignTextParagraphs(sourceText, targetText, conf);
	return render(title, conf.sourceLang, conf.targetLang, paras, conf.meta);
}

async function alignTextParagraphs(
	sourceText: string,
	targetText: string,
	conf: AlignmentConfig,
): Promise<AlignedParagraphPair[]> {
	// consider each line of text a paragraph
	const sourceParagraphs: string[] = paragraphs(sourceText);
	const targetParagraphs: string[] = paragraphs(targetText);

	return alignParas(sourceParagraphs, targetParagraphs, conf);
}

async function alignParas(
	sourceParas: string[],
	targetParas: string[],
	conf: AlignmentConfig,
): Promise<AlignedParagraphPair[]> {
	const hunalign = await Hunalign.create();
	return hunalign.align(conf.hunalignDictData, sourceParas, targetParas);
}

function paragraphs(plaintext: string): string[] {
	return plaintext
		.trim()
		.split("\n")
		.filter((p) => p.trim().length > 0);
}
