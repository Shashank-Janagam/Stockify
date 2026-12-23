// Run node build-studies.mjs after changes to the stock page indicator library.
import { build } from "esbuild";
await build({
  stdin: { contents: `
    import { catalog, components, computeStudies, validParams } from "./src/components/charts/stockStudies";
    globalThis.spec = JSON.stringify({catalog, components});
    globalThis.validate = (key, json) => validParams(key, JSON.parse(json));
    globalThis.study = (key, json, data) => {
      const columns = JSON.parse(data);
      const bars = columns[0].map((_, x) => {
        const bar = {x};
        catalog[key][0].forEach((field,i) => bar[field === "volume" ? "v" : field[0]] = columns[i][x]);
        return bar;
      });
      const [result] = computeStudies(bars, [{id:key, key, params:JSON.parse(json)}]);
      return JSON.stringify(result.plots.map(({key, values}) => [Number(key.split("-").pop()),values]));
    };
  `, resolveDir:process.cwd() },
  bundle:true, minify:true, target:"es2020", charset:"utf8",
  outfile:"../AutoTrading/indicator_engine/stockStudies.bundle.js"
});

// AEGIS runs in a separate image and only needs the allowed parameter schema.
const { readFile, writeFile } = await import("node:fs/promises");
const { runInNewContext } = await import("node:vm");
const context = {};
runInNewContext(await readFile("../AutoTrading/indicator_engine/stockStudies.bundle.js", "utf8"), context);
const { catalog, components } = JSON.parse(context.spec);
const rules = {};
for (const [name, [, params]] of Object.entries(catalog)) {
  if (!["ema", "sma", "rsi", "macd", "bbands"].includes(name)) {
    rules[name.toUpperCase()] = { params, columns: components[name] || [] };
  }
}
await writeFile("../Aegis/tools/study_catalog.json", JSON.stringify(rules, null, 2) + "\n");
