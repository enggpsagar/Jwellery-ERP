import type { ReactNode } from "react"

/**
 * A small Markdown renderer for our own documents (docs/USER-GUIDE.md) —
 * headings, paragraphs, bullet / numbered lists, tables, block quotes,
 * horizontal rules and inline **bold**, *italic* / _italic_, `code` and
 * [links](url). Renders React elements (never raw HTML), so nothing in the
 * file can inject markup. Not a general Markdown parser: add a rule here if
 * the guide starts using something else.
 */

type ListItem = { text: string; children: string[] }

export type MarkdownHeading = { level: number; text: string; id: string }

type Block =
  | { kind: "heading"; level: number; text: string; id: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: ListItem[] }
  | { kind: "table"; header: string[]; rows: string[][] }
  | { kind: "quote"; text: string }
  | { kind: "rule" }

export function headingId(text: string): string {
  return stripInline(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

function stripInline(text: string): string {
  return text.replace(/\*\*|__|`|\*|_/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
}

const splitRow = (line: string) =>
  line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim())

const isTableRule = (line: string) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line)
const LIST_ITEM = /^(\s*)([-*]|\d+\.)\s+(.*)$/

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n")
  const blocks: Block[] = []
  const usedIds = new Map<string, number>()
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const text = heading[2].trim()
      let id = headingId(text) || "section"
      const seen = usedIds.get(id) ?? 0
      usedIds.set(id, seen + 1)
      if (seen) id = `${id}-${seen}`
      blocks.push({ kind: "heading", level: heading[1].length, text, id })
      i++
      continue
    }

    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      blocks.push({ kind: "rule" })
      i++
      continue
    }

    if (line.trim().startsWith("|") && i + 1 < lines.length && isTableRule(lines[i + 1])) {
      const header = splitRow(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(splitRow(lines[i++]))
      blocks.push({ kind: "table", header, rows })
      continue
    }

    if (line.trimStart().startsWith(">")) {
      const quoted: string[] = []
      while (i < lines.length && lines[i].trimStart().startsWith(">")) {
        quoted.push(lines[i].trimStart().replace(/^>\s?/, ""))
        i++
      }
      blocks.push({ kind: "quote", text: quoted.join(" ") })
      continue
    }

    const item = LIST_ITEM.exec(line)
    if (item) {
      const ordered = /\d/.test(item[2])
      const baseIndent = item[1].length
      const items: ListItem[] = []
      let inChild = false
      while (i < lines.length) {
        const next = LIST_ITEM.exec(lines[i])
        const last = items[items.length - 1]
        if (next && next[1].length > baseIndent && last) {
          // One level of nesting: an indented item belongs to the item above.
          last.children.push(next[3])
          inChild = true
          i++
        } else if (next && /\d/.test(next[2]) === ordered) {
          items.push({ text: next[3], children: [] })
          inChild = false
          i++
        } else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && last) {
          // Continuation line of the item (or nested item) above.
          if (inChild) last.children[last.children.length - 1] += ` ${lines[i].trim()}`
          else last.text += ` ${lines[i].trim()}`
          i++
        } else break
      }
      blocks.push({ kind: "list", ordered, items })
      continue
    }

    const paragraph: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6})\s/.test(lines[i]) &&
      !lines[i].trimStart().startsWith(">") &&
      !lines[i].trim().startsWith("|") &&
      !LIST_ITEM.test(lines[i]) &&
      !/^\s*(---|\*\*\*|___)\s*$/.test(lines[i])
    ) {
      paragraph.push(lines[i].trim())
      i++
    }
    blocks.push({ kind: "paragraph", text: paragraph.join(" ") })
  }

  return blocks
}

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\)|(?<![\w*])\*[^*\s][^*]*\*(?!\w)|(?<![\w_])_[^_\s][^_]*_(?![\w_]))/g

function renderInline(text: string, keyPrefix = ""): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let n = 0
  for (const match of text.matchAll(INLINE)) {
    const token = match[0]
    const start = match.index ?? 0
    if (start > last) out.push(text.slice(last, start))
    const key = `${keyPrefix}${n++}`
    if (token.startsWith("**")) {
      out.push(
        <strong key={key} className="font-semibold text-foreground">
          {renderInline(token.slice(2, -2), `${key}-`)}
        </strong>,
      )
    } else if (token.startsWith("`")) {
      out.push(
        <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
          {token.slice(1, -1)}
        </code>,
      )
    } else if (token.startsWith("[")) {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token)
      const href = link?.[2] ?? "#"
      const safe = /^(https?:|mailto:|\/|#)/.test(href) ? href : "#"
      const external = /^https?:/.test(safe)
      out.push(
        <a
          key={key}
          href={safe}
          className="text-[var(--chart-2)] underline underline-offset-2"
          {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
        >
          {link?.[1] ?? token}
        </a>,
      )
    } else {
      out.push(<em key={key}>{renderInline(token.slice(1, -1), `${key}-`)}</em>)
    }
    last = start + token.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

const HEADING_CLASS: Record<number, string> = {
  1: "text-2xl font-semibold tracking-tight",
  2: "mt-10 scroll-mt-24 border-b pb-2 text-xl font-semibold tracking-tight",
  3: "mt-8 scroll-mt-24 text-lg font-semibold",
  4: "mt-6 scroll-mt-24 text-base font-semibold",
}

export function MarkdownDocument({ blocks }: { blocks: Block[] }) {
  return (
    <div className="space-y-4 text-sm leading-relaxed text-foreground/90">
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "heading": {
            const Tag = `h${Math.min(block.level, 6)}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
            return (
              <Tag key={index} id={block.id} className={HEADING_CLASS[block.level] ?? HEADING_CLASS[4]}>
                {renderInline(block.text)}
              </Tag>
            )
          }
          case "paragraph":
            return <p key={index}>{renderInline(block.text)}</p>
          case "rule":
            return <hr key={index} className="my-6 border-border" />
          case "quote":
            return (
              <blockquote
                key={index}
                className="rounded-r-lg border-l-4 border-[var(--chart-2)] bg-muted/50 px-4 py-3"
              >
                {renderInline(block.text)}
              </blockquote>
            )
          case "list": {
            const ListTag = block.ordered ? "ol" : "ul"
            return (
              <ListTag
                key={index}
                className={`space-y-1.5 pl-5 ${block.ordered ? "list-decimal" : "list-disc"}`}
              >
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>
                    {renderInline(item.text)}
                    {item.children.length ? (
                      <ul className="mt-1.5 list-[circle] space-y-1 pl-5">
                        {item.children.map((child, childIndex) => (
                          <li key={childIndex}>{renderInline(child)}</li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ListTag>
            )
          }
          case "table":
            return (
              <div key={index} className="overflow-x-auto rounded-lg border">
                <table className="w-full text-left text-sm">
                  <thead className="bg-muted/60">
                    <tr>
                      {block.header.map((cell, cellIndex) => (
                        <th key={cellIndex} className="px-3 py-2 font-semibold">
                          {renderInline(cell)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rowIndex) => (
                      <tr key={rowIndex} className="border-t align-top">
                        {row.map((cell, cellIndex) => (
                          <td key={cellIndex} className="px-3 py-2">
                            {renderInline(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
        }
      })}
    </div>
  )
}

export function markdownHeadings(blocks: Block[], level: number): MarkdownHeading[] {
  return blocks.flatMap((block) =>
    block.kind === "heading" && block.level === level
      ? [{ level: block.level, text: stripInline(block.text), id: block.id }]
      : [],
  )
}
