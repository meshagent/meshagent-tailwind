import { createContext, useContext } from "react";
import type { ComponentType, ReactElement, ReactNode } from "react";

export interface SyntaxHighlighterProps {
    code: string;
    language: string;
    variant: "message" | "file";
}

const SyntaxHighlightingContext = createContext<ComponentType<SyntaxHighlighterProps> | null>(null);

export function SyntaxHighlightingProvider({
    highlighter,
    children,
}: {
    highlighter: ComponentType<SyntaxHighlighterProps>;
    children: ReactNode;
}): ReactElement {
    return (
        <SyntaxHighlightingContext.Provider value={highlighter}>
            {children}
        </SyntaxHighlightingContext.Provider>
    );
}

export function useSyntaxHighlighter(): ComponentType<SyntaxHighlighterProps> | null {
    return useContext(SyntaxHighlightingContext);
}
