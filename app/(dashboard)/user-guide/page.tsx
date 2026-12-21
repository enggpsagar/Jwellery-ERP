import { readFileSync } from "node:fs"
import path from "node:path"
import type { Metadata } from "next"

import { MarkdownDocument, markdownHeadings, parseMarkdown } from "@/lib/markdown-lite"
import { Card, CardContent } from "@/components/ui/card"

export const metadata: Metadata = {
  title: "User Guide",
}

/**
 * The Store Owner's Guide, shown in the app. docs/USER-GUIDE.md is the one
 * source — edit the file and this page follows on the next deploy. The file
 * is shipped with this route by `outputFileTracingIncludes` in
 * next.config.mjs. Artisans are kept out by middleware (they only reach My
 * Jobs, Profile and Contact & FAQ).
 */
const blocks = parseMarkdown(readFileSync(path.join(process.cwd(), "docs", "USER-GUIDE.md"), "utf8"))
const sections = markdownHeadings(blocks, 2)

export default function UserGuidePage() {
  return (
    <div className="mx-auto w-full max-w-4xl space-y-4">
      <Card>
        <CardContent className="space-y-2 py-4">
          <p className="text-sm font-semibold">In this guide</p>
          <ol className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {sections.map((section) => (
              <li key={section.id}>
                <a
                  href={`#${section.id}`}
                  className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  {section.text}
                </a>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="py-6">
          <MarkdownDocument blocks={blocks} />
        </CardContent>
      </Card>
    </div>
  )
}
