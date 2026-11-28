import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Plugin } from "vite";
import { productAdapter } from "../../../packages/libos/tools/pal-instance-glue.mjs";

export function poolAdapterPlugin(): Plugin {
  const asset = "assets/libos-pool.mjs";
  let root: string;
  async function adapter(directory: string) {
    return productAdapter(await readFile(path.join(directory, "web_wasm.js"), "utf8"));
  }
  return {
    name: "libos-pool-adapter",
    configResolved(config) { root = config.root; },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: asset, source: await adapter(path.join(root, "wasm-pkg")) });
    },
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const diagnostics = request.url === "/assets/libos-pool-diagnostics.mjs";
        if (!diagnostics && request.url !== "/" + asset) return next();
        try {
          const directory = diagnostics ? process.env.STOCK_GAME_DIAGNOSTICS_PKG ?? path.join(root, "wasm-diagnostics-pkg") : path.join(root, "wasm-pkg");
          const body = await adapter(directory);
          response.setHeader("Content-Type", "text/javascript");
          response.setHeader("Cache-Control", "no-store");
          response.end(body);
        } catch (error) { next(error); }
      });
    },
  };
}
