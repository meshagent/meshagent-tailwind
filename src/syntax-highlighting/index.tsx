import type { ReactElement } from "react";
import { Prism } from "react-syntax-highlighter";
import { oneLight } from "react-syntax-highlighter/dist/esm/styles/prism/index.js";

import type { SyntaxHighlighterProps } from "./context.js";

export { SyntaxHighlightingProvider, type SyntaxHighlighterProps } from "./context.js";

export function PrismSyntaxHighlighter({ code, language, variant }: SyntaxHighlighterProps): ReactElement {
    if (variant === "file") {
        return (
            <Prism
                language={language}
                style={oneLight}
                showLineNumbers
                wrapLongLines
                customStyle={{ margin: 0, minHeight: "100%", background: "transparent", padding: "1rem" }}
                codeTagProps={{
                    style: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" },
                }}
                lineNumberStyle={{
                    minWidth: "2.75em",
                    paddingRight: "1em",
                    color: "var(--muted-foreground)",
                    textAlign: "right",
                    userSelect: "none",
                }}
            >
                {code}
            </Prism>
        );
    }

    return (
        <Prism
            className="overflow-x-auto rounded-md border border-border"
            customStyle={{ margin: 0, padding: "0.75rem", fontSize: "0.875rem" }}
            language={language}
            style={oneLight}
        >
            {code}
        </Prism>
    );
}
