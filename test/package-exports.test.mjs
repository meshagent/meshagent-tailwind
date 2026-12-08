import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function bundle(contents) {
    const result = await build({
        absWorkingDir: root,
        stdin: { contents, resolveDir: root, sourcefile: "consumer.js" },
        bundle: true,
        write: false,
        metafile: true,
        platform: "browser",
        format: "esm",
        define: { "process.env.NODE_ENV": '"production"' },
    });

    return result.metafile;
}

test("chat and highlighting ship JavaScript and declarations for each entry", async () => {
    const manifest = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
    for (const subpath of ["./chat", "./syntax-highlighting"]) {
        const entry = manifest.exports[subpath];
        assert.ok(entry);

        for (const target of Object.values(entry)) {
            await access(resolve(root, target));
        }
    }

    await access(resolve(root, "dist/cjs/chat/index.d.ts"));
});

for (const [format, contents] of [
    ["esm", 'export * from "@meshagent/meshagent-tailwind/chat";'],
    ["cjs", 'module.exports = require("@meshagent/meshagent-tailwind/chat");'],
]) {
    test(`the ${format} chat entry excludes meetings, LiveKit, and highlighters`, async () => {
        const metadata = await bundle(contents);
        const inputs = Object.keys(metadata.inputs);
        const output = Object.values(metadata.outputs)[0];

        assert.ok(inputs.includes(`dist/${format}/chat/index.js`));
        assert.deepEqual(
            inputs.filter((name) => /(?:^|\/)meetings\/|livekit|(?:^|\/)(?:react-syntax-highlighter|refractor)\//i.test(name)),
            [],
        );

        if (format === "esm") {
            for (const name of [
                "AgentThreadProvider",
                "AgentThreadFeed",
                "AgentThreadInput",
                "useAgentThreadFeedState",
                "useAgentThreadStatus",
                "ChatFeedWidget",
                "ChatInput",
                "ComposerActionButton",
                "PortalContainerProvider",
                "SyntaxHighlightingProvider",
            ]) {
                assert.ok(output.exports.includes(name), `Missing chat export: ${name}`);
            }
        }
    });
}

test("root and chat imports share the agent-thread module", async () => {
    const metadata = await bundle(`
    export { AgentThreadProvider, MeetingView } from "@meshagent/meshagent-tailwind";
    export { AgentThreadProvider as ChatProvider } from "@meshagent/meshagent-tailwind/chat";
  `);
    const inputs = Object.keys(metadata.inputs);
    const output = Object.values(metadata.outputs)[0];

    assert.deepEqual(
        inputs.filter((name) => /\/chat\/agent-thread\.js$/.test(name)),
        ["dist/esm/chat/agent-thread.js"],
    );
    assert.ok(output.exports.includes("AgentThreadProvider"));
    assert.ok(output.exports.includes("ChatProvider"));
    assert.ok(output.exports.includes("MeetingView"));
});

test("explicitly importing the Prism adapter includes the highlighter", async () => {
    const metadata = await bundle('export { PrismSyntaxHighlighter } from "@meshagent/meshagent-tailwind/syntax-highlighting";');
    assert.ok(Object.keys(metadata.inputs).some((name) => /(?:^|\/)refractor\//.test(name)));
});
