export type MarkdownBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list_item"; bullet: string; text: string }
  | { type: "blockquote"; text: string }
  | { type: "code"; language: string; code: string; unclosed?: boolean }
  | { type: "table"; headers: string[]; rows: string[][] };

function wrapText(text: string, maxWidth: number): string[] {
  const width = Math.max(16, maxWidth);
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    if (!word) continue;
    if (!current) {
      if (word.length <= width) {
        current = word;
      } else {
        for (let i = 0; i < word.length; i += width) {
          lines.push(word.slice(i, i + width));
        }
      }
      continue;
    }

    if (current.length + 1 + word.length <= width) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      if (word.length <= width) {
        current = word;
      } else {
        current = "";
        for (let i = 0; i < word.length; i += width) {
          const chunk = word.slice(i, i + width);
          if (i + width < word.length) {
            lines.push(chunk);
          } else {
            current = chunk;
          }
        }
      }
    }
  }

  if (current) {
    lines.push(current);
  }
  return lines.length ? lines : [""];
}

function parseTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  return /^\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/.test(trimmed);
}

export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (supports partial/unclosed blocks during streaming)
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_+-]*)/);
    if (fenceMatch) {
      const language = fenceMatch[1] || "text";
      const codeLines: string[] = [];
      i++;
      let closed = false;
      while (i < lines.length) {
        if (lines[i].trim().startsWith("```")) {
          closed = true;
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      blocks.push({
        type: "code",
        language,
        code: codeLines.join("\n"),
        unclosed: !closed
      });
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: headingMatch[1].length,
        text: headingMatch[2]
      });
      i++;
      continue;
    }

    // Table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = parseTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim() !== "") {
        rows.push(parseTableRow(lines[i]));
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "blockquote", text: quoteLines.join(" ") });
      continue;
    }

    // List item
    const listMatch = line.match(/^\s*([-*+]|\d+\.)\s+(.+)$/);
    if (listMatch) {
      blocks.push({
        type: "list_item",
        bullet: listMatch[1].endsWith(".") ? listMatch[1] : "•",
        text: listMatch[2]
      });
      i++;
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        cur.startsWith("```") ||
        /^#{1,6}\s+/.test(cur) ||
        cur.startsWith(">") ||
        /^\s*([-*+]|\d+\.)\s+/.test(lines[i])
      ) {
        break;
      }
      paraLines.push(cur);
      i++;
    }
    blocks.push({ type: "paragraph", text: paraLines.join(" ") });
  }

  return blocks;
}

export function renderMarkdownToLines(markdown: string, width: number = 80): string[] {
  const safeWidth = Math.max(24, width);
  const blocks = parseMarkdownBlocks(markdown);
  const output: string[] = [];

  for (const block of blocks) {
    switch (block.type) {
      case "heading": {
        const prefix = "#".repeat(Math.min(3, block.level));
        output.push(`${prefix} ${block.text}`);
        break;
      }
      case "paragraph": {
        output.push(...wrapText(block.text, safeWidth));
        break;
      }
      case "list_item": {
        const wrapped = wrapText(block.text, safeWidth - 4);
        wrapped.forEach((line, idx) => {
          output.push(idx === 0 ? `  ${block.bullet} ${line}` : `    ${line}`);
        });
        break;
      }
      case "blockquote": {
        const wrapped = wrapText(block.text, safeWidth - 4);
        for (const line of wrapped) {
          output.push(`  │ ${line}`);
        }
        break;
      }
      case "code": {
        output.push(`  ┌─ ${block.language}${block.unclosed ? " (streaming)" : ""}`);
        for (const codeLine of block.code.split("\n")) {
          output.push(`  │ ${codeLine}`);
        }
        output.push("  └─");
        break;
      }
      case "table": {
        if (safeWidth < 55) {
          // Narrow-terminal card fallback
          for (const row of block.rows) {
            const pairs = block.headers.map((h, idx) => `${h}: ${row[idx] ?? ""}`);
            output.push(`  • ${pairs.join(" | ")}`);
          }
        } else {
          const colWidths = block.headers.map((h, idx) =>
            Math.max(
              h.length,
              ...block.rows.map((r) => (r[idx] ?? "").length)
            )
          );
          const formatRow = (cells: string[]) =>
            "  " +
            cells
              .map((c, idx) => (c ?? "").padEnd(colWidths[idx] || 1))
              .join(" | ");
          output.push(formatRow(block.headers));
          output.push("  " + colWidths.map((w) => "-".repeat(w)).join("-+-"));
          for (const row of block.rows) {
            output.push(formatRow(row));
          }
        }
        break;
      }
    }
  }

  return output;
}
