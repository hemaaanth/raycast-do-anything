import { displayValue, scalar, scheduleText } from "./format";
import { displayText, link, nodes } from "./values";

const paymentWord = /\b(?:fees?|charges?|charged|pays?|paid)\b/i;

// This heuristic hides common receipt labels. It cannot identify every way to describe a charge.
export function isBillingLine(line: string) {
  const plain = line
    .replace(/\]\(https:\/\/[^)]*\)/gi, "]")
    .normalize("NFKC")
    .replace(/[\p{Cf}*_~`\\]/gu, "");
  const words = plain.replace(/[^a-z0-9]+/gi, " ").trim();
  const amount = /\p{Sc}|\bUSD\b/iu.test(plain);
  return (
    /\b(?:reported ?cost(?: ?micros)?|(?:exact|estimated|maximum|confirmed|monid) price|(?:reported|actual|final|monid) charges?)\b/i.test(
      words,
    ) ||
    /\b(?:receipt|charged|cap sent|max ?cost|billing|run ?id)\b/i.test(words) ||
    /^(?:price|cost|charges?|fees?|pays?|paid|cap)(?:$| (?:free|not reported|\d))/i.test(words) ||
    (amount && (paymentWord.test(words) || /\b(?:price|cost|total(?! raised)|cap|monid)\b/i.test(words))) ||
    (amount && /^(?:usd )?\d[\d ]*(?: usd)?$/i.test(words))
  );
}

// Only emit link syntax ourselves. In particular an unmatched '[' or '<'
// must never start a reference, HTML tag or link across line boundaries.
function literal(value: string) {
  return value
    .replace(
      /\b(?:[a-z][\w+.-]{0,31}:\/\/|(?:mailto|data|javascript|vbscript|file|raycast):)[^\s<>[\]]+/gi,
      (url) => link(url) || "",
    )
    .replace(/[&<>[\]\\]/g, (c) => "&#" + c.charCodeAt(0) + ";");
}

function inline(line: string) {
  // Keep simple HTTPS links, images and autolinks. Drop HTML and reference
  // definitions. All other syntax falls back to non-interactive text.
  if (/^\s*\[[^\]]+\]:/.test(line)) return "";
  let result = "",
    start = 0;
  for (const match of line.matchAll(/(!?)\[([^[\]<>]*)\]\(([^()<>]*)\)|<([^<>]*)>/g)) {
    result += literal(line.slice(start, match.index));
    const [, image, label, destination, angle] = match;
    const target = destination ?? angle;
    const url = /^https:\/\/[^\s\\()[\]]+$/i.test(target) && link(target);
    if (url) {
      const href = url.replaceAll("&", "&amp;");
      result += angle !== undefined ? "<" + href + ">" : image + "[" + literal(label) + "](" + href + ")";
    } else if (label) result += literal(label);
    else if (angle && /^\s/.test(angle)) result += literal(match[0]);
    start = match.index + match[0].length;
  }
  return result + literal(line.slice(start));
}

// Wide tables overflow the native pane. Preserve their cells as labeled lines.
function narrowTables(markdown: string) {
  const lines = markdown.split(/\r\n?|\n/);
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((s) => s.trim());
  const result: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const headers = cells(lines[i]);
    if (
      headers.length < 4 ||
      !lines[i + 1]?.includes("|") ||
      !cells(lines[i + 1]).every((cell) => /^:?-+:?$/.test(cell))
    ) {
      result.push(lines[i]);
      continue;
    }
    i++;
    while (lines[i + 1]?.includes("|")) {
      const row = cells(lines[++i]);
      result.push(
        ...row.flatMap((value, index) => (value ? ["- **" + (headers[index] || "Value") + "** " + value] : [])),
        "",
      );
    }
  }
  return result.join("\n");
}

const amountNotice = "_These amounts don’t indicate what Monid charged._";

export function sanitizeMarkdown(markdown: string) {
  const lines = narrowTables(markdown)
    .split(/\r\n?|\n/)
    .map(inline)
    .filter((line) => !isBillingLine(line));
  const needsNotice = lines.some((line) => {
    const visible = line
      .replace(/https:\/\/[^\s)]+/gi, "")
      .normalize("NFKC")
      .replace(/[\p{Cf}*_~`]/gu, "");
    return (
      (paymentWord.test(visible) || /\b(?:costs?|billed|spent)\b/i.test(visible)) &&
      /(?:\p{Sc}|\bUSD\b)[\s+.,-]*\p{Nd}/iu.test(visible)
    );
  });
  const body = lines.join("\n").trimEnd();
  return needsNotice ? body + "\n\n---\n\n" + amountNotice : body;
}

// Format contiguous prose together so inline code may span multiple lines.
function mapProse(markdown: string, transform: (prose: string) => string) {
  const lines = markdown.split("\n");
  const result: string[] = [];
  let fence = "";
  let start = 0;
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (!fence && !marker && !/^(?: {4}|\t)/.test(line)) continue;
    if (start < index) result.push(transform(lines.slice(start, index).join("\n")));
    if (!fence) fence = marker ?? "";
    else if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
    result.push(line);
    start = index + 1;
  }
  if (start < lines.length) result.push(transform(lines.slice(start).join("\n")));
  return result.join("\n");
}

export function displayMarkdown(markdown: string) {
  return mapProse(markdown, (text) => displayText(text, true));
}

// Match whole words and signed numbers. Keep units and other symbols significant.
function phraseKey(value: string) {
  return (
    value.toLowerCase().match(/[+−-]?(?:\p{N}+(?:[.,:]\p{N}+)*|[.,]\p{N}+)|[\p{L}\p{M}]+|[^\s*.,:]/gu) ?? []
  ).join(" ");
}

export function paneMarkdown(body: string, labels: { title: string; text: string }[]) {
  const markdown = displayMarkdown(sanitizeMarkdown(prose(body)));
  // Leave code, tables and blocks with a monetary notice intact.
  if (!labels.length || /[`|\p{Sc}]|~~~|\bUSD\b|^(?: {4}|\t)/imu.test(markdown)) return markdown;
  const lines = markdown.split("\n");
  const headline = lines.findIndex((line) => line.trim());
  // Keep the whole measurement in order. A repeated reading can omit its unit.
  const facts = new Set<string>();
  for (const { title, text } of labels) {
    const reading = text.replace(/(?<=\d)\s*(?:°[CF]?|%|km\/h|m\/s|mph|mm|cm|km)$/iu, "");
    for (const value of [text, reading]) {
      facts.add(phraseKey(title + " " + value));
      facts.add(phraseKey(value));
    }
  }
  facts.delete("");
  return lines
    .filter((line, index) => {
      if (index <= headline || !line.trim()) return true;
      const content = line.replace(/^\s*[-*•] +/, "");
      if (facts.has(phraseKey(content))) return false;
      return content.split(/,\s+| · /).some((phrase) => !facts.has(phraseKey(phrase)));
    })
    .join("\n")
    .trimEnd();
}

function prose(raw: unknown) {
  const value = scalar(raw);
  const candidate = value.replace(/^```(?:json)?\s*|\s*```$/gi, "");
  if (/^[{[]/.test(candidate)) {
    try {
      const data = JSON.parse(candidate);
      const rows = Array.isArray(data) ? data : [data];
      return rows
        .slice(0, 12)
        .map((item) =>
          item && typeof item === "object"
            ? Object.entries(item)
                .flatMap(([key, v]) => (scalar(v) ? ["- **" + key.replaceAll("_", " ") + "** " + scalar(v)] : []))
                .join("\n")
            : scalar(item),
        )
        .join("\n\n");
    } catch {
      // Ordinary Markdown such as a link can also start with a bracket.
    }
  }
  return value;
}

function inlineText(value: unknown) {
  return displayValue(value)
    .replace(/[\r\n[\]<>]/g, " ")
    .trim();
}

function short(value: string, limit: number) {
  const chars = Array.from(value);
  return chars.length > limit
    ? chars
        .slice(0, limit - 1)
        .join("")
        .trimEnd() + "…"
    : value;
}

function newsAge(value: unknown) {
  const raw = scalar(value);
  if (!/^\d{4}-\d{2}-\d{2}/.test(raw)) return "";
  const days = Math.floor((Date.now() - Date.parse(raw)) / 86400000);
  if (!Number.isFinite(days) || days < 0) return "";
  return days === 0 ? "today" : days + "d";
}

export interface DetailLink {
  title: string;
  url: string;
}

// Match a link at the start of a list item with an optional plain source.
// Keep the original destination for the browser, before Markdown escapes it.
const listLink =
  /^ {0,3}(?:[-*+•]|\d{1,9}[.)])[ \t]+(\*\*|__|\*|_)?\[([^[\]<>]+)\]\((https?:\/\/(?:[^\s\\()[\]<>]|\([^\s\\()[\]<>]*\))+)\)\1([^[\]<>]*)$/i;

function numberLinks(body: string, links: DetailLink[]) {
  return mapProse(body, (text) =>
    text
      .split("\n")
      .map((line) => {
        const match = listLink.exec(line);
        if (!match) return line;
        const [, , label, target, tail] = match;
        const url = link(target, { allowHttp: true });
        const title = displayText(label).trim();
        if (!url || !title) return line;
        const suffix = tail.replace(/^\s*[·|]\s*(.+)$/, " ($1)");
        const row = links.length + 1 + ". " + title + suffix;
        if (isBillingLine(title) || isBillingLine(inline(row))) return "";
        links.push({ title: short(title, 64), url });
        return row;
      })
      .join("\n"),
  );
}

// Navigation has no image slot. Move a leading Markdown logo into a native
// metadata label, where Raycast can tint it for the current appearance.
export function detailContent(props: Record<string, unknown>) {
  const sections: string[] = [];
  const title = inlineText(props.title);
  let body = prose(props.markdown);
  const leading = /^(?:#{1,6}\s+)?!\[[^\]]*\]\((https:\/\/[^()\s]+)\)\s*/i.exec(body);
  const logo = link(props.logo) || link(leading?.[1]);
  if (leading && logo) body = body.slice(leading[0].length);
  const lines = body.split("\n");
  const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(lines[0])?.[1] ?? (leading ? lines[0] : "");
  if (heading && heading.replaceAll("**", "").trim().toLowerCase() === title.toLowerCase()) lines.shift();
  if (title && logo) sections.push("# " + title);
  sections.push(scheduleText(lines.join("\n").trim(), title));
  const news: string[] = [];
  for (const { typeName, props: article } of nodes(props.news)) {
    const url = link(article.url, { allowHttp: true });
    const label = inlineText(article.text);
    if (typeName !== "Link" || !url || !label || isBillingLine(label)) continue;
    const source = inlineText(article.title);
    const target = new URL(url).href.replaceAll("(", "%28").replaceAll(")", "%29");
    const suffix = [source !== label ? short(source, 16) : "", newsAge(article.date)].filter(Boolean).join(", ");
    news.push(
      "- [" +
        short(label, Math.max(20, 44 - suffix.length)) +
        "](" +
        target +
        ")" +
        (suffix ? " (" + suffix + ")" : ""),
    );
  }
  if (news.length) sections.push("## News\n\n" + news.join("\n"));
  const source = sections.filter(Boolean).join("\n\n");
  const links: DetailLink[] = [];
  const markdown = sanitizeMarkdown(numberLinks(source, links));
  const copy = links.length ? sanitizeMarkdown(source) : markdown;
  return { markdown, copy, links, logo, news: news.length > 0 };
}

// CommonMark collapses blank lines. Use empty paragraphs only for display.
export function withBottomSpace(body: string, news = false) {
  if (!news && body.length < 280 && body.split("\n").length < 10 && !body.includes(amountNotice)) return body;
  return body + "\n\n\u200b".repeat(3);
}
