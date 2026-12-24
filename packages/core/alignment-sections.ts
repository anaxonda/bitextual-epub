import type { AlignedParagraphPair } from "./align.ts";
import { paragraphs } from "./align.ts";
import type { EpubSectionContent } from "./epub.ts";

export { partitionAlignedParagraphsBySections };

type SectionPartition<TSectionMeta> = {
	fileName: string;
	id: string;
	title: string;
	pairs: AlignedParagraphPair[];
	meta: TSectionMeta;
};

function partitionAlignedParagraphsBySections<
	TSection extends EpubSectionContent,
	TSectionMeta,
>(
	sourceSections: TSection[],
	alignedParagraphs: AlignedParagraphPair[],
	getSectionMeta: (section: TSection, index: number) => TSectionMeta,
): SectionPartition<TSectionMeta>[] {
	const sectionTargets = sourceSections
		.map((section, index) => ({
			id: section.id,
			title: section.title,
			fileName: `section-${String(index + 1).padStart(3, "0")}.xhtml`,
			remainingParagraphs: paragraphs(section.text).length,
			meta: getSectionMeta(section, index),
		}))
		.filter((section) => section.remainingParagraphs > 0);

	const rendered = sectionTargets.map((section) => ({
		fileName: section.fileName,
		id: section.id,
		title: section.title,
		pairs: [] as AlignedParagraphPair[],
		meta: section.meta,
	}));

	let sectionIndex = 0;
	for (const [sourceParasRaw, targetParasRaw] of alignedParagraphs) {
		const sourceParas = normalizeParagraphs(sourceParasRaw);
		if (sourceParas.length === 0) {
			continue;
		}
		const targetParas = normalizeParagraphs(targetParasRaw);
		let sourceCursor = 0;

		while (
			sourceCursor < sourceParas.length &&
			sectionIndex < sectionTargets.length
		) {
			const currentSection = sectionTargets[sectionIndex];
			const currentRenderedSection = rendered[sectionIndex];
			if (
				currentSection === undefined ||
				currentRenderedSection === undefined
			) {
				break;
			}
			if (currentSection.remainingParagraphs <= 0) {
				sectionIndex += 1;
				continue;
			}

			const takeCount = Math.min(
				currentSection.remainingParagraphs,
				sourceParas.length - sourceCursor,
			);
			const splitSourceParas = sourceParas.slice(
				sourceCursor,
				sourceCursor + takeCount,
			);
			currentRenderedSection.pairs.push([splitSourceParas, targetParas]);
			currentSection.remainingParagraphs -= takeCount;
			sourceCursor += takeCount;

			if (currentSection.remainingParagraphs === 0) {
				sectionIndex += 1;
			}
		}
		// more passages than the sections hold: the last one takes the rest
		if (sourceCursor < sourceParas.length) {
			rendered
				.at(-1)
				?.pairs.push([sourceParas.slice(sourceCursor), targetParas]);
		}
	}

	return rendered.filter((section) => section.pairs.length > 0);
}

function normalizeParagraphs(paragraphsInput: string[]): string[] {
	return paragraphsInput
		.filter((paragraph): paragraph is string => typeof paragraph === "string")
		.map((paragraph) => paragraph.trim())
		.filter((paragraph) => paragraph.length > 0);
}
