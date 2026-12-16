#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
preview="$PWD/dist/workspaces-prototype"
mkdir -p "$preview"
./node_modules/.bin/esbuild ../vscode-extension/src/projects/git.ts --bundle --platform=node --outfile="$preview/discover.cjs"
project=$(node -e 'require(process.argv[1]).discoverGitProject(process.cwd()).then(project => {
  if (!project?.workspaces.some(workspace => workspace.path === project.root)) throw new Error("Primary checkout not found");
  process.stdout.write(JSON.stringify(project));
})' "$preview/discover.cjs")
./node_modules/.bin/esbuild client/workspaces-prototype.tsx --bundle --format=iife --define:previewProject="$project" --outfile="$preview/page.js"
cp client/index.html client/app.css client/workspaces-prototype.css "$preview/"
cp ../shared/webview/webview.css "$preview/"
cp ../shared/theme/tokens.css "$preview/theme.css"
cp -R ../shared/theme/fonts "$preview/"
open "$preview/index.html"
