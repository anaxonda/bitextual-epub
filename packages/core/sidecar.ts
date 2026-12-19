import type { AlignedParagraphPair } from "./align.ts";
import { partitionAlignedParagraphsBySections } from "./alignment-sections.ts";
import type { EpubSectionContent } from "./epub.ts";

export { createAlignmentSidecar };

type AlignmentSidecar = {
	version: 1;
	title: string;
	source_lang: string;
	target_lang: string;
	sections: Array<{
		id: string;
		title: string;
		paragraphs: Array<{
			id: string;
			source: string;
			target: string;
			source_paragraphs: string[];
			target_paragraphs: string[];
		}>;
	}>;
};

function createAlignmentSidecar(
	title: string,
	sourceLang: string,
	targetLang: string,
	alignedParagraphs: AlignedParagraphPair[],
	sourceSections: EpubSectionContent[],
): string {
	const partitioned = partitionAlignedParagraphsBySections(
		sourceSections,
		alignedParagraphs,
		() => ({ paragraphIndex: 0 }),
	);

	const sidecar: AlignmentSidecar = {
		version: 1,
		title,
		source_lang: sourceLang,
		target_lang: targetLang,
		sections: partitioned.map((section) => {
			let paragraphIndex = 0;
			const paragraphs = section.pairs.flatMap(
				([sourceParasRaw, targetParasRaw]) => {
					const sourceParas = normalizeParagraphs(sourceParasRaw);
					if (sourceParas.length === 0) {
						return [];
					}
					const targetParas = normalizeParagraphs(targetParasRaw);
					const target = targetParas.join("\n\n");

					return sourceParas.map((source) => {
						paragraphIndex += 1;
						return {
							id: `${section.id}.p${paragraphIndex}`,
							source,
							target,
							source_paragraphs: sourceParas,
							target_paragraphs: targetParas,
						};
					});
				},
			);

			return {
				id: section.id,
				title: section.title,
				paragraphs,
			};
		}),
	};

	return JSON.stringify(sidecar, null, 2);
}

function normalizeParagraphs(paragraphsInput: string[]): string[] {
	return paragraphsInput
		.filter((paragraph): paragraph is string => typeof paragraph === "string")
		.map((paragraph) => paragraph.trim())
		.filter((paragraph) => paragraph.length > 0);
}
