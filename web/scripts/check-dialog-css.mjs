// check-dialog-css.mjs checks the production CSS that the built app loads for
// the FrostUI Sheet: the modal frame frostmarks draws for a bookmark, a
// bookmarklet and a confirmation (web/src/*Sheet.tsx). The suite's utilities
// live in node_modules, which Tailwind v4 does not scan, so
// web/src/styles/app.css names the package's source with @source. A wrong
// @source still builds and still passes the web checks: the sheet then renders
// with no backdrop and no stacking (frostmarks#53).
//
// The check reads the emitted stylesheet, not web/src, and it matches whole
// rules and declarations, so a stale build, a rule that moved to another
// selector or a value that changed fails it. It counts the rules it checked.
//
// usage: node scripts/check-dialog-css.mjs [dist-dir]   (dist by default)
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";

// sheetClass is the rule's selector. The class names are joined at run time on
// purpose: Tailwind scans every file in web/ that git does not ignore, so a
// class name written out in this file would supply its own rule to the build
// even when @source is wrong, and the check would pass itself.
const sheetClass = (...parts) => `.${parts.join("-")}`;

// The rules must be: the overlay's backdrop colour, its stacking order and the
// frame's radius. Selector and declaration come from @frostyard/frostui's
// Sheet, which web/package.json pins.
const RULES = [
  { name: "the backdrop of the sheet's overlay", selector: sheetClass("bg", "backdrop"), property: "background-color", value: "var(--backdrop)" },
  { name: "the stacking order of the sheet's overlay", selector: sheetClass("z", "50"), property: "z-index", value: "50" },
  { name: "the radius of the sheet's frame", selector: sheetClass("rounded", "xl"), property: "border-radius", value: "var(--radius-xl)" },
];

/** fail prints the problem to stderr and exits 1. */
function fail(lines) {
  for (const line of lines) console.error(line);
  process.exit(1);
}

/** compact removes the whitespace that a formatter or a minifier adds. */
const compact = (text) => text.replace(/\s+/g, "");

// APP_BASE is the base that web/vite.config.ts builds the app for: lodge
// serves the build at /app/marks/. The stylesheet is resolved against it, so
// the check reads the file that the app's URL gets, not any file of that name
// somewhere in the build.
const APP_BASE = "/app/marks/";

const dist = process.argv[2] ?? "dist";

let html;
try {
  html = readFileSync(resolve(dist, "index.html"), "utf8");
} catch {
  fail([`check-dialog-css: ${dist}/index.html is missing: build the app before the check`]);
}

// The production app loads the stylesheet that index.html links, so the check
// reads that exact asset.
const link = html.match(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+\.css)"/);
if (link === null) {
  fail([`check-dialog-css: ${dist}/index.html links no stylesheet: the app would load no CSS`]);
}
const href = link[1];
if (!href.startsWith(APP_BASE)) {
  fail([
    `check-dialog-css: ${dist}/index.html links ${href}, which is not under the app base ${APP_BASE}`,
    "  the app's base is web/vite.config.ts's build.base; the link and the base must agree.",
  ]);
}
const cssPath = resolve(dist, href.slice(APP_BASE.length));
const root = resolve(dist);
if (!cssPath.startsWith(root + sep)) {
  fail([
    `check-dialog-css: ${href} resolves to ${cssPath}, outside the build ${root}`,
    "  the app would load no stylesheet; the link must name a file inside the build.",
  ]);
}
let css;
try {
  css = readFileSync(cssPath, "utf8");
} catch {
  fail([
    `check-dialog-css: ${dist}/index.html links ${href}, but ${cssPath} is not in the build`,
    "  the app would get a 404 for its stylesheet; run the production build and make the link match it.",
  ]);
}

// Every declaration block, including one inside @media or @layer: enough for a
// utility rule, with no CSS parser and no dependency.
const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];

const missing = [];
for (const rule of RULES) {
  const found = blocks.some(([, selectors, declarations]) => {
    const matched = selectors.split(",").some((selector) => selector.trim() === rule.selector);
    if (!matched) return false;
    return declarations.split(";").some((declaration) => {
      const [property, value] = declaration.split(":");
      return property !== undefined && value !== undefined && compact(property) === rule.property && compact(value) === rule.value;
    });
  });
  if (!found) missing.push(rule);
}

const shown = href;
if (missing.length > 0) {
  fail([
    `check-dialog-css: ${missing.length} of ${RULES.length} sheet rules are missing from ${shown}`,
    ...missing.map((rule) => `  ${rule.selector} { ${rule.property}: ${rule.value} } — ${rule.name}`),
    "  Tailwind scans the @source directories of web/src/styles/app.css: check that @source",
    "  points at @frostyard/frostui/src and that web/package.json's frostui pin is installed.",
    "  Without these rules the production Sheet draws no backdrop or the wrong stacking.",
  ]);
}

console.log(
  `check-dialog-css: ${RULES.length}/${RULES.length} sheet rules in ${shown}: ` +
    RULES.map((rule) => `${rule.selector} ${rule.property}:${rule.value}`).join(", "),
);
