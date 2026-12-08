const esbuild = require("esbuild");
const alias      = require("esbuild-plugin-alias");
const fs         = require("fs/promises");
const path       = require("path");

const options = {
    entryPoints: ["src/**/*.ts", "src/**/*.tsx"],
    outbase: "src",
    bundle: false,
    platform: "neutral",
    loader: {
        '.ts': 'ts',
        '.tsx': 'tsx',
        '.css': 'css',
    },
    resolveExtensions: [ '.tsx', '.ts', '.js', '.jsx', '.json' ],
    tsconfig: "tsconfig.json",
    plugins: [
        alias({
            "@": path.resolve(__dirname, "src"),
        }),
    ],
};

Promise.all([
    esbuild.build({
        ...options,
        outdir: "dist/esm",
        format: "esm",
    }),
    esbuild.build({
        ...options,
        outdir: "dist/cjs",
        format: "cjs",
    }).then(() =>
        // Streamdown ships ESM only. Bundle it for the CommonJS entry and share React with the app.
        esbuild.build({
            entryPoints: ["src/chat/streaming-markdown.ts"],
            outfile: "dist/cjs/chat/streaming-markdown.js",
            bundle: true,
            format: "cjs",
            platform: "browser",
            external: ["react", "react-dom"],
        }),
    ),
]).then(async () => {
    await fs.mkdir("dist/cjs", { recursive: true });
    await fs.writeFile("dist/cjs/package.json", '{"type":"commonjs"}\n');
}).catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
