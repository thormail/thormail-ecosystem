/** Text helpers that turn the body of a message into what the Telegram Bot API accepts. */

const ALLOWED_HTML_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'a', 'code', 'pre']);

/** Detects if the text contains HTML tags. Used to switch from Markdown to HTML mode when needed. */
export function containsHtmlTags(text: string | undefined): boolean {
    if (!text) return false;
    const htmlTagPattern =
        /<\/?(?:b|strong|i|em|u|ins|s|strike|del|a|code|pre|p|div|span|br|h[1-6]|ul|ol|li|blockquote|img|script|style)(?:\s[^>]*)?\/?>/i;
    return htmlTagPattern.test(text);
}

/** Escapes the three characters that Telegram HTML mode treats as markup. */
export function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Keeps only the tags that Telegram supports (b, strong, i, em, u, ins, s, strike, del, a, code, pre).
 * Block elements become new lines and the other tags are removed, keeping their content.
 */
export function sanitizeHtml(html: string | undefined): string {
    if (!html) return '';

    let sanitized = html.replace(/<br\s*\/?>/gi, '\n');
    sanitized = sanitized.replace(/<\/?(div|p|h[1-6]|li|ul|ol|blockquote)[^>]*>/gi, '\n');
    sanitized = sanitized.replace(/<(\/?)(\w+)([^>]*)>/g, (match: string, _close: string, tag: string) =>
        ALLOWED_HTML_TAGS.has(tag.toLowerCase()) ? match : ''
    );
    sanitized = sanitized.replace(/\n{3,}/g, '\n\n');
    return sanitized.trim();
}

/** Escapes the characters that must be escaped with `\` in MarkdownV2. */
export function escapeMarkdownV2(text: string | undefined): string {
    if (!text) return '';
    return text.replace(/([_*[\]()~`>#+\-=|{}.!\\])/g, '\\$1');
}

/** Inside code and pre entities only ` and \ must be escaped. */
function escapeMarkdownV2InCode(text: string): string {
    return text.replace(/([`\\])/g, '\\$1');
}

/** Inside the (...) part of an inline link only ) and \ must be escaped. */
function escapeMarkdownV2InLink(url: string): string {
    return url.replace(/([)\\])/g, '\\$1');
}

interface Marker {
    text: string;
    placeholder: string;
}

/**
 * Converts standard Markdown to Telegram MarkdownV2: formatting is kept, and every other special
 * character is escaped. Supports bold, italic, underline, strikethrough, spoiler, code, links and quotes.
 */
export function sanitizeMarkdown(markdown: string | undefined): string {
    if (!markdown) return '';

    let result = markdown;
    const codeBlocks: string[] = [];
    const inlineCodes: string[] = [];
    const links: string[] = [];
    // Placeholders use a null character, which the escaping never touches.
    const PH = '\x00';

    result = result.replace(/```(\w*)\n?([\s\S]*?)```/g, (_match: string, lang: string, code: string) => {
        const placeholder = `${PH}CODEBLOCK${codeBlocks.length}${PH}`;
        codeBlocks.push(`\`\`\`${lang}\n${escapeMarkdownV2InCode(code.trim())}\`\`\``);
        return placeholder;
    });

    result = result.replace(/`([^`]+)`/g, (_match: string, code: string) => {
        const placeholder = `${PH}INLINECODE${inlineCodes.length}${PH}`;
        inlineCodes.push(`\`${escapeMarkdownV2InCode(code)}\``);
        return placeholder;
    });

    result = result.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match: string, text: string, url: string) => {
        const placeholder = `${PH}LINK${links.length}${PH}`;
        links.push(`[${escapeMarkdownV2(text)}](${escapeMarkdownV2InLink(url)})`);
        return placeholder;
    });

    const boldMarkers: Marker[] = [];
    const italicMarkers: Marker[] = [];
    const underlineMarkers: Marker[] = [];
    const strikeMarkers: Marker[] = [];
    const spoilerMarkers: Marker[] = [];

    result = result.replace(/\*\*([^*]+)\*\*/g, (_match: string, text: string) => {
        const placeholder = `${PH}BOLD${boldMarkers.length}${PH}`;
        boldMarkers.push({ text, placeholder });
        return placeholder;
    });

    // In Telegram MarkdownV2, _text_ is italic.
    result = result.replace(/(?<![_*])_([^_]+)_(?![_*])/g, (_match: string, text: string) => {
        const placeholder = `${PH}ITALIC${italicMarkers.length}${PH}`;
        italicMarkers.push({ text, placeholder });
        return placeholder;
    });

    result = result.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, (match: string, text: string) => {
        if (boldMarkers.some((b) => b.text === text)) return match;
        const placeholder = `${PH}ITALIC2${italicMarkers.length}${PH}`;
        italicMarkers.push({ text, placeholder });
        return placeholder;
    });

    result = result.replace(/__([^_]+)__/g, (match: string, text: string) => {
        if (boldMarkers.some((b) => match.includes(b.placeholder))) return match;
        const placeholder = `${PH}UNDERLINE${underlineMarkers.length}${PH}`;
        underlineMarkers.push({ text, placeholder });
        return placeholder;
    });

    result = result.replace(/~~([^~]+)~~/g, (_match: string, text: string) => {
        const placeholder = `${PH}STRIKE${strikeMarkers.length}${PH}`;
        strikeMarkers.push({ text, placeholder });
        return placeholder;
    });

    result = result.replace(/\|\|([^|]+)\|\|/g, (_match: string, text: string) => {
        const placeholder = `${PH}SPOILER${spoilerMarkers.length}${PH}`;
        spoilerMarkers.push({ text, placeholder });
        return placeholder;
    });

    result = result
        .split('\n')
        .map((line) => {
            if (line.trim().startsWith('>')) return '>' + escapeMarkdownV2(line.replace(/^>\s*/, ''));
            return escapeMarkdownV2(line);
        })
        .join('\n');

    // Function replacers keep "$" in the text from being read as a replacement pattern.
    const restore = (markers: Marker[], wrap: (escaped: string) => string): void => {
        for (const { text, placeholder } of markers) {
            const restored = wrap(escapeMarkdownV2(text));
            result = result.replace(placeholder, () => restored);
        }
    };
    restore(spoilerMarkers, (t) => `||${t}||`);
    restore(strikeMarkers, (t) => `~${t}~`);
    restore(underlineMarkers, (t) => `__${t}__`);
    restore(italicMarkers, (t) => `_${t}_`);
    restore(boldMarkers, (t) => `*${t}*`);

    const restoreList = (list: string[], name: string): void => {
        list.forEach((value, i) => {
            result = result.replace(`${PH}${name}${i}${PH}`, () => value);
        });
    };
    restoreList(links, 'LINK');
    restoreList(inlineCodes, 'INLINECODE');
    restoreList(codeBlocks, 'CODEBLOCK');

    return result.trim();
}
