import type { EpubSectionContent } from "./epub.ts";
import { Hunalign } from "./hunalign.ts";
import { render } from "./render.ts";

export type {
	AlignmentConfig,
	AlignedParagraphPair,
	AlignmentReport,
	AlignmentSectionReport,
	AlignmentStrategy,
	SectionMatchMethod,
};
export {
	alignParas,
	alignTexts,
	alignTextParagraphs,
	alignTextSections,
	alignTextSectionsWithReport,
	mergeTargetChapterRangesForSource,
	paragraphs,
	splitSectionsAtChapterHeadings,
};

type AlignedParagraphPair = [string[], string[]];

type AlignmentConfig = {
	sourceLang: string;
	targetLang: string;
	hunalignDictData: Uint8Array;
	meta?: Map<string, string>;
};

type AlignmentStrategy = "section-matched" | "spine-order" | "global-fallback";
type SectionMatchMethod = "chapter-key" | "title" | "spine-order" | "unmatched";

type AlignmentSectionReport = {
	source_index: number;
	source_id: string;
	source_title: string;
	source_paragraphs: number;
	target_index?: number;
	target_id?: string;
	target_title?: string;
	target_paragraphs?: number;
	method: SectionMatchMethod;
	confidence: number;
	aligned_pairs: number;
	empty_source_pairs: number;
	empty_target_pairs: number;
	multi_source_pairs: number;
	multi_target_pairs: number;
	target_source_paragraph_ratio?: number;
	warnings: string[];
};

type AlignmentReport = {
	strategy: AlignmentStrategy;
	source_sections: number;
	target_sections: number;
	matched_sections: number;
	unmatched_source_sections: number;
	unmatched_target_sections: number;
	aligned_pairs: number;
	empty_target_pairs: number;
	multi_source_pairs: number;
	multi_target_pairs: number;
	sections: AlignmentSectionReport[];
	warnings: string[];
};

type SectionMatch = {
	sourceIndex: number;
	targetIndex?: number;
	method: SectionMatchMethod;
	confidence: number;
	warnings: string[];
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

async function alignTextSections(
	sourceText: string,
	targetText: string,
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
	conf: AlignmentConfig,
): Promise<AlignedParagraphPair[]> {
	const result = await alignTextSectionsWithReport(
		sourceText,
		targetText,
		sourceSections,
		targetSections,
		conf,
	);
	return result.alignedParagraphs;
}

async function alignTextSectionsWithReport(
	sourceText: string,
	targetText: string,
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
	conf: AlignmentConfig,
): Promise<{
	alignedParagraphs: AlignedParagraphPair[];
	report: AlignmentReport;
}> {
	const plan = planSectionAlignment(sourceSections, targetSections);
	if (plan.strategy === "global-fallback") {
		const alignedParagraphs = await alignTextParagraphs(
			sourceText,
			targetText,
			conf,
		);
		return {
			alignedParagraphs,
			report: globalFallbackReport(
				sourceSections,
				targetSections,
				alignedParagraphs,
				plan.warnings,
			),
		};
	}

	const aligned: AlignedParagraphPair[] = [];
	const sectionReports: AlignmentSectionReport[] = [];
	const usedTargetIndexes = new Set<number>();
	for (const match of plan.matches) {
		const sourceSection = sourceSections[match.sourceIndex];
		if (sourceSection == null) {
			continue;
		}
		const sourceParagraphs = paragraphs(sourceSection.text);
		const targetSection =
			match.targetIndex == null ? undefined : targetSections[match.targetIndex];
		const targetParagraphs =
			targetSection == null ? [] : paragraphs(targetSection.text);
		const sectionPairs =
			targetSection == null
				? sourceParagraphs.map(
						(sourceParagraph): AlignedParagraphPair => [[sourceParagraph], []],
					)
				: await alignParas(sourceParagraphs, targetParagraphs, conf);
		aligned.push(...sectionPairs);
		if (match.targetIndex != null) {
			usedTargetIndexes.add(match.targetIndex);
		}
		sectionReports.push(
			sectionReport(
				match,
				sourceSection,
				sourceParagraphs.length,
				targetSection,
				targetParagraphs.length,
				sectionPairs,
			),
		);
	}

	const report = buildReport(
		plan.strategy,
		sourceSections,
		targetSections,
		sectionReports,
		usedTargetIndexes,
		plan.warnings,
	);
	return { alignedParagraphs: aligned, report };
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

function splitSectionsAtChapterHeadings(
	sections: EpubSectionContent[],
): EpubSectionContent[] {
	const entries = sections.flatMap((section) =>
		paragraphs(section.text).map((paragraph) => ({ section, paragraph })),
	);
	const boundaries = entries
		.map((entry, index) => ({
			...entry,
			index,
			key: chapterHeadingKey(entry.paragraph),
		}))
		.filter((boundary) => boundary.key != null);
	if (boundaries.length === 0) {
		return sections;
	}

	const split: EpubSectionContent[] = [];
	const firstBoundary = boundaries[0];
	const firstEntry = entries[0];
	if (firstBoundary != null && firstBoundary.index > 0 && firstEntry != null) {
		split.push({
			...firstEntry.section,
			id: `${firstEntry.section.id}#frontmatter`,
			text: entries
				.slice(0, firstBoundary.index)
				.map(({ paragraph }) => paragraph)
				.join("\n"),
		});
	}
	for (const [boundaryIndex, boundary] of boundaries.entries()) {
		const next = boundaries[boundaryIndex + 1];
		const end = next?.index ?? entries.length;
		const key = boundary.key;
		if (key == null || end <= boundary.index) {
			continue;
		}
		split.push({
			...boundary.section,
			id: `${boundary.section.id}#${key}`,
			title: key,
			text: entries
				.slice(boundary.index, end)
				.map(({ paragraph }) => paragraph)
				.join("\n"),
		});
	}
	return split;
}

function chapterHeadingKey(line: string): string | undefined {
	const normalized = line
		.normalize("NFKC")
		.replace(/[.\u003a\-–—]+$/u, "")
		.trim();
	if (
		!/^(?:chapter|chap\.?|cap[ií]tulo)?\s*[ivxlcdm]{1,12}$/iu.test(normalized)
	) {
		return undefined;
	}
	return chapterKeyFromLine(normalized);
}

function mergeTargetChapterRangesForSource(
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
): EpubSectionContent[] {
	const sourceChapters = sourceSections
		.map(chapterNumber)
		.filter((chapter): chapter is number => chapter != null);
	const rangeEnds = new Map<number, number>();
	for (const [index, chapter] of sourceChapters.entries()) {
		const nextChapter = sourceChapters[index + 1];
		if (nextChapter != null && nextChapter > chapter + 1) {
			rangeEnds.set(chapter, nextChapter - 1);
		}
	}

	const merged: EpubSectionContent[] = [];
	for (let index = 0; index < targetSections.length; index += 1) {
		const section = targetSections[index];
		if (section == null) {
			continue;
		}
		const chapter = chapterNumber(section);
		const rangeEnd = chapter == null ? undefined : rangeEnds.get(chapter);
		if (chapter == null || rangeEnd == null) {
			merged.push(section);
			continue;
		}

		const range = [section];
		while (
			chapterNumber(targetSections[index + 1]) ===
			chapter + range.length
		) {
			const next = targetSections[index + 1];
			if (next == null || chapter + range.length > rangeEnd) {
				break;
			}
			range.push(next);
			index += 1;
		}
		const last = range.at(-1);
		if (last == null || chapterNumber(last) !== rangeEnd) {
			merged.push(...range);
			continue;
		}
		merged.push({
			...section,
			id: `${section.id}..${last.id}`,
			title: `chapter:${chapter}-${rangeEnd}`,
			text: range.map(({ text }) => text).join("\n"),
		});
	}
	return merged;
}

function chapterNumber(
	section: EpubSectionContent | undefined,
): number | undefined {
	if (section == null) {
		return undefined;
	}
	const key = chapterKey(section);
	if (key == null) {
		return undefined;
	}
	const number = Number(key.slice("chapter:".length));
	return Number.isInteger(number) && number > 0 ? number : undefined;
}

function planSectionAlignment(
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
): {
	strategy: AlignmentStrategy;
	matches: SectionMatch[];
	warnings: string[];
} {
	const warnings: string[] = [];
	const anchoredMatches = anchoredSectionMatches(
		sourceSections,
		targetSections,
	);
	const strongMatchMinimum = Math.max(
		2,
		Math.ceil(Math.min(sourceSections.length, targetSections.length) * 0.25),
	);
	if (anchoredMatches.length >= strongMatchMinimum) {
		const matches = sourceSections.map((_, sourceIndex) => {
			const anchored = anchoredMatches.find(
				(match) => match.sourceIndex === sourceIndex,
			);
			if (anchored != null) {
				return anchored;
			}
			return {
				sourceIndex,
				method: "unmatched" as const,
				confidence: 0,
				warnings: ["No confident target section match; translations skipped."],
			};
		});
		return {
			strategy: "section-matched",
			matches,
			warnings,
		};
	}

	const spineOrderMatches = spineOrderSectionMatches(
		sourceSections,
		targetSections,
	);
	if (spineOrderMatches != null) {
		warnings.push(
			"No durable chapter/title anchors found; using cautious spine-order section matching.",
		);
		return {
			strategy: "spine-order",
			matches: spineOrderMatches,
			warnings,
		};
	}

	warnings.push(
		"No reliable section plan found; falling back to full-book global alignment.",
	);
	warnings.push(
		"Global fallback can drift on books with missing, extra, or reordered chapters.",
	);
	return {
		strategy: "global-fallback",
		matches: [],
		warnings,
	};
}

function anchoredSectionMatches(
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
): SectionMatch[] {
	const targetByChapterKey = new Map<string, number[]>();
	const targetByTitle = new Map<string, number[]>();
	for (const [targetIndex, targetSection] of targetSections.entries()) {
		const key = chapterKey(targetSection);
		if (key != null) {
			targetByChapterKey.set(key, [
				...(targetByChapterKey.get(key) ?? []),
				targetIndex,
			]);
		}
		const title = normalizedTitleKey(targetSection.title);
		if (title != null) {
			targetByTitle.set(title, [
				...(targetByTitle.get(title) ?? []),
				targetIndex,
			]);
		}
	}

	const usedTargetIndexes = new Set<number>();
	const matches: SectionMatch[] = [];
	for (const [sourceIndex, sourceSection] of sourceSections.entries()) {
		const chapter = chapterKey(sourceSection);
		if (chapter != null) {
			const targetIndex = nextPlausibleTargetIndex(
				sourceSection,
				targetSections,
				targetByChapterKey.get(chapter) ?? [],
				usedTargetIndexes,
			);
			const targetSection =
				targetIndex == null ? undefined : targetSections[targetIndex];
			if (
				targetIndex != null &&
				targetSection != null &&
				!usedTargetIndexes.has(targetIndex)
			) {
				usedTargetIndexes.add(targetIndex);
				matches.push({
					sourceIndex,
					targetIndex,
					method: "chapter-key",
					confidence: 0.95,
					warnings: sectionMatchWarnings(sourceSection, targetSection),
				});
				continue;
			}
		}
		const title = normalizedTitleKey(sourceSection.title);
		if (title != null) {
			const targetIndex = nextPlausibleTargetIndex(
				sourceSection,
				targetSections,
				targetByTitle.get(title) ?? [],
				usedTargetIndexes,
			);
			const targetSection =
				targetIndex == null ? undefined : targetSections[targetIndex];
			if (
				targetIndex != null &&
				targetSection != null &&
				!usedTargetIndexes.has(targetIndex)
			) {
				usedTargetIndexes.add(targetIndex);
				matches.push({
					sourceIndex,
					targetIndex,
					method: "title",
					confidence: 0.75,
					warnings: sectionMatchWarnings(sourceSection, targetSection),
				});
			}
		}
	}
	return matches;
}

function nextPlausibleTargetIndex(
	sourceSection: EpubSectionContent,
	targetSections: EpubSectionContent[],
	candidateIndexes: number[],
	usedTargetIndexes: Set<number>,
): number | undefined {
	return candidateIndexes.find((targetIndex) => {
		if (usedTargetIndexes.has(targetIndex)) {
			return false;
		}
		const targetSection = targetSections[targetIndex];
		return (
			targetSection != null &&
			isPlausibleSectionPair(sourceSection, targetSection)
		);
	});
}

function isPlausibleSectionPair(
	sourceSection: EpubSectionContent,
	targetSection: EpubSectionContent,
): boolean {
	return (
		paragraphRatio(
			paragraphs(sourceSection.text).length,
			paragraphs(targetSection.text).length,
		) <= 8
	);
}

function spineOrderSectionMatches(
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
): SectionMatch[] | undefined {
	if (
		sourceSections.length === 0 ||
		sourceSections.length !== targetSections.length
	) {
		return undefined;
	}
	const matches: SectionMatch[] = [];
	for (const [sourceIndex, sourceSection] of sourceSections.entries()) {
		const targetSection = targetSections[sourceIndex];
		if (targetSection == null) {
			return undefined;
		}
		const sourceCount = paragraphs(sourceSection.text).length;
		const targetCount = paragraphs(targetSection.text).length;
		const ratio = paragraphRatio(sourceCount, targetCount);
		const warnings = sectionMatchWarnings(sourceSection, targetSection);
		if (ratio > 4) {
			warnings.push(
				`Paragraph count ratio is ${ratio.toFixed(2)}; spine-order match is weak.`,
			);
		}
		matches.push({
			sourceIndex,
			targetIndex: sourceIndex,
			method: "spine-order",
			confidence: ratio > 4 ? 0.35 : 0.55,
			warnings,
		});
	}
	return matches;
}

function sectionReport(
	match: SectionMatch,
	sourceSection: EpubSectionContent,
	sourceParagraphCount: number,
	targetSection: EpubSectionContent | undefined,
	targetParagraphCount: number,
	pairs: AlignedParagraphPair[],
): AlignmentSectionReport {
	const stats = alignmentStats(pairs);
	const warnings = [...match.warnings];
	const ratio =
		targetSection == null
			? undefined
			: paragraphRatio(sourceParagraphCount, targetParagraphCount);
	if (stats.emptyTargetPairs > Math.max(3, pairs.length * 0.2)) {
		warnings.push(
			`High empty-target alignment count: ${stats.emptyTargetPairs}/${pairs.length}.`,
		);
	}
	if (ratio != null && ratio > 3) {
		warnings.push(
			`Large source/target paragraph count ratio: ${ratio.toFixed(2)}.`,
		);
	}
	const report: AlignmentSectionReport = {
		source_index: match.sourceIndex,
		source_id: sourceSection.id,
		source_title: sourceSection.title,
		source_paragraphs: sourceParagraphCount,
		method: match.method,
		confidence: match.confidence,
		aligned_pairs: pairs.length,
		empty_source_pairs: stats.emptySourcePairs,
		empty_target_pairs: stats.emptyTargetPairs,
		multi_source_pairs: stats.multiSourcePairs,
		multi_target_pairs: stats.multiTargetPairs,
		warnings,
	};
	if (targetSection != null && match.targetIndex != null) {
		report.target_index = match.targetIndex;
		report.target_id = targetSection.id;
		report.target_title = targetSection.title;
		report.target_paragraphs = targetParagraphCount;
	}
	if (ratio != null) {
		report.target_source_paragraph_ratio = ratio;
	}
	return report;
}

function buildReport(
	strategy: AlignmentStrategy,
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
	sections: AlignmentSectionReport[],
	usedTargetIndexes: Set<number>,
	warnings: string[],
): AlignmentReport {
	const totals = sections.reduce(
		(acc, section) => ({
			alignedPairs: acc.alignedPairs + section.aligned_pairs,
			emptyTargetPairs: acc.emptyTargetPairs + section.empty_target_pairs,
			multiSourcePairs: acc.multiSourcePairs + section.multi_source_pairs,
			multiTargetPairs: acc.multiTargetPairs + section.multi_target_pairs,
		}),
		{
			alignedPairs: 0,
			emptyTargetPairs: 0,
			multiSourcePairs: 0,
			multiTargetPairs: 0,
		},
	);
	const matchedSections = sections.filter(
		(section) => section.target_index != null,
	).length;
	return {
		strategy,
		source_sections: sourceSections.length,
		target_sections: targetSections.length,
		matched_sections: matchedSections,
		unmatched_source_sections: sourceSections.length - matchedSections,
		unmatched_target_sections: targetSections.length - usedTargetIndexes.size,
		aligned_pairs: totals.alignedPairs,
		empty_target_pairs: totals.emptyTargetPairs,
		multi_source_pairs: totals.multiSourcePairs,
		multi_target_pairs: totals.multiTargetPairs,
		sections,
		warnings,
	};
}

function globalFallbackReport(
	sourceSections: EpubSectionContent[],
	targetSections: EpubSectionContent[],
	pairs: AlignedParagraphPair[],
	warnings: string[],
): AlignmentReport {
	const stats = alignmentStats(pairs);
	return {
		strategy: "global-fallback",
		source_sections: sourceSections.length,
		target_sections: targetSections.length,
		matched_sections: 0,
		unmatched_source_sections: sourceSections.length,
		unmatched_target_sections: targetSections.length,
		aligned_pairs: pairs.length,
		empty_target_pairs: stats.emptyTargetPairs,
		multi_source_pairs: stats.multiSourcePairs,
		multi_target_pairs: stats.multiTargetPairs,
		sections: sourceSections.map((section, index) => ({
			source_index: index,
			source_id: section.id,
			source_title: section.title,
			source_paragraphs: paragraphs(section.text).length,
			method: "unmatched",
			confidence: 0,
			aligned_pairs: 0,
			empty_source_pairs: 0,
			empty_target_pairs: 0,
			multi_source_pairs: 0,
			multi_target_pairs: 0,
			warnings: [
				"Global fallback was used; section-local diagnostics unavailable.",
			],
		})),
		warnings,
	};
}

function alignmentStats(pairs: AlignedParagraphPair[]): {
	emptySourcePairs: number;
	emptyTargetPairs: number;
	multiSourcePairs: number;
	multiTargetPairs: number;
} {
	return pairs.reduce(
		(acc, [sourceParas, targetParas]) => ({
			emptySourcePairs:
				acc.emptySourcePairs + (sourceParas.length === 0 ? 1 : 0),
			emptyTargetPairs:
				acc.emptyTargetPairs + (targetParas.length === 0 ? 1 : 0),
			multiSourcePairs: acc.multiSourcePairs + (sourceParas.length > 1 ? 1 : 0),
			multiTargetPairs: acc.multiTargetPairs + (targetParas.length > 1 ? 1 : 0),
		}),
		{
			emptySourcePairs: 0,
			emptyTargetPairs: 0,
			multiSourcePairs: 0,
			multiTargetPairs: 0,
		},
	);
}

function sectionMatchWarnings(
	sourceSection: EpubSectionContent,
	targetSection: EpubSectionContent | undefined,
): string[] {
	if (targetSection == null) {
		return ["No target section available."];
	}
	const sourceCount = paragraphs(sourceSection.text).length;
	const targetCount = paragraphs(targetSection.text).length;
	const ratio = paragraphRatio(sourceCount, targetCount);
	if (ratio > 3) {
		return [
			`Source/target paragraph count ratio is high: ${ratio.toFixed(2)}.`,
		];
	}
	return [];
}

function paragraphRatio(sourceCount: number, targetCount: number): number {
	if (sourceCount === 0 || targetCount === 0) {
		return Number.POSITIVE_INFINITY;
	}
	return (
		Math.max(sourceCount, targetCount) / Math.min(sourceCount, targetCount)
	);
}

function chapterKey(section: EpubSectionContent): string | undefined {
	for (const line of leadingLines(section)) {
		const key = chapterKeyFromLine(line);
		if (key != null) {
			return key;
		}
	}
	return undefined;
}

function leadingLines(section: EpubSectionContent): string[] {
	const lines = paragraphs(section.text)
		.slice(0, 3)
		.map((paragraph) => paragraph.trim())
		.filter((paragraph) => paragraph.length > 0);
	const firstLine = lines[0];
	const secondLine = lines[1];
	const title = section.title.trim();
	const candidates: string[] = [];
	if (firstLine != null) {
		candidates.push(firstLine);
	}
	if (firstLine != null && secondLine != null && isPartHeading(firstLine)) {
		candidates.push(secondLine);
	}
	if (title.length > 0) {
		candidates.push(title);
	}
	return candidates;
}

function isPartHeading(line: string): boolean {
	const normalized = line
		.normalize("NFKC")
		.replace(/[.:\-–—]+$/u, "")
		.trim();
	return /^(?:part|parte)\s+(?:\d{1,3}|[ivxlcdm]{1,12}|[a-z-]{3,20})$/iu.test(
		normalized,
	);
}

function chapterKeyFromLine(line: string): string | undefined {
	const normalized = line
		.normalize("NFKC")
		.replace(/[.:\-–—]+$/u, "")
		.trim();
	const arabic = normalized.match(
		/^(?:chapter|chap\.?|cap[ií]tulo)?\s*(\d{1,3})$/iu,
	);
	if (arabic?.[1] != null) {
		return `chapter:${Number(arabic[1])}`;
	}
	const roman = normalized.match(
		/^(?:chapter|chap\.?|cap[ií]tulo)?\s*([ivxlcdm]{1,12})$/iu,
	);
	if (roman?.[1] != null) {
		const value = romanToInt(roman[1]);
		if (value > 0) {
			return `chapter:${value}`;
		}
	}
	const word = normalized.match(/^chapter\s+([a-z-]{3,20})$/iu);
	if (word?.[1] != null) {
		const value = englishNumberToInt(word[1]);
		if (value > 0) {
			return `chapter:${value}`;
		}
	}
	return undefined;
}

function normalizedTitleKey(title: string): string | undefined {
	const normalized = title
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[\s\p{P}]+/gu, " ")
		.trim();
	if (
		normalized.length < 4 ||
		/^section \d+$/u.test(normalized) ||
		/^chapter \d+$/u.test(normalized) ||
		/^chapter [a-z-]+$/u.test(normalized)
	) {
		return undefined;
	}
	return normalized;
}

function englishNumberToInt(input: string): number {
	const normalized = input.toLowerCase();
	const values = new Map([
		["one", 1],
		["two", 2],
		["three", 3],
		["four", 4],
		["five", 5],
		["six", 6],
		["seven", 7],
		["eight", 8],
		["nine", 9],
		["ten", 10],
		["eleven", 11],
		["twelve", 12],
		["thirteen", 13],
		["fourteen", 14],
		["fifteen", 15],
		["sixteen", 16],
		["seventeen", 17],
		["eighteen", 18],
		["nineteen", 19],
		["twenty", 20],
	]);
	if (values.has(normalized)) {
		return values.get(normalized) ?? 0;
	}
	if (normalized.startsWith("twenty-")) {
		const ones = values.get(normalized.slice("twenty-".length));
		if (ones != null && ones < 10) {
			return 20 + ones;
		}
	}
	return 0;
}

function romanToInt(roman: string): number {
	const values = new Map([
		["I", 1],
		["V", 5],
		["X", 10],
		["L", 50],
		["C", 100],
		["D", 500],
		["M", 1000],
	]);
	let total = 0;
	let previous = 0;
	for (const char of roman.toUpperCase().split("").reverse()) {
		const value = values.get(char);
		if (value == null) {
			return 0;
		}
		if (value < previous) {
			total -= value;
		} else {
			total += value;
			previous = value;
		}
	}
	return total;
}
