import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { cn } from "@/lib/utils";

export function MarkdownContent({
  content,
  className,
}: {
  content: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "text-text-strong min-w-0 break-words text-sm leading-6",
        "[&_p]:my-2 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0",
        "[&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-bold",
        "[&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold",
        "[&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-base [&_h3]:font-semibold",
        "[&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5",
        "[&_li]:my-0.5 [&_strong]:font-semibold",
        "[&_a]:text-brand [&_a]:underline [&_a]:underline-offset-2",
        "[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-border-subtle [&_blockquote]:pl-3 [&_blockquote]:text-text-subtle",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _, children, ...props }) => (
            <a {...props} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
          code: ({ node: _, className: codeClassName, ...props }) => (
            <code
              className={cn(
                "font-mono text-[0.9em]",
                codeClassName
                  ? "text-text-strong"
                  : "bg-surface-subtle rounded px-1 py-0.5",
                codeClassName,
              )}
              {...props}
            />
          ),
          pre: ({ node: _, children, ...props }) => (
            <pre
              {...props}
              className="bg-surface-subtle my-3 overflow-x-auto rounded-md p-3 text-xs leading-5"
            >
              {children}
            </pre>
          ),
          table: ({ node: _, children, ...props }) => (
            <div className="my-3 overflow-x-auto">
              <table
                {...props}
                className="w-full border-collapse text-left text-xs [&_td]:border [&_td]:border-border-subtle [&_td]:px-2 [&_td]:py-1.5 [&_th]:border [&_th]:border-border-subtle [&_th]:bg-surface-subtle [&_th]:px-2 [&_th]:py-1.5 [&_th]:font-semibold"
              >
                {children}
              </table>
            </div>
          ),
          input: ({ node: _, type, checked, ...props }) =>
            type === "checkbox" ? (
              <input
                {...props}
                type="checkbox"
                checked={Boolean(checked)}
                readOnly
                aria-label="Task list item"
                className="accent-brand mr-1.5 align-middle"
              />
            ) : (
              <input {...props} type={type} />
            ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
