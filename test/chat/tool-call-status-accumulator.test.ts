import { describe, expect, it } from "vitest";

import {
    LiveToolCallAccumulator,
    applyPatchLineCountsFromText,
    applyPatchPathFromArguments,
    applyPatchPathFromText,
    applyPatchStatusInfo,
    applyPatchTextFromArguments,
    diffLineCountsFromText,
} from "../../src/chat/tool-call-status-accumulator.js";

const patch = [
    "*** Begin Patch",
    "*** Update File: src/app.ts",
    "@@",
    "-old",
    "+new",
    "+next",
    "*** End Patch",
].join("\n");

describe("LiveToolCallAccumulator", () => {
    it("accumulates argument deltas and reports utf8 byte counts", () => {
        const accumulator = new LiveToolCallAccumulator();

        const first = accumulator.appendDelta({
            itemId: " call-1 ",
            delta: "abc",
            fallbackText: "Running tool",
        });
        const second = accumulator.appendDelta({
            itemId: "call-1",
            delta: "é",
            fallbackText: "Running tool",
        });

        expect(accumulator.isEmpty).to.equal(false);
        expect(accumulator.hasSingleItem("call-1")).to.equal(true);
        expect(first).to.include({
            itemId: "call-1",
            status: "in_progress",
            text: "Running tool",
            totalBytes: 3,
        });
        expect(second.totalBytes).to.equal(5);
        expect(accumulator.totalBytes(" call-1 ")).to.equal(5);
        expect(accumulator.get("call-1")?.argumentText).to.equal("abcé");
    });

    it("uses fallback text for non-patch tool calls and clears removed calls", () => {
        const accumulator = new LiveToolCallAccumulator();

        const snapshot = accumulator.upsert({
            itemId: "tool-1",
            tool: "search",
            arguments: { query: "meshagent" },
            fallbackText: "Searching",
        });
        const completed = accumulator.complete({
            itemId: "tool-1",
            fallbackText: "Searched",
        });

        expect(snapshot.text).to.equal("Searching");
        expect(completed?.status).to.equal("completed");
        expect(completed?.text).to.equal("Searched");
        expect(accumulator.remove("tool-1")).to.equal(true);
        expect(accumulator.isEmpty).to.equal(true);
        expect(accumulator.complete({ itemId: "tool-1" })).to.equal(undefined);
    });

    it("summarizes apply_patch calls with path and line counts", () => {
        const accumulator = new LiveToolCallAccumulator();

        const inProgress = accumulator.upsert({
            itemId: "patch-1",
            tool: "apply_patch",
            arguments: { patch },
            fallbackText: "Applying",
        });
        const completed = accumulator.complete({ itemId: "patch-1" });
        const failed = accumulator.complete({ itemId: "patch-1", status: "failed" });
        const cancelled = accumulator.complete({ itemId: "patch-1", status: "cancelled" });

        expect(inProgress).to.include({
            text: "Editing src/app.ts",
            linesAdded: 2,
            linesRemoved: 1,
        });
        expect(completed?.text).to.equal("Edited src/app.ts");
        expect(failed?.text).to.equal("Attempted to patch src/app.ts");
        expect(cancelled?.text).to.equal("Patch cancelled: src/app.ts");
    });

    it("detects patch status from streaming deltas without tool metadata", () => {
        const accumulator = new LiveToolCallAccumulator();

        const snapshot = accumulator.appendDelta({
            itemId: "streamed-patch",
            delta: patch,
            fallbackText: "Working",
        });

        expect(snapshot.text).to.equal("Editing src/app.ts");
        expect(snapshot.linesAdded).to.equal(2);
        expect(snapshot.linesRemoved).to.equal(1);
    });

    it("treats diff tools with diff arguments as patch calls", () => {
        const accumulator = new LiveToolCallAccumulator();

        const snapshot = accumulator.upsert({
            itemId: "diff-1",
            tool: "diff.apply",
            arguments: {
                diff: [
                    "--- a/src/app.ts",
                    "+++ b/src/app.ts",
                    "@@",
                    "-old",
                    "+new",
                ].join("\n"),
            },
            fallbackText: "Diffing",
        });

        expect(snapshot.text).to.equal("Editing src/app.ts");
        expect(snapshot.linesAdded).to.equal(1);
        expect(snapshot.linesRemoved).to.equal(1);
    });
});

describe("patch status helpers", () => {
    function chain(key: string, depth: number, leaf: unknown = null): Record<string, unknown> {
        let value = leaf;
        for (let i = 0; i < depth; i++) value = { [key]: value };
        return value as Record<string, unknown>;
    }

    it("does not repeatedly traverse null-leaf preferred children", () => {
        for (const [key, search] of [["patch", applyPatchTextFromArguments], ["operation", applyPatchPathFromArguments]] as const) {
            let visits = 0;
            let value: unknown = null;
            for (let i = 0; i < 16; i++) {
                value = new Proxy({ [key]: value }, {
                    ownKeys(target) {
                        visits++;
                        return Reflect.ownKeys(target);
                    },
                });
            }
            expect(search(value)).to.equal(undefined);
            expect(visits).to.be.lessThan(200);
        }
    });

    it("bounds depth through every argument shape", () => {
        for (const key of ["patch", "input", "diff", "other"]) {
            expect(applyPatchTextFromArguments(chain(key, 64, " text "))).to.equal(" text ");
            expect(applyPatchTextFromArguments(chain(key, 65, "text"))).to.equal(undefined);
            expect(applyPatchTextFromArguments(chain(key, 10000))).to.equal(undefined);
        }
        expect(applyPatchPathFromArguments(chain("operation", 64, { path: " x " }))).to.equal("x");
        expect(applyPatchPathFromArguments(chain("operation", 65, { path: "x" }))).to.equal(undefined);
        expect(applyPatchTextFromArguments({ patch: chain("patch", 63, {}), input: "valid" })).to.equal("valid");
        expect(applyPatchPathFromArguments({ operation: chain("operation", 63, {}), fallback: { path: "valid" } })).to.equal("valid");
        let lists: unknown = "text";
        for (let i = 0; i < 10000; i++) lists = [lists];
        expect(applyPatchTextFromArguments(lists)).to.equal(undefined);
        expect(applyPatchPathFromArguments(lists)).to.equal(undefined);
    });

    it("bounds wide maps and lists without eagerly reading all values", () => {
        let reads = 0;
        const values = Object.fromEntries(Array.from({ length: 10000 }, (_, i) => [`key${i}`, null]));
        const wide = new Proxy({ ...values, last: "hidden" }, {
            get(target, key, receiver) {
                reads++;
                return Reflect.get(target, key, receiver);
            },
        });
        expect(applyPatchTextFromArguments(wide)).to.equal(undefined);
        expect(reads).to.be.lessThan(5000);
        reads = 0;
        expect(applyPatchPathFromArguments(wide)).to.equal(undefined);
        expect(reads).to.be.lessThan(5000);
        const list = [...Array(10000).fill(null), "hidden"];
        expect(applyPatchTextFromArguments(list)).to.equal(undefined);
        expect(applyPatchPathFromArguments([...list, { path: "hidden" }])).to.equal(undefined);
        expect(applyPatchTextFromArguments({ patch: list, input: "hidden" })).to.equal(undefined);
    });

    it("does not revisit cycles or aliased subtrees", () => {
        const cycle: Record<string, unknown> = {};
        cycle.patch = cycle;
        cycle.operation = cycle;
        expect(applyPatchTextFromArguments(cycle)).to.equal(undefined);
        expect(applyPatchPathFromArguments(cycle)).to.equal(undefined);
        const list: unknown[] = [];
        list.push(list);
        expect(applyPatchTextFromArguments(list)).to.equal(undefined);
        let reads = 0;
        let shared: unknown = null;
        for (let i = 0; i < 30; i++) {
            shared = new Proxy({ patch: shared, input: shared }, {
                get(target, key, receiver) {
                    reads++;
                    return Reflect.get(target, key, receiver);
                },
            });
        }
        expect(applyPatchTextFromArguments(shared)).to.equal(undefined);
        expect(reads).to.be.lessThan(200);
    });

    it("preserves priority and recovers after an oversized message", () => {
        expect(applyPatchTextFromArguments({ diff: "diff", input: "input", patch: " patch " })).to.equal(" patch ");
        expect(applyPatchTextFromArguments({ other: [null, " fallback "] })).to.equal(" fallback ");
        expect(applyPatchPathFromArguments({ path: " direct ", operation: { path: "nested" } })).to.equal("direct");
        expect(applyPatchPathFromArguments({ other: { path: "fallback" }, operation: { path: "nested" } })).to.equal("nested");
        expect(applyPatchPathFromArguments("bare string")).to.equal(undefined);
        expect(applyPatchStatusInfo({
            arguments: { path: "explicit", patch },
            deltaText: "*** Update File: streamed\n@@\n+one\n+two",
        })).to.deep.equal({ path: "explicit", counts: { added: 2, removed: 0 } });
        const accumulator = new LiveToolCallAccumulator();
        expect(accumulator.upsert({ itemId: "one", tool: "apply_patch", arguments: chain("patch", 10000) }).text).to.equal("Applying patch");
        expect(accumulator.upsert({ itemId: "one", tool: "apply_patch", arguments: { patch } }).text).to.equal("Editing src/app.ts");
    });

    it("finds patch text and paths recursively in arguments", () => {
        expect(applyPatchTextFromArguments({ nested: [{ input: patch }] })).to.equal(patch);
        expect(applyPatchPathFromArguments({ operation: { path: " src/app.ts " } })).to.equal("src/app.ts");
        expect(applyPatchPathFromText(patch)).to.equal("src/app.ts");
    });

    it("counts diff lines without counting file headers", () => {
        const diff = [
            "--- a/src/app.ts",
            "+++ b/src/app.ts",
            "@@",
            "-old",
            "+new",
            "+next",
        ].join("\n");

        expect(diffLineCountsFromText(diff)).to.deep.equal({ added: 2, removed: 1 });
        expect(applyPatchLineCountsFromText(diff)).to.deep.equal({ added: 2, removed: 1 });
        expect(applyPatchLineCountsFromText("plain text")).to.equal(undefined);
    });

    it("returns patch status info from either arguments or deltas", () => {
        expect(applyPatchStatusInfo({ arguments: { patch } })).to.deep.equal({
            path: "src/app.ts",
            counts: { added: 2, removed: 1 },
        });
        expect(applyPatchStatusInfo({ deltaText: patch })).to.deep.equal({
            path: "src/app.ts",
            counts: { added: 2, removed: 1 },
        });
        expect(applyPatchStatusInfo({ arguments: { value: "plain text" } })).to.equal(undefined);
    });
});
