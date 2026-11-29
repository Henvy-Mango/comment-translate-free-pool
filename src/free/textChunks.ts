import { abortErrorFromSignal } from './http';

export interface EmojiLiteralRange {
    readonly start: number;
    readonly end: number;
}

const emojiSignal = /[\p{Extended_Pictographic}\p{Regional_Indicator}]|[#*0-9][\uFE0E\uFE0F]?\u20E3/u;
const emojiAtom = '(?:\\p{Regional_Indicator}{1,2}|[#*0-9][\\uFE0E\\uFE0F]?\\u20E3|\\p{Extended_Pictographic})';
const emojiExtension = '[\\p{Grapheme_Extend}\\p{Spacing_Mark}\\p{Emoji_Modifier}]*';
const prepend = '[\\u0600-\\u0605\\u06DD\\u070F\\u0890-\\u0891\\u08E2\\u0D4E\\u{110BD}\\u{110CD}\\u{111C2}-\\u{111C3}\\u{113D1}\\u{1193F}\\u{11941}\\u{11A3A}\\u{11A84}-\\u{11A89}\\u{11D46}\\u{11F02}]*';
const fallbackPattern = new RegExp(
    `${prepend}${emojiAtom}${emojiExtension}(?:\\u200D${emojiAtom}${emojiExtension})*(?:\\u200D${emojiExtension})*`,
    'gu',
);
const prependCharacter = new RegExp(`^(?:${prepend})$`, 'u');

function extending(value: string): boolean {
    return /[\p{Grapheme_Extend}\p{Emoji_Modifier}]/u.test(value);
}

function fallbackRanges(value: string): EmojiLiteralRange[] {
    const points = Array.from(value);
    const ranges: EmojiLiteralRange[] = [];
    let start = 0;
    let offset = points[0]!.length;
    let regionalRun = /\p{Regional_Indicator}/u.test(points[0]!) ? 1 : 0;
    for (let index = 1; index < points.length; index++) {
        const current = points[index]!;
        const previous = points[index - 1]!;
        let linkedPicture = false;
        if (previous === '\u200d' && /\p{Extended_Pictographic}/u.test(current)) {
            let lookBehind = index - 2;
            while (lookBehind >= 0 && extending(points[lookBehind]!)) {
                lookBehind--;
            }
            linkedPicture = lookBehind >= 0 && /\p{Extended_Pictographic}/u.test(points[lookBehind]!);
        }
        const regional = /\p{Regional_Indicator}/u.test(current);
        const attached = extending(current)
            || /\p{Spacing_Mark}/u.test(current)
            || current === '\u200d'
            || prependCharacter.test(previous)
            || linkedPicture
            || (regional && regionalRun % 2 === 1);
        if (!attached) {
            ranges.push({ start, end: offset });
            start = offset;
        }
        regionalRun = regional ? regionalRun + 1 : 0;
        offset += current.length;
    }
    ranges.push({ start, end: offset });
    return ranges;
}

export function findEmojiLiteralRanges(text: string): EmojiLiteralRange[] {
    if (!emojiSignal.test(text)) {
        return [];
    }
    const result: EmojiLiteralRange[] = [];
    let segmenter: Intl.Segmenter | undefined;
    for (const match of text.matchAll(fallbackPattern)) {
        if (match[0].length === String.fromCodePoint(match[0].codePointAt(0)!).length) {
            result.push({ start: match.index!, end: match.index! + match[0].length });
            continue;
        }
        if (typeof Intl.Segmenter === 'function') {
            segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
        }
        const ranges = segmenter
            ? Array.from(segmenter.segment(match[0]), ({ segment, index }) => ({
                start: index,
                end: index + segment.length,
            }))
            : fallbackRanges(match[0]);
        for (const range of ranges) {
            if (emojiSignal.test(match[0].slice(range.start, range.end))) {
                result.push({ start: match.index! + range.start, end: match.index! + range.end });
            }
        }
    }
    return result;
}

const CLOSING_PUNCTUATION = /["'”’»」』）)\]}]/u;
const TITLE_OR_INITIAL = /(?:^|[\s"'“‘(])(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|[A-Z])\.$/u;
const ABBREVIATION = /(?:^|\s)(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|(?:[A-Za-z]\.)+[A-Za-z])\.$/iu;
const UNIT_START = /^(?:[yzafpnumcdhkMGTPEZYµμ]?(?:s|g|m|A|K|Hz|W|J|V|Pa|B)|min|h|mol|cd|KiB|MiB|GiB|TiB|°[CF]|%|‰)(?![\p{L}\p{N}_])/u;

function preferredBoundary(points: string[], start: number, end: number): number {
    const middle = start + Math.ceil((end - start) / 2);
    let sentence = 0;
    let word = 0;
    let early = 0;
    let terminal = '';
    let hasContent = false;
    for (let cut = start + 1; cut <= end; cut++) {
        const previous = points[cut - 1]!;
        const whitespace = /\s/u.test(previous);
        if (!whitespace) {
            hasContent = true;
        }
        if (!whitespace && !CLOSING_PUNCTUATION.test(previous)) {
            terminal = previous;
        }
        if (whitespace && (!hasContent || /\s/u.test(points[cut]!))) {
            continue;
        }
        const cjkSentence = /[。！？]/u.test(terminal) && !CLOSING_PUNCTUATION.test(points[cut]!);
        if (!whitespace && !cjkSentence) {
            continue;
        }
        const before = points.slice(Math.max(start, cut - 32), cut).join('').trimEnd();
        if (whitespace && (
            /[\u00a0\u202f]/u.test(previous)
            || TITLE_OR_INITIAL.test(before)
            || (/\d$/u.test(before) && UNIT_START.test(points.slice(cut, cut + 16).join('')))
        )) {
            continue;
        }
        const unquoted = before.replace(/["'”’»」』）)\]}]+$/u, '');
        const endsSentence = cjkSentence || (/[.!?]$/u.test(unquoted) && !ABBREVIATION.test(unquoted));
        if (cut >= middle) {
            word = cut;
            if (endsSentence) {
                sentence = cut;
            }
        } else {
            early = cut;
        }
    }
    return sentence || word || early || end;
}

export function* splitFreeTextChunks(
    text: string,
    limit: number,
    words = false,
    utf16 = false,
): Generator<string> {
    if (!Number.isInteger(limit) || limit < 1) {
        throw new RangeError('分块字符预算必须为正整数');
    }
    const points = Array.from(text);
    const spans: Array<[start: number, end: number]> = [];
    let point = 0;
    let offset = 0;
    const atomic: EmojiLiteralRange[] = [];
    for (const range of findEmojiLiteralRanges(text)) {
        const value = text.slice(range.start, range.end);
        if ((utf16 ? value.length : Array.from(value).length) > limit) {
            throw Object.assign(new RangeError('分块字符预算不足以容纳一个完整 emoji 字素'), {
                freeFailure: 'request',
            });
        }
        atomic.push(range);
    }
    for (const range of atomic.sort((a, b) => a.start - b.start)) {
        while (offset < range.start) {
            offset += points[point++]!.length;
        }
        const start = point;
        while (offset < range.end) {
            offset += points[point++]!.length;
        }
        spans.push([start, point]);
    }
    let start = 0;
    let spanIndex = 0;
    while (start < points.length) {
        let end = Math.min(points.length, start + limit);
        if (utf16) {
            end = start;
            let length = 0;
            while (end < points.length && length + points[end]!.length <= limit) {
                length += points[end++]!.length;
            }
            if (end === start) {
                throw new RangeError('分块字符预算不足以容纳一个 Unicode 码点');
            }
        }
        if (words && end < points.length) {
            end = preferredBoundary(points, start, end);
        }
        if (spans[spanIndex]?.[0] === start) {
            end = Math.max(end, spans[spanIndex]![1]);
        }
        while (spans[spanIndex] && spans[spanIndex]![1] <= end) {
            spanIndex++;
        }
        const span = spans[spanIndex];
        if (span && span[0] < end) {
            end = span[0];
        }
        yield points.slice(start, end).join('');
        start = end;
    }
}

export async function translateFreeTextChunks(
    text: string,
    limit: number,
    translate: (text: string) => Promise<string>,
    signal?: AbortSignal,
    words = true,
    options: { utf16?: boolean; splitLines?: boolean } = {},
): Promise<string> {
    let output = '';
    const lines = options.splitLines === false ? [text] : text.split(/([\r\n]+)/u);
    for (const line of lines) {
        for (const chunk of splitFreeTextChunks(line, limit, words, options.utf16)) {
            if (signal?.aborted) {
                throw abortErrorFromSignal(signal);
            }
            const content = chunk.trim();
            if (!content) {
                output += chunk;
                continue;
            }
            const prefix = chunk.slice(0, chunk.indexOf(content));
            const suffix = chunk.slice(prefix.length + content.length);
            const translated = await translate(content);
            if (signal?.aborted) {
                throw abortErrorFromSignal(signal);
            }
            output += prefix + translated + suffix;
        }
    }
    return output;
}
